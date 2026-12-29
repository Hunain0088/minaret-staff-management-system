import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, expect, it } from 'vitest';
import { env } from '../src/env.js';
import { backupJob } from '../src/jobs.js';
import { applyRetention, createBackup } from '../src/modules/backup.js';
import { sql } from './global.js';
import { at, db, reauth, setTestClock, world, type Person } from './helpers.js';

let admin1: Person, first: { id: string; fileName: string };
beforeAll(async () => { ({ admin1 } = await world()); await db.department.create({ data: { name: 'Before backup' } }); });

it('creates an encrypted backup that contains no readable data', async () => {
  const r = await admin1.phone.post('/backups'); expect(r.status).toBe(200); first = r.body.data;
  const raw = await readFile(path.join(env.BACKUP_DIR, first.fileName));
  expect(raw.subarray(0, 8).toString()).toBe('MSMSBK1\n'); expect(raw.includes('PGDMP')).toBe(false); expect(raw.includes('MES-0001')).toBe(false);
});
it('proves a backup by restoring it into a scratch database', async () => {
  expect((await admin1.phone.post(`/backups/${first.id}/verify`)).status).toBe(200);
  expect((await sql("SELECT 1 FROM pg_database WHERE datname LIKE 'msms_verify%'")).rowCount).toBe(0);
});
it('detects a damaged file', async () => {
  const b = await createBackup('MANUAL'), f = path.join(env.BACKUP_DIR, b.fileName), raw = await readFile(f);
  raw[Math.floor(raw.length / 2)] ^= 1; await writeFile(f, raw);
  const r = await admin1.phone.post(`/backups/${b.id}/verify`); expect(r.status).toBe(400); expect(r.body.error.message).toContain('checksum');
  await db.backupRecord.update({ where: { id: b.id }, data: { sha256: null } });
  await reauth(admin1);
  const departments = await db.department.count();
  expect((await admin1.phone.post(`/backups/${b.id}/restore`, { confirm: 'RESTORE', reason: 'Testing damage' })).status).toBe(400);
  expect(await db.department.count()).toBe(departments);
});
it('restores data, ends all sessions, keeps protections and records the restoration', async () => {
  await db.department.create({ data: { name: 'After backup' } });
  await reauth(admin1);
  expect((await admin1.phone.post(`/backups/${first.id}/restore`, { confirm: 'yes', reason: 'Lost data' })).status).toBe(400);
  const r = await admin1.phone.post(`/backups/${first.id}/restore`, { confirm: 'RESTORE', reason: 'Lost data' });
  expect(r.body).toMatchObject({ success: true });
  expect((await db.department.findMany()).map((d) => d.name)).toEqual(['Before backup']);
  expect((await admin1.phone.get('/employees')).status).toBe(401);
  expect(await db.auditLog.count({ where: { action: 'DATABASE_RESTORED', result: 'SUCCESS' } })).toBe(1);
  expect(await db.backupRecord.count({ where: { kind: 'PRE_RESTORE', status: 'SUCCESS' } })).toBeGreaterThan(0); // rediscovered from disk
  await expect(db.auditLog.deleteMany()).rejects.toThrow();
  await expect(sql('DELETE FROM "AuditLog"', process.env.TEST_DB)).rejects.toThrow(/append-only/);
});
it('runs the daily and weekly schedule once per day, and applies retention', async () => {
  const count = (kind: 'DAILY' | 'WEEKLY') => db.backupRecord.count({ where: { kind, status: 'SUCCESS' } });
  await at('2026-02-07', '21:00'); await backupJob(); expect(await count('DAILY')).toBe(0);
  await at('2026-02-07', '22:05'); await backupJob(); await backupJob(); expect([await count('DAILY'), await count('WEEKLY')]).toEqual([1, 0]);
  await at('2026-02-08', '22:05'); await backupJob(); expect([await count('DAILY'), await count('WEEKLY')]).toEqual([2, 1]); // Sunday
  setTestClock(null);
  await sql(`INSERT INTO "SecurityEvent"(id,type,severity,result,"createdAt") VALUES (gen_random_uuid(),'OLD','INFO','x', now() - interval '5 years')`, process.env.TEST_DB);
  await applyRetention(); expect(await db.securityEvent.count({ where: { type: 'OLD' } })).toBe(0);
});
it('makes one automatic backup every 24 hours in the cloud, also after a sleep, and tries again after a failure', async () => {
  const { env } = await import('../src/env.js'), auto = () => db.backupRecord.count({ where: { kind: { in: ['DAILY', 'WEEKLY'] }, status: 'SUCCESS', startedAt: { gt: new Date('2026-03-01') } } });
  Object.assign(env, { DEPLOYMENT: 'cloud', BACKUP_KEPT: '' }); await at('2026-03-10', '09:00'); await backupJob(); expect(await auto()).toBe(0); // no lasting storage: nothing is pretended
  Object.assign(env, { BACKUP_KEPT: 'yes' });
  try {
    await backupJob(); await backupJob(); expect(await auto()).toBe(1);
    await at('2026-03-10', '22:30'); await backupJob(); expect(await auto()).toBe(1); await at('2026-03-11', '08:50'); await backupJob(); expect(await auto()).toBe(2);
    await at('2026-03-14', '07:05'); await backupJob(); expect(await auto()).toBe(3); // asleep for days
    await at('2026-03-15', '07:05'); await backupJob(); expect(await db.backupRecord.count({ where: { kind: 'WEEKLY', startedAt: { gt: new Date('2026-03-01') } } })).toBe(1); // Sunday: with a full restore test
    await at('2026-03-16', '07:05'); const bin = env.PG_BIN; env.PG_BIN = '/nowhere'; await expect(backupJob()).rejects.toThrow(); env.PG_BIN = bin; await at('2026-03-16', '07:20'); await backupJob(); expect(await auto()).toBe(4); await at('2026-03-16', '08:10'); await backupJob(); expect(await auto()).toBe(5);
  } finally { Object.assign(env, { DEPLOYMENT: 'local', BACKUP_KEPT: '' }); setTestClock(null); }
});
