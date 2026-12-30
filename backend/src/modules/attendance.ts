import { featuresOf } from '../lib/features.js';
import { sendTable } from '../lib/export.js';
import { checkAddress } from '../lib/mac.js';
import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { db, isConflict, lock, type Tx } from '../db.js';
import type { AttendanceStatus, Employee } from '../generated/prisma/client.js';
import { isCloud } from '../env.js';
import { isAuthorizedIp } from '../lib/net.js';
import { audit, notify, notifyAdmins, security } from '../lib/audit.js';
import { addEvent, compute, currentState, dayBoard, fromStart, isLate, lateAbsences, mark, payMonth, payPeriod, snapshot } from '../lib/attendance.js';
import { getSettings } from '../lib/settings.js';
import { addDays, formatIsoDate, fromDbDate, localDate, localInstant, now, toDbDate } from '../lib/clock.js';
import { AppError, bad, conflict, forbidden, notFound } from '../lib/errors.js';
import { redact } from '../lib/audit.js';
import { SUPER } from '../lib/permissions.js';
import { absentFrom, halfDayFrom, loadSchedule, shiftWindow, type ShiftSnapshot } from '../lib/schedule.js';
import { body, can, filesOnlyForAdmins, id, inScope, once, query, requireReauth, requireUser, route, scopedEmployee, uuid, zDate, zReason, zTime } from '../middleware/http.js';
import { assertionOptions, verifyAssertion, zProof } from './auth.js';

export const attendance = Router();
attendance.use(requireUser);
const zAction = z.enum(['CHECK_IN', 'CHECK_OUT']);
const STATUSES = ['PRESENT', 'LATE', 'ABSENT', 'HALF_DAY', 'EARLY_DEPARTURE', 'ON_LEAVE', 'HOLIDAY', 'WEEKLY_OFF', 'MISSING_CHECKOUT'] as const;
export const zStatus = z.enum(STATUSES);

export const recordView = (r: any) => ({
  id: r.id, date: fromDbDate(r.date), checkInAt: r.checkInAt, checkOutAt: r.checkOutAt, status: r.status, workedMinutes: r.workedMinutes, overtimeMinutes: r.overtimeMinutes, lateMinutes: r.lateMinutes,
  earlyMinutes: r.earlyMinutes, note: r.note, corrected: r.corrected, finalized: r.finalized,
  shift: r.shiftSnapshot ? { name: r.shiftSnapshot.shiftName, startTime: r.shiftSnapshot.startTime, endTime: r.shiftSnapshot.endTime, graceMinutes: r.shiftSnapshot.graceMinutes } : null,
});
export function summarize(rows: { status: AttendanceStatus; workedMinutes: number; lateMinutes: number; overtimeMinutes: number }[]) {
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<AttendanceStatus, number>;
  let workedMinutes = 0, overtimeMinutes = 0, lateDays = 0;
  for (const r of rows) { counts[r.status]++; workedMinutes += r.workedMinutes; overtimeMinutes += r.overtimeMinutes; if (r.lateMinutes) lateDays++; }
  return { counts, workedMinutes, overtimeMinutes, lateDays };
}

