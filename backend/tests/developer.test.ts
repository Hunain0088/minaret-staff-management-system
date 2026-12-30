import { beforeAll, describe, expect, it } from 'vitest';
import { FEATURES } from '../src/lib/features.js';
import { db, enroll, makeEmployee, Phone, reauth, serverApprove, world, type Person } from './helpers.js';

let main: Person, other: Person, staff: Person, dev: Person;
const err = (r: any) => r.body.error?.code, PW = 'Copper-Lantern-52-Rain', add = (p: Person, password = PW) => p.phone.post('/employees/developer', { password }), features = async (p: Person) => (await p.phone.session()).body.data.features;
const access = (p: Person, id: string, grant: boolean) => p.phone.post(`/employees/${id}/super-admin`, { grant, reason: 'Decided by the school' }), reset = (p: Person, id: string) => p.phone.post(`/employees/${id}/reset-password`, { reason: 'New password needed', password: 'Silver-Kettle-83-Moss' });
beforeAll(async () => { ({ admin1: main } = await world()); other = await enroll(await makeEmployee('MES-0002', { role: 'SUPER_ADMIN', slot: 2 }), serverApprove); staff = await enroll(await makeEmployee('MES-0100'), serverApprove); await reauth(other); });
describe('the Developer', () => {
  it('is added only by the main Super Administrator, after the own password, and only once', async () => {
    await db.session.updateMany({ where: { userId: main.userId }, data: { reauthAt: null } }); expect(err(await add(main))).toBe('REAUTH_REQUIRED'); expect((await add(other)).status).toBe(403); expect((await add(staff)).status).toBe(403);
    await reauth(main); expect((await add(main, 'short')).status).toBe(400); const r = await add(main); expect(r.body.data).toMatchObject({ employeeCode: 'DEV-0001' }); expect(JSON.stringify(r.body)).not.toContain(PW); expect((await add(main)).status).toBe(409);
    expect((await main.phone.get('/employees/next-code')).body.data).toBe('MES-0101');
    const e = await db.employee.findUniqueOrThrow({ where: { employeeCode: 'DEV-0001' }, include: { user: true } }); expect(e.user).toMatchObject({ roleKey: 'SUPER_ADMIN', superAdminSlot: 0, passwordEnc: null }); dev = await enroll({ id: e.id, userId: e.userId, code: 'Developer', temp: PW }, serverApprove);
  });
  it('signs in with the name and has every right, also over Super Administrators', async () => {
    const u = (await dev.phone.session()).body.data.user; expect(u).toMatchObject({ developer: true, main: true, role: 'SUPER_ADMIN' }); expect((await main.phone.session()).body.data.user).toMatchObject({ developer: false, main: true, permissions: u.permissions });
    for (const p of ['/employees', '/settings', '/backups', '/devices', '/network', '/dashboard/admin']) expect((await dev.phone.get(p)).status).toBe(200);
    await reauth(dev); expect((await access(dev, other.id, false)).status).toBe(200); expect((await access(dev, other.id, true)).status).toBe(200);
    // The numbers of the school do not count the Developer.
    expect((await main.phone.get('/dashboard/admin')).body.data.totals.employees).toBe(3);
  });
  it('cannot take the school over: the main Super Administrator stays, and decides about the Developer alone', async () => {
    expect((await access(dev, main.id, false)).status).toBe(403); expect((await reset(dev, main.id)).status).toBe(403); expect((await add(dev)).status).toBe(403);
    await db.device.updateMany({ where: { userId: other.userId }, data: { status: 'REVOKED' } }); other = await enroll({ id: other.id, userId: other.userId, code: other.code, temp: other.password }, serverApprove); await reauth(other); expect((await access(other, dev.id, false)).status).toBe(403); expect((await reset(other, dev.id)).status).toBe(403);
    await expect(db.user.update({ where: { id: staff.userId }, data: { superAdminSlot: 0 } })).rejects.toThrow();
  });
});
describe('new features', () => {
  it('are seen by the Developer first, and by everybody after the release', async () => {
    const real = FEATURES.splice(0); expect((await dev.phone.get('/developer/features')).body.data).toEqual([]); expect(await features(dev)).toEqual([]);
    FEATURES.push({ key: 'trial', title: 'Trial', text: 'Only for this test', added: '2026-12-30' });
    try {
      expect([await features(dev), await features(main), await features(staff)]).toEqual([['trial'], [], []]); expect((await main.phone.get('/developer/features')).status).toBe(403); expect((await main.phone.post('/developer/features/trial', { released: true })).status).toBe(403); expect((await staff.phone.get('/developer/features')).status).toBe(403);
      // While looking at a staff account the Developer sees how it will be there.
      await reauth(dev); expect((await dev.phone.post(`/employees/${staff.id}/view-as`)).status).toBe(200); expect(await features(dev)).toEqual(['trial']); await dev.phone.post('/auth/view-as/stop');
      expect((await dev.phone.post('/developer/features/nothing', { released: true })).status).toBe(404); expect((await dev.phone.post('/developer/features/trial', { released: true })).status).toBe(200);
      expect([await features(main), await features(staff)]).toEqual([['trial'], ['trial']]); expect((await dev.phone.get('/developer/features')).body.data[0].released).toBe(true); expect(await db.auditLog.count({ where: { action: 'FEATURE_RELEASED' } })).toBe(1);
      expect((await dev.phone.post('/developer/features/trial', { released: false })).status).toBe(200); expect([await features(main), await features(dev)]).toEqual([[], ['trial']]);
    } finally { FEATURES.splice(0, FEATURES.length, ...real); }
  });
});
describe('removing the Developer', () => {
  it('is not possible for any Super Administrator', async () => {
    await main.phone.signIn(main); await reauth(main); const d = await db.employee.findUniqueOrThrow({ where: { id: dev.id } });
    expect((await access(main, dev.id, false)).status).toBe(403); for (const status of ['ARCHIVED', 'SUSPENDED', 'DEACTIVATED']) expect((await main.phone.post(`/employees/${dev.id}/status`, { status, reason: 'Trying to close it' })).status).toBe(403);
    expect((await main.phone.put(`/employees/${dev.id}/access`, { role: 'EMPLOYEE' })).status).toBe(403); expect((await main.phone.put(`/employees/${dev.id}`, { fullName: 'Somebody', category: 'OTHER', employmentType: 'PERMANENT', joiningDate: '2026-01-05', attendanceExempt: true })).status).toBe(403);
    expect(await db.employee.findUniqueOrThrow({ where: { id: dev.id }, include: { user: true } })).toMatchObject({ fullName: d.fullName, user: { superAdminSlot: 0, status: 'ACTIVE' } }); expect((await dev.phone.get('/employees')).status).toBe(200);
  });
  it('is possible for the owner of the server, and a new one can be added', async () => {
    const { prepareAdmin } = await import('../src/cloud/admin.js'), said: string[] = [], run = (v: string) => prepareAdmin({ REMOVE_DEVELOPER: v }, (m) => void said.push(m));
    await run('MES-0001'); expect((await dev.phone.get('/employees')).status).toBe(200); await run('DEV-0001'); expect(said.map((x) => x.includes('was removed'))).toEqual([false, true]);
    expect((await dev.phone.get('/employees')).status).toBe(401); expect((await new Phone().login('DEV-0001', PW)).status).toBe(403); expect((await main.phone.get('/employees')).status).toBe(200);
    expect((await add(main)).body.data.employeeCode).toBe('DEV-0002'); expect((await new Phone().login('Developer', PW)).status).toBe(200);
  });
});
