import os from 'node:os';
import { Router } from 'express';
import multer from 'multer';
import QRCode from 'qrcode';
import { z } from 'zod';
import { db, isConflict, Prisma } from '../db.js';
import { passwordsSeen } from '../lib/passwords.js';
import { env, isCloud } from '../env.js';
import { audit, notify, security } from '../lib/audit.js';
import { clockHealth, localInstant, addDays, now } from '../lib/clock.js';
import { bad, conflict, forbidden, notFound } from '../lib/errors.js';
import { SUPER } from '../lib/permissions.js';
import { assertSensibleAllowRange, clearNetworkCache, evaluate, inCidr, parseCidr } from '../lib/net.js';
import { clearSettingsCache, getSettings, settingsSchema } from '../lib/settings.js';
import { body, can, id, inScope, query, requireReauth, requireUser, route, uuid, zDate } from '../middleware/http.js';
import { imageMime } from './employees.js';

// ---- Public (still limited to the school network) ---------------------------
export const publicRoutes = Router();
publicRoutes.get('/config', route(async () => {
  const s = await getSettings(), logo = await db.brandAsset.findUnique({ where: { key: 'logo' }, select: { updatedAt: true } });
  return { organization: s.organization, branding: s.branding, logoVersion: logo?.updatedAt.getTime() ?? null, minPasswordLength: s.security.minPasswordLength, newestAppOnly: s.security.newestAppOnly, passwordsSeen: await passwordsSeen(), serverTime: now(), cloud: isCloud() };
}));
/** What the server sees as the visitor's own address. The school reads it here to register its connection. */
publicRoutes.get('/address', route(async (req) => ({ ip: req.clientIp })));
publicRoutes.get('/logo', route(async (_req, res) => {
  const l = await db.brandAsset.findUnique({ where: { key: 'logo' } });
  if (!l) throw notFound('Logo');
  res.setHeader('Cache-Control', 'public, max-age=86400').type(l.mime).send(Buffer.from(l.data));
}));
publicRoutes.get('/policies', route(() => db.policy.findMany({ select: { slug: true, title: true, approvedAt: true }, orderBy: { title: 'asc' } })));
publicRoutes.get('/policies/:slug', route(async (req) => {
  const p = await db.policy.findUnique({ where: { slug: String(req.params.slug) }, select: { slug: true, title: true, body: true, version: true, approvedAt: true, updatedAt: true } });
  if (!p) throw notFound('Policy');
  return p;
}));

