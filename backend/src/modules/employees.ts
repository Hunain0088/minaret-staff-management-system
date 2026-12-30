import { joiningChanged } from './leaves.js';
import { DEVELOPER, needFeature } from '../lib/features.js';
import { Router, type Request, type RequestHandler } from 'express';
import { parse } from 'csv-parse/sync';
import multer from 'multer';
import { z } from 'zod';
import { db, isConflict, lock, Prisma, type Tx } from '../db.js';
import { audit, notify, security } from '../lib/audit.js';
import { fromDbDate, localDate, now, toDbDate } from '../lib/clock.js';
import { temporaryPassword } from '../lib/crypto.js';
import { bad, conflict, forbidden, notFound } from '../lib/errors.js';
import { PERMISSIONS, SUPER } from '../lib/permissions.js';
import { checkPasswordRules, passwordsSeen, readPassword, storedPassword } from '../lib/passwords.js';
import { setTiming, timingOf, zGrace, zTiming } from '../lib/timing.js';
import { employeeTemplate, label, readXlsx, sendTable, sendXlsx } from '../lib/export.js';
import { body, can, id, inScope, query, requireReauth, requireUser, route, scopedEmployee, uuid, zDate, zReason, filesOnlyForAdmins } from '../middleware/http.js';
import { PASSWORD_REQUEST_MS } from './auth.js';
import { revokeDevice } from './devices.js';

export const employees = Router();
employees.use(requireUser);

const CATEGORY = ['TEACHER', 'COORDINATOR', 'ACCOUNTANT', 'RECEPTION', 'ADMINISTRATIVE', 'IT', 'SECURITY', 'SUPPORT', 'OTHER'] as const;
const EMPLOYMENT = ['PERMANENT', 'CONTRACT', 'PART_TIME', 'VISITING', 'PROBATION'] as const;
const blank = (s: z.ZodType) => z.preprocess((v) => (v === '' || v === undefined ? null : v), s.nullable());
export const zCode = z.string().trim().toUpperCase().regex(/^[A-Z]{2,6}-\d{3,6}$/, 'Use the form MES-0001');
const zPhone = blank(z.string().trim().regex(/^[+\d][\d\s-]{6,18}$/, 'Enter a valid phone number')) as z.ZodType<string | null>;
const zEmail = blank(z.email('Enter a valid email address').max(120)) as z.ZodType<string | null>;
const details = {
  fullName: z.string().trim().min(3, 'Enter the full name').max(100), phone: zPhone, email: zEmail,
  category: z.enum(CATEGORY), employmentType: z.enum(EMPLOYMENT), joiningDate: zDate,
  departmentId: blank(uuid) as z.ZodType<string | null>, designationId: blank(uuid) as z.ZodType<string | null>,
  workingDays: z.array(z.number().int().min(1).max(7)).max(7).transform((d) => [...new Set(d)].sort()).default([]), attendanceExempt: z.boolean().default(false),
  graceMinutes: zGrace.nullish(),
};
const zDetails = z.object(details);
/** A password typed by the administrator. Empty: the server makes one. */
const zTyped = z.string().max(200).optional().nullable();

const include = {
  department: true, designation: true, photo: { select: { updatedAt: true } },
  user: { include: { permissions: true, scopes: true, devices: { orderBy: { createdAt: 'desc' }, take: 1 }, sessions: { where: { stage: 'FULL', revokedAt: null }, select: { id: true, lastSeenAt: true, expiresAt: true } } } },
} satisfies Prisma.EmployeeInclude;
type Row = Prisma.EmployeeGetPayload<{ include: typeof include }>;
const view = (e: Row) => ({
  id: e.id, employeeCode: e.employeeCode, fullName: e.fullName, phone: e.phone, email: e.email, category: e.category, employmentType: e.employmentType,
  joiningDate: fromDbDate(e.joiningDate), leavingDate: e.leavingDate && fromDbDate(e.leavingDate), workingDays: e.workingDays, attendanceExempt: e.attendanceExempt, graceMinutes: e.graceMinutes,
  departmentId: e.departmentId, department: e.department?.name ?? null, designationId: e.designationId, designation: e.designation?.name ?? null,
  role: e.user.roleKey, main: e.user.superAdminSlot === 1, developer: e.user.superAdminSlot === DEVELOPER, status: e.user.status, lastLoginAt: e.user.lastLoginAt, lockedUntil: e.user.lockedUntil && e.user.lockedUntil > now() ? e.user.lockedUntil : null,
  deviceStatus: e.user.devices[0]?.status ?? null, online: e.user.sessions.some((s) => s.expiresAt > now()), photoVersion: e.photo?.updatedAt.getTime() ?? null, createdAt: e.createdAt,
});