/** In the cloud the portal opens anywhere, but attendance counts only from the school's own internet connection. Not configured means closed. */
async function atSchool(req: Request) {
  if (!isCloud() || (await isAuthorizedIp(req.clientIp))) return null;
  return (await db.authorizedNetwork.count({ where: { kind: 'ALLOW', enabled: true } })) ? 'Attendance works only on the school internet. Connect to the school Wi-Fi and turn off mobile data and VPN.' : 'Attendance is not open yet. Administration must first register the school internet under IP & Network.';
}
async function mustBeAtSchool(req: Request) {
  const reason = await atSchool(req); if (!reason) return;
  if (once(`att:${req.auth!.user.id}`)) await security(req, 'UNAUTHORIZED_NETWORK_ATTEMPT', { result: 'BLOCKED', severity: 'WARNING', detail: { cause: 'Attendance from outside the school network' } });
  throw new AppError(403, 'NOT_AT_SCHOOL', reason);
}
attendance.get('/today', route(async (req) => {
  const s = await currentState({ ...req.auth!.employee }), away = await atSchool(req);
  if (away) { if (s.canCheckIn) { s.canCheckIn = false; s.checkInReason = away; } if (s.canCheckOut) { s.canCheckOut = false; s.checkOutReason = away; } }
  const shift = (s.record?.shiftSnapshot as ShiftSnapshot | null) ?? s.plan.shift;
  return {
    serverTime: now(), date: s.date, day: s.plan.kind, dayLabel: s.plan.label, shift: shift && { name: shift.shiftName, startTime: shift.startTime, endTime: shift.endTime, graceMinutes: shift.graceMinutes, halfDayFrom: halfDayFrom(s.date, shift), absentFrom: absentFrom(s.date, shift) },
    record: s.record && recordView(s.record), canCheckIn: s.canCheckIn, checkInReason: s.checkInReason, canCheckOut: s.canCheckOut, checkOutReason: s.checkOutReason,
    networkAuthorized: !away, deviceRegistered: true, deviceLabel: req.auth!.device!.label,
  };
}));

attendance.post('/options', route(async (req) => {
  const { action } = body(req, z.object({ action: zAction }));
  await mustBeAtSchool(req);
  const s = await currentState(req.auth!.employee);
  const reason = action === 'CHECK_IN' ? s.checkInReason : s.checkOutReason;
  if (reason) throw conflict(reason, `${action}_NOT_ALLOWED`);
  return assertionOptions(req, req.auth!.session.deviceId!, action);
}));

// Network, account, session and device status were verified by the middleware; the device credential is verified here.
attendance.post('/mark', route(async (req) => {
  const { action, key, assertion } = body(req, z.object({ action: zAction, key: uuid, assertion: zProof }));
  const a = req.auth!, deviceId = a.session.deviceId!;
  const repeated = await db.attendanceEvent.findUnique({ where: { idempotencyKey: key }, include: { record: true } });
  if (repeated && repeated.record.employeeId === a.employee.id && repeated.type === action) return recordView(repeated.record);
  await mustBeAtSchool(req);
  await verifyAssertion(req, deviceId, action, assertion);
  await checkAddress(req, a.device!, true);
  return recordView(await mark(a.employee, action, { userId: a.user.id, deviceId, ip: req.clientIp, key }));
}));

const zRange = z.object({ from: zDate, to: zDate }).refine((r) => r.from <= r.to, 'Start date must be before end date').refine((r) => addDays(r.from, 400) >= r.to, 'Choose a range of at most 400 days');
attendance.get('/mine', route(async (req) => {
  const { from, to } = query(req, zRange);
  const rows = await db.attendanceRecord.findMany({ where: { employeeId: req.auth!.employee.id, date: { gte: toDbDate(from), lte: toDbDate(to) } }, orderBy: { date: 'desc' } });
  const plan = await loadSchedule(from, to);
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) { const p = plan(req.auth!.employee, d); days.push({ date: d, kind: p.kind, label: p.label }); }
  // Late arrivals count for the salary months that end in the months asked for, so some of them can lie before the first day shown. In the present month it is the salary month of today.
  const { latesPerAbsent: per, payrollStartDay: start, startDate } = (await getSettings()).attendance, last = to >= localDate() && from <= localDate() ? payMonth(localDate(), start) : to.slice(0, 7), first = from.slice(0, 7) === to.slice(0, 7) ? last : from.slice(0, 7);
  const late = { from: payPeriod(first, start).from, to: payPeriod(last, start).to };
  const list = fromStart((await db.attendanceRecord.findMany({ where: { employeeId: req.auth!.employee.id, lateMinutes: { gt: 0 }, date: { gte: toDbDate(late.from), lte: toDbDate(late.to) } } })).map((r) => ({ employeeId: r.employeeId, date: fromDbDate(r.date), status: r.status, lateMinutes: r.lateMinutes })), startDate);
  return { records: rows.map(recordView), summary: { ...summarize(rows), latesPerAbsent: per, countedLates: list.filter(isLate).length, lateAbsences: lateAbsences(list, per, start), lateFrom: late.from, lateTo: late.to }, days };
}));