// ---- Networks ---------------------------------------------------------------
export const network = Router();
network.use(requireUser, can('network.manage'));
network.get('/', route(async (req) => {
  const rows = await db.authorizedNetwork.findMany({ orderBy: [{ kind: 'asc' }, { cidr: 'asc' }] });
  const { security: limits } = await getSettings(), since = new Date(now().getTime() - limits.idleMinutes * 60_000);
  const [attempts, history, online] = await Promise.all([
    db.securityEvent.findMany({ where: { type: 'UNAUTHORIZED_NETWORK_ATTEMPT' }, orderBy: { createdAt: 'desc' }, take: 30 }),
    db.auditLog.findMany({ where: { entity: 'AuthorizedNetwork' }, orderBy: { createdAt: 'desc' }, take: 30 }),
    db.session.findMany({ where: { stage: 'FULL', revokedAt: null, expiresAt: { gt: now() }, lastSeenAt: { gt: since } }, include: { device: { select: { id: true, label: true, platform: true, macAddress: true } }, user: { select: { roleKey: true, employee: { select: { id: true, employeeCode: true, fullName: true } } } } }, orderBy: { lastSeenAt: 'desc' }, take: 300 }),
  ]);
  // The address that phones open first. It shows how to connect, then sends them to the real name.
  const connectUrl = isCloud() ? new URL(env.APP_ORIGIN).origin : env.SERVER_ADDRESS ? `http://${env.SERVER_ADDRESS}` : null;
  return {
    cloud: isCloud(), connectUrl, connectQr: connectUrl && await QRCode.toDataURL(connectUrl, { margin: 1, width: 320 }),
    connected: online.filter((x) => x.user.employee).map((x) => ({ id: x.id, employeeId: x.user.employee!.id, employeeCode: x.user.employee!.employeeCode, fullName: x.user.employee!.fullName, role: x.user.roleKey, deviceId: x.device?.id ?? null, atSchool: evaluate(x.ip ?? '', rows.filter((n) => n.enabled)), device: x.device?.label ?? null, platform: x.device?.platform ?? null, mac: x.device?.macAddress ?? null, ip: x.ip, lastSeenAt: x.lastSeenAt })),
    networks: rows.map((r) => ({ id: r.id, cidr: r.cidr, label: r.label, kind: r.kind, enabled: r.enabled })), yourIp: req.clientIp, hostname: new URL(env.APP_ORIGIN).hostname, serverAddress: env.SERVER_ADDRESS || null, machine: os.hostname(),
    trustedProxies: env.TRUSTED_PROXIES.split(',').filter(Boolean).length, attempts: attempts.map((a) => ({ id: a.id, ip: a.ip, at: a.createdAt })), history: history.map((h) => ({ id: h.id, action: h.action, actor: h.actorLabel, at: h.createdAt, detail: h.detail })),
  };
}));
/** The whole list is replaced at once, so a change that would lock the administrator out can be refused as a unit. */
network.put('/', requireReauth, route(async (req) => {
  const b = body(req, z.object({ networks: z.array(z.object({ cidr: z.string().max(60), label: z.string().trim().min(2, 'Name this network').max(80), kind: z.enum(['ALLOW', 'BLOCK']), enabled: z.boolean() })).min(isCloud() ? 0 : 1).max(100) }));
  const rows = b.networks.map((n) => ({ ...n, cidr: parseCidr(n.cidr).cidr }));
  if (new Set(rows.map((r) => r.cidr)).size !== rows.length) throw bad('The same network is listed twice.');
  rows.filter((r) => r.kind === 'ALLOW').forEach((r) => assertSensibleAllowRange(r.cidr));
  // In the cloud an authorized network only opens attendance, so nobody is locked out by its absence. Blocking yourself is still refused.
  if (isCloud() ? rows.some((r) => r.enabled && r.kind === 'BLOCK' && inCidr(req.clientIp, r.cidr)) : !evaluate(req.clientIp, rows.filter((r) => r.enabled))) throw conflict(`This change would lock you out: your own address ${req.clientIp} would no longer be authorized.`, 'WOULD_LOCK_OUT');
  const old = await db.authorizedNetwork.findMany();
  await db.$transaction(async (tx) => {
    await tx.authorizedNetwork.deleteMany();
    await tx.authorizedNetwork.createMany({ data: rows });
    const brief = (l: typeof rows) => l.map((n) => `${n.kind} ${n.cidr}${n.enabled ? '' : ' (off)'}`);
    await audit(req, { action: 'NETWORK_CONFIGURATION_CHANGED', entity: 'AuthorizedNetwork', detail: { previous: brief(old), current: brief(rows) } }, tx);
    await security(req, 'NETWORK_CONFIGURATION_CHANGED', { severity: 'WARNING' }, tx);
  });
  clearNetworkCache();
}));

// ---- Notifications ----------------------------------------------------------
export const notifications = Router();
notifications.use(requireUser);
notifications.get('/', route(async (req) => ({
  unread: await db.notification.count({ where: { userId: req.auth!.user.id, readAt: null } }),
  items: await db.notification.findMany({ where: { userId: req.auth!.user.id }, orderBy: { createdAt: 'desc' }, take: 200, omit: { userId: true, dedupeKey: true } }),
})));
notifications.get('/count', route(async (req) => ({ unread: await db.notification.count({ where: { userId: req.auth!.user.id, readAt: null } }) })));
notifications.post('/read', route(async (req) => {
  const { ids } = body(req, z.object({ ids: z.array(uuid).max(200).optional() }));
  await db.notification.updateMany({ where: { userId: req.auth!.user.id, readAt: null, id: ids && { in: ids } }, data: { readAt: now() } });
}));

