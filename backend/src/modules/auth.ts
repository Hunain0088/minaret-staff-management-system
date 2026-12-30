import { Router, type Request, type Response } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import QRCode from 'qrcode';
import { z } from 'zod';
import { db, lock, type Tx } from '../db.js';
import { env, isCloud, isTest } from '../env.js';
import { audit, notify, notifyAdmins, security } from '../lib/audit.js';
import { now } from '../lib/clock.js';
import { decrypt, dummyHash, encrypt, hashPassword, newTotpSecret, outdatedHash, randomToken, sha256, verificationCode, verifyPassword, verifyTotp } from '../lib/crypto.js';
import { AppError, bad, conflict, forbidden } from '../lib/errors.js';
import { SUPER } from '../lib/permissions.js';
import { DEVELOPER, featuresOf } from '../lib/features.js';
import { addressChanged, checkAddress, macOf, takenBy } from '../lib/mac.js';
import { checkPasswordRules, storedPassword } from '../lib/passwords.js';
import { isAuthorizedIp } from '../lib/net.js';
import { getSettings } from '../lib/settings.js';
import { body, checkCsrf, clearSessionCookie, deviceTokens, EXPIRED, loadAuth, once, requireStage, siteOrigin, requireUser, route, SESSION_COOKIE, setCookie, setDeviceCookie } from '../middleware/http.js';
import { approveDevice, replacedBy } from './devices.js';
import type { Session, User, Device, SessionStage } from '../generated/prisma/client.js';

const NO_NEW = { newMac: null, newIp: null, newCode: null, newAt: null, newState: null } as const;
/** While this names a Super Administrator, that person's next device needs no approval. Written only from the server's own configuration. */
export const SETUP = 'state.setup';
const LIVE = ['PENDING', 'APPROVED', 'ACTIVE'] as const;

const loginLimiter = rateLimit({
  windowMs: 5 * 60_000,
  // Behind the school's connection hundreds of people share one internet address.
  limit: async (req) => (isTest ? 10_000 : isCloud() && (await isAuthorizedIp(req.clientIp)) ? 200 : 30), skipSuccessfulRequests: true, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.clientIp || '0.0.0.0'),
  handler: (_req, res) => void res.status(429).json({ success: false, error: { code: 'TOO_MANY_ATTEMPTS', message: 'Too many attempts from this device. Wait 5 minutes and try again.' } }),
});

const unauthorizedDevice = (m = 'This account can only be used on its registered device.') => new AppError(403, 'DEVICE_UNAUTHORIZED', m);

async function createSession(tx: Tx, req: Request, res: Response, o: { userId: string; stage: SessionStage; deviceId?: string | null; minutes: number; byDevice?: boolean }) {
  const token = randomToken();
  const session = await tx.session.create({ data: {
    tokenHash: sha256(token), csrfToken: randomToken(), userId: o.userId, stage: o.stage, deviceId: o.deviceId, byDevice: o.byDevice ?? false, ip: req.clientIp,
    createdAt: now(), lastSeenAt: now(), expiresAt: new Date(now().getTime() + o.minutes * 60_000),
  } });
  setCookie(res, SESSION_COOKIE, token);
  return session;
}

/**
 * Decides the next sign-in step after the password has been verified.
 * The browser's device cookie shows whether this is the same browser that asked for registration.
 */
async function nextStage(req: Request, user: User): Promise<{ stage: SessionStage; device: Device | null }> {
  const secrets = deviceTokens(req).map(sha256), live = await db.device.findMany({ where: { userId: user.id, status: { in: [...LIVE] } } });
  const here = live.find((d) => secrets.includes(d.tokenHash));
  if (!here) return { stage: 'DEVICE_REQUEST', device: null };
  return { stage: here.status === 'ACTIVE' ? 'DEVICE_VERIFY' : here.status === 'APPROVED' ? 'DEVICE_ENROLL' : 'DEVICE_PENDING', device: here };
}
/** One computer or phone, one account: a device that already works for somebody cannot open or register another account. Asked only after the right password. */
async function refuseTaken(req: Request, who: { userId: string; employeeCode: string }, mac?: string | null) {
  const taken = await takenBy(who.userId, { mac: mac === undefined ? await macOf(req.clientIp) : mac, ip: req.clientIp }, deviceTokens(req).map(sha256));
  if (!taken) return;
  await security(req, 'UNAUTHORIZED_DEVICE_ATTEMPT', { result: 'BLOCKED', severity: 'WARNING', userId: who.userId, identifier: who.employeeCode, detail: { cause: 'The device already belongs to another account', deviceOf: taken.user.employee?.employeeCode } });
  if (once(`taken:${who.userId}`, 10 * 60_000)) await notify(who.userId, { type: 'UNAUTHORIZED_ACCESS', title: 'Sign-in refused', body: 'Your password was used on a device that belongs to somebody else. It was refused. Change your password if this was not you.', link: '/me/profile' });
  throw new AppError(403, 'DEVICE_TAKEN', 'This device is registered for another account. Sign in on your own phone or computer.');
}
/** The registered device, but with a new network address: an administrator approves or rejects it. Until then the old address stays valid. */
async function askForAddress(req: Request, d: Device, mac: string, who: { userId: string; employeeCode: string; fullName: string; departmentId: string | null }) {
  const same = d.newState === 'PENDING' && d.newMac === mac && d.newIp === req.clientIp && d.newCode;
  await db.device.update({ where: { id: d.id }, data: { newMac: mac, newIp: req.clientIp, newCode: same || verificationCode(), newAt: now(), newState: 'PENDING' } });
  if (same) return;
  await security(req, 'NEW_ADDRESS_REQUESTED', { result: 'PENDING', severity: 'WARNING', userId: who.userId, identifier: who.employeeCode, detail: { deviceId: d.id, cause: 'The registered device has a new address. It needs approval.', seenMac: mac, registeredMac: d.macAddress, registeredIp: d.ipAddress } });
  await notifyAdmins('devices.manage', { type: 'DEVICE_REQUEST', title: 'New address', body: `${who.fullName} (${who.employeeCode}) signed in on "${d.label}" with a new address, ${req.clientIp}. Approve or reject it.`, link: '/admin/device-requests' }, who.departmentId, who.userId);
}
const stageMinutes = (s: SessionStage) => (s === 'DEVICE_PENDING' ? 60 : 10);

