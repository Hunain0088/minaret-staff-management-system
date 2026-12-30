import { Router, type Request } from 'express';
import { z } from 'zod';
import { db, isConflict } from '../db.js';
import { audit } from '../lib/audit.js';
import { reclassifyAbsences } from '../lib/attendance.js';
import { addDays, fromDbDate, localDate, now, toDbDate } from '../lib/clock.js';
import { bad, conflict, notFound } from '../lib/errors.js';
import { PERMISSIONS } from '../lib/permissions.js';
import { loadSchedule } from '../lib/schedule.js';
import { setTiming, timingOf, zClock, zGrace, zTiming, type Timing } from '../lib/timing.js';
import { body, can, id, inScope, query, requireReauth, requireUser, route, scopedEmployee, uuid, zDate, zTime } from '../middleware/http.js';

/** Left out: stays as it is. Empty: no such rule. */
const zCutoff = z.preprocess((v) => (v === '' ? null : v), zClock.nullish());
export const org = Router();
org.use(requireUser);
const NOBODY = '00000000-0000-0000-0000-000000000000';
const zNamed = z.object({ name: z.string().trim().min(2, 'Enter a name').max(80), active: z.boolean().default(true) });

/** The times that apply to staff without a department of their own rules. */
org.get('/timing', can('employees.create', 'employees.accounts', 'employees.edit', 'org.manage'), route(() => timingOf(db, { id: NOBODY, departmentId: null, workingDays: [] })));

// Departments and designations share the same behaviour.
for (const [path, model, entity] of [['departments', 'department', 'Department'], ['designations', 'designation', 'Designation']] as const) {
  const t = db[model] as typeof db.department;
  org.get(`/${path}`, route(async (req) => {
    const rows = await t.findMany({ orderBy: { name: 'asc' }, include: { _count: { select: { employees: { where: { user: { status: 'ACTIVE' } } } } } } });
    const vis = req.auth!.departments, times = new Map<string, Timing | null>();
    if (model === 'department') for (const d of rows) times.set(d.id, await timingOf(db, { id: NOBODY, departmentId: d.id, workingDays: [] }));
    return rows.filter((r) => model !== 'department' || vis === 'ALL' || vis.includes(r.id) || req.auth!.employee.departmentId === r.id).map((r) => ({ id: r.id, name: r.name, active: r.active, employees: r._count.employees, ...(model === 'department' ? { timing: times.get(r.id) ?? null, halfDayAfter: r.halfDayAfter, absentAfter: r.absentAfter } : {}) }));
  }));
  const save = async (req: Request, rid?: string) => {
    const { timing, halfDayAfter, absentAfter, ...name } = body(req, zNamed.extend({ timing: zTiming, halfDayAfter: zCutoff, absentAfter: zCutoff })), b = model === 'department' ? { ...name, ...(halfDayAfter !== undefined ? { halfDayAfter } : {}), ...(absentAfter !== undefined ? { absentAfter } : {}) } : name;
    try {
      return await db.$transaction(async (tx) => {
        if ((halfDayAfter || absentAfter) && model === 'department') {
          const t = timing ?? (rid ? await timingOf(tx, { id: NOBODY, departmentId: rid, workingDays: [] }) : null);
          for (const [title, c] of [['Half day after', halfDayAfter], ['Absent after', absentAfter]] as const) if (c && t && t.endTime > t.startTime && (c <= t.startTime || c >= t.endTime)) throw bad(`${title}: choose a time between check-in and check-out.`);
          if (halfDayAfter && absentAfter && t && t.endTime > t.startTime && absentAfter <= halfDayAfter) throw bad('Absent after: choose a time later than the half day.');
        }
        const m = tx[model] as typeof db.department, r = rid ? await m.update({ where: { id: rid }, data: b }) : await m.create({ data: b });
        await audit(req, { action: `${entity.toUpperCase()}_${rid ? 'UPDATED' : 'CREATED'}`, entity, entityId: r.id, detail: b }, tx);
        if (timing && model === 'department') await setTiming(tx, req, { department: r }, timing);
        return { id: r.id };
      });
    } catch (e) { if (isConflict(e)) throw conflict(`"${b.name}" already exists.`); throw e; }
  };
  org.post(`/${path}`, can('org.manage'), route((req) => save(req)));
  org.put(`/${path}/:id`, can('org.manage'), route((req) => save(req, id(req))));
}