/** The own attendance as an Excel file. */
attendance.get('/mine/export', route(async (req, res) => {
  filesOnlyForAdmins(req);
  const { from, to } = query(req, zRange), e = req.auth!.employee;
  const rows = (await db.attendanceRecord.findMany({ where: { employeeId: e.id, date: { gte: toDbDate(from), lte: toDbDate(to) } }, orderBy: { date: 'asc' } })).map(recordView);
  await sendTable(res, 'xlsx', { title: `Attendance ${e.employeeCode}`, subtitle: `${e.fullName}, ${formatIsoDate(from)} to ${formatIsoDate(to)}`, generatedBy: e.fullName, rows, columns: [{ key: 'date', label: 'Date', type: 'date' }, { key: 'checkInAt', label: 'Check in', type: 'time' }, { key: 'checkOutAt', label: 'Check out', type: 'time' }, { key: 'workedMinutes', label: 'Worked', type: 'minutes' }, ...((await featuresOf(req.auth!)).includes('overtime') ? [{ key: 'overtimeMinutes', label: 'Overtime', type: 'minutes' as const }] : []), { key: 'lateMinutes', label: 'Late by', type: 'minutes' }, { key: 'earlyMinutes', label: 'Left early by', type: 'minutes' }, { key: 'status', label: 'Status', type: 'enum' }] });
}));

attendance.get('/live', can('attendance.view'), route(async (req) => {
  const { date } = query(req, z.object({ date: zDate.optional() }));
  const d = date ?? localDate();
  return { date: d, serverTime: now(), rows: await dayBoard(d, inScope(req.auth!)) };
}));

attendance.get('/history', can('attendance.view'), route(async (req) => {
  const q = query(req, z.object({ from: zDate, to: zDate, departmentId: uuid.optional(), employeeId: uuid.optional(), status: zStatus.optional(), q: z.string().max(80).optional(), page: z.coerce.number().int().min(1).default(1), size: z.coerce.number().int().min(10).max(200).default(50) }));
  const where = {
    date: { gte: toDbDate(q.from), lte: toDbDate(q.to) }, status: q.status, employeeId: q.employeeId,
    employee: { AND: [inScope(req.auth!), { departmentId: q.departmentId }, q.q ? { OR: [{ fullName: { contains: q.q, mode: 'insensitive' as const } }, { employeeCode: { contains: q.q, mode: 'insensitive' as const } }] } : {}] },
  };
  const [total, rows] = await Promise.all([
    db.attendanceRecord.count({ where }),
    db.attendanceRecord.findMany({ where, include: { employee: { include: { department: true } } }, orderBy: [{ date: 'desc' }, { employee: { fullName: 'asc' } }], skip: (q.page - 1) * q.size, take: q.size }),
  ]);
  return { total, page: q.page, size: q.size, rows: rows.map((r) => ({ ...recordView(r), employeeId: r.employeeId, employeeCode: r.employee.employeeCode, fullName: r.employee.fullName, department: r.employee.department?.name ?? null })) };
}));