// ---- Announcements ----------------------------------------------------------
export const announcements = Router();
announcements.use(requireUser);
announcements.get('/', route(async (req) => {
  const { user, employee } = req.auth!, publisher = req.auth!.permissions.has('announcements.publish');
  const { manage } = query(req, z.object({ manage: z.string().optional() }));
  const mine: Prisma.AnnouncementWhereInput = { withdrawnAt: null, AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now() } }] }, { OR: [{ audience: 'ALL' }, { audience: 'ROLE', roleKey: user.roleKey }, ...(employee.departmentId ? [{ audience: 'DEPARTMENT' as const, departmentIds: { has: employee.departmentId } }] : [])] }] };
  const all = manage && publisher && (user.roleKey === 'SUPER_ADMIN' ? {} : { createdById: user.id });
  return db.announcement.findMany({ where: all || mine, orderBy: { createdAt: 'desc' }, take: 100, omit: { createdById: true } });
}));
announcements.post('/', can('announcements.publish'), route(async (req) => {
  const b = body(req, z.object({ title: z.string().trim().min(3, 'Enter a title').max(140), body: z.string().trim().min(3, 'Write the announcement').max(5000), maintenance: z.boolean().default(false), audience: z.enum(['ALL', 'ROLE', 'DEPARTMENT']), roleKey: z.enum(['SUPER_ADMIN', 'ADMIN', 'EMPLOYEE']).nullish(), departmentIds: z.array(uuid).default([]), expiresOn: zDate.nullish() }));
  if (b.audience === 'ROLE' && !b.roleKey) throw bad('Choose a role.');
  if (b.audience === 'DEPARTMENT' && !b.departmentIds.length) throw bad('Choose at least one department.');
  const scope = req.auth!.departments;
  if (scope !== 'ALL' && (b.audience !== 'DEPARTMENT' || b.departmentIds.some((d) => !scope.includes(d)))) throw forbidden('You can only publish to the departments you are authorized for.');
  const expiresAt = b.expiresOn ? localInstant(addDays(b.expiresOn, 1), '00:00') : null;
  if (expiresAt && expiresAt <= now()) throw bad('The last day to show this cannot be in the past.');
  const { expiresOn: _x, ...data } = b;
  await db.$transaction(async (tx) => {
    const a = await tx.announcement.create({ data: { ...data, roleKey: b.audience === 'ROLE' ? b.roleKey : null, departmentIds: b.audience === 'DEPARTMENT' ? b.departmentIds : [], expiresAt, createdById: req.auth!.user.id, createdByName: req.auth!.employee.fullName, createdAt: now() } });
    const users = await tx.user.findMany({ where: { status: 'ACTIVE', ...(b.audience === 'ROLE' ? { roleKey: b.roleKey! } : b.audience === 'DEPARTMENT' ? { employee: { departmentId: { in: b.departmentIds } } } : {}) }, select: { id: true } });
    await notify(users.map((u) => u.id), { type: b.maintenance ? 'MAINTENANCE' : 'ANNOUNCEMENT', title: b.title, body: b.body.slice(0, 200), link: '/announcements' }, tx);
    await audit(req, { action: 'ANNOUNCEMENT_PUBLISHED', entity: 'Announcement', entityId: a.id, detail: { title: b.title, audience: b.audience, recipients: users.length } }, tx);
  });
}));
announcements.post('/:id/withdraw', can('announcements.publish'), route(async (req) => {
  const a = await db.announcement.findUnique({ where: { id: id(req) } });
  if (!a || (a.createdById !== req.auth!.user.id && req.auth!.user.roleKey !== 'SUPER_ADMIN')) throw notFound('Announcement');
  await db.announcement.update({ where: { id: a.id }, data: { withdrawnAt: now() } });
  await audit(req, { action: 'ANNOUNCEMENT_WITHDRAWN', entity: 'Announcement', entityId: a.id, detail: { title: a.title } });
}));

