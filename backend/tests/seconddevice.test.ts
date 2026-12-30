import { beforeAll, describe, expect, it } from 'vitest';
import { db, enroll, makeEmployee, Phone, reauth, serverApprove, table, world, type Person } from './helpers.js';

let main: Person, approve: (id: string) => Promise<void>;
const err = (r: any) => r.body.error?.code, pending = (userId: string) => db.device.findFirstOrThrow({ where: { userId, status: 'PENDING' } }), live = (userId: string) => db.device.count({ where: { userId, status: { in: ['APPROVED', 'ACTIVE'] } } });
const ask = async (p: Person, label: string, platform: string, n: number) => { const x = new Phone(); x.ip = `192.168.10.${n}`; table.set(x.ip, `3C:5A:B4:00:02:${n}`); await x.login(p.code, p.password); expect((await x.post('/auth/device/request', { label, platform })).status).toBe(200); return x; };
const finish = async (p: Person, x: Phone) => { expect((await x.session()).body.data.stage).toBe('DEVICE_ENROLL'); return (await x.post('/auth/device/enroll/verify', x.create((await x.post('/auth/device/enroll/options')).body.data))).body.data.stage; };
const forget = (userId: string) => db.session.updateMany({ where: { userId }, data: { reauthAt: null } });
beforeAll(async () => { ({ admin1: main, approve } = await world()); await db.device.updateMany({ where: { userId: main.userId }, data: { platform: 'Windows / Chrome', label: 'Office computer' } }); });