attendance.get('/records/:id', route(async (req) => {
  const r = await db.attendanceRecord.findUnique({ where: { id: id(req) }, include: { employee: true, events: { orderBy: { occurredAt: 'asc' } } } });
  const a = req.auth!;
  const own = r?.employeeId === a.employee.id;
  if (!r || (!own && !(a.permissions.has('attendance.view') && (a.departments === 'ALL' || a.departments.includes(r.employee.departmentId ?? ''))))) throw notFound('Attendance record');
  const [actors, devices] = await Promise.all([
    db.employee.findMany({ where: { userId: { in: r.events.map((e) => e.actorUserId!).filter(Boolean) } }, select: { userId: true, fullName: true } }),
    db.device.findMany({ where: { id: { in: [r.checkInDeviceId, r.checkOutDeviceId].filter((x): x is string => !!x) } }, select: { id: true, label: true } }),
  ]);
  const dev = (i: string | null) => devices.find((d) => d.id === i)?.label ?? null;
  return {
    ...recordView(r), employeeId: r.employeeId, employeeCode: r.employee.employeeCode, fullName: r.employee.fullName, checkInIp: r.checkInIp, checkOutIp: r.checkOutIp, checkInDevice: dev(r.checkInDeviceId), checkOutDevice: dev(r.checkOutDeviceId),
    events: r.events.map((e) => ({ id: e.id, type: e.type, occurredAt: e.occurredAt, reason: e.reason, previous: e.previous, current: e.current, actor: actors.find((x) => x.userId === e.actorUserId)?.fullName ?? (e.actorUserId ? 'Unknown' : 'System') })),
  };
}));

// ---- Deleting a day ---------------------------------------------------------
const superOnly: RequestHandler = (req, _res, next) => { if (req.auth!.user.roleKey !== SUPER || req.auth!.viewer) throw forbidden('Only a Super Administrator can delete attendance.'); next(); };
/** Empties one recorded day. The database keeps a full copy with who, when and why; the application itself has no right to remove attendance. */
attendance.post('/records/:id/delete', superOnly, requireReauth, route(async (req) => {
  const { reason } = body(req, z.object({ reason: zReason })), a = req.auth!;
  const r = await db.attendanceRecord.findUnique({ where: { id: id(req) }, include: { employee: true } });
  if (!r) throw notFound('Attendance record');
  const date = fromDbDate(r.date), e = r.employee;
  if (e.id === a.employee.id) throw forbidden('You cannot delete your own attendance.', 'SELF_APPROVAL');
  if (date < addDays(localDate(), -90)) throw bad('Only the last 90 days can be deleted.');
  if (!r.checkInAt && ['ON_LEAVE', 'HOLIDAY', 'WEEKLY_OFF'].includes(r.status)) throw bad('This day comes from a leave, a holiday or a weekly off. Change it there.');
  await db.$transaction(async (tx) => {
    await lock(tx, `attendance:${e.id}`);
    const cur = await tx.attendanceRecord.findUnique({ where: { id: r.id } }); if (!cur) throw conflict('This day was already deleted.');
    const [{ made }] = await tx.$queryRaw<{ made: string | null }[]>`SELECT msms_delete_attendance(${r.id}::uuid, ${a.user.id}::uuid, ${reason}, ${now()}::timestamptz)::text AS made`;
    if (!made) throw conflict('This day was already deleted.');
    await tx.attendanceCorrectionRequest.updateMany({ where: { employeeId: e.id, date: r.date, status: 'PENDING' }, data: { status: 'CANCELLED' } });
    await audit(req, { action: 'ATTENDANCE_DELETED', entity: 'DeletedAttendance', entityId: made, reason, detail: { employee: e.employeeCode, date, previousRecord: redact(snapshot(cur)) } }, tx);
    await notify(e.userId, { type: 'CORRECTION_DECISION', title: 'Attendance deleted', body: `Your attendance for ${formatIsoDate(date)} was deleted by administration: ${reason}`, link: '/me/attendance' }, tx);
  });
}));
attendance.get('/deleted', superOnly, route(async () => {
  const rows = await db.deletedAttendance.findMany({ include: { employee: { include: { department: true } } }, orderBy: { deletedAt: 'desc' }, take: 500 });
  const who = new Map((await db.employee.findMany({ where: { userId: { in: [...new Set(rows.map((r) => r.deletedById))] } }, select: { userId: true, fullName: true } })).map((x) => [x.userId, x.fullName]));
  // The database writes times in its own form; everywhere else they end in Z.
  const iso = (x: string | null) => (x ? new Date(x).toISOString() : null);
  return rows.map((d) => { const r = d.record as { checkInAt: string | null; checkOutAt: string | null; status: string }; return { id: d.id, date: fromDbDate(d.date), employeeId: d.employeeId, employeeCode: d.employee.employeeCode, fullName: d.employee.fullName, department: d.employee.department?.name ?? null, checkInAt: iso(r.checkInAt), checkOutAt: iso(r.checkOutAt), recordStatus: r.status, reason: d.reason, deletedAt: d.deletedAt, deletedBy: who.get(d.deletedById) ?? 'Unknown' }; });
}));

