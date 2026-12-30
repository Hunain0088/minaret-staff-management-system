import type { AttendanceEventType, AttendanceRecord, AttendanceStatus } from '../generated/prisma/client.js';
import { db, isConflict, lock, Prisma, type Tx } from '../db.js';
import { addDays, dateRange, formatIsoDate, formatTime, fromDbDate, localDate, minutesBetween, now, toDbDate } from './clock.js';
import { AppError } from './errors.js';
import { notify, notifyAdmins, redact } from './audit.js';
import { getSettings, getState, setState } from './settings.js';
import { absentFrom, halfDayFrom, loadSchedule, shiftWindow, type DayPlan, type SchedulableEmployee, type ShiftSnapshot } from './schedule.js';

export interface Computed { status: AttendanceStatus; workedMinutes: number; lateMinutes: number; earlyMinutes: number; overtimeMinutes: number }

/**
 * Works out the status of a day from its times and the shift rules that applied.
 * ABSENT (checked in after the last time of the department) > HALF_DAY > EARLY_DEPARTURE > LATE > PRESENT. Late and early minutes are always kept, whatever the headline status is.
 */
export function compute(date: string, shift: ShiftSnapshot | null, checkIn: Date, checkOut: Date | null, o: { offDay?: boolean; closed?: boolean } = {}): Computed {
  const r = judge(date, shift, checkIn, checkOut, o);
  // Overtime starts when the shift is complete, so a day that is only half or not counted has none.
  const full = shift && checkOut && !o.offDay && !['HALF_DAY', 'ABSENT'].includes(r.status);
  return { ...r, overtimeMinutes: full ? Math.max(0, minutesBetween(shiftWindow(date, shift).end, checkOut)) : 0 };
}
function judge(date: string, shift: ShiftSnapshot | null, checkIn: Date, checkOut: Date | null, o: { offDay?: boolean; closed?: boolean } = {}): Omit<Computed, 'overtimeMinutes'> {
  const workedMinutes = checkOut ? Math.max(0, minutesBetween(checkIn, checkOut)) : 0;
  let lateMinutes = 0, earlyMinutes = 0, half = false, gone = false;
  if (shift && !o.offDay) {
    const { start, end } = shiftWindow(date, shift);
    const late = minutesBetween(start, checkIn);
    if (late > shift.graceMinutes) lateMinutes = late;
    const from = halfDayFrom(date, shift);
    // Counted in whole minutes, like the grace period: 09:00:40 is still 09:00.
    half = !!from && minutesBetween(from, checkIn) > 0;
    const last = absentFrom(date, shift);
    gone = !!last && minutesBetween(last, checkIn) > 0;
    if (checkOut && checkOut < end) {
      const early = Math.ceil((end.getTime() - checkOut.getTime()) / 60_000);
      if (early > shift.earlyLeaveMinutes) earlyMinutes = early;
    }
  }
  const base = { workedMinutes, lateMinutes, earlyMinutes };
  if (gone) return { ...base, status: 'ABSENT' };
  if (!checkOut && o.closed) return { ...base, status: 'MISSING_CHECKOUT' };
  if (half) return { ...base, status: 'HALF_DAY' };
  if (checkOut && shift && !o.offDay) {
    if (workedMinutes < shift.halfDayMinutes) return { ...base, status: 'HALF_DAY' };
    if (earlyMinutes > 0 || workedMinutes < shift.minWorkMinutes) return { ...base, status: 'EARLY_DEPARTURE' };
  }
  return { ...base, status: lateMinutes > 0 ? 'LATE' : 'PRESENT' };
}

/** The salary month a day belongs to, as YYYY-MM: the month in which the period ends. */
export function payMonth(date: string, startDay: number) {
  const [y, m, d] = date.split('-').map(Number);
  return startDay > 1 && d >= startDay ? new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7) : date.slice(0, 7);
}
/** First and last day of a salary month. */
export function payPeriod(month: string, startDay: number) {
  const [y, m] = month.split('-').map(Number), iso = (t: number) => new Date(t).toISOString().slice(0, 10);
  return startDay > 1 ? { from: iso(Date.UTC(y, m - 2, startDay)), to: iso(Date.UTC(y, m - 1, startDay - 1)) } : { from: `${month}-01`, to: iso(Date.UTC(y, m, 0)) };
}

