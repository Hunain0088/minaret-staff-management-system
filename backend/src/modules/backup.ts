import { spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { copyFile, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import pg from 'pg';
import { z } from 'zod';
import { db } from '../db.js';
import { env, isCloud } from '../env.js';
import type { BackupKind } from '../generated/prisma/client.js';
import { audit, notifyAdmins, security } from '../lib/audit.js';
import { isoWeekday, localDate, now } from '../lib/clock.js';
import { safeEqual, sha256 } from '../lib/crypto.js';
import { bad, conflict, notFound } from '../lib/errors.js';
import { clearNetworkCache } from '../lib/net.js';
import { clearSettingsCache, getSettings } from '../lib/settings.js';
import { body, can, id, once, requireReauth, requireUser, route, zReason } from '../middleware/http.js';

/*
 * File format: "MSMSBK1\n" | 12-byte IV | AES-256-GCM(pg_dump custom format) | 16-byte tag.
 * A small .json manifest beside each file lets the server rediscover backups after a restore.
 */
const MAGIC = Buffer.from('MSMSBK1\n');
const key = Buffer.from(env.BACKUP_ENCRYPTION_KEY, 'base64');
const bin = (name: string) => (env.PG_BIN ? path.join(env.PG_BIN, name) : name);
export const maintenance = { active: false };
let busy = false;

function pgArgs(database?: string) {
  const u = new URL(env.DATABASE_ADMIN_URL);
  // The password goes through the environment so that it never shows in the process list.
  return { env: { ...process.env, PGHOST: u.hostname, PGPORT: u.port || '5432', PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password), ...(/sslmode=verify-full/.test(u.search) ? { PGSSLMODE: 'verify-full', PGSSLROOTCERT: 'system' } : {}), PGDATABASE: database ?? u.pathname.slice(1) }, name: database ?? u.pathname.slice(1) };
}
function run(cmd: string, args: string[], o: { stdin?: Readable; stdout?: NodeJS.WritableStream; through?: Transform[]; database?: string } = {}) {
  return new Promise<string>((resolve, reject) => {
    const p = spawn(bin(cmd), args, { env: pgArgs(o.database).env });
    let err = '', out = '';
    p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    const jobs: Promise<unknown>[] = [];
    if (o.stdout) jobs.push(pipeline([p.stdout, ...(o.through ?? []), o.stdout] as never)); else p.stdout.on('data', (d) => { out = (out + d).slice(-4000); });
    if (o.stdin) jobs.push(pipeline(o.stdin, p.stdin).catch((e) => { if (e.code !== 'EPIPE') throw e; })); else p.stdin.end();
    const failed = (e: Error) => { p.kill(); reject(e); };
    Promise.all(jobs).catch(failed);
    p.on('error', failed);
    p.on('close', (code) => Promise.all(jobs).then(() => (code === 0 ? resolve(out) : reject(new Error(`${cmd} failed: ${err.trim() || `exit code ${code}`}`))), reject));
  });
}
async function admin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: env.DATABASE_ADMIN_URL });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}
const schemaVersion = () => admin(async (c) => (await c.query('SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name DESC LIMIT 1')).rows[0]?.migration_name as string);