const zList = z.object({ q: z.string().max(80).optional(), departmentId: uuid.optional(), status: z.enum(['ACTIVE', 'SUSPENDED', 'DEACTIVATED', 'ARCHIVED']).optional() });
const listWhere = (req: Parameters<typeof inScope>[0], q: z.infer<typeof zList>): Prisma.EmployeeWhereInput => ({
  AND: [inScope(req), { departmentId: q.departmentId, user: { status: q.status } }, q.q ? { OR: [{ fullName: { contains: q.q, mode: 'insensitive' } }, { employeeCode: { contains: q.q, mode: 'insensitive' } }] } : {}],
});
employees.get('/', can('employees.view'), route(async (req) => (await db.employee.findMany({ where: listWhere(req.auth!, query(req, zList)), include, orderBy: { employeeCode: 'asc' } })).map(view)));

employees.get('/export', can('employees.export'), route(async (req, res) => {
  filesOnlyForAdmins(req);
  const { format, ...q } = query(req, zList.extend({ format: z.enum(['csv', 'xlsx', 'pdf']).default('csv') }));
  const rows = (await db.employee.findMany({ where: listWhere(req.auth!, q), include, orderBy: { employeeCode: 'asc' } })).map(view);
  await audit(req, { action: 'EMPLOYEES_EXPORTED', entity: 'Employee', detail: { count: rows.length, format } });
  await sendTable(res, format, { title: 'Employee Records', subtitle: `${rows.length} records`, generatedBy: req.auth!.employee.fullName, columns: [
    { key: 'employeeCode', label: 'Employee ID' }, { key: 'fullName', label: 'Name', width: 2 }, { key: 'department', label: 'Department', width: 1.5 }, { key: 'designation', label: 'Designation', width: 1.5 },
    { key: 'phone', label: 'Phone', width: 1.3 }, { key: 'email', label: 'Email', width: 2 }, { key: 'employmentType', label: 'Employment', type: 'enum' }, { key: 'joiningDate', label: 'Joined', type: 'date' }, { key: 'status', label: 'Status', type: 'enum' },
  ], rows });
}));

async function nextCode(tx: Tx = db) {
  const r = await tx.$queryRaw<{ n: number | null }[]>`SELECT max(substring("employeeCode" from 5)::int) AS n FROM (SELECT "employeeCode" FROM "Employee" UNION ALL SELECT "employeeCode" FROM "DeletedAccount") x WHERE "employeeCode" ~ '^MES-[0-9]+$'`;
  return `MES-${String((r[0]?.n ?? 0) + 1).padStart(4, '0')}`;
}
employees.get('/next-code', can('employees.accounts', 'employees.create'), route(() => nextCode()));

export async function createEmployee(tx: Tx, v: z.infer<typeof zDetails> & { employeeCode: string; role: string; superAdminSlot?: number; password?: string | null; stored?: Awaited<ReturnType<typeof storedPassword>> }) {
  const password = v.password || temporaryPassword();
  const { employeeCode, role, superAdminSlot, joiningDate, password: _typed, stored, ...rest } = v;
  const user = await tx.user.create({ data: { roleKey: role, superAdminSlot, ...(stored ?? (await storedPassword(password, role))) } });
  const e = await tx.employee.create({ data: { ...rest, userId: user.id, employeeCode, joiningDate: toDbDate(joiningDate) } });
  return { id: e.id, employeeCode, temporaryPassword: password };
}
/** The main Super Administrator and the Developer add and remove the other Super Administrator. */
function requireMain(req: Request) { const slot = req.auth!.user.superAdminSlot; if (req.auth!.viewer || (slot !== 1 && slot !== DEVELOPER)) throw forbidden('Only the main Super Administrator can add or remove Super Administrators.'); }
/** The Developer is added, and given a new password when it is forgotten, by the main Super Administrator alone. Nobody removes the Developer on the website; the owner of the hosting account can (REMOVE_DEVELOPER). */
function requireOwner(req: Request) { if (req.auth!.viewer || req.auth!.user.superAdminSlot !== 1) throw forbidden('Only the main Super Administrator can do this for the Developer.'); }
/** The free place, or an explanation. The database allows two places and refuses a third by itself. */
async function freePlace(tx: Tx) { if (await tx.user.count({ where: { superAdminSlot: 2 } })) throw conflict('There are already two Super Administrators, which is the most allowed. Remove the other one first.'); return 2; }
const reauthForSuper: RequestHandler = (req, res, next) => (req.body?.role === SUPER ? requireReauth(req, res, next) : next());
employees.post('/', can('employees.accounts', 'employees.create'), reauthForSuper, route(async (req) => {
  const b = body(req, zDetails.extend({ employeeCode: zCode, role: z.enum(['EMPLOYEE', 'ADMIN', SUPER]).default('EMPLOYEE'), password: zTyped, timing: zTiming })), { timing, ...rest } = b;
  if (b.role !== 'EMPLOYEE' && !req.auth!.permissions.has('employees.accounts')) throw forbidden('Only a Super Administrator can create an administration account.');
  if (b.role === SUPER) requireMain(req);
  if (req.auth!.departments !== 'ALL' && !req.auth!.departments.includes(b.departmentId ?? '')) throw forbidden('Choose one of the departments you are authorized for.');
  if (b.password) await checkPasswordRules(b.password, b.employeeCode, b.fullName, { strict: b.role === SUPER });
  try {
    return await db.$transaction(async (tx) => {
      const r = await createEmployee(tx, { ...rest, superAdminSlot: b.role === SUPER ? await freePlace(tx) : undefined });
      if (b.role === SUPER) await security(req, 'SUPER_ADMIN_ADDED', { severity: 'CRITICAL', identifier: b.employeeCode, detail: { by: req.auth!.employee.employeeCode } }, tx);
      if (timing && !b.attendanceExempt) await setTiming(tx, req, { employee: { id: r.id, employeeCode: r.employeeCode, departmentId: b.departmentId, workingDays: b.workingDays } }, timing);
      await audit(req, { action: 'ACCOUNT_CREATED', entity: 'Employee', entityId: r.id, detail: { employeeCode: b.employeeCode, role: b.role, firstLogin: b.password ? 'Chosen by the administrator' : 'Generated by the server' } }, tx);
      return r;
    });
  } catch (e) { if (isConflict(e)) throw conflict(`Employee ID ${b.employeeCode} is already in use.`, 'DUPLICATE_EMPLOYEE_ID'); throw e; }
}));

