import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { env } from '../src/env.js';
import { prepareAdmin } from '../src/cloud/admin.js';
import { bootstrap } from '../src/bootstrap.js';
import { clearNetworkCache } from '../src/lib/net.js';
import { clearSettingsCache } from '../src/lib/settings.js';
import { app, at, db, enroll, Phone, totp, type Person } from './helpers.js';

const HOME = '39.40.1.2', SCHOOL_IP = '111.88.7.6', KEY = 'k'.repeat(40), PW = 'Setup-Password-9281-xyz';
const err = (r: any) => r.body.error?.code;
/** A visitor as the host's front door presents it. */
class Visitor extends Phone { constructor(public from = HOME) { super(); } override call(m: any, p: string, b?: unknown, h: Record<string, string> = {}) { return super.call(m, p, b, { 'CF-Connecting-IP': this.from, ...h }); } }
let main: Person, t: Person;
beforeAll(async () => {
  Object.assign(env, { DEPLOYMENT: 'cloud', CLIENT_IP_HEADER: 'cf-connecting-ip', BACKUP_PULL_KEY: KEY, INITIAL_AUTHORIZED_NETWORKS: '' }); clearSettingsCache(); await at('2026-02-02', '07:30'); await bootstrap();
});
afterAll(() => { Object.assign(env, { DEPLOYMENT: 'local', CLIENT_IP_HEADER: '', BACKUP_PULL_KEY: '' }); });

