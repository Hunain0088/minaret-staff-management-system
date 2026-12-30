import { Router } from 'express';
import { z } from 'zod';
import { db, isConflict, lock, type Prisma, type Tx } from '../db.js';
import type { Employee, LeaveType } from '../generated/prisma/client.js';
import { audit, notify, notifyAdmins } from '../lib/audit.js';
import { reclassifyAbsences } from '../lib/attendance.js';
import { addDays, dateRange, formatIsoDate, fromDbDate, localDate, now, toDbDate } from '../lib/clock.js';
import { bad, conflict, forbidden, notFound } from '../lib/errors.js';
import { sendTable, type Column } from '../lib/export.js';
import { needFeature } from '../lib/features.js';
import { loadSchedule } from '../lib/schedule.js';
import { body, can, filesOnlyForAdmins, id, inScope, query, requireUser, route, scopedEmployee, uuid, zDate, zReason } from '../middleware/http.js';

/** After a change of the joining date: allocations in proportion follow, except those set by hand and those where more is already used. */
export async function joiningChanged(tx: Tx, e: Member, joined: Date) {
  const year = Number(localDate().slice(0, 4));
  for (const x of await tx.leaveBalance.findMany({ where: { employeeId: e.id, year: { gte: year } }, include: { leaveType: true } })) {
    const r = await ruleFor(tx, x.leaveType, e.departmentId), due = dueDays(r.days, r.prorated, joined, x.year);
    if (r.prorated && x.allocated === dueDays(r.days, true, e.joiningDate, x.year) && x.used <= due) await tx.leaveBalance.update({ where: { id: x.id }, data: { allocated: due } });
  }
}

export const leaves = Router();
leaves.use(requireUser);

/** Working days in the range; weekly offs and holidays are not charged against the balance. */
async function countDays(e: Employee, from: string, to: string, tx: Tx = db) {
  const plan = await loadSchedule(from, to, tx);
  return dateRange(from, to).filter((d) => ['WORKING', 'ON_LEAVE', 'UNASSIGNED'].includes(plan(e, d).kind)).length;
}
type Member = Pick<Employee, 'id' | 'departmentId' | 'joiningDate'>;
/** Days for one person and year. In proportion: one twelfth for each month from the month of joining to December. */
export function dueDays(days: number, prorated: boolean, joined: Date, year: number) {
  const y = joined.getUTCFullYear();
  return !prorated || y < year ? days : y > year ? 0 : Math.round((days * (12 - joined.getUTCMonth())) / 12);
}
/** What a department gets of a leave type: its own rule, or else the general one. */
async function ruleFor(tx: Tx, type: LeaveType, departmentId: string | null) {
  const r = departmentId ? await tx.leaveRule.findUnique({ where: { leaveTypeId_departmentId: { leaveTypeId: type.id, departmentId } } }) : null;
  return { days: r?.days ?? type.defaultDays, prorated: r?.prorated ?? type.prorated, allowed: type.active && (r?.allowed ?? true) };
}
async function balance(tx: Tx, e: Member, type: LeaveType, year: number) {
  const key = { employeeId: e.id, leaveTypeId: type.id, year }, found = await tx.leaveBalance.findUnique({ where: { employeeId_leaveTypeId_year: key } });
  if (found) return found;
  const r = await ruleFor(tx, type, e.departmentId);
  return tx.leaveBalance.upsert({ where: { employeeId_leaveTypeId_year: key }, create: { ...key, allocated: dueDays(r.days, r.prorated, e.joiningDate, year) }, update: {} });
}
async function balances(e: Member, year: number) {
  const employeeId = e.id, [types, rows, pending, rules] = await Promise.all([
    db.leaveType.findMany({ where: { active: true }, orderBy: { name: 'asc' } }),
    db.leaveBalance.findMany({ where: { employeeId, year } }),
    db.leaveRequest.groupBy({ by: ['leaveTypeId'], where: { employeeId, status: 'PENDING', startDate: { gte: toDbDate(`${year}-01-01`), lte: toDbDate(`${year}-12-31`) } }, _sum: { days: true } }),
    db.leaveRule.findMany({ where: { departmentId: e.departmentId ?? undefined, ...(e.departmentId ? {} : { id: '00000000-0000-0000-0000-000000000000' }) } }),
  ]);
  // A type that this department does not have disappears, unless something was already used or is waiting.
  return types.filter((t) => rules.find((r) => r.leaveTypeId === t.id)?.allowed !== false || rows.some((r) => r.leaveTypeId === t.id && r.used) || pending.some((p) => p.leaveTypeId === t.id)).map((t) => {
    const b = rows.find((r) => r.leaveTypeId === t.id), rule = rules.find((r) => r.leaveTypeId === t.id), allocated = b?.allocated ?? dueDays(rule?.days ?? t.defaultDays, rule?.prorated ?? t.prorated, e.joiningDate, year), used = b?.used ?? 0;
    return { leaveTypeId: t.id, name: t.name, allowed: rule?.allowed ?? true, tracksBalance: t.tracksBalance, allocated, used, pending: pending.find((p) => p.leaveTypeId === t.id)?._sum.days ?? 0, remaining: t.tracksBalance ? allocated - used : null };
  });
}
const view = (l: any) => ({
  id: l.id, leaveType: l.leaveType.name, leaveTypeId: l.leaveTypeId, startDate: fromDbDate(l.startDate), endDate: fromDbDate(l.endDate), days: l.days, reason: l.reason, status: l.status, decisionReason: l.decisionReason, decidedAt: l.decidedAt, createdAt: l.createdAt,
  ...(l.employee ? { employeeId: l.employeeId, employeeCode: l.employee.employeeCode, fullName: l.employee.fullName, departmentId: l.employee.departmentId, department: l.employee.department?.name ?? null } : {}),
});
const zYear = z.object({ year: z.coerce.number().int().min(2000).max(2100).default(() => Number(localDate().slice(0, 4))) });

