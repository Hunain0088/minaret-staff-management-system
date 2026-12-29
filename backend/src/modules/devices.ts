import { Router, type Request } from 'express';
import { z } from 'zod';
import { db, type Tx } from '../db.js';
import type { Device, DeviceStatus } from '../generated/prisma/client.js';
import { audit, notify, security } from '../lib/audit.js';
import { now } from '../lib/clock.js';
import { isPrivateMac, keepAddress } from '../lib/mac.js';
import { conflict, forbidden, notFound } from '../lib/errors.js';
import { SUPER } from '../lib/permissions.js';
import { body, can, checkReauth, id, inScope, requireUser, route, zReason } from '../middleware/http.js';

const WORKING = { in: ['APPROVED', 'ACTIVE'] as DeviceStatus[] };
/** Everybody works on one device. A Super Administrator may use two, for example a computer and a phone. */
export const deviceLimit = (roleKey: string) => (roleKey === SUPER ? 2 : 1);
const isPhone = (platform: string) => /^(Android|iPhone|iPad)\b/.test(platform);
type Working = Pick<Device, 'id' | 'platform' | 'createdAt'>;
/** The working device that ends when this one is approved, or none while there is still room. Never the device the approval comes from; the same kind goes first. */
export function replacedBy<T extends Working>(working: T[], d: Pick<Device, 'platform'>, roleKey: string, using?: string | null): T | null {
  if (working.length < deviceLimit(roleKey)) return null;
  const order = (x: T) => (x.id === using ? 2 : 0) + (isPhone(x.platform) === isPhone(d.platform) ? 0 : 1);
  return [...working].sort((a, b) => order(a) - order(b) || +a.createdAt - +b.createdAt)[0] ?? null;
}

/** "next" is the device that takes over: its own waiting page stays open. So does the other working device of a Super Administrator. */
export async function revokeDevice(tx: Tx, req: Request | null, d: Device, reason: string, next?: Device) {
  await tx.device.update({ where: { id: d.id }, data: { status: 'REVOKED', revokedAt: now(), revokedReason: reason } });
  await tx.deviceCredential.updateMany({ where: { deviceId: d.id }, data: { disabledAt: now() } });
  await tx.deviceRegistrationRequest.updateMany({ where: { deviceId: d.id, status: 'PENDING' }, data: { status: 'CANCELLED' } });
  const keep = [...(next ? [next.id] : []), ...(await tx.device.findMany({ where: { userId: d.userId, status: WORKING }, select: { id: true } })).map((x) => x.id)];
  await tx.session.updateMany({ where: { userId: d.userId, revokedAt: null, ...(keep.length ? { OR: [{ deviceId: null }, { deviceId: { notIn: keep } }] } : {}) }, data: { revokedAt: now(), revokedReason: next ? `You were signed out because a new device (${next.label}) was approved for your account.` : 'Your device authorization was removed. Contact administration.' } });
  await security(req, 'DEVICE_REVOKED', { userId: d.userId, severity: 'WARNING', detail: { deviceId: d.id, reason } }, tx);
}

/** Approval of a new device ends the old one at the same moment, on the website and on the server alike. */
export async function approveDevice(tx: Tx, req: Request | null, d: Device) {
  const { roleKey } = await tx.user.findUniqueOrThrow({ where: { id: d.userId }, select: { roleKey: true } }), using = req?.auth?.session.deviceId;
  let working = await tx.device.findMany({ where: { userId: d.userId, status: WORKING } });
  for (let old = replacedBy(working, d, roleKey, using); old; old = replacedBy(working, d, roleKey, using)) { await revokeDevice(tx, req, old, 'Replaced by a newly approved device', d); working = working.filter((x) => x.id !== old!.id); }
  const { count } = await tx.device.updateMany({ where: { id: d.id, status: 'PENDING' }, data: { status: 'APPROVED', second: working.some((x) => !x.second) } });
  if (!count) throw conflict('This request was already decided.');
}

