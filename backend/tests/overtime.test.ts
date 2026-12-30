import { beforeAll, describe, expect, it } from 'vitest';
import { compute } from '../src/lib/attendance.js';
import { localInstant } from '../src/lib/clock.js';
import { at, db, enroll, makeEmployee, standardShift, world, type Person } from './helpers.js';

let admin: Person, t: Person;
const day = async (time: string, d = '2026-03-02') => { await at(d, time); await admin.phone.signIn(admin); await t.phone.signIn(t); };
const release = (value: string[]) => db.systemSetting.upsert({ where: { key: 'state.released' }, create: { key: 'state.released', value }, update: { value } });
const report = (key: string) => admin.phone.get(`/reports/${key}?from=2026-03-01&to=2026-03-31`);
beforeAll(async () => { const w = await world(); admin = w.admin1; await standardShift({ startTime: '08:00', endTime: '14:00' }); t = await enroll(await makeEmployee('MES-0100'), w.approve); });

describe('overtime', () => {
  it('starts only when the shift is complete', async () => {
    await day('07:30'); const s = (await t.phone.mark('CHECK_IN')).body.data; expect(s.overtimeMinutes).toBe(0);
    const { shiftSnapshot: shift } = await db.attendanceRecord.findFirstOrThrow({ where: { employeeId: t.id } }) as any;
    const f = (i: string, o: string | null, more = {}) => compute('2026-03-02', shift, localInstant('2026-03-02', i), o ? localInstant('2026-03-02', o) : null, more).overtimeMinutes;
    // Coming early is not overtime.
    expect([f('07:00', '14:00'), f('08:00', '14:01'), f('08:00', '15:30'), f('08:00', '13:00'), f('08:00', null)]).toEqual([0, 1, 90, 0, 0]);
    // A half day has none.
    expect(f('13:30', '14:30')).toBe(0); expect(f('08:00', '16:00', { offDay: true })).toBe(0); expect(compute('2026-03-02', null, localInstant('2026-03-02', '08:00'), localInstant('2026-03-02', '18:00')).overtimeMinutes).toBe(0);
    await day('15:30'); expect((await t.phone.mark('CHECK_OUT')).body.data).toMatchObject({ workedMinutes: 480, overtimeMinutes: 90 });
    expect((await t.phone.get('/attendance/mine?from=2026-03-01&to=2026-03-31')).body.data.summary.overtimeMinutes).toBe(90);
  });
  it('is in the reports only after the release', async () => {
    const cols = (r: any) => r.body.data.columns.map((c: any) => c.key), keys = async () => (await admin.phone.get('/reports')).body.data.map((r: any) => r.key);
    expect((await report('overtime')).status).toBe(404); expect(await keys()).not.toContain('overtime'); expect(cols(await report('monthly'))).not.toContain('overtimeMinutes');
    await release(['overtime']); expect(await keys()).toContain('overtime'); const r = await report('overtime'); expect(r.body.data.rows).toHaveLength(1); expect(r.body.data.rows[0]).toMatchObject({ employeeCode: 'MES-0100', overtimeMinutes: 90 });
    for (const k of ['monthly', 'hours', 'daily']) { const x = await report(k); expect(cols(x)).toContain('overtimeMinutes'); }
    expect((await report('monthly')).body.data.rows.find((x: any) => x.employeeCode === 'MES-0100').overtimeMinutes).toBe(90);
  });
  it('follows a corrected check-out', async () => {
    const fix = (o: object) => admin.phone.post('/attendance/corrections/direct', { employeeId: t.id, date: '2026-03-02', reason: 'Left earlier than recorded', ...o }), now = async () => (await db.attendanceRecord.findFirstOrThrow({ where: { employeeId: t.id } })).overtimeMinutes;
    expect((await fix({ type: 'MISSING_CHECK_OUT', checkOut: '14:20' })).status).toBe(200); expect(await now()).toBe(20);
    expect((await fix({ type: 'INCORRECT_STATUS', status: 'HALF_DAY' })).status).toBe(200); expect(await now()).toBe(0);
  });
});