async function sha256File(file: string) {
  const h = createHash('sha256');
  await pipeline(createReadStream(file), h);
  return h.digest('hex');
}
/** Decrypts to a temporary file. Nothing is used until the authentication tag proves the backup is intact. */
async function decryptTo(file: string, out: string) {
  const { size } = await stat(file), head = MAGIC.length + 12;
  if (size < head + 16) throw bad('The backup file is incomplete.');
  const fh = await open(file), start = Buffer.alloc(head), tag = Buffer.alloc(16);
  await fh.read(start, 0, head, 0); await fh.read(tag, 0, 16, size - 16); await fh.close();
  if (!start.subarray(0, MAGIC.length).equals(MAGIC)) throw bad('This is not an MSMS backup file.');
  const d = createDecipheriv('aes-256-gcm', key, start.subarray(MAGIC.length));
  d.setAuthTag(tag);
  try { await pipeline(createReadStream(file, { start: head, end: size - 17 }), d, createWriteStream(out, { mode: 0o600 })); } catch { await rm(out, { force: true }); throw bad('The backup is damaged, or was made with a different encryption key.'); }
}
async function withDecrypted<T>(file: string, fn: (dump: string) => Promise<T>) {
  const tmp = path.join(env.BACKUP_DIR, `.tmp-${randomBytes(6).toString('hex')}`);
  try { await decryptTo(file, tmp); return await fn(tmp); } finally { await rm(tmp, { force: true }); }
}
/** Reads the archive index. With "deep", also restores it into a scratch database, which proves it can really be used. */
async function verify(file: string, deep: boolean) {
  await withDecrypted(file, async (dump) => {
    await run('pg_restore', ['--list', dump]);
    if (!deep) return;
    const scratch = `msms_verify_${randomBytes(4).toString('hex')}`;
    await admin((c) => c.query(`CREATE DATABASE ${scratch}`));
    try { await run('pg_restore', ['--dbname', scratch, '--exit-on-error', dump], { database: scratch }); } finally { await admin((c) => c.query(`DROP DATABASE IF EXISTS ${scratch} WITH (FORCE)`)); }
  });
}
export const externalReady = () => !!env.BACKUP_EXTERNAL_DIR && existsSync(path.join(env.BACKUP_EXTERNAL_DIR, '.msms-external'));

export async function createBackup(kind: BackupKind, startedById?: string) {
  if (busy) throw conflict('Another backup or restore is running.');
  busy = true;
  try { return await makeBackup(kind, startedById); } finally { busy = false; }
}
async function makeBackup(kind: BackupKind, startedById?: string) {
  await mkdir(env.BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, 'Z');
  const fileName = `msms-${kind.toLowerCase().replace('_', '-')}-${stamp}-${randomBytes(2).toString('hex')}.msmsbak`, file = path.join(env.BACKUP_DIR, fileName), part = `${file}.part`;
  const rec = await db.backupRecord.create({ data: { kind, fileName, startedById, startedAt: now() } });
  try {
    const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
    let first = true;
    const frame = new Transform({
      transform(chunk, _e, cb) { if (first) { first = false; this.push(Buffer.concat([MAGIC, iv])); } cb(null, chunk); },
      flush(cb) { this.push(c.getAuthTag()); cb(); },
    });
    await run('pg_dump', ['--format=custom'], { stdout: createWriteStream(part, { mode: 0o600 }), through: [c as never, frame] });
    await verify(part, kind === 'WEEKLY');
    await rename(part, file);
    const data = { status: 'SUCCESS' as const, sizeBytes: BigInt((await stat(file)).size), sha256: await sha256File(file), schemaVersion: await schemaVersion(), verifiedAt: now(), finishedAt: now(), externalCopy: false };
    await writeFile(`${file}.json`, JSON.stringify({ fileName, kind, createdAt: rec.startedAt, sizeBytes: Number(data.sizeBytes), sha256: data.sha256, schemaVersion: data.schemaVersion }, null, 2), { mode: 0o600 });
    if (externalReady()) {
      const target = path.join(env.BACKUP_EXTERNAL_DIR, fileName);
      await copyFile(file, target); await copyFile(`${file}.json`, `${target}.json`);
      data.externalCopy = (await sha256File(target)) === data.sha256;
    }
    return await db.backupRecord.update({ where: { id: rec.id }, data });
  } catch (e) {
    await rm(part, { force: true });
    const message = (e as Error).message;
    await db.backupRecord.update({ where: { id: rec.id }, data: { status: 'FAILED', error: message.slice(0, 1000), finishedAt: now() } });
    await notifyAdmins(null, { type: 'BACKUP_FAILED', title: 'Backup failed', body: message.slice(0, 300), link: '/admin/backups' });
    throw e;
  }
}