/** One account above the Super Administrators. It signs in with the name "Developer" and sees new features before everybody else. */
employees.post('/developer', requireReauth, route(async (req) => {
  requireOwner(req);
  const { password } = body(req, z.object({ password: z.string().min(1, 'Enter a password').max(200) })), name = 'Developer';
  if (await db.employee.count({ where: { fullName: { equals: name, mode: 'insensitive' }, user: { status: { not: 'ARCHIVED' } } } })) throw conflict('There is already an account with the name Developer.');
  const codes = (await db.employee.findMany({ where: { employeeCode: { startsWith: 'DEV-' } }, select: { employeeCode: true } })).map((e) => Number(e.employeeCode.slice(4)) || 0), employeeCode = `DEV-${String(Math.max(0, ...codes) + 1).padStart(4, '0')}`;
  await checkPasswordRules(password, employeeCode, name, { strict: true });
  try {
    return await db.$transaction(async (tx) => {
      const r = await createEmployee(tx, { employeeCode, fullName: name, password, role: SUPER, superAdminSlot: DEVELOPER, phone: null, email: null, category: 'OTHER', employmentType: 'PERMANENT', joiningDate: localDate(), departmentId: null, designationId: null, workingDays: [], attendanceExempt: true });
      await security(req, 'SUPER_ADMIN_ADDED', { severity: 'CRITICAL', identifier: employeeCode, detail: { by: req.auth!.employee.employeeCode, as: 'Developer' } }, tx);
      await audit(req, { action: 'DEVELOPER_ADDED', entity: 'Employee', entityId: r.id, detail: { employeeCode } }, tx);
      return { id: r.id, employeeCode };
    });
  } catch (e) { if (isConflict(e)) throw conflict('There is already a Developer.'); throw e; }
}));