export const devices = Router();
devices.use(requireUser, can('devices.manage'));
devices.get('/', route(async (req) => {
  const rows = await db.device.findMany({ where: { user: { employee: inScope(req.auth!) } }, include: { request: true, addresses: { orderBy: { until: 'desc' }, take: 20 }, credential: { select: { syncable: true } }, user: { include: { employee: { include: { department: true } } } } }, orderBy: { createdAt: 'desc' } });
  return rows.map((d) => ({
    id: d.id, employeeId: d.user.employee!.id, employeeCode: d.user.employee!.employeeCode, fullName: d.user.employee!.fullName, department: d.user.employee!.department?.name ?? null, role: d.user.roleKey,
    label: d.label, platform: d.platform, status: d.status, macAddress: d.macAddress, privateMac: isPrivateMac(d.macAddress), ipAddress: d.ipAddress, addressSetAt: d.addressSetAt,
    sameMac: d.macAddress && ['PENDING', 'APPROVED', 'ACTIVE'].includes(d.status) ? rows.filter((x) => x.userId !== d.userId && x.macAddress === d.macAddress && ['PENDING', 'APPROVED', 'ACTIVE'].includes(x.status)).map((x) => x.user.employee!.fullName) : [], enrolledAt: d.enrolledAt, lastVerifiedAt: d.lastVerifiedAt, lastLoginAt: d.user.lastLoginAt, revokedAt: d.revokedAt, revokedReason: d.revokedReason,
    addressRequest: d.newState === 'PENDING' ? { macAddress: d.newMac, privateMac: isPrivateMac(d.newMac), ipAddress: d.newIp, code: d.newCode, at: d.newAt, sameMac: rows.filter((x) => x.userId !== d.userId && x.macAddress === d.newMac && ['APPROVED', 'ACTIVE'].includes(x.status)).map((x) => x.user.employee!.fullName) } : null,
    addresses: d.addresses,
    syncable: d.credential?.syncable ?? null, requestedAt: d.createdAt, requestType: d.request?.type, verificationCode: d.status === 'PENDING' ? d.request?.verificationCode : undefined, requestIp: d.request?.requestIp, own: d.userId === req.auth!.user.id, current: d.id === req.auth!.session.deviceId,
    replaces: d.status === 'PENDING' ? replacedBy(rows.filter((x) => x.userId === d.userId && WORKING.in.includes(x.status)), d, d.user.roleKey, req.auth!.session.deviceId)?.label ?? null : null,
  }));
}));

