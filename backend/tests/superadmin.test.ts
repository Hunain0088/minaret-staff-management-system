import { beforeAll, describe, expect, it } from 'vitest';
import { db, enroll, makeEmployee, reauth, serverApprove, world, type Person } from './helpers.js';

let main: Person, other: Person, t: Person;
const err = (r: any) => r.body.error?.code, make = (p: Person, code: string, role = 'SUPER_ADMIN') => p.phone.post('/employees', { employeeCode: code, fullName: `Person ${code}`, role, category: 'ADMINISTRATIVE', employmentType: 'PERMANENT', joiningDate: '2026-01-05', attendanceExempt: true, password: 'Blue-Kite-77-Sky' });
const set = (p: Person, id: string, grant: boolean) => p.phone.post(`/employees/${id}/super-admin`, { grant, reason: 'Decided by the school' });
beforeAll(async () => { ({ admin1: main } = await world()); other = await enroll(await makeEmployee('MES-0002', { role: 'SUPER_ADMIN', slot: 2 }), serverApprove); t = await enroll(await makeEmployee('MES-0100'), serverApprove); await reauth(main); await reauth(other); });
describe('Super Administrators on the website', () => {
  it('has one main Super Administrator; the other one has no power over Super Administrators', async () => {
    expect((await main.phone.session()).body.data.user.main).toBe(true); expect((await other.phone.session()).body.data.user.main).toBe(false);
    for (const r of [await set(other, main.id, false), await set(other, t.id, true), await make(other, 'MES-0201'), await other.phone.post(`/employees/${main.id}/reset-password`, { reason: 'Take over', password: 'Blue-Kite-77-Sky' })]) expect(r.status).toBe(403);
    expect((await set(t, t.id, true)).status).toBe(403); expect((await set(main, main.id, false)).status).toBe(403);
  });
  it('never allows a third one', async () => { const r = await make(main, 'MES-0202'); expect(r.status).toBe(409); expect(await db.employee.count({ where: { employeeCode: 'MES-0202' } })).toBe(0); expect((await set(main, t.id, true)).status).toBe(409); });
  it('removes the other one at once and keeps the records', async () => {
    expect((await set(main, other.id, false)).status).toBe(200); expect((await other.phone.get('/employees')).status).toBe(401); const u = await db.user.findUniqueOrThrow({ where: { id: other.userId } }); expect(u).toMatchObject({ roleKey: 'EMPLOYEE', superAdminSlot: null, mfaEnabledAt: null, status: 'ACTIVE' });
    expect((await other.phone.signIn(other)).body.data.stage).toBe('FULL'); expect((await other.phone.get('/employees')).status).toBe(403); expect(await db.auditLog.count({ where: { action: 'SUPER_ADMIN_REMOVED' } })).toBe(1);
  });
  it('creates one with a password, after confirming the own password', async () => {
    await db.session.updateMany({ where: { userId: main.userId }, data: { reauthAt: null } }); expect(err(await make(main, 'MES-0203'))).toBe('REAUTH_REQUIRED'); await reauth(main);
    const r = await make(main, 'MES-0203'); expect(r.status).toBe(200); const u = (await db.employee.findUniqueOrThrow({ where: { id: r.body.data.id }, include: { user: true } })).user; expect(u).toMatchObject({ roleKey: 'SUPER_ADMIN', superAdminSlot: 2, passwordEnc: null }); await set(main, r.body.data.id, false);
  });
  it('gives the access to an existing person, who then needs an authenticator', async () => {
    expect((await set(main, t.id, true)).status).toBe(200); expect((await db.user.findUniqueOrThrow({ where: { id: t.userId } })).passwordEnc).toBeNull(); await t.phone.login(t.code, t.password); expect((await t.phone.verifyDevice()).body.data.stage).toBe('MFA_SETUP'); expect(err(await t.phone.get('/employees'))).toBe('WRONG_STAGE');
  });
});