// ---- Roles and permissions --------------------------------------------------
org.get('/roles', can('permissions.manage'), route(async () => ({
  roles: (await db.role.findMany({ include: { permissions: true, _count: { select: { users: { where: { status: 'ACTIVE' } } } } } })).map((r) => ({ key: r.key, name: r.name, description: r.description, users: r._count.users, permissions: r.permissions.map((p) => p.permissionKey) })),
  permissions: PERMISSIONS.map(({ adminDefault: _a, ...p }) => p),
})));
org.put('/roles/ADMIN', can('permissions.manage'), requireReauth, route(async (req) => {
  const { permissions } = body(req, z.object({ permissions: z.array(z.string()) }));
  const ok = new Set(PERMISSIONS.filter((p) => !p.superOnly).map((p) => p.key)), keys = [...new Set(permissions)];
  if (keys.some((k) => !ok.has(k))) throw bad('This permission is reserved for Super Administrators.');
  const old = (await db.rolePermission.findMany({ where: { roleKey: 'ADMIN' } })).map((p) => p.permissionKey);
  await db.$transaction(async (tx) => {
    await tx.rolePermission.deleteMany({ where: { roleKey: 'ADMIN' } });
    await tx.rolePermission.createMany({ data: keys.map((permissionKey) => ({ roleKey: 'ADMIN', permissionKey })) });
    await audit(req, { action: 'ROLE_PERMISSIONS_CHANGED', entity: 'Role', entityId: 'ADMIN', detail: { previous: old, current: keys } }, tx);
  });
}));

// ---- Shifts -----------------------------------------------------------------
const hm = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const zMaybe = z.preprocess((v) => (v === '' || v === undefined ? null : v), zClock.nullable());
const zRules = z.object({
  effectiveFrom: zDate, startTime: zTime, endTime: zTime, fridayStart: zMaybe, fridayEnd: zMaybe, graceMinutes: z.number().int().min(0).max(120), earlyLeaveMinutes: z.number().int().min(0).max(120),
  minWorkMinutes: z.number().int().min(0).max(1440), halfDayMinutes: z.number().int().min(0).max(1440), checkInOpensMinutes: z.number().int().min(0).max(360), checkOutClosesMinutes: z.number().int().min(15).max(480),
  workingDays: z.array(z.number().int().min(1).max(7)).min(1, 'Choose at least one working day').transform((d) => [...new Set(d)].sort()),
}).superRefine((v, c) => {
  const err = (path: string, message: string) => c.addIssue({ code: 'custom', path: [path], message });
  if (v.startTime === v.endTime) err('endTime', 'Start and end cannot be the same');
  if (!v.fridayStart !== !v.fridayEnd) err(v.fridayStart ? 'fridayEnd' : 'fridayStart', 'Enter both Friday times, or neither');
  else if (v.fridayStart && v.fridayStart === v.fridayEnd) err('fridayEnd', 'Start and end cannot be the same');
  const len = (hm(v.endTime) - hm(v.startTime) + 1440) % 1440;
  if (v.minWorkMinutes > len) err('minWorkMinutes', 'This is longer than the shift');
  if (v.halfDayMinutes > v.minWorkMinutes) err('halfDayMinutes', 'Must not be more than the minimum working time');
  if (v.effectiveFrom < localDate()) err('effectiveFrom', 'Changes cannot start in the past');
});
const zShift = z.object({ name: z.string().trim().min(2).max(60), type: z.enum(['MORNING', 'EVENING', 'NIGHT', 'RAMADAN', 'OTHER']) });
org.get('/shifts', can('shifts.manage', 'attendance.view'), route(async () => (await db.shift.findMany({ include: { versions: { orderBy: { effectiveFrom: 'desc' } } }, orderBy: { name: 'asc' } })).map((s) => ({
  id: s.id, name: s.name, type: s.type, active: s.active, versions: s.versions.map((v) => ({ ...v, effectiveFrom: fromDbDate(v.effectiveFrom) })),
}))));
org.post('/shifts', can('shifts.manage'), route(async (req) => {
  const s = body(req, zShift), r = body(req, zRules);
  try {
    const row = await db.shift.create({ data: { ...s, versions: { create: { ...r, effectiveFrom: toDbDate(r.effectiveFrom), createdById: req.auth!.user.id } } } });
    await audit(req, { action: 'SHIFT_CREATED', entity: 'Shift', entityId: row.id, detail: { ...s, ...r } });
    return { id: row.id };
  } catch (e) { if (isConflict(e)) throw conflict(`A shift named "${s.name}" already exists.`); throw e; }
}));
org.post('/shifts/:id/versions', can('shifts.manage'), route(async (req) => {
  const r = body(req, zRules), shiftId = id(req);
  if (!(await db.shift.findUnique({ where: { id: shiftId } }))) throw notFound('Shift');
  const { effectiveFrom, ...rules } = r, key = { shiftId, effectiveFrom: toDbDate(effectiveFrom) };
  // A version that has not started yet may be replaced; one already in force stays as it was.
  const same = await db.shiftVersion.findUnique({ where: { shiftId_effectiveFrom: key } });
  if (same && effectiveFrom <= localDate()) throw conflict('This shift already has rules starting today. Choose a later date.');
  await db.shiftVersion.upsert({ where: { shiftId_effectiveFrom: key }, create: { ...key, ...rules, createdById: req.auth!.user.id }, update: { ...rules, createdById: req.auth!.user.id } });
  await audit(req, { action: 'SHIFT_CHANGED', entity: 'Shift', entityId: shiftId, detail: r });
}));
/**
 * Only the grace period, for several shifts at once, from today or a later day. The other rules stay. Attendance keeps the rules it was
 * recorded with, so changing today's rules never turns somebody who already checked in into late or on time.
 */
