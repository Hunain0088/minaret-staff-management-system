import { beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/env.js';
import { app, at, db, enroll, makeEmployee, Phone, reauth, serverApprove, setTestClock, totp, world, type Person } from './helpers.js';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { sql } from './global.js';

let admin1: Person, teacher: Person, approve: (id: string) => Promise<void>;
beforeAll(async () => { ({ admin1, approve } = await world()); });
const err = (r: any) => r.body.error?.code;

describe('network', () => {
  it('refuses every API route outside the school network and logs it', async () => {
    const p = new Phone(); p.ip = '39.40.1.2'; // mobile data
    for (const path of ['/public/config', '/auth/session', '/attendance/today']) { const r = await p.get(path); expect([r.status, err(r)]).toEqual([403, 'NETWORK_UNAUTHORIZED']); }
    expect(err(await p.post('/auth/login', { employeeId: 'MES-0001', password: 'x' }))).toBe('NETWORK_UNAUTHORIZED');
    p.ip = '192.168.1.20'; // home Wi-Fi with a similar private range
    expect(err(await p.get('/public/config'))).toBe('NETWORK_UNAUTHORIZED');
    expect(await db.securityEvent.count({ where: { type: 'UNAUTHORIZED_NETWORK_ATTEMPT' } })).toBe(2);
  });
  it('ignores forged forwarding headers', async () => {
    // Forged value placed in front of the address the proxy really saw.
    expect(err(await request(app).get('/api/public/config').set('X-Forwarded-For', '192.168.10.50, 39.40.1.2'))).toBe('NETWORK_UNAUTHORIZED');
    // A direct connection that is not the trusted proxy: every header is ignored.
    const saved = env.TRUSTED_PROXIES; env.TRUSTED_PROXIES = '10.9.9.9'; const direct = createApp(); env.TRUSTED_PROXIES = saved;
    for (const h of ['X-Forwarded-For', 'X-Real-IP', 'Forwarded', 'Client-IP']) expect(err(await request(direct).get('/api/public/config').set(h, '192.168.10.50'))).toBe('NETWORK_UNAUTHORIZED');
  });
  it('accepts the school network, including IPv4-mapped IPv6 addresses', async () => {
    const p = new Phone(); expect((await p.get('/public/config')).status).toBe(200);
    p.ip = '::ffff:192.168.10.7'; expect((await p.get('/public/config')).status).toBe(200);
  });
});

describe('first sign-in and device registration', () => {
  it('goes straight to device registration, then approval and enrollment, blocking each shortcut', async () => {
    const e = await makeEmployee('MES-0100'), phone = new Phone();
    expect(err(await phone.login('MES-0100', 'wrong-password'))).toBe('INVALID_CREDENTIALS');
    expect(err(await phone.login('MES-9999', 'wrong-password'))).toBe('INVALID_CREDENTIALS');
    expect((await phone.login('mes-0100', e.temp)).body.data.stage).toBe('DEVICE_REQUEST');
    expect(err(await phone.get('/attendance/today'))).toBe('WRONG_STAGE'); expect(err(await phone.post('/auth/change-password', { currentPassword: e.temp, newPassword: 'Correct-Horse-77!' }))).toBe('WRONG_STAGE');
    expect((await phone.post('/auth/device/request', { label: 'My phone', platform: 'Android' })).body.data.stage).toBe('DEVICE_PENDING');
    expect((await phone.session()).body.data.device.verificationCode).toMatch(/^[A-Z2-9]{6}$/);
    expect(err(await phone.post('/auth/device/enroll/options'))).toBe('WRONG_STAGE');
    expect(err(await phone.post('/attendance/options', { action: 'CHECK_IN' }))).toBe('WRONG_STAGE');
    // Someone else with the password only gets as far as asking.
    expect((await new Phone().login('MES-0100', e.temp)).body.data.stage).toBe('DEVICE_REQUEST');
    const d = await db.device.findFirstOrThrow({ where: { userId: e.userId } });
    await approve(d.id);
    expect((await phone.session()).body.data.stage).toBe('DEVICE_ENROLL');
    let o = await phone.post('/auth/device/enroll/options');
    expect((await phone.post('/auth/device/enroll/verify', phone.create(o.body.data, 'https://evil.test'))).status).toBe(400);
    o = await phone.post('/auth/device/enroll/options');
    expect((await phone.post('/auth/device/enroll/verify', phone.create(o.body.data))).body.data.stage).toBe('FULL');
    await phone.session();
    expect((await phone.get('/employees/me')).body.data.employeeCode).toBe('MES-0100');
    // The name may be part of it, but not all of it.
    const { checkPasswordRules: rule } = await import('../src/lib/passwords.js'), ok = (p: string, strict = false) => rule(p, 'MES-0100', 'Ayesha Malik', { strict }).then(() => true, () => false);
    for (const p of ['Ayesha Malik', 'ayeshamalik', 'AyeshaMalik1', 'Ayesha.Malik!!', 'ayeshamalik123', 'MES-0100-xyzq']) expect([p, await ok(p)]).toEqual([p, false]);
    for (const p of ['Ayesha Malik 4829', 'ayeshamalik786', 'Ayesha-Lahore-7']) { expect([p, await ok(p)]).toEqual([p, true]); expect([p, await ok(p, true)]).toEqual([p, false]); }
    for (const weak of ['short', 'MES-0100-pass', 'aaaaaaaaaaaa', 'Password1234', e.temp]) expect((await phone.post('/auth/change-password', { currentPassword: e.temp, newPassword: weak })).status).toBe(400);
    expect((await phone.post('/auth/change-password', { currentPassword: e.temp, newPassword: 'Correct-Horse-77!' })).status).toBe(200);
    teacher = { ...e, password: 'Correct-Horse-77!', phone, lastStep: 0 };
  });
  it('rejects shared credentials on another device and records the attempt', async () => {
    const before = await db.securityEvent.count({ where: { type: 'NEW_DEVICE_LOGIN' } });
    const other = new Phone(), r = await other.login(teacher.code, teacher.password);
    expect(r.body.data.stage).toBe('DEVICE_REQUEST');
    expect(err(await other.get('/attendance/today'))).toBe('WRONG_STAGE');
    expect(await db.securityEvent.count({ where: { type: 'NEW_DEVICE_LOGIN' } })).toBe(before + 1);
    expect((await teacher.phone.get('/employees/me')).status).toBe(200); // the real session is unaffected
  });
  it('needs approval for a second account on the same browser, and then both work there', async () => {
    const b = await makeEmployee('MES-0101'), p = teacher.phone; expect((await p.login(b.code, b.temp)).body.data.stage).toBe('DEVICE_REQUEST'); expect(err(await p.get('/employees/me'))).toBe('WRONG_STAGE');
    const both = await enroll(b, approve, p); expect((await p.get('/employees/me')).body.data.employeeCode).toBe('MES-0101'); expect((await p.signIn(teacher)).body.data.stage).toBe('FULL'); expect((await p.get('/employees/me')).body.data.employeeCode).toBe('MES-0100'); expect((await p.signIn(both)).body.data.stage).toBe('FULL'); await p.signIn(teacher);
  });
  it('does not accept the browser cookie without the key that belongs to it', async () => {
    const p = await enroll(await makeEmployee('MES-0102'), approve), copy = new Phone(); copy.cookies = new Map(p.phone.cookies);
    expect((await copy.login(p.code, p.password)).body.data.stage).toBe('DEVICE_VERIFY'); expect(err(await copy.verifyDevice())).toBe('DEVICE_UNAUTHORIZED'); expect(err(await copy.get('/employees/me'))).toBe('WRONG_STAGE');
  });
  it('refuses a signature made for another purpose, and each challenge works once', async () => {
    await teacher.phone.login(teacher.code, teacher.password);
    let o = await teacher.phone.post('/auth/device/verify/options');
    expect(err(await teacher.phone.post('/auth/device/verify', teacher.phone.assert(o.body.data, 'CHECK_IN')))).toBe('DEVICE_UNAUTHORIZED');
    o = await teacher.phone.post('/auth/device/verify/options');
    const a = teacher.phone.assert(o.body.data), first = await Promise.all([teacher.phone.post('/auth/device/verify', a), teacher.phone.post('/auth/device/verify', a)]);
    expect(first.filter((r) => r.body.success)).toHaveLength(1);
    await teacher.phone.session();
  });
});

describe('sessions', () => {
  it('keeps one active session per account', async () => {
    const old = new Map(teacher.phone.cookies);
    await teacher.phone.signIn(teacher);
    expect(await db.session.count({ where: { userId: teacher.userId, stage: 'FULL', revokedAt: null } })).toBe(1);
    const stale = new Phone(); stale.cookies = old;
    expect(err(await stale.get('/employees/me'))).toBe('SESSION_REVOKED');
    const { deviceId } = await db.session.findFirstOrThrow({ where: { userId: teacher.userId, stage: 'FULL', revokedAt: null } });
    await expect(db.session.create({ data: { tokenHash: 'x', userId: teacher.userId, deviceId, stage: 'FULL', csrfToken: 'x', ip: 'x', expiresAt: new Date(Date.now() + 1e6) } })).rejects.toThrow();
  });
  it('checks CSRF token and origin', async () => {
    const p = teacher.phone, good = p.csrf;
    p.csrf = 'forged'; expect(err(await p.post('/notifications/read'))).toBe('CSRF_FAILED'); p.csrf = good;
    expect(err(await p.call('post', '/notifications/read', {}, { Origin: 'https://evil.test' }))).toBe('ORIGIN_REFUSED');
    expect((await p.post('/notifications/read')).status).toBe(200);
  });
  it('sets protected cookies and security headers', async () => {
    const r = await request(app).post('/api/auth/login').set('X-Forwarded-For', '192.168.10.50').send({ employeeId: teacher.code, password: teacher.password });
    expect(r.headers['set-cookie'][0]).toMatch(/^__Host-msms_session=.*HttpOnly; Secure; SameSite=Strict/);
    expect(r.headers['content-security-policy']).toContain("default-src 'none'");
  });
  it('expires idle sessions, and background polling does not keep them alive', async () => {
    const start = Date.now();
    setTestClock(new Date(start + 20 * 60_000)); expect((await teacher.phone.call('get', '/notifications/count', undefined, { 'X-Background': '1' })).status).toBe(200);
    setTestClock(new Date(start + 35 * 60_000)); expect(err(await teacher.phone.get('/employees/me'))).toBe('SESSION_EXPIRED');
    setTestClock(null); await teacher.phone.signIn(teacher);
  });
  it('locks the account after repeated failures, even for the right password, then releases it', async () => {
    const p = new Phone();
    for (let i = 0; i < 4; i++) expect(err(await p.login(teacher.code, 'bad'))).toBe('INVALID_CREDENTIALS');
    expect(err(await p.login(teacher.code, 'bad'))).toBe('ACCOUNT_LOCKED');
    expect(err(await p.login(teacher.code, teacher.password))).toBe('ACCOUNT_LOCKED');
    setTestClock(new Date(Date.now() + 16 * 60_000)); expect((await p.login(teacher.code, teacher.password)).body.success).toBe(true); setTestClock(null);
    await db.user.update({ where: { id: teacher.userId }, data: { lockedUntil: null } });
    await teacher.phone.signIn(teacher);
  });
});

describe('device revocation and replacement', () => {
  it('disables the old device at once and requires a new approval', async () => {
    const d = await db.device.findFirstOrThrow({ where: { userId: teacher.userId, status: 'ACTIVE' } });
    expect((await admin1.phone.post(`/devices/${d.id}/revoke`, { reason: 'Phone was lost', replacement: true })).status).toBe(200);
    expect(err(await teacher.phone.get('/employees/me'))).toBe('SESSION_REVOKED');
    const fresh = new Phone();
    expect((await fresh.login(teacher.code, teacher.password)).body.data.stage).toBe('DEVICE_REQUEST');
    await fresh.post('/auth/device/request', { label: 'New phone', platform: 'iPhone' });
    const n = await db.device.findFirstOrThrow({ where: { userId: teacher.userId, status: 'PENDING' }, include: { request: true } });
    expect(n.request!.type).toBe('REPLACEMENT');
    expect((await teacher.phone.login(teacher.code, teacher.password)).body.data.stage).toBe('DEVICE_REQUEST');
    await approve(n.id); await fresh.session();
    const o = await fresh.post('/auth/device/enroll/options');
    expect((await fresh.post('/auth/device/enroll/verify', fresh.create(o.body.data))).body.success).toBe(true);
    await fresh.session(); teacher.phone = fresh;
    expect((await db.auditLog.findMany({ where: { entity: 'Device' } })).map((a) => a.action)).toContain('DEVICE_REPLACEMENT_STARTED');
  });
  it('allows only one live device per account in the database itself', async () => {
    await expect(db.device.create({ data: { userId: teacher.userId, label: 'x', platform: 'x', tokenHash: 'x', status: 'ACTIVE' } })).rejects.toThrow();
  });
});

describe('roles', () => {
  it('blocks employees from every administrative route', async () => {
    const id = crypto.randomUUID();
    const gets = ['/employees', '/employees/export', `/employees/${teacher.id}`, '/devices', '/network', '/attendance/live', '/attendance/history?from=2026-01-01&to=2026-01-02', '/attendance/corrections', '/leaves', '/reports', '/reports/daily?from=2026-01-01&to=2026-01-02', '/reports/security?from=2026-01-01&to=2026-01-02&format=csv', '/dashboard/admin', '/logs/audit', '/logs/security', '/settings', '/backups', '/org/roles', '/org/shift-assignments'];
    for (const g of gets) expect([g, (await teacher.phone.get(g)).status]).toEqual([g, 403]);
    const posts = ['/employees', '/backups', `/backups/${id}/restore`, `/devices/${id}/decision`, '/org/shifts', '/org/holidays', '/org/departments', `/employees/${id}/status`, `/employees/${id}/reset-password`, '/announcements', '/attendance/corrections/direct', `/attendance/corrections/${id}/decision`, `/leaves/${id}/decision`];
    for (const p of posts) expect([p, (await teacher.phone.post(p)).status]).toEqual([p, 403]);
    for (const p of ['/network', '/settings', '/org/roles/ADMIN', `/employees/${teacher.id}/access`]) expect([p, (await teacher.phone.put(p)).status]).toEqual([p, 403]);
  });
  it('limits administration accounts to granted permissions and departments, and never grants reserved ones', async () => {
    const [d1, d2] = await Promise.all(['Primary', 'Accounts'].map((name) => db.department.create({ data: { name } })));
    const inside = await makeEmployee('MES-0200', { departmentId: d1.id }), outside = await makeEmployee('MES-0201', { departmentId: d2.id });
    const clerk = await enroll(await makeEmployee('MES-0202'), approve);
    const access = (permissions: string[]) => admin1.phone.put(`/employees/${clerk.id}/access`, { role: 'ADMIN', permissions, departmentIds: [d1.id] });
    expect(err(await access([]))).toBe('REAUTH_REQUIRED');
    await reauth(admin1);
    expect((await access(['backups.manage'])).status).toBe(400);
    expect((await admin1.phone.put(`/employees/${clerk.id}/access`, { role: 'SUPER_ADMIN' })).status).toBe(400);
    expect((await access([])).status).toBe(200);
    expect((await clerk.phone.get('/employees')).body.data.map((e: any) => e.employeeCode)).toEqual(['MES-0200']);
    expect((await clerk.phone.get(`/employees/${outside.id}`)).status).toBe(404);
    expect((await clerk.phone.put(`/employees/${inside.id}`, {})).status).toBe(403);
    for (const p of ['/network', '/backups', '/settings', '/devices', '/org/roles', '/logs/audit']) expect((await clerk.phone.get(p)).status).toBe(403);
    expect((await clerk.phone.put(`/employees/${clerk.id}/access`, { role: 'ADMIN', permissions: ['devices.manage'], allDepartments: true })).status).toBe(403);
    await access(['employees.edit']);
    const details = { fullName: 'Edited Name', phone: '', email: '', category: 'TEACHER', employmentType: 'PERMANENT', joiningDate: '2024-01-01', departmentId: d1.id, designationId: null };
    expect((await clerk.phone.put(`/employees/${inside.id}`, details)).status).toBe(200);
    expect((await clerk.phone.put(`/employees/${inside.id}`, { ...details, departmentId: d2.id })).status).toBe(403);
    // Even a row forced into the table does not grant a reserved permission.
    await db.userPermission.create({ data: { userId: clerk.userId, permissionKey: 'backups.manage' } });
    expect((await clerk.phone.get('/backups')).status).toBe(403);
  });
  it('limits Super Administrators to two, in the database', async () => {
    await makeEmployee('MES-0002', { role: 'SUPER_ADMIN', slot: 2 });
    await expect(makeEmployee('MES-0003', { role: 'SUPER_ADMIN', slot: 3 })).rejects.toThrow();
    await expect(makeEmployee('MES-0003', { role: 'SUPER_ADMIN', slot: 2 })).rejects.toThrow();
    await expect(db.user.update({ where: { id: teacher.userId }, data: { roleKey: 'SUPER_ADMIN' } })).rejects.toThrow();
  });
  it('requires an authenticator code from a Super Administrator once on each device, usable once', async () => {
    const phone = admin1.phone, d = await db.device.findFirstOrThrow({ where: { userId: admin1.userId, status: 'ACTIVE' } }); expect(d.mfaVerifiedAt).not.toBeNull();
    // The usual device: name and password are enough.
    await phone.login(admin1.code, admin1.password); expect((await phone.verifyDevice()).body.data.stage).toBe('FULL');
    // A device where the code was never entered: walking away and signing in again does not get around it.
    await db.device.update({ where: { id: d.id }, data: { mfaVerifiedAt: null } }); await db.user.update({ where: { id: admin1.userId }, data: { mfaLastCounter: null } }); admin1.lastStep = 0;
    for (let i = 0; i < 2; i++) { await phone.login(admin1.code, admin1.password); expect((await phone.verifyDevice()).body.data.stage).toBe('MFA_VERIFY'); expect(err(await phone.get('/employees'))).toBe('WRONG_STAGE'); }
    expect((await phone.post('/auth/mfa/verify', { code: '000000' })).status).toBe(400); const code = totp(admin1); expect((await phone.post('/auth/mfa/verify', { code })).body.data.stage).toBe('FULL'); await phone.session();
    await db.device.update({ where: { id: d.id }, data: { mfaVerifiedAt: null } }); await phone.login(admin1.code, admin1.password); await phone.verifyDevice(); expect((await phone.post('/auth/mfa/verify', { code })).status).toBe(400); expect((await phone.post('/auth/mfa/verify', { code: totp(admin1) })).body.data.stage).toBe('FULL'); await phone.session();
    expect(err(await phone.post('/auth/reauth', { password: 'not-the-password' }))).toBe('REAUTH_FAILED'); expect((await phone.post('/auth/reauth', { password: admin1.password })).status).toBe(200);
  });
});

describe('accounts', () => {
  const base = { fullName: 'New Teacher', phone: '+92 300 1234567', email: '', category: 'TEACHER', employmentType: 'PERMANENT', joiningDate: '2026-01-05', departmentId: null, designationId: null };
  it('creates accounts with a one-time password and refuses duplicate Employee IDs', async () => {
    const r = await admin1.phone.post('/employees', { ...base, employeeCode: 'MES-0300' });
    expect(r.body.data.temporaryPassword).toHaveLength(16);
    expect((await db.employee.findUniqueOrThrow({ where: { employeeCode: 'MES-0300' }, include: { user: true } })).user.passwordHash).toMatch(/^\$argon2id\$/);
    expect(err(await admin1.phone.post('/employees', { ...base, employeeCode: 'mes-0300' }))).toBe('DUPLICATE_EMPLOYEE_ID');
    expect(JSON.stringify((await admin1.phone.get('/employees')).body)).not.toMatch(/argon2|passwordHash/);
  });
  it('suspending ends the session immediately', async () => {
    expect((await admin1.phone.post(`/employees/${teacher.id}/status`, { status: 'SUSPENDED', reason: 'Under review' })).status).toBe(200);
    expect((await teacher.phone.get('/employees/me')).status).toBe(401);
    expect(err(await teacher.phone.login(teacher.code, teacher.password))).toBe('ACCOUNT_INACTIVE');
    await admin1.phone.post(`/employees/${teacher.id}/status`, { status: 'ACTIVE', reason: 'Review finished' });
    expect((await teacher.phone.signIn(teacher)).body.success).toBe(true);
  });
  it('resets a password only after confirming identity', async () => {
    await db.session.updateMany({ data: { reauthAt: null } });
    expect(err(await admin1.phone.post(`/employees/${teacher.id}/reset-password`, { reason: 'Forgot it' }))).toBe('REAUTH_REQUIRED');
    await reauth(admin1);
    const r = await admin1.phone.post(`/employees/${teacher.id}/reset-password`, { reason: 'Forgot it' });
    expect((await teacher.phone.get('/employees/me')).status).toBe(401);
    expect((await teacher.phone.login(teacher.code, teacher.password)).status).toBe(401);
    expect((await teacher.phone.login(teacher.code, r.body.data.temporaryPassword)).body.data.stage).toBe('DEVICE_VERIFY');
  });
  it('imports employees from CSV all-or-nothing', async () => {
    const send = (csv: string, commit: boolean) => request(app).post('/api/employees/import').set('X-Forwarded-For', '192.168.10.50').set('Cookie', [...admin1.phone.cookies].map(([k, v]) => `${k}=${v}`).join('; ')).set('X-CSRF-Token', admin1.phone.csrf).field('commit', String(commit)).attach('file', Buffer.from(csv), 'staff.csv');
    const head = 'Employee ID,Full Name,Phone,Email,Category,Employment Type,Joining Date,Department,Designation\n';
    const bad = await send(`${head}MES-0400,Good Person,,,Teacher,Permanent,05/01/2026,Primary,\nMES-0400,Repeat Person,,,Teacher,Permanent,05/01/2026,Primary,\n`, true);
    expect(bad.body.data.committed).toBe(false); expect(bad.body.data.errors).toHaveLength(1);
    const ok = await send(`${head}MES-0400,Good Person,0300-1234567,a@b.pk,Teacher,Part time,05/01/2026,Primary,\n`, true);
    expect(ok.body.data.created).toHaveLength(1);
    expect((await db.employee.findUniqueOrThrow({ where: { employeeCode: 'MES-0400' } })).joiningDate.toISOString()).toContain('2026-01-05');
  });
});

describe('network settings', () => {
  it('shows administrators who is connected and from which address', async () => {
    const d = (await admin1.phone.get('/network')).body.data;
    expect(d.connected.find((x: any) => x.employeeCode === admin1.code)).toMatchObject({ ip: '192.168.10.50', device: 'Test phone' }); expect(JSON.stringify(d.connected)).not.toMatch(/token|csrf/i);
  });
  it('refuses a change that would lock the administrator out, and public or huge ranges', async () => {
    const put = (networks: unknown[]) => admin1.phone.put('/network', { networks });
    await reauth(admin1);
    const n = (cidr: string, kind = 'ALLOW') => ({ cidr, label: 'Network', kind, enabled: true });
    expect(err(await put([n('192.168.20.0/24')]))).toBe('WOULD_LOCK_OUT');
    expect(err(await put([n('192.168.10.0/24'), n('192.168.10.48/29', 'BLOCK')]))).toBe('WOULD_LOCK_OUT');
    for (const c of ['0.0.0.0/0', '39.40.0.0/16', '10.0.0.0/8', 'nonsense']) expect((await put([n('192.168.10.0/24'), n(c)])).status).toBe(400);
    expect((await put([n('192.168.10.0/24'), n('fd12:3456::/64'), n('192.168.10.200/32', 'BLOCK')])).status).toBe(200);
    const p = new Phone(); p.ip = '192.168.10.200'; expect(p.ip && err(await p.get('/public/config'))).toBe('NETWORK_UNAUTHORIZED');
    p.ip = 'fd12:3456::9'; expect((await p.get('/public/config')).status).toBe(200);
  });
});

describe('logs', () => {
  it('cannot be changed or deleted, by the application or by its owner', async () => {
    await expect(db.auditLog.deleteMany()).rejects.toThrow();
    await expect(db.securityEvent.updateMany({ data: { result: 'x' } })).rejects.toThrow();
    for (const q of ['UPDATE "AuditLog" SET action=\'x\'', 'DELETE FROM "SecurityEvent"', 'TRUNCATE "AuditLog"']) await expect(sql(q, process.env.TEST_DB)).rejects.toThrow(/append-only/);
  });
  it('records the required events without any secret', async () => {
    const types = new Set((await db.securityEvent.findMany()).map((e) => e.type));
    for (const t of ['LOGIN_SUCCESS', 'LOGIN_FAILED', 'ACCOUNT_LOCKED', 'UNAUTHORIZED_DEVICE_ATTEMPT', 'UNAUTHORIZED_NETWORK_ATTEMPT', 'SESSION_CREATED', 'DEVICE_REGISTERED', 'DEVICE_APPROVED', 'DEVICE_REVOKED', 'PASSWORD_CHANGED', 'PASSWORD_RESET', 'ACCESS_DENIED']) expect(types).toContain(t);
    const all = JSON.stringify([await db.securityEvent.findMany(), await db.auditLog.findMany()]);
    for (const s of ['Correct-Horse', 'argon2', admin1.secret!]) expect(all).not.toContain(s);
  });
});
void at; void serverApprove;

describe('opening another account', () => {
  it('lets a Super Administrator look at any staff account, change nothing, and come back', async () => {
    const t = await enroll(await makeEmployee('MES-0950', { name: 'Watched Person' }), serverApprove), n = () => db.attendanceRecord.count({ where: { employeeId: t.id } });
    expect((await t.phone.post(`/employees/${admin1.id}/view-as`)).status).toBe(403);
    await db.session.updateMany({ where: { userId: admin1.userId }, data: { reauthAt: null } }); expect((await admin1.phone.post(`/employees/${t.id}/view-as`)).body.error.code).toBe('REAUTH_REQUIRED');
    const admin2 = await db.employee.findFirstOrThrow({ where: { user: { roleKey: 'SUPER_ADMIN' }, id: { not: admin1.id } } });
    await reauth(admin1); expect((await admin1.phone.post(`/employees/${admin2.id}/view-as`)).status).toBe(403); expect((await admin1.phone.post(`/employees/${t.id}/view-as`)).status).toBe(200);
    const s = (await admin1.phone.get('/auth/session')).body.data; expect(s.user).toMatchObject({ employeeCode: 'MES-0950', role: 'EMPLOYEE', permissions: [] }); expect(s.viewer.employeeCode).toBe('MES-0001');
    expect((await admin1.phone.get('/employees/me')).body.data.fullName).toBe('Watched Person'); expect((await admin1.phone.get('/employees')).status).toBe(403); expect((await admin1.phone.get('/attendance/today')).status).toBe(200);
    const before = await n(); for (const [p, b] of [['/attendance/options', { action: 'CHECK_IN' }], ['/attendance/mark', {}], ['/auth/change-password', { newPassword: 'x' }], ['/leaves', {}], ['/attendance/corrections', {}]] as const) expect((await admin1.phone.post(p, b)).body.error.code).toBe('VIEW_ONLY'); expect(await n()).toBe(before);
    expect((await t.phone.get('/notifications')).body.data.items.some((x: any) => x.title.includes('opened your account'))).toBe(true); await admin1.phone.post('/notifications/read'); expect((await t.phone.get('/notifications')).body.data.unread).toBeGreaterThan(0);
    expect((await admin1.phone.post('/auth/view-as/stop')).status).toBe(200); expect((await admin1.phone.get('/auth/session')).body.data).toMatchObject({ viewer: null, user: { employeeCode: 'MES-0001', role: 'SUPER_ADMIN' } });
    expect((await db.auditLog.findFirstOrThrow({ where: { action: 'ACCOUNT_VIEWED' } })).actorLabel).toContain('MES-0001');
  });
});
