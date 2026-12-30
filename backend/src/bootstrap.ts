import { readFile } from 'node:fs/promises';
import { db } from './db.js';
import { env, isCloud } from './env.js';
import { localDate, toDbDate } from './lib/clock.js';
import { assertSensibleAllowRange, parseCidr } from './lib/net.js';
import { PERMISSIONS, ROLES } from './lib/permissions.js';
import { getState, setState } from './lib/settings.js';
import { POLICIES } from './policies.js';

const LEAVE_TYPES = ['Casual Leave', 'Sick Leave', 'Annual Leave', 'Emergency Leave', 'Unpaid Leave', 'Other Authorized Leave'];

/** The same rules, where they differ for a portal on the internet. */
const inCloud = <T extends { body: string }>(p: T): T => ({ ...p, body: p.body
  .replace('and that the device is connected to the school network.', 'and, for attendance, that the device is connected to the school internet.')
  .replace(', and the hardware (MAC) address of the device on the school Wi-Fi.', '.').replace('the network (IP) address used.', 'and the internet (IP) address used.')
  .replace('Super Administrators can see the password of a staff account; each look is recorded.', 'When the school has switched this on, Super Administrators can see the password of a staff account; each look is recorded.')
  .replace('leave requests and correction requests.', 'leave requests and correction requests. When the school has switched this on, also an encrypted copy of your password that Super Administrators can look up.') });
/** Creates reference data. Never creates accounts, passwords or sample staff. Safe to run on every start. */
export async function bootstrap() {
  for (const r of ROLES) await db.role.upsert({ where: { key: r.key }, create: r, update: { name: r.name, description: r.description } });
  const known = new Set((await db.permission.findMany()).map((p) => p.key));
  for (const { adminDefault, ...p } of PERMISSIONS) {
    await db.permission.upsert({ where: { key: p.key }, create: p, update: p });
    if (adminDefault && !known.has(p.key)) await db.rolePermission.create({ data: { roleKey: 'ADMIN', permissionKey: p.key } });
  }
  for (const p of isCloud() ? POLICIES.map(inCloud) : POLICIES) await db.policy.upsert({ where: { slug: p.slug }, create: p, update: {} });
  // The official logo, stored byte for byte. A logo uploaded later in Settings is never replaced.
  if (!(await db.brandAsset.count({ where: { key: 'logo' } }))) {
    const file = await readFile(new URL('../assets/logo.png', import.meta.url)).catch(() => null);
    if (file) await db.brandAsset.create({ data: { key: 'logo', mime: 'image/png', data: new Uint8Array(file) } });
  }
  if (!(await getState('initialized'))) {
    // Allocations start at zero on purpose: the school's leave policy has not been supplied.
    await db.leaveType.createMany({ data: LEAVE_TYPES.map((name) => ({ name, tracksBalance: !['Unpaid Leave', 'Other Authorized Leave'].includes(name) })), skipDuplicates: true });
    const nets = env.INITIAL_AUTHORIZED_NETWORKS.split(',').map((s) => s.trim()).filter(Boolean);
    for (const n of nets) { assertSensibleAllowRange(n); await db.authorizedNetwork.create({ data: { cidr: parseCidr(n).cidr, label: 'Initial network (from server configuration)' } }); }
    // The cloud starts empty, so the school's usual day is prepared. It can be changed for each department and person.
    if (isCloud() && !(await db.shift.count())) {
      const from = toDbDate(localDate()), s = await db.shift.create({ data: { name: 'Standard shift', type: 'MORNING', versions: { create: { effectiveFrom: from, startTime: '07:40', endTime: '14:00', graceMinutes: 5, earlyLeaveMinutes: 5, minWorkMinutes: 330, halfDayMinutes: 180, checkInOpensMinutes: 120, checkOutClosesMinutes: 240, workingDays: [1, 2, 3, 4, 5, 6] } } } });
      await db.shiftAssignment.create({ data: { shiftId: s.id, scope: 'ALL', kind: 'REGULAR', effectiveFrom: from } });
    }
    await setState('initialized', new Date().toISOString());
  }
}
