import { db, type Tx } from '../db.js';
import { addDays, fromDbDate, isoWeekday, localInstant, toDbDate } from './clock.js';

export interface ShiftSnapshot {
  shiftId: string; shiftName: string; versionId: string; startTime: string; endTime: string; graceMinutes: number; earlyLeaveMinutes: number;
  minWorkMinutes: number; halfDayMinutes: number; checkInOpensMinutes: number; checkOutClosesMinutes: number; workingDays: number[];
  /** HH:MM, from the department. Missing in days recorded before this rule existed. */
  halfDayAfter?: string | null; absentAfter?: string | null;
  /** Only with `regularOnly`, where the start and end are those of the other days. */
  fridayStart?: string | null; fridayEnd?: string | null;
}
export type DayKind = 'WORKING' | 'WEEKLY_OFF' | 'HOLIDAY' | 'ON_LEAVE' | 'UNASSIGNED';
export interface DayPlan { kind: DayKind; shift: ShiftSnapshot | null; label: string | null }
export interface SchedulableEmployee { id: string; departmentId: string | null; workingDays: number[]; graceMinutes: number | null }

export const isOvernight = (s: Pick<ShiftSnapshot, 'startTime' | 'endTime'>) => s.endTime <= s.startTime;
export function shiftWindow(date: string, s: ShiftSnapshot) {
  const start = localInstant(date, s.startTime);
  const end = localInstant(isOvernight(s) ? addDays(date, 1) : date, s.endTime);
  return {
    start, end,
    opens: new Date(start.getTime() - s.checkInOpensMinutes * 60_000),
    closes: new Date(end.getTime() + s.checkOutClosesMinutes * 60_000),
  };
}

/** The moment after which a check-in is a half day. A time that is not later than the start of the shift does not fit it and is left out. */
function cutoff(date: string, s: ShiftSnapshot, clock?: string | null) {
  if (!clock) return null;
  const { start, end } = shiftWindow(date, s), at = localInstant(isOvernight(s) && clock < s.startTime ? addDays(date, 1) : date, clock);
  return at > start && at < end ? new Date(Math.max(at.getTime(), start.getTime() + s.graceMinutes * 60_000)) : null;
}
export const halfDayFrom = (date: string, s: ShiftSnapshot) => cutoff(date, s, s.halfDayAfter);
/** The moment after which a check-in still is recorded, but the day counts as absent. */
export const absentFrom = (date: string, s: ShiftSnapshot) => cutoff(date, s, s.absentAfter);

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
interface Hours { startTime: string; endTime: string; fridayStart: string | null; fridayEnd: string | null; minWorkMinutes: number; halfDayMinutes: number }
/** The hours of one date. On a shorter Friday the working time asked for shrinks in the same proportion. */
export function hoursOn(date: string, v: Hours) {
  if (isoWeekday(date) !== 5 || !v.fridayStart || !v.fridayEnd) return { startTime: v.startTime, endTime: v.endTime, minWorkMinutes: v.minWorkMinutes, halfDayMinutes: v.halfDayMinutes };
  const length = (a: string, b: string) => (minutes(b) - minutes(a) + 1440) % 1440, share = Math.min(1, length(v.fridayStart, v.fridayEnd) / length(v.startTime, v.endTime));
  return { startTime: v.fridayStart, endTime: v.fridayEnd, minWorkMinutes: Math.floor(v.minWorkMinutes * share), halfDayMinutes: Math.floor(v.halfDayMinutes * share) };
}

/**
 * Loads everything needed to answer "what was this employee expected to do on this date?" for a date range.
 * Priority: temporary before regular; employee before department before everyone; newest first.
 */
export async function loadSchedule(from: string, to: string, tx: Tx = db, regularOnly = false) {
  const f = toDbDate(from), t = toDbDate(to);
  const [assignments, holidays, leaves, departments] = await Promise.all([
    tx.shiftAssignment.findMany({
      where: { cancelledAt: null, kind: regularOnly ? 'REGULAR' : undefined, effectiveFrom: { lte: t }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: f } }] },
      include: { shift: { include: { versions: { orderBy: { effectiveFrom: 'desc' } } } } },
      orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }],
    }),
    tx.holiday.findMany({ where: { startDate: { lte: t }, endDate: { gte: f } } }),
    tx.leaveRequest.findMany({ where: { status: 'APPROVED', startDate: { lte: t }, endDate: { gte: f } }, include: { leaveType: true } }),
    tx.department.findMany({ where: { OR: [{ halfDayAfter: { not: null } }, { absentAfter: { not: null } }] }, select: { id: true, halfDayAfter: true, absentAfter: true } }),
  ]);
  const cutoffs = new Map(departments.map((d) => [d.id, d]));
  const rank = (a: (typeof assignments)[number]) => (a.kind === 'TEMPORARY' ? 0 : 3) + { EMPLOYEE: 0, DEPARTMENT: 1, ALL: 2 }[a.scope];
  const sorted = assignments.map((a) => ({ ...a, from: fromDbDate(a.effectiveFrom), to: a.effectiveTo ? fromDbDate(a.effectiveTo) : '9999-12-31' })).sort((a, b) => rank(a) - rank(b));

  return (e: SchedulableEmployee, date: string): DayPlan => {
    let shift: ShiftSnapshot | null = null;
    for (const a of sorted) {
      if (a.from > date || a.to < date) continue;
      if (a.scope === 'EMPLOYEE' ? a.employeeId !== e.id : a.scope === 'DEPARTMENT' && a.departmentId !== e.departmentId) continue;
      const v = a.shift.versions.find((x) => fromDbDate(x.effectiveFrom) <= date);
      if (!v) continue;
      shift = {
        shiftId: a.shiftId, shiftName: a.shift.name, versionId: v.id, ...(regularOnly ? { startTime: v.startTime, endTime: v.endTime, minWorkMinutes: v.minWorkMinutes, halfDayMinutes: v.halfDayMinutes, fridayStart: v.fridayStart, fridayEnd: v.fridayEnd } : hoursOn(date, v)), graceMinutes: e.graceMinutes ?? v.graceMinutes,
        earlyLeaveMinutes: v.earlyLeaveMinutes,
        checkInOpensMinutes: v.checkInOpensMinutes, checkOutClosesMinutes: v.checkOutClosesMinutes, workingDays: e.workingDays.length ? e.workingDays : v.workingDays,
        halfDayAfter: (e.departmentId && cutoffs.get(e.departmentId)?.halfDayAfter) || null, absentAfter: (e.departmentId && cutoffs.get(e.departmentId)?.absentAfter) || null,
      };
      break;
    }
    const d = toDbDate(date);
    const holiday = holidays.find((h) => h.startDate <= d && h.endDate >= d && (!h.departmentId || h.departmentId === e.departmentId));
    if (holiday) return { kind: 'HOLIDAY', shift, label: holiday.name };
    if (shift && !shift.workingDays.includes(isoWeekday(date))) return { kind: 'WEEKLY_OFF', shift, label: 'Weekly off' };
    const leave = leaves.find((l) => l.employeeId === e.id && l.startDate <= d && l.endDate >= d);
    if (leave) return { kind: 'ON_LEAVE', shift, label: leave.leaveType.name };
    return shift ? { kind: 'WORKING', shift, label: null } : { kind: 'UNASSIGNED', shift: null, label: 'No shift assigned' };
  };
}