/** After a restore the database no longer knows about newer files; read them back from the manifests. */
export async function rescanBackups() {
  const names = await readdir(env.BACKUP_DIR).catch(() => [] as string[]);
  for (const n of names.filter((x) => x.endsWith('.msmsbak.json'))) {
    try {
      const m = JSON.parse(await readFile(path.join(env.BACKUP_DIR, n), 'utf8')), fileName = n.slice(0, -5);
      if (m.fileName !== fileName || !names.includes(fileName)) continue;
      const data = { status: 'SUCCESS' as const, sizeBytes: BigInt(m.sizeBytes), sha256: m.sha256, schemaVersion: m.schemaVersion, finishedAt: new Date(m.createdAt), error: null };
      await db.backupRecord.upsert({ where: { fileName }, create: { fileName, kind: m.kind, startedAt: new Date(m.createdAt), ...data }, update: data });
    } catch { /* A damaged manifest only hides that one file. */ }
  }
  // Files in the cloud disappear with a restart. The list must not offer what is no longer there.
  if (isCloud()) await db.backupRecord.updateMany({ where: { status: 'SUCCESS', deletedAt: null, fileName: { notIn: names } }, data: { deletedAt: now() } });
  await db.backupRecord.updateMany({ where: { status: 'RUNNING' }, data: { status: 'FAILED', error: 'Interrupted', finishedAt: now() } });
}

export async function applyRetention() {
  const cfg = await getSettings();
  for (const [kind, keep] of [['DAILY', cfg.backup.keepDaily], ['WEEKLY', cfg.backup.keepWeekly], ['MANUAL', cfg.backup.keepManual], ['PRE_RESTORE', 10]] as const) {
    const old = await db.backupRecord.findMany({ where: { kind, status: 'SUCCESS', deletedAt: null }, orderBy: { startedAt: 'desc' }, skip: keep });
    for (const b of old) {
      await rm(path.join(env.BACKUP_DIR, b.fileName), { force: true }); await rm(path.join(env.BACKUP_DIR, `${b.fileName}.json`), { force: true });
      await db.backupRecord.update({ where: { id: b.id }, data: { deletedAt: now() } });
    }
  }
  // Free storage in the cloud is small (0.5 GB): the oldest automatic files go first, never the newest seven.
  if (env.BACKUP_KEPT) {
    const all = await db.backupRecord.findMany({ where: { status: 'SUCCESS', deletedAt: null }, orderBy: { startedAt: 'asc' } }), auto = all.filter((b) => b.kind !== 'MANUAL');
    let total = all.reduce((n, b) => n + Number(b.sizeBytes ?? 0), 0);
    for (const b of auto.slice(0, Math.max(0, auto.length - 7))) {
      if (total <= 350 * 1024 * 1024) break;
      await rm(path.join(env.BACKUP_DIR, b.fileName), { force: true }); await rm(path.join(env.BACKUP_DIR, `${b.fileName}.json`), { force: true });
      await db.backupRecord.update({ where: { id: b.id }, data: { deletedAt: now() } }); total -= Number(b.sizeBytes ?? 0);
    }
  }
  await db.notification.deleteMany({ where: { createdAt: { lt: new Date(now().getTime() - cfg.retention.notificationDays * 86_400_000) } } });
  await db.session.deleteMany({ where: { expiresAt: { lt: new Date(now().getTime() - 90 * 86_400_000) } } });
  // Log rows can only be removed by the database owner with the retention flag on.
  await admin(async (c) => {
    await c.query('BEGIN'); await c.query("SET LOCAL msms.retention = 'on'");
    await c.query('DELETE FROM "SecurityEvent" WHERE "createdAt" < now() - make_interval(days => $1)', [cfg.retention.securityEventDays]);
    await c.query('DELETE FROM "AuditLog" WHERE "createdAt" < now() - make_interval(days => $1)', [cfg.retention.auditLogDays]);
    await c.query('COMMIT');
  });
}

