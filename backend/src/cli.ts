/** Local server commands. Anyone able to run these already controls the server, so no web sign-in is involved. Everything is audited. */
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { bootstrap } from './bootstrap.js';
import { db } from './db.js';
import { env } from './env.js';
import { audit } from './lib/audit.js';
import { localDate, now } from './lib/clock.js';
import { temporaryPassword } from './lib/crypto.js';
import { checkPasswordRules, storedPassword } from './lib/passwords.js';
import { assertSensibleAllowRange, parseCidr } from './lib/net.js';
import { keepAddress } from './lib/mac.js';
import { getSettings } from './lib/settings.js';
import { SUPER } from './lib/permissions.js';
import { createBackup, restoreFile } from './modules/backup.js';
import { approveDevice, revokeDevice } from './modules/devices.js';
import { createEmployee, zCode } from './modules/employees.js';

const { positionals: [command], values: v } = parseArgs({ allowPositionals: true, options: { id: { type: 'string' }, name: { type: 'string' }, code: { type: 'string' }, cidr: { type: 'string' }, label: { type: 'string' }, file: { type: 'string' }, mode: { type: 'string' }, yes: { type: 'boolean' } } });
const need = (k: 'id' | 'name' | 'cidr' | 'file' | 'code') => { if (!v[k]) throw new Error(`--${k} is required`); return v[k]!; };
const find = async () => { const e = await db.employee.findUnique({ where: { employeeCode: need('id').toUpperCase() }, include: { user: true } }); if (!e) throw new Error(`No employee with ID ${v.id}`); return e; };
const confirm = async (q: string) => { if (v.yes) return; const r = createInterface({ input: process.stdin, output: process.stdout }); const a = await r.question(`${q} Type YES to continue: `); r.close(); if (a !== 'YES') throw new Error('Cancelled'); };
const typed = async (code: string, name: string) => { const p = process.env.MSMS_NEW_PASSWORD; delete process.env.MSMS_NEW_PASSWORD; if (p) try { await checkPasswordRules(p, code, name, { easy: process.env.MSMS_EASY_PASSWORD === 'YES', strict: true }); } catch (e) { throw Object.assign(e as Error, { exit: 3 }); } return p || undefined; };
const show = (code: string, pw: string) => console.log(`\n  Employee ID:         ${code}\n  Password:            ${pw}\n\n  Write it down now. It can be changed on the profile page after signing in.\n`);

