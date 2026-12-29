import type { Request } from 'express';
import { z } from 'zod';
import type { Tx } from '../db.js';
import { addDays, fromDbDate, localDate, now, toDbDate } from './clock.js';
import { audit } from './audit.js';
import { bad } from './errors.js';
import { loadSchedule } from './schedule.js';

export const zClock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Choose a time');
/** Check-in and check-out time. Left out: the times of the department or the school apply. */
export const zTiming = z.object({ startTime: zClock, endTime: zClock }).nullish();
export type Timing = { startTime: string; endTime: string };
const hm = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const DEFAULT = { graceMinutes: 5, earlyLeaveMinutes: 5, minWorkMinutes: 330, halfDayMinutes: 180, checkInOpensMinutes: 120, checkOutClosesMinutes: 240, workingDays: [1, 2, 3, 4, 5, 6] };
type Who = { id: string; departmentId: string | null; workingDays: number[] };
/** Grace period of one person: a number, or empty for that of the shift. */
export const zGrace = z.number({ message: 'Enter the minutes, or leave it empty' }).int('Enter whole minutes').min(0, 'Enter 0 or more').max(120, 'At most 120 minutes');
/** The times that apply to somebody today, without temporary schedules such as Ramadan. */
export async function timingOf(tx: Tx, who: Who): Promise<(Timing & { graceMinutes: number }) | null> {
  const s = await current(tx, who); return s && { startTime: s.startTime, endTime: s.endTime, graceMinutes: s.graceMinutes };
}
/** The grace period here is that of the shift. One set for the person alone is kept with the person. */
async function current(tx: Tx, who: Who) { const today = localDate(); return (await loadSchedule(today, today, tx, true))({ ...who, graceMinutes: null }, today).shift; }

/**
 * Check-in and check-out times typed on the form of a person or a department. They become a shift of their own, with the other rules
 * (grace period, working days) taken from the times that applied before. Nothing happens when these times apply already.
 */
export async function setTiming(tx: Tx, req: Request, target: { employee: Who & { employeeCode: string } } | { department: { id: string; name: string } }, t: Timing) {
  if (t.startTime === t.endTime) throw bad('Check-in and check-out time cannot be the same.');
  const who: Who = 'employee' in target ? target.employee : { id: '00000000-0000-0000-0000-000000000000', departmentId: target.department.id, workingDays: [] }, old = await current(tx, who);
  if (old && old.startTime === t.startTime && old.endTime === t.endTime) return;
  const today = localDate(), length = (hm(t.endTime) - hm(t.startTime) + 1440) % 1440, base = old ? { ...DEFAULT, graceMinutes: old.graceMinutes, earlyLeaveMinutes: old.earlyLeaveMinutes, checkInOpensMinutes: old.checkInOpensMinutes, checkOutClosesMinutes: old.checkOutClosesMinutes, workingDays: who.workingDays.length ? DEFAULT.workingDays : old.workingDays } : DEFAULT;
  // A grace period that was already changed for a later day counts for the new times as well.
  const planned = old && (await tx.shiftVersion.findFirst({ where: { shiftId: old.shiftId }, orderBy: { effectiveFrom: 'desc' } })); if (planned) base.graceMinutes = planned.graceMinutes;
  const minWorkMinutes = Math.min(old?.minWorkMinutes ?? DEFAULT.minWorkMinutes, Math.max(0, length - 30)), rules = { ...base, ...t, minWorkMinutes, halfDayMinutes: Math.min(old?.halfDayMinutes ?? DEFAULT.halfDayMinutes, Math.floor(minWorkMinutes / 2)) };
  // People with the same times and rules share one shift.
  const same = (await tx.shift.findMany({ where: { active: true }, include: { versions: { orderBy: { effectiveFrom: 'desc' } } } })).find((s) => { const v = s.versions[0]; return fromDbDate(v.effectiveFrom) <= today && Object.entries(rules).every(([k, x]) => JSON.stringify((v as any)[k]) === JSON.stringify(x)); });
  const name = async () => { const n = `Timing ${t.startTime} to ${t.endTime}`; for (let i = 1; ; i++) { const x = i > 1 ? `${n} (${i})` : n; if (!(await tx.shift.count({ where: { name: x } }))) return x; } };
  const shift = same ?? (await tx.shift.create({ data: { name: await name(), type: hm(t.startTime) < 720 ? 'MORNING' : 'EVENING', versions: { create: { ...rules, effectiveFrom: toDbDate(today), createdById: req.auth!.user.id } } } }));
  const scope = 'employee' in target ? { scope: 'EMPLOYEE' as const, employeeId: target.employee.id } : { scope: 'DEPARTMENT' as const, departmentId: target.department.id };
  // Earlier days keep the times they had.
  for (const a of await tx.shiftAssignment.findMany({ where: { ...scope, kind: 'REGULAR', cancelledAt: null, OR: [{ effectiveTo: null }, { effectiveTo: { gte: toDbDate(today) } }] } }))
    await tx.shiftAssignment.update({ where: { id: a.id }, data: fromDbDate(a.effectiveFrom) < today ? { effectiveTo: toDbDate(addDays(today, -1)) } : { cancelledAt: now() } });
  const a = await tx.shiftAssignment.create({ data: { ...scope, shiftId: shift.id, kind: 'REGULAR', effectiveFrom: toDbDate(today), createdById: req.auth!.user.id, createdAt: now() } });
  await audit(req, { action: 'TIMING_CHANGED', entity: 'ShiftAssignment', entityId: a.id, detail: { for: 'employee' in target ? target.employee.employeeCode : target.department.name, previous: old && `${old.startTime} to ${old.endTime}`, current: `${t.startTime} to ${t.endTime}` } }, tx);
}
