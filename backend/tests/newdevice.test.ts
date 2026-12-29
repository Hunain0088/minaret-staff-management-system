import { beforeAll, describe, expect, it } from 'vitest';
import { clearSettingsCache } from '../src/lib/settings.js';
import { db, enroll, makeEmployee, Phone, reauth, serverApprove, table, world, type Person } from './helpers.js';

let admin1: Person, approve: (id: string) => Promise<void>, a: Person, b: { id: string; userId: string; code: string; temp: string };
const err = (r: any) => r.body.error?.code, at = (ip: string, mac: string) => { const p = new Phone(); p.ip = ip; table.set(ip, mac); return p; };
const pending = (userId: string) => db.device.findFirstOrThrow({ where: { userId, status: 'PENDING' } });
beforeAll(async () => {
  ({ admin1, approve } = await world()); await db.systemSetting.update({ where: { key: 'security' }, data: { value: { oneAccountPerDevice: true } } }); clearSettingsCache();
  a = await enroll(await makeEmployee('MES-0100', { name: 'Ayesha Malik' }), approve, at('192.168.10.101', '3C:5A:B4:00:00:01')); b = await makeEmployee('MES-0101', { name: 'Bilal Ahmed' });
});
describe('signing in with a name', () => {
  it('accepts the full name in any case, or the Employee ID', async () => {
    for (const n of ['ayesha malik', '  AYESHA   MALIK ', 'mes-0100']) expect((await a.phone.login(n, a.password)).body.data?.stage, n).toBe('DEVICE_VERIFY'); await a.phone.verifyDevice();
    for (const n of ['Ayesha', '%', 'Ayesha_Malik', 'Nobody Here']) expect(err(await new Phone().login(n, a.password)), n).toBe('INVALID_CREDENTIALS');
  });
  it('does not guess between two people with the same name', async () => { const x = await makeEmployee('MES-0110', { name: 'Same Name' }); await makeEmployee('MES-0111', { name: 'Same Name' }); expect(err(await new Phone().login('Same Name', x.temp))).toBe('INVALID_CREDENTIALS'); expect((await at('192.168.10.110', '3C:5A:B4:00:01:10').login('MES-0110', x.temp)).body.data.stage).toBe('DEVICE_REQUEST'); });
});
describe('one computer, one account', () => {
  it('refuses a second account at once, also in both directions, and asks nobody', async () => {
    const c = await makeEmployee('MES-0102'), p = at('192.168.10.150', '3C:5A:B4:00:00:01'), r = await p.login(c.code, c.temp); expect([r.status, err(r)]).toEqual([403, 'DEVICE_TAKEN']); expect(JSON.stringify(r.body)).not.toContain('Ayesha');
    expect(await db.device.count({ where: { userId: c.userId } })).toBe(0); expect(await db.securityEvent.findFirst({ where: { type: 'UNAUTHORIZED_DEVICE_ATTEMPT', userId: c.userId, detail: { path: ['deviceOf'], equals: 'MES-0100' } } })).toBeTruthy();
    // A wrong password says nothing about the device.
    expect(err(await p.login(c.code, 'wrong-password-x'))).toBe('INVALID_CREDENTIALS');
    // On the own phone it works, and then that phone refuses the first person.
    const own = at('192.168.10.151', '3C:5A:B4:00:01:51'), e = await enroll(c, approve, own); expect(err(await own.login(a.code, a.password))).toBe('DEVICE_TAKEN'); expect((await own.signIn(e)).body.data.stage).toBe('FULL'); expect((await a.phone.signIn(a)).body.data.stage).toBe('FULL');
  });
  it('lets only the first of two people open a device on which both had asked', async () => {
    const x = await makeEmployee('MES-0153'), y = await makeEmployee('MES-0154'), one = at('192.168.10.152', '3C:5A:B4:00:01:52'), two = at('192.168.10.152', '3C:5A:B4:00:01:52');
    for (const [p, w] of [[one, x], [two, y]] as const) { expect((await p.login(w.code, w.temp)).body.data.stage).toBe('DEVICE_REQUEST'); await p.post('/auth/device/request', { label: 'Shared laptop' }); await approve((await pending(w.userId)).id); await p.session(); }
    const open = async (p: Phone) => { const o = await p.post('/auth/device/enroll/options'); return p.post('/auth/device/enroll/verify', p.create(o.body.data)); };
    expect((await open(one)).body.data.stage).toBe('FULL'); expect(err(await open(two))).toBe('DEVICE_TAKEN');
  });
  it('is free again when the device was revoked for the first person', async () => {
    const d = await db.device.findFirstOrThrow({ where: { user: { employee: { employeeCode: 'MES-0153' } }, status: 'ACTIVE' } }); expect((await admin1.phone.post(`/devices/${d.id}/revoke`, { reason: 'Given to somebody else' })).status).toBe(200);
    const z = await makeEmployee('MES-0155'); expect((await at('192.168.10.152', '3C:5A:B4:00:01:52').login(z.code, z.temp)).body.data.stage).toBe('DEVICE_REQUEST');
  });
});
describe('signing in on a new device', () => {
  it('asks the administrators, keeps the old device until approval, then signs it out', async () => {
    await db.notification.deleteMany(); const n = at('192.168.10.103', '3C:5A:B4:00:00:03');
    expect((await n.login('Ayesha Malik', a.password)).body.data.stage).toBe('DEVICE_REQUEST'); expect((await n.session()).body.data.replaces).toBe('Test phone');
    expect((await n.post('/auth/device/request', { label: 'New phone' })).status).toBe(200);
    expect(await db.notification.findFirst({ where: { userId: admin1.userId, title: 'New login detected' } })).toMatchObject({ body: expect.stringContaining('Ayesha Malik (MES-0100)') });
    expect((await a.phone.get('/employees/me')).status).toBe(200); expect(err(await n.get('/employees/me'))).toBe('WRONG_STAGE');
    await approve((await pending(a.userId)).id);
    const out = await a.phone.get('/employees/me'); expect(out.status).toBe(401); expect(out.body.error.message).toContain('new device');
    expect((await n.session()).body.data.stage).toBe('DEVICE_ENROLL'); const o = await n.post('/auth/device/enroll/options'); expect((await n.post('/auth/device/enroll/verify', n.create(o.body.data))).body.data.stage).toBe('FULL'); await n.session();
    expect((await n.get('/employees/me')).body.data.fullName).toBe('Ayesha Malik'); expect(await db.device.count({ where: { userId: a.userId, status: 'ACTIVE' } })).toBe(1);
    // The old phone is now a new device itself.
    expect((await a.phone.login(a.code, a.password)).body.data.stage).toBe('DEVICE_REQUEST'); a.phone = n;
  });
  it('leaves the old device alone when the request is rejected', async () => {
    const n = at('192.168.10.104', '3C:5A:B4:00:00:04'); await n.login(a.code, a.password); await n.post('/auth/device/request', { label: 'Stranger' });
    expect((await admin1.phone.post(`/devices/${(await pending(a.userId)).id}/decision`, { approve: false, reason: 'Not known' })).status).toBe(200); expect(err(await n.session())).toBe('DEVICE_REJECTED'); expect((await a.phone.get('/employees/me')).status).toBe(200);
  });
  it('asks again when the browser data was cleared, also on the same phone', async () => {
    const n = at('192.168.10.103', '3C:5A:B4:00:00:03'); expect((await n.login(a.code, a.password)).body.data.stage).toBe('DEVICE_REQUEST');
    // Only the key is gone: the page notices and asks for approval.
    n.cookies = new Map(a.phone.cookies); expect((await n.login(a.code, a.password)).body.data.stage).toBe('DEVICE_VERIFY'); expect((await n.post('/auth/device/new')).body.data.stage).toBe('DEVICE_REQUEST'); await n.session();
    expect((await n.post('/auth/device/request', { label: 'Same phone' })).status).toBe(200); expect((await a.phone.get('/employees/me')).status).toBe(200);
  });
  it('moves a device registered with a fingerprint by an earlier version to a key, once, and only with its own cookie', async () => {
    const d = await db.device.findFirstOrThrow({ where: { userId: a.userId, status: 'ACTIVE' }, include: { credential: true } }); await db.deviceCredential.update({ where: { id: d.credential!.id }, data: { kind: 'WEBAUTHN', credentialId: 'old', publicKey: new Uint8Array([1, 2, 3]) } });
    const login = async (p: Phone) => { expect((await p.login(a.code, a.password)).body.data.stage).toBe('DEVICE_VERIFY'); return (await p.post('/auth/device/verify/options')).body.data; };
    let o = await login(a.phone); expect(o.id).toBeNull(); expect(err(await a.phone.post('/auth/device/verify', { signature: 'AAAA' }))).toBe('DEVICE_UNAUTHORIZED');
    const cookie = [...a.phone.cookies].find(([k]) => k.includes('device'))!; o = await login(a.phone); a.phone.cookies.delete(cookie[0]); expect(err(await a.phone.post('/auth/device/verify', a.phone.create(o)))).toBe('DEVICE_UNAUTHORIZED'); a.phone.cookies.set(...cookie);
    o = await login(a.phone); expect((await a.phone.post('/auth/device/verify', a.phone.create(o))).body.data.stage).toBe('FULL'); await a.phone.session(); expect(await db.deviceCredential.findUniqueOrThrow({ where: { id: d.credential!.id } })).toMatchObject({ kind: 'KEY' });
    o = await login(a.phone); expect(o.id).toBeTruthy(); expect(err(await a.phone.post('/auth/device/verify', new Phone().create(o)))).toBe('DEVICE_UNAUTHORIZED'); expect((await a.phone.signIn(a)).body.data.stage).toBe('FULL');
  });
});
describe('passwords on the Accounts page', () => {
  it('shows them to a Super Administrator after confirming identity, and records it', async () => {
    await db.session.updateMany({ data: { reauthAt: null } }); expect(err(await admin1.phone.post('/employees/passwords'))).toBe('REAUTH_REQUIRED'); await reauth(admin1);
    const of = async (id: string) => (await admin1.phone.post('/employees/passwords')).body.data.find((x: any) => x.id === id);
    expect((await of(a.id)).password).toBe(a.password); expect(await of(admin1.id)).toBeUndefined(); expect((await db.user.findUniqueOrThrow({ where: { id: admin1.userId } })).passwordEnc).toBeNull();
    expect((await a.phone.post('/auth/change-password', { currentPassword: a.password, newPassword: 'River-Stone-42-Moon' })).status).toBe(200); expect((await of(a.id)).password).toBe('River-Stone-42-Moon'); a.password = 'River-Stone-42-Moon';
    expect(await db.auditLog.count({ where: { action: 'PASSWORDS_VIEWED' } })).toBe(3); expect(JSON.stringify([await db.auditLog.findMany(), await db.securityEvent.findMany(), await db.user.findMany(), (await admin1.phone.get('/employees')).body])).not.toContain('River-Stone');
  });
  it('is refused to everyone else', async () => {
    const s = await enroll(await makeEmployee('MES-0200', { role: 'ADMIN' }), serverApprove, at('192.168.10.105', '3C:5A:B4:00:00:05')); await reauth(s); expect((await s.phone.post('/employees/passwords')).status).toBe(403); await reauth(a); expect((await a.phone.post('/employees/passwords')).status).toBe(403);
    // School Administration may create ordinary staff in its own departments only, never another administrator.
    const p = { employeeCode: 'MES-0201', fullName: 'Made By Office', category: 'TEACHER', employmentType: 'PERMANENT', joiningDate: '2026-01-05', password: 'Blue-Kite-77-Sky' };
    expect((await s.phone.post('/employees', p)).status).toBe(403); await db.user.update({ where: { id: s.userId }, data: { allDepartments: true } }); expect((await s.phone.post('/employees', { ...p, role: 'ADMIN' })).status).toBe(403); expect((await s.phone.post('/employees', p)).status).toBe(200);
    expect((await a.phone.post('/employees', { ...p, employeeCode: 'MES-0202' })).status).toBe(403);
  });
});
describe('forgotten password', () => {
  const NEW = 'Lemon-Cloud-31-Boat', ask = (who: string, pw = NEW) => new Phone().post('/auth/forgot', { employeeId: who, newPassword: pw }), status = async (token: string) => (await new Phone().post('/auth/forgot/status', { token })).body.data.status;
  const open = async () => (await admin1.phone.get('/employees/password-requests')).body.data as any[];
  it('answers the same for unknown people and Super Administrators, and tells nobody', async () => {
    await db.notification.deleteMany(); for (const w of ['Nobody Here', 'MES-9999', 'MES-0001', 'Same Name']) { const r = await ask(w); expect(r.status, w).toBe(200); expect(r.body.data.code).toMatch(/^[A-Z2-9]{6}$/); expect(await status(r.body.data.token)).toBe('PENDING'); }
    expect(await open()).toHaveLength(0); expect(await db.notification.count()).toBe(0); expect((await ask('Ayesha Malik', 'short')).status).toBe(400);
  });
  it('changes the password only after a Super Administrator approves', async () => {
    const first = (await ask('Ayesha Malik')).body.data, second = (await ask('ayesha malik')).body.data; expect(await status(first.token)).toBe('CANCELLED');
    const l = await open(); expect(l).toHaveLength(1); expect(l[0]).toMatchObject({ employeeCode: 'MES-0100', verificationCode: second.code }); expect(JSON.stringify(l)).not.toMatch(/argon2|Lemon/); expect(await db.notification.count({ where: { userId: admin1.userId, title: 'Forgot password' } })).toBe(2);
    expect((await a.phone.login(a.code, NEW)).status).toBe(401); await a.phone.signIn(a); expect((await a.phone.get('/employees/password-requests')).status).toBe(403); expect((await a.phone.post(`/employees/password-requests/${l[0].id}/decision`, { approve: true })).status).toBe(403);
    await db.user.update({ where: { id: a.userId }, data: { lockedUntil: new Date(Date.now() + 1e6) } });
    expect((await admin1.phone.post(`/employees/password-requests/${l[0].id}/decision`, { approve: true })).status).toBe(200); expect(await status(second.token)).toBe('APPROVED'); expect((await admin1.phone.post(`/employees/password-requests/${l[0].id}/decision`, { approve: true })).status).toBe(409);
    expect((await a.phone.get('/employees/me')).status).toBe(401); expect((await a.phone.login(a.code, a.password)).status).toBe(401); a.password = NEW; expect((await a.phone.signIn(a)).body.data.stage).toBe('FULL');
    expect(await db.passwordRequest.count({ where: { OR: [{ passwordHash: { not: null } }, { passwordEnc: { not: null } }] } })).toBe(0);
  });
  it('changes nothing when it is rejected or too old', async () => {
    const r = (await ask('MES-0100', 'Other-Word-99-Fish')).body.data; await admin1.phone.post(`/employees/password-requests/${(await open())[0].id}/decision`, { approve: false }); expect(await status(r.token)).toBe('REJECTED');
    const o = (await ask('MES-0100', 'Other-Word-99-Fish')).body.data, id = (await open())[0].id; await db.passwordRequest.updateMany({ where: { id }, data: { createdAt: new Date(Date.now() - 25 * 3_600_000) } }); expect(await open()).toHaveLength(0); expect((await admin1.phone.post(`/employees/password-requests/${id}/decision`, { approve: true })).status).toBe(409); expect(await status(o.token)).toBe('CANCELLED'); expect((await a.phone.signIn(a)).body.data.stage).toBe('FULL');
  });
});
describe('passwords protected by an earlier version', () => {
  it('still work, and are protected again with the present settings', async () => {
    const argon2 = (await import('argon2')).default, old = await argon2.hash(a.password, { type: argon2.argon2id, memoryCost: 65_536, timeCost: 3, parallelism: 1 }); await db.user.update({ where: { id: a.userId }, data: { passwordHash: old } });
    expect((await a.phone.login(a.code, 'wrong-password')).status).toBe(401); expect((await db.user.findUniqueOrThrow({ where: { id: a.userId } })).passwordHash).toBe(old);
    expect((await a.phone.signIn(a)).body.data.stage).toBe('FULL'); const now = (await db.user.findUniqueOrThrow({ where: { id: a.userId } })).passwordHash; expect(now).not.toBe(old); expect(now).toContain('m=47104,t=1'); expect((await a.phone.signIn(a)).body.data.stage).toBe('FULL');
  });
});
describe('the registered phone opens the portal by itself', () => {
  const auto = async (p: Phone) => { const r = await p.post('/auth/device/auto'); if (r.body.data?.signedIn) await p.session(); return r.body.data.signedIn; };
  /** The browser was closed: the session cookie is gone, the secret and the key stay. */
  const closed = (p: Phone) => { for (const k of [...p.cookies.keys()]) if (k.includes('session')) p.cookies.delete(k); };
  let t: Person;
  beforeAll(async () => { t = await enroll(await makeEmployee('MES-0500'), approve, at('192.168.10.200', '3C:5A:B4:00:02:00')); });
  it('without the password, but never without its key', async () => {
    closed(t.phone); expect(await auto(t.phone)).toBe(true); expect(err(await t.phone.get('/employees/me'))).toBe('WRONG_STAGE'); expect((await t.phone.verifyDevice()).body.data.stage).toBe('FULL'); expect((await t.phone.get('/employees/me')).body.data.employeeCode).toBe('MES-0500');
    const copy = new Phone(); copy.ip = t.phone.ip; copy.cookies = new Map(t.phone.cookies); closed(copy); expect(await auto(copy)).toBe(true); expect((await copy.verifyDevice()).status).toBe(403); expect(err(await copy.get('/employees/me'))).toBe('WRONG_STAGE');
    // No key: it cannot even ask for a new registration without the password.
    expect(err(await copy.post('/auth/device/new'))).toBe('SESSION_REQUIRED'); expect(await auto(copy)).toBe(false); await t.phone.signIn(t);
  });
  it('after the session ran out, but not after signing out, a reset, or too many days', async () => {
    const live = () => db.session.updateMany({ where: { userId: t.userId, revokedAt: null }, data: { expiresAt: new Date(0) } }); await live(); expect(err(await t.phone.get('/employees/me'))).toBe('SESSION_EXPIRED'); expect(await auto(t.phone)).toBe(true); await t.phone.verifyDevice();
    await t.phone.post('/auth/logout'); expect(await auto(t.phone)).toBe(false); await t.phone.signIn(t);
    await db.session.updateMany({ where: { userId: t.userId, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'Signed out by administration.' } }); expect(await auto(t.phone)).toBe(false); await t.phone.signIn(t);
    const d = await db.device.findFirstOrThrow({ where: { userId: t.userId, status: 'ACTIVE' } }); closed(t.phone); await db.device.update({ where: { id: d.id }, data: { passwordAt: new Date(Date.now() - 40 * 86_400_000) } }); expect(await auto(t.phone)).toBe(false); await db.device.update({ where: { id: d.id }, data: { passwordAt: d.passwordAt } }); expect(await auto(t.phone)).toBe(true); await t.phone.verifyDevice();
    await db.user.update({ where: { id: t.userId }, data: { status: 'SUSPENDED' } }); closed(t.phone); expect(await auto(t.phone)).toBe(false); await db.user.update({ where: { id: t.userId }, data: { status: 'ACTIVE', lockedUntil: new Date(Date.now() + 9e6) } }); expect(await auto(t.phone)).toBe(false); await db.user.update({ where: { id: t.userId }, data: { lockedUntil: null } });
  });
  it('only phones of employees, with one account', async () => {
    const d = await db.device.findFirstOrThrow({ where: { userId: t.userId, status: 'ACTIVE' } }); await db.device.update({ where: { id: d.id }, data: { platform: 'Windows / Chrome' } }); expect(await auto(t.phone)).toBe(false); await db.device.update({ where: { id: d.id }, data: { platform: d.platform } });
    closed(admin1.phone); expect(await auto(admin1.phone)).toBe(false); await admin1.phone.signIn(admin1); expect(await auto(new Phone())).toBe(false);
    // A shared device, where the school turned the rule off.
    await db.systemSetting.update({ where: { key: 'security' }, data: { value: { oneAccountPerDevice: false } } }); clearSettingsCache();
    const two = await enroll(await makeEmployee('MES-0501'), approve, t.phone); closed(t.phone); expect(two.code).toBe('MES-0501'); expect(await auto(t.phone)).toBe(false);
  });
});
