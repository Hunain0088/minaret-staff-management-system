import ExcelJS from 'exceljs';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { fromArp, fromProc, isPrivateMac, normalizeMac } from '../src/lib/mac.js';
import { db } from '../src/db.js';
import { app, enroll, makeEmployee, reauth, table, world, type Person } from './helpers.js';

let admin1: Person, teacher: Person;
beforeAll(async () => { const w = await world(); admin1 = w.admin1; teacher = await enroll(await makeEmployee('MES-0040', { name: 'Address Teacher' }), w.approve); });
const device = () => db.device.findFirstOrThrow({ where: { userId: teacher.userId, status: 'ACTIVE' } });
const mode = async (addressCheck: string) => { await reauth(admin1); const s = (await admin1.phone.get('/settings')).body.data.settings; const r = await admin1.phone.put('/settings', { ...s, security: { ...s.security, addressCheck } }); expect(r.status).toBe(200); };

describe('reading hardware addresses', () => {
  it('from the Linux and Windows tables', () => {
    const proc = 'IP address HW type Flags HW address Mask Device\n192.168.1.7 0x1 0x2 3c:5a:b4:01:02:03 * eth0\n192.168.1.8 0x1 0x0 00:00:00:00:00:00 * eth0\n';
    expect(fromProc(proc, '192.168.1.7')).toBe('3C:5A:B4:01:02:03'); expect(fromProc(proc, '192.168.1.8')).toBeNull(); expect(fromProc(proc, '192.168.1.70')).toBeNull();
    const arp = '\r\nInterface: 192.168.1.20 --- 0xb\r\n  Internet Address      Physical Address      Type\r\n  192.168.1.7           3c-5a-b4-01-02-03     dynamic   \r\n';
    expect(fromArp(arp, '192.168.1.7')).toBe('3C:5A:B4:01:02:03'); expect(fromArp(arp, '192.168.1.20')).toBeNull(); expect(fromArp('No ARP Entries Found.', '192.168.1.7')).toBeNull();
    expect(normalizeMac('ff:ff:ff:ff:ff:ff')).toBeNull(); expect(isPrivateMac('DA:A1:19:00:00:01')).toBe(true); expect(isPrivateMac('3C:5A:B4:01:02:03')).toBe(false);
  });
});
describe('sign-in only from the registered address', () => {
  it('records the address when a device is registered', async () => { expect(await device()).toMatchObject({ macAddress: 'AA:BB:CC:00:00:01', ipAddress: '192.168.10.50' }); });
  it('asks the administrators when the registered phone comes with a new address, and keeps the old one in the history', async () => {
    table.set('192.168.10.50', 'AA:BB:CC:00:00:99'); await db.notification.deleteMany(); const decide = (approve: boolean) => admin1.phone.post(`/devices/${id}/address-decision`, { approve }), { id } = await device(), waiting = async () => (await admin1.phone.get('/devices')).body.data.find((d: any) => d.id === id).addressRequest;
    const ask = async () => expect((await teacher.phone.login(teacher.code, teacher.password)).body.data.stage).toBe('DEVICE_PENDING');
    await ask(); const s = (await teacher.phone.session()).body.data; expect(s.device).toMatchObject({ newAddress: true, verificationCode: (await waiting()).code }); expect(JSON.stringify(s)).not.toContain('AA:BB:CC');
    expect(await waiting()).toMatchObject({ macAddress: 'AA:BB:CC:00:00:99', ipAddress: '192.168.10.50' }); expect(await db.notification.count({ where: { title: 'New address' } })).toBeGreaterThan(0); expect((await teacher.phone.get('/employees/me')).body.error.code).toBe('WRONG_STAGE');
    // Rejected: the old address stays the valid one.
    expect((await decide(false)).status).toBe(200); expect((await teacher.phone.session()).body.error.code).toBe('DEVICE_REJECTED'); expect(await device()).toMatchObject({ macAddress: 'AA:BB:CC:00:00:01', newState: 'REJECTED' }); expect(await waiting()).toBeNull(); expect((await decide(true)).status).toBe(409);
    table.clear(); expect((await teacher.phone.signIn(teacher)).status).toBe(200); expect((await device()).newState).toBeNull();
    // Approved: the phone continues by itself, and nothing old is lost.
    const events = await db.securityEvent.count({ where: { userId: teacher.userId } }); table.set('192.168.10.50', 'AA:BB:CC:00:00:99'); await ask(); expect((await decide(true)).status).toBe(200); expect((await teacher.phone.session()).body.data.stage).toBe('DEVICE_VERIFY'); expect((await teacher.phone.verifyDevice()).body.data.stage).toBe('FULL');
    expect((await device()).macAddress).toBe('AA:BB:CC:00:00:99'); expect(await db.deviceAddress.findMany({ where: { deviceId: id } })).toEqual([expect.objectContaining({ macAddress: 'AA:BB:CC:00:00:01', ipAddress: '192.168.10.50', decidedById: admin1.userId })]); expect(await db.securityEvent.count({ where: { userId: teacher.userId } })).toBeGreaterThan(events);
    // A copy of the browser secret with an approved address still has no key.
    const { Phone } = await import('./helpers.js'), thief = new Phone(); thief.cookies = new Map([...teacher.phone.cookies].filter(([k]) => k.includes('device'))); await thief.login(teacher.code, teacher.password); expect((await thief.verifyDevice()).status).toBe(403);
    await db.device.update({ where: { id }, data: { macAddress: 'AA:BB:CC:00:00:01' } }); table.clear();
  });
  it('refuses when the address cannot be read', async () => { table.set('192.168.10.50', null); expect((await teacher.phone.login(teacher.code, teacher.password)).body.error.code).toBe('DEVICE_ADDRESS'); table.clear(); });
  it('checks again for attendance and when a session moves to another address', async () => {
    expect((await teacher.phone.signIn(teacher)).status).toBe(200);
    table.set('192.168.10.50', 'AA:BB:CC:00:00:99'); const m = await teacher.phone.mark('CHECK_IN'); expect(['DEVICE_ADDRESS', 'CHECK_IN_NOT_ALLOWED', 'NO_SHIFT']).toContain(m.body.error?.code); table.clear();
    // The same phone gets a new IP address from the router: nothing changes for it.
    teacher.phone.ip = '192.168.10.61'; expect((await teacher.phone.get('/attendance/today')).status).toBe(200);
    // The session cookie copied to another device.
    table.set('192.168.10.77', 'AA:BB:CC:00:00:77'); teacher.phone.ip = '192.168.10.77'; expect((await teacher.phone.get('/attendance/today')).body.error.code).toBe('DEVICE_ADDRESS');
    teacher.phone.ip = '192.168.10.50'; expect((await teacher.phone.get('/attendance/today')).status).toBe(401); table.clear();
  });
  it('lets an administrator accept a new address, which the next real sign-in records', async () => {
    const d = await device(); table.set('192.168.10.50', 'AA:BB:CC:00:00:55');
    expect((await admin1.phone.post(`/devices/${d.id}/accept-address`, { reason: 'x' })).status).toBe(400); expect((await admin1.phone.post(`/devices/${d.id}/accept-address`, { reason: 'Phone forgot the Wi-Fi' })).status).toBe(200);
    expect((await teacher.phone.signIn(teacher)).status).toBe(200); expect((await device()).macAddress).toBe('AA:BB:CC:00:00:55');
    const own = await db.device.findFirstOrThrow({ where: { userId: admin1.userId, status: 'ACTIVE' } }); table.clear();
    expect((await admin1.phone.post(`/devices/${own.id}/accept-address`, { reason: 'My own phone' })).status).toBe(403); await db.device.update({ where: { id: d.id }, data: { macAddress: 'AA:BB:CC:00:00:01' } });
  });
  it('can also require the IP address, or be switched off', async () => {
    const { clearSettingsCache } = await import('../src/lib/settings.js'); await mode('MAC_IP'); teacher.phone.ip = '192.168.10.62';
    expect((await teacher.phone.login(teacher.code, teacher.password)).body.data.stage).toBe('DEVICE_PENDING'); expect(await device()).toMatchObject({ newIp: '192.168.10.62', newState: 'PENDING' });
    await mode('OFF'); table.set('192.168.10.62', 'AA:BB:CC:00:00:99'); expect((await teacher.phone.signIn(teacher)).status).toBe(200); table.clear(); teacher.phone.ip = '192.168.10.50'; await mode('MAC'); clearSettingsCache();
  });
});
describe('first password chosen by the Super Administrator', () => {
  const person = { employeeCode: 'MES-0901', fullName: 'Chosen Password', category: 'TEACHER', employmentType: 'PERMANENT', joiningDate: '2026-01-05' };
  it('works at once, and is stored only as a hash and an encrypted copy', async () => {
    expect((await admin1.phone.post('/employees', { ...person, password: 'short' })).status).toBe(400); expect((await admin1.phone.post('/employees', { ...person, password: 'MES-0901-abcdef' })).status).toBe(400);
    const r = await admin1.phone.post('/employees', { ...person, password: 'Blue-Kite-77-Sky' }); expect(r.body.data.temporaryPassword).toBe('Blue-Kite-77-Sky');
    const { Phone } = await import('./helpers.js'), p = new Phone(); expect((await p.login('MES-0901', 'Blue-Kite-77-Sky')).body.data.stage).toBe('DEVICE_REQUEST');
    expect(JSON.stringify([await db.auditLog.findMany(), await db.user.findMany({ select: { passwordHash: true, passwordEnc: true } })])).not.toContain('Blue-Kite');
    await reauth(admin1); const x = await admin1.phone.post(`/employees/${r.body.data.id}/reset-password`, { reason: 'Forgot it', password: 'Green-River-88-Hill' }); expect(x.body.data.temporaryPassword).toBe('Green-River-88-Hill');
  });
  it('is only for those who may create accounts', async () => { expect((await teacher.phone.post('/employees', { ...person, employeeCode: 'MES-0902', password: 'Blue-Kite-77-Sky' })).status).toBeGreaterThanOrEqual(401); });
});
describe('Excel', () => {
  const file = async (p: string, who = admin1) => { const r = await request(app).get(`/api${p}`).set('X-Forwarded-For', '192.168.10.50').set('Cookie', [...who.phone.cookies].map(([k, v]) => `${k}=${v}`).join('; ')).buffer(true).parse((s, cb) => { const b: Buffer[] = []; s.on('data', (d) => b.push(d)); s.on('end', () => cb(null, Buffer.concat(b))); }); expect(r.status, p).toBe(200); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(r.body); return wb; };
  const send = async (wb: ExcelJS.Workbook, commit: boolean) => { const { ORIGIN } = await import('./helpers.js'); return request(app).post('/api/employees/import').set('X-Forwarded-For', '192.168.10.50').set('Cookie', [...admin1.phone.cookies].map(([k, v]) => `${k}=${v}`).join('; ')).set('Origin', ORIGIN).set('X-CSRF-Token', admin1.phone.csrf).field('commit', String(commit)).attach('file', Buffer.from(await wb.xlsx.writeBuffer()), 'staff.xlsx'); };
  it('imports staff from the filled template', async () => {
    const wb = await file('/employees/import-template'), ws = wb.getWorksheet('Employees')!; expect(ws.getRow(1).values).toContain('Full Name'); expect(ws.getCell('E2').dataValidation.type).toBe('list');
    ws.getRow(2).values = ['MES-0910', 'Excel Person', '0300 1234567', '', 'Teacher', 'Permanent', new Date('2026-02-03T00:00:00Z')]; ws.getRow(3).values = ['MES-0911', 'Second Person', '', '', 'Support', 'Contract', '05/02/2026', 'No Such Department'];
    const bad = await send(wb, true); expect(bad.body.data).toMatchObject({ committed: false, total: 2, errors: [{ row: 3 }] }); expect(await db.employee.count({ where: { employeeCode: 'MES-0910' } })).toBe(0);
    ws.getCell('H3').value = null; const ok = await send(wb, true); expect(ok.body.data).toMatchObject({ committed: true, valid: 2 });
    const e = await db.employee.findUniqueOrThrow({ where: { employeeCode: 'MES-0910' } }); expect(e).toMatchObject({ fullName: 'Excel Person', category: 'TEACHER', phone: '0300 1234567' }); expect(e.joiningDate.toISOString()).toBe('2026-02-03T00:00:00.000Z');
  });
  it('writes real dates, times and numbers', async () => {
    const ws = (await file('/employees/export?format=xlsx')).worksheets[0], head = ws.getRow(4).values as string[], col = head.indexOf('Joined'); let row = 0; ws.eachRow((r, n) => { if (r.values && (r.values as any[]).includes('MES-0910')) row = n; });
    expect(ws.getCell(row, col).value).toEqual(new Date('2026-02-03T00:00:00.000Z')); expect(ws.getCell(row, col).numFmt).toBe('dd/mm/yyyy');
    expect((await file('/attendance/mine/export?from=2026-01-01&to=2026-01-31')).worksheets[0].getRow(4).values).toContain('Late by');
    expect((await file('/reports/devices?from=2020-01-01&to=2021-01-01&format=xlsx')).worksheets[0].getRow(4).values).toContain('MAC address');
  });
  it('gives files to administration within its permissions, never to an employee', async () => {
    const range = 'from=2026-01-01&to=2026-01-31'; await teacher.phone.signIn(teacher); expect((await teacher.phone.get(`/attendance/mine?${range}`)).status).toBe(200); expect((await teacher.phone.get(`/attendance/mine/export?${range}`)).status).toBe(403);
    expect((await teacher.phone.get(`/reports/daily?${range}&format=xlsx`)).status).toBe(403);
    await db.user.update({ where: { id: teacher.userId }, data: { roleKey: 'ADMIN', allDepartments: true } }); await db.userPermission.createMany({ data: ['reports.view', 'employees.view', 'employees.export'].map((permissionKey) => ({ userId: teacher.userId, permissionKey, grantedById: admin1.userId })), skipDuplicates: true });
    expect((await teacher.phone.get(`/reports/daily?${range}`)).status).toBe(200); for (const f of ['xlsx', 'csv', 'pdf']) for (const p of [`/reports/daily?${range}&format=${f}`, `/employees/export?format=${f}`]) expect([p, (await teacher.phone.get(p)).status]).toEqual([p, 200]);
    // What the role may not see, it may not download either.
    expect((await teacher.phone.get(`/reports/security?${range}&format=xlsx`)).status).toBe(403);
  });
});