employees.get('/import-template', can('employees.accounts'), route(async (_req, res) => {
  const [deps, desigs] = await Promise.all([db.department.findMany({ where: { active: true }, orderBy: { name: 'asc' } }), db.designation.findMany({ where: { active: true }, orderBy: { name: 'asc' } })]);
  sendXlsx(res, 'employee-import-template', await employeeTemplate({ next: await nextCode(), departments: deps.map((d) => d.name), designations: desigs.map((d) => d.name), categories: CATEGORY.map(label), employment: EMPLOYMENT.map(label) }));
}));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } });
employees.post('/import', can('employees.accounts'), upload.single('file'), route(async (req) => {
  if (!req.file) throw bad('Choose an Excel or CSV file.');
  let rows: Record<string, string>[];
  if (req.file.buffer.subarray(0, 4).equals(Buffer.from('PK\x03\x04', 'latin1'))) rows = await readXlsx(req.file.buffer);
  else if (req.file.buffer.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) throw bad('This is an old Excel file (.xls) or has a password. Save it as .xlsx without a password.');
  else try { rows = parse(req.file.buffer, { columns: (h: string[]) => h.map((x) => x.trim().toLowerCase().replace(/[^a-z]/g, '')), bom: true, trim: true, skip_empty_lines: true }); } catch { throw bad('This file could not be read. Use the Excel template.'); }
  if (!rows.length) throw bad('The file has no employee rows.');
  if (rows.length > 1000) throw bad('Import at most 1,000 employees at a time.');
  const [deps, desigs, existing] = await Promise.all([db.department.findMany(), db.designation.findMany(), db.employee.findMany({ select: { employeeCode: true } })]);
  const find = (l: { id: string; name: string }[], n?: string) => l.find((x) => x.name.toLowerCase() === (n ?? '').toLowerCase());
  const used = new Set(existing.map((e) => e.employeeCode)), errors: { row: number; message: string }[] = [], valid: (z.infer<typeof zDetails> & { employeeCode: string })[] = [];
  const en = (v?: string) => (v ?? '').toUpperCase().replace(/[\s-]+/g, '_');
  rows.forEach((r, i) => {
    const row = i + 2, m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(r.joiningdate ?? '');
    const dep = find(deps, r.department), des = find(desigs, r.designation);
    if (r.department && !dep) errors.push({ row, message: `Department "${r.department}" does not exist` });
    if (r.designation && !des) errors.push({ row, message: `Designation "${r.designation}" does not exist` });
    const p = zDetails.extend({ employeeCode: zCode }).safeParse({
      employeeCode: r.employeeid ?? '', fullName: r.fullname ?? '', phone: r.phone, email: r.email, category: en(r.category) || 'OTHER', employmentType: en(r.employmenttype) || 'PERMANENT',
      joiningDate: m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : r.joiningdate ?? '', departmentId: dep?.id, designationId: des?.id,
    });
    if (!p.success) return void p.error.issues.forEach((x) => errors.push({ row, message: `${x.path.join('.')}: ${x.message}` }));
    if (used.has(p.data.employeeCode)) return void errors.push({ row, message: `Employee ID ${p.data.employeeCode} is duplicated or already in use` });
    used.add(p.data.employeeCode); valid.push(p.data);
  });
  if (req.body.commit !== 'true' || errors.length) return { committed: false, total: rows.length, valid: valid.length, errors: errors.slice(0, 200) };
  // Protecting a password is slow on purpose. It is done before the database is locked, a few at a time, so that others can keep working.
  const ready: (typeof valid[number] & { password: string; stored: Awaited<ReturnType<typeof storedPassword>> })[] = [];
  for (let i = 0; i < valid.length; i += 4) ready.push(...(await Promise.all(valid.slice(i, i + 4).map(async (v) => { const password = temporaryPassword(); return { ...v, password, stored: await storedPassword(password, 'EMPLOYEE') }; }))));
  const created = await db.$transaction(async (tx) => {
    const out = [];
    for (const v of ready) out.push({ fullName: v.fullName, ...(await createEmployee(tx, { ...v, role: 'EMPLOYEE' })) });
    await audit(req, { action: 'EMPLOYEES_IMPORTED', entity: 'Employee', detail: { count: out.length, employeeCodes: out.map((o) => o.employeeCode) } }, tx);
    return out;
  }, { timeout: 300_000 });
  return { committed: true, total: rows.length, valid: created.length, errors: [], created };
}));

// ---- Own profile ------------------------------------------------------------
employees.get('/me', route(async (req) => {
  const e = await db.employee.findUniqueOrThrow({ where: { id: req.auth!.employee.id }, include });
  const d = req.auth!.device!;
  return { ...view(e), device: { label: d.label, platform: d.platform, enrolledAt: d.enrolledAt, lastVerifiedAt: d.lastVerifiedAt }, passwordChangedAt: e.user.passwordChangedAt, mfaEnabled: !!e.user.mfaEnabledAt };
}));
employees.patch('/me', route(async (req) => {
  const b = body(req, z.object({ phone: zPhone, email: zEmail })), old = req.auth!.employee;
  await db.employee.update({ where: { id: old.id }, data: b });
  await audit(req, { action: 'OWN_CONTACT_UPDATED', entity: 'Employee', entityId: old.id, detail: { previous: { phone: old.phone, email: old.email }, current: b } });
}));

employees.get('/:id/photo', route(async (req, res) => {
  const eid = id(req);
  if (eid !== req.auth!.employee.id) { if (!req.auth!.permissions.has('employees.view')) throw forbidden(); await scopedEmployee(req, eid); }
  const p = await db.employeePhoto.findUnique({ where: { employeeId: eid } });
  if (!p) throw notFound('Photograph');
  res.setHeader('Cache-Control', 'private, max-age=86400').type(p.mime).send(Buffer.from(p.data));
}));

