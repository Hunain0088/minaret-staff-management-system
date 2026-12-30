import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { cloudDue } from '../src/jobs.js';
import { app, enroll, makeEmployee, world, type Person } from './helpers.js';

let admin: Person, t: Person;
const v = async () => (await request(app).get('/api/pulse').set('X-Forwarded-For', '192.168.10.50')).body.data.v;
beforeAll(async () => { const w = await world(); admin = w.admin1; t = await enroll(await makeEmployee('MES-0100'), w.approve); });
describe('change number for open pages', () => {
  it('stays the same while people only read, and needs no session', async () => { const a = await v(); expect(a).toMatch(/^[0-9a-f]{8}-\d+$/); for (const p of ['/employees', '/devices', '/dashboard/admin', '/notifications']) await admin.phone.get(p); await t.phone.post('/attendance/options', { action: 'CHECK_IN' }); expect(await v()).toBe(a); });
  it('moves when something is saved, and not when it was refused', async () => {
    const a = await v(); expect((await t.phone.post('/org/departments', { name: 'Not allowed' })).status).toBe(403); expect(await v()).toBe(a);
    expect((await admin.phone.post('/org/departments', { name: 'Education' })).status).toBe(200); expect(await v()).not.toBe(a);
  });
  it('lets the jobs rest while nobody uses the portal', () => { const m = 60_000; expect([cloudDue(15 * m, true), cloudDue(14 * m, true), cloudDue(30 * m, false), cloudDue(60 * m, false)]).toEqual([true, false, false, true]); });
});