async function recordFailure(req: Request, user: User, cause: string) {
  const { security: cfg } = await getSettings();
  // Atomic increment: parallel guesses cannot slip under the limit.
  const u = await db.user.update({ where: { id: user.id }, data: { failedLoginCount: { increment: 1 } } });
  await security(req, 'LOGIN_FAILED', { result: 'FAILED', severity: 'WARNING', userId: user.id, detail: { cause, attempt: u.failedLoginCount } });
  if (u.failedLoginCount < cfg.maxFailedLogins) return false;
  await db.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil: new Date(now().getTime() + cfg.lockoutMinutes * 60_000) } });
  await security(req, 'ACCOUNT_LOCKED', { result: 'BLOCKED', severity: 'CRITICAL', userId: user.id });
  await notifyAdmins(null, { type: 'UNAUTHORIZED_ACCESS', title: 'Account locked', body: 'An account was locked after repeated failed sign-ins. See the security log.', link: '/admin/security-logs' });
  return true;
}
const lockedError = (until: Date) => new AppError(423, 'ACCOUNT_LOCKED', 'This account is temporarily locked after repeated failed sign-ins.', { until });

async function elevate(req: Request, res: Response, deviceId: string) {
  const cfg = (await getSettings()).security, a = req.auth!;
  return db.$transaction(async (tx) => {
    await lock(tx, `user:${a.user.id}`);
    // The other device of a Super Administrator stays signed in.
    const other = a.user.roleKey === SUPER ? (await tx.device.findMany({ where: { userId: a.user.id, status: 'ACTIVE', id: { not: deviceId } }, select: { id: true } })).map((d) => d.id) : [];
    await tx.session.updateMany({ where: { userId: a.user.id, revokedAt: null, ...(other.length ? { OR: [{ deviceId: null }, { deviceId: { notIn: other } }, { stage: { not: 'FULL' } }] } : {}) }, data: { revokedAt: now(), revokedReason: 'Signed in again. Only one session can be active.' } });
    const s = await createSession(tx, req, res, { userId: a.user.id, stage: 'FULL', deviceId, minutes: cfg.sessionHours * 60 });
    const byDevice = a.session.byDevice;
    // Signed in with the authenticator set up: from now on every new device needs an approval.
    if (a.user.roleKey === SUPER) await tx.systemSetting.deleteMany({ where: { key: SETUP, value: { equals: a.user.id } } });
    if (!byDevice) await tx.device.update({ where: { id: deviceId }, data: { passwordAt: now() } });
    // Without the password, the count of wrong passwords stays as it is.
    await tx.user.update({ where: { id: a.user.id }, data: { lastLoginAt: now(), ...(byDevice ? {} : { failedLoginCount: 0, lockedUntil: null }) } });
    await security(req, 'LOGIN_SUCCESS', { detail: { deviceId, ...(byDevice ? { cause: 'Opened by the registered phone, without the password' } : {}) } }, tx);
    await security(req, 'SESSION_CREATED', { detail: { sessionId: s.id } }, tx);
    return s;
  });
}
async function setStage(s: { id: string }, stage: SessionStage, deviceId?: string | null) {
  await db.session.update({ where: { id: s.id }, data: { stage, deviceId, challenge: null, expiresAt: new Date(now().getTime() + stageMinutes(stage) * 60_000) } });
}
/** After the device is proven everyone is signed in. A Super Administrator enters the authenticator code once on each new device. */
async function afterDevice(req: Request, res: Response, deviceId: string) {
  const { user, session } = req.auth!;
  const device = await db.device.findUniqueOrThrow({ where: { id: deviceId } });
  const byPassword = PHONE.test(device.platform) && !!device.mfaVerifiedAt && (await getSettings()).security.superPhoneByPassword;
  if (user.roleKey !== SUPER || byPassword || (user.mfaEnabledAt && device.mfaVerifiedAt)) { await elevate(req, res, deviceId); return { stage: 'FULL' }; }
  const stage: SessionStage = user.mfaEnabledAt ? 'MFA_VERIFY' : 'MFA_SETUP';
  await setStage(session, stage, deviceId);
  return { stage };
}

