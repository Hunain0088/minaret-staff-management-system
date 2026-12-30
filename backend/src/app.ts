import { developer } from './modules/developer.js';
import express from 'express';
import { parseCookie } from 'cookie';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { pino } from 'pino';
import { db } from './db.js';
import { env, isCloud, isTest } from './env.js';
import { pulse, watchChanges } from './lib/pulse.js';
import { website } from './lib/website.js';
import { AppError } from './lib/errors.js';
import { clockHealth } from './lib/clock.js';
import { checkOrigin, clientIp, errorHandler, requireNetwork } from './middleware/http.js';
import { attendance } from './modules/attendance.js';
import { auth } from './modules/auth.js';
import { backups, maintenance } from './modules/backup.js';
import { devices } from './modules/devices.js';
import { employees } from './modules/employees.js';
import { leaves } from './modules/leaves.js';
import { org } from './modules/org.js';
import { dashboard, reports } from './modules/reports.js';
import { announcements, logs, network, notifications, publicRoutes, settings } from './modules/system.js';

export const log = pino({ level: isTest ? 'silent' : env.LOG_LEVEL, redact: ['req.headers.cookie', 'password'] });

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // X-Forwarded-For is believed only when the connection itself comes from the school's own Nginx.
  app.set('trust proxy', env.TRUSTED_PROXIES.split(',').map((s) => s.trim()).filter(Boolean));
  app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } }, crossOriginResourcePolicy: { policy: 'same-origin' } }));
  app.use(clientIp, (req, res, next) => { req.cookies2 = parseCookie(req.headers.cookie ?? ''); res.setHeader('Cache-Control', 'no-store'); next(); });

  // Used by Docker's health check from inside the server; reveals nothing but up or down.
  app.get('/health', async (_req, res) => {
    // The host asks every few seconds. A sleeping cloud database must not be kept awake by that.
    if (isCloud()) return void res.json({ status: 'ok', maintenance: maintenance.active });
    const ok = await db.$queryRaw`SELECT 1`.then(() => true, () => false);
    res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'database unavailable', maintenance: maintenance.active, clockOk: clockHealth.ok });
  });

  const api = express.Router();
  api.use((_req, _res, next) => { if (maintenance.active) throw new AppError(503, 'MAINTENANCE', 'The system is being restored from a backup. Try again in a few minutes.'); next(); });
  api.use(rateLimit({ windowMs: 60_000, limit: isTest ? 100_000 : isCloud() ? 6000 : 600, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => ipKeyGenerator(req.clientIp || '0.0.0.0'), handler: (_q, r) => void r.status(429).json({ success: false, error: { code: 'TOO_MANY_REQUESTS', message: 'Too many requests. Wait a minute and try again.' } }) }));
  // Only a number, from memory. It says nothing about anybody and needs no session.
  api.get('/pulse', (_req, res) => void res.json({ success: true, data: { v: pulse() } }));
  api.use(watchChanges);
  api.use(requireNetwork, checkOrigin, express.json({ limit: '200kb' }));
  api.use('/public', publicRoutes);
  api.use('/auth', auth);
  api.use('/employees', employees);
  api.use('/org', org);
  api.use('/devices', devices);
  api.use('/network', network);
  api.use('/attendance', attendance);
  api.use('/leaves', leaves);
  api.use('/reports', reports);
  api.use('/dashboard', dashboard);
  api.use('/notifications', notifications);
  api.use('/announcements', announcements);
  api.use('/logs', logs);
  api.use('/settings', settings);
  api.use('/backups', backups);
  api.use('/developer', developer);
  api.use(() => { throw new AppError(404, 'NOT_FOUND', 'This address does not exist.'); });
  app.use('/api', api);
  if (env.WEB_DIR) app.use(website(env.WEB_DIR));
  app.use(errorHandler((err, req) => log.error({ err, method: req.method, path: req.path }, 'Request failed')));
  return app;
}
