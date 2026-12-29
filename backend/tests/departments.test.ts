import { beforeAll, describe, expect, it } from 'vitest';
import { at, db, enroll, makeEmployee, Phone, reauth, serverApprove, standardShift, world, type Person } from './helpers.js';

let admin1: Person, primary: string, accounts: string, casual: any, t1: Person, t2: Person;
const person = (code: string, o: object = {}) => ({ employeeCode: code, fullName: `Person ${code}`, category: 'TEACHER', employmentType: 'PERMANENT', joiningDate: '2026-01-05', password: 'Blue-Kite-77-Sky', ...o });
beforeAll(async () => {
  ({ admin1 } = await world()); await at('2026-02-02', '07:00'); await standardShift();
  const dep = async (name: string, timing?: object) => (await admin1.phone.post('/org/departments', { name, timing })).body.data.id; primary = await dep('Primary'); accounts = await dep('Accounts', { startTime: '09:00', endTime: '17:00' });
  t1 = await enroll(await makeEmployee('MES-0100', { departmentId: primary }), serverApprove); t2 = await enroll(await makeEmployee('MES-0200', { departmentId: accounts }), serverApprove);
  casual = await db.leaveType.findUniqueOrThrow({ where: { name: 'Casual Leave' } }); await db.leaveType.update({ where: { id: casual.id }, data: { defaultDays: 10 } });
});
const left = async (p: Person) => (await p.phone.get('/leaves/mine')).body.data.balances.find((b: any) => b.leaveTypeId === casual.id), rule = (id: string, days: number | null, allowed = true) => admin1.phone.put(`/leaves/rules/${id}`, { rules: [{ leaveTypeId: casual.id, days, allowed }] });
const ask = (p: Person, startDate: string, endDate = startDate) => p.phone.post('/leaves', { leaveTypeId: casual.id, startDate, endDate, reason: 'Family work' });
describe('leave of each department', () => {
  it('gives each department its own days', async () => {
    expect((await left(t1)).remaining).toBe(10); expect((await rule(accounts, 3)).status).toBe(200); expect((await left(t1)).remaining).toBe(10); expect((await left(t2)).remaining).toBe(3);
    expect((await ask(t2, '2026-02-09', '2026-02-12')).body.error.message).toContain('Only 3 days'); expect((await ask(t2, '2026-02-09', '2026-02-10')).status).toBe(200); expect((await ask(t1, '2026-02-09', '2026-02-12')).status).toBe(200);
    expect((await admin1.phone.get('/leaves')).body.data.map((l: any) => [l.employeeCode, l.departmentId]).sort()).toEqual([['MES-0100', primary], ['MES-0200', accounts]]);
  });
  it('changes allocations already opened, but not one set by hand or below what was used', async () => {
    const l = await db.leaveRequest.findFirstOrThrow({ where: { employeeId: t2.id } }); expect((await admin1.phone.post(`/leaves/${l.id}/decision`, { approve: true })).status).toBe(200); expect(await left(t2)).toMatchObject({ allocated: 3, used: 2 });
    await rule(accounts, 5); expect((await left(t2)).remaining).toBe(3); expect((await rule(accounts, 1)).body.data.kept).toBe(1); expect(await left(t2)).toMatchObject({ allocated: 5, used: 2 }); await rule(accounts, 5);
    await admin1.phone.put(`/leaves/balances/${t2.id}`, { leaveTypeId: casual.id, year: 2026, allocated: 8, reason: 'Long service' }); await rule(accounts, 6); expect((await left(t2)).allocated).toBe(8);
  });
  it('can take a leave type away from one department only', async () => { await rule(primary, null, false); expect((await ask(t1, '2026-02-20')).body.error.message).toContain('not available for your department'); await rule(primary, null); expect(await db.leaveRule.count({ where: { departmentId: primary } })).toBe(0); expect((await ask(t1, '2026-02-20')).status).toBe(200); });
  it('is only for those who may allocate leave', async () => { expect((await t1.phone.get('/leaves/rules')).status).toBe(403); expect((await t1.phone.put(`/leaves/rules/${primary}`, { rules: [] })).status).toBe(403); });
});
describe('check-in and check-out times on the form', () => {
  const today = async (p: Phone) => (await p.get('/attendance/today')).body.data.shift, times = async (id: string) => (await admin1.phone.get(`/employees/${id}`)).body.data.timing;
  it('come from the department, or are set for one person', async () => {
    expect(await today(t2.phone)).toMatchObject({ startTime: '09:00', endTime: '17:00', graceMinutes: 10 }); expect(await today(t1.phone)).toMatchObject({ startTime: '08:00', endTime: '14:00' });
    expect((await admin1.phone.get('/org/departments')).body.data.map((d: any) => [d.name, d.timing.startTime]).sort()).toEqual([['Accounts', '09:00'], ['Primary', '08:00']]); expect((await admin1.phone.get('/org/timing')).body.data).toEqual({ startTime: '08:00', endTime: '14:00' });
    const r = await admin1.phone.post('/employees', person('MES-0300', { departmentId: primary, timing: { startTime: '07:40', endTime: '13:30' } })); expect(r.status).toBe(200); expect(await times(r.body.data.id)).toEqual({ startTime: '07:40', endTime: '13:30' }); expect(await today(t1.phone)).toMatchObject({ startTime: '08:00' });
    // The same times again: one shift for both people. The times of the department: nothing of their own.
    await admin1.phone.post('/employees', person('MES-0301', { departmentId: primary, timing: { startTime: '07:40', endTime: '13:30' } })); await admin1.phone.post('/employees', person('MES-0302', { departmentId: primary, timing: { startTime: '08:00', endTime: '14:00' } }));
    expect(await db.shift.count({ where: { name: { startsWith: 'Timing 07:40' } } })).toBe(1); expect(await db.shiftAssignment.count({ where: { scope: 'EMPLOYEE' } })).toBe(2);
    for (const timing of [{ startTime: '08:00', endTime: '08:00' }, { startTime: '25:00', endTime: '08:00' }]) expect((await admin1.phone.post('/employees', person('MES-0303', { timing }))).status).toBe(400); expect(await db.employee.count({ where: { employeeCode: 'MES-0303' } })).toBe(0);
  });
  it('can be changed later, and earlier days keep the old times', async () => {
    const e = await db.employee.findUniqueOrThrow({ where: { employeeCode: 'MES-0300' } }), put = (timing: object) => admin1.phone.put(`/employees/${e.id}`, { ...person('MES-0300', { departmentId: primary, timing }), password: undefined });
    await at('2026-02-04', '07:00'); expect((await put({ startTime: '10:00', endTime: '15:00' })).status).toBe(200); expect(await times(e.id)).toEqual({ startTime: '10:00', endTime: '15:00' });
    const { loadSchedule } = await import('../src/lib/schedule.js'), plan = await loadSchedule('2026-02-02', '2026-02-04'); expect([plan(e, '2026-02-03').shift!.startTime, plan(e, '2026-02-04').shift!.startTime]).toEqual(['07:40', '10:00']);
    expect((await put({ startTime: '10:00', endTime: '15:00' })).status).toBe(200); expect(await db.shiftAssignment.count({ where: { employeeId: e.id, cancelledAt: null } })).toBe(2);
  });
  it('make check-in possible in a system without any shift', async () => {
    await db.shiftAssignment.updateMany({ data: { cancelledAt: new Date() } }); expect((await t1.phone.get('/attendance/today')).body.data.canCheckIn).toBe(false); await db.employee.update({ where: { id: t1.id }, data: { departmentId: null } });
    const p = { ...person('MES-0100', { timing: { startTime: '07:40', endTime: '14:00' } }), password: undefined }; expect((await admin1.phone.put(`/employees/${t1.id}`, p)).status).toBe(200); expect((await t1.phone.get('/attendance/today')).body.data).toMatchObject({ canCheckIn: true, shift: { graceMinutes: 5 } }); await reauth(admin1);
  });
});
