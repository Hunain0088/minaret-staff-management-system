/** Settings of a server that runs directly on one Windows computer: created on the first start, kept in the data folder, never overwritten. */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { primary, subnet } from './lan.js';

export interface LocalConfig { hostname: string; dbPort: number; controlPort: number; httpsPort: number; httpPort: number; dbOwnerPassword: string; dbAppPassword: string; appKey: string; backupKey: string; controlToken: string; externalBackup: string }

const win = process.platform === 'win32';
function dataDir() {
  if (process.env.MSMS_DATA) return path.resolve(process.env.MSMS_DATA);
  const own = path.join(win ? process.env.LOCALAPPDATA ?? path.join(homedir(), 'AppData', 'Local') : path.join(homedir(), '.local', 'share'), 'MinaretStaffPortal');
  // PostgreSQL has trouble with folders outside plain ASCII, for example an Urdu Windows user name.
  return win && !/^[\x20-\x7e]*$/.test(own) ? path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'MinaretStaffPortal') : own;
}
export const DATA = dataDir();
/** backend folder: holds dist, prisma, assets and node_modules. */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const APP = path.resolve(ROOT, '..');
/** The folder with START.cmd. The server never runs from a download folder: it is copied here first, so that downloads can be deleted. */
export const HERE = path.resolve(APP, '..');
export const PROGRAM = path.join(DATA, 'program');
/** Marks one build. Missing while developing: then nothing is copied. */
export const buildOf = (dir: string) => { try { return readFileSync(path.join(dir, 'app', 'build.txt'), 'utf8').trim(); } catch { return ''; } };
const file = path.join(DATA, 'config.json');

export function loadConfig(): LocalConfig {
  if (!existsSync(file)) {
    mkdirSync(DATA, { recursive: true, mode: 0o700 });
    // Only this Windows user, the system and administrators may read the keys and the database.
    // The user's own AppData folder is already private; a shared folder must be closed, or nothing is written.
    if (win) try { execFileSync('icacls', [DATA, '/inheritance:r', '/grant:r', `${userInfo().username}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'], { stdio: 'ignore', windowsHide: true }); } catch (e) { if (!process.env.LOCALAPPDATA || !DATA.startsWith(process.env.LOCALAPPDATA)) throw new Error(`The folder ${DATA} could not be protected: ${(e as Error).message}`); }
    const c: LocalConfig = { hostname: process.env.MSMS_HOSTNAME ?? 'minaret.local', dbPort: 5466, controlPort: 4790, httpsPort: 443, httpPort: 80, dbOwnerPassword: randomBytes(24).toString('hex'), dbAppPassword: randomBytes(24).toString('hex'), appKey: randomBytes(32).toString('base64'), backupKey: randomBytes(32).toString('base64'), controlToken: randomBytes(24).toString('hex'), externalBackup: '' };
    writeFileSync(file, JSON.stringify(c, null, 2), { mode: 0o600, flag: 'wx' });
  }
  return JSON.parse(readFileSync(file, 'utf8'));
}
export function saveConfig(c: LocalConfig) { writeFileSync(file, JSON.stringify(c, null, 2), { mode: 0o600 }); }

/** Fills in what env.ts expects. Must run before any other module of the server is loaded. */
export function applyEnv(c: LocalConfig) {
  const lan = primary(), db = (user: string, pw: string) => `postgresql://${user}:${pw}@127.0.0.1:${c.dbPort}/msms`;
  Object.assign(process.env, {
    NODE_ENV: 'production', TZ: 'Asia/Karachi', DATABASE_URL: db('msms_app', c.dbAppPassword), DATABASE_ADMIN_URL: db('msms_owner', c.dbOwnerPassword), APP_ORIGIN: `https://${c.hostname}${c.httpsPort === 443 ? '' : `:${c.httpsPort}`}`, APP_ENCRYPTION_KEY: c.appKey, BACKUP_ENCRYPTION_KEY: c.backupKey,
    // Phones and computers connect directly, so there is no proxy whose word about an address could be believed.
    TRUSTED_PROXIES: '', INITIAL_AUTHORIZED_NETWORKS: ['127.0.0.1/32', ...(lan ? [subnet(lan)] : [])].join(','), SERVER_ADDRESS: lan?.address ?? '', BACKUP_DIR: path.join(DATA, 'backups'), BACKUP_EXTERNAL_DIR: c.externalBackup, NTP_SERVER: '', PG_BIN: pgBin(),
  });
}
export const pgBin = () => process.env.MSMS_PG_BIN ?? path.join(APP, 'pgsql', 'bin');