const NOT_LATE: AttendanceStatus[] = ['HALF_DAY', 'ABSENT', 'ON_LEAVE', 'HOLIDAY', 'WEEKLY_OFF'];
/** A late arrival that counts towards an absent day. A day that already lost a half or the whole of it is not punished twice. */
export const isLate = (r: { status: AttendanceStatus; lateMinutes: number }) => r.lateMinutes > 0 && !NOT_LATE.includes(r.status);
/** Days before attendance started: nobody was absent, and whoever checked in has a plain working day. The records themselves stay as they are. */
export function fromStart<T extends { date: string; status: AttendanceStatus; lateMinutes: number }>(rows: T[], start: string | null): T[] {
  return !start ? rows : rows.filter((r) => r.date >= start || r.status !== 'ABSENT').map((r) => (r.date >= start || ['ON_LEAVE', 'HOLIDAY', 'WEEKLY_OFF'].includes(r.status) ? r : { ...r, status: 'PRESENT' as const, lateMinutes: 0, ...('earlyMinutes' in r ? { earlyMinutes: 0 } : {}) }));
}
/** So many late arrivals in one salary month make one absent day. Counted for each person and month by itself; 0 switches it off. */
export function lateAbsences(rows: { employeeId: string; date: string; status: AttendanceStatus; lateMinutes: number }[], per: number, startDay: number) {
  if (!per) return 0;
  const n = new Map<string, number>();
  for (const r of rows) if (isLate(r)) { const k = `${r.employeeId}|${payMonth(r.date, startDay)}`; n.set(k, (n.get(k) ?? 0) + 1); }
  return [...n.values()].reduce((s, x) => s + Math.floor(x / per), 0);
}

export const snapshot = (r: AttendanceRecord) => ({
  checkInAt: r.checkInAt, checkOutAt: r.checkOutAt, status: r.status, workedMinutes: r.workedMinutes, lateMinutes: r.lateMinutes, earlyMinutes: r.earlyMinutes, note: r.note,
});
const json = (v: unknown) => redact(v) as Prisma.InputJsonValue;
export async function addEvent(tx: Tx, r: AttendanceRecord, type: AttendanceEventType, o: { previous?: unknown; actorUserId?: string; deviceId?: string; ip?: string; reason?: string; key?: string } = {}) {
  await tx.attendanceEvent.create({ data: {
    recordId: r.id, type, occurredAt: now(), actorUserId: o.actorUserId, deviceId: o.deviceId, ip: o.ip, reason: o.reason, idempotencyKey: o.key,
    previous: o.previous ? json(o.previous) : undefined, current: json(snapshot(r)),
  } });
}

type Emp = SchedulableEmployee & { userId: string; attendanceExempt: boolean; joiningDate: Date };

export interface TodayState {
  date: string; plan: DayPlan; record: AttendanceRecord | null;
  canCheckIn: boolean; checkInReason: string | null; canCheckOut: boolean; checkOutReason: string | null;
}
/** Finds the attendance day that applies right now (an overnight shift belongs to the date it started) and what is allowed. */
export async function currentState(e: Emp, tx: Tx = db): Promise<TodayState> {
  const t = now(), today = localDate(t), yesterday = addDays(today, -1);
  const cfg = await getSettings();
  const plan = await loadSchedule(yesterday, today, tx);
  const rows = await tx.attendanceRecord.findMany({ where: { employeeId: e.id, date: { in: [toDbDate(yesterday), toDbDate(today)] } } });
  const rec = (d: string) => rows.find((r) => fromDbDate(r.date) === d) ?? null;
  let date = today;
  const y = plan(e, yesterday), yr = rec(yesterday);
  const ys = (yr?.shiftSnapshot as ShiftSnapshot | null) ?? y.shift;
  if (ys) {
    const w = shiftWindow(yesterday, ys);
    const openYesterday = yr?.checkInAt && !yr.checkOutAt && t <= w.closes;
    if (openYesterday || (!yr?.checkInAt && y.kind === 'WORKING' && t < w.end)) date = yesterday;
  }
  const p = date === today ? plan(e, today) : y, record = rec(date);
  const shift = (record?.shiftSnapshot as ShiftSnapshot | null) ?? p.shift;
  const w = shift ? shiftWindow(date, shift) : null;
  const offDay = p.kind === 'HOLIDAY' || p.kind === 'WEEKLY_OFF';
  const inReason = e.attendanceExempt ? 'Your account is exempt from attendance.'
    : record?.checkInAt ? 'You have already checked in.'
    : record?.finalized && record.status !== 'HOLIDAY' && record.status !== 'WEEKLY_OFF' ? 'Attendance for this day is closed. Submit a correction request.'
    : p.kind === 'ON_LEAVE' ? `You are on approved leave (${p.label}).`
    : p.kind === 'UNASSIGNED' ? 'No shift is assigned to you. Contact administration.'
    : offDay && !cfg.attendance.allowOffDayAttendance ? `Today is off: ${p.label}.`
    : !offDay && w && t < w.opens ? `Check-in opens at ${formatTime(w.opens)}.`
    : !offDay && w && t >= w.end ? 'Your shift has ended. Submit a correction request.' : null;
  const outReason = e.attendanceExempt ? 'Your account is exempt from attendance.'
    : !record?.checkInAt ? 'Check in first.'
    : record.checkOutAt ? 'You have already checked out.'
    : record.finalized || (!offDay && w && t > w.closes) ? 'The time to check out has passed. Submit a correction request.' : null;
  return { date, plan: p, record, canCheckIn: !inReason, checkInReason: inReason, canCheckOut: !outReason, checkOutReason: outReason };
}

