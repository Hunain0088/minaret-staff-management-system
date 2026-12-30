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
    expect((await admin1.phone.get('/org/departments')).body.data.map((d: any) => [d.name, d.timing.startTime]).sort()).toEqual([['Accounts', '09:00'], ['Primary', '08:00']]); expect((await admin1.phone.get('/org/timing')).body.data).toEqual({ startTime: '08:00', endTime: '14:00', graceMinutes: 10, friday: null });
    const r = await admin1.phone.post('/employees', person('MES-0300', { departmentId: primary, timing: { startTime: '07:40', endTime: '13:30' } })); expect(r.status).toBe(200); expect(await times(r.body.data.id)).toMatchObject({ startTime: '07:40', endTime: '13:30' }); expect(await today(t1.phone)).toMatchObject({ startTime: '08:00' });
    // The same times again: one shift for both people. The times of the department: nothing of their own.
    await admin1.phone.post('/employees', person('MES-0301', { departmentId: primary, timing: { startTime: '07:40', endTime: '13:30' } })); await admin1.phone.post('/employees', person('MES-0302', { departmentId: primary, timing: { startTime: '08:00', endTime: '14:00' } }));
    expect(await db.shift.count({ where: { name: { startsWith: 'Timing 7:40 AM' } } })).toBe(1); expect(await db.shiftAssignment.count({ where: { scope: 'EMPLOYEE' } })).toBe(2);
    for (const timing of [{ startTime: '08:00', endTime: '08:00' }, { startTime: '25:00', endTime: '08:00' }]) expect((await admin1.phone.post('/employees', person('MES-0303', { timing }))).status).toBe(400); expect(await db.employee.count({ where: { employeeCode: 'MES-0303' } })).toBe(0);
  });
  it('can be changed later, and earlier days keep the old times', async () => {
    const e = await db.employee.findUniqueOrThrow({ where: { employeeCode: 'MES-0300' } }), put = (timing: object) => admin1.phone.put(`/employees/${e.id}`, { ...person('MES-0300', { departmentId: primary, timing }), password: undefined });
    await at('2026-02-04', '07:00'); expect((await put({ startTime: '10:00', endTime: '15:00' })).status).toBe(200); expect(await times(e.id)).toMatchObject({ startTime: '10:00', endTime: '15:00' });
    const { loadSchedule } = await import('../src/lib/schedule.js'), plan = await loadSchedule('2026-02-02', '2026-02-04'); expect([plan(e, '2026-02-03').shift!.startTime, plan(e, '2026-02-04').shift!.startTime]).toEqual(['07:40', '10:00']);
    expect((await put({ startTime: '10:00', endTime: '15:00' })).status).toBe(200); expect(await db.shiftAssignment.count({ where: { employeeId: e.id, cancelledAt: null } })).toBe(2);
  });
  it('make check-in possible in a system without any shift', async () => {
    await db.shiftAssignment.updateMany({ data: { cancelledAt: new Date() } }); expect((await t1.phone.get('/attendance/today')).body.data.canCheckIn).toBe(false); await db.employee.update({ where: { id: t1.id }, data: { departmentId: null } });
    const p = { ...person('MES-0100', { timing: { startTime: '07:40', endTime: '14:00' } }), password: undefined }; expect((await admin1.phone.put(`/employees/${t1.id}`, p)).status).toBe(200); expect((await t1.phone.get('/attendance/today')).body.data).toMatchObject({ canCheckIn: true, shift: { graceMinutes: 5 } }); await reauth(admin1);
  });
});
describe('grace time', () => {
  const shift = (name: string) => db.shift.findFirstOrThrow({ where: { name }, include: { versions: { orderBy: { effectiveFrom: 'asc' } } } }), graceOf = async (p: Person) => (await p.phone.get('/attendance/today')).body.data.shift.graceMinutes, set = (from: string, ...shifts: [string, number][]) => admin1.phone.post('/org/grace', { from, shifts: shifts.map(([shiftId, graceMinutes]) => ({ shiftId, graceMinutes })) });
  // The test before this one ended every schedule.
  beforeAll(async () => { await db.shiftAssignment.create({ data: { shiftId: (await shift('Timing 9:00 AM to 5:00 PM')).id, scope: 'DEPARTMENT', departmentId: accounts, kind: 'REGULAR', effectiveFrom: new Date('2026-02-05T00:00:00Z') } }); });
  it('changes for several shifts at once, from today or later, and leaves recorded attendance alone', async () => {
    await at('2026-02-16', '09:12'); await admin1.phone.signIn(admin1); await t2.phone.signIn(t2); const a = await shift('Timing 9:00 AM to 5:00 PM'); expect(await graceOf(t2)).toBe(10);
    expect((await t2.phone.mark('CHECK_IN')).body.data).toMatchObject({ status: 'LATE', lateMinutes: 12 });
    expect((await set('2026-02-16', [a.id, 15])).status).toBe(200); expect(await db.attendanceRecord.findFirst({ where: { employeeId: t2.id }, orderBy: { date: 'desc' } })).toMatchObject({ status: 'LATE', lateMinutes: 12 });
    await at('2026-02-17', '09:12'); await admin1.phone.signIn(admin1); await t2.phone.signIn(t2); expect(await graceOf(t2)).toBe(15); expect((await t2.phone.mark('CHECK_IN')).body.data).toMatchObject({ status: 'PRESENT', lateMinutes: 0 });
    // The day before keeps its rule: nothing is rewritten.
    const v = (await shift('Timing 9:00 AM to 5:00 PM')).versions; expect(v.at(-1)).toMatchObject({ graceMinutes: 15, startTime: '09:00', endTime: '17:00' }); expect(v[0].graceMinutes).toBe(10);
  });
  it('from tomorrow does not touch today, also for rules already planned, and new timings take it over', async () => {
    const a = await shift('Timing 9:00 AM to 5:00 PM'), all = await db.shift.findMany({ where: { active: true } }); await db.shiftVersion.create({ data: { ...a.versions.at(-1)!, id: undefined, createdAt: undefined, effectiveFrom: new Date('2026-03-01T00:00:00Z'), startTime: '09:30' } as any });
    expect((await set('2026-02-18', ...all.map((s) => [s.id, 20] as [string, number]))).status).toBe(200); expect(await graceOf(t2)).toBe(15); const v = (await shift('Timing 9:00 AM to 5:00 PM')).versions; expect(v.at(-1)).toMatchObject({ startTime: '09:30', graceMinutes: 20 });
    await reauth(admin1); expect((await admin1.phone.post('/employees', person('MES-0390', { departmentId: accounts, timing: { startTime: '10:00', endTime: '17:00' } }))).status).toBe(200); expect((await shift('Timing 10:00 AM to 5:00 PM')).versions[0].graceMinutes).toBe(20);
    await at('2026-02-18', '07:00'); await t2.phone.signIn(t2); expect(await graceOf(t2)).toBe(20); expect(await db.auditLog.count({ where: { action: 'GRACE_CHANGED' } })).toBeGreaterThan(all.length);
  });
  it('is refused for the past, for impossible values and for employees', async () => { await admin1.phone.signIn(admin1); const a = await shift('Timing 9:00 AM to 5:00 PM'); for (const [d, n] of [['2026-02-17', 5], ['2026-02-19', 121], ['2026-02-19', -1], ['2026-02-19', 2.5]] as const) expect((await set(d, [a.id, n])).status).toBe(400); expect((await t2.phone.post('/org/grace', { from: '2026-02-19', shifts: [{ shiftId: a.id, graceMinutes: 60 }] })).status).toBe(403); });
  it('can be set for one person, on creation and later, and wins over the shift', async () => {
    await at('2026-02-19', '09:12'); await admin1.phone.signIn(admin1); await t2.phone.signIn(t2); expect(await graceOf(t2)).toBe(20); await reauth(admin1);
    const own = (graceMinutes: number | null, employeeId = t2.id) => admin1.phone.put('/org/grace/people', { people: [{ employeeId, graceMinutes }] }), a = await shift('Timing 9:00 AM to 5:00 PM');
    expect((await own(5)).status).toBe(200); expect(await graceOf(t2)).toBe(5); expect(await db.auditLog.count({ where: { action: 'GRACE_CHANGED', entity: 'Employee' } })).toBe(1);
    expect((await admin1.phone.get('/org/grace/people')).body.data.find((p: any) => p.id === t2.id)).toMatchObject({ shiftGrace: 20, graceMinutes: 5, startTime: '09:00' });
    // One grace period for the whole shift leaves the person's own alone, and the person's own never reaches the shift.
    await set('2026-02-19', [a.id, 30]); expect(await graceOf(t2)).toBe(5); expect((await t2.phone.mark('CHECK_IN')).body.data).toMatchObject({ status: 'LATE', lateMinutes: 12 });
    const r = await admin1.phone.post('/employees', person('MES-0391', { departmentId: accounts, graceMinutes: 0, timing: { startTime: '11:00', endTime: '17:00' } })); expect(r.status).toBe(200);
    expect((await admin1.phone.get(`/employees/${r.body.data.id}`)).body.data).toMatchObject({ graceMinutes: 0, timing: { startTime: '11:00', graceMinutes: 30 } }); expect((await shift('Timing 11:00 AM to 5:00 PM')).versions[0].graceMinutes).toBe(30);
    // The edit form: a number sets it, empty follows the shift again, and a form that does not mention it changes nothing.
    const put = (more: object) => admin1.phone.put(`/employees/${r.body.data.id}`, { ...person('MES-0391', { departmentId: accounts, ...more }), password: undefined }), now = async () => (await db.employee.findUniqueOrThrow({ where: { id: r.body.data.id } })).graceMinutes;
    expect((await put({ graceMinutes: 25 })).status).toBe(200); expect(await now()).toBe(25); await put({}); expect(await now()).toBe(25); await put({ graceMinutes: null }); expect(await now()).toBeNull();
    for (const n of [121, -1, 2.5, '5']) expect((await put({ graceMinutes: n })).status).toBe(400); expect((await own(121)).status).toBe(400);
    // Today was recorded with 5 and stays so; the next day follows the shift.
    expect((await own(null)).status).toBe(200); expect(await graceOf(t2)).toBe(5); await at('2026-02-20', '07:00'); await t2.phone.signIn(t2); expect(await graceOf(t2)).toBe(30);
    expect((await t2.phone.get('/org/grace/people')).status).toBe(403); expect((await t2.phone.put('/org/grace/people', { people: [{ employeeId: t2.id, graceMinutes: 90 }] })).status).toBe(403);
  });
  it('the session names the job of the person', async () => { expect((await t2.phone.get('/auth/session')).body.data.user).toMatchObject({ category: expect.any(String), designation: null }); });
});
describe('half day by the time of check-in', () => {
  const save = (id: string, name: string, halfDayAfter: string | null | undefined, more = {}) => admin1.phone.put(`/org/departments/${id}`, { name, halfDayAfter, ...more }), day = async (d: string, t: string) => { await at(d, t); await admin1.phone.signIn(admin1); await t2.phone.signIn(t2); };
  it('is set for a department and applies only after that minute', async () => {
    await day('2026-02-23', '08:00'); expect((await save(accounts, 'Accounts', '11:00')).status).toBe(200); expect((await admin1.phone.get('/org/departments')).body.data.map((d: any) => [d.name, d.halfDayAfter]).sort()).toEqual([['Accounts', '11:00'], ['Primary', null]]);
    await day('2026-02-23', '11:00'); expect((await t2.phone.get('/attendance/today')).body.data.shift.halfDayFrom).toBe('2026-02-23T06:00:00.000Z'); expect((await t2.phone.mark('CHECK_IN')).body.data).toMatchObject({ status: 'LATE', lateMinutes: 120 });
    await day('2026-02-24', '11:01'); expect((await t2.phone.mark('CHECK_IN')).body.data).toMatchObject({ status: 'HALF_DAY', lateMinutes: 121 });
    // Staying to the end does not undo it.
    await day('2026-02-24', '17:05'); expect((await t2.phone.mark('CHECK_OUT')).body.data).toMatchObject({ status: 'HALF_DAY', workedMinutes: 364, earlyMinutes: 0 });
  });
  it('can be switched off, and recorded days keep their result', async () => {
    await day('2026-02-25', '08:00'); expect((await save(accounts, 'Accounts', undefined)).status).toBe(200); expect((await db.department.findUniqueOrThrow({ where: { id: accounts } })).halfDayAfter).toBe('11:00');
    for (const x of ['9:00', '25:00', '08:30', '17:00']) expect((await save(accounts, 'Accounts', x)).status).toBe(400); expect((await save(accounts, 'Accounts', '')).status).toBe(200);
    await day('2026-02-25', '11:30'); expect((await t2.phone.mark('CHECK_IN')).body.data.status).toBe('LATE'); expect(await db.attendanceRecord.findFirst({ where: { employeeId: t2.id, date: new Date('2026-02-24T00:00:00Z') } })).toMatchObject({ status: 'HALF_DAY' });
    expect((await t2.phone.put(`/org/departments/${accounts}`, { name: 'Accounts', halfDayAfter: null })).status).toBe(403);
  });
  it('can be given with a new department', async () => {
    const r = await admin1.phone.post('/org/departments', { name: 'Reception', timing: { startTime: '08:00', endTime: '15:00' }, halfDayAfter: '10:00' }); expect(r.status).toBe(200); expect(await db.department.findUniqueOrThrow({ where: { id: r.body.data.id } })).toMatchObject({ halfDayAfter: '10:00' });
    expect((await admin1.phone.post('/org/departments', { name: 'Security', timing: { startTime: '08:00', endTime: '15:00' }, halfDayAfter: '07:00' })).status).toBe(400); expect(await db.department.count({ where: { name: 'Security' } })).toBe(0);
  });
  it('leaves out a time that does not fit the shift, and never cuts into the grace period', async () => {
    const { halfDayFrom } = await import('../src/lib/schedule.js'), s = { startTime: '09:00', endTime: '17:00', graceMinutes: 30 } as any, f = (halfDayAfter: string | null, more = {}) => halfDayFrom('2026-02-23', { ...s, halfDayAfter, ...more })?.toISOString() ?? null;
    expect([f(null), f('08:00'), f('09:00'), f('17:00'), f('09:10'), f('11:00')]).toEqual([null, null, null, null, '2026-02-23T04:30:00.000Z', '2026-02-23T06:00:00.000Z']); expect(f('01:00', { startTime: '20:00', endTime: '04:00' })).toBe('2026-02-23T20:00:00.000Z');
  });
});
// 27 February 2026 is a Friday.
describe('other times on Friday', () => {
  const day = async (d: string, t: string) => { await at(d, t); await admin1.phone.signIn(admin1); await t2.phone.signIn(t2); }, today = async () => (await t2.phone.get('/attendance/today')).body.data.shift, usual = { startTime: '09:00', endTime: '17:00' }, friday = { startTime: '08:30', endTime: '12:30' };
  const dept = (timing: object) => admin1.phone.put(`/org/departments/${accounts}`, { name: 'Accounts', timing }), timing = async () => (await admin1.phone.get('/org/departments')).body.data.find((d: any) => d.id === accounts).timing;
  it('apply on Fridays only, for late arrival and for the length of the day', async () => {
    await day('2026-02-26', '08:00'); expect((await dept({ ...usual, friday })).status).toBe(200); expect(await timing()).toMatchObject({ ...usual, friday }); expect(await today()).toMatchObject(usual);
    await day('2026-02-27', '08:59'); const g = (await today()).graceMinutes; expect(await today()).toMatchObject(friday); expect(g).toBeLessThan(31);
    // The form still shows the times of the other days, and saving it unchanged on a Friday changes nothing.
    expect(await timing()).toMatchObject({ ...usual, friday }); const n = await db.shiftAssignment.count(); expect((await dept({ ...usual, friday })).status).toBe(200); expect((await dept(usual)).status).toBe(200); expect(await db.shiftAssignment.count()).toBe(n);
    await day('2026-02-27', '09:05'); expect((await t2.phone.mark('CHECK_IN')).body.data).toMatchObject({ status: 'LATE', lateMinutes: 35 });
    await day('2026-02-27', '12:30'); expect((await t2.phone.mark('CHECK_OUT')).body.data).toMatchObject({ status: 'LATE', earlyMinutes: 0, workedMinutes: 205 });
    await day('2026-02-28', '08:00'); expect(await today()).toMatchObject(usual);
  });
  it('can be set for one person, and switched off again', async () => {
    const save = (t: object) => admin1.phone.put(`/employees/${t2.id}`, { ...person('MES-0200', { departmentId: accounts, timing: t }), password: undefined }), plan = async (d: string) => (await import('../src/lib/schedule.js')).loadSchedule(d, d).then(async (f) => f(await db.employee.findUniqueOrThrow({ where: { id: t2.id } }), d).shift!);
    expect((await save({ ...usual, friday: { startTime: '10:00', endTime: '13:00' } })).status).toBe(200); expect(await plan('2026-03-06')).toMatchObject({ startTime: '10:00', endTime: '13:00' }); expect(await plan('2026-03-07')).toMatchObject(usual);
    const [f, u] = [await plan('2026-03-06'), await plan('2026-03-07')]; expect([f.minWorkMinutes, f.halfDayMinutes]).toEqual([Math.floor((u.minWorkMinutes * 180) / 480), Math.floor((u.halfDayMinutes * 180) / 480)]); expect(await timing()).toMatchObject({ friday });
    for (const f of [{ startTime: '10:00', endTime: '' }, { startTime: '10:00', endTime: '10:00' }]) expect((await save({ ...usual, friday: f })).status).toBe(400);
    expect((await save({ ...usual, friday: null })).status).toBe(200); expect(await plan('2026-03-06')).toMatchObject(usual);
  });
  it('can be set in the rules of a shift, both times or none', async () => {
    const rules = { effectiveFrom: '2026-03-02', startTime: '08:00', endTime: '14:00', graceMinutes: 5, earlyLeaveMinutes: 5, minWorkMinutes: 330, halfDayMinutes: 150, checkInOpensMinutes: 60, checkOutClosesMinutes: 60, workingDays: [1, 2, 3, 4, 5] };
    expect((await admin1.phone.post('/org/shifts', { name: 'Friday A', type: 'MORNING', ...rules, fridayStart: '08:00' })).status).toBe(400); expect((await admin1.phone.post('/org/shifts', { name: 'Friday A', type: 'MORNING', ...rules, fridayStart: '08:00', fridayEnd: '12:00' })).status).toBe(200);
    const s = (await admin1.phone.get('/org/shifts')).body.data.find((x: any) => x.name === 'Friday A'); expect(s.versions[0]).toMatchObject({ fridayStart: '08:00', fridayEnd: '12:00' });
    // A new grace period keeps the Friday times.
    await admin1.phone.post('/org/grace', { from: '2026-03-03', shifts: [{ shiftId: s.id, graceMinutes: 9 }] }); expect(await db.shiftVersion.findFirst({ where: { shiftId: s.id }, orderBy: { effectiveFrom: 'desc' } })).toMatchObject({ graceMinutes: 9, fridayEnd: '12:00' });
  });
});
