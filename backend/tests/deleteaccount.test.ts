import { beforeAll, describe, expect, it } from 'vitest';
import { toDbDate } from '../src/lib/clock.js';
import { at, db, enroll, makeEmployee, Phone, reauth, standardShift, world, type Person } from './helpers.js';

let main: Person, admin: Person, t: Person, other: Person, approve: (id: string) => Promise<void>;
const err = (r: any) => r.body.error?.code, drop = (p: Person, who: Person, o: object = {}) => p.phone.post(`/employees/${who.id}/delete`, { reason: 'Made by mistake', code: who.code, ...o });
beforeAll(async () => {
  ({ admin1: main, approve } = await world()); t = await enroll(await makeEmployee('MES-0100', { name: 'Ayesha Malik' }), approve); other = await enroll(await makeEmployee('MES-0099'), approve); admin = await enroll(await makeEmployee('MES-0050', { role: 'ADMIN' }), approve);
  await db.user.update({ where: { id: admin.userId }, data: { allDepartments: true } }); await standardShift();
  await at('2026-02-02', '07:55'); for (const p of [t, other]) { await p.phone.signIn(p); expect((await p.phone.mark('CHECK_IN')).status).toBe(200); } await main.phone.signIn(main); await admin.phone.signIn(admin);
  // Something in every corner: a deleted day, a correction, a leave with its balance, a password request, a look at the account.
  await reauth(main); await db.attendanceRecord.create({ data: { employeeId: t.id, date: toDbDate('2026-01-30'), status: 'ABSENT', finalized: true } });
  const casual = await db.leaveType.findFirstOrThrow({ where: { name: 'Casual Leave' } }); await db.leaveBalance.create({ data: { employeeId: t.id, leaveTypeId: casual.id, year: 2026, allocated: 12 } });
  expect((await t.phone.post('/leaves', { leaveTypeId: casual.id, startDate: '2026-02-10', endDate: '2026-02-10', reason: 'Family matter' })).status).toBe(200);
  expect((await t.phone.post('/attendance/corrections', { date: '2026-01-30', type: 'MISSING_CHECK_IN', checkIn: '08:00', reason: 'Forgot my phone' })).status).toBe(200);
  await new Phone().post('/auth/forgot', { employeeId: t.code, newPassword: 'Lemon-Cloud-31-Boat' });
  const r = await db.attendanceRecord.findFirstOrThrow({ where: { employeeId: t.id, date: toDbDate('2026-02-02') } }); expect((await main.phone.post(`/attendance/records/${r.id}/delete`, { reason: 'Test of the copy' })).status).toBe(200); await at('2026-02-02', '08:30'); await t.phone.mark('CHECK_IN');
  await db.session.updateMany({ where: { userId: main.userId }, data: { viewAsUserId: t.userId } }); await db.session.updateMany({ where: { userId: main.userId }, data: { viewAsUserId: null } });
});
describe('deleting an account', () => {
  it('does not exist before the release, and then only for a Super Administrator with the password, the ID and a reason', async () => {
    expect((await drop(main, t)).status).toBe(404); await db.systemSetting.create({ data: { key: 'state.released', value: ['delete-account'] } });
    await reauth(admin); expect((await drop(admin, t)).status).toBe(403); expect((await drop(t, other)).status).toBe(403);
    await db.session.updateMany({ where: { userId: main.userId }, data: { reauthAt: null } }); expect(err(await drop(main, t))).toBe('REAUTH_REQUIRED'); await reauth(main);
    expect((await drop(main, t, { code: 'MES-0099' })).status).toBe(400); expect((await drop(main, t, { reason: 'x' })).status).toBe(400); expect((await drop(main, main)).status).toBe(403); expect(await db.employee.count()).toBe(4);
  });
  it('refuses Super Administrators, also in the database itself', async () => {
    const s = await makeEmployee('MES-0002', { role: 'SUPER_ADMIN', slot: 2 }); expect((await drop(main, { ...s, code: 'MES-0002' } as never)).status).toBe(403);
    await expect(db.$queryRaw`SELECT msms_delete_account(${s.id}::uuid, ${main.userId}::uuid, 'Direct call', now())::text`).rejects.toThrow('cannot be deleted'); await expect(db.employee.delete({ where: { id: t.id } })).rejects.toThrow();
  });
  it('removes everything of this person and nothing of others, and keeps a copy without password or contact', async () => {
    const before = await db.attendanceRecord.count({ where: { employeeId: other.id } }); await reauth(main); const r = await drop(main, t, { code: ' mes-0100 ' }); expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await db.employee.count({ where: { id: t.id } })).toBe(0); expect(await db.user.count({ where: { id: t.userId } })).toBe(0); expect(await db.device.count({ where: { userId: t.userId } })).toBe(0); expect(await db.attendanceRecord.count({ where: { employeeId: other.id } })).toBe(before); expect((await other.phone.get('/employees/me')).status).toBe(200);
    const c = await db.deletedAccount.findFirstOrThrow(); expect(c).toMatchObject({ employeeCode: 'MES-0100', fullName: 'Ayesha Malik', reason: 'Made by mistake', deletedById: main.userId }); expect((c.attendance as any[]).map((x) => [x.date, x.status])).toEqual([['2026-01-30', 'ABSENT'], ['2026-02-02', 'LATE']]); expect(c.leaves).toHaveLength(1);
    expect(await db.auditLog.findFirstOrThrow({ where: { action: 'ACCOUNT_DELETED' } })).toMatchObject({ reason: 'Made by mistake', detail: { employeeCode: 'MES-0100', attendanceDays: 2 } }); await expect(db.deletedAccount.deleteMany()).rejects.toThrow();
    expect((await t.phone.get('/employees/me')).status).toBe(401); expect((await t.phone.login(t.code, t.password)).status).toBe(401); expect((await drop(main, t)).status).toBe(404);
  });
  it('does not suggest the ID again, and the pages still work', async () => {
    expect((await main.phone.get('/employees/next-code')).body.data).toBe('MES-0101'); for (const p of ['/employees', '/devices', '/dashboard/admin', '/leaves/rules', '/reports/payroll?from=2026-01-26&to=2026-02-25', '/attendance/deleted']) expect((await main.phone.get(p)).status, p).toBe(200);
  });
});
