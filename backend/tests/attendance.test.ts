import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { finalizeAttendance, remindMissingCheckouts, compute } from '../src/lib/attendance.js';
import { localInstant, toDbDate } from '../src/lib/clock.js';
import { setState } from '../src/lib/settings.js';
import { at, db, enroll, makeEmployee, Phone, setTestClock, standardShift, world, type Person } from './helpers.js';

// Monday 2 February 2026 onwards. Shift 08:00-14:00, 10 minutes grace, Sunday off.
let admin1: Person, t: Person, u: Person, shiftId: string, approve: (id: string) => Promise<void>;
const err = (r: any) => r.body.error?.code;
const rec = (p: Person, date: string) => db.attendanceRecord.findUnique({ where: { employeeId_date: { employeeId: p.id, date: toDbDate(date) } }, include: { events: { orderBy: { occurredAt: 'asc' } } } });
beforeAll(async () => {
  ({ admin1, approve } = await world());
  const dep = await db.department.create({ data: { name: 'Primary' } });
  t = await enroll(await makeEmployee('MES-0100', { departmentId: dep.id }), approve);
  u = await enroll(await makeEmployee('MES-0101', { departmentId: dep.id }), approve);
  shiftId = (await standardShift()).id;
  await setState('attendance.finalizedThrough', '2026-02-01');
});
afterAll(() => setTestClock(null));

describe('check-in and check-out', () => {
  it('records server time, whatever the phone claims', async () => {
    await at('2026-02-02', '07:55');
    const o = await t.phone.post('/attendance/options', { action: 'CHECK_IN' });
    const r = await t.phone.call('post', '/attendance/mark', { action: 'CHECK_IN', key: crypto.randomUUID(), assertion: t.phone.assert(o.body.data), checkInAt: '2026-02-01T00:00:00Z', timestamp: 1 }, { Date: 'Sun, 01 Feb 2026 00:00:00 GMT' });
    expect(r.body.data).toMatchObject({ date: '2026-02-02', checkInAt: localInstant('2026-02-02', '07:55').toISOString(), status: 'PRESENT', lateMinutes: 0 });
    const row = (await rec(t, '2026-02-02'))!;
    expect(row.checkInIp).toBe('192.168.10.50'); expect(row.checkInDeviceId).toBeTruthy(); expect(row.events[0].type).toBe('CHECK_IN');
  });
  it('refuses a second check-in, and a check-out without a check-in', async () => {
    expect(err(await t.phone.mark('CHECK_IN'))).toBe('CHECK_IN_NOT_ALLOWED');
    expect(err(await u.phone.mark('CHECK_OUT'))).toBe('CHECK_OUT_NOT_ALLOWED');
  });
  it('needs the device credential for each action, not just a session', async () => {
    await at('2026-02-02', '08:20');
    const o = await u.phone.post('/attendance/options', { action: 'CHECK_IN' });
    expect(err(await u.phone.post('/attendance/mark', { action: 'CHECK_IN', key: crypto.randomUUID(), assertion: new Phone().assert(o.body.data) }))).toBe('DEVICE_UNAUTHORIZED');
    // A credential check made for one action cannot be used for another.
    const o2 = await u.phone.post('/attendance/options', { action: 'CHECK_IN' });
    expect((await u.phone.post('/attendance/mark', { action: 'CHECK_OUT', key: crypto.randomUUID(), assertion: u.phone.assert(o2.body.data) })).status).toBe(400);
    expect(await rec(u, '2026-02-02')).toBeNull();
  });
  it('refuses attendance outside the school network even with a valid session and device', async () => {
    const o = await u.phone.post('/attendance/options', { action: 'CHECK_IN' }), assertion = u.phone.assert(o.body.data);
    u.phone.ip = '39.40.1.2';
    expect(err(await u.phone.post('/attendance/mark', { action: 'CHECK_IN', key: crypto.randomUUID(), assertion }))).toBe('NETWORK_UNAUTHORIZED');
    u.phone.ip = '192.168.10.50';
    expect(await rec(u, '2026-02-02')).toBeNull();
  });
  it('survives repeated and simultaneous requests with one record', async () => {
    const key = crypto.randomUUID(), first = await u.phone.mark('CHECK_IN', key);
    expect(first.body.data).toMatchObject({ status: 'LATE', lateMinutes: 20 });
    // The phone did not get the answer and sends the same request again.
    const again = await u.phone.post('/attendance/mark', { action: 'CHECK_IN', key, assertion: { signature: 'x' } });
    expect(again.body.data.id).toBe(first.body.data.id);
    const { mark } = await import('../src/lib/attendance.js'), e = await db.employee.findUniqueOrThrow({ where: { id: u.id } });
    await at('2026-02-02', '14:01');
    const dev = (await db.device.findFirstOrThrow({ where: { userId: u.userId } })).id;
    const many = await Promise.allSettled(Array.from({ length: 8 }, () => mark(e, 'CHECK_OUT', { userId: u.userId, deviceId: dev, ip: 'x', key: crypto.randomUUID() })));
    expect(many.filter((m) => m.status === 'fulfilled')).toHaveLength(1);
    const row = (await rec(u, '2026-02-02'))!;
    expect(row.events.map((x) => x.type)).toEqual(['CHECK_IN', 'CHECK_OUT']); expect(row.workedMinutes).toBe(341); expect(row.status).toBe('LATE');
  });
  it('records an early departure and a half day', async () => {
    await at('2026-02-02', '13:40'); expect((await t.phone.mark('CHECK_OUT')).body.data).toMatchObject({ status: 'EARLY_DEPARTURE', earlyMinutes: 20, workedMinutes: 345 });
    await at('2026-02-03', '08:05'); expect((await t.phone.mark('CHECK_IN')).body.data.status).toBe('PRESENT'); // inside grace
    await at('2026-02-03', '10:00'); expect((await t.phone.mark('CHECK_OUT')).body.data.status).toBe('HALF_DAY');
  });
  it('opens and closes check-in at the configured times', async () => {
    await at('2026-02-04', '05:30'); expect((await t.phone.mark('CHECK_IN')).body.error.message).toBe('Check-in opens at 06:00 AM.');
    await at('2026-02-04', '14:30'); expect(err(await t.phone.mark('CHECK_IN'))).toBe('CHECK_IN_NOT_ALLOWED');
  });
});