leaves.get('/types', route(() => db.leaveType.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true, tracksBalance: true, defaultDays: true, prorated: true, active: true } })));
/** This year's allocations follow a change of the days, except those set by hand for one person. Returns how many keep the old number because more is already used. */
async function follow(tx: Tx, leaveTypeId: string, year: number, employee: Prisma.EmployeeWhereInput, was: { days: number; prorated: boolean }, now: { days: number; prorated: boolean }) {
  let kept = 0;
  if (was.days === now.days && was.prorated === now.prorated) return kept;
  for (const x of await tx.leaveBalance.findMany({ where: { leaveTypeId, year, employee }, include: { employee: { select: { joiningDate: true } } } })) {
    const old = dueDays(was.days, was.prorated, x.employee.joiningDate, year), due = dueDays(now.days, now.prorated, x.employee.joiningDate, year);
    if (x.allocated !== old || old === due) continue;
    if (x.used > due) kept++; else await tx.leaveBalance.update({ where: { id: x.id }, data: { allocated: due } });
  }
  return kept;
}
const saveType = (rid: boolean) => route(async (req) => {
  const b = body(req, z.object({ name: z.string().trim().min(2).max(60), tracksBalance: z.boolean(), defaultDays: z.number().int().min(0).max(365), prorated: z.boolean().optional(), active: z.boolean().default(true) }));
  try {
    const t = await db.$transaction(async (tx) => {
      const old = rid ? await tx.leaveType.findUnique({ where: { id: id(req) }, include: { rules: true } }) : null; if (rid && !old) throw notFound('Leave type');
      const row = old ? await tx.leaveType.update({ where: { id: old.id }, data: b }) : await tx.leaveType.create({ data: b });
      // Departments with days of their own do not follow the general ones.
      if (old) await follow(tx, old.id, Number(localDate().slice(0, 4)), { OR: [{ departmentId: null }, { departmentId: { notIn: old.rules.map((r) => r.departmentId) } }] }, { days: old.defaultDays, prorated: old.prorated }, { days: row.defaultDays, prorated: row.prorated });
      return row;
    });
    await audit(req, { action: rid ? 'LEAVE_TYPE_UPDATED' : 'LEAVE_TYPE_CREATED', entity: 'LeaveType', entityId: t.id, detail: b });
    return { id: t.id };
  } catch (e) { if (isConflict(e)) throw conflict(`"${b.name}" already exists.`); throw e; }
});
leaves.post('/types', can('leaves.allocate'), saveType(false));
leaves.put('/types/:id', can('leaves.allocate'), saveType(true));