describe('second device of a Super Administrator', () => {
  let phone: Phone;
  it('is approved by the person on the first device, only with the password, and both keep working', async () => {
    phone = await ask(main, 'My phone', 'Android 10 / Chrome', 61); await forget(main.userId); const d = await pending(main.userId), url = `/devices/${d.id}/decision`;
    expect((await main.phone.get('/devices')).body.data.find((x: any) => x.id === d.id)).toMatchObject({ own: true, replaces: null });
    expect(err(await main.phone.post(url, { approve: true }))).toBe('REAUTH_REQUIRED'); expect((await db.device.findUniqueOrThrow({ where: { id: d.id } })).status).toBe('PENDING');
    // The waiting device cannot approve itself.
    expect(err(await phone.post(url, { approve: true }))).toBe('WRONG_STAGE');
    await reauth(main); expect((await main.phone.post(url, { approve: true })).status).toBe(200);
    // The first device passed the authenticator, so the code is not asked again here.
    expect(await finish(main, phone)).toBe('FULL'); await phone.session();
    expect((await phone.get('/employees')).status).toBe(200); expect((await main.phone.get('/employees')).status).toBe(200); expect(await live(main.userId)).toBe(2);
    expect(await db.securityEvent.findFirst({ where: { type: 'DEVICE_APPROVED', userId: main.userId, severity: 'WARNING' } })).toBeTruthy();
  });
  it('signing in again on one leaves the other signed in', async () => { expect((await main.phone.signIn(main)).body.data.stage).toBe('FULL'); expect((await phone.get('/employees')).status).toBe(200); });
  it('never becomes three: a new phone takes the place of the old phone', async () => {
    const x = await ask(main, 'New phone', 'Android 16 / Chrome', 62), d = await pending(main.userId); expect((await main.phone.get('/devices')).body.data.find((r: any) => r.id === d.id).replaces).toBe('My phone');
    await reauth(main); expect((await main.phone.post(`/devices/${d.id}/decision`, { approve: true })).status).toBe(200); expect(await live(main.userId)).toBe(2);
    expect((await phone.get('/employees')).status).toBe(401); expect((await main.phone.get('/employees')).status).toBe(200); expect(await finish(main, x)).toBe('FULL'); await x.session(); phone = x;
  });
  it('can be removed from the other device, for example when lost, but nobody removes the device in use', async () => {
    const rows = (await main.phone.get('/devices')).body.data.filter((r: any) => r.own && r.status === 'ACTIVE'), here = rows.find((r: any) => r.current), there = rows.find((r: any) => !r.current); await reauth(main);
    expect(err(await main.phone.post(`/devices/${here.id}/revoke`, { reason: 'Wrong one' }))).toBe('SELF_APPROVAL'); expect((await main.phone.post(`/devices/${there.id}/revoke`, { reason: 'Phone is lost' })).status).toBe(200);
    expect((await main.phone.get('/employees')).status).toBe(200); expect(err(await phone.session())).toBeTruthy(); expect(await live(main.userId)).toBe(1);
  });
});
describe('everybody else', () => {
  it('still has one device, and an administrator cannot approve the own one', async () => {
    const e = await enroll(await makeEmployee('MES-0300'), approve); const x = await ask(e, 'Another', 'Windows / Chrome', 63); await approve((await pending(e.userId)).id); expect(await live(e.userId)).toBe(1); expect((await e.phone.get('/employees/me')).status).toBe(401); void x;
    const a = await enroll(await makeEmployee('MES-0301', { role: 'ADMIN' }), approve); await db.userPermission.create({ data: { userId: a.userId, permissionKey: 'devices.manage', grantedById: main.userId } }); await db.user.update({ where: { id: a.userId }, data: { allDepartments: true } });
    await ask(a, 'Second', 'Windows / Chrome', 64); await reauth(a); expect(err(await a.phone.post(`/devices/${(await pending(a.userId)).id}/decision`, { approve: true }))).toBe('SELF_APPROVAL');
  });
  it('loses the second device when Super Administrator access is removed', async () => {
    const s = await enroll(await makeEmployee('MES-0002', { role: 'SUPER_ADMIN', slot: 2 }), serverApprove); const l = await ask(s, 'Laptop', 'Windows / Chrome', 65); await approve((await pending(s.userId)).id);
    // Approved by the other Super Administrator, not by the owner: the authenticator is asked.
    expect(await finish(s, l)).toBe('MFA_VERIFY'); expect(await live(s.userId)).toBe(2);
    await reauth(main); expect((await main.phone.post(`/employees/${s.id}/super-admin`, { grant: false, reason: 'Left the office' })).status).toBe(200); expect(await live(s.userId)).toBe(1);
  });
});
describe('phone of a Super Administrator with the password only', () => {
  const set = async (p: Person, on: boolean) => { const { settings } = (await p.phone.get('/settings')).body.data; return p.phone.put('/settings', { ...settings, security: { ...settings.security, superPhoneByPassword: on } }); };
  it('is off at first, and only a Super Administrator can switch it on, with the password', async () => {
    expect((await main.phone.get('/settings')).body.data.settings.security.superPhoneByPassword).toBe(false);
    const x = await ask(main, 'My phone', 'Android 10 / Chrome', 71); expect((await x.session()).body.data.stage).toBe('DEVICE_PENDING');
    await forget(main.userId); expect(err(await set(main, true))).toBe('REAUTH_REQUIRED');
    const a = await enroll(await makeEmployee('MES-0310', { role: 'ADMIN' }), approve); await db.userPermission.create({ data: { userId: a.userId, permissionKey: 'settings.manage', grantedById: main.userId } }); await reauth(a);
    const { settings } = (await main.phone.get('/settings')).body.data; expect((await a.phone.put('/settings', { ...settings, security: { ...settings.security, superPhoneByPassword: true } })).status).toBe(403);
    await reauth(main); expect((await set(main, true)).status).toBe(200);
  });
  it('opens at once on any network, without approval and code, and leaves the computer signed in', async () => {
    const x = await ask(main, 'My phone', 'Android 10 / Chrome', 72); expect(await finish(main, x)).toBe('FULL'); await x.session(); expect((await x.get('/employees')).status).toBe(200); expect((await main.phone.get('/employees')).status).toBe(200); expect(await live(main.userId)).toBe(2);
    expect(await db.securityEvent.count({ where: { type: 'DEVICE_APPROVED', severity: 'CRITICAL', userId: main.userId } })).toBe(1);
    // Signing in again asks for the password only.
    expect((await x.signIn(main)).body.data.stage).toBe('FULL');
    // Another phone takes the place of the phone, never of the computer.
    const y = await ask(main, 'New phone', 'iPhone / Safari', 73); expect(await finish(main, y)).toBe('FULL'); expect(await live(main.userId)).toBe(2); expect((await x.get('/employees')).status).toBe(401); expect((await main.phone.get('/employees')).status).toBe(200);
  });
  it('still needs the right password, and computers and all other staff still need an approval', async () => {
    expect((await new Phone().login(main.code, 'Wrong-Password-1')).status).toBe(401);
    const c = await ask(main, 'Another computer', 'Windows / Chrome', 74); expect((await c.session()).body.data.stage).toBe('DEVICE_PENDING');
    const e = await enroll(await makeEmployee('MES-0311'), approve), z = await ask(e, 'Phone', 'Android 10 / Chrome', 75); expect((await z.session()).body.data.stage).toBe('DEVICE_PENDING');
  });
  it('stops when it is switched off again', async () => { await main.phone.signIn(main); await reauth(main); expect((await set(main, false)).status).toBe(200); const x = await ask(main, 'My phone', 'Android 10 / Chrome', 76); expect((await x.session()).body.data.stage).toBe('DEVICE_PENDING'); });
});
describe('new password with the old one on the sign-in page', () => {
  const NEW = 'Lemon-Cloud-31-Boat', change = (x: Phone, p: Person, more = {}) => x.post('/auth/forgot/change', { employeeId: p.code, oldPassword: p.password, newPassword: NEW, ...more });
  it('works at once on the registered device and ends the open session', async () => {
    const e = await enroll(await makeEmployee('MES-0320'), approve);
    expect((await change(e.phone, e, { oldPassword: 'Not-The-Old-1' })).status).toBe(401); expect((await change(e.phone, e, { newPassword: 'short' })).status).toBe(400); expect((await change(e.phone, e, { newPassword: e.password })).status).toBe(400);
    expect((await change(e.phone, e)).body.data).toEqual({ changed: true }); expect((await e.phone.get('/employees/me')).status).toBe(401);
    expect((await e.phone.login(e.code, e.password)).status).toBe(401); e.password = NEW; expect((await e.phone.signIn(e)).body.data.stage).toBe('FULL');
  });
  it('works at once on another device too, but opens nothing there', async () => {
    const e = await enroll(await makeEmployee('MES-0321'), approve), x = new Phone(), asked = await db.passwordRequest.count();
    expect((await change(x, e)).body.data).toEqual({ changed: true }); expect(await db.passwordRequest.count()).toBe(asked); expect((await e.phone.get('/employees/me')).status).toBe(401); expect((await x.get('/employees/me')).status).toBe(401);
    expect((await x.login(e.code, NEW)).body.data.stage).toBe('DEVICE_REQUEST'); e.password = NEW; expect((await e.phone.signIn(e)).body.data.stage).toBe('FULL');
    expect(await db.securityEvent.count({ where: { type: 'PASSWORD_CHANGED', severity: 'WARNING', userId: e.userId } })).toBe(1);
    expect(err(await change(new Phone(), main))).toBe('NOT_REGISTERED'); expect(err(await change(new Phone(), { ...e, code: 'MES-9999' }))).toBe('INVALID_CREDENTIALS');
  });
  it('counts wrong old passwords towards the lock', async () => { const e = await enroll(await makeEmployee('MES-0322'), approve); let r: any; for (let i = 0; i < 5; i++) r = await change(new Phone(), e, { oldPassword: 'Not-The-Old-1' }); expect(err(r)).toBe('ACCOUNT_LOCKED'); expect(err(await change(new Phone(), e))).toBe('ACCOUNT_LOCKED'); });
});