/** Replaces the whole database. It happens in one transaction: on any error the current data stays as it was. */
export async function restoreFile(file: string, expectedSha?: string | null) {
  if (busy) throw conflict('Another backup or restore is running.');
  busy = true;
  try {
    if (!existsSync(file)) throw notFound('Backup file');
    if (expectedSha && (await sha256File(file)) !== expectedSha) throw bad('The backup file has changed since it was created. It was not restored.');
    await withDecrypted(file, async (dump) => {
      await run('pg_restore', ['--list', dump]);
      await makeBackup('PRE_RESTORE');
      maintenance.active = true;
      await run('pg_restore', ['--clean', '--if-exists', '--single-transaction', '--exit-on-error', '--dbname', pgArgs().name, dump]);
    });
    await db.session.updateMany({ where: { revokedAt: null }, data: { revokedAt: now(), revokedReason: 'The system was restored from a backup. Please sign in again.' } });
    clearNetworkCache(); clearSettingsCache();
    await rescanBackups();
  } finally { busy = false; maintenance.active = false; }
}

export async function backupSummary() {
  const [last, failed] = await Promise.all([db.backupRecord.findFirst({ where: { status: 'SUCCESS' }, orderBy: { startedAt: 'desc' } }), db.backupRecord.findFirst({ where: { status: 'FAILED' }, orderBy: { startedAt: 'desc' } })]);
  return { lastSuccessAt: last?.finishedAt ?? null, lastFailed: !!failed && (!last || failed.startedAt > last.startedAt), external: externalReady() };
}