// ---- Logs -------------------------------------------------------------------
export const logs = Router();
logs.use(requireUser, can('logs.view'));
const zLog = z.object({ from: zDate.optional(), to: zDate.optional(), type: z.string().max(60).optional(), q: z.string().max(80).optional(), page: z.coerce.number().int().min(1).default(1) });
const SIZE = 50;
const period = (q: { from?: string; to?: string }) => ({ gte: q.from ? localInstant(q.from, '00:00') : undefined, lt: q.to ? localInstant(addDays(q.to, 1), '00:00') : undefined });
logs.get('/security', route(async (req) => {
  const q = query(req, zLog), scope = req.auth!.departments === 'ALL' ? {} : { userId: { in: (await db.employee.findMany({ where: inScope(req.auth!), select: { userId: true } })).map((e) => e.userId) } };
  const where: Prisma.SecurityEventWhereInput = { AND: [scope, { createdAt: period(q), type: q.type }, q.q ? { OR: [{ identifier: { contains: q.q, mode: 'insensitive' } }, { ip: { contains: q.q } }] } : {}] };
  const [total, rows] = await Promise.all([db.securityEvent.count({ where }), db.securityEvent.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * SIZE, take: SIZE })]);
  return { total, page: q.page, size: SIZE, rows };
}));
logs.get('/audit', route(async (req) => {
  if (req.auth!.departments !== 'ALL') throw forbidden('The audit log covers the whole school and needs access to all departments.');
  const q = query(req, zLog), like = { contains: q.q, mode: 'insensitive' as const };
  const where: Prisma.AuditLogWhereInput = { createdAt: period(q), action: q.type, OR: q.q ? [{ actorLabel: like }, { action: like }, { reason: like }, { ip: { contains: q.q } }] : undefined };
  const [total, rows] = await Promise.all([db.auditLog.count({ where }), db.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * SIZE, take: SIZE })]);
  return { total, page: q.page, size: SIZE, rows };
}));

// ---- Settings, branding, policies ------------------------------------------
export const settings = Router();
settings.use(requireUser, can('settings.manage'));
settings.get('/', route(async () => ({ settings: await getSettings(), clock: clockHealth, timezone: 'Asia/Karachi', timeServer: env.NTP_SERVER || null })));
settings.put('/', requireReauth, route(async (req) => {
  const old = await getSettings(), b = body(req, settingsSchema);
  if (b.security.superPhoneByPassword !== old.security.superPhoneByPassword && req.auth!.user.roleKey !== SUPER) throw forbidden('Only a Super Administrator can change how Super Administrators sign in.');
  const see = b.security.seePasswords; if (see !== old.security.seePasswords && req.auth!.user.roleKey !== SUPER) throw forbidden('Only a Super Administrator can change who sees passwords.');
  await db.$transaction(async (tx) => {
    for (const [key, value] of Object.entries(b)) await tx.systemSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
    if (isCloud() && old.security.seePasswords && !see) { await tx.user.updateMany({ data: { passwordEnc: null } }); await tx.passwordRequest.updateMany({ data: { passwordEnc: null } }); }
    const diff = Object.entries(b).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify((old as any)[k])).map(([k]) => k);
    await audit(req, { action: 'SETTINGS_CHANGED', entity: 'SystemSetting', detail: { sections: diff, previous: Object.fromEntries(diff.map((k) => [k, (old as any)[k]])), current: Object.fromEntries(diff.map((k) => [k, (b as any)[k]])) } }, tx);
  });
  clearSettingsCache();
}));
settings.put('/logo', requireReauth, multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } }).single('file'), route(async (req) => {
  if (!req.file) throw bad('Choose an image.');
  // Stored byte for byte: the official logo is never altered.
  const data = { mime: imageMime(req.file.buffer), data: new Uint8Array(req.file.buffer) };
  await db.brandAsset.upsert({ where: { key: 'logo' }, create: { key: 'logo', ...data }, update: data });
  await audit(req, { action: 'LOGO_CHANGED', entity: 'BrandAsset' });
}));
settings.put('/policies/:slug', route(async (req) => {
  const b = body(req, z.object({ title: z.string().trim().min(3).max(120), body: z.string().trim().min(20).max(30_000), approve: z.boolean().default(false) })), slug = String(req.params.slug);
  const old = await db.policy.findUnique({ where: { slug } });
  if (!old) throw notFound('Policy');
  const changed = old.body !== b.body || old.title !== b.title;
  await db.policy.update({ where: { slug }, data: { title: b.title, body: b.body, version: changed ? { increment: 1 } : undefined, approvedAt: b.approve ? now() : changed ? null : undefined, approvedById: b.approve ? req.auth!.user.id : changed ? null : undefined } });
  await audit(req, { action: b.approve ? 'POLICY_APPROVED' : 'POLICY_UPDATED', entity: 'Policy', entityId: slug, detail: { version: old.version + (changed ? 1 : 0) } });
}));
export { isConflict };