/** "Forgot password" on the sign-in page. The person chose the new password; the code on their screen shows that it is really them asking. */
const openRequests = () => ({ status: 'PENDING' as const, createdAt: { gte: new Date(now().getTime() - PASSWORD_REQUEST_MS) } });
employees.get('/password-requests', can('employees.accounts'), route(async () => (await db.passwordRequest.findMany({ where: openRequests(), include: { user: { include: { employee: true } } }, orderBy: { createdAt: 'asc' } })).map((r) => ({ id: r.id, employeeId: r.user.employee!.id, employeeCode: r.user.employee!.employeeCode, fullName: r.user.employee!.fullName, verificationCode: r.code, requestIp: r.ip, platform: r.platform, requestedAt: r.createdAt }))));
employees.post('/password-requests/:id/decision', can('employees.accounts'), route(async (req) => {
  const { approve } = body(req, z.object({ approve: z.boolean() })), r = await db.passwordRequest.findUnique({ where: { id: id(req) }, include: { user: { include: { employee: true } } } });
  if (!r) throw notFound('Request');
  await db.$transaction(async (tx) => {
    const { count } = await tx.passwordRequest.updateMany({ where: { id: r.id, ...openRequests() }, data: { status: approve ? 'APPROVED' : 'REJECTED', passwordHash: null, passwordEnc: null, decidedById: req.auth!.user.id, decidedAt: now() } });
    if (!count) throw conflict('This request was already decided or is too old.');
    if (approve) {
      await tx.user.update({ where: { id: r.userId }, data: { passwordHash: r.passwordHash!, passwordEnc: r.passwordEnc, passwordChangedAt: now(), failedLoginCount: 0, lockedUntil: null } });
      await tx.session.updateMany({ where: { userId: r.userId, revokedAt: null }, data: { revokedAt: now(), revokedReason: 'Your password was changed. Sign in with the new one.' } });
    }
    await notify(r.userId, { type: 'PASSWORD_CHANGED', title: approve ? 'Password changed' : 'Password request rejected', body: approve ? 'Administration approved your new password.' : 'Someone asked for a new password for your account. Administration did not approve it.' }, tx);
    await security(req, approve ? 'PASSWORD_RESET' : 'PASSWORD_RESET_REJECTED', { userId: r.userId, identifier: r.user.employee!.employeeCode, detail: { by: req.auth!.employee.employeeCode } }, tx);
    await audit(req, { action: approve ? 'PASSWORD_REQUEST_APPROVED' : 'PASSWORD_REQUEST_REJECTED', entity: 'Employee', entityId: r.user.employee!.id, detail: { employeeCode: r.user.employee!.employeeCode } }, tx);
  });
}));

employees.get('/:id', can('employees.view'), route(async (req) => {
  const e = await db.employee.findFirst({ where: { id: id(req), ...inScope(req.auth!) }, include });
  if (!e) throw notFound('Employee');
  const devices = req.auth!.permissions.has('devices.manage') ? await db.device.findMany({ where: { userId: e.userId }, orderBy: { createdAt: 'desc' }, select: { id: true, label: true, platform: true, status: true, enrolledAt: true, lastVerifiedAt: true, revokedAt: true, revokedReason: true, createdAt: true } }) : [];
  return { ...view(e), devices, timing: await timingOf(db, e), permissions: e.user.permissions.map((p) => p.permissionKey), departmentScope: e.user.scopes.map((s) => s.departmentId), allDepartments: e.user.allDepartments };
}));

/** Administration staff may only edit ordinary employees; privileged accounts belong to Super Administrators. */
async function editable(req: Parameters<typeof scopedEmployee>[0]) {
  const e = await scopedEmployee(req, id(req));
  if (req.auth!.user.roleKey !== SUPER && e.user.roleKey !== 'EMPLOYEE') throw forbidden('Only a Super Administrator can change this account.');
  // The name is also what the Developer signs in with.
  if (e.user.superAdminSlot === DEVELOPER && e.userId !== req.auth!.user.id) throw forbidden('Only the Developer can change this account.');
  return e;
}
employees.put('/:id', can('employees.edit'), route(async (req) => {
  const { timing, ...b } = body(req, zDetails.extend({ timing: zTiming })), old = await editable(req);
  if (req.auth!.departments !== 'ALL' && !req.auth!.departments.includes(b.departmentId ?? '')) throw forbidden('You cannot move an employee to a department you are not authorized for.');
  await db.$transaction(async (tx) => {
    await tx.employee.update({ where: { id: old.id }, data: { ...b, joiningDate: toDbDate(b.joiningDate) } });
    if (fromDbDate(old.joiningDate) !== b.joiningDate) await joiningChanged(tx, { ...old, departmentId: b.departmentId ?? null }, toDbDate(b.joiningDate));
    if (timing && !b.attendanceExempt) await setTiming(tx, req, { employee: { id: old.id, employeeCode: old.employeeCode, departmentId: b.departmentId, workingDays: b.workingDays } }, timing);
  });
  const before: Record<string, unknown> = { ...old, joiningDate: fromDbDate(old.joiningDate) };
  const changed = Object.keys(b).filter((k) => (b as any)[k] !== undefined && JSON.stringify(before[k]) !== JSON.stringify((b as any)[k]));
  await audit(req, { action: 'EMPLOYEE_UPDATED', entity: 'Employee', entityId: old.id, detail: { employeeCode: old.employeeCode, previous: Object.fromEntries(changed.map((k) => [k, before[k]])), current: Object.fromEntries(changed.map((k) => [k, (b as any)[k]])) } });
}));