// ---- Corrections ------------------------------------------------------------
const correctable = z.enum(['PRESENT', 'LATE', 'ABSENT', 'HALF_DAY', 'EARLY_DEPARTURE', 'HOLIDAY', 'WEEKLY_OFF']);
const zCorrection = z.object({
  date: zDate, type: z.enum(['MISSING_CHECK_IN', 'MISSING_CHECK_OUT', 'INCORRECT_STATUS', 'EXCEPTIONAL']), reason: zReason,
  checkIn: zTime.nullish(), checkOut: zTime.nullish(), status: correctable.nullish(),
}).superRefine((v, c) => {
  const need = (ok: unknown, path: string, message: string) => { if (!ok) c.addIssue({ code: 'custom', path: [path], message }); };
  if (v.type === 'MISSING_CHECK_IN') need(v.checkIn, 'checkIn', 'Enter the check-in time');
  if (v.type === 'MISSING_CHECK_OUT') need(v.checkOut, 'checkOut', 'Enter the check-out time');
  if (v.type === 'INCORRECT_STATUS') need(v.status, 'status', 'Choose the correct status');
  if (v.type === 'EXCEPTIONAL') need(v.checkIn || v.checkOut || v.status, 'status', 'Enter the adjustment you are asking for');
  need(v.date <= localDate(), 'date', 'The date cannot be in the future');
  need(v.date >= addDays(localDate(), -90), 'date', 'Corrections are limited to the last 90 days');
});

async function resolveTimes(employee: Employee, v: { date: string; checkIn?: string | null; checkOut?: string | null }, tx: Tx = db) {
  const rec = await tx.attendanceRecord.findUnique({ where: { employeeId_date: { employeeId: employee.id, date: toDbDate(v.date) } } });
  const checkInAt = v.checkIn ? localInstant(v.date, v.checkIn) : rec?.checkInAt ?? null;
  let checkOutAt = v.checkOut ? localInstant(v.date, v.checkOut) : null;
  // A check-out earlier than the check-in belongs to the next morning (overnight shift).
  if (checkOutAt && checkInAt && checkOutAt < checkInAt) checkOutAt = localInstant(addDays(v.date, 1), v.checkOut!);
  if (checkOutAt && !checkInAt) throw bad('Enter a check-in time as well: none is recorded for this day.');
  if ([v.checkIn ? checkInAt : null, checkOutAt].some((x) => x && x > now())) throw bad('Times cannot be in the future.');
  return { rec, checkInAt: v.checkIn ? checkInAt : null, checkOutAt };
}