org.post('/grace', can('shifts.manage'), route(async (req) => {
  const b = body(req, z.object({ from: zDate, shifts: z.array(z.object({ shiftId: uuid, graceMinutes: zGrace })).min(1, 'Nothing was changed').max(200) }));
  if (b.from < localDate()) throw bad('Changes cannot start in the past.');
  const from = toDbDate(b.from), createdById = req.auth!.user.id;
  await db.$transaction(async (tx) => {
    for (const { shiftId, graceMinutes } of b.shifts) {
      const s = await tx.shift.findUnique({ where: { id: shiftId }, include: { versions: { orderBy: { effectiveFrom: 'desc' } } } });
      if (!s) throw notFound('Shift');
      const base = s.versions.find((v) => v.effectiveFrom <= from);
      if (base && base.graceMinutes !== graceMinutes) {
        const { id: _, createdAt: __, ...rules } = base;
        if (+base.effectiveFrom === +from) await tx.shiftVersion.update({ where: { id: base.id }, data: { graceMinutes, createdById } });
        else await tx.shiftVersion.create({ data: { ...rules, effectiveFrom: from, graceMinutes, createdById } });
      }
      // Rules already planned for later would otherwise bring the old value back.
      await tx.shiftVersion.updateMany({ where: { shiftId, effectiveFrom: { gt: from } }, data: { graceMinutes } });
      await audit(req, { action: 'GRACE_CHANGED', entity: 'Shift', entityId: shiftId, detail: { shift: s.name, previous: base?.graceMinutes ?? null, current: graceMinutes, from: b.from } }, tx);
    }
  });
}));
/** Everybody with the grace period that applies today, and whether it is their own or that of the shift. */
org.get('/grace/people', can('shifts.manage'), route(async (req) => {
  const today = localDate(), [people, plan] = await Promise.all([
    db.employee.findMany({ where: { AND: [inScope(req.auth!), { attendanceExempt: false, user: { status: 'ACTIVE' } }] }, include: { department: true }, orderBy: { fullName: 'asc' } }), loadSchedule(today, today)]);
  return people.map((e) => { const s = plan({ ...e, graceMinutes: null }, today).shift; return { id: e.id, employeeCode: e.employeeCode, fullName: e.fullName, department: e.department?.name ?? null, startTime: s?.startTime ?? null, shiftGrace: s?.graceMinutes ?? null, graceMinutes: e.graceMinutes }; });
}));
/** Grace period of single people, from their next check-in. Empty: that of the shift again. */
org.put('/grace/people', can('shifts.manage'), route(async (req) => {
  const { people } = body(req, z.object({ people: z.array(z.object({ employeeId: uuid, graceMinutes: zGrace.nullable() })).min(1, 'Nothing was changed').max(500) }));
  const before = [] as { employeeCode: string; graceMinutes: number | null }[]; for (const p of people) before.push(await scopedEmployee(req, p.employeeId));
  await db.$transaction(async (tx) => {
    for (const [n, p] of people.entries()) {
      if (before[n].graceMinutes === p.graceMinutes) continue;
      await tx.employee.update({ where: { id: p.employeeId }, data: { graceMinutes: p.graceMinutes } });
      await audit(req, { action: 'GRACE_CHANGED', entity: 'Employee', entityId: p.employeeId, detail: { employeeCode: before[n].employeeCode, previous: before[n].graceMinutes ?? 'as the shift', current: p.graceMinutes ?? 'as the shift' } }, tx);
    }
  });
}));
org.put('/shifts/:id', can('shifts.manage'), route(async (req) => {
  const b = body(req, zShift.extend({ active: z.boolean() })), shiftId = id(req);
  if (!b.active && (await db.shiftAssignment.count({ where: { shiftId, cancelledAt: null, OR: [{ effectiveTo: null }, { effectiveTo: { gte: toDbDate(localDate()) } }] } }))) throw conflict('End this shift\'s current assignments before making it inactive.');
  await db.shift.update({ where: { id: shiftId }, data: b });
  await audit(req, { action: 'SHIFT_UPDATED', entity: 'Shift', entityId: shiftId, detail: b });
}));