export function imageMime(b: Buffer) {
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  throw bad('Use a PNG, JPEG or WebP image.');
}
employees.put('/:id/photo', can('employees.edit'), upload.single('file'), route(async (req) => {
  const e = await editable(req);
  if (!req.file) throw bad('Choose an image.');
  const data = { mime: imageMime(req.file.buffer), data: new Uint8Array(req.file.buffer) };
  await db.employeePhoto.upsert({ where: { employeeId: e.id }, create: { employeeId: e.id, ...data }, update: data });
  await audit(req, { action: 'PHOTO_UPDATED', entity: 'Employee', entityId: e.id });
}));

employees.post('/:id/status', can('employees.accounts'), route(async (req) => {
  const b = body(req, z.object({ status: z.enum(['ACTIVE', 'SUSPENDED', 'DEACTIVATED', 'ARCHIVED']), reason: zReason })), e = await scopedEmployee(req, id(req));
  if (e.user.roleKey === SUPER) throw forbidden('Remove the Super Administrator access first. Only the main Super Administrator can do that.');
  if (e.user.status === b.status) throw conflict('The account already has this status.');
  const leaving = b.status === 'DEACTIVATED' || b.status === 'ARCHIVED';
  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: e.userId }, data: { status: b.status } });
    await tx.employee.update({ where: { id: e.id }, data: { leavingDate: leaving ? e.leavingDate ?? toDbDate(localDate()) : b.status === 'ACTIVE' ? null : undefined } });
    if (b.status !== 'ACTIVE') await tx.session.updateMany({ where: { userId: e.userId, revokedAt: null }, data: { revokedAt: now(), revokedReason: 'Your account is no longer active.' } });
    if (leaving) {
      for (const d of await tx.device.findMany({ where: { userId: e.userId, status: { in: ['PENDING', 'APPROVED', 'ACTIVE'] } } })) await revokeDevice(tx, req, d, `Account ${b.status.toLowerCase()}`);
      await tx.leaveRequest.updateMany({ where: { employeeId: e.id, status: 'PENDING' }, data: { status: 'CANCELLED' } });
      await tx.attendanceCorrectionRequest.updateMany({ where: { employeeId: e.id, status: 'PENDING' }, data: { status: 'CANCELLED' } });
    } else await notify(e.userId, { type: 'ACCOUNT_STATUS', title: `Account ${b.status.toLowerCase()}`, body: b.reason }, tx);
    await audit(req, { action: `ACCOUNT_${b.status}`, entity: 'Employee', entityId: e.id, reason: b.reason, detail: { employeeCode: e.employeeCode, previousStatus: e.user.status } }, tx);
  });
}));

/** For good, with everything that belongs to the account. For people who worked at the school, archiving is the better way: it keeps the history in the reports. */
employees.post('/:id/delete', needFeature('delete-account'), requireReauth, route(async (req) => {
  const a = req.auth!; if (a.user.roleKey !== SUPER || a.viewer) throw forbidden('Only a Super Administrator can delete an account.');
  const { reason, code } = body(req, z.object({ reason: zReason, code: z.string().max(20) })), e = await scopedEmployee(req, id(req));
  if (e.userId === a.user.id) throw forbidden('You cannot delete your own account.');
  if (e.user.roleKey === SUPER) throw forbidden('Remove the Super Administrator access first. Only the main Super Administrator can do that.');
  if (code.trim().toUpperCase() !== e.employeeCode) throw bad(`Type the Employee ID ${e.employeeCode} to confirm.`);
  await db.$transaction(async (tx) => {
    await lock(tx, `attendance:${e.id}`); await lock(tx, `user:${e.userId}`);
    const days = await tx.attendanceRecord.count({ where: { employeeId: e.id } }), [{ made }] = await tx.$queryRaw<{ made: string | null }[]>`SELECT msms_delete_account(${e.id}::uuid, ${a.user.id}::uuid, ${reason}, ${now()}::timestamptz)::text AS made`;
    if (!made) throw conflict('This account was already deleted.');
    await audit(req, { action: 'ACCOUNT_DELETED', entity: 'DeletedAccount', entityId: made, reason, detail: { employeeCode: e.employeeCode, fullName: e.fullName, attendanceDays: days } }, tx);
    await security(req, 'ACCOUNT_DELETED', { severity: 'WARNING', identifier: e.employeeCode, detail: { by: a.employee.employeeCode } }, tx);
  });
}));