describe('first Super Administrator', () => {
  const said: string[] = [], say = (m: string) => void said.push(m), e = { FIRST_ADMIN_ID: 'MES-0001', FIRST_ADMIN_NAME: 'Main Person', FIRST_ADMIN_PASSWORD: PW };
  it('comes only from the private settings, once', async () => {
    await prepareAdmin({ ...e, FIRST_ADMIN_PASSWORD: 'short' }, say); expect(await db.user.count()).toBe(0);
    await prepareAdmin(e, say); await prepareAdmin({ ...e, FIRST_ADMIN_ID: 'MES-0009' }, say); expect(await db.user.count()).toBe(1); expect(said.join()).not.toContain(PW);
    expect(await db.user.findFirst()).toMatchObject({ roleKey: 'SUPER_ADMIN', superAdminSlot: 1, passwordEnc: null });
  });
  it('registers the first device without approval, then needs the authenticator, and later devices need approval', async () => {
    const p = new Visitor(), id = (await db.user.findFirstOrThrow()).id; expect((await p.login('main person', PW)).body.data.stage).toBe('DEVICE_REQUEST');
    await p.post('/auth/device/request', { label: 'Office laptop', platform: 'Windows / Chrome' }); expect((await p.session()).body.data.stage).toBe('DEVICE_ENROLL');
    expect((await p.post('/auth/device/enroll/verify', p.create((await p.post('/auth/device/enroll/options')).body.data))).body.data.stage).toBe('MFA_SETUP'); await p.session(); expect(err(await p.get('/employees'))).toBe('WRONG_STAGE');
    main = { id: '', userId: id, code: 'MES-0001', password: PW, phone: p, lastStep: 0, secret: (await p.post('/auth/mfa/setup')).body.data.secret }; expect((await p.post('/auth/mfa/verify', { code: totp(main) })).body.data.stage).toBe('FULL'); await p.session();
    expect((await p.get('/employees')).status).toBe(200);
    const q = new Visitor(); await q.login('MES-0001', PW); await q.post('/auth/device/request', { label: 'Stranger' }); expect((await q.session()).body.data.stage).toBe('DEVICE_PENDING'); expect((await db.device.findFirstOrThrow({ where: { label: 'Stranger' } })).status).toBe('PENDING');
  });
});
describe('portal on the internet', () => {
  it('opens from anywhere, but believes only the front door about the address', async () => {
    expect((await request(app).get('/api/public/address').set('CF-Connecting-IP', HOME).set('X-Forwarded-For', SCHOOL_IP)).body.data.ip).toBe(HOME);
    expect((await request(app).get('/api/public/config')).status).toBe(403); expect((await request(app).get('/api/public/config').set('CF-Connecting-IP', HOME)).body.data.cloud).toBe(true); expect((await request(app).get('/api/employees').set('CF-Connecting-IP', HOME)).status).toBe(401);
  });
  it('by itself never stores or shows a password that can be read', async () => {
    const r = await main.phone.post('/employees', { employeeCode: 'MES-0100', fullName: 'Ayesha Malik', category: 'TEACHER', employmentType: 'PERMANENT', joiningDate: '2026-01-05', password: 'Blue-Kite-77-Sky' }); expect(r.status).toBe(200); expect(await db.user.count({ where: { passwordEnc: { not: null } } })).toBe(0);
    await main.phone.post('/auth/reauth', { password: PW }); expect((await main.phone.post('/employees/passwords')).status).toBe(403);
  });
  it('keeps a copy only while a Super Administrator has switched it on, and erases it afterwards', async () => {
    const set = async (seePasswords: boolean) => { await main.phone.post('/auth/reauth', { password: PW }); const { settings } = (await main.phone.get('/settings')).body.data; return main.phone.put('/settings', { ...settings, security: { ...settings.security, seePasswords } }); };
    const seen = async () => (await main.phone.post('/employees/passwords')), copies = () => db.user.count({ where: { passwordEnc: { not: null } } }), e = await db.employee.findUniqueOrThrow({ where: { employeeCode: 'MES-0100' } });
    expect((await set(true)).status).toBe(200); expect((await request(app).get('/api/public/config').set('CF-Connecting-IP', HOME)).body.data.passwordsSeen).toBe(true);
    // A password set before is not known to anybody.
    expect((await seen()).body.data).toEqual([{ id: e.id, password: null }]);
    expect((await main.phone.post(`/employees/${e.id}/reset-password`, { reason: 'Test of the copy', password: 'Blue-Kite-77-Sky' })).status).toBe(200); expect((await seen()).body.data).toEqual([{ id: e.id, password: 'Blue-Kite-77-Sky' }]);
    const u = await db.user.findUniqueOrThrow({ where: { id: e.userId } }); expect(u.passwordEnc).not.toContain('Blue-Kite'); expect((await db.user.findUniqueOrThrow({ where: { id: main.userId } })).passwordEnc).toBeNull(); expect(await db.auditLog.count({ where: { action: 'PASSWORDS_VIEWED' } })).toBe(2);
    expect((await set(false)).status).toBe(200); expect(await copies()).toBe(0); expect((await seen()).status).toBe(403);
  });
  it('approves a device by its key, without any MAC address', async () => {
    const e = await db.employee.findUniqueOrThrow({ where: { employeeCode: 'MES-0100' } }), approve = async (id: string) => { expect((await main.phone.post(`/devices/${id}/decision`, { approve: true })).status).toBe(200); };
    t = await enroll({ id: e.id, userId: e.userId, code: 'MES-0100', temp: 'Blue-Kite-77-Sky', password: 'Blue-Kite-77-Sky' } as never, approve, new Visitor()); expect((await t.phone.get('/employees/me')).status).toBe(200); expect((await db.device.findFirstOrThrow({ where: { userId: e.userId, status: 'ACTIVE' } })).macAddress).toBeNull();
    // Another internet address is normal for a phone.
    (t.phone as Visitor).from = '39.40.9.9'; expect((await t.phone.signIn(t)).body.data.stage).toBe('FULL');
    // The list of connected devices follows the person and says who is on the school internet.
    await db.authorizedNetwork.create({ data: { cidr: `${SCHOOL_IP}/32`, label: 'School internet', kind: 'ALLOW', enabled: true } }); const here = async () => (await main.phone.get('/network')).body.data.connected.find((x: any) => x.employeeCode === 'MES-0100');
    const away = await here(); expect(away).toMatchObject({ ip: '39.40.9.9', atSchool: false }); expect(away.deviceId).toBe((await db.device.findFirstOrThrow({ where: { userId: e.userId, status: 'ACTIVE' } })).id);
    (t.phone as Visitor).from = SCHOOL_IP; await t.phone.get('/employees/me'); expect(await here()).toMatchObject({ ip: SCHOOL_IP, atSchool: true }); (t.phone as Visitor).from = '39.40.9.9'; await db.authorizedNetwork.deleteMany(); clearNetworkCache();
    const copy = new Visitor(); copy.cookies = new Map([...t.phone.cookies].filter(([k]) => k.includes('device'))); await copy.login('MES-0100', 'Blue-Kite-77-Sky'); expect((await copy.verifyDevice()).status).toBe(403);
  });
  it('refuses another account in the same browser, but not other people behind the same internet address', async () => {
    const mk = async (code: string, fullName: string) => { await main.phone.post('/auth/reauth', { password: PW }); const r = await main.phone.post('/employees', { employeeCode: code, fullName, category: 'TEACHER', employmentType: 'PERMANENT', joiningDate: '2026-01-05', password: 'Blue-Kite-77-Sky' }); expect(r.status).toBe(200); };
    await mk('MES-0101', 'Bilal Ahmed'); const same = new Visitor('39.40.9.9'); same.cookies = new Map([...t.phone.cookies].filter(([k]) => k.includes('device'))); expect(err(await same.login('MES-0101', 'Blue-Kite-77-Sky'))).toBe('DEVICE_TAKEN');
    expect((await new Visitor('39.40.9.9').login('MES-0101', 'Blue-Kite-77-Sky')).body.data.stage).toBe('DEVICE_REQUEST');
  });
  it('lets the registered device in while strangers keep the account locked', async () => {
    const s = new Visitor('5.6.7.8'); for (let i = 0; i < 6; i++) await s.login('MES-0100', 'wrong-guess-here'); expect(err(await s.login('MES-0100', 'Blue-Kite-77-Sky'))).toBe('ACCOUNT_LOCKED'); expect((await t.phone.signIn(t)).body.data.stage).toBe('FULL');
  });
});
describe('attendance on the internet', () => {
  const mark = async () => { const o = await t.phone.post('/attendance/options', { action: 'CHECK_IN' }); return o.status !== 200 ? o : t.phone.post('/attendance/mark', { action: 'CHECK_IN', key: crypto.randomUUID(), assertion: t.phone.assert(o.body.data) }); };
  const save = async (...cidr: string[]) => { await main.phone.post('/auth/reauth', { password: PW }); const r = await main.phone.put('/network', { networks: cidr.map((c) => ({ cidr: c, label: 'School internet', kind: 'ALLOW', enabled: true })) }); clearNetworkCache(); return r; };
  it('is closed until the school internet is registered, and then works only from there', async () => {
    let d = (await t.phone.get('/attendance/today')).body.data; expect(d).toMatchObject({ canCheckIn: false, networkAuthorized: false, shift: { startTime: '07:40', graceMinutes: 5 } }); expect(d.checkInReason).toContain('not open yet'); expect(err(await mark())).toBe('NOT_AT_SCHOOL');
    for (const c of ['0.0.0.0/0', '111.0.0.0/8', '192.168.10.0/24', '10.0.0.0/24']) expect((await save(c)).status).toBe(400); expect((await save(`${SCHOOL_IP}/32`)).status).toBe(200);
    expect((await mark()).body.error).toMatchObject({ code: 'NOT_AT_SCHOOL', message: expect.stringContaining('school Wi-Fi') });
    // Signed from home, sent from home with a made-up header.
    expect(err(await t.phone.call('post', '/attendance/options', { action: 'CHECK_IN' }, { 'X-Forwarded-For': SCHOOL_IP }))).toBe('NOT_AT_SCHOOL'); expect(await db.attendanceRecord.count()).toBe(0);
    (t.phone as Visitor).from = SCHOOL_IP; await at('2026-02-02', '07:44'); expect((await mark()).body.data).toMatchObject({ lateMinutes: 0 }); expect(err(await mark())).toBe('CHECK_IN_NOT_ALLOWED');
  });
  it('checks the place again at the moment of marking', async () => { const o = await t.phone.post('/attendance/options', { action: 'CHECK_OUT' }); expect(o.status).toBe(200); (t.phone as Visitor).from = HOME; expect(err(await t.phone.post('/attendance/mark', { action: 'CHECK_OUT', key: crypto.randomUUID(), assertion: t.phone.assert(o.body.data) }))).toBe('NOT_AT_SCHOOL'); });
});
describe('backup and recovery', () => {
  const pull = (key?: string) => { const r = request(app).get('/api/backups/pull').set('CF-Connecting-IP', HOME).buffer(true).parse((s, cb) => { const c: Buffer[] = []; s.on('data', (x) => c.push(x)); s.on('end', () => cb(null, Buffer.concat(c))); }); return key ? r.set('Authorization', `Bearer ${key}`) : r; };
  it('hands an encrypted backup only to the holder of the key, and takes it back', async () => {
    expect((await pull()).status).toBe(404); expect((await pull('x'.repeat(40))).status).toBe(404); const r = await pull(KEY); expect(r.status).toBe(200); const f = r.body as Buffer; expect(f.subarray(0, 7).toString()).toBe('MSMSBK1'); expect(f.includes('Ayesha')).toBe(false);
    await main.phone.post('/auth/reauth', { password: PW }); const up = (b: Buffer) => request(app).post('/api/backups/upload').set('CF-Connecting-IP', HOME).set('Origin', 'https://staff.test').set('X-CSRF-Token', main.phone.csrf).set('Cookie', [...main.phone.cookies].map(([k, v]) => `${k}=${v}`).join('; ')).attach('file', b, 'x.msmsbak');
    expect((await up(Buffer.concat([f.subarray(0, 200), Buffer.alloc(50), f.subarray(250)]))).status).toBe(400); const ok = await up(f); expect(ok.status).toBe(200);
    await db.employee.update({ where: { id: t.id }, data: { fullName: 'Changed Afterwards' } }); expect((await main.phone.post(`/backups/${ok.body.data.id}/restore`, { confirm: 'RESTORE', reason: 'Test of the recovery' })).status).toBe(200); expect((await db.employee.findUniqueOrThrow({ where: { id: t.id } })).fullName).toBe('Ayesha Malik');
  });
  it('lets the owner of the hosting account back in after losing phone and authenticator', async () => {
    const said: string[] = [], fresh = 'Another-Long-Password-77', run = (v: string) => prepareAdmin({ RECOVER_ADMIN: v }, (m) => void said.push(m)); await run('MES-0100 ' + fresh); await run('MES-0001 short'); expect(await db.device.count({ where: { userId: main.userId, status: 'ACTIVE' } })).toBe(1);
    await run('MES-0001 ' + fresh); expect(await db.device.count({ where: { userId: main.userId, status: 'ACTIVE' } })).toBe(0); expect(said.join()).not.toContain(fresh); const p = new Visitor(); await p.login('MES-0001', fresh); await p.post('/auth/device/request', { label: 'New phone' }); expect((await p.session()).body.data.stage).toBe('DEVICE_ENROLL');
    const before = (await db.user.findUniqueOrThrow({ where: { id: main.userId } })).passwordHash; await run('MES-0001 ' + fresh); expect((await db.user.findUniqueOrThrow({ where: { id: main.userId } })).passwordHash).toBe(before);
  });
});