/** "own": a Super Administrator may add and remove the own second device, after entering the password again on a device that already works. */
async function load(req: Request, own = false) {
  const d = await db.device.findFirst({ where: { id: id(req), user: { employee: inScope(req.auth!) } }, include: { user: { include: { employee: true } } } });
  if (!d) throw notFound('Device');
  if (own && d.userId === req.auth!.user.id && req.auth!.user.roleKey === SUPER && !req.auth!.viewer && d.id !== req.auth!.session.deviceId) checkReauth(req);
  else if (d.userId === req.auth!.user.id) throw forbidden('You cannot manage your own device. The other Super Administrator must do it.', 'SELF_APPROVAL');
  if (d.user.roleKey !== 'EMPLOYEE' && req.auth!.user.roleKey !== SUPER) throw forbidden('Only a Super Administrator can manage this device.');
  return d;
}
devices.get('/:id/activity', route(async (req) => {
  const d = await db.device.findFirst({ where: { id: id(req), user: { employee: inScope(req.auth!) } } });
  if (!d) throw notFound('Device');
  const [events, attendance] = await Promise.all([
    db.securityEvent.findMany({ where: { detail: { path: ['deviceId'], equals: d.id } }, orderBy: { createdAt: 'desc' }, take: 50 }),
    db.attendanceEvent.findMany({ where: { deviceId: d.id }, orderBy: { occurredAt: 'desc' }, take: 50 }),
  ]);
  return [...events.map((e) => ({ id: e.id, at: e.createdAt, type: e.type, ip: e.ip })), ...attendance.map((e) => ({ id: e.id, at: e.occurredAt, type: e.type, ip: e.ip }))].sort((a, b) => +b.at - +a.at).slice(0, 60);
}));
devices.post('/:id/decision', route(async (req) => {
  const b = body(req, z.object({ approve: z.boolean(), reason: z.string().trim().max(500).optional() }).refine((v) => v.approve || (v.reason ?? '').length >= 5, { path: ['reason'], message: 'Give a reason for rejecting' })), d = await load(req, true), own = d.userId === req.auth!.user.id;
  await db.$transaction(async (tx) => {
    if (b.approve) await approveDevice(tx, req, d);
    else if (!(await tx.device.updateMany({ where: { id: d.id, status: 'PENDING' }, data: { status: 'REJECTED' } })).count) throw conflict('This request was already decided.');
    // Approved with the password on a device that already passed the authenticator: the code is not asked a second time. An approval by somebody else does not count for this.
    if (b.approve && own && req.auth!.device?.mfaVerifiedAt) await tx.device.update({ where: { id: d.id }, data: { mfaVerifiedAt: now() } });
    const request = await tx.deviceRegistrationRequest.update({ where: { deviceId: d.id }, data: { status: b.approve ? 'APPROVED' : 'REJECTED', decidedById: req.auth!.user.id, decidedAt: now(), decisionReason: b.reason } });
    await security(req, b.approve ? 'DEVICE_APPROVED' : 'DEVICE_REJECTED', { userId: d.userId, identifier: d.user.employee!.employeeCode, ...(own ? { severity: 'WARNING' as const } : {}), detail: { deviceId: d.id, type: request.type, ...(own ? { cause: 'Decided by the owner of the account on a registered device, with the password' } : {}) } }, tx);
    await audit(req, { action: b.approve ? 'DEVICE_APPROVED' : 'DEVICE_REJECTED', entity: 'Device', entityId: d.id, reason: b.reason, detail: { employeeCode: d.user.employee!.employeeCode, label: d.label, type: request.type } }, tx);
    await notify(d.userId, { type: 'DEVICE_DECISION', title: `Device ${b.approve ? 'approved' : 'rejected'}`, body: b.approve ? `"${d.label}" was approved.` : `"${d.label}" was not approved: ${b.reason}` }, tx);
  });
}));
/** A new address seen at sign-in. Approved: it replaces the old one, which stays in the history. Rejected: the old one stays valid. Attendance and all other records are never touched. */
devices.post('/:id/address-decision', route(async (req) => {
  const { approve } = body(req, z.object({ approve: z.boolean() })), d = await load(req);
  await db.$transaction(async (tx) => {
    const { count } = await tx.device.updateMany({ where: { id: d.id, status: 'ACTIVE', newState: 'PENDING', newMac: d.newMac, newIp: d.newIp }, data: approve ? { macAddress: d.newMac, ipAddress: d.newIp, addressSetAt: now(), newMac: null, newIp: null, newCode: null, newAt: null, newState: null } : { newState: 'REJECTED' } });
    if (!count) throw conflict('This request was already decided or has changed.');
    if (approve) await keepAddress(tx, d, req.auth!.user.id);
    const detail = { employeeCode: d.user.employee!.employeeCode, label: d.label, previousMac: d.macAddress, previousIp: d.ipAddress, newMac: d.newMac, newIp: d.newIp };
    await security(req, approve ? 'NEW_ADDRESS_APPROVED' : 'NEW_ADDRESS_REJECTED', { userId: d.userId, identifier: d.user.employee!.employeeCode, detail: { deviceId: d.id } }, tx);
    await audit(req, { action: approve ? 'DEVICE_ADDRESS_APPROVED' : 'DEVICE_ADDRESS_REJECTED', entity: 'Device', entityId: d.id, detail }, tx);
    await notify(d.userId, { type: 'DEVICE_DECISION', title: approve ? 'New address approved' : 'New address rejected', body: `"${d.label}", ${d.newIp}` }, tx);
  });
}));
/** The phone is the same, but its Wi-Fi address changed. The next sign-in with the device credential records the new one. */
devices.post('/:id/accept-address', route(async (req) => {
  const { reason } = body(req, z.object({ reason: zReason })), d = await load(req);
  if (!['APPROVED', 'ACTIVE'].includes(d.status)) throw conflict('This device is not active.');
  await db.$transaction(async (tx) => {
    await keepAddress(tx, d, req.auth!.user.id);
    await tx.device.update({ where: { id: d.id }, data: { macAddress: null, ipAddress: null, addressSetAt: null, newMac: null, newIp: null, newCode: null, newAt: null, newState: null } });
    await audit(req, { action: 'DEVICE_ADDRESS_RESET', entity: 'Device', entityId: d.id, reason, detail: { employeeCode: d.user.employee!.employeeCode, label: d.label, previousMac: d.macAddress, previousIp: d.ipAddress } }, tx);
    await notify(d.userId, { type: 'DEVICE_DECISION', title: 'New Wi-Fi address accepted', body: 'Sign in again on your registered device to finish.' }, tx);
  });
}));
/** Used for revoking and for replacing: the employee can then request a new device, which again needs approval. */
devices.post('/:id/revoke', route(async (req) => {
  const b = body(req, z.object({ reason: zReason, replacement: z.boolean().default(false) })), d = await load(req, true);
  if (!['APPROVED', 'ACTIVE'].includes(d.status)) throw conflict('This device is not active.');
  await db.$transaction(async (tx) => {
    await revokeDevice(tx, req, d, b.reason);
    await audit(req, { action: b.replacement ? 'DEVICE_REPLACEMENT_STARTED' : 'DEVICE_REVOKED', entity: 'Device', entityId: d.id, reason: b.reason, detail: { employeeCode: d.user.employee!.employeeCode, label: d.label } }, tx);
  });
}));
