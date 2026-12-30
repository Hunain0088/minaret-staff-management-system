import { DEVELOPER, featuresOf } from '../lib/features.js';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { db, Prisma } from '../db.js';
import { audit } from '../lib/audit.js';
import { dayBoard, fromStart, isLate, lateAbsences, payMonth, payPeriod } from '../lib/attendance.js';
import { getSettings } from '../lib/settings.js';
import { addDays, clockHealth, dateRange, formatIsoDate, fromDbDate, localDate, localInstant, now, toDbDate } from '../lib/clock.js';
import { bad, forbidden, notFound } from '../lib/errors.js';
import { sendTable, type Column, type Register } from '../lib/export.js';
import { SUPER } from '../lib/permissions.js';
import { can, inScope, query, requireUser, route, scopedEmployee, uuid, zDate, filesOnlyForAdmins } from '../middleware/http.js';
import { summarize, zStatus } from './attendance.js';
import { backupSummary } from './backup.js';

const C: Record<string, Column> = {
  date: { key: 'date', label: 'Date', type: 'date' }, code: { key: 'employeeCode', label: 'Employee ID' }, name: { key: 'fullName', label: 'Name', width: 1.8 }, dep: { key: 'department', label: 'Department', width: 1.4 },
  shift: { key: 'shift', label: 'Shift', width: 1.2 }, in: { key: 'checkInAt', label: 'Check in', type: 'time' }, out: { key: 'checkOutAt', label: 'Check out', type: 'time' }, worked: { key: 'workedMinutes', label: 'Worked', type: 'minutes' },
  over: { key: 'overtimeMinutes', label: 'Overtime', type: 'minutes' }, late: { key: 'lateMinutes', label: 'Late by', type: 'minutes' }, early: { key: 'earlyMinutes', label: 'Left early by', type: 'minutes' }, status: { key: 'status', label: 'Status', type: 'enum' }, note: { key: 'note', label: 'Note', width: 1.3 },
};
const n = (key: string, label: string): Column => ({ key, label, type: 'number', width: 0.8 });
const SUMMARY = [n('present', 'Present'), n('late', 'Late'), n('early', 'Left early'), n('half', 'Half day'), n('missing', 'No check-out'), n('absent', 'Absent'), n('byLate', 'Absent for late'), n('absentAll', 'Total absent'), n('leave', 'Leave'), { ...C.worked, label: 'Hours worked' }, C.over, { key: 'rate', label: 'Attendance' }];
const zFilter = z.object({ from: zDate, to: zDate, departmentId: uuid.optional(), employeeId: uuid.optional(), status: zStatus.optional(), q: z.string().max(80).optional(), format: z.enum(['json', 'csv', 'xlsx', 'pdf']).default('json') })
  .refine((v) => v.from <= v.to, { path: ['to'], message: 'End date must be on or after the start date' }).refine((v) => addDays(v.from, 400) >= v.to, { path: ['to'], message: 'Choose at most 400 days' });
type Filter = z.infer<typeof zFilter>;
type Result = { columns: Column[]; rows: Record<string, any>[]; register?: Register; title?: string };

