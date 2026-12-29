import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { stringifySetCookie } from 'cookie';
import { z } from 'zod';
import { db, type Prisma } from '../db.js';
import { env, isCloud } from '../env.js';
import { audit, security } from '../lib/audit.js';
import { now } from '../lib/clock.js';
import { safeEqual, sha256 } from '../lib/crypto.js';
import { AppError, bad, forbidden } from '../lib/errors.js';
import { checkAddress } from '../lib/mac.js';
import { isAuthorizedIp, isBlockedIp, normalizeIp } from '../lib/net.js';
import { PERMISSIONS, SUPER } from '../lib/permissions.js';
import { getSettings } from '../lib/settings.js';

const sessionInclude = {
  user: { include: { employee: true, permissions: true, scopes: true, role: { include: { permissions: true } } } },
  device: { include: { credential: true } },
} satisfies Prisma.SessionInclude;
type LoadedSession = Prisma.SessionGetPayload<{ include: typeof sessionInclude }>;

export interface Auth {
  session: Omit<LoadedSession, 'user' | 'device'>;
  user: LoadedSession['user'];
  employee: NonNullable<LoadedSession['user']['employee']>;
  device: LoadedSession['device'];
  permissions: Set<string>;
  departments: 'ALL' | string[];
  /** The Super Administrator behind the screen, while looking at someone else's account. "user" and "employee" are then the other person. */
  viewer?: { user: LoadedSession['user']; employee: NonNullable<LoadedSession['user']['employee']> };
}
declare global {
  namespace Express {
    interface Request { auth?: Auth; clientIp: string; cookies2: Record<string, string | undefined>; networkOk: boolean }
  }
}

export const EXPIRED = 'Your session expired. Please sign in again.';
export const SESSION_COOKIE = '__Host-msms_session';
export const DEVICE_COOKIE = '__Host-msms_device';
const cookieBase = { httpOnly: true, secure: true, sameSite: 'strict', path: '/' } as const;
export function setCookie(res: Response, name: string, value: string, maxAge?: number) {
  res.append('Set-Cookie', stringifySetCookie({ name, value, ...cookieBase, maxAge }));
}
/** One browser may hold the secrets of several accounts, when an administrator approved that. The latest comes first. */
export const deviceTokens = (req: Request) => (req.cookies2[DEVICE_COOKIE] ?? '').split('.').filter(Boolean);
export const setDeviceCookie = (req: Request, res: Response, token: string) => setCookie(res, DEVICE_COOKIE, [...new Set([token, ...deviceTokens(req)])].slice(0, 6).join('.'), 400 * 86_400);
export const clearSessionCookie = (res: Response) => setCookie(res, SESSION_COOKIE, '', 0);

/** req.ip only honours X-Forwarded-For when the direct peer is listed in TRUSTED_PROXIES. */
export const clientIp: RequestHandler = (req, _res, next) => {
  // In the cloud every visitor comes through the host's front door, which writes the true address into this header and drops a forged one.
  req.clientIp = normalizeIp(isCloud() && env.CLIENT_IP_HEADER ? String(req.headers[env.CLIENT_IP_HEADER.toLowerCase()] ?? '').trim() : req.ip); next(); };

const seen = new Map<string, number>();
/** Limits repeated identical log entries so a broken or hostile device cannot flood the log. */
export function once(key: string, ms = 60_000) {
  const t = Date.now();
  if (seen.size > 5000) seen.clear();
  if ((seen.get(key) ?? 0) > t - ms) return false;
  seen.set(key, t);
  return true;
}

export const requireNetwork: RequestHandler = async (req, _res, next) => {
  if (isCloud() ? !!req.clientIp && !(await isBlockedIp(req.clientIp)) : await isAuthorizedIp(req.clientIp)) return next();
  if (once(`net:${req.clientIp}`))
    await security(req, 'UNAUTHORIZED_NETWORK_ATTEMPT', { result: 'BLOCKED', severity: 'WARNING', detail: { method: req.method, path: req.path } });
  throw new AppError(403, 'NETWORK_UNAUTHORIZED', 'This device is not on the authorized school network.');
};

/** Set by the Windows server, which phones reach directly and may open by its IP address. Behind a proxy only the configured name counts. */
export const direct = { on: false };
const NAMED = new URL(env.APP_ORIGIN).origin;
/** Is this request addressed to the very IP address it arrived at? Nobody else can make a phone send that. */
export const ownAddress = (req: Pick<Request, 'headers' | 'socket'>) => { const name = (req.headers.host ?? '').replace(/:\d+$/, ''), here = normalizeIp(req.socket.localAddress); return !!name && name === here && !here.startsWith('127.'); };
/** The address of this website as the browser sees it: the name, or the IP address of the server. */
export const siteOrigin = (req: Pick<Request, 'headers' | 'socket'>) => (direct.on && ownAddress(req) ? `https://${req.headers.host}` : NAMED);