org.get('/shift-assignments', can('shifts.manage'), route(async () => (await db.shiftAssignment.findMany({ where: { cancelledAt: null }, include: { shift: true, department: true, employee: true }, orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }] })).map((a) => ({
  id: a.id, shiftId: a.shiftId, shift: a.shift.name, scope: a.scope, kind: a.kind, target: a.employee ? `${a.employee.fullName} (${a.employee.employeeCode})` : a.department?.name ?? 'All staff', employeeId: a.employeeId, departmentId: a.departmentId,
  effectiveFrom: fromDbDate(a.effectiveFrom), effectiveTo: a.effectiveTo && fromDbDate(a.effectiveTo), note: a.note, current: fromDbDate(a.effectiveFrom) <= localDate() && (!a.effectiveTo || fromDbDate(a.effectiveTo) >= localDate()),
}))));
org.post('/shift-assignments', can('shifts.manage'), route(async (req) => {
  const b = body(req, z.object({ shiftId: uuid, scope: z.enum(['ALL', 'DEPARTMENT', 'EMPLOYEE']), kind: z.enum(['REGULAR', 'TEMPORARY']), departmentId: uuid.nullish(), employeeId: uuid.nullish(), effectiveFrom: zDate, effectiveTo: zDate.nullish(), note: z.string().trim().max(200).nullish() }).superRefine((v, c) => {
    const err = (path: string, message: string) => c.addIssue({ code: 'custom', path: [path], message });
    if (v.scope === 'DEPARTMENT' && !v.departmentId) err('departmentId', 'Choose a department');
    if (v.scope === 'EMPLOYEE' && !v.employeeId) err('employeeId', 'Choose an employee');
    if (v.effectiveFrom < localDate()) err('effectiveFrom', 'Schedules cannot start in the past');
    if (v.kind === 'TEMPORARY' && !v.effectiveTo) err('effectiveTo', 'A temporary schedule needs an end date');
    if (v.effectiveTo && v.effectiveTo < v.effectiveFrom) err('effectiveTo', 'End date must be after the start date');
  }));
  const shift = await db.shift.findUnique({ where: { id: b.shiftId }, include: { versions: { orderBy: { effectiveFrom: 'asc' }, take: 1 } } });
  if (!shift?.active) throw bad('Choose an active shift.');
  if (fromDbDate(shift.versions[0].effectiveFrom) > b.effectiveFrom) throw bad(`${shift.name} only starts on a later date than this schedule.`);
  if (b.scope === 'EMPLOYEE') await scopedEmployee(req, b.employeeId!);
  if (req.auth!.departments !== 'ALL' && (b.scope === 'ALL' || (b.scope === 'DEPARTMENT' && !req.auth!.departments.includes(b.departmentId!)))) throw bad('You can only schedule departments you are authorized for.');
  const a = await db.shiftAssignment.create({ data: { ...b, departmentId: b.scope === 'DEPARTMENT' ? b.departmentId : null, employeeId: b.scope === 'EMPLOYEE' ? b.employeeId : null, effectiveFrom: toDbDate(b.effectiveFrom), effectiveTo: b.effectiveTo ? toDbDate(b.effectiveTo) : null, createdById: req.auth!.user.id, createdAt: now() } });
  await audit(req, { action: 'SHIFT_ASSIGNED', entity: 'ShiftAssignment', entityId: a.id, detail: { ...b, shift: shift.name } });
  return { id: a.id };
}));
org.post('/shift-assignments/:id/end', can('shifts.manage'), route(async (req) => {
  const a = await db.shiftAssignment.findUnique({ where: { id: id(req) }, include: { employee: true } }), today = localDate();
  if (!a || a.cancelledAt) throw notFound('Schedule');
  const target = a.departmentId ?? a.employee?.departmentId;
  if (req.auth!.departments !== 'ALL' && !req.auth!.departments.includes(target ?? '')) throw notFound('Schedule');
  if (a.effectiveTo && fromDbDate(a.effectiveTo) < today) throw conflict('This schedule has already ended.');
  // Days already worked keep this schedule; it stops applying from today.
  await db.shiftAssignment.update({ where: { id: a.id }, data: fromDbDate(a.effectiveFrom) < today ? { effectiveTo: toDbDate(addDays(today, -1)) } : { cancelledAt: now() } });
  await audit(req, { action: 'SHIFT_ASSIGNMENT_ENDED', entity: 'ShiftAssignment', entityId: a.id });
}));