const who = (req: Request, f: Filter): Prisma.EmployeeWhereInput => ({ AND: [inScope(req.auth!), { departmentId: f.departmentId, id: f.employeeId }, f.q ? { OR: [{ fullName: { contains: f.q, mode: 'insensitive' } }, { employeeCode: { contains: f.q, mode: 'insensitive' } }] } : {}] });
const range = (f: Filter) => ({ gte: toDbDate(f.from), lte: toDbDate(f.to) });
const person = (e: any) => ({ employeeCode: e.employeeCode, fullName: e.fullName, department: e.department?.name ?? '' });
async function records(req: Request, f: Filter, where: Prisma.AttendanceRecordWhereInput = {}) {
  const rows = await db.attendanceRecord.findMany({ where: { AND: [{ date: range(f), status: f.status, employee: who(req, f) }, where] }, include: { employee: { include: { department: true } } }, orderBy: [{ date: 'asc' }, { employee: { fullName: 'asc' } }] });
  return rows.map((r) => ({ ...person(r.employee), employeeId: r.employeeId, date: fromDbDate(r.date), shift: (r.shiftSnapshot as any)?.shiftName ?? '', checkInAt: r.checkInAt, checkOutAt: r.checkOutAt, workedMinutes: r.workedMinutes, overtimeMinutes: r.overtimeMinutes, lateMinutes: r.lateMinutes, earlyMinutes: r.earlyMinutes, status: r.status, note: r.note ?? '' }));
}
type Rec = Awaited<ReturnType<typeof records>>[number];
async function totals(all: Rec[]) {
  const { latesPerAbsent, payrollStartDay, startDate } = (await getSettings()).attendance, rows = fromStart(all, startDate), byLate = lateAbsences(rows, latesPerAbsent, payrollStartDay);
  const { counts: c, workedMinutes, overtimeMinutes, lateDays } = summarize(rows as never);
  const attended = c.PRESENT + c.LATE + c.EARLY_DEPARTURE + c.HALF_DAY + c.MISSING_CHECKOUT, expected = attended + c.ABSENT;
  return { present: attended, late: lateDays, early: rows.filter((r) => r.earlyMinutes > 0).length, half: c.HALF_DAY, missing: c.MISSING_CHECKOUT, absent: c.ABSENT, byLate, absentAll: c.ABSENT + byLate, leave: c.ON_LEAVE, workedMinutes, overtimeMinutes, rate: expected ? `${Math.round((attended / expected) * 100)}%` : '' };
}
const group = <T,>(rows: T[], key: (r: T) => string) => { const m = new Map<string, T[]>(); for (const r of rows) m.set(key(r), [...(m.get(key(r)) ?? []), r]); return [...m]; };
const perEmployee = async (rows: Rec[]) => (await Promise.all(group(rows, (r) => r.employeeId).map(async ([, l]) => ({ ...person({ ...l[0], department: { name: l[0].department } }), ...(await totals(l)) })))).sort((a, b) => a.fullName.localeCompare(b.fullName));

