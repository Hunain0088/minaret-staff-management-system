import { beforeAll, describe, expect, it } from 'vitest';
import { at, db, enroll, makeEmployee, reauth, standardShift, world, type Person } from './helpers.js';

let admin: Person, t: Person, dep: string, casual: string;
const day = async (d: string, time: string) => { await at(d, time); await admin.phone.signIn(admin); await t.phone.signIn(t); }, mark = async (d: string, time: string) => { await day(d, time); return (await t.phone.mark('CHECK_IN')).body.data; };
const save = (more: object) => admin.phone.put(`/org/departments/${dep}`, { name: 'Education', ...more }), mine = async (from = '2026-03-01', to = '2026-03-31') => (await t.phone.get(`/attendance/mine?from=${from}&to=${to}`)).body.data.summary;
const report = async (key: string, from = '2026-03-01', to = '2026-03-31') => (await admin.phone.get(`/reports/${key}?from=${from}&to=${to}`)).body.data.rows;
beforeAll(async () => {
  const w = await world(); admin = w.admin1; await standardShift({ startTime: '08:00', endTime: '14:00' });
  dep = (await db.department.create({ data: { name: 'Education' } })).id; t = await enroll(await makeEmployee('MES-0100', { departmentId: dep }), w.approve); casual = (await db.leaveType.findFirstOrThrow({ where: { name: 'Casual Leave' } })).id;
});
describe('absent after a set time', () => {
  it('needs a time later than the half day, inside the shift', async () => {
    await day('2026-03-02', '07:00'); for (const x of [{ halfDayAfter: '09:00', absentAfter: '09:00' }, { halfDayAfter: '11:00', absentAfter: '09:00' }, { absentAfter: '14:00' }, { absentAfter: '7:00' }]) expect((await save(x)).status).toBe(400);
    expect((await save({ halfDayAfter: '09:00', absentAfter: '11:00' })).status).toBe(200); expect((await admin.phone.get('/org/departments')).body.data[0]).toMatchObject({ halfDayAfter: '09:00', absentAfter: '11:00' });
  });
  it('gives late, half day and absent at exactly the right minute', async () => {
    expect(await mark('2026-03-02', '09:00')).toMatchObject({ status: 'LATE' }); expect(await mark('2026-03-03', '09:01')).toMatchObject({ status: 'HALF_DAY' }); expect(await mark('2026-03-04', '11:00')).toMatchObject({ status: 'HALF_DAY' });
    expect((await t.phone.get('/attendance/today')).body.data.shift).toMatchObject({ halfDayFrom: '2026-03-04T04:00:00.000Z', absentFrom: '2026-03-04T06:00:00.000Z' });
    expect(await mark('2026-03-05', '11:01')).toMatchObject({ status: 'ABSENT', lateMinutes: 181 }); await day('2026-03-05', '14:00'); expect((await t.phone.mark('CHECK_OUT')).body.data).toMatchObject({ status: 'ABSENT', workedMinutes: 179 });
    // The times stay on the record, but the day is not counted as present.
    expect((await admin.phone.get('/dashboard/admin')).body.data.totals).toMatchObject({ present: 0, absent: 1 });
  });
});
describe('three late arrivals are one absent day', () => {
  it('counts only days that are late and nothing worse, for each month by itself', async () => {
    expect(await mine()).toMatchObject({ countedLates: 1, lateAbsences: 0, latesPerAbsent: 3 }); await mark('2026-03-06', '08:30'); expect(await mine()).toMatchObject({ countedLates: 2, lateAbsences: 0 });
    await mark('2026-03-07', '08:30'); expect(await mine()).toMatchObject({ countedLates: 3, lateAbsences: 1 });
    expect((await db.notification.findMany({ where: { userId: t.userId, type: 'LATE_ARRIVAL' }, orderBy: { createdAt: 'desc' } }))[0].body).toContain('late arrival 3 this salary month');
    await mark('2026-04-01', '08:30'); await mark('2026-04-02', '08:30'); expect(await mine('2026-04-01', '2026-04-30')).toMatchObject({ countedLates: 2, lateAbsences: 0 }); expect(await mine('2026-03-01', '2026-04-30')).toMatchObject({ countedLates: 5, lateAbsences: 1 });
  });
  it('shows in the monthly and the department report', async () => {
    const [m] = await report('monthly'), [d] = (await report('department')).filter((r: any) => r.department === 'Education'); expect(m).toMatchObject({ employeeCode: 'MES-0100', byLate: 1, absentAll: m.absent + 1 }); expect(m.absent).toBeGreaterThan(0); expect(d).toMatchObject({ byLate: 1, absentAll: d.absent + 1 });
    const w = (await admin.phone.get('/reports/weekly?from=2026-03-01&to=2026-03-31')).body.data; expect(w.columns.map((c: any) => c.key)).not.toContain('byLate'); expect(w.rows.length).toBeGreaterThan(0);
  });
  it('can be changed and switched off in the settings', async () => {
    const { settings } = (await admin.phone.get('/settings')).body.data, put = async (latesPerAbsent: number) => { await reauth(admin); return admin.phone.put('/settings', { ...settings, attendance: { ...settings.attendance, latesPerAbsent } }); };
    expect((await put(1)).status).toBe(200); expect((await mine()).lateAbsences).toBe(3); expect((await put(0)).status).toBe(200); expect((await mine()).lateAbsences).toBe(0); expect((await report('monthly'))[0].byLate).toBe(0); expect((await put(-1)).status).toBe(400); await put(3);
  });
});
describe('leave in proportion to the months since joining', () => {
  const left = async (year: number) => (await admin.phone.get(`/leaves/balances/${t.id}?year=${year}`)).body.data.find((b: any) => b.leaveTypeId === casual).allocated, rule = (days: number | null, prorated: boolean) => admin.phone.put(`/leaves/rules/${dep}`, { rules: [{ leaveTypeId: casual, days, allowed: true, prorated }] });
  const joined = async (d: string) => { const e = (await admin.phone.get(`/employees/${t.id}`)).body.data; const r = await admin.phone.put(`/employees/${t.id}`, { fullName: e.fullName, category: 'TEACHER', employmentType: 'PERMANENT', joiningDate: d, departmentId: dep, workingDays: [], attendanceExempt: false }); expect(r.status).toBe(200); };
  it('gives one twelfth for each month, all of it from the next year on, and nothing before', async () => {
    expect((await rule(12, true)).status).toBe(200); expect((await admin.phone.get('/leaves/rules')).body.data.rules[0]).toMatchObject({ days: 12, prorated: true }); expect(await left(2026)).toBe(12);
    await joined('2026-04-10'); expect([await left(2025), await left(2026), await left(2027)]).toEqual([0, 9, 12]); await joined('2026-12-26'); expect(await left(2026)).toBe(1); await joined('2026-01-31'); expect(await left(2026)).toBe(12);
  });
  it('follows a change of the rule or the joining date, but not what was set by hand', async () => {
    await joined('2026-04-10'); expect((await t.phone.post('/leaves', { leaveTypeId: casual, startDate: '2026-04-06', endDate: '2026-04-06', reason: 'Family matter' })).status).toBe(200); expect((await db.leaveBalance.findFirstOrThrow({ where: { employeeId: t.id, year: 2026 } })).allocated).toBe(9);
    await joined('2026-07-01'); expect(await left(2026)).toBe(6); await rule(12, false); expect(await left(2026)).toBe(12); await rule(24, true); expect(await left(2026)).toBe(12); await rule(12, true); expect(await left(2026)).toBe(6);
    await admin.phone.put(`/leaves/balances/${t.id}`, { leaveTypeId: casual, year: 2026, allocated: 8, reason: 'Agreed with the principal' }); await rule(10, true); await joined('2026-02-01'); expect(await left(2026)).toBe(8);
  });
});
describe('leave of each person', () => {
  const people = async (year = 2026) => (await admin.phone.get(`/leaves/people?year=${year}`)), release = (value: string[]) => db.systemSetting.upsert({ where: { key: 'state.released' }, create: { key: 'state.released', value }, update: { value } });
  it('is seen by administration only after the Developer released it, and never by staff', async () => {
    expect((await people()).status).toBe(404); expect((await admin.phone.get('/leaves/people/export')).status).toBe(404); await release(['leave-people']); expect((await people()).status).toBe(200); expect((await t.phone.get('/leaves/people')).status).toBe(403);
  });
  it('shows the same numbers as the profile, waiting and approved, and who is on leave', async () => {
    const d = (await people()).body.data, p = d.people.find((x: any) => x.id === t.id); expect(d.people.map((x: any) => x.employeeCode)).toEqual(['MES-0100']); expect(d.types.map((x: any) => x.name)).toEqual(['Casual Leave']);
    expect(p).toMatchObject({ department: 'Education', onLeave: null }); expect(p.leave[casual]).toEqual({ has: true, allocated: 8, used: 0, pending: 1, remaining: 8 });
    const l = await db.leaveRequest.findFirstOrThrow({ where: { employeeId: t.id, status: 'PENDING' } }); expect((await admin.phone.post(`/leaves/${l.id}/decision`, { approve: true })).status).toBe(200); await day('2026-04-06', '08:00');
    const q = (await people()).body.data.people[0], own = (await admin.phone.get(`/leaves/balances/${t.id}?year=2026`)).body.data.find((b: any) => b.leaveTypeId === casual); expect(q.leave[casual]).toEqual({ has: true, allocated: own.allocated, used: own.used, pending: own.pending, remaining: own.remaining }); expect(q.leave[casual]).toMatchObject({ used: 1, remaining: 7 }); expect(q.onLeave).toEqual({ type: 'Casual Leave', until: '2026-04-06' });
    // Without a limit there is nothing left to show, only what was used.
    const unpaid = (await db.leaveType.findFirstOrThrow({ where: { name: 'Unpaid Leave' } })).id; await db.leaveRequest.create({ data: { employeeId: t.id, leaveTypeId: unpaid, startDate: new Date('2026-05-04'), endDate: new Date('2026-05-05'), days: 2, reason: 'Travel', status: 'APPROVED' } });
    expect((await people()).body.data.people[0].leave[unpaid]).toEqual({ has: true, allocated: null, used: 2, pending: 0, remaining: null }); expect((await people(2027)).body.data.people[0].leave[casual]).toMatchObject({ allocated: 10, used: 0 });
  });
  it('comes as an Excel file for administration', async () => { const r = await admin.phone.get('/leaves/people/export?year=2026'); expect(r.status).toBe(200); expect(r.headers['content-type']).toContain('spreadsheet'); expect((await t.phone.get('/leaves/people/export')).status).toBe(403); });
});
describe('general days in proportion, for all staff', () => {
  const save = (o: object) => admin.phone.put(`/leaves/types/${casual}`, { name: 'Casual Leave', tracksBalance: true, active: true, ...o }), of = async (code: string, year = 2026) => (await admin.phone.get(`/leaves/people?year=${year}`)).body.data.people.find((p: any) => p.employeeCode === code).leave[casual].allocated;
  it('reaches people in other departments and without one, now and later, but not a department with days of its own', async () => {
    const other = (await db.department.create({ data: { name: 'Accounts' } })).id, a = await makeEmployee('MES-0201', { departmentId: other }), b = await makeEmployee('MES-0202'); await db.employee.update({ where: { id: a.id }, data: { joiningDate: new Date('2026-12-29') } }); await db.employee.update({ where: { id: b.id }, data: { joiningDate: new Date('2026-04-10') } });
    await db.leaveBalance.create({ data: { employeeId: b.id, leaveTypeId: casual, year: 2026, allocated: 0 } }); const mine = await of('MES-0100');
    expect((await save({ defaultDays: 12, prorated: true })).status).toBe(200); expect([await of('MES-0201'), await of('MES-0202'), await of('MES-0201', 2027)]).toEqual([1, 9, 12]); expect(await of('MES-0100')).toBe(mine);
    await db.employee.update({ where: { id: a.id }, data: { departmentId: (await db.department.create({ data: { name: 'New' } })).id } }); expect(await of('MES-0201')).toBe(1);
    // A form that does not mention it leaves it as it is; a rule that says the same as the general days is not kept.
    expect((await save({ defaultDays: 12 })).status).toBe(200); expect(await of('MES-0202')).toBe(9); await admin.phone.put(`/leaves/rules/${other}`, { rules: [{ leaveTypeId: casual, days: null, allowed: true, prorated: true }] }); expect(await db.leaveRule.count({ where: { departmentId: other } })).toBe(0);
  });
});
it('tells the app whether an old version may sign in', async () => {
  expect((await t.phone.get('/public/config')).body.data.newestAppOnly).toBe(true); const { settings } = (await admin.phone.get('/settings')).body.data; await reauth(admin);
  expect((await admin.phone.put('/settings', { ...settings, security: { ...settings.security, newestAppOnly: false } })).status).toBe(200); expect((await t.phone.get('/public/config')).body.data.newestAppOnly).toBe(false);
});
