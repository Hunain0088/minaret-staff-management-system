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
