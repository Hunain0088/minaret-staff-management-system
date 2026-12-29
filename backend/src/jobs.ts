import type { Logger } from 'pino';
import { isCloud } from './env.js';
import { finalizeAttendance, remindMissingCheckouts } from './lib/attendance.js';
import { notifyAdmins, security } from './lib/audit.js';
import { checkClock, isoWeekday, localDate, localInstant, now } from './lib/clock.js';
import { getSettings, getState, setState } from './lib/settings.js';
import { applyRetention, createBackup, maintenance } from './modules/backup.js';

let clockWasOk = true;
async function clockJob() {
  const h = await checkClock((await getSettings()).security.maxClockDriftSeconds);
  if (!h.ok && clockWasOk) {
    await security(null, 'CLOCK_DRIFT', { result: 'FAILED', severity: 'CRITICAL', identifier: 'Server', detail: { driftMs: h.driftMs, message: h.message } });
    await notifyAdmins(null, { type: 'CLOCK_DRIFT', title: 'Check the server clock', body: h.message, link: '/admin/settings' });
  }
  clockWasOk = h.ok;
}
export async function backupJob() {
  // Files on a free cloud host vanish with every restart. There a job outside fetches the backup each night (see docs/CLOUD.md).
  if (isCloud()) { if ((await getState('backup.lastDay')) !== localDate()) { await setState('backup.lastDay', localDate()); await applyRetention(); } return; }
  const { backup } = await getSettings(), today = localDate();
  if (!backup.enabled || now() < localInstant(today, backup.dailyAt)) return;
  if ((await getState('backup.lastDay')) === today) return;
  await setState('backup.lastDay', today);
  await createBackup('DAILY');
  if (isoWeekday(today) === backup.weeklyDay) await createBackup('WEEKLY');
  await applyRetention();
}

export function startJobs(log: Logger) {
  const jobs: [string, number, () => Promise<unknown>][] = [
    ['close attendance days', 5, finalizeAttendance], ['check-out reminders', 5, remindMissingCheckouts], ['clock check', 5, clockJob], ['backup', 1, backupJob],
  ];
  // Each look at the database wakes it. In the cloud its free hours are limited, and nothing here is needed to the minute.
  if (isCloud()) for (const j of jobs) j[1] = 15;
  const running = new Set<string>();
  const tick = (name: string, fn: () => Promise<unknown>) => async () => {
    if (running.has(name) || maintenance.active) return;
    running.add(name);
    try { await fn(); } catch (e) { log.error({ err: e }, `Job failed: ${name}`); } finally { running.delete(name); }
  };
  const timers = jobs.map(([name, minutes, fn]) => { const t = tick(name, fn); void t(); return setInterval(t, minutes * 60_000); });
  return () => timers.forEach(clearInterval);
}
