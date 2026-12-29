import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import request from 'supertest';
import { bootstrap } from '../src/bootstrap.js';
import { createApp } from '../src/app.js';
import { db } from '../src/db.js';
import { setTestClock, toDbDate, localInstant } from '../src/lib/clock.js';
import { setTestMac } from '../src/lib/mac.js';
import { totpAt } from '../src/lib/crypto.js';
import { clearSettingsCache } from '../src/lib/settings.js';
import { createEmployee } from '../src/modules/employees.js';

/** Which hardware address the network table shows for an IP address. Tests change it to stand for another phone. */
export const table = new Map<string, string | null>();
setTestMac((ip) => (table.has(ip) ? table.get(ip)! : 'AA:BB:CC:00:00:01'));
export const app = createApp();
export const SCHOOL = '192.168.10.50', ORIGIN = 'https://staff.test';
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest();
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64url');

/** A software stand-in for a phone: private key never leaves this object, like a platform authenticator. */
export class Phone {
  cookies = new Map<string, string>();
  csrf = ''; ip = SCHOOL; lastCode = '';
  private keys = new Map<string, KeyObject>();

  async call(method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: unknown, headers: Record<string, string> = {}) {
    let r = request(app)[method](`/api${path}`).set('X-Forwarded-For', this.ip).set('Cookie', [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '));
    if (method !== 'get') r = r.set('Origin', ORIGIN).set('X-CSRF-Token', this.csrf);
    for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
    const res = body === undefined ? await r : await r.send(body as object);
    for (const c of [res.headers['set-cookie'] ?? []].flat() as string[]) { const [, k, v] = /^([^=]+)=([^;]*)/.exec(c)!; if (v) this.cookies.set(k, v); else this.cookies.delete(k); }
    return res;
  }
  get = (p: string) => this.call('get', p);
  post = (p: string, b: unknown = {}) => this.call('post', p, b);
  put = (p: string, b: unknown = {}) => this.call('put', p, b);
  async session() { const r = await this.get('/auth/session'); if (r.body.success) this.csrf = r.body.data.csrfToken; return r; }

  /** Makes this browser's own key and signs with it, as the page does after approval. */
  create(o: any, origin = ORIGIN) {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' }), spki = publicKey.export({ type: 'spki', format: 'der' });
    this.keys.set(sha(spki).toString('base64url'), privateKey);
    return { publicKey: b64(spki), signature: this.sign(privateKey, o, origin) };
  }
  private sign(key: KeyObject, o: any, origin = ORIGIN) { return b64(sign('sha256', Buffer.from(`${o.purpose}|${origin}|${o.challenge}`), { key, dsaEncoding: 'ieee-p1363' })); }
  assert(o: any, purpose = o.purpose) { return { id: o.id, signature: this.sign(this.keys.get(o.id) ?? generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey, { ...o, purpose }) }; }

  async login(code: string, password: string) { const r = await this.post('/auth/login', { employeeId: code, password }); if (r.body.success) await this.session(); return r; }
  async verifyDevice() { const o = await this.post('/auth/device/verify/options'); const r = await this.post('/auth/device/verify', this.assert(o.body.data)); await this.session(); return r; }
  async signIn(p: Person) { const r = await this.login(p.code, p.password); return r.body.success ? this.verifyDevice() : r; }
  async mark(action: 'CHECK_IN' | 'CHECK_OUT', key: string = crypto.randomUUID()) {
    const o = await this.post('/attendance/options', { action });
    return o.body.success ? this.post('/attendance/mark', { action, key, assertion: this.assert(o.body.data) }) : o;
  }
}
export interface Person { id: string; userId: string; code: string; password: string; phone: Phone; secret?: string; lastStep: number }

export async function makeEmployee(code: string, o: { role?: string; slot?: number; departmentId?: string; name?: string } = {}) {
  const r = await db.$transaction((tx) => createEmployee(tx, { employeeCode: code, fullName: o.name ?? `Test ${code.replace('MES-', 'Person')}`, role: o.role ?? 'EMPLOYEE', superAdminSlot: o.slot, phone: null, email: null, category: 'TEACHER', employmentType: 'PERMANENT', joiningDate: '2024-01-01', departmentId: o.departmentId ?? null, designationId: null, workingDays: [], attendanceExempt: o.role === 'SUPER_ADMIN' }));
  const e = await db.employee.findUniqueOrThrow({ where: { id: r.id } });
  return { id: r.id, userId: e.userId, code, temp: r.temporaryPassword };
}
/** Goes through the complete first-time registration. "approve" stands for the administrator's decision. */
export async function enroll(e: { id: string; userId: string; code: string; temp: string }, approve: (deviceId: string) => Promise<void>, phone = new Phone()): Promise<Person> {
  await phone.login(e.code, e.temp);
  await phone.post('/auth/device/request', { label: 'Test phone', platform: 'Android 16 / Chrome' });
  const d = await db.device.findFirstOrThrow({ where: { userId: e.userId, status: 'PENDING' } });
  await approve(d.id);
  await phone.session();
  const o = await phone.post('/auth/device/enroll/options');
  const v = await phone.post('/auth/device/enroll/verify', phone.create(o.body.data));
  if (!v.body.success) throw new Error(JSON.stringify(v.body));
  await phone.session();
  const p: Person = { ...e, password: e.temp, phone, lastStep: 0 };
  if (v.body.data.stage === 'MFA_SETUP') {
    p.secret = (await phone.post('/auth/mfa/setup')).body.data.secret;
    await phone.post('/auth/mfa/verify', { code: totp(p) }); await phone.session();
  }
  return p;
}
/** Codes work once, so each use takes the next allowed time step. */
export function totp(p: Person) {
  const step = Math.floor(Date.now() / 30_000);
  if (p.lastStep >= step + 1) throw new Error('No unused code available; reset mfaLastCounter');
  p.lastStep = Math.max(p.lastStep + 1, step - 1);
  return totpAt(p.secret!, p.lastStep);
}
export async function reauth(p: Person) {
  if (p.secret) { await db.user.update({ where: { id: p.userId }, data: { mfaLastCounter: null } }); p.lastStep = 0; }
  return p.phone.post('/auth/reauth', { password: p.password, code: p.secret && totp(p) });
}
export const serverApprove = async (deviceId: string) => { await db.device.update({ where: { id: deviceId }, data: { status: 'APPROVED' } }); await db.deviceRegistrationRequest.update({ where: { deviceId }, data: { status: 'APPROVED' } }); };
export async function world() {
  await bootstrap();
  // Every test phone shares one address unless a test says otherwise.
  await db.systemSetting.upsert({ where: { key: 'security' }, create: { key: 'security', value: { oneAccountPerDevice: false } }, update: {} }); clearSettingsCache();
  const admin1 = await enroll(await makeEmployee('MES-0001', { role: 'SUPER_ADMIN', slot: 1, name: 'First Administrator' }), serverApprove);
  const approve = async (id: string) => { const r = await admin1.phone.post(`/devices/${id}/decision`, { approve: true }); if (!r.body.success) throw new Error(JSON.stringify(r.body)); };
  return { admin1, approve };
}
/** Shift 08:00-14:00 Monday to Saturday, 10 min grace, for everyone, in force since the start of 2026. */
export async function standardShift(o: Partial<{ startTime: string; endTime: string; workingDays: number[]; name: string }> = {}) {
  const s = await db.shift.create({ data: { name: o.name ?? 'Morning', type: 'MORNING', versions: { create: { effectiveFrom: toDbDate('2026-01-01'), startTime: o.startTime ?? '08:00', endTime: o.endTime ?? '14:00', graceMinutes: 10, earlyLeaveMinutes: 5, minWorkMinutes: 330, halfDayMinutes: 180, checkInOpensMinutes: 120, checkOutClosesMinutes: 240, workingDays: o.workingDays ?? [1, 2, 3, 4, 5, 6] } } } });
  await db.shiftAssignment.create({ data: { shiftId: s.id, scope: 'ALL', effectiveFrom: toDbDate('2026-01-01') } });
  return s;
}
/** Moves the server clock. Open sessions are extended so that tests can jump between days. */
export async function at(date: string, time: string) {
  const t = localInstant(date, time);
  setTestClock(t);
  await db.session.updateMany({ where: { stage: 'FULL', revokedAt: null }, data: { lastSeenAt: t, expiresAt: new Date(t.getTime() + 12 * 3_600_000) } });
}
export { db, setTestClock };
