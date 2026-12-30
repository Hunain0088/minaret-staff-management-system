/**
 * The first Super Administrator, and the way back in when that person lost the phone. Both work only through the private settings of the
 * cloud host. There is no page for it on the website.
 *   FIRST_ADMIN_ID, FIRST_ADMIN_NAME, FIRST_ADMIN_PASSWORD   used once, while there is no Super Administrator
 *   RECOVER_ADMIN = "MES-0001 a-new-long-password"           used once for each new value
 *   REMOVE_DEVELOPER = "DEV-0001"                         closes the account of the Developer, which nobody can remove on the website
 */
import { db } from '../db.js';
import { audit } from '../lib/audit.js';
import { localDate, now } from '../lib/clock.js';
import { sha256 } from '../lib/crypto.js';
import { storedPassword } from '../lib/passwords.js';
import { SUPER } from '../lib/permissions.js';
import { DEVELOPER } from '../lib/features.js';
import { getState, setState } from '../lib/settings.js';
import { SETUP } from '../modules/auth.js';
import { revokeDevice } from '../modules/devices.js';
import { createEmployee } from '../modules/employees.js';

const MIN = 16;
export async function prepareAdmin(e: Record<string, string | undefined> = process.env, say: (m: string) => void = console.log) {
  const open = (tx: { systemSetting: typeof db.systemSetting }, id: string) => tx.systemSetting.upsert({ where: { key: SETUP }, create: { key: SETUP, value: id }, update: { value: id } });
  const [code = '', ...rest] = (e.RECOVER_ADMIN ?? '').trim().split(/\s+/), fresh = rest.join(' ');
  if (code) {
    const mark = sha256(`${code} ${fresh}`), p = await db.employee.findUnique({ where: { employeeCode: code.toUpperCase() }, include: { user: true } });
    if ((await getState('recovery')) === mark) say('RECOVER_ADMIN was used before. Remove it from the settings.');
    else if (p?.user.roleKey !== SUPER || fresh.length < MIN) say(`RECOVER_ADMIN was not used: it needs the ID of a Super Administrator and a password of at least ${MIN} characters.`);
    else {
      const stored = await storedPassword(fresh, SUPER);
      await db.$transaction(async (tx) => {
        for (const d of await tx.device.findMany({ where: { userId: p.userId, status: { in: ['PENDING', 'APPROVED', 'ACTIVE'] } } })) await revokeDevice(tx, null, d, 'Account recovery by the owner of the server');
        await tx.user.update({ where: { id: p.userId }, data: { ...stored, status: 'ACTIVE', failedLoginCount: 0, lockedUntil: null, mfaSecretEnc: null, mfaEnabledAt: null, mfaLastCounter: null, passwordChangedAt: now() } });
        await tx.session.updateMany({ where: { userId: p.userId, revokedAt: null }, data: { revokedAt: now(), revokedReason: 'Account recovery' } });
        await audit(null, { action: 'ACCOUNT_RECOVERED', entity: 'Employee', entityId: p.id, detail: { employeeCode: p.employeeCode } }, tx); await open(tx as never, p.userId);
      });
      await setState('recovery', mark); say(`The account ${p.employeeCode} was recovered. Sign in, then remove RECOVER_ADMIN from the settings.`);
    }
  }
  const gone = (e.REMOVE_DEVELOPER ?? '').trim().toUpperCase();
  if (gone) {
    const p = await db.employee.findUnique({ where: { employeeCode: gone }, include: { user: true } });
    if (p?.user.superAdminSlot !== DEVELOPER) say('REMOVE_DEVELOPER was not used: there is no Developer with this ID. Remove it from the settings.');
    else {
      await db.$transaction(async (tx) => {
        for (const d of await tx.device.findMany({ where: { userId: p.userId, status: { in: ['PENDING', 'APPROVED', 'ACTIVE'] } } })) await revokeDevice(tx, null, d, 'Removed by the owner of the server');
        await tx.user.update({ where: { id: p.userId }, data: { roleKey: 'EMPLOYEE', superAdminSlot: null, status: 'ARCHIVED', mfaSecretEnc: null, mfaEnabledAt: null, mfaLastCounter: null } });
        await tx.session.updateMany({ where: { userId: p.userId, revokedAt: null }, data: { revokedAt: now(), revokedReason: 'Your access level was changed.' } });
        await audit(null, { action: 'DEVELOPER_REMOVED', entity: 'Employee', entityId: p.id, detail: { employeeCode: gone } }, tx);
      });
      say(`The Developer ${gone} was removed. Remove REMOVE_DEVELOPER from the settings.`);
    }
  }
  if (await db.user.count({ where: { roleKey: SUPER } })) return;
  const id = (e.FIRST_ADMIN_ID ?? '').trim().toUpperCase(), name = (e.FIRST_ADMIN_NAME ?? '').trim().replace(/\s+/g, ' '), pw = (e.FIRST_ADMIN_PASSWORD ?? '').trim();
  if (!/^MES-\d{4,}$/.test(id) || name.length < 2 || pw.length < MIN) return say(`There is no Super Administrator yet. Set FIRST_ADMIN_ID (for example MES-0001), FIRST_ADMIN_NAME and FIRST_ADMIN_PASSWORD (at least ${MIN} characters).`);
  await db.$transaction(async (tx) => {
    const p = await createEmployee(tx, { employeeCode: id, fullName: name, password: pw, role: SUPER, superAdminSlot: 1, phone: null, email: null, category: 'ADMINISTRATIVE', employmentType: 'PERMANENT', joiningDate: localDate(), departmentId: null, designationId: null, workingDays: [], attendanceExempt: true });
    await open(tx as never, (await tx.employee.findUniqueOrThrow({ where: { id: p.id } })).userId);
    await audit(null, { action: 'SUPER_ADMIN_CREATED', entity: 'Employee', entityId: p.id, detail: { employeeCode: id, slot: 1 } }, tx);
  });
  say(`The first Super Administrator ${id} was created.`);
}