/** Refuses state-changing requests started by another website. */
export const checkOrigin: RequestHandler = (req, _res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (origin && origin !== siteOrigin(req)) throw forbidden('This request came from another website and was refused.', 'ORIGIN_REFUSED');
  next();
};

export async function loadAuth(req: Request): Promise<Auth> {
  const own = await loadOwn(req);
  if (!own.session.viewAsUserId || own.session.stage !== 'FULL') return own;
  const target = own.user.roleKey === SUPER ? await db.user.findUnique({ where: { id: own.session.viewAsUserId }, include: sessionInclude.user.include }) : null;
  if (!target?.employee || target.roleKey === SUPER) { await db.session.update({ where: { id: own.session.id }, data: { viewAsUserId: null } }); return own; }
  const device = await db.device.findFirst({ where: { userId: target.id }, include: { credential: true }, orderBy: { createdAt: 'desc' } });
  return { session: own.session, user: target, employee: target.employee, device: device ?? { ...own.device!, label: 'No device', platform: '', enrolledAt: null, lastVerifiedAt: null }, ...rights(target), viewer: { user: own.user, employee: own.employee } };
}
/** What an account may do. */
function rights(user: LoadedSession['user']): Pick<Auth, 'permissions' | 'departments'> {
  const isSuper = user.roleKey === SUPER, superOnly = new Set(PERMISSIONS.filter((p) => p.superOnly).map((p) => p.key));
  return { permissions: new Set(isSuper ? PERMISSIONS.map((p) => p.key) : user.roleKey === 'ADMIN' ? [...user.role.permissions, ...user.permissions].map((p) => p.permissionKey).filter((k) => !superOnly.has(k)) : []), departments: isSuper || user.allDepartments ? 'ALL' : user.scopes.map((s) => s.departmentId) };
}
async function loadOwn(req: Request): Promise<Auth> {
  const token = req.cookies2[SESSION_COOKIE];
  if (!token) throw new AppError(401, 'SESSION_REQUIRED', 'Please sign in.');
  const row = await db.session.findUnique({ where: { tokenHash: sha256(token) }, include: sessionInclude });
  if (!row) throw new AppError(401, 'SESSION_REQUIRED', 'Please sign in.');
  if (row.revokedAt) throw new AppError(401, 'SESSION_REVOKED', row.revokedReason ?? 'Your session was ended. Please sign in again.');
  const t = now(), cfg = await getSettings();
  if (row.expiresAt <= t || (row.stage === 'FULL' && t.getTime() - row.lastSeenAt.getTime() > cfg.security.idleMinutes * 60_000)) {
    await db.session.updateMany({ where: { id: row.id, revokedAt: null }, data: { revokedAt: t, revokedReason: EXPIRED } });
    throw new AppError(401, 'SESSION_EXPIRED', EXPIRED);
  }
  const { user, device, ...session } = row;
  if (user.status !== 'ACTIVE' || !user.employee) throw new AppError(401, 'ACCOUNT_INACTIVE', 'This account is not active. Contact administration.');
  if (row.stage === 'FULL' && device?.status !== 'ACTIVE') throw new AppError(401, 'DEVICE_UNAUTHORIZED', 'This device is no longer authorized.');
  // The session moved to another address: only the registered phone may take it along.
  if (row.stage === 'FULL' && device && row.ip !== req.clientIp) {
    try { await checkAddress(req, device); } catch (e) {
      await db.session.updateMany({ where: { id: row.id, revokedAt: null }, data: { revokedAt: t, revokedReason: 'This session was used from a different device address.' } });
      throw e instanceof AppError ? new AppError(401, e.code, e.message) : e;
    }
    await db.session.update({ where: { id: row.id }, data: { ip: req.clientIp } });
  }
  // Background polling must not keep an unattended session alive.
  if (!req.headers['x-background'] && t.getTime() - row.lastSeenAt.getTime() > 60_000)
    await db.session.update({ where: { id: row.id }, data: { lastSeenAt: t } });
  return { session, user, employee: user.employee, device, ...rights(user) };
}

export function checkCsrf(req: Request) {
  if (['GET', 'HEAD'].includes(req.method)) return;
  if (!safeEqual(String(req.headers['x-csrf-token'] ?? ''), req.auth!.session.csrfToken)) throw forbidden('Security check failed. Reload the page and try again.', 'CSRF_FAILED');
}