async function applyCorrection(tx: Tx, employee: Employee, c: { date: string; checkInAt: Date | null; checkOutAt: Date | null; status: AttendanceStatus | null; reason: string }, actorUserId: string) {
  await lock(tx, `attendance:${employee.id}`);
  const key = { employeeId: employee.id, date: toDbDate(c.date) };
  const cur = await tx.attendanceRecord.findUnique({ where: { employeeId_date: key } });
  const plan = (await loadSchedule(c.date, c.date, tx))(employee, c.date);
  const shift = (cur?.shiftSnapshot as ShiftSnapshot | null) ?? plan.shift;
  let checkInAt = c.checkInAt ?? cur?.checkInAt ?? null, checkOutAt = c.checkOutAt ?? cur?.checkOutAt ?? null;
  if (c.status && ['ABSENT', 'HOLIDAY', 'WEEKLY_OFF'].includes(c.status)) { checkInAt = null; checkOutAt = null; }
  if (checkOutAt && (!checkInAt || checkOutAt < checkInAt)) throw bad('The check-out time must be after the check-in time.');
  const closed = !shift || now() > shiftWindow(c.date, shift).closes;
  const calc = checkInAt ? compute(c.date, shift, checkInAt, checkOutAt, { offDay: plan.kind === 'HOLIDAY' || plan.kind === 'WEEKLY_OFF', closed }) : { status: 'ABSENT' as const, workedMinutes: 0, lateMinutes: 0, earlyMinutes: 0, overtimeMinutes: 0 };
  const data = {
    checkInAt, checkOutAt, ...calc, ...(c.status ? { status: c.status, ...(['PRESENT', 'LATE', 'EARLY_DEPARTURE'].includes(c.status) ? {} : { overtimeMinutes: 0 }) } : {}), corrected: true, finalized: closed || !!checkOutAt || !checkInAt, note: 'Corrected',
    ...(cur?.shiftSnapshot || !shift ? {} : { shiftId: shift.shiftId, shiftSnapshot: redact(shift) }),
  };
  const updated = cur ? await tx.attendanceRecord.update({ where: { id: cur.id }, data }) : await tx.attendanceRecord.create({ data: { ...key, createdAt: now(), ...data } });
  await addEvent(tx, updated, 'CORRECTION', { previous: cur ? snapshot(cur) : undefined, actorUserId, reason: c.reason });
  return { previousRecord: cur ? redact(snapshot(cur)) : undefined, updatedRecord: redact(snapshot(updated)) };
}

const correctionView = (c: any) => ({
  id: c.id, date: fromDbDate(c.date), type: c.type, reason: c.reason, requestedCheckIn: c.requestedCheckIn, requestedCheckOut: c.requestedCheckOut, requestedStatus: c.requestedStatus, status: c.status,
  decisionReason: c.decisionReason, decidedAt: c.decidedAt, createdAt: c.createdAt, previousRecord: c.previousRecord, updatedRecord: c.updatedRecord,
  ...(c.employee ? { employeeId: c.employeeId, employeeCode: c.employee.employeeCode, fullName: c.employee.fullName, department: c.employee.department?.name ?? null } : {}),
});
async function submit(employee: Employee, v: z.infer<typeof zCorrection>, submittedById: string, tx: Tx = db) {
  if (v.date < fromDbDate(employee.joiningDate)) throw bad('This date is before the joining date.');
  const t = await resolveTimes(employee, v, tx);
  try {
    return await tx.attendanceCorrectionRequest.create({ data: { employeeId: employee.id, date: toDbDate(v.date), type: v.type, reason: v.reason, requestedCheckIn: t.checkInAt, requestedCheckOut: t.checkOutAt, requestedStatus: v.status, submittedById, createdAt: now() } });
  } catch (e) { if (isConflict(e)) throw conflict('A correction request for this date is already waiting for a decision.'); throw e; }
}

