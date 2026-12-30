import type { Logger } from 'pino';
import { db } from './db.js';
import { env, isCloud } from './env.js';
import { finalizeAttendance, remindMissingCheckouts } from './lib/attendance.js';
import { notifyAdmins, security } from './lib/audit.js';
import { checkClock, isoWeekday, localDate, localInstant, now } from './lib/clock.js';
import { changed, recentlyUsed } from './lib/pulse.js';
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
const DAY = 86_400_000;
/**
 * In the cloud: one automatic backup every 24 hours. A sleeping server cannot keep to a clock time, so the age of the last one decides, and a
 * missed one is made as soon as the server is awake again. Without lasting storage a job outside fetches it instead (see docs/CLOUD.md).
 */
async function cloudBackupJob() {
  const t = now().getTime();
  if (env.BACKUP_KEPT) {
    const { backup } = await getSettings(), auto = await db.backupRecord.findMany({ where: { kind: { in: ['DAILY', 'WEEKLY'] }, startedAt: { gt: new Date(t - 8 * DAY) } }, orderBy: { startedAt: 'desc' } });
    const good = auto.filter((b) => b.status === 'SUCCESS' && !b.deletedAt), age = (b?: { startedAt: Date }) => (b ? t - b.startedAt.getTime() : Infinity);
    // The check runs every 15 minutes; a little early is better than later every day. After a failure it tries again an hour later.
    if (backup.enabled && age(good[0]) >= DAY - 15 * 60_000 && age(auto[0]) >= 3_600_000) await createBackup(isoWeekday(localDate()) === backup.weeklyDay && age(good.find((b) => b.kind === 'WEEKLY')) > 5 * DAY ? 'WEEKLY' : 'DAILY');
  }
  if ((await getState('backup.lastDay')) !== localDate()) { await setState('backup.lastDay', localDate()); await applyRetention(); }
}
export async function backupJob() {
  if (isCloud()) return cloudBackupJob();
  const { backup } = await getSettings(), today = localDate();
  if (!backup.enabled || now() < localInstant(today, backup.dailyAt)) return;
  if ((await getState('backup.lastDay')) === today) return;
  await setState('backup.lastDay', today);
  await createBackup('DAILY');
  if (isoWeekday(today) === backup.weeklyDay) await createBackup('WEEKLY');
  await applyRetention();
}

/**
 * Each look at the database wakes it, and its free hours are limited. So the jobs run every 15 minutes while somebody uses the portal, when it is
 * awake anyway, and otherwise once an hour. Nothing here is needed to the minute: finished days are closed correctly however late it happens.
 */
export const cloudDue = (sinceLast: number, inUse: boolean) => sinceLast >= (inUse ? 15 : 60) * 60_000 - 30_000;
function cloudJobs(log: Logger, jobs: [string, () => Promise<unknown>][]) {
  let last = -Infinity, busy = false;
  const look = async () => {
    if (busy || maintenance.active || !cloudDue(Date.now() - last, recentlyUsed(4 * 60_000))) return;
    busy = true; last = Date.now();
    for (const [name, fn] of jobs) try { await fn(); } catch (e) { log.error({ err: e }, `Job failed: ${name}`); }
    busy = false; changed();
  };
  void look(); const t = setInterval(look, 60_000); return () => clearInterval(t);
}
export function startJobs(log: Logger) {
  const jobs: [string, number, () => Promise<unknown>][] = [
    ['close attendance days', 5, finalizeAttendance], ['check-out reminders', 5, remindMissingCheckouts], ['clock check', 5, clockJob], ['backup', 1, backupJob],
  ];
  if (isCloud()) return cloudJobs(log, jobs.map(([name, , fn]) => [name, fn]));
  const running = new Set<string>();
  const tick = (name: string, fn: () => Promise<unknown>) => async () => {
    if (running.has(name) || maintenance.active) return;
    running.add(name);
    try { await fn(); } catch (e) { log.error({ err: e }, `Job failed: ${name}`); } finally { running.delete(name); }
  };
  const timers = jobs.map(([name, minutes, fn]) => { const t = tick(name, fn); void t(); return setInterval(t, minutes * 60_000); });
  return () => timers.forEach(clearInterval);
}