/** Records a check-in or check-out. The caller has already verified session, network and device credential. */
export async function mark(e: Emp, action: 'CHECK_IN' | 'CHECK_OUT', ctx: { userId: string; deviceId: string; ip: string; key: string }): Promise<AttendanceRecord> {
  const run = () => db.$transaction(async (tx) => {
    await lock(tx, `attendance:${e.id}`);
    const done = await tx.attendanceEvent.findUnique({ where: { idempotencyKey: ctx.key }, include: { record: true } });
    if (done) {
      if (done.record.employeeId !== e.id || done.type !== action) throw new AppError(409, 'DUPLICATE_REQUEST', 'This request was already used.');
      return done.record;
    }
    const s = await currentState(e, tx);
    const reason = action === 'CHECK_IN' ? s.checkInReason : s.checkOutReason;
    if (reason) throw new AppError(409, action === 'CHECK_IN' ? 'CHECK_IN_NOT_ALLOWED' : 'CHECK_OUT_NOT_ALLOWED', reason);
    // The timestamp is taken here, on the server, at the moment the transaction is accepted.
    const at = now(), offDay = s.plan.kind === 'HOLIDAY' || s.plan.kind === 'WEEKLY_OFF';
    const previous = s.record ? snapshot(s.record) : undefined;
    let r: AttendanceRecord;
    if (action === 'CHECK_IN') {
      const data = {
        checkInAt: at, checkInDeviceId: ctx.deviceId, checkInIp: ctx.ip, shiftId: s.plan.shift?.shiftId, shiftSnapshot: s.plan.shift ? json(s.plan.shift) : undefined,
        ...compute(s.date, s.plan.shift, at, null, { offDay }), note: offDay ? `Worked on ${s.plan.label}` : null, finalized: false,
      };
      r = await tx.attendanceRecord.upsert({ where: { employeeId_date: { employeeId: e.id, date: toDbDate(s.date) } }, create: { employeeId: e.id, date: toDbDate(s.date), createdAt: at, ...data }, update: data });
    } else {
      const rec = s.record!;
      r = await tx.attendanceRecord.update({ where: { id: rec.id }, data: {
        checkOutAt: at, checkOutDeviceId: ctx.deviceId, checkOutIp: ctx.ip, ...compute(s.date, rec.shiftSnapshot as ShiftSnapshot | null, rec.checkInAt!, at, { offDay }), finalized: true,
      } });
    }
    await addEvent(tx, r, action, { previous, actorUserId: ctx.userId, deviceId: ctx.deviceId, ip: ctx.ip, key: ctx.key });
    const inn = action === 'CHECK_IN';
    await notify(ctx.userId, { type: action, title: inn ? 'Checked in' : 'Checked out', body: `Recorded at ${formatTime(at)} on ${formatIsoDate(s.date)}.`, link: '/me/attendance' }, tx);
    const lost = r.status === 'ABSENT' ? ' It is too late for today: the day counts as absent.' : r.status === 'HALF_DAY' ? ' The day counts as a half day.' : inn && isLate(r) ? await lateWarning(tx, e.id, s.date) : '';
    if (inn && r.lateMinutes) await notify(ctx.userId, { type: 'LATE_ARRIVAL', title: 'Late arrival', body: `You checked in ${r.lateMinutes} minutes after your shift started.${lost}`, link: '/me/attendance' }, tx);
    return r;
  });
  try { return await run(); } catch (err) {
    if (isConflict(err)) throw new AppError(409, 'DUPLICATE_REQUEST', 'This attendance action was already recorded.');
    throw err;
  }
}