attendance.get('/corrections/mine', route(async (req) => (await db.attendanceCorrectionRequest.findMany({ where: { employeeId: req.auth!.employee.id }, orderBy: { createdAt: 'desc' }, take: 200 })).map(correctionView)));
attendance.post('/corrections', route(async (req) => {
  const { employee, user } = req.auth!;
  const c = await submit(employee, body(req, zCorrection), user.id);
  await notifyAdmins('attendance.correct', { type: 'CORRECTION_REQUEST', title: 'Attendance correction requested', body: `${employee.fullName} asked for a correction on ${formatIsoDate(fromDbDate(c.date))}.`, link: '/admin/corrections' }, employee.departmentId, user.id);
  return correctionView(c);
}));
attendance.post('/corrections/:id/cancel', route(async (req) => {
  const { count } = await db.attendanceCorrectionRequest.updateMany({ where: { id: id(req), employeeId: req.auth!.employee.id, status: 'PENDING' }, data: { status: 'CANCELLED' } });
  if (!count) throw conflict('Only a pending request can be cancelled.');
}));
attendance.get('/corrections', can('attendance.view', 'attendance.correct'), route(async (req) => {
  const q = query(req, z.object({ status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']).optional() }));
  return (await db.attendanceCorrectionRequest.findMany({ where: { status: q.status, employee: inScope(req.auth!) }, include: { employee: { include: { department: true } } }, orderBy: { createdAt: 'desc' }, take: 500 })).map(correctionView);
}));
attendance.post('/corrections/:id/decision', can('attendance.correct'), route(async (req) => {
  const b = body(req, z.object({ approve: z.boolean(), reason: z.string().trim().max(1000).optional() }).refine((v) => v.approve || (v.reason ?? '').length >= 5, { path: ['reason'], message: 'Give a reason for rejecting' }));
  const c = await db.attendanceCorrectionRequest.findFirst({ where: { id: id(req), employee: inScope(req.auth!) }, include: { employee: true } });
  if (!c) throw notFound('Correction request');
  if (c.employeeId === req.auth!.employee.id) throw forbidden('You cannot decide your own request. Another administrator must do it.', 'SELF_APPROVAL');
  await db.$transaction(async (tx) => {
    const { count } = await tx.attendanceCorrectionRequest.updateMany({ where: { id: c.id, status: 'PENDING' }, data: { status: b.approve ? 'APPROVED' : 'REJECTED', decidedById: req.auth!.user.id, decidedAt: now(), decisionReason: b.reason } });
    if (!count) throw conflict('This request was already decided.');
    const applied = b.approve ? await applyCorrection(tx, c.employee, { date: fromDbDate(c.date), checkInAt: c.requestedCheckIn, checkOutAt: c.requestedCheckOut, status: c.requestedStatus, reason: c.reason }, req.auth!.user.id) : {};
    if (b.approve) await tx.attendanceCorrectionRequest.update({ where: { id: c.id }, data: applied });
    await audit(req, { action: b.approve ? 'ATTENDANCE_CORRECTION_APPROVED' : 'ATTENDANCE_CORRECTION_REJECTED', entity: 'AttendanceCorrectionRequest', entityId: c.id, reason: b.reason ?? c.reason, detail: { employee: c.employee.employeeCode, date: fromDbDate(c.date), ...applied } }, tx);
    await notify(c.employee.userId, { type: 'CORRECTION_DECISION', title: `Correction ${b.approve ? 'approved' : 'rejected'}`, body: `Your request for ${formatIsoDate(fromDbDate(c.date))} was ${b.approve ? 'approved' : `rejected: ${b.reason}`}.`, link: '/me/corrections' }, tx);
  });
}));
/** A correction made directly by an administrator. It goes through the same history as an employee request. */
attendance.post('/corrections/direct', can('attendance.correct'), route(async (req) => {
  const b = body(req, z.object({ employeeId: uuid }).and(zCorrection));
  const e = await scopedEmployee(req, b.employeeId);
  if (e.id === req.auth!.employee.id) throw forbidden('You cannot correct your own attendance.', 'SELF_APPROVAL');
  return db.$transaction(async (tx) => {
    const c = await submit(e, b, req.auth!.user.id, tx);
    const applied = await applyCorrection(tx, e, { date: b.date, checkInAt: c.requestedCheckIn, checkOutAt: c.requestedCheckOut, status: c.requestedStatus, reason: b.reason }, req.auth!.user.id);
    await tx.attendanceCorrectionRequest.update({ where: { id: c.id }, data: { ...applied, status: 'APPROVED', decidedById: req.auth!.user.id, decidedAt: now() } });
    await audit(req, { action: 'ATTENDANCE_CORRECTED', entity: 'AttendanceCorrectionRequest', entityId: c.id, reason: b.reason, detail: { employee: e.employeeCode, date: b.date, ...applied } }, tx);
    await notify(e.userId, { type: 'CORRECTION_DECISION', title: 'Attendance corrected', body: `Your attendance for ${formatIsoDate(b.date)} was corrected by administration: ${b.reason}`, link: '/me/attendance' }, tx);
    return { id: c.id };
  });
}));
