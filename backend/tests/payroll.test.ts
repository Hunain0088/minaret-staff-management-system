import ExcelJS from 'exceljs';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { payMonth, payPeriod } from '../src/lib/attendance.js';
import { toDbDate } from '../src/lib/clock.js';
import { app, at, db, enroll, makeEmployee, reauth, standardShift, world, type Person } from './helpers.js';

let admin: Person, t: Person;
const get = (key: string, more = '') => admin.phone.get(`/reports/${key}?from=2026-01-26&to=2026-02-25${more}`);
const rec = (id: string, date: string, status: string, o: object = {}) => db.attendanceRecord.create({ data: { employeeId: id, date: toDbDate(date), status: status as never, finalized: true, ...o } });
beforeAll(async () => {
  const w = await world(); admin = w.admin1; await standardShift(); t = await enroll(await makeEmployee('MES-0100', { name: 'Ayesha Malik' }), w.approve); await makeEmployee('MES-0101', { name: 'Bilal Ahmed' });
  // Before the period, inside it on both sides of the end of January, and after it.
  for (const d of ['2026-01-24', '2026-01-28', '2026-01-30', '2026-02-03', '2026-02-26']) await rec(t.id, d, 'LATE', { lateMinutes: 20, workedMinutes: 360 });
  await rec(t.id, '2026-01-26', 'PRESENT', { workedMinutes: 360 }); await rec(t.id, '2026-02-04', 'HALF_DAY', { workedMinutes: 200, lateMinutes: 90 }); await rec(t.id, '2026-02-05', 'ABSENT'); await rec(t.id, '2026-02-06', 'MISSING_CHECKOUT'); await rec(t.id, '2026-02-01', 'WEEKLY_OFF');
  const type = async (name: string) => (await db.leaveType.findFirstOrThrow({ where: { name } })).id;
  for (const [n, d] of [['Unpaid Leave', '2026-02-09'], ['Casual Leave', '2026-02-10']]) { await rec(t.id, d, 'ON_LEAVE'); await db.leaveRequest.create({ data: { employeeId: t.id, leaveTypeId: await type(n), startDate: toDbDate(d), endDate: toDbDate(d), days: 1, reason: 'Test', status: 'APPROVED' } }); }
  await at('2026-02-27', '09:00'); await admin.phone.signIn(admin); await t.phone.signIn(t);
});
describe('salary month', () => {
  it('runs from the 26th to the 25th, also over a new year', () => {
    expect(['2026-01-25', '2026-01-26', '2026-02-25', '2026-12-26'].map((d) => payMonth(d, 26))).toEqual(['2026-01', '2026-02', '2026-02', '2027-01']);
    expect(payPeriod('2026-02', 26)).toEqual({ from: '2026-01-26', to: '2026-02-25' }); expect(payPeriod('2027-01', 26)).toEqual({ from: '2026-12-26', to: '2027-01-25' }); expect(payPeriod('2028-02', 1)).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  });
  it('gives one row for everybody with the days to deduct', async () => {
    const { rows, title } = (await get('payroll')).body.data; expect(title).toBe('Payroll Attendance February 2026'); expect(rows.map((r: any) => r.employeeCode)).toEqual(['MES-0100', 'MES-0101']);
    // Three late arrivals across the end of January make one absent day.
    expect(rows[0]).toMatchObject({ workDays: 9, full: 5, half: 1, late: 3, absent: 1, byLate: 1, paid: 1, unpaid: 1, missing: 1, off: 1, deduct: 3.5 }); expect(rows[1]).toMatchObject({ workDays: 0, deduct: 0 });
    expect((await get('monthly')).body.data.rows).toMatchObject([{ month: '02/2026', byLate: 1 }]);
  });
  it('has a second sheet in Excel with every day', async () => {
    const r = await request(app).get('/api/reports/payroll?from=2026-01-26&to=2026-02-25&format=xlsx').set('X-Forwarded-For', '192.168.10.50').set('Cookie', [...admin.phone.cookies].map(([k, v]) => `${k}=${v}`).join('; ')).buffer(true).parse((x, cb) => { const b: Buffer[] = []; x.on('data', (d) => b.push(d)); x.on('end', () => cb(null, Buffer.concat(b))); }); expect(r.status).toBe(200);
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(r.body); const [a, b] = wb.worksheets; expect([a.name, b.name]).toEqual(['Report', 'Day by day']); expect(a.getRow(5).getCell(1).value).toBe('MES-0100');
    const head = b.getRow(5).values as string[], row = b.getRow(6).values as string[], on = (d: string) => row[head.indexOf(d)]; expect(head.slice(4)).toHaveLength(31); expect([head[4], head[34]]).toEqual(['26/01', '25/02']);
    expect(['26/01', '28/01', '01/02', '04/02', '05/02', '06/02', '09/02', '10/02'].map(on)).toEqual(['P', 'L', 'O', 'H', 'A', 'M', 'UL', 'LV']); expect((await t.phone.get('/reports/payroll?from=2026-01-26&to=2026-02-25')).status).toBe(403);
  });
  it('counts late arrivals of the salary month for the person too, and follows the setting', async () => {
    const mine = async () => (await t.phone.get('/attendance/mine?from=2026-02-01&to=2026-02-28')).body.data.summary; expect(await mine()).toMatchObject({ countedLates: 1, lateAbsences: 0, lateFrom: '2026-02-26', lateTo: '2026-03-25' });
    await at('2026-02-20', '09:00'); await t.phone.signIn(t); await admin.phone.signIn(admin); expect(await mine()).toMatchObject({ countedLates: 3, lateAbsences: 1, lateFrom: '2026-01-26', lateTo: '2026-02-25' });
    // From the 26th on, the page of the present month already counts for the next salary month.
    await reauth(admin); const { settings } = (await admin.phone.get('/settings')).body.data; expect((await admin.phone.put('/settings', { ...settings, attendance: { ...settings.attendance, payrollStartDay: 1 } })).status).toBe(200);
    expect(await mine()).toMatchObject({ countedLates: 2, lateAbsences: 0, lateFrom: '2026-02-01', lateTo: '2026-02-28' });
  });
});
describe('the day attendance starts', () => {
  it('makes nobody absent before it, and counts a check-in as a plain working day', async () => {
    const set = async (startDate: string | null) => { await reauth(admin); const { settings } = (await admin.phone.get('/settings')).body.data; return admin.phone.put('/settings', { ...settings, attendance: { ...settings.attendance, payrollStartDay: 26, startDate } }); };
    expect((await set(null)).status).toBe(200); const two = async () => (await get('payroll')).body.data.rows[0]; expect((await two()).deduct).toBe(3.5); expect((await set('2026-02-31x')).status).toBe(400);
    // Three late days, a half day and an absent day lie before it; the unpaid leave is counted all the same.
    expect((await set('2026-02-07')).status).toBe(200); expect(await two()).toMatchObject({ workDays: 8, full: 6, half: 0, late: 0, absent: 0, byLate: 0, unpaid: 1, deduct: 1 }); expect((await get('monthly')).body.data.rows[0]).toMatchObject({ absentAll: 0, late: 0 });
    expect((await t.phone.get('/attendance/mine?from=2026-02-01&to=2026-02-28')).body.data.summary).toMatchObject({ countedLates: 0, lateAbsences: 0 });
    // The night after the last day before the start, and the night after the first day.
    const { dayBoard, finalizeAttendance } = await import('../src/lib/attendance.js'), { setState } = await import('../src/lib/settings.js'); await at('2026-03-02', '09:00'); await admin.phone.signIn(admin); await set('2026-03-03'); await setState('attendance.finalizedThrough', '2026-03-01');
    const st = async (d: string) => (await dayBoard(d, { id: t.id }))[0].status; expect(await st('2026-03-02')).toBe('NOT_STARTED'); await at('2026-03-03', '09:00'); expect(await st('2026-03-03')).toBe('ABSENT'); await at('2026-03-04', '07:00'); await finalizeAttendance();
    const on = (d: string) => db.attendanceRecord.count({ where: { date: toDbDate(d) } }); expect(await on('2026-03-02')).toBe(0); expect(await on('2026-03-03')).toBe(2); expect((await admin.phone.signIn(admin)).status).toBe(200); expect((await admin.phone.get('/dashboard/admin')).status).toBe(200);
  });
});
