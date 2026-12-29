import type { Request } from 'express';
import { db, Prisma, type Tx } from '../db.js';
import { SUPER } from './permissions.js';
import { now } from './clock.js';

const SECRET = /password|secret|token|challenge|hash|credential(?!Id)|cookie|totp|mfa/i;
/** Belt and braces: secrets are never passed here, and anything that looks like one is removed. */
export function redact(v: unknown): any {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'bigint') return Number(v);
  if (Array.isArray(v)) return v.map(redact);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => !SECRET.test(k)).map(([k, x]) => [k, redact(x)]));
  return v;
}

export interface AuditInput { action: string; entity: string; entityId?: string | null; reason?: string | null; result?: string; detail?: unknown }
export async function audit(req: Request | null, input: AuditInput, tx: Tx = db) {
  const a = req?.auth;
  await tx.auditLog.create({ data: {
    ...input, detail: input.detail === undefined ? undefined : redact(input.detail), createdAt: now(),
    actorUserId: (a?.viewer ?? a)?.user.id, actorLabel: a ? `${(a.viewer ?? a).employee.fullName} (${(a.viewer ?? a).employee.employeeCode})${a.viewer ? `, looking at ${a.employee.employeeCode}` : ''}` : 'Server', ip: req?.clientIp ?? null,
  } });
}

type Severity = 'INFO' | 'WARNING' | 'CRITICAL';
export async function security(req: Request | null, type: string, o: { result?: string; severity?: Severity; userId?: string; identifier?: string; detail?: unknown } = {}, tx: Tx = db) {
  // At sign-in nobody is known to the request yet. The log still names the account.
  const known = o.identifier ?? (req?.auth?.viewer ?? req?.auth)?.employee.employeeCode, identifier = known ?? (o.userId ? (await tx.employee.findUnique({ where: { userId: o.userId }, select: { employeeCode: true } }))?.employeeCode : undefined);
  await tx.securityEvent.create({ data: {
    type, result: o.result ?? 'SUCCESS', severity: o.severity ?? 'INFO', userId: o.userId ?? (req?.auth?.viewer ?? req?.auth)?.user.id,
    identifier, ip: req?.clientIp ?? null, createdAt: now(),
    detail: o.detail === undefined ? undefined : redact(o.detail),
  } });
}

export interface NotifyInput { type: string; title: string; body: string; link?: string; dedupeKey?: string }
export async function notify(userIds: string | string[], n: NotifyInput, tx: Tx = db) {
  const ids = [...new Set([userIds].flat())];
  if (!ids.length) return;
  await tx.notification.createMany({ skipDuplicates: true, data: ids.map((userId) => ({ ...n, userId, createdAt: now(), dedupeKey: n.dedupeKey ? `${n.dedupeKey}:${userId}` : undefined })) });
}
/** Notifies Super Administrators, plus administration staff holding the permission and able to see the employee. */
export async function notifyAdmins(permission: string | null, n: NotifyInput, departmentId?: string | null, exceptUserId?: string, tx: Tx = db) {
  const who: Prisma.UserWhereInput[] = [{ roleKey: SUPER }];
  if (permission) who.push({
    roleKey: 'ADMIN',
    AND: [
      { OR: [{ permissions: { some: { permissionKey: permission } } }, { role: { permissions: { some: { permissionKey: permission } } } }] },
      { OR: [{ allDepartments: true }, ...(departmentId ? [{ scopes: { some: { departmentId } } }] : [])] },
    ],
  });
  const users = await tx.user.findMany({ where: { status: 'ACTIVE', OR: who, id: exceptUserId ? { not: exceptUserId } : undefined }, select: { id: true } });
  await notify(users.map((u) => u.id), n, tx);
}