// ---- Holidays ---------------------------------------------------------------
org.get('/holidays', route(async (req) => {
  const { year } = query(req, z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() }));
  return (await db.holiday.findMany({ where: year ? { startDate: { lte: toDbDate(`${year}-12-31`) }, endDate: { gte: toDbDate(`${year}-01-01`) } } : {}, include: { department: true }, orderBy: { startDate: 'asc' } })).map((h) => ({ id: h.id, name: h.name, startDate: fromDbDate(h.startDate), endDate: fromDbDate(h.endDate), departmentId: h.departmentId, department: h.department?.name ?? null }));
}));
org.post('/holidays', can('holidays.manage'), route(async (req) => {
  const b = body(req, z.object({ name: z.string().trim().min(2).max(100), startDate: zDate, endDate: zDate, departmentId: uuid.nullish() }).refine((v) => v.endDate >= v.startDate, { path: ['endDate'], message: 'End date must be after the start date' }).refine((v) => addDays(v.startDate, 120) >= v.endDate, { path: ['endDate'], message: 'A holiday can be at most 120 days' }));
  if (req.auth!.departments !== 'ALL' && !req.auth!.departments.includes(b.departmentId ?? '')) throw bad('Choose a department you are authorized for.');
  return db.$transaction(async (tx) => {
    const h = await tx.holiday.create({ data: { ...b, startDate: toDbDate(b.startDate), endDate: toDbDate(b.endDate) } });
    const changed = await reclassifyAbsences(tx, { date: { gte: h.startDate, lte: h.endDate }, employee: b.departmentId ? { departmentId: b.departmentId } : {} }, 'HOLIDAY', b.name, 'HOLIDAY_APPLIED', req.auth!.user.id, `Holiday added: ${b.name}`);
    await audit(req, { action: 'HOLIDAY_CREATED', entity: 'Holiday', entityId: h.id, detail: { ...b, absencesChanged: changed } }, tx);
    return { id: h.id, absencesChanged: changed };
  }, { timeout: 60_000 });
}));
org.delete('/holidays/:id', can('holidays.manage'), route(async (req) => {
  const h = await db.holiday.findUnique({ where: { id: id(req) } });
  if (!h || (req.auth!.departments !== 'ALL' && !req.auth!.departments.includes(h.departmentId ?? ''))) throw notFound('Holiday');
  if (fromDbDate(h.startDate) <= localDate()) throw conflict('A holiday that has started is part of the attendance history and cannot be removed.');
  await db.holiday.delete({ where: { id: h.id } });
  await audit(req, { action: 'HOLIDAY_REMOVED', entity: 'Holiday', entityId: h.id, detail: { name: h.name, startDate: fromDbDate(h.startDate) } });
}));