describe('closing days', () => {
  it('marks absences and missing check-outs, catching up after downtime, without duplicates', async () => {
    await at('2026-02-05', '08:00'); await t.phone.mark('CHECK_IN');
    await at('2026-02-05', '14:20'); await remindMissingCheckouts(); await remindMissingCheckouts();
    expect(await db.notification.count({ where: { userId: t.userId, type: 'CHECKOUT_REMINDER' } })).toBe(1);
    await at('2026-02-09', '09:00'); // the server was off from Thursday evening until Monday
    await finalizeAttendance(); expect(await finalizeAttendance()).toBe(0);
    const s = async (p: Person, d: string) => (await rec(p, d))?.status;
    expect([await s(t, '2026-02-04'), await s(t, '2026-02-05'), await s(t, '2026-02-06'), await s(t, '2026-02-08'), await s(t, '2026-02-09')]).toEqual(['ABSENT', 'MISSING_CHECKOUT', 'ABSENT', 'WEEKLY_OFF', undefined]);
    expect(await s(u, '2026-02-03')).toBe('ABSENT');
  });
  it('allows work on a weekly off without marking it late', async () => {
    await at('2026-02-15', '10:00'); expect((await t.phone.mark('CHECK_IN')).body.data).toMatchObject({ status: 'PRESENT', lateMinutes: 0 });
    await at('2026-02-15', '12:00'); expect((await t.phone.mark('CHECK_OUT')).body.data.status).toBe('PRESENT');
  });
});