// ---- Device key -------------------------------------------------------------
export async function issueChallenge(session: Pick<Session, 'id'>, purpose: string, challenge: string) {
  await db.session.update({ where: { id: session.id }, data: { challenge, challengePurpose: purpose, challengeExpiresAt: new Date(Date.now() + 5 * 60_000) } });
}
/** A challenge works once, for one purpose, within five minutes. */
async function takeChallenge(sessionId: string, purpose: string) {
  const s = await db.session.findUnique({ where: { id: sessionId } });
  if (!s?.challenge || s.challengePurpose !== purpose || !s.challengeExpiresAt || s.challengeExpiresAt.getTime() < Date.now())
    throw bad('The device check timed out. Try again.');
  const { count } = await db.session.updateMany({ where: { id: sessionId, challenge: s.challenge }, data: { challenge: null, challengePurpose: null } });
  if (count !== 1) throw bad('This device check was already used. Try again.');
  return s.challenge;
}
/**
 * Every browser keeps a private key that cannot be copied out of it. It signs a one-time challenge at sign-in and at each check-in and check-out,
 * without asking the person anything. The purpose and the address of the portal are part of what is signed.
 */
const keyId = (spki: Buffer) => createHash('sha256').update(spki).digest('base64url');
function signedBy(req: Request, spki: Buffer, signature: string, purpose: string, challenge: string) {
  try { return verifySignature('sha256', Buffer.from(`${purpose}|${siteOrigin(req)}|${challenge}`), { key: createPublicKey({ key: spki, format: 'der', type: 'spki' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')); } catch { return false; }
}
const zNewKey = z.object({ publicKey: z.string().max(300), signature: z.string().max(200) });
/** Only the one kind of key that browsers make here. */
function newKey(req: Request, b: unknown, purpose: string, challenge: string) {
  const v = zNewKey.safeParse(b); if (!v.success) return null;
  const spki = Buffer.from(v.data.publicKey, 'base64url');
  try { const k = createPublicKey({ key: spki, format: 'der', type: 'spki' }); if (k.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null; } catch { return null; }
  return signedBy(req, spki, v.data.signature, purpose, challenge) ? spki : null;
}
export const zProof = z.object({ id: z.string().max(100).optional(), publicKey: z.string().max(300).optional(), signature: z.string().max(200) });
export async function assertionOptions(req: Request, deviceId: string, purpose: string) {
  const c = await db.deviceCredential.findFirst({ where: { deviceId, disabledAt: null, device: { status: 'ACTIVE' } } });
  if (!c) throw unauthorizedDevice();
  const challenge = randomToken();
  await issueChallenge(req.auth!.session, purpose, challenge);
  return { challenge, purpose, origin: siteOrigin(req), id: c.kind === 'KEY' ? c.credentialId.split('.')[1] : null };
}
export async function verifyAssertion(req: Request, deviceId: string, purpose: string, proof: z.infer<typeof zProof>) {
  const challenge = await takeChallenge(req.auth!.session.id, purpose);
  const c = await db.deviceCredential.findFirst({ where: { deviceId, disabledAt: null, device: { status: 'ACTIVE', userId: req.auth!.user.id } }, include: { device: true } });
  let ok = false;
  if (c?.kind === 'KEY') ok = signedBy(req, Buffer.from(c.publicKey), proof.signature, purpose, challenge);
  else if (c && deviceTokens(req).some((x) => sha256(x) === c.device.tokenHash)) {
    // Registered by an earlier version: the browser proves itself with its own secret and stores its new key.
    const spki = newKey(req, proof, purpose, challenge);
    if (spki) { await db.deviceCredential.update({ where: { id: c.id }, data: { kind: 'KEY', credentialId: `${deviceId}.${keyId(spki)}`, publicKey: new Uint8Array(spki), syncable: false } }); await security(req, 'DEVICE_REGISTERED', { detail: { deviceId, cause: 'Key of the earlier version replaced' } }); ok = true; }
  }
  if (!ok) {
    await security(req, 'UNAUTHORIZED_DEVICE_ATTEMPT', { result: 'BLOCKED', severity: 'WARNING', detail: { cause: 'Device key check failed', purpose } });
    throw unauthorizedDevice('The device check failed. Use your own registered device.');
  }
  await db.device.update({ where: { id: deviceId }, data: { lastVerifiedAt: now() } });
}

// ---- Routes -----------------------------------------------------------------
async function describe(req: Request) {
  const a = req.auth!, cfg = await getSettings();
  const device = a.session.deviceId ? await db.device.findUnique({ where: { id: a.session.deviceId }, include: { request: true } }) : null;
  const full = a.session.stage === 'FULL', replaces = a.session.stage === 'DEVICE_REQUEST' ? replacedBy(await db.device.findMany({ where: { userId: a.user.id, status: 'ACTIVE' } }), { platform: '' }, a.user.roleKey) : null;
  return {
    stage: a.session.stage, csrfToken: a.session.csrfToken, serverTime: now(), idleMinutes: cfg.security.idleMinutes,
    minPasswordLength: cfg.security.minPasswordLength,
    features: full ? await featuresOf(a) : [], payrollStartDay: cfg.attendance.payrollStartDay,
    user: { main: (a.user.superAdminSlot === 1 || a.user.superAdminSlot === DEVELOPER) && !a.viewer, developer: a.user.superAdminSlot === DEVELOPER && !a.viewer, id: a.user.id, employeeId: a.employee.id, employeeCode: a.employee.employeeCode, fullName: a.employee.fullName, role: a.user.roleKey, permissions: full ? [...a.permissions] : [], attendanceExempt: a.employee.attendanceExempt, category: a.employee.category, designation: full && a.employee.designationId ? (await db.designation.findUnique({ where: { id: a.employee.designationId } }))?.name ?? null : null },
    viewer: a.viewer ? { fullName: a.viewer.employee.fullName, employeeCode: a.viewer.employee.employeeCode } : null,
    replaces: replaces?.label ?? null,
    device: device && { label: device.label, status: device.status, verificationCode: device.status === 'PENDING' ? device.request?.verificationCode : device.newState === 'PENDING' ? device.newCode : undefined, newAddress: device.newState === 'PENDING' },
  };
}

export const PASSWORD_REQUEST_MS = 24 * 3_600_000;
/** The Employee ID, or the full name when only one person has it. */
async function findAccount(entered: string) {
  const code = entered.toUpperCase().slice(0, 60);
  if (/^[A-Z]{2,6}-\d+$/.test(code)) return db.employee.findUnique({ where: { employeeCode: code }, include: { user: true } });
  const named = await db.employee.findMany({ where: { fullName: { equals: entered.replace(/\s+/g, ' ').replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' }, user: { status: { not: 'ARCHIVED' } } }, include: { user: true }, take: 2 });
  return named.length === 1 ? named[0] : null;
}

export const auth = Router();

/** Name or ID with its password. Wrong passwords count towards the lock, wherever they are entered. */
async function checkCredentials(req: Request, employeeId: string, password: string) {
  const code = employeeId.toUpperCase().slice(0, 60);
  const invalid = new AppError(401, 'INVALID_CREDENTIALS', 'The name, Employee ID or password is incorrect. If someone else has the same name, use your Employee ID.');
  const emp = await findAccount(employeeId);
  if (!emp) {
    await verifyPassword(await dummyHash, password);
    await security(req, 'LOGIN_FAILED', { result: 'FAILED', severity: 'WARNING', identifier: code, detail: { cause: 'Unknown or shared name, or unknown Employee ID' } });
    throw invalid;
  }
  const { user } = emp;
  // On the internet a stranger could keep an account locked on purpose. Its own registered device may still try, within the limit above.
  const own = isCloud() && !!(await db.device.count({ where: { userId: user.id, status: 'ACTIVE', tokenHash: { in: deviceTokens(req).map(sha256) } } }));
  if (user.lockedUntil && user.lockedUntil > now() && !own) {
    if (once(`lock:${user.id}`)) await security(req, 'LOGIN_FAILED', { result: 'BLOCKED', severity: 'WARNING', userId: user.id, identifier: code, detail: { cause: 'Account locked' } });
    throw lockedError(user.lockedUntil);
  }
  req.auth = undefined;
  if (!(await verifyPassword(user.passwordHash, password))) {
    if (await recordFailure(req, user, 'Wrong password')) throw lockedError((await db.user.findUniqueOrThrow({ where: { id: user.id } })).lockedUntil!);
    throw invalid;
  }
  if (user.status !== 'ACTIVE') {
    await security(req, 'LOGIN_FAILED', { result: 'BLOCKED', severity: 'WARNING', userId: user.id, identifier: code, detail: { cause: `Account ${user.status.toLowerCase()}` } });
    throw new AppError(403, 'ACCOUNT_INACTIVE', 'This account is not active. Contact administration.');
  }
  return emp;
}
auth.post('/login', loginLimiter, route(async (req, res) => {
  const { employeeId, password } = body(req, z.object({ employeeId: z.string().trim().min(1, 'Enter your name or Employee ID').max(100), password: z.string().min(1, 'Enter your password').max(200) }));
  const emp = await checkCredentials(req, employeeId, password), { user } = emp;
  let { stage, device } = await nextStage(req, user);
  if (stage !== 'DEVICE_VERIFY') await refuseTaken(req, emp);
  if (stage === 'DEVICE_VERIFY') {
    const { mac, changed } = await addressChanged(req, device!);
    if (changed) { await askForAddress(req, device!, mac!, emp); stage = 'DEVICE_PENDING'; }
    else { await checkAddress(req, device!); if (device!.newState) await db.device.update({ where: { id: device!.id }, data: NO_NEW }); }
  } else if (stage === 'DEVICE_REQUEST') {
    await security(req, 'NEW_DEVICE_LOGIN', { result: 'PENDING', severity: 'WARNING', userId: user.id, identifier: emp.employeeCode, detail: { cause: 'Correct password on a new device. It needs approval.' } });
    if (await db.device.count({ where: { userId: user.id, status: 'ACTIVE' } }) && once(`dev:${user.id}`, 10 * 60_000)) await notify(user.id, { type: 'UNAUTHORIZED_ACCESS', title: 'New login detected', body: 'Your password was used on another device. It cannot open your account without approval. Change your password if this was not you.', link: '/me/profile' });
  }
  if (outdatedHash(user.passwordHash)) await db.user.updateMany({ where: { id: user.id, passwordHash: user.passwordHash }, data: { passwordHash: await hashPassword(password) } });
  const s = await db.$transaction((tx) => createSession(tx, req, res, { userId: user.id, stage, deviceId: device?.id, minutes: stageMinutes(stage) }));
  await db.user.update({ where: { id: user.id }, data: { failedLoginCount: 0 } });
  return { stage: s.stage };
}));

const PHONE = /^(Android|iPhone|iPad)\b/;
/**
 * The registered phone of an employee opens the portal by itself: its secret names the device here, and its key must still sign the challenge
 * that follows. The password is needed again after signing out, after an administrator ended the session or changed the account, and after
 * some days. Administrators always use their password, because their accounts can approve and change others.
 */
auth.post('/device/auto', route(async (req, res) => {
  const no = { signedIn: false }, days = (await getSettings()).security.phoneSignInDays, tokens = deviceTokens(req);
  // Several accounts on one phone: the person has to say which one.
  if (!days || tokens.length === 0) return no;
  const found = await db.device.findMany({ where: { tokenHash: { in: tokens.map(sha256) }, status: 'ACTIVE' }, include: { user: { include: { employee: true } } } }), d = found[0];
  if (found.length !== 1 || !PHONE.test(d.platform) || d.user.roleKey !== 'EMPLOYEE' || d.user.status !== 'ACTIVE' || !d.user.employee || (d.user.lockedUntil && d.user.lockedUntil > now())) return no;
  if (!d.passwordAt || now().getTime() - d.passwordAt.getTime() > days * 86_400_000) return no;
  // Only when the last session simply ran out or the browser was closed. Every other end was meant.
  const last = await db.session.findFirst({ where: { userId: d.userId, stage: 'FULL' }, orderBy: { createdAt: 'desc' } });
  if (!last || last.deviceId !== d.id || (last.revokedAt && last.revokedReason !== EXPIRED)) return no;
  req.auth = undefined;
  let stage: SessionStage = 'DEVICE_VERIFY';
  try {
    const { mac, changed } = await addressChanged(req, d);
    if (changed) {
      // Rejected once: only a sign-in with the password asks again.
      if (d.newState === 'REJECTED' && d.newMac === mac) return no;
      await askForAddress(req, d, mac!, { userId: d.userId, employeeCode: d.user.employee.employeeCode, fullName: d.user.employee.fullName, departmentId: d.user.employee.departmentId }); stage = 'DEVICE_PENDING';
    } else { await checkAddress(req, d); if (d.newState) await db.device.update({ where: { id: d.id }, data: NO_NEW }); }
  } catch (e) { if (e instanceof AppError) return no; throw e; }
  await db.$transaction((tx) => createSession(tx, req, res, { userId: d.userId, stage, deviceId: d.id, minutes: stageMinutes(stage), byDevice: true }));
  return { signedIn: true };
}));

// ---- Forgotten password -----------------------------------------------------
const forgotLimiter = rateLimit({
  windowMs: 15 * 60_000, limit: isTest ? 10_000 : 6, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => ipKeyGenerator(req.clientIp || '0.0.0.0'),
  handler: (_req, res) => void res.status(429).json({ success: false, error: { code: 'TOO_MANY_ATTEMPTS', message: 'Too many requests from this device. Wait 15 minutes and try again.' } }),
});
/** The answer is the same whether or not the account exists, so nobody can use this to find out who works here. */
auth.post('/forgot', forgotLimiter, route(async (req) => {
  const b = body(req, z.object({ employeeId: z.string().trim().min(1, 'Enter your name or Employee ID').max(100), newPassword: z.string().max(200), platform: z.string().trim().max(120).default('Unknown') }));
  await checkPasswordRules(b.newPassword, b.employeeId, b.employeeId);
  const emp = await findAccount(b.employeeId), token = randomToken(), code = verificationCode(), stored = await storedPassword(b.newPassword, 'EMPLOYEE');
  if (!emp || emp.user.status !== 'ACTIVE' || emp.user.roleKey === SUPER) {
    await security(req, 'PASSWORD_RESET_REQUESTED', { result: 'FAILED', severity: 'WARNING', identifier: b.employeeId.slice(0, 60), detail: { cause: emp ? 'Not possible for this account' : 'Unknown or shared name, or unknown Employee ID' } });
    return { token, code };
  }
  await db.$transaction(async (tx) => {
    await lock(tx, `user:${emp.userId}`);
    await tx.passwordRequest.updateMany({ where: { userId: emp.userId, status: 'PENDING' }, data: { status: 'CANCELLED', passwordHash: null, passwordEnc: null } });
    await tx.passwordRequest.create({ data: { userId: emp.userId, tokenHash: sha256(token), code, ip: req.clientIp, platform: b.platform, createdAt: now(), ...stored } });
    await security(req, 'PASSWORD_RESET_REQUESTED', { userId: emp.userId, identifier: emp.employeeCode }, tx);
    await notifyAdmins(null, { type: 'PASSWORD_REQUEST', title: 'Forgot password', body: `${emp.fullName} (${emp.employeeCode}) asks for a new password, address ${req.clientIp}. Compare the code before you approve.`, link: '/admin/accounts' }, null, undefined, tx);
  });
  return { token, code };
}));
/**
 * The person still knows the old password, so the new one works at once, on any device and without an approval: the school decided this.
 * It opens nothing by itself: signing in on a device that is not registered still needs an approval. Super Administrators need their registered device.
 */
auth.post('/forgot/change', loginLimiter, route(async (req) => {
  const b = body(req, z.object({ employeeId: z.string().trim().min(1, 'Enter your name or Employee ID').max(100), oldPassword: z.string().min(1, 'Enter your old password').max(200), newPassword: z.string().max(200) }));
  const emp = await checkCredentials(req, b.employeeId, b.oldPassword), { user } = emp;
  await checkNewPassword(b.newPassword, user, emp.employeeCode, emp.fullName, user.roleKey);
  const known = !!(await db.device.count({ where: { userId: user.id, status: 'ACTIVE', tokenHash: { in: deviceTokens(req).map(sha256) } } }));
  if (!known && user.roleKey === SUPER) throw forbidden('A Super Administrator changes the password on a registered device.', 'NOT_REGISTERED');
  const stored = await storedPassword(b.newPassword, user.roleKey);
  await db.$transaction(async (tx) => {
    await lock(tx, `user:${user.id}`);
    // Only while the old password is still the one that was checked.
    const { count } = await tx.user.updateMany({ where: { id: user.id, passwordHash: user.passwordHash }, data: { ...stored, mustChangePassword: false, tempPasswordExpiresAt: null, passwordChangedAt: now(), failedLoginCount: 0 } });
    if (!count) throw conflict('The password was changed a moment ago. Sign in with the new one.');
    await tx.passwordRequest.updateMany({ where: { userId: user.id, status: 'PENDING' }, data: { status: 'CANCELLED', passwordHash: null, passwordEnc: null } });
    await tx.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: now(), revokedReason: 'Your password was changed. Sign in with the new one.' } });
    await security(req, 'PASSWORD_CHANGED', { userId: user.id, identifier: emp.employeeCode, ...(known ? {} : { severity: 'WARNING' as const }), detail: { cause: `With the old password, on the sign-in page${known ? '' : ', on a device that is not registered'}` } }, tx);
    await notify(user.id, { type: 'PASSWORD_CHANGED', title: 'Password changed', body: 'Your password was changed. Tell administration immediately if this was not you.' }, tx);
  });
  return { changed: true };
}));
auth.post('/forgot/status', route(async (req) => {
  const { token } = body(req, z.object({ token: z.string().max(200) })), r = await db.passwordRequest.findUnique({ where: { tokenHash: sha256(token) } });
  return { status: !r ? 'PENDING' : r.status === 'PENDING' && r.createdAt.getTime() < now().getTime() - PASSWORD_REQUEST_MS ? 'CANCELLED' : r.status };
}));

auth.get('/session', route(async (req) => {
  req.auth = await loadAuth(req);
  const { session, user } = req.auth;
  // The waiting page polls here; move on as soon as an administrator has decided.
  if (session.stage === 'DEVICE_PENDING') {
    const d = await db.device.findUnique({ where: { id: session.deviceId! }, include: { request: true } });
    if (d?.status === 'ACTIVE' && d.newState !== 'REJECTED') { if (d.newState !== 'PENDING') { await setStage(session, 'DEVICE_VERIFY'); session.stage = 'DEVICE_VERIFY'; } }
    else if (d?.status === 'ACTIVE') {
      await db.session.update({ where: { id: session.id }, data: { revokedAt: now(), revokedReason: 'New address rejected' } });
      throw new AppError(401, 'DEVICE_REJECTED', 'The new address of this device was not approved.');
    }
    else if (d?.status === 'APPROVED') { await setStage(session, 'DEVICE_ENROLL'); session.stage = 'DEVICE_ENROLL'; }
    else if (d?.status !== 'PENDING') {
      await db.session.update({ where: { id: session.id }, data: { revokedAt: now(), revokedReason: 'Device request rejected' } });
      throw new AppError(401, 'DEVICE_REJECTED', `Your device request was not approved.${d?.request?.decisionReason ? ` Reason: ${d.request.decisionReason}` : ''}`);
    }
  }
  void user;
  return describe(req);
}));

/** Back from another account to the administrator's own. */
auth.post('/view-as/stop', requireUser, route(async (req) => {
  const a = req.auth!; if (!a.viewer) return;
  await db.session.update({ where: { id: a.session.id }, data: { viewAsUserId: null } });
  await audit(req, { action: 'ACCOUNT_VIEW_ENDED', entity: 'Employee', entityId: a.employee.id, detail: { employeeCode: a.employee.employeeCode } });
}));

auth.post('/logout', route(async (req, res) => {
  try {
    req.auth = await loadAuth(req);
    checkCsrf(req);
    await db.session.updateMany({ where: { id: req.auth.session.id, revokedAt: null }, data: { revokedAt: now(), revokedReason: 'Signed out' } });
    await security(req, 'SESSION_REVOKED', { detail: { cause: 'Signed out' } });
  } catch (e) { if (!(e instanceof AppError) || e.status !== 401) throw e; }
  clearSessionCookie(res);
}));

export async function checkNewPassword(pw: string, u: { passwordHash: string }, code: string, name: string, role: string) {
  await checkPasswordRules(pw, code, name, { strict: role === SUPER });
  if (await verifyPassword(u.passwordHash, pw)) throw bad('Choose a password different from the current one.');
}

auth.post('/change-password', loginLimiter, requireUser, route(async (req) => {
  const { user, employee } = req.auth!;
  const b = body(req, z.object({ currentPassword: z.string().max(200).optional(), newPassword: z.string().max(200) }));
  if (!(await verifyPassword(user.passwordHash, b.currentPassword ?? ''))) {
    await recordFailure(req, user, 'Wrong current password while changing password');
    throw bad('Your current password is incorrect.');
  }
  await checkNewPassword(b.newPassword, user, employee.employeeCode, employee.fullName, user.roleKey);
  await db.user.update({ where: { id: user.id }, data: { ...(await storedPassword(b.newPassword, user.roleKey)), mustChangePassword: false, tempPasswordExpiresAt: null, passwordChangedAt: now() } });
  await security(req, 'PASSWORD_CHANGED');
  await notify(user.id, { type: 'PASSWORD_CHANGED', title: 'Password changed', body: 'Your password was changed. Tell administration immediately if this was not you.' });
}));

auth.post('/device/request', requireStage('DEVICE_REQUEST'), route(async (req, res) => {
  const { user, employee, session } = req.auth!;
  const b = body(req, z.object({ label: z.string().trim().min(2, 'Name this device').max(60), platform: z.string().trim().max(120).default('Unknown') }));
  const token = randomToken(), mac = await macOf(req.clientIp);
  await refuseTaken(req, { userId: user.id, employeeCode: employee.employeeCode }, mac);
  if (!mac && (await getSettings()).security.addressCheck !== 'OFF') throw new AppError(403, 'ADDRESS_UNREADABLE', 'The server could not read the Wi-Fi address of this device, so it cannot be registered. Tell administration.');
  const device = await db.$transaction(async (tx) => {
    await lock(tx, `user:${user.id}`);
    // A newer request takes the place of one that was never finished. The working device stays until an administrator approves this one.
    const stale = (await tx.device.findMany({ where: { userId: user.id, status: { in: ['PENDING', 'APPROVED'] } }, select: { id: true } })).map((d) => d.id);
    await tx.device.updateMany({ where: { id: { in: stale } }, data: { status: 'REVOKED', revokedAt: now(), revokedReason: 'A newer request was sent' } });
    await tx.deviceRegistrationRequest.updateMany({ where: { deviceId: { in: stale }, status: 'PENDING' }, data: { status: 'CANCELLED' } });
    const previous = await tx.device.count({ where: { userId: user.id, enrolledAt: { not: null } } });
    const ends = replacedBy(await tx.device.findMany({ where: { userId: user.id, status: 'ACTIVE' } }), b, user.roleKey);
    const d = await tx.device.create({ data: {
      userId: user.id, label: b.label, platform: b.platform, tokenHash: sha256(token), createdAt: now(), macAddress: mac, ipAddress: req.clientIp, addressSetAt: mac ? now() : null,
      request: { create: { type: previous ? 'REPLACEMENT' : 'INITIAL', verificationCode: verificationCode(), requestIp: req.clientIp, createdAt: now() } },
    } });
    await security(req, 'DEVICE_REGISTRATION_REQUESTED', { detail: { deviceId: d.id, type: previous ? 'REPLACEMENT' : 'INITIAL' } }, tx);
    await notifyAdmins('devices.manage', { type: 'DEVICE_REQUEST', title: 'New login detected', body: `${employee.fullName} (${employee.employeeCode}) wants to sign in on "${b.label}", address ${req.clientIp}. ${ends ? 'If you approve, the old device is signed out.' : previous ? 'The other device keeps working.' : 'This is the first device.'}`, link: '/admin/device-requests' }, employee.departmentId, user.id, tx);
    // The very first Super Administrator, or one recovered by the owner of the server: nobody else could approve.
    if (user.roleKey === SUPER && (await tx.systemSetting.findUnique({ where: { key: SETUP } }))?.value === user.id) {
      await approveDevice(tx, req, d);
      await tx.deviceRegistrationRequest.updateMany({ where: { deviceId: d.id }, data: { status: 'APPROVED', decidedAt: now() } });
      await security(req, 'DEVICE_APPROVED', { severity: 'WARNING', detail: { deviceId: d.id, cause: 'First device after setup or recovery by the owner of the server' } }, tx);
    }
    // Switched on by a Super Administrator in the settings. The computer is never the one that ends: with no room beside it, an approval is needed as usual.
    else if (user.roleKey === SUPER && PHONE.test(b.platform) && (!ends || PHONE.test(ends.platform)) && (await getSettings()).security.superPhoneByPassword) {
      // This session belongs to the new phone from here on, so that ending the earlier phone does not end it too.
      await tx.session.update({ where: { id: session.id }, data: { deviceId: d.id } });
      await approveDevice(tx, req, d);
      await tx.device.update({ where: { id: d.id }, data: { mfaVerifiedAt: now() } });
      await tx.deviceRegistrationRequest.updateMany({ where: { deviceId: d.id }, data: { status: 'APPROVED', decidedAt: now() } });
      await security(req, 'DEVICE_APPROVED', { severity: 'CRITICAL', detail: { deviceId: d.id, cause: 'Phone of a Super Administrator opened with the password alone, as set in the settings' } }, tx);
      await notify(user.id, { type: 'UNAUTHORIZED_ACCESS', title: 'New phone signed in', body: `"${b.label}" opened your account with the password, address ${req.clientIp}. If this was not you, remove it under Devices and change your password.`, link: '/admin/devices' }, tx);
    }
    return d;
  });
  setDeviceCookie(req, res, token);
  await setStage(session, 'DEVICE_PENDING', device.id);
  return { stage: 'DEVICE_PENDING' };
}));

/** The key is not here any more, for example because the browser data was cleared: ask for approval again. */
auth.post('/device/new', requireStage('DEVICE_VERIFY'), route(async (req, res) => {
  const { session } = req.auth!;
  if (session.byDevice) {
    // The phone lost its key. Without the password it may not even ask for a new registration.
    await db.device.update({ where: { id: session.deviceId! }, data: { passwordAt: null } });
    await db.session.update({ where: { id: session.id }, data: { revokedAt: now(), revokedReason: 'Password needed' } }); clearSessionCookie(res);
    throw new AppError(401, 'SESSION_REQUIRED', 'Please sign in with your password.');
  }
  await setStage(req.auth!.session, 'DEVICE_REQUEST', null); return { stage: 'DEVICE_REQUEST' }; }));

auth.post('/device/enroll/options', requireStage('DEVICE_ENROLL'), route(async (req) => {
  const { user, employee, session } = req.auth!;
  const { stage, device } = await nextStage(req, user);
  if (stage !== 'DEVICE_ENROLL') throw unauthorizedDevice('Finish registration on the same device and browser that sent the request.');
  await checkAddress(req, device!);
  const challenge = randomToken();
  await issueChallenge(session, 'ENROLL', challenge);
  return { challenge, purpose: 'ENROLL', origin: siteOrigin(req), id: null };
}));

auth.post('/device/enroll/verify', requireStage('DEVICE_ENROLL'), route(async (req, res) => {
  const { user, session } = req.auth!;
  const { stage, device } = await nextStage(req, user);
  if (stage !== 'DEVICE_ENROLL' || !device) throw unauthorizedDevice();
  // Two accounts may have asked on one device before either was approved. The first one to open it keeps it.
  await refuseTaken(req, { userId: user.id, employeeCode: req.auth!.employee.employeeCode });
  const expectedChallenge = await takeChallenge(session.id, 'ENROLL');
  const spki = newKey(req, req.body, 'ENROLL', expectedChallenge);
  if (!spki) throw bad('This device could not be verified. Try again.');
  await checkAddress(req, device, true);
  await db.$transaction(async (tx) => {
    const { count } = await tx.device.updateMany({ where: { id: device.id, status: 'APPROVED' }, data: { status: 'ACTIVE', enrolledAt: now(), lastVerifiedAt: now() } });
    if (count !== 1) throw conflict('This device is no longer waiting for enrollment.');
    await tx.deviceCredential.create({ data: { deviceId: device.id, credentialId: `${device.id}.${keyId(spki)}`, publicKey: new Uint8Array(spki), syncable: false } });
    await security(req, 'DEVICE_REGISTERED', { detail: { deviceId: device.id } }, tx);
  });
  return afterDevice(req, res, device.id);
}));

auth.post('/device/verify/options', requireStage('DEVICE_VERIFY'), route((req) => assertionOptions(req, req.auth!.session.deviceId!, 'LOGIN')));
auth.post('/device/verify', requireStage('DEVICE_VERIFY'), route(async (req, res) => {
  const { session, device } = req.auth!;
  await verifyAssertion(req, session.deviceId!, 'LOGIN', body(req, zProof));
  await checkAddress(req, device!, true);
  setDeviceCookie(req, res, deviceTokens(req).find((x) => sha256(x) === device!.tokenHash) ?? '');
  return afterDevice(req, res, session.deviceId!);
}));

auth.post('/mfa/setup', requireStage('MFA_SETUP'), route(async (req) => {
  const { session, employee } = req.auth!;
  const secret = newTotpSecret();
  await db.session.update({ where: { id: session.id }, data: { pendingMfaEnc: encrypt(secret) } });
  const uri = `otpauth://totp/${encodeURIComponent('Minaret Staff')}:${employee.employeeCode}?secret=${secret}&issuer=${encodeURIComponent('Minaret Staff')}`;
  return { secret, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) };
}));
const code6 = z.object({ code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code') });
async function useTotp(user: User, secret: string, code: string) {
  const step = verifyTotp(secret, code, user.mfaLastCounter);
  if (step === null) return false;
  const { count } = await db.user.updateMany({ where: { id: user.id, OR: [{ mfaLastCounter: null }, { mfaLastCounter: { lt: step } }] }, data: { mfaLastCounter: step } });
  return count === 1;
}
auth.post('/mfa/verify', loginLimiter, requireStage('MFA_SETUP', 'MFA_VERIFY'), route(async (req, res) => {
  const { session, user } = req.auth!, { code } = body(req, code6), setup = session.stage === 'MFA_SETUP';
  const enc = setup ? session.pendingMfaEnc : user.mfaSecretEnc;
  if (!enc) throw bad('Start authenticator setup first.');
  if (!(await useTotp(user, decrypt(enc), code))) {
    if (await recordFailure(req, user, 'Wrong authenticator code')) {
      await db.session.update({ where: { id: session.id }, data: { revokedAt: now(), revokedReason: 'Account locked' } });
      throw lockedError((await db.user.findUniqueOrThrow({ where: { id: user.id } })).lockedUntil!);
    }
    throw bad('That code is not correct. Wait for a new code and try again.');
  }
  if (setup) {
    await db.user.update({ where: { id: user.id }, data: { mfaSecretEnc: enc, mfaEnabledAt: now() } });
    await audit(req, { action: 'MFA_ENABLED', entity: 'User', entityId: user.id });
  }
  await db.device.update({ where: { id: session.deviceId! }, data: { mfaVerifiedAt: now() } });
  await elevate(req, res, session.deviceId!);
  return { stage: 'FULL' };
}));

auth.post('/reauth', loginLimiter, requireUser, route(async (req, res) => {
  const { user, session } = req.auth!;
  const b = body(req, z.object({ password: z.string().max(200) }));
  const ok = await verifyPassword(user.passwordHash, b.password);
  if (!ok) {
    if (await recordFailure(req, user, 'Failed identity confirmation')) {
      await db.session.update({ where: { id: session.id }, data: { revokedAt: now(), revokedReason: 'Account locked after repeated failed identity checks.' } });
      clearSessionCookie(res);
      throw new AppError(401, 'SESSION_REVOKED', 'Account locked after repeated failed identity checks.');
    }
    throw forbidden('The password is incorrect.', 'REAUTH_FAILED');
  }
  await db.session.update({ where: { id: session.id }, data: { reauthAt: now() } });
}));