employees.post('/:id/reset-password', can('employees.accounts'), requireReauth, route(async (req) => {
  const { reason, password: typed } = body(req, z.object({ reason: zReason, password: zTyped })), e = await scopedEmployee(req, id(req));
  if (e.userId === req.auth!.user.id) throw forbidden('Use Account Security to change your own password.');
  if (typed) await checkPasswordRules(typed, e.employeeCode, e.fullName, { strict: e.user.roleKey === SUPER });
  if (e.user.superAdminSlot === 1 && e.userId !== req.auth!.user.id) throw forbidden('Nobody else can reset the password of the main Super Administrator. It can be done on the server computer with ADMIN-TOOLS.');
  if (e.user.superAdminSlot === DEVELOPER) requireOwner(req);
  const password = typed || temporaryPassword(), stored = await storedPassword(password, e.user.roleKey);
  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: e.userId }, data: { ...stored, mustChangePassword: false, tempPasswordExpiresAt: null, passwordChangedAt: now(), failedLoginCount: 0, lockedUntil: null } });
    await tx.session.updateMany({ where: { userId: e.userId, revokedAt: null }, data: { revokedAt: now(), revokedReason: 'Your password was reset by administration.' } });
    await notify(e.userId, { type: 'PASSWORD_CHANGED', title: 'Password reset', body: 'Administration reset your password.' }, tx);
    await security(req, 'PASSWORD_RESET', { userId: e.userId, identifier: e.employeeCode, detail: { by: req.auth!.employee.employeeCode } }, tx);
    await audit(req, { action: 'PASSWORD_RESET', entity: 'Employee', entityId: e.id, reason, detail: { employeeCode: e.employeeCode } }, tx);
  });
  return { employeeCode: e.employeeCode, temporaryPassword: password };
}));

/** Every account's password, for the Accounts page. Needs the administrator's own password again and is recorded. Super Administrators are left out. */
employees.post('/passwords', requireReauth, route(async (req) => {
  if (req.auth!.user.roleKey !== SUPER) throw forbidden('Only a Super Administrator can see passwords.');
  if (!(await passwordsSeen())) throw forbidden('Seeing passwords is switched off. A Super Administrator can switch it on in System Settings, Security.');
  const rows = await db.employee.findMany({ where: { user: { roleKey: { not: SUPER } } }, select: { id: true, user: { select: { passwordEnc: true } } } });
  await audit(req, { action: 'PASSWORDS_VIEWED', entity: 'Employee', detail: { count: rows.length } });
  await security(req, 'PASSWORDS_VIEWED', { severity: 'WARNING' });
  return rows.map((r) => ({ id: r.id, password: readPassword(r.user.passwordEnc) }));
}));

/**
 * Opens another account for looking only, without its password. Nothing can be changed there: attendance marked by an administrator
 * in someone's name would be worthless. The employee is told, and the audit log names the administrator.
 */
employees.post('/:id/view-as', requireReauth, route(async (req) => {
  if (req.auth!.user.roleKey !== SUPER) throw forbidden('Only a Super Administrator can open another account.');
  const e = await scopedEmployee(req, id(req));
  if (e.user.roleKey === SUPER) throw forbidden('The account of a Super Administrator cannot be opened by someone else.');
  await db.session.update({ where: { id: req.auth!.session.id }, data: { viewAsUserId: e.userId } });
  await audit(req, { action: 'ACCOUNT_VIEWED', entity: 'Employee', entityId: e.id, detail: { employeeCode: e.employeeCode } });
  await security(req, 'ACCOUNT_VIEWED', { severity: 'WARNING', userId: e.userId, identifier: e.employeeCode, detail: { by: req.auth!.employee.employeeCode } });
  await notify(e.userId, { type: 'ACCOUNT_STATUS', title: 'Administration opened your account', body: `${req.auth!.employee.fullName} looked at your account. Nothing can be changed this way.` });
}));

employees.post('/:id/unlock', can('employees.accounts'), route(async (req) => {
  const e = await scopedEmployee(req, id(req));
  await db.user.update({ where: { id: e.userId }, data: { lockedUntil: null, failedLoginCount: 0 } });
  await audit(req, { action: 'ACCOUNT_UNLOCKED', entity: 'Employee', entityId: e.id, detail: { employeeCode: e.employeeCode } });
}));

employees.post('/:id/force-logout', can('sessions.manage'), route(async (req) => {
  const e = await editable(req);
  const { count } = await db.session.updateMany({ where: { userId: e.userId, revokedAt: null }, data: { revokedAt: now(), revokedReason: 'Signed out by administration.' } });
  await security(req, 'SESSION_REVOKED', { userId: e.userId, identifier: e.employeeCode, detail: { cause: 'Forced logout', by: req.auth!.employee.employeeCode, count } });
  await audit(req, { action: 'FORCED_LOGOUT', entity: 'Employee', entityId: e.id, detail: { employeeCode: e.employeeCode, count } });
  return { ended: count };
}));

