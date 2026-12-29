/**
 * Start of the cloud version, for example on Railway or Render with a Neon database. Only the owner's database address and the generated keys have to be
 * set there; everything else is worked out here. Nothing secret is printed.
 */
import { spawnSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'), e = process.env;
const stop = (m: string): never => { console.error(`Cannot start: ${m}`); process.exit(1); };

e.DEPLOYMENT = 'cloud'; e.NODE_ENV = 'production'; e.TZ = 'Asia/Karachi';
e.APP_ORIGIN ||= e.RENDER_EXTERNAL_URL || (e.RAILWAY_PUBLIC_DOMAIN ? `https://${e.RAILWAY_PUBLIC_DOMAIN}` : '');
// The header in which the host itself writes the visitor's address. Both hosts replace whatever a visitor sends under that name.
e.CLIENT_IP_HEADER ||= e.RAILWAY_ENVIRONMENT_ID ? 'x-real-ip' : e.RENDER ? 'cf-connecting-ip' : '';
if (!/^https:\/\//.test(e.APP_ORIGIN)) stop('APP_ORIGIN must be the https:// address of this website.');
e.APP_ORIGIN = new URL(e.APP_ORIGIN).origin;
// Storage that outlives a restart. It belongs to the website's host, the database to another company: losing one leaves the other.
e.BACKUP_KEPT = e.RAILWAY_VOLUME_MOUNT_PATH ? 'yes' : e.BACKUP_KEPT ?? '';
if (e.RAILWAY_VOLUME_MOUNT_PATH) e.BACKUP_DIR ||= path.join(e.RAILWAY_VOLUME_MOUNT_PATH, 'backups');
e.BACKUP_DIR ||= '/tmp/backups'; e.WEB_DIR ||= path.join(root, 'web');
// Hosts generate keys in their own form. One that is not exactly 32 bytes long is turned into one that is.
for (const k of ['APP_ENCRYPTION_KEY', 'BACKUP_ENCRYPTION_KEY'] as const) {
  const v = (e[k] ?? '').trim(); if (v.length < 32) stop(`${k} is missing or too short.`);
  e[k] = Buffer.from(v, 'base64').length === 32 ? v : createHash('sha256').update(v).digest('base64');
}
if (!e.DATABASE_ADMIN_URL) stop('DATABASE_ADMIN_URL is missing. Paste the connection string of the database.');

/** The owner's connection, straight to the database: a connection pooler cannot create databases or run migrations. Always encrypted. */
const owner = new URL(e.DATABASE_ADMIN_URL!.trim().replace(/^psql\s+/, '').replace(/^['"]|['"]$/g, ''));
owner.hostname = owner.hostname.replace(/-pooler(?=\.)/, '');
const local = ['localhost', '127.0.0.1'].includes(owner.hostname);
owner.search = local ? '' : '?sslmode=verify-full'; e.DATABASE_ADMIN_URL = owner.href;
/** The running application uses a restricted role. Its password follows from the application key, so nobody has to copy it around. */
const password = createHmac('sha256', Buffer.from(e.APP_ENCRYPTION_KEY!, 'base64')).update('msms_app database password').digest('hex');
const app = new URL(owner.href); app.username = 'msms_app'; app.password = password; e.DATABASE_URL = app.href;

async function role() {
  for (let i = 0; ; i++) {
    const c = new pg.Client({ connectionString: owner.href, connectionTimeoutMillis: 20_000 });
    try {
      await c.connect();
      const there = (await c.query("SELECT 1 FROM pg_roles WHERE rolname = 'msms_app'")).rowCount;
      await c.query(`${there ? 'ALTER' : 'CREATE'} ROLE msms_app LOGIN PASSWORD '${password}'${there ? '' : ' NOCREATEDB NOCREATEROLE'}`);
      const name = c.escapeIdentifier(decodeURIComponent(owner.pathname.slice(1)));
      await c.query(`REVOKE ALL ON DATABASE ${name} FROM PUBLIC`); await c.query(`GRANT CONNECT ON DATABASE ${name} TO msms_app`);
      return;
    } catch (x) {
      if (i === 5) stop(`the database does not answer (${(x as { code?: string }).code ?? (x as Error).message.replace(/\S*:\/\/\S*/g, '...')}).`);
      await new Promise((r) => setTimeout(r, 3000));
    } finally { await c.end().catch(() => {}); }
  }
}
await role();
const m = spawnSync(process.execPath, [path.join(root, 'node_modules', 'prisma', 'build', 'index.js'), 'migrate', 'deploy'], { cwd: root, encoding: 'utf8',
  // The migration program names the same strict check of the server's certificate differently.
  env: { ...e, DATABASE_ADMIN_URL: local ? owner.href : owner.href.replace('sslmode=verify-full', 'sslmode=require&sslaccept=strict') } });
if (m.status) { console.error((m.stdout + m.stderr).replace(/postgres(ql)?:\/\/\S*/g, '...').slice(-3000)); stop('the database could not be brought up to date.'); }
console.log('Database is up to date.');
const { prepareAdmin } = await import('./admin.js');
const { bootstrap } = await import('../bootstrap.js');
await bootstrap(); await prepareAdmin();
await import('../server.js');