interface Def { title: string; permission?: string; feature?: string; description: string; run: (req: Request, f: Filter) => Promise<Result> }
const detail = [C.date, C.code, C.name, C.dep, C.shift, C.in, C.out, C.worked, C.over, C.status];
/** Letters of the day-by-day sheet, with their meaning and colour. */
const MARKS: [string, string, string][] = [['P', 'present', 'FFDDF3E4'], ['L', 'late', 'FFFFEBC2'], ['E', 'left early', 'FFFFF6DD'], ['H', 'half day', 'FFFFD9B0'], ['M', 'no check-out', 'FFE3E8FA'], ['A', 'absent', 'FFF8CFCF'], ['LV', 'leave', 'FFE6DAF5'], ['UL', 'unpaid leave', 'FFD9C2F0'], ['HD', 'holiday', 'FFE9ECEF'], ['O', 'weekly off', 'FFE9ECEF']];
const MARK: Record<string, string> = { PRESENT: 'P', LATE: 'L', EARLY_DEPARTURE: 'E', HALF_DAY: 'H', MISSING_CHECKOUT: 'M', ABSENT: 'A', ON_LEAVE: 'LV', HOLIDAY: 'HD', WEEKLY_OFF: 'O' };
/** What the office needs to work out the salaries of one period: everybody on the list, also without a single record. */
async function payroll(req: Request, all: Filter): Promise<Result> {
  const f = { ...all, status: undefined }, rows = await records(req, f), by = new Map(group(fromStart(rows, (await getSettings()).attendance.startDate), (r) => r.employeeId)), days = dateRange(f.from, f.to);
  const staff = (await db.employee.findMany({ where: { AND: [who(req, f), { joiningDate: { lte: toDbDate(f.to) } }] }, include: { department: true, designation: true, user: { select: { status: true } } }, orderBy: { fullName: 'asc' } })).filter((e) => rows.some((r) => r.employeeId === e.id) || (!e.attendanceExempt && e.user.status !== 'ARCHIVED'));
  const free = await db.leaveRequest.findMany({ where: { status: 'APPROVED', startDate: { lte: toDbDate(f.to) }, endDate: { gte: toDbDate(f.from) }, leaveType: { name: { startsWith: 'Unpaid', mode: 'insensitive' } }, employeeId: { in: staff.map((e) => e.id) } } });
  const unpaidOn = (id: string, d: string) => free.some((l) => l.employeeId === id && fromDbDate(l.startDate) <= d && d <= fromDbDate(l.endDate));
  const list = await Promise.all(staff.map(async (e) => {
    const l = by.get(e.id) ?? [], t = await totals(l), unpaid = l.filter((r) => r.status === 'ON_LEAVE' && unpaidOn(e.id, r.date)).length, at = new Map(l.map((r) => [r.date, r]));
    const mark = (d: string) => { const r = at.get(d); return !r ? '' : r.status === 'ON_LEAVE' && unpaidOn(e.id, d) ? 'UL' : isLate(r) && r.status !== 'MISSING_CHECKOUT' ? 'L' : MARK[r.status]; };
    return { row: { ...person(e), designation: e.designation?.name ?? '', workDays: t.present + t.absent + t.leave, ...t, late: l.filter(isLate).length, full: t.present - t.half, paid: t.leave - unpaid, unpaid, off: l.filter((r) => ['HOLIDAY', 'WEEKLY_OFF'].includes(r.status)).length, deduct: t.absentAll + t.half / 2 + unpaid }, marks: days.map(mark) };
  }));
  const start = (await getSettings()).attendance.payrollStartDay, month = payMonth(f.to, start), p = payPeriod(month, start);
  return { title: p.from === f.from && p.to === f.to ? `Payroll Attendance ${new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(toDbDate(`${month}-01`))}` : undefined, columns: [C.code, C.name, C.dep, { key: 'designation', label: 'Designation', width: 1.2 }, n('workDays', 'Working days'), n('full', 'Full days'), n('half', 'Half days'), n('late', 'Late'), n('absent', 'Absent'), n('byLate', 'Absent for late'), n('paid', 'Paid leave'), n('unpaid', 'Unpaid leave'), n('missing', 'No check-out'), n('off', 'Off and holidays'), { ...C.worked, label: 'Hours worked' }, C.over, n('deduct', 'Days to deduct')], rows: list.map((x) => x.row),
    register: days.length <= 62 ? { days, key: MARKS, people: list.map((x) => ({ employeeCode: x.row.employeeCode, fullName: x.row.fullName, department: x.row.department, marks: x.marks })) } : undefined };
}
export const REPORTS: Record<string, Def> = {
  payroll: { title: 'Payroll Attendance Report', description: 'One row per employee for the salary month, and in Excel a second sheet day by day', run: payroll },
  daily: { title: 'Daily Attendance Report', description: 'Every employee, one row per day', run: async (req, f) => ({ columns: [...detail, C.note], rows: await records(req, f) }) },
  weekly: { title: 'Weekly Attendance Report', description: 'Totals per employee for each week', run: async (req, f) => {
    const rows = await records(req, f), monday = (d: string) => addDays(d, 1 - (toDbDate(d).getUTCDay() || 7));
    return { columns: [{ key: 'week', label: 'Week starting', type: 'date', width: 1.2 }, C.code, C.name, C.dep, ...SUMMARY.filter((c) => !['byLate', 'absentAll'].includes(c.key))], rows: (await Promise.all(group(rows, (r) => monday(r.date)).sort().map(async ([week, l]) => (await perEmployee(l)).map((r) => ({ week, ...r }))))).flat() };
  } },
  monthly: { title: 'Monthly Attendance Report', description: 'Totals per employee for each salary month', run: async (req, f) => { const start = (await getSettings()).attendance.payrollStartDay; return { columns: [{ key: 'month', label: 'Salary month' }, C.code, C.name, C.dep, ...SUMMARY], rows: (await Promise.all(group(await records(req, f), (r) => payMonth(r.date, start)).sort().map(async ([m, l]) => (await perEmployee(l)).map((r) => ({ month: `${m.slice(5)}/${m.slice(0, 4)}`, ...r }))))).flat() }; } },
  employee: { title: 'Individual Employee Report', description: 'One employee, day by day', run: async (req, f) => { if (!f.employeeId) throw bad('Choose an employee for this report.'); await scopedEmployee(req, f.employeeId); return { columns: [C.date, C.shift, C.in, C.out, C.worked, C.over, C.late, C.early, C.status, C.note], rows: await records(req, f) }; } },
  department: { title: 'Department Attendance Report', description: 'Totals per department', run: async (req, f) => ({ columns: [C.dep, n('employees', 'Employees'), ...SUMMARY], rows: await Promise.all(group(await records(req, f), (r) => r.department || 'No department').sort().map(async ([department, l]) => ({ department, employees: new Set(l.map((r) => r.employeeId)).size, ...(await totals(l)) }))) }) },
  late: { title: 'Late Arrival Report', description: 'Check-ins after the grace period', run: async (req, f) => ({ columns: [C.date, C.code, C.name, C.dep, C.shift, C.in, C.late], rows: await records(req, f, { lateMinutes: { gt: 0 } }) }) },
  early: { title: 'Early Departure Report', description: 'Check-outs before the shift ended', run: async (req, f) => ({ columns: [C.date, C.code, C.name, C.dep, C.shift, C.out, C.early, C.worked], rows: await records(req, f, { earlyMinutes: { gt: 0 } }) }) },
  absent: { title: 'Absentee Report', description: 'Working days with no attendance or leave, or with a check-in that was too late', run: async (req, f) => ({ columns: [C.date, C.code, C.name, C.dep, C.shift, C.in], rows: await records(req, f, { status: 'ABSENT' }) }) },
  hours: { title: 'Working Hours Report', description: 'Hours worked per employee', run: async (req, f) => ({ columns: [C.code, C.name, C.dep, n('days', 'Days worked'), { ...C.worked, label: 'Total hours' }, C.over, { key: 'average', label: 'Average per day', type: 'minutes' }], rows: group((await records(req, f)).filter((r) => r.checkOutAt), (r) => r.employeeId).map(([, l]) => { const w = l.reduce((s, r) => s + r.workedMinutes, 0); return { employeeCode: l[0].employeeCode, fullName: l[0].fullName, department: l[0].department, days: l.length, workedMinutes: w, overtimeMinutes: l.reduce((s, r) => s + r.overtimeMinutes, 0), average: Math.round(w / l.length) }; }).sort((a, b) => a.fullName.localeCompare(b.fullName)) }) },
  overtime: { title: 'Overtime Report', feature: 'overtime', description: 'Time worked after the end of the shift', run: async (req, f) => ({ columns: [C.date, C.code, C.name, C.dep, C.shift, C.in, C.out, C.worked, C.over], rows: await records(req, f, { overtimeMinutes: { gt: 0 } }) }) },
  leave: { title: 'Leave Report', description: 'Leave requests in the period', run: async (req, f) => ({ columns: [C.code, C.name, C.dep, { key: 'type', label: 'Leave type', width: 1.3 }, { key: 'start', label: 'From', type: 'date' }, { key: 'end', label: 'To', type: 'date' }, n('days', 'Days'), C.status, { key: 'reason', label: 'Reason', width: 2 }],
    rows: (await db.leaveRequest.findMany({ where: { startDate: { lte: toDbDate(f.to) }, endDate: { gte: toDbDate(f.from) }, employee: who(req, f) }, include: { leaveType: true, employee: { include: { department: true } } }, orderBy: { startDate: 'asc' } })).map((l) => ({ ...person(l.employee), type: l.leaveType.name, start: fromDbDate(l.startDate), end: fromDbDate(l.endDate), days: l.days, status: l.status, reason: l.reason })) }) },
  missing: { title: 'Missing Checkout Report', description: 'Days without a check-out', run: async (req, f) => ({ columns: [C.date, C.code, C.name, C.dep, C.shift, C.in], rows: await records(req, f, { status: 'MISSING_CHECKOUT' }) }) },
  corrections: { title: 'Attendance Correction Report', description: 'Correction requests and decisions', run: async (req, f) => {
    const rows = await db.attendanceCorrectionRequest.findMany({ where: { date: range(f), employee: who(req, f) }, include: { employee: { include: { department: true } } }, orderBy: { date: 'asc' } });
    const by = new Map((await db.employee.findMany({ where: { userId: { in: rows.map((r) => r.decidedById!).filter(Boolean) } } })).map((e) => [e.userId, e.fullName]));
    return { columns: [C.date, C.code, C.name, { key: 'type', label: 'Type', type: 'enum', width: 1.2 }, { key: 'reason', label: 'Reason', width: 2 }, { key: 'was', label: 'Status before', type: 'enum' }, { key: 'became', label: 'Status after', type: 'enum' }, { ...C.status, label: 'Decision' }, { key: 'decidedBy', label: 'Decided by', width: 1.2 }, { key: 'decidedAt', label: 'Decided', type: 'datetime', width: 1.3 }],
      rows: rows.map((r) => ({ ...person(r.employee), date: fromDbDate(r.date), type: r.type, reason: r.reason, was: (r.previousRecord as any)?.status, became: (r.updatedRecord as any)?.status, status: r.status, decidedBy: by.get(r.decidedById ?? '') ?? '', decidedAt: r.decidedAt })) };
  } },
  devices: { title: 'Device Registration Report', permission: 'reports.security', description: 'Registered, pending and revoked devices', run: async (req, f) => ({ columns: [C.code, C.name, C.dep, { key: 'label', label: 'Device', width: 1.4 }, { key: 'platform', label: 'System', width: 1.4 }, { key: 'mac', label: 'MAC address', width: 1.4 }, { key: 'ip', label: 'IP address', width: 1.1 }, C.status, { key: 'requested', label: 'Requested', type: 'datetime', width: 1.3 }, { key: 'enrolled', label: 'Enrolled', type: 'datetime', width: 1.3 }, { key: 'revoked', label: 'Revoked', type: 'datetime', width: 1.3 }],
    rows: (await db.device.findMany({ where: { createdAt: { gte: localInstant(f.from, '00:00'), lt: localInstant(addDays(f.to, 1), '00:00') }, user: { employee: who(req, f) } }, include: { user: { include: { employee: { include: { department: true } } } } }, orderBy: { createdAt: 'asc' } })).map((d) => ({ ...person(d.user.employee), label: d.label, platform: d.platform, mac: d.macAddress === 'SERVER' ? 'Server computer' : d.macAddress, ip: d.ipAddress, status: d.status, requested: d.createdAt, enrolled: d.enrolledAt, revoked: d.revokedAt })) }) },
  security: { title: 'Security Activity Report', permission: 'reports.security', description: 'Sign-ins, blocks and device events', run: async (req, f) => {
    const narrowed = req.auth!.departments !== 'ALL' || f.departmentId || f.employeeId || f.q;
    const people = narrowed ? (await db.employee.findMany({ where: who(req, f), select: { userId: true } })).map((e) => e.userId) : null;
    const rows = await db.securityEvent.findMany({ where: { createdAt: { gte: localInstant(f.from, '00:00'), lt: localInstant(addDays(f.to, 1), '00:00') }, userId: people ? { in: people } : undefined }, orderBy: { createdAt: 'asc' }, take: 20_000 });
    return { columns: [{ key: 'createdAt', label: 'Time', type: 'datetime', width: 1.3 }, { key: 'type', label: 'Event', type: 'enum', width: 1.8 }, { key: 'identifier', label: 'Employee ID' }, { key: 'ip', label: 'Address', width: 1.2 }, { key: 'result', label: 'Result', type: 'enum' }, { key: 'severity', label: 'Severity', type: 'enum' }], rows };
  } },
};