/** Gives or takes Super Administrator access. The person, the attendance and all other records stay. */
employees.post('/:id/super-admin', requireReauth, route(async (req) => {
  requireMain(req);
  const { grant, reason } = body(req, z.object({ grant: z.boolean(), reason: zReason })), e = await scopedEmployee(req, id(req));
  if (e.userId === req.auth!.user.id) throw forbidden('You cannot remove your own access. It can be done on the server computer.');
  if (e.user.superAdminSlot === DEVELOPER) throw forbidden('No Super Administrator can remove the Developer.');
  if (e.user.superAdminSlot === 1) throw forbidden('Nobody can remove the main Super Administrator here.');
  if (grant === (e.user.roleKey === SUPER)) throw conflict(grant ? 'This person is already a Super Administrator.' : 'This person is not a Super Administrator.');
  if (grant && e.user.status !== 'ACTIVE') throw conflict('Activate the account first.');
  await db.$transaction(async (tx) => {
    if (grant) { await tx.userPermission.deleteMany({ where: { userId: e.userId } }); await tx.userDepartmentScope.deleteMany({ where: { userId: e.userId } }); }
    // The readable copy of the password is never kept for a Super Administrator. The authenticator is set up anew each time.
    await tx.user.update({ where: { id: e.userId }, data: { roleKey: grant ? SUPER : 'EMPLOYEE', superAdminSlot: grant ? await freePlace(tx) : null, allDepartments: false, ...(grant ? { passwordEnc: null } : {}), mfaSecretEnc: null, mfaEnabledAt: null, mfaLastCounter: null } });
    await tx.device.updateMany({ where: { userId: e.userId }, data: { mfaVerifiedAt: null, passwordAt: null } });
    if (!grant) for (const d of await tx.device.findMany({ where: { userId: e.userId, second: true, status: { in: ['APPROVED', 'ACTIVE'] } } })) await revokeDevice(tx, req, d, 'Only a Super Administrator may use a second device');
    await tx.session.updateMany({ where: { userId: e.userId, revokedAt: null }, data: { revokedAt: now(), revokedReason: 'Your access level was changed. Please sign in again.' } });
    await security(req, grant ? 'SUPER_ADMIN_ADDED' : 'SUPER_ADMIN_REMOVED', { severity: 'CRITICAL', userId: e.userId, identifier: e.employeeCode, detail: { by: req.auth!.employee.employeeCode } }, tx);
    await audit(req, { action: grant ? 'SUPER_ADMIN_ADDED' : 'SUPER_ADMIN_REMOVED', entity: 'Employee', entityId: e.id, reason, detail: { employeeCode: e.employeeCode } }, tx);
  });
}));

employees.put('/:id/access', can('permissions.manage'), requireReauth, route(async (req) => {
  const grantable = PERMISSIONS.filter((p) => !p.superOnly).map((p) => p.key);
  const b = body(req, z.object({ role: z.enum(['EMPLOYEE', 'ADMIN']), permissions: z.array(z.enum(grantable as [string, ...string[]], 'This permission cannot be granted')).default([]), allDepartments: z.boolean().default(false), departmentIds: z.array(uuid).default([]) }));
  const e = await scopedEmployee(req, id(req));
  if (e.user.roleKey === SUPER) throw forbidden('Only the main Super Administrator can remove this access, with the button on the profile.');
  const admin = b.role === 'ADMIN', old = await db.user.findUniqueOrThrow({ where: { id: e.userId }, include: { permissions: true, scopes: true } });
  await db.$transaction(async (tx) => {
    await tx.userPermission.deleteMany({ where: { userId: e.userId } });
    await tx.userDepartmentScope.deleteMany({ where: { userId: e.userId } });
    await tx.user.update({ where: { id: e.userId }, data: { roleKey: b.role, allDepartments: admin && b.allDepartments } });
    if (admin) {
      await tx.userPermission.createMany({ data: [...new Set(b.permissions)].map((permissionKey) => ({ userId: e.userId, permissionKey, grantedById: req.auth!.user.id })) });
      if (!b.allDepartments) await tx.userDepartmentScope.createMany({ data: [...new Set(b.departmentIds)].map((departmentId) => ({ userId: e.userId, departmentId })) });
    }
    await audit(req, { action: 'PERMISSIONS_CHANGED', entity: 'Employee', entityId: e.id, detail: { employeeCode: e.employeeCode, previous: { role: old.roleKey, permissions: old.permissions.map((p) => p.permissionKey), allDepartments: old.allDepartments, departments: old.scopes.length }, current: { role: b.role, permissions: admin ? b.permissions : [], allDepartments: admin && b.allDepartments, departments: b.departmentIds.length } } }, tx);
  });
}));
