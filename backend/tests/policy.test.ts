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
    expect((await db.notification.findMany({ where: { userId: t.userId, type: 'LATE_ARRIVAL' }, orderBy: { createdAt: 'desc' } }))[0].body).toContain('late arrival 3 this month');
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