describe('corrections', () => {
  it('keeps the original record and requires another person to approve', async () => {
    await at('2026-02-16', '09:00'); await finalizeAttendance();
    expect((await t.phone.post('/attendance/corrections', { date: '2026-02-05', type: 'MISSING_CHECK_OUT', reason: 'Phone battery died' })).status).toBe(400);
    const c = await t.phone.post('/attendance/corrections', { date: '2026-02-05', type: 'MISSING_CHECK_OUT', checkOut: '14:05', reason: 'Phone battery died' });
    expect(c.status).toBe(200);
    expect((await t.phone.post('/attendance/corrections', { date: '2026-02-05', type: 'MISSING_CHECK_OUT', checkOut: '14:10', reason: 'Sent twice' })).status).toBe(409);
    expect((await t.phone.post('/attendance/corrections', { date: '2026-03-05', type: 'EXCEPTIONAL', status: 'PRESENT', reason: 'In the future' })).status).toBe(400);
    expect((await admin1.phone.post(`/attendance/corrections/${c.body.data.id}/decision`, { approve: true })).status).toBe(200);
    expect((await admin1.phone.post(`/attendance/corrections/${c.body.data.id}/decision`, { approve: false, reason: 'Changed my mind' })).status).toBe(409);
    const row = (await rec(t, '2026-02-05'))!;
    expect(row).toMatchObject({ status: 'PRESENT', workedMinutes: 365, corrected: true });
    const ev = row.events.at(-1)!; expect(ev.type).toBe('CORRECTION'); expect((ev.previous as any).status).toBe('MISSING_CHECKOUT'); expect(ev.actorUserId).toBe(admin1.userId);
    const q = await db.attendanceCorrectionRequest.findUniqueOrThrow({ where: { id: c.body.data.id } });
    expect((q.previousRecord as any).status).toBe('MISSING_CHECKOUT'); expect((q.updatedRecord as any).status).toBe('PRESENT'); expect(q.decidedById).toBe(admin1.userId);
  });
  it('blocks self-approval by an administrator', async () => {
    const c = await admin1.phone.post('/attendance/corrections', { date: '2026-02-05', type: 'EXCEPTIONAL', status: 'PRESENT', reason: 'My own record' });
    expect(err(await admin1.phone.post(`/attendance/corrections/${c.body.data.id}/decision`, { approve: true }))).toBe('SELF_APPROVAL');
    expect(err(await admin1.phone.post('/attendance/corrections/direct', { employeeId: admin1.id, date: '2026-02-04', type: 'EXCEPTIONAL', status: 'PRESENT', reason: 'My own record' }))).toBe('SELF_APPROVAL');
  });
  it('shows a record\'s history to its owner only', async () => {
    const row = (await rec(t, '2026-02-05'))!;
    expect((await t.phone.get(`/attendance/records/${row.id}`)).body.data.events).toHaveLength(3);
    expect((await u.phone.get(`/attendance/records/${row.id}`)).status).toBe(404);
  });
});

describe('leave and holidays', () => {
  let typeId: string;
  it('charges working days only and enforces the balance', async () => {
    typeId = (await db.leaveType.findFirstOrThrow({ where: { name: 'Casual Leave' } })).id;
    await at('2026-02-16', '09:00');
    const ask = (startDate: string, endDate: string) => t.phone.post('/leaves', { leaveTypeId: typeId, startDate, endDate, reason: 'Family matter' });
    expect((await ask('2026-02-20', '2026-02-23')).body.error.message).toContain('Only 0 days');
    expect((await admin1.phone.put(`/leaves/balances/${t.id}`, { leaveTypeId: typeId, year: 2026, allocated: 5, reason: 'Yearly allocation' })).status).toBe(200);
    const r = await ask('2026-02-20', '2026-02-23'); expect(r.body.data.days).toBe(3); // Friday, Saturday, Monday
    expect((await ask('2026-02-23', '2026-02-24')).status).toBe(409);
    expect((await admin1.phone.post(`/leaves/${r.body.data.id}/decision`, { approve: true })).status).toBe(200);
    expect((await t.phone.get('/leaves/mine?year=2026')).body.data.balances.find((b: any) => b.leaveTypeId === typeId)).toMatchObject({ used: 3, remaining: 2 });
    await at('2026-02-20', '08:00'); expect((await t.phone.mark('CHECK_IN')).body.error.message).toContain('approved leave');
    await at('2026-02-24', '05:00'); await finalizeAttendance();
    expect((await rec(t, '2026-02-20'))!.status).toBe('ON_LEAVE'); expect((await rec(t, '2026-02-22'))!.status).toBe('WEEKLY_OFF'); expect((await rec(u, '2026-02-20'))!.status).toBe('ABSENT');
  });
  it('turns past absences into leave when approved afterwards, keeping history', async () => {
    const r = await t.phone.post('/leaves', { leaveTypeId: typeId, startDate: '2026-02-19', endDate: '2026-02-19', reason: 'Was unwell' });
    expect((await rec(t, '2026-02-19'))!.status).toBe('ABSENT');
    await admin1.phone.post(`/leaves/${r.body.data.id}/decision`, { approve: true });
    const row = (await rec(t, '2026-02-19'))!; expect(row.status).toBe('ON_LEAVE'); expect(row.events.map((e) => e.type).sort()).toEqual(['DAY_CLOSED', 'LEAVE_APPLIED']);
  });
  it('applies holidays to future and already closed days', async () => {
    const r = await admin1.phone.post('/org/holidays', { name: 'Rain holiday', startDate: '2026-02-18', endDate: '2026-02-18' });
    expect(r.body.data.absencesChanged).toBe(2); expect((await rec(u, '2026-02-18'))!.status).toBe('HOLIDAY');
    await admin1.phone.post('/org/holidays', { name: 'Pakistan Day', startDate: '2026-03-23', endDate: '2026-03-23' });
    await at('2026-03-24', '09:00'); await finalizeAttendance(); expect((await rec(u, '2026-03-23'))!).toMatchObject({ status: 'HOLIDAY', note: 'Pakistan Day' });
  });
});