const commands: Record<string, [string, () => Promise<void>]> = {
  'create-super-admin': ['--id MES-0001 --name "Full Name"   Create a Super Administrator (at most two)', async () => {
    const code = zCode.parse(need('id')), used = (await db.user.findMany({ where: { roleKey: SUPER } })).map((u) => u.superAdminSlot);
    const slot = [1, 2].find((s) => !used.includes(s));
    if (!slot) throw new Error('Two Super Administrators already exist, which is the most allowed. Create a School Administration account instead.');
    if (await db.employee.count({ where: { employeeCode: code } })) throw new Error(`Employee ID ${code} is already in use.`);
    const password = await typed(code, need('name'));
    const r = await db.$transaction(async (tx) => {
      const e = await createEmployee(tx, { employeeCode: code, fullName: need('name'), password, role: SUPER, superAdminSlot: slot, phone: null, email: null, category: 'ADMINISTRATIVE', employmentType: 'PERMANENT', joiningDate: localDate(), departmentId: null, designationId: null, workingDays: [], attendanceExempt: true });
      await audit(null, { action: 'SUPER_ADMIN_CREATED', entity: 'Employee', entityId: e.id, detail: { employeeCode: code, slot } }, tx);
      return e;
    });
    show(code, r.temporaryPassword);
  }],
  'create-admin': ['--id MES-0003 --name "Full Name"     Create a School Administration account', async () => {
    const code = zCode.parse(need('id').toUpperCase()), password = await typed(code, need('name'));
    if (await db.employee.count({ where: { employeeCode: code } })) throw new Error(`Employee ID ${code} is already in use.`);
    const r = await db.$transaction(async (tx) => {
      const e = await createEmployee(tx, { employeeCode: code, fullName: need('name'), role: 'ADMIN', password, phone: null, email: null, category: 'ADMINISTRATIVE', employmentType: 'PERMANENT', joiningDate: localDate(), departmentId: null, designationId: null, workingDays: [], attendanceExempt: false });
      await tx.user.update({ where: { id: (await tx.employee.findUniqueOrThrow({ where: { id: e.id } })).userId }, data: { allDepartments: true } });
      await audit(null, { action: 'ACCOUNT_CREATED', entity: 'Employee', entityId: e.id, detail: { employeeCode: code, role: 'ADMIN' } }, tx);
      return e;
    });
    show(code, r.temporaryPassword);
    console.log('  This account sees all departments. Permissions can be changed on the profile, Access tab.\n');
  }],
  'next-id': ['                                    Show the next free Employee ID', async () => { const n = (await db.employee.findMany({ where: { employeeCode: { startsWith: 'MES-' } }, select: { employeeCode: true } })).map((e) => Number(e.employeeCode.slice(4)) || 0); console.log(`  Next free Employee ID: MES-${String(Math.max(0, ...n) + 1).padStart(4, '0')}`); }],
  'remove-super-admin': ['--id MES-0002                       Turn a Super Administrator into an ordinary employee', async () => {
    const e = await find();
    if (e.user.roleKey !== SUPER) throw new Error('This is not a Super Administrator.');
    await confirm(`${e.fullName} will lose all administrator access.`);
    await db.$transaction(async (tx) => {
      await tx.user.update({ where: { id: e.userId }, data: { roleKey: 'EMPLOYEE', superAdminSlot: null, mfaSecretEnc: null, mfaEnabledAt: null, mfaLastCounter: null } });
      await tx.session.updateMany({ where: { userId: e.userId, revokedAt: null }, data: { revokedAt: now(), revokedReason: 'Your access level was changed.' } });
      // Somebody must always hold the main place.
      if (e.user.superAdminSlot === 1) await tx.user.updateMany({ where: { superAdminSlot: 2 }, data: { superAdminSlot: 1 } });
      await audit(null, { action: 'SUPER_ADMIN_REMOVED', entity: 'Employee', entityId: e.id, detail: { employeeCode: e.employeeCode } }, tx);
    });
    console.log('Done.');
  }],
  'pending-devices': ['                                    List devices waiting for approval', async () => {
    const rows = await db.device.findMany({ where: { status: 'PENDING' }, include: { request: true, user: { include: { employee: true } } } });
    console.table(rows.map((d) => ({ employee: d.user.employee?.employeeCode, name: d.user.employee?.fullName, device: d.label, system: d.platform, code: d.request?.verificationCode })));
  }],
  'approve-device': ['--id MES-0001 --code ABC234          Approve a device; the code is shown on that device', async () => {
    const e = await find(), d = await db.device.findFirst({ where: { userId: e.userId, status: 'PENDING' }, include: { request: true } });
    if (!d) throw new Error('No device is waiting for approval for this employee.');
    if (d.request?.verificationCode !== need('code').toUpperCase()) throw new Error('The verification code does not match the one shown on the device.');
    await db.$transaction(async (tx) => {
      await approveDevice(tx, null, d);
      await tx.deviceRegistrationRequest.update({ where: { deviceId: d.id }, data: { status: 'APPROVED', decidedAt: now(), decisionReason: 'Approved on the server' } });
      await audit(null, { action: 'DEVICE_APPROVED', entity: 'Device', entityId: d.id, detail: { employeeCode: e.employeeCode, label: d.label } }, tx);
    });
    console.log('Approved. The device continues by itself.');
  }],
  'recover-account': ['--id MES-0001                        New password; removes device and authenticator', async () => {
    const e = await find(), pw = temporaryPassword(), stored = await storedPassword(pw, e.user.roleKey);
    await confirm(`The device and authenticator of ${e.fullName} will be removed.`);
    await db.$transaction(async (tx) => {
      for (const d of await tx.device.findMany({ where: { userId: e.userId, status: { in: ['PENDING', 'APPROVED', 'ACTIVE'] } } })) await revokeDevice(tx, null, d, 'Account recovery on the server');
      await tx.user.update({ where: { id: e.userId }, data: { status: 'ACTIVE', ...stored, mustChangePassword: false, tempPasswordExpiresAt: null, failedLoginCount: 0, lockedUntil: null, mfaSecretEnc: null, mfaEnabledAt: null, mfaLastCounter: null } });
      await tx.session.updateMany({ where: { userId: e.userId, revokedAt: null }, data: { revokedAt: now(), revokedReason: 'Account recovery' } });
      await audit(null, { action: 'ACCOUNT_RECOVERED', entity: 'Employee', entityId: e.id, detail: { employeeCode: e.employeeCode } }, tx);
    });
    show(e.employeeCode, pw);
  }],
  'list-networks': ['                                    Show authorized networks', async () => { console.table((await db.authorizedNetwork.findMany()).map(({ cidr, label, kind, enabled }) => ({ cidr, label, kind, enabled }))); }],
  'allow-network': ['--cidr 192.168.10.0/24 [--label ".."] Authorize a network (recovers from a lockout)', async () => {
    assertSensibleAllowRange(need('cidr'));
    const cidr = parseCidr(v.cidr!).cidr, data = { label: v.label ?? 'Added on the server', kind: 'ALLOW' as const, enabled: true };
    await db.authorizedNetwork.upsert({ where: { cidr }, create: { cidr, ...data }, update: data });
    await audit(null, { action: 'NETWORK_CONFIGURATION_CHANGED', entity: 'AuthorizedNetwork', detail: { added: cidr } });
    console.log(`${cidr} is authorized. It takes effect within 10 seconds.`);
  }],
  'address-check': ['--mode MAC | MAC_IP | OFF             What must match the registered phone (recovers from a lockout)', async () => {
    const mode = z.enum(['OFF', 'MAC', 'MAC_IP']).parse(v.mode?.toUpperCase()), value = { ...(await getSettings()).security, addressCheck: mode };
    await db.systemSetting.upsert({ where: { key: 'security' }, create: { key: 'security', value }, update: { value } });
    await audit(null, { action: 'SETTINGS_CHANGED', entity: 'SystemSetting', detail: { addressCheck: mode } });
    console.log(`Address check: ${mode}. It takes effect within 10 seconds.`);
  }],
  'accept-address': ['--id MES-0001                        Forget the recorded Wi-Fi address; the next sign-in records the new one', async () => {
    const e = await find(), list = await db.device.findMany({ where: { userId: e.userId, status: { in: ['APPROVED', 'ACTIVE'] } } }), count = list.length;
    for (const d of list) { await keepAddress(db, d); await db.device.update({ where: { id: d.id }, data: { macAddress: null, ipAddress: null, addressSetAt: null, newMac: null, newIp: null, newCode: null, newAt: null, newState: null } }); }
    await audit(null, { action: 'DEVICE_ADDRESS_RESET', entity: 'Employee', entityId: e.id, detail: { employeeCode: e.employeeCode } });
    console.log(count ? `Done. ${e.fullName} can sign in on the registered device.` : 'This employee has no registered device.');
  }],
  backup: ['                                    Create a backup now', async () => { const b = await createBackup('MANUAL'); await audit(null, { action: 'BACKUP_CREATED', entity: 'BackupRecord', entityId: b.id, detail: { fileName: b.fileName } }); console.log(`Created ${b.fileName}`); }],
  restore: ['--file msms-daily-....msmsbak        Replace the database with a backup', async () => {
    const file = path.isAbsolute(need('file')) ? v.file! : path.join(env.BACKUP_DIR, v.file!);
    await confirm('All current data will be replaced by this backup. A safety backup is made first.');
    await restoreFile(file);
    await audit(null, { action: 'DATABASE_RESTORED', entity: 'BackupRecord', detail: { fileName: path.basename(file) } });
    console.log('Restored. If the backup came from an older version, run the migrations now, then restart the application.');
  }],
};

const c = command && Object.hasOwn(commands, command) ? commands[command] : null;
if (!c) {
  console.log('Minaret Staff Management - server commands\n\n' + Object.entries(commands).map(([k, [d]]) => `  ${k.padEnd(20)} ${d}`).join('\n'));
  process.exit(command ? 1 : 0);
}
try { await bootstrap(); await c[1](); } catch (e) { console.error(`Error: ${(e as Error).message}`); process.exitCode = (e as { exit?: number }).exit ?? 1; } finally { await db.$disconnect(); }