/** Tells the person where they stand with the late arrivals of this salary month. */
async function lateWarning(tx: Tx, employeeId: string, date: string) {
  const { latesPerAbsent: per, payrollStartDay, startDate } = (await getSettings()).attendance; if (!per || (startDate && date < startDate)) return '';
  const rows = await tx.attendanceRecord.findMany({ where: { employeeId, lateMinutes: { gt: 0 }, date: { gte: toDbDate([payPeriod(payMonth(date, payrollStartDay), payrollStartDay).from, startDate ?? ''].sort().at(-1)!), lte: toDbDate(date) } }, select: { status: true, lateMinutes: true } }), n = rows.filter(isLate).length;
  return n % per ? ` Late arrivals this salary month: ${n}. Every ${per} count as one absent day.` : ` This is late arrival ${n} this salary month, and every ${per} count as one absent day.`;
}

const STATUS_FOR: Record<string, AttendanceStatus> = { WORKING: 'ABSENT', ON_LEAVE: 'ON_LEAVE', HOLIDAY: 'HOLIDAY', WEEKLY_OFF: 'WEEKLY_OFF' };

/** Days a Super Administrator deleted: the last time for each person. */
const clearedDays = async (date: string) => new Map((await db.deletedAttendance.findMany({ where: { date: toDbDate(date) }, select: { employeeId: true, deletedAt: true }, orderBy: { deletedAt: 'asc' } })).map((x) => [x.employeeId, x.deletedAt]));
/** Deleted after the day was over: it stays empty. Deleted while the day was still running: the person can check in again, and the day ends as usual. */
const staysEmpty = (deletedAt: Date | undefined, closes: Date | null) => !!deletedAt && (!closes || deletedAt > closes);

/** Closes finished days: absent, leave, holiday, weekly off and missing check-out. Safe to run repeatedly and after downtime. */
export async function finalizeAttendance() {
  const t = now(), today = localDate(t);
  const through = await getState<string>('attendance.finalizedThrough');
  const from = through ? addDays(through, 1) : today;
  const employees = await db.employee.findMany({ where: { attendanceExempt: false, user: { status: { in: ['ACTIVE', 'SUSPENDED'] } } }, include: { user: true } });
  const start = from > today ? today : from;
  const planFor = await loadSchedule(start, today), { startDate } = (await getSettings()).attendance;
  let changed = 0, complete = true;
  for (const date of dateRange(start, today)) {
    let dayDone = date < today;
    const existing = new Map((await db.attendanceRecord.findMany({ where: { date: toDbDate(date) } })).map((r) => [r.employeeId, r]));
    const cleared = await clearedDays(date);
    for (const e of employees) {
      if (fromDbDate(e.joiningDate) > date) continue;
      const rec = existing.get(e.id);
      if (rec?.finalized) continue;
      const plan = planFor(e, date), shift = (rec?.shiftSnapshot as ShiftSnapshot | null) ?? plan.shift;
      const closes = shift ? shiftWindow(date, shift).closes : null;
      const offDay = plan.kind === 'HOLIDAY' || plan.kind === 'WEEKLY_OFF';
      const over = offDay || !closes ? date < today : t > closes;
      if (!over) { dayDone = false; continue; }
      if (!rec && staysEmpty(cleared.get(e.id), offDay ? null : closes)) continue;
      changed += await db.$transaction(async (tx) => {
        await lock(tx, `attendance:${e.id}`);
        const cur = await tx.attendanceRecord.findUnique({ where: { employeeId_date: { employeeId: e.id, date: toDbDate(date) } } });
        if (cur?.finalized) return 0;
        if (cur?.checkInAt) {
          const r = await tx.attendanceRecord.update({ where: { id: cur.id }, data: { ...compute(date, shift, cur.checkInAt, cur.checkOutAt, { offDay, closed: true }), finalized: true } });
          await addEvent(tx, r, 'DAY_CLOSED', { previous: snapshot(cur) });
          await notify(e.userId, { type: 'MISSING_CHECKOUT', title: 'Missing check-out', body: `No check-out was recorded on ${formatIsoDate(date)}. Submit a correction request.`, link: '/me/corrections', dedupeKey: `mc:${date}` }, tx);
          return 1;
        }
        const status = STATUS_FOR[plan.kind];
        if (!status) return 0; // No shift assigned: nothing was expected, so nothing is recorded.
        if (status === 'ABSENT' && startDate && date < startDate) return 0;
        const r = await tx.attendanceRecord.create({ data: { employeeId: e.id, date: toDbDate(date), createdAt: t, status, shiftId: plan.shift?.shiftId, shiftSnapshot: plan.shift ? json(plan.shift) : undefined, note: plan.label, finalized: true } });
        await addEvent(tx, r, 'DAY_CLOSED');
        return 1;
      });
    }
    if (dayDone && complete) await setState('attendance.finalizedThrough', date);
    else complete = false;
  }
  return changed;
}

