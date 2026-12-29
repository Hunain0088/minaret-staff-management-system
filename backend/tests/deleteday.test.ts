import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dayBoard, finalizeAttendance } from '../src/lib/attendance.js';
import { toDbDate } from '../src/lib/clock.js';
import { setState } from '../src/lib/settings.js';
import { at, db, enroll, makeEmployee, reauth, setTestClock, standardShift, world, type Person } from './helpers.js';

let main: Person, admin: Person, t: Person, approve: (id: string) => Promise<void>;
const err = (r: any) => r.body.error?.code, rec = (p: Person, d: string) => db.attendanceRecord.findUnique({ where: { employeeId_date: { employeeId: p.id, date: toDbDate(d) } } });
const board = async (d: string) => (await dayBoard(d, { id: t.id }))[0].status, drop = (p: Person, id: string, reason = 'Pressed by mistake') => p.phone.post(`/attendance/records/${id}/delete`, { reason });
beforeAll(async () => {
  ({ admin1: main, approve } = await world()); t = await enroll(await makeEmployee('MES-0100'), approve); admin = await enroll(await makeEmployee('MES-0200', { role: 'ADMIN' }), approve);
  await db.userPermission.createMany({ data: ['attendance.view', 'attendance.correct'].map((permissionKey) => ({ userId: admin.userId, permissionKey, grantedById: main.userId })) }); await db.user.update({ where: { id: admin.userId }, data: { allDepartments: true } });
  await standardShift(); await setState('attendance.finalizedThrough', '2026-02-01');
});
afterAll(() => setTestClock(null));

describe('deleting a day', () => {
  it('is only for a Super Administrator, with the password and a reason', async () => {
    await at('2026-02-02', '07:55'); expect((await t.phone.mark('CHECK_IN')).status).toBe(200); await at('2026-02-02', '08:30'); expect((await t.phone.mark('CHECK_OUT')).status).toBe(200); const r = (await rec(t, '2026-02-02'))!;
    await reauth(admin); expect((await drop(admin, r.id)).status).toBe(403); expect((await drop(t, r.id)).status).toBe(403); expect((await admin.phone.get('/attendance/deleted')).status).toBe(403);
    await db.session.updateMany({ where: { userId: main.userId }, data: { reauthAt: null } }); expect(err(await drop(main, r.id))).toBe('REAUTH_REQUIRED'); await reauth(main); expect((await drop(main, r.id, 'x')).status).toBe(400); expect(await rec(t, '2026-02-02')).toBeTruthy();
  });
  it('empties today, keeps a copy, and the employee can check in again', async () => {
    const r = (await rec(t, '2026-02-02'))!; await reauth(main); expect((await drop(main, r.id)).status).toBe(200); expect(await rec(t, '2026-02-02')).toBeNull(); expect(await db.attendanceEvent.count({ where: { recordId: r.id } })).toBe(0); expect((await drop(main, r.id)).status).toBe(404);
    const [d] = (await main.phone.get('/attendance/deleted')).body.data; expect(d).toMatchObject({ employeeCode: 'MES-0100', date: '2026-02-02', recordStatus: 'HALF_DAY', checkInAt: '2026-02-02T02:55:00.000Z', checkOutAt: '2026-02-02T03:30:00.000Z', reason: 'Pressed by mistake', deletedBy: 'First Administrator' }); expect((await db.deletedAttendance.findFirstOrThrow()).events).toHaveLength(2);
    expect(await db.auditLog.findFirst({ where: { action: 'ATTENDANCE_DELETED' } })).toMatchObject({ reason: 'Pressed by mistake' }); expect(await db.notification.count({ where: { userId: t.userId, title: 'Attendance deleted' } })).toBe(1);
    expect(['NOT_YET', 'ABSENT']).toContain(await board('2026-02-02')); await at('2026-02-02', '08:40'); expect((await t.phone.mark('CHECK_IN')).body.data).toMatchObject({ status: 'LATE', lateMinutes: 40 }); await at('2026-02-02', '14:01'); expect((await t.phone.mark('CHECK_OUT')).status).toBe(200);
  });
  it('leaves a finished day empty, also after the nightly closing', async () => {
    await at('2026-02-03', '08:00'); await t.phone.mark('CHECK_IN'); await at('2026-02-04', '07:00'); await reauth(main); expect((await drop(main, (await rec(t, '2026-02-03'))!.id, 'Test entry')).status).toBe(200);
    await finalizeAttendance(); await finalizeAttendance(); expect(await rec(t, '2026-02-03')).toBeNull(); expect(await board('2026-02-03')).toBe('DELETED');
    expect((await main.phone.get(`/attendance/history?from=2026-02-03&to=2026-02-03&employeeId=${t.id}`)).body.data.total).toBe(0);
    // It can still be filled in again by a correction.
    await reauth(main); const c = await main.phone.post('/attendance/corrections/direct', { employeeId: t.id, date: '2026-02-03', type: 'EXCEPTIONAL', status: 'PRESENT', reason: 'Was present after all' }); expect(c.status).toBe(200); expect(await board('2026-02-03')).toBe('PRESENT');
  });
  it('counts as absent when today was deleted and nobody checked in again', async () => {
    await at('2026-02-04', '08:00'); await t.phone.mark('CHECK_IN'); await reauth(main); await drop(main, (await rec(t, '2026-02-04'))!.id); await at('2026-02-05', '07:00'); await finalizeAttendance(); expect((await rec(t, '2026-02-04'))!.status).toBe('ABSENT');
  });
  it('never touches the own day or a leave, and nobody can bypass or rewrite the copy', async () => {
    const mine = await db.attendanceRecord.create({ data: { employeeId: main.id, date: toDbDate('2026-02-04'), status: 'PRESENT' } }), leave = await db.attendanceRecord.create({ data: { employeeId: t.id, date: toDbDate('2026-02-05'), status: 'ON_LEAVE' } });
    await reauth(main); expect(err(await drop(main, mine.id))).toBe('SELF_APPROVAL'); expect((await drop(main, leave.id)).status).toBe(400);
    for (const q of ['DELETE FROM "AttendanceRecord"', 'DELETE FROM "DeletedAttendance"', 'UPDATE "DeletedAttendance" SET reason = \'x\'', "INSERT INTO \"DeletedAttendance\" SELECT * FROM \"DeletedAttendance\""]) await expect(db.$executeRawUnsafe(q), q).rejects.toThrow(/permission denied/);
    await expect(db.$transaction(async (tx) => { await tx.$executeRawUnsafe("SET LOCAL msms.retention = 'on'"); await tx.$executeRawUnsafe('DELETE FROM "AttendanceEvent"'); })).rejects.toThrow(/permission denied/);
    await expect(db.$queryRaw`SELECT msms_delete_attendance(${leave.id}::uuid, ${main.userId}::uuid, 'no', now())::text`).rejects.toThrow(/reason/);
  });
});