export const backups = Router();
/** For the nightly job outside the cloud host: makes a backup and hands it over, encrypted. The key opens nothing else. */
backups.get('/pull', route(async (req, res) => {
  const key = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
  if (!isCloud() || env.BACKUP_PULL_KEY.length < 32 || !safeEqual(sha256(key), sha256(env.BACKUP_PULL_KEY))) {
    if (once('pull')) await security(req, 'BACKUP_PULL_REFUSED', { result: 'BLOCKED', severity: 'WARNING' });
    throw notFound('Page');
  }
  if (!once('pulled', 5 * 60_000)) throw conflict('A backup was fetched a moment ago.');
  const b = await createBackup(isoWeekday(localDate()) === (await getSettings()).backup.weeklyDay ? 'WEEKLY' : 'DAILY');
  await audit(req, { action: 'BACKUP_FETCHED', entity: 'BackupRecord', entityId: b.id, detail: { fileName: b.fileName, by: 'Nightly job' } });
  await db.backupRecord.update({ where: { id: b.id }, data: { externalCopy: true } });
  await handOver(res, b.fileName);
}));
const handOver = (res: Response, name: string) => { res.set({ 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${name}"` }); return pipeline(createReadStream(path.join(env.BACKUP_DIR, name)), res); };
backups.use(requireUser, can('backups.manage'));
const view = (b: any) => ({ id: b.id, kind: b.kind, status: b.status, fileName: b.fileName, sizeBytes: b.sizeBytes && Number(b.sizeBytes), sha256: b.sha256, verifiedAt: b.verifiedAt, externalCopy: b.externalCopy, error: b.error, startedAt: b.startedAt, finishedAt: b.finishedAt, deleted: !!b.deletedAt });
backups.get('/', route(async () => ({ cloud: isCloud(), kept: isCloud() && !!env.BACKUP_KEPT,
  // Claimed only when a copy was really fetched lately.
  nightly: isCloud() && !!(await db.backupRecord.count({ where: { status: 'SUCCESS', externalCopy: true, finishedAt: { gt: new Date(now().getTime() - 50 * 3_600_000) } } })), externalConfigured: !!env.BACKUP_EXTERNAL_DIR, externalReady: externalReady(), settings: (await getSettings()).backup, backups: (await db.backupRecord.findMany({ orderBy: { startedAt: 'desc' }, take: 200 })).map(view) })));
backups.post('/', route(async (req) => {
  const b = await createBackup('MANUAL', req.auth!.user.id);
  await audit(req, { action: 'BACKUP_CREATED', entity: 'BackupRecord', entityId: b.id, detail: { fileName: b.fileName } });
  return view(b);
}));
const load = async (req: Request) => {
  const b = await db.backupRecord.findUnique({ where: { id: id(req) } });
  if (!b || b.status !== 'SUCCESS' || b.deletedAt) throw notFound('Backup');
  return b;
};
/** The file is encrypted. Without the backup key of this server nobody can read it. */
backups.get('/:id/file', requireReauth, route(async (req, res) => {
  const b = await load(req);
  await audit(req, { action: 'BACKUP_DOWNLOADED', entity: 'BackupRecord', entityId: b.id, detail: { fileName: b.fileName } });
  await handOver(res, b.fileName);
}));
/** Brings a downloaded backup back. It is only stored and tested here; restoring it is a separate step. */
const incoming = multer({ dest: path.join(env.BACKUP_DIR, 'incoming'), limits: { fileSize: 200 * 1024 * 1024, files: 1 } });
backups.post('/upload', requireReauth, incoming.single('file'), route(async (req) => {
  if (!req.file) throw bad('Choose a backup file.');
  const fileName = `msms-uploaded-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, 'Z')}-${randomBytes(2).toString('hex')}.msmsbak`, file = path.join(env.BACKUP_DIR, fileName);
  try {
    let version = '';
    await withDecrypted(req.file.path, async (dump) => { const rows = `${dump}.sql`; try { await run('pg_restore', ['--data-only', '--table=_prisma_migrations', '--file', rows, dump]); version = [...(await readFile(rows, 'utf8')).matchAll(/\t(\d{14}_\w+)\t/g)].map((m) => m[1]).sort().at(-1) ?? ''; } finally { await rm(rows, { force: true }); } });
    await rename(req.file.path, file);
    const sizeBytes = BigInt((await stat(file)).size), sha = await sha256File(file);
    const b = await db.backupRecord.create({ data: { kind: 'MANUAL', fileName, status: 'SUCCESS', sizeBytes, sha256: sha, schemaVersion: version, startedById: req.auth!.user.id, startedAt: now(), finishedAt: now() } });
    await writeFile(`${file}.json`, JSON.stringify({ fileName, kind: 'MANUAL', createdAt: b.startedAt, sizeBytes: Number(sizeBytes), sha256: sha, schemaVersion: version }), { mode: 0o600 });
    await audit(req, { action: 'BACKUP_UPLOADED', entity: 'BackupRecord', entityId: b.id, detail: { fileName } });
    return view(b);
  } finally { await rm(req.file.path, { force: true }); }
}));
backups.post('/:id/verify', route(async (req) => {
  const b = await load(req), file = path.join(env.BACKUP_DIR, b.fileName);
  let problem: string | null = null;
  try { if ((await sha256File(file)) !== b.sha256) throw new Error('The checksum does not match'); await verify(file, true); } catch (e) { problem = (e as Error).message; }
  await audit(req, { action: 'BACKUP_VERIFIED', entity: 'BackupRecord', entityId: b.id, result: problem ? 'FAILED' : 'SUCCESS', detail: { fileName: b.fileName, problem } });
  if (problem) throw bad(`Verification failed: ${problem}`);
  await db.backupRecord.update({ where: { id: b.id }, data: { verifiedAt: now() } });
}));
backups.post('/:id/restore', requireReauth, route(async (req) => {
  const { confirm, reason } = body(req, z.object({ confirm: z.string(), reason: zReason })), b = await load(req);
  if (confirm !== 'RESTORE') throw bad('Type RESTORE to confirm.');
  if (b.schemaVersion !== (await schemaVersion())) throw conflict('This backup is from a different version of the application. Restore it on the server with the command in the Backup and Recovery guide.');
  await audit(req, { action: 'DATABASE_RESTORE_STARTED', entity: 'BackupRecord', entityId: b.id, reason, detail: { fileName: b.fileName } });
  try { await restoreFile(path.join(env.BACKUP_DIR, b.fileName), b.sha256); } catch (e) {
    await audit(req, { action: 'DATABASE_RESTORED', entity: 'BackupRecord', entityId: b.id, result: 'FAILED', reason, detail: { fileName: b.fileName } });
    throw e;
  }
  // Written into the restored database, so the restoration itself is always on record.
  await audit(req, { action: 'DATABASE_RESTORED', entity: 'BackupRecord', entityId: b.id, reason, detail: { fileName: b.fileName } });
}));
