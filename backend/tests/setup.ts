import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sql, url } from './global.js';
const name = `msms_test_${randomBytes(4).toString('hex')}`;
await sql(`CREATE DATABASE ${name} TEMPLATE msms_test_template`);
const key = () => randomBytes(32).toString('base64');
Object.assign(process.env, {
  NODE_ENV: 'test', TEST_DB: name, DATABASE_URL: url(name, true), DATABASE_ADMIN_URL: url(name), APP_ORIGIN: 'https://staff.test', APP_ENCRYPTION_KEY: key(), BACKUP_ENCRYPTION_KEY: key(),
  TRUSTED_PROXIES: '127.0.0.1,::1', INITIAL_AUTHORIZED_NETWORKS: '192.168.10.0/24', BACKUP_DIR: mkdtempSync(path.join(tmpdir(), 'msms-bk-')), BACKUP_EXTERNAL_DIR: '', NTP_SERVER: '', PG_BIN: process.env.PG_BIN ?? '',
});