/** Every department with its own days for each leave type. */
leaves.get('/rules', can('leaves.allocate'), route(async (req) => {
  const see = req.auth!.departments, [types, departments, rules] = await Promise.all([db.leaveType.findMany({ where: { active: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, tracksBalance: true, defaultDays: true, prorated: true } }), db.department.findMany({ where: { active: true, id: see === 'ALL' ? undefined : { in: see } }, orderBy: { name: 'asc' }, select: { id: true, name: true } }), db.leaveRule.findMany()]);
  return { types, departments, rules: rules.map(({ leaveTypeId, departmentId, days, allowed, prorated }) => ({ leaveTypeId, departmentId, days, allowed, prorated })) };
}));
leaves.put('/rules/:id', can('leaves.allocate'), route(async (req) => {
  const departmentId = id(req), { rules } = body(req, z.object({ rules: z.array(z.object({ leaveTypeId: uuid, days: z.number().int().min(0).max(365).nullable(), allowed: z.boolean(), prorated: z.boolean().default(false) })).max(100) }));
  const dep = await db.department.findUnique({ where: { id: departmentId } }), see = req.auth!.departments;
  if (!dep || (see !== 'ALL' && !see.includes(departmentId))) throw notFound('Department');
  const year = Number(localDate().slice(0, 4)); let kept = 0;
  await db.$transaction(async (tx) => {
    for (const r of rules) {
      const type = await tx.leaveType.findUnique({ where: { id: r.leaveTypeId } }); if (!type) throw notFound('Leave type');
      const before = await ruleFor(tx, type, departmentId), after = r.days ?? type.defaultDays, key = { leaveTypeId: type.id, departmentId }, set = { days: r.days, allowed: r.allowed, prorated: r.prorated };
      if (r.days === null && r.allowed && r.prorated === type.prorated) await tx.leaveRule.deleteMany({ where: key }); else await tx.leaveRule.upsert({ where: { leaveTypeId_departmentId: key }, create: { ...key, ...set }, update: set });
      // This year's allocations follow, except those set by hand for one person and those where more is already used.
      kept += await follow(tx, type.id, year, { departmentId }, before, { days: after, prorated: r.prorated });
    }
    await audit(req, { action: 'LEAVE_RULES_CHANGED', entity: 'Department', entityId: departmentId, detail: { department: dep.name, rules } }, tx);
  });
  return { kept };
}));

