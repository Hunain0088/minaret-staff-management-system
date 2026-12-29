import 'dotenv/config';
import { z } from 'zod';

const key32 = z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 random bytes in base64 (openssl rand -base64 32)');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
  /** local: a server on the school network (Windows or Docker). cloud: reachable from the internet, for example on Render. */
  DEPLOYMENT: z.enum(['local', 'cloud']).default('local'),
  PORT: z.coerce.number().default(4000),
  HOST: z.string().default('0.0.0.0'),
  /** Restricted role used by the running application. */
  DATABASE_URL: z.string().min(1),
  /** Database owner. Used only for migrations, backup, restore and log retention. */
  DATABASE_ADMIN_URL: z.string().min(1),
  /** Exact origin staff type in the browser, e.g. https://staff.minaret.internal */
  APP_ORIGIN: z.url(),
  APP_ENCRYPTION_KEY: key32,
  BACKUP_ENCRYPTION_KEY: key32,
  /** Addresses allowed to set X-Forwarded-For. Only the school's own Nginx belongs here. */
  TRUSTED_PROXIES: z.string().default(''),
  /** Cloud only: the header in which the host's own front door writes the visitor's address, replacing whatever the visitor sent. */
  CLIENT_IP_HEADER: z.string().default(''),
  /** Cloud only: lets the nightly backup job fetch an encrypted backup. Empty: switched off. */
  BACKUP_PULL_KEY: z.string().default(''),
  /** Cloud only: BACKUP_DIR is storage that stays when the container is replaced. */
  BACKUP_KEPT: z.string().default(''),
  /** Folder with the built website. Empty: something else serves it (Nginx, or the Windows server). */
  WEB_DIR: z.string().default(''),
  /** Used once, on first start, when no networks have been configured yet. */
  INITIAL_AUTHORIZED_NETWORKS: z.string().default(''),
  SERVER_ADDRESS: z.string().default(''),
  BACKUP_DIR: z.string().default('/backups'),
  BACKUP_EXTERNAL_DIR: z.string().default(''),
  NTP_SERVER: z.string().default(''),
  /** The network table of the server. In Docker the host's own table is mounted here. */
  ARP_TABLE: z.string().default('/proc/net/arp'),
  PG_BIN: z.string().default(''),
  LOG_LEVEL: z.string().default('info'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // Names and reasons only: values may be secrets.
  console.error('Invalid configuration:\n' + parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'));
  process.exit(1);
}
export const env = parsed.data;
export const isTest = env.NODE_ENV === 'test';
/** Read at the moment of use, so that automated tests can cover both kinds. */
export const isCloud = () => env.DEPLOYMENT === 'cloud';
export const TIMEZONE = 'Asia/Karachi';