describe('shifts', () => {
  const rules = { startTime: '09:00', endTime: '13:00', graceMinutes: 5, earlyLeaveMinutes: 0, minWorkMinutes: 220, halfDayMinutes: 120, checkInOpensMinutes: 60, checkOutClosesMinutes: 120, workingDays: [1, 2, 3, 4, 5] };
  it('applies a changed shift from its effective date and leaves history alone', async () => {
    const before = JSON.stringify(await db.attendanceRecord.findMany({ orderBy: { id: 'asc' } }));
    expect((await admin1.phone.post(`/org/shifts/${shiftId}/versions`, { ...rules, effectiveFrom: '2026-03-01' })).status).toBe(400);
    expect((await admin1.phone.post(`/org/shifts/${shiftId}/versions`, { ...rules, effectiveFrom: '2026-04-01' })).status).toBe(200);
    expect(JSON.stringify(await db.attendanceRecord.findMany({ orderBy: { id: 'asc' } }))).toBe(before);
    await at('2026-03-31', '08:15'); expect((await u.phone.mark('CHECK_IN')).body.data.lateMinutes).toBe(15);
    await at('2026-04-01', '08:15'); expect((await u.phone.mark('CHECK_IN')).body.data.lateMinutes).toBe(0);
  });
  it('gives a temporary Ramadan schedule priority, and an individual schedule priority over that', async () => {
    const r = await admin1.phone.post('/org/shifts', { ...rules, name: 'Ramadan', type: 'RAMADAN', startTime: '07:30', endTime: '12:00', effectiveFrom: '2026-04-06' });
    await admin1.phone.post('/org/shift-assignments', { shiftId: r.body.data.id, scope: 'ALL', kind: 'TEMPORARY', effectiveFrom: '2026-04-06', effectiveTo: '2026-04-10' });
    await admin1.phone.post('/org/shift-assignments', { shiftId, scope: 'EMPLOYEE', employeeId: u.id, kind: 'TEMPORARY', effectiveFrom: '2026-04-07', effectiveTo: '2026-04-07' });
    const shift = async (p: Person, d: string) => { await at(d, '07:00'); return (await p.phone.get('/attendance/today')).body.data.shift.name; };
    expect([await shift(t, '2026-04-07'), await shift(u, '2026-04-07'), await shift(u, '2026-04-08'), await shift(t, '2026-04-13')]).toEqual(['Ramadan', 'Morning', 'Ramadan', 'Morning']);
  });
  it('assigns an overnight shift to the date it started', async () => {
    await at('2026-04-13', '06:00');
    const n = await admin1.phone.post('/org/shifts', { ...rules, name: 'Night guard', type: 'NIGHT', startTime: '22:00', endTime: '06:00', minWorkMinutes: 460, workingDays: [1, 2, 3, 4, 5, 6, 7], effectiveFrom: '2026-04-13' });
    expect((await admin1.phone.post('/org/shift-assignments', { shiftId: n.body.data.id, scope: 'EMPLOYEE', employeeId: u.id, kind: 'REGULAR', effectiveFrom: '2026-04-13' })).status).toBe(200);
    await at('2026-04-13', '21:50'); expect((await u.phone.mark('CHECK_IN')).body.data).toMatchObject({ date: '2026-04-13', lateMinutes: 0 });
    await at('2026-04-14', '06:03'); expect((await u.phone.mark('CHECK_OUT')).body.data).toMatchObject({ date: '2026-04-13', status: 'PRESENT', workedMinutes: 493 });
    await at('2026-04-15', '00:20'); expect((await u.phone.mark('CHECK_IN')).body.data).toMatchObject({ date: '2026-04-14', status: 'LATE', lateMinutes: 140 });
  });
});