/** Reminds staff who are still checked in shortly after their shift ends. */
export async function remindMissingCheckouts() {
  const t = now(), cfg = await getSettings();
  const open = await db.attendanceRecord.findMany({ where: { checkInAt: { not: null }, checkOutAt: null, finalized: false }, include: { employee: true } });
  for (const r of open) {
    const s = r.shiftSnapshot as ShiftSnapshot | null, date = fromDbDate(r.date);
    if (!s) continue;
    const w = shiftWindow(date, s);
    if (t.getTime() > w.end.getTime() + cfg.attendance.checkoutReminderMinutes * 60_000 && t < w.closes)
      await notify(r.employee.userId, { type: 'CHECKOUT_REMINDER', title: 'Remember to check out', body: `Your shift ended at ${formatTime(w.end)}. Check out before ${formatTime(w.closes)}.`, link: '/me', dedupeKey: `cr:${date}` });
  }
}

/** Applies approved leave or a late-announced holiday to days already closed as absent. Days with a check-in are left alone. */
export async function reclassifyAbsences(tx: Tx, where: Prisma.AttendanceRecordWhereInput, status: 'ON_LEAVE' | 'HOLIDAY' | 'ABSENT', note: string | null, type: AttendanceEventType, actorUserId: string, reason: string, from: AttendanceStatus[] = ['ABSENT']) {
  const rows = await tx.attendanceRecord.findMany({ where: { ...where, status: { in: from }, checkInAt: null } });
  for (const r of rows) {
    const u = await tx.attendanceRecord.update({ where: { id: r.id }, data: { status, note } });
    await addEvent(tx, u, type, { previous: snapshot(r), actorUserId, reason });
  }
  return rows.length;
}

export type LiveStatus = AttendanceStatus | 'NOT_YET' | 'UNASSIGNED' | 'DELETED' | 'NOT_STARTED';
/** Everyone's status for a date, including people who have not checked in yet. */
export async function dayBoard(date: string, where: Prisma.EmployeeWhereInput) {
  const t = now();
  const { startDate } = (await getSettings()).attendance, [employees, plan, cleared] = await Promise.all([
    db.employee.findMany({ where: { AND: [where, { attendanceExempt: false, user: { status: 'ACTIVE' }, joiningDate: { lte: toDbDate(date) } }] }, include: { department: true, designation: true, attendance: { where: { date: toDbDate(date) } } }, orderBy: { fullName: 'asc' } }),
    loadSchedule(date, date), clearedDays(date),
  ]);
  return employees.map((e) => {
    const p = plan(e, date), r = e.attendance[0] ?? null;
    let status: LiveStatus;
    if (r) status = r.status;
    else if (staysEmpty(cleared.get(e.id), p.kind === 'WORKING' ? shiftWindow(date, p.shift!).closes : null)) status = 'DELETED';
    else if (p.kind === 'WORKING') status = t < new Date(shiftWindow(date, p.shift!).start.getTime() + p.shift!.graceMinutes * 60_000) ? 'NOT_YET' : startDate && date < startDate ? 'NOT_STARTED' : 'ABSENT';
    else status = p.kind === 'UNASSIGNED' ? 'UNASSIGNED' : p.kind;
    const s = (r?.shiftSnapshot as ShiftSnapshot | null) ?? p.shift;
    return {
      employeeId: e.id, employeeCode: e.employeeCode, fullName: e.fullName, department: e.department?.name ?? null, departmentId: e.departmentId, designation: e.designation?.name ?? null,
      shift: s ? { name: s.shiftName, startTime: s.startTime, endTime: s.endTime, graceMinutes: s.graceMinutes } : null, status, final: !!r?.finalized, note: r?.note ?? p.label,
      checkInAt: r?.checkInAt ?? null, checkOutAt: r?.checkOutAt ?? null, workedMinutes: r?.workedMinutes ?? 0, lateMinutes: r?.lateMinutes ?? 0, earlyMinutes: r?.earlyMinutes ?? 0, overtimeMinutes: r?.overtimeMinutes ?? 0,
      stillIn: !!r?.checkInAt && !r.checkOutAt && !r.finalized,
    };
  });
}
export { notifyAdmins };
