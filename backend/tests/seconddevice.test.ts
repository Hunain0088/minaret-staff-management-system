import { beforeAll, describe, expect, it } from 'vitest';
import { db, enroll, makeEmployee, Phone, reauth, serverApprove, table, totp, world, type Person } from './helpers.js';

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
    // The authenticator is still asked on the new device.
    expect(await finish(main, phone)).toBe('MFA_VERIFY'); await phone.session(); expect(err(await phone.get('/employees'))).toBe('WRONG_STAGE');
    await db.user.update({ where: { id: main.userId }, data: { mfaLastCounter: null } }); main.lastStep = 0; const v = await phone.post('/auth/mfa/verify', { code: totp(main) }); expect(v.body).toMatchObject({ data: { stage: 'FULL' } }); await phone.session();
    expect((await phone.get('/employees')).status).toBe(200); expect((await main.phone.get('/employees')).status).toBe(200); expect(await live(main.userId)).toBe(2);
    expect(await db.securityEvent.findFirst({ where: { type: 'DEVICE_APPROVED', userId: main.userId, severity: 'WARNING' } })).toBeTruthy();
  });
  it('signing in again on one leaves the other signed in', async () => { expect((await main.phone.signIn(main)).body.data.stage).toBe('FULL'); expect((await phone.get('/employees')).status).toBe(200); });
  it('never becomes three: a new phone takes the place of the old phone', async () => {
    const x = await ask(main, 'New phone', 'Android 16 / Chrome', 62), d = await pending(main.userId); expect((await main.phone.get('/devices')).body.data.find((r: any) => r.id === d.id).replaces).toBe('My phone');
    await reauth(main); expect((await main.phone.post(`/devices/${d.id}/decision`, { approve: true })).status).toBe(200); expect(await live(main.userId)).toBe(2);
    expect((await phone.get('/employees')).status).toBe(401); expect((await main.phone.get('/employees')).status).toBe(200); expect(await finish(main, x)).toBe('MFA_VERIFY'); phone = x;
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
    const s = await enroll(await makeEmployee('MES-0002', { role: 'SUPER_ADMIN', slot: 2 }), serverApprove); await ask(s, 'Laptop', 'Windows / Chrome', 65); await approve((await pending(s.userId)).id); expect(await live(s.userId)).toBe(2);
    await reauth(main); expect((await main.phone.post(`/employees/${s.id}/super-admin`, { grant: false, reason: 'Left the office' })).status).toBe(200); expect(await live(s.userId)).toBe(1);
  });
});