export const reports = Router();
reports.use(requireUser, can('reports.view', 'reports.security'));
const allowed = (req: Request, d: Def) => req.auth!.permissions.has(d.permission ?? 'reports.view');
reports.get('/', route(async (req) => { const may = await featuresOf(req.auth!); return Object.entries(REPORTS).filter(([, d]) => allowed(req, d) && (!d.feature || may.includes(d.feature))).map(([key, d]) => ({ key, title: d.title, description: d.description })); }));
reports.get('/:key', route(async (req, res) => {
  const d = Object.hasOwn(REPORTS, String(req.params.key)) ? REPORTS[String(req.params.key)] : null;
  const may = await featuresOf(req.auth!); if (!d || (d.feature && !may.includes(d.feature))) throw notFound('Report');
  if (!allowed(req, d)) throw forbidden();
  const f = query(req, zFilter); if (f.format !== 'json') filesOnlyForAdmins(req);
  const r = await d.run(req, f); if (!may.includes('overtime')) r.columns = r.columns.filter((c) => c.key !== 'overtimeMinutes');
  const subtitle = `${formatIsoDate(f.from)} to ${formatIsoDate(f.to)}, ${r.rows.length} ${r.rows.length === 1 ? 'row' : 'rows'}`;
  if (f.format === 'json') return { title: r.title ?? d.title, subtitle, columns: r.columns, rows: r.rows };
  await audit(req, { action: 'REPORT_EXPORTED', entity: 'Report', entityId: String(req.params.key), detail: { format: f.format, from: f.from, to: f.to, rows: r.rows.length } });
  await sendTable(res, f.format, { subtitle, generatedBy: req.auth!.employee.fullName, ...r, title: r.title ?? d.title });
}));

