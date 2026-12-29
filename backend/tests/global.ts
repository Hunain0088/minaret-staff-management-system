import { execFileSync } from 'node:child_process';
import pg from 'pg';
/** Tests need any PostgreSQL 16 server where TEST_ADMIN_URL is a superuser. Everything runs in throwaway databases. */
export const ADMIN = process.env.TEST_ADMIN_URL ?? 'postgresql://msms_owner:owner@127.0.0.1:5544/postgres';
export const url = (name: string, app = false) => { const u = new URL(ADMIN); u.pathname = `/${name}`; if (app) { u.username = 'msms_app'; u.password = 'app'; } return u.toString(); };
export async function sql(text: string, name?: string) { const c = new pg.Client({ connectionString: name ? url(name) : ADMIN }); await c.connect(); try { return await c.query(text); } finally { await c.end(); } }
export default async function () {
  for (const { datname } of (await sql("SELECT datname FROM pg_database WHERE datname LIKE 'msms_test%'")).rows) await sql(`DROP DATABASE "${datname}" WITH (FORCE)`);
  await sql("DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='msms_app') THEN CREATE ROLE msms_app LOGIN PASSWORD 'app'; END IF; END $$");
  await sql('CREATE DATABASE msms_test_template');
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], { env: { ...process.env, DATABASE_ADMIN_URL: url('msms_test_template') }, stdio: 'pipe' });
}