/** A session at any of the given sign-in stages. */
export const requireStage = (...stages: string[]): RequestHandler => async (req, res, next) => {
  req.auth = await loadAuth(req);
  checkCsrf(req);
  // Opening a notice while looking must not mark it as read for the person.
  if (req.auth.viewer && req.method === 'POST' && req.originalUrl.split('?')[0] === '/api/notifications/read') return void res.json({ success: true, data: null });
  // Looking is allowed, acting is not: attendance, passwords and requests must always come from the person.
  if (req.auth.viewer && !['GET', 'HEAD'].includes(req.method) && !['/api/auth/view-as/stop', '/api/leaves/preview'].includes(req.originalUrl.split('?')[0])) throw new AppError(403, 'VIEW_ONLY', `You are only looking at the account of ${req.auth.employee.fullName}. Go back to your own account to make changes.`);
  if (!stages.includes(req.auth.session.stage)) throw new AppError(403, 'WRONG_STAGE', 'Complete the previous sign-in step first.', { stage: req.auth.session.stage });
  next();
};
/** A completely signed-in user on an approved device. */
export const requireUser = requireStage('FULL');

export const can = (...keys: string[]): RequestHandler => async (req, _res, next) => {
  if (keys.some((k) => req.auth!.permissions.has(k))) return next();
  if (once(`acl:${req.auth!.user.id}:${req.path}`))
    await security(req, 'ACCESS_DENIED', { result: 'BLOCKED', severity: 'WARNING', detail: { method: req.method, path: req.originalUrl.split('?')[0] } });
  throw forbidden();
};

/** Dangerous actions need the password (and authenticator code, for Super Administrators) entered in the last 5 minutes. */
/** Lists leave the portal as files only in the hands of a Super Administrator. Everybody else reads them on the screen. */
export const isSuper = (req: Request) => req.auth!.user.roleKey === SUPER && !req.auth!.viewer;
export function filesOnlyForSuper(req: Request) { if (!isSuper(req)) throw forbidden('Only a Super Administrator can download Excel and other files.'); }
export function checkReauth(req: Request) {
  const at = req.auth!.session.reauthAt;
  if (!at || now().getTime() - at.getTime() > 5 * 60_000) throw forbidden('Confirm your identity to continue.', 'REAUTH_REQUIRED');
}
export const requireReauth: RequestHandler = (req, _res, next) => { checkReauth(req); next(); };

export const route = (fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler => async (req, res) => {
  const data = await fn(req, res);
  if (!res.headersSent) res.json({ success: true, data: data ?? null });
};
/** The checking library has words of its own for a field that was left empty. Nobody outside should read them. */
const plain = (m: string) => (/^Invalid UUID/.test(m) ? 'Choose one from the list' : /^Invalid (option|input)|^Invalid enum/.test(m) ? 'Choose or enter a valid value' : /^Too (small|big)|^Unrecognized/.test(m) ? 'This value is not allowed here' : m);
export function body<T extends z.ZodType>(req: Request, schema: T): z.infer<T> {
  const r = schema.safeParse(req.body ?? {});
  if (!r.success) throw bad('Check the highlighted fields.', r.error.issues.map((i) => ({ field: i.path.join('.'), message: plain(i.message) })));
  return r.data;
}
export function query<T extends z.ZodType>(req: Request, schema: T): z.infer<T> {
  const r = schema.safeParse(req.query);
  if (!r.success) throw bad('Invalid filter.', r.error.issues.map((i) => ({ field: i.path.join('.'), message: plain(i.message) })));
  return r.data;
}
export const uuid = z.uuid();
export const id = (req: Request, name = 'id') => {
  const r = uuid.safeParse(req.params[name]);
  if (!r.success) throw bad('Invalid identifier.');
  return r.data;
};
export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a valid date').refine((d) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d), 'Enter a valid date');
export const zTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Enter a valid time');
export const zReason = z.string().trim().min(5, 'Give a reason of at least 5 characters').max(1000);

/** Limits employee queries to the departments this account may see. */
export const inScope = (a: Auth): Prisma.EmployeeWhereInput => (a.departments === 'ALL' ? {} : { departmentId: { in: a.departments } });
export async function scopedEmployee(req: Request, employeeId: string) {
  const e = await db.employee.findFirst({ where: { id: employeeId, ...inScope(req.auth!) }, include: { user: true } });
  if (!e) throw new AppError(404, 'NOT_FOUND', 'Employee was not found.');
  return e;
}

export function errorHandler(log: (e: unknown, req: Request) => void) {
  return (err: any, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return res.end();
    if (err instanceof AppError) {
      if (err.status === 401 && err.code !== 'SESSION_REQUIRED') clearSessionCookie(res);
      return void res.status(err.status).json({ success: false, error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err?.type === 'entity.parse.failed') return void res.status(400).json({ success: false, error: { code: 'INVALID_REQUEST', message: 'The request could not be read.' } });
    if (err?.type === 'entity.too.large' || err?.code === 'LIMIT_FILE_SIZE') return void res.status(413).json({ success: false, error: { code: 'TOO_LARGE', message: 'The file or request is too large.' } });
    log(err, req);
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Something went wrong on the server. Nothing was saved. Try again, or contact administration.' } });
  };
}
export { audit };