/** The start time most people share today, for the marker on the arrivals chart. */
function commonStart(times: (string | undefined)[]) {
  const m = new Map<string, number>();
  for (const t of times) if (t) m.set(t, (m.get(t) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

// ---- Dashboard --------------------------------------------------------------
export const dashboard = Router();
dashboard.use(requireUser);
dashboard.get('/admin', can('attendance.view'), route(async (req) => {
  const a = req.auth!, scope = inScope(a), today = localDate(), isSuper = a.user.roleKey === SUPER, from = addDays(today, -29);
  const [board, byStatus, trend, events, pendingLeaves, pendingCorrections] = await Promise.all([
    dayBoard(today, scope),
    // The Developer is not staff of the school.
    db.employee.findMany({ where: scope, select: { user: { select: { status: true, superAdminSlot: true } } } }).then((l) => l.filter((e) => e.user.superAdminSlot !== DEVELOPER)),
    db.attendanceRecord.groupBy({ by: ['date', 'status'], where: { date: { gte: toDbDate(from), lt: toDbDate(today) }, employee: scope }, _count: true }),
    db.attendanceEvent.findMany({ where: { type: { in: ['CHECK_IN', 'CHECK_OUT'] }, record: { employee: scope } }, include: { record: { include: { employee: true } } }, orderBy: { occurredAt: 'desc' }, take: 8 }),
    db.leaveRequest.count({ where: { status: 'PENDING', employee: scope } }),
    db.attendanceCorrectionRequest.count({ where: { status: 'PENDING', employee: scope } }),
  ]);
  const count = (...s: string[]) => board.filter((b) => s.includes(b.status)).length, attended = (b: (typeof board)[number]) => !!b.checkInAt && b.status !== 'ABSENT';
  const bucket = (s: string) => (['PRESENT', 'LATE', 'EARLY_DEPARTURE', 'HALF_DAY', 'MISSING_CHECKOUT'].includes(s) ? 'attended' : s === 'ABSENT' ? 'absent' : s === 'ON_LEAVE' ? 'leave' : null);
  const days = dateRange(from, addDays(today, -1)).map((date) => {
    const d = { date, attended: 0, late: 0, absent: 0, leave: 0 };
    for (const t of trend) if (fromDbDate(t.date) === date) { const k = bucket(t.status); if (k) d[k] += t._count; if (t.status === 'LATE') d.late += t._count; }
    return d;
  });
  days.push({ date: today, attended: board.filter(attended).length, late: board.filter((b) => b.lateMinutes).length, absent: count('ABSENT'), leave: count('ON_LEAVE') });
  const departments = group(board.filter((b) => !['HOLIDAY', 'WEEKLY_OFF', 'UNASSIGNED', 'DELETED', 'NOT_STARTED'].includes(b.status)), (b) => b.department ?? 'No department').map(([name, l]) => ({ name, expected: l.length, attended: l.filter(attended).length })).sort((x, y) => x.name.localeCompare(y.name));
  const system = isSuper ? await (async () => {
    const since = localInstant(today, '00:00'), blocked = { createdAt: { gte: since }, type: { in: ['UNAUTHORIZED_DEVICE_ATTEMPT', 'LOGIN_FAILED', 'ACCOUNT_LOCKED', 'UNAUTHORIZED_NETWORK_ATTEMPT'] } };
    const [pendingDevices, unauthorized, sessions, networks, supers, alerts, activity, unassigned, logo] = await Promise.all([
      db.device.count({ where: { OR: [{ status: 'PENDING' }, { newState: 'PENDING' }] } }), db.securityEvent.count({ where: { ...blocked, type: { in: ['UNAUTHORIZED_DEVICE_ATTEMPT', 'LOGIN_FAILED', 'UNAUTHORIZED_NETWORK_ATTEMPT'] } } }), db.session.count({ where: { stage: 'FULL', revokedAt: null, expiresAt: { gt: now() } } }),
      db.authorizedNetwork.count({ where: { enabled: true, kind: 'ALLOW' } }), db.user.count({ where: { superAdminSlot: { in: [1, 2] }, status: 'ACTIVE' } }),
      db.securityEvent.findMany({ where: { severity: { in: ['WARNING', 'CRITICAL'] } }, orderBy: { createdAt: 'desc' }, take: 6 }), db.auditLog.findMany({ orderBy: { createdAt: 'desc' }, take: 6 }), Promise.resolve(count('UNASSIGNED')), db.brandAsset.count({ where: { key: 'logo' } }),
    ]);
    const policies = await db.policy.count({ where: { approvedAt: null } });
    return { pendingDevices, unauthorized, sessions, networks, clock: clockHealth, uptimeSeconds: Math.round(process.uptime()), backup: await backupSummary(),
      setup: [supers < 2 && 'Create the second Super Administrator on the server.', !logo && 'Upload the official logo in System Settings.', !!policies && `${policies} policies are still drafts awaiting approval.`, !!unassigned && `${unassigned} employees have no shift assigned.`].filter(Boolean),
      alerts: alerts.map((e) => ({ id: e.id, type: e.type, identifier: e.identifier, ip: e.ip, severity: e.severity, at: e.createdAt })), activity: activity.map((e) => ({ id: e.id, action: e.action, actor: e.actorLabel, at: e.createdAt })) };
  })() : null;
  return {
    arrivals: board.filter(attended).map((b) => ({ at: b.checkInAt!, late: b.lateMinutes > 0 })), dayStart: commonStart(board.map((b) => b.shift?.startTime)),
    date: today, serverTime: now(), pendingLeaves, pendingCorrections, system, trend: days, departments,
    totals: { employees: byStatus.filter((e) => e.user.status !== 'ARCHIVED').length, active: byStatus.filter((e) => e.user.status === 'ACTIVE').length, present: board.filter(attended).length, absent: count('ABSENT'), notYet: count('NOT_YET'), late: board.filter((b) => b.lateMinutes).length, leave: count('ON_LEAVE'), early: board.filter((b) => b.earlyMinutes).length, missing: count('MISSING_CHECKOUT'), stillIn: board.filter((b) => b.stillIn).length, off: count('HOLIDAY', 'WEEKLY_OFF') },
    distribution: Object.entries(board.reduce<Record<string, number>>((m, b) => ({ ...m, [b.status]: (m[b.status] ?? 0) + 1 }), {})).map(([status, value]) => ({ status, value })),
    recent: events.map((e) => ({ id: e.id, type: e.type, at: e.occurredAt, fullName: e.record.employee.fullName, employeeCode: e.record.employee.employeeCode })),
  };
}));