describe('reports', () => {
  const range = 'from=2026-02-01&to=2026-04-30';
  it('produces all fourteen reports in every format', async () => {
    const list = (await admin1.phone.get('/reports')).body.data; expect(list).toHaveLength(14);
    for (const { key } of list) for (const format of ['json', 'csv', 'xlsx', 'pdf']) {
      const r = await admin1.phone.get(`/reports/${key}?${range}&employeeId=${t.id}&format=${format}`);
      expect([key, format, r.status]).toEqual([key, format, 200]);
      if (format === 'pdf') expect(r.body.subarray(0, 5).toString()).toBe('%PDF-');
    }
    expect((await admin1.phone.get(`/reports/constructor?${range}`)).status).toBe(404);
  });
  it('counts correctly and neutralizes spreadsheet formulas', async () => {
    const m = (await admin1.phone.get('/reports/employee?from=2026-02-02&to=2026-02-08&employeeId=' + t.id)).body.data.rows.map((r: any) => r.status);
    expect(m).toEqual(['EARLY_DEPARTURE', 'HALF_DAY', 'ABSENT', 'PRESENT', 'ABSENT', 'ABSENT', 'WEEKLY_OFF']);
    const w = (await admin1.phone.get(`/reports/weekly?from=2026-02-02&to=2026-02-08&employeeId=${t.id}`)).body.data.rows;
    expect(w).toHaveLength(1); expect(w[0]).toMatchObject({ present: 3, absent: 3, half: 1, rate: '50%', workedMinutes: 345 + 115 + 365 });
    await db.employee.update({ where: { id: t.id }, data: { fullName: '=HYPERLINK("http://x")' } });
    const csv = (await admin1.phone.get(`/reports/daily?from=2026-02-02&to=2026-02-02&format=csv`)).text;
    expect(csv).toContain(`"'=HYPERLINK(""http://x"")"`); expect(csv).toContain('02/02/2026'); expect(csv).toContain('07:55 AM');
  });
  it('fills the dashboard from the same data', async () => {
    await at('2026-04-15', '09:00');
    const d = (await admin1.phone.get('/dashboard/admin')).body.data;
    expect(d.totals).toMatchObject({ employees: 3, active: 3 }); expect(d.trend).toHaveLength(30); expect(d.system.networks).toBe(1);
  });
});

it('computes status from shift rules', () => {
  const s = { shiftId: 'x', versionId: 'x', shiftName: 'x', startTime: '08:00', endTime: '14:00', graceMinutes: 10, earlyLeaveMinutes: 5, minWorkMinutes: 330, halfDayMinutes: 180, checkInOpensMinutes: 0, checkOutClosesMinutes: 60, workingDays: [1] };
  const f = (i: string, o: string | null, closed = false) => compute('2026-02-02', s, localInstant('2026-02-02', i), o ? localInstant('2026-02-02', o) : null, { closed });
  expect(f('08:10', '14:00')).toMatchObject({ status: 'PRESENT', lateMinutes: 0 });
  expect(f('08:11', '14:00')).toMatchObject({ status: 'LATE', lateMinutes: 11 });
  expect(f('08:00', '13:55')).toMatchObject({ status: 'PRESENT', earlyMinutes: 0 });
  expect(f('08:30', '13:30')).toMatchObject({ status: 'EARLY_DEPARTURE', lateMinutes: 30, earlyMinutes: 30 });
  expect(f('08:00', '10:59').status).toBe('HALF_DAY');
  expect(f('08:00', null).status).toBe('PRESENT'); expect(f('08:00', null, true).status).toBe('MISSING_CHECKOUT');
});