leaves.get('/mine', route(async (req) => {
  const { year } = query(req, zYear), employeeId = req.auth!.employee.id;
  const rows = await db.leaveRequest.findMany({ where: { employeeId }, include: { leaveType: true }, orderBy: { startDate: 'desc' } });
  return { year, balances: await balances(req.auth!.employee, year), requests: rows.map(view) };
}));
const zLeave = z.object({ leaveTypeId: uuid, startDate: zDate, endDate: zDate, reason: zReason }).superRefine((v, c) => {
  const err = (path: string, message: string) => c.addIssue({ code: 'custom', path: [path], message });
  if (v.endDate < v.startDate) err('endDate', 'End date must be on or after the start date');
  if (v.startDate.slice(0, 4) !== v.endDate.slice(0, 4)) err('endDate', 'Submit separate requests for each calendar year');
  if (v.startDate < addDays(localDate(), -30)) err('startDate', 'Leave cannot start more than 30 days ago');
  if (v.startDate > addDays(localDate(), 366)) err('startDate', 'This date is too far ahead');
});
leaves.post('/preview', route(async (req) => { const b = body(req, z.object({ startDate: zDate, endDate: zDate }).refine((v) => v.endDate >= v.startDate && addDays(v.startDate, 366) >= v.endDate, { path: ['endDate'], message: 'Check the dates' })); return { days: await countDays(req.auth!.employee, b.startDate, b.endDate) }; }));
leaves.post('/', route(async (req) => {
  const b = body(req, zLeave), { employee, user } = req.auth!;
  const type = await db.leaveType.findUnique({ where: { id: b.leaveTypeId } });
  if (!type?.active) throw bad('Choose a leave type.');
  if (!(await ruleFor(db, type, employee.departmentId)).allowed) throw bad(`${type.name} is not available for your department.`);
  const row = await db.$transaction(async (tx) => {
    await lock(tx, `leave:${employee.id}`);
    const days = await countDays(employee, b.startDate, b.endDate, tx);
    if (!days) throw bad('These dates contain no working days.');
    if (type.tracksBalance) {
      const bal = await balance(tx, employee, type, Number(b.startDate.slice(0, 4)));
      if (bal.allocated - bal.used < days) throw bad(`Only ${bal.allocated - bal.used} days of ${type.name} remain; this request needs ${days}.`);
    }
    return tx.leaveRequest.create({ data: { ...b, startDate: toDbDate(b.startDate), endDate: toDbDate(b.endDate), employeeId: employee.id, days, createdAt: now() }, include: { leaveType: true } });
  }).catch((e) => { if (isConflict(e)) throw conflict('You already have a leave request covering some of these dates.'); throw e; });
  await notifyAdmins('leaves.review', { type: 'LEAVE_REQUEST', title: 'Leave request', body: `${employee.fullName} asked for ${row.days} day(s) of ${type.name} from ${formatIsoDate(b.startDate)}.`, link: '/admin/leaves' }, employee.departmentId, user.id);
  return view(row);
}));
leaves.post('/:id/cancel', route(async (req) => {
  await db.$transaction(async (tx) => {
    await lock(tx, `leave:${req.auth!.employee.id}`);
    const l = await tx.leaveRequest.findFirst({ where: { id: id(req), employeeId: req.auth!.employee.id }, include: { leaveType: true } });
    if (!l) throw notFound('Leave request');
    const future = l.status === 'APPROVED' && fromDbDate(l.startDate) > localDate();
    if (l.status !== 'PENDING' && !future) throw conflict('This request can no longer be cancelled.');
    await tx.leaveRequest.update({ where: { id: l.id }, data: { status: 'CANCELLED' } });
    if (future && l.leaveType.tracksBalance) await tx.leaveBalance.updateMany({ where: { employeeId: l.employeeId, leaveTypeId: l.leaveTypeId, year: l.startDate.getUTCFullYear() }, data: { used: { decrement: l.days } } });
    await audit(req, { action: 'LEAVE_CANCELLED', entity: 'LeaveRequest', entityId: l.id, detail: { previousStatus: l.status } }, tx);
  });
}));

