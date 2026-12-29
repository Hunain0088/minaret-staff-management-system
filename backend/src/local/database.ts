import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { DATA, pgBin, ROOT, type LocalConfig } from './config.js';

const dir = path.join(DATA, 'database');
/** Output is never piped: on Windows the database would keep the pipe open and this process would wait for ever. */
const run = (cmd: string, args: string[]) => new Promise<number>((ok, no) => { const out = openSync(path.join(DATA, 'logs', 'database-setup.log'), 'a'), p = spawn(path.join(pgBin(), cmd), args, { stdio: ['ignore', out, out], windowsHide: true }); closeSync(out); p.on('error', no); p.on('exit', (c) => ok(c ?? 1)); });
const connect = async (c: LocalConfig, database: string) => { const k = new pg.Client({ host: '127.0.0.1', port: c.dbPort, user: 'msms_owner', password: c.dbOwnerPassword, database }); await k.connect(); return k; };

export async function startDatabase(c: LocalConfig) {
  if (!existsSync(path.join(dir, 'PG_VERSION'))) {
    const pw = path.join(DATA, `.pw-${process.pid}`); writeFileSync(pw, c.dbOwnerPassword, { mode: 0o600 });
    try { if (await run('initdb', ['-D', dir, '-U', 'msms_owner', `--pwfile=${pw}`, '--auth=scram-sha-256', '--encoding=UTF8', '--locale=C', '--data-checksums'])) throw new Error(`The database could not be created. See ${path.join(DATA, 'logs', 'database-setup.log')}`); } finally { rmSync(pw, { force: true }); }
  }
  // Still running from an earlier start, perhaps with program files that no longer exist: begin afresh.
  if (!(await run('pg_ctl', ['status', '-D', dir]))) await stopDatabase();
  // Reachable from this computer only.
  {
    const code = await run('pg_ctl', ['start', '-D', dir, '-w', '-t', '90', '-l', path.join(DATA, 'logs', 'database.log'), '-o', `-p ${c.dbPort} -h 127.0.0.1 -c unix_socket_directories= -c timezone=UTC -c log_timezone=UTC`]);
    if (code) throw new Error(`The database did not start. See ${path.join(DATA, 'logs', 'database.log')}`);
  }
  const k = await connect(c, 'postgres');
  try {
    if (!(await k.query("SELECT 1 FROM pg_roles WHERE rolname = 'msms_app'")).rowCount) await k.query(`CREATE ROLE msms_app LOGIN PASSWORD ${pg.escapeLiteral(c.dbAppPassword)} NOSUPERUSER NOCREATEDB NOCREATEROLE`);
    if (!(await k.query("SELECT 1 FROM pg_database WHERE datname = 'msms'")).rowCount) await k.query('CREATE DATABASE msms');
    await k.query('REVOKE ALL ON DATABASE msms FROM PUBLIC'); await k.query('GRANT CONNECT ON DATABASE msms TO msms_app');
  } finally { await k.end(); }
  await migrate(c);
}
export async function stopDatabase() {
  if (!existsSync(path.join(dir, 'postmaster.pid')) || (await run('pg_ctl', ['status', '-D', dir]))) return;
  if (!(await run('pg_ctl', ['stop', '-D', dir, '-m', 'fast', '-w', '-t', '40']))) return;
  if (!(await run('pg_ctl', ['stop', '-D', dir, '-m', 'immediate', '-w', '-t', '20']))) return;
  // pg_ctl has just confirmed that this process is our database. PostgreSQL repairs itself at the next start.
  const pid = Number(readFileSync(path.join(dir, 'postmaster.pid'), 'utf8').split('\n')[0]);
  if (pid > 1) await new Promise<void>((ok) => { const p = process.platform === 'win32' ? spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }) : spawn('kill', ['-9', String(pid)], { stdio: 'ignore' }); p.on('error', () => ok()); p.on('exit', () => setTimeout(ok, 1500)); });
}

/** Applies the same migration files as "prisma migrate deploy" and keeps the same record of them, without needing Prisma's downloaded engine. */
async function migrate(c: LocalConfig) {
  const k = await connect(c, 'msms'), root = path.join(ROOT, 'prisma', 'migrations');
  try {
    await k.query('CREATE TABLE IF NOT EXISTS _prisma_migrations (id varchar(36) PRIMARY KEY, checksum varchar(64) NOT NULL, finished_at timestamptz, migration_name varchar(255) NOT NULL, logs text, rolled_back_at timestamptz, started_at timestamptz NOT NULL DEFAULT now(), applied_steps_count integer NOT NULL DEFAULT 0)');
    const done = new Set((await k.query('SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL')).rows.map((r) => r.migration_name));
    for (const name of readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
      if (done.has(name)) continue;
      const sql = readFileSync(path.join(root, name, 'migration.sql'), 'utf8');
      await k.query('BEGIN');
      try {
        await k.query(sql);
        await k.query('INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, applied_steps_count) VALUES ($1, $2, now(), $3, 1)', [randomUUID(), createHash('sha256').update(sql).digest('hex'), name]);
        await k.query('COMMIT');
      } catch (e) { await k.query('ROLLBACK'); throw new Error(`Database update ${name} failed: ${(e as Error).message}`); }
    }
  } finally { await k.end(); }
}