leaves.get('/', can('leaves.view', 'leaves.review'), route(async (req) => {
  const q = query(req, z.object({ status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']).optional() }));
  return (await db.leaveRequest.findMany({ where: { status: q.status, employee: inScope(req.auth!) }, include: { leaveType: true, employee: { include: { department: true } } }, orderBy: { createdAt: 'desc' }, take: 1000 })).map(view);
}));
/** Every active person with the leave of one year. Read in a few queries, however many people there are. */
async function everyone(where: Prisma.EmployeeWhereInput, year: number) {
  const today = localDate(), span = { gte: toDbDate(`${year}-01-01`), lte: toDbDate(`${year}-12-31`) };
  const people = await db.employee.findMany({ where: { AND: [where, { attendanceExempt: false, user: { status: 'ACTIVE' } }] }, include: { department: true, designation: true }, orderBy: { fullName: 'asc' } }), ids = { in: people.map((e) => e.id) };
  const [types, rows, requests, rules, away] = await Promise.all([
    db.leaveType.findMany({ orderBy: { name: 'asc' } }), db.leaveBalance.findMany({ where: { employeeId: ids, year } }),
    db.leaveRequest.groupBy({ by: ['employeeId', 'leaveTypeId', 'status'], where: { employeeId: ids, status: { in: ['PENDING', 'APPROVED'] }, startDate: span }, _sum: { days: true } }), db.leaveRule.findMany(),
    db.leaveRequest.findMany({ where: { employeeId: ids, status: 'APPROVED', startDate: { lte: toDbDate(today) }, endDate: { gte: toDbDate(today) } }, include: { leaveType: true } }),
  ]);
  const list = people.map((e) => {
    const off = away.find((l) => l.employeeId === e.id);
    return { id: e.id, employeeId: e.id, employeeCode: e.employeeCode, fullName: e.fullName, departmentId: e.departmentId, department: e.department?.name ?? null, designation: e.designation?.name ?? null, joiningDate: fromDbDate(e.joiningDate),
      onLeave: off ? { type: off.leaveType.name, until: fromDbDate(off.endDate) } : null,
      leave: Object.fromEntries(types.map((t) => {
        const b = rows.find((r) => r.employeeId === e.id && r.leaveTypeId === t.id), rule = rules.find((r) => r.departmentId === e.departmentId && r.leaveTypeId === t.id), sum = (status: string) => requests.find((r) => r.employeeId === e.id && r.leaveTypeId === t.id && r.status === status)?._sum.days ?? 0;
        const has = t.active && (rule?.allowed ?? true), used = t.tracksBalance ? b?.used ?? 0 : sum('APPROVED'), allocated = t.tracksBalance ? b?.allocated ?? (has ? dueDays(rule?.days ?? t.defaultDays, rule?.prorated ?? t.prorated, e.joiningDate, year) : 0) : null;
        return [t.id, { has, allocated, used, pending: sum('PENDING'), remaining: allocated === null ? null : allocated - used }];
      })) };
  });
  // A type that nobody has any days of, and nobody uses, would only be a column of zeros.
  return { year, people: list, types: types.filter((t) => list.some((p) => { const l = p.leave[t.id]; return l.allocated || l.used || l.pending; })).map((t) => ({ id: t.id, name: t.name, tracksBalance: t.tracksBalance })) };
}
leaves.get('/people', can('leaves.view', 'leaves.allocate'), needFeature('leave-people'), route(async (req) => everyone(inScope(req.auth!), query(req, zYear).year)));
leaves.get('/people/export', can('leaves.view', 'leaves.allocate'), needFeature('leave-people'), route(async (req, res) => {
  filesOnlyForAdmins(req);
  const { year, people, types } = await everyone(inScope(req.auth!), query(req, zYear).year), n = (key: string, label: string): Column => ({ key, label, type: 'number' });
  await audit(req, { action: 'REPORT_EXPORTED', entity: 'Report', entityId: 'leave-people', detail: { year, rows: people.length } });
  await sendTable(res, 'xlsx', { title: `Leave of each person ${year}`, subtitle: `${people.length} people`, generatedBy: req.auth!.employee.fullName,
    columns: [{ key: 'employeeCode', label: 'Employee ID' }, { key: 'fullName', label: 'Name', width: 1.8 }, { key: 'department', label: 'Department', width: 1.4 }, ...types.flatMap((t) => (t.tracksBalance ? [n(`${t.id}a`, `${t.name}: total`), n(`${t.id}u`, `${t.name}: used`), n(`${t.id}p`, `${t.name}: waiting`), n(`${t.id}r`, `${t.name}: left`)] : [n(`${t.id}u`, `${t.name}: used`), n(`${t.id}p`, `${t.name}: waiting`)]))],
    rows: people.map((p) => ({ employeeCode: p.employeeCode, fullName: p.fullName, department: p.department ?? '', ...Object.fromEntries(types.flatMap((t) => { const l = p.leave[t.id]; return [[`${t.id}a`, l.allocated], [`${t.id}u`, l.used], [`${t.id}p`, l.pending], [`${t.id}r`, l.remaining]]; })) })) });
}));
leaves.post('/:id/decision', can('leaves.review'), route(async (req) => {
  const b = body(req, z.object({ approve: z.boolean(), reason: z.string().trim().max(1000).optional() }).refine((v) => v.approve || (v.reason ?? '').length >= 5, { path: ['reason'], message: 'Give a reason for rejecting' }));
  const l = await db.leaveRequest.findFirst({ where: { id: id(req), employee: inScope(req.auth!) }, include: { employee: true, leaveType: true } });
  if (!l) throw notFound('Leave request');
  if (l.employeeId === req.auth!.employee.id) throw forbidden('You cannot decide your own request. Another administrator must do it.', 'SELF_APPROVAL');
  const from = fromDbDate(l.startDate), to = fromDbDate(l.endDate);
  await db.$transaction(async (tx) => {
    await lock(tx, `leave:${l.employeeId}`);
    const days = b.approve ? await countDays(l.employee, from, to, tx) : l.days;
    const { count } = await tx.leaveRequest.updateMany({ where: { id: l.id, status: 'PENDING' }, data: { status: b.approve ? 'APPROVED' : 'REJECTED', days, decidedById: req.auth!.user.id, decidedAt: now(), decisionReason: b.reason } });
    if (!count) throw conflict('This request was already decided.');
    if (b.approve) {
      if (l.leaveType.tracksBalance) {
        const bal = await balance(tx, l.employee, l.leaveType, Number(from.slice(0, 4)));
        if (bal.allocated - bal.used < days) throw conflict(`Only ${bal.allocated - bal.used} days of ${l.leaveType.name} remain; this request needs ${days}.`);
        await tx.leaveBalance.update({ where: { id: bal.id }, data: { used: { increment: days } } });
      }
      await reclassifyAbsences(tx, { employeeId: l.employeeId, date: { gte: l.startDate, lte: l.endDate } }, 'ON_LEAVE', l.leaveType.name, 'LEAVE_APPLIED', req.auth!.user.id, `Leave approved: ${l.leaveType.name}`);
    }
    await audit(req, { action: b.approve ? 'LEAVE_APPROVED' : 'LEAVE_REJECTED', entity: 'LeaveRequest', entityId: l.id, reason: b.reason, detail: { employee: l.employee.employeeCode, type: l.leaveType.name, from, to, days } }, tx);
    await notify(l.employee.userId, { type: 'LEAVE_DECISION', title: `Leave ${b.approve ? 'approved' : 'rejected'}`, body: `${l.leaveType.name}, ${formatIsoDate(from)} to ${formatIsoDate(to)}${b.reason ? `: ${b.reason}` : ''}`, link: '/me/leave' }, tx);
  });
}));
leaves.get('/balances/:id', can('leaves.view', 'leaves.allocate'), route(async (req) => { const e = await scopedEmployee(req, id(req)); return balances(e, query(req, zYear).year); }));
leaves.put('/balances/:id', can('leaves.allocate'), route(async (req) => {
  const b = body(req, z.object({ leaveTypeId: uuid, year: z.number().int().min(2000).max(2100), allocated: z.number().int().min(0).max(365), reason: zReason })), e = await scopedEmployee(req, id(req));
  if (e.id === req.auth!.employee.id) throw forbidden('You cannot change your own allocation.', 'SELF_APPROVAL');
  const type = await db.leaveType.findUnique({ where: { id: b.leaveTypeId } });
  if (!type) throw notFound('Leave type');
  const old = await balance(db, e, type, b.year);
  if (b.allocated < old.used) throw bad(`${old.used} days are already used.`);
  await db.leaveBalance.update({ where: { id: old.id }, data: { allocated: b.allocated } });
  await audit(req, { action: 'LEAVE_ALLOCATION_CHANGED', entity: 'LeaveBalance', entityId: old.id, reason: b.reason, detail: { employee: e.employeeCode, type: type.name, year: b.year, previous: old.allocated, current: b.allocated } });
}));
