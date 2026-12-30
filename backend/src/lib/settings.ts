import { z } from 'zod';
import { isCloud } from '../env.js';
import { db } from '../db.js';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour HH:MM');
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const settingsSchema = z.object({
  organization: z.object({
    name: z.string().min(2).max(120).default('Minaret Education System'),
    contactPhone: z.string().max(60).default(''),
    contactEmail: z.string().max(120).default(''),
    contactNote: z.string().max(500).default('Visit the administration office during school hours.'),
  }).prefault({}),
  branding: z.object({
    primary: color.default('#101949'),
    accent: color.default('#d5a22d'),
    fromLogo: z.boolean().default(false),
  }).prefault({}),
  security: z.object({
    /** What must match the registered phone, besides its device credential: nothing more, its MAC address, or its MAC and IP address. */
    addressCheck: z.enum(['OFF', 'MAC', 'MAC_IP']).default('MAC'),
    /** A computer or phone, known by its MAC address, belongs to one account only. */
    oneAccountPerDevice: z.boolean().default(true),
    idleMinutes: z.number().int().min(5).max(480).default(30),
    sessionHours: z.number().int().min(1).max(24).default(12),
    /** How long an employee's registered phone opens the portal without the password. 0: the password is always needed. */
    phoneSignInDays: z.number().int().min(0).max(365).default(30),
    /** A new phone of a Super Administrator opens with the password alone: no approval and no authenticator code. Off unless a Super Administrator switches it on. */
    superPhoneByPassword: z.boolean().default(false),
    /** In the cloud only: keep an encrypted copy of staff passwords that a Super Administrator can look up. */
    seePasswords: z.boolean().default(false),
    /** Inside the app: signing in only with the newest version. Browsers are not concerned. Can be switched off if an update does not work on some phones. */
    newestAppOnly: z.boolean().default(true),
    maxFailedLogins: z.number().int().min(3).max(20).default(5),
    lockoutMinutes: z.number().int().min(5).max(1440).default(15),
    minPasswordLength: z.number().int().min(10).max(64).default(10),
    temporaryPasswordHours: z.number().int().min(1).max(336).default(72),
    maxClockDriftSeconds: z.number().int().min(2).max(600).default(60),
  }).prefault({}),
  attendance: z.object({
    /** So many late arrivals in a salary month count as one absent day. 0: they do not. */
    latesPerAbsent: z.number().int().min(0).max(31).default(3),
    /** The salary month starts on this day and is named after the month it ends in: 26 means 26 January to 25 February for February. 1 is the calendar month. */
    payrollStartDay: z.number().int().min(1).max(28).default(26),
    /** Attendance counts from this day. Before it nobody is absent, and a day with a check-in is a plain working day. Empty: from the joining date. */
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a valid date').nullable().default(null),
    allowOffDayAttendance: z.boolean().default(true),
    checkoutReminderMinutes: z.number().int().min(5).max(240).default(15),
  }).prefault({}),
  backup: z.object({
    enabled: z.boolean().default(true),
    dailyAt: time.default('22:00'),
    weeklyDay: z.number().int().min(1).max(7).default(7),
    keepDaily: z.number().int().min(3).max(365).default(30),
    keepWeekly: z.number().int().min(2).max(260).default(26),
    keepManual: z.number().int().min(2).max(500).default(50),
  }).prefault({}),
  retention: z.object({
    securityEventDays: z.number().int().min(90).max(3650).default(730),
    auditLogDays: z.number().int().min(365).max(7300).default(3650),
    notificationDays: z.number().int().min(30).max(1095).default(180),
  }).prefault({}),
});
export type Settings = z.infer<typeof settingsSchema>;
let cached: { at: number; value: Settings } | null = null;
export const clearSettingsCache = () => { cached = null; loading = null; };

let loading: Promise<Settings> | null = null;
export async function getSettings(): Promise<Settings> {
  const age = cached ? Date.now() - cached.at : Infinity;
  if (age < 10_000) return cached!.value;
  loading ??= load().finally(() => { loading = null; });
  // In a busy minute nobody waits for this: a transaction that waits for another connection could otherwise block the ones that would free it.
  if (age < 60_000) { loading.catch(() => {}); return cached!.value; }
  return loading;
}
async function load(): Promise<Settings> {
  const rows = await db.systemSetting.findMany({ where: { key: { in: Object.keys(settingsSchema.shape) } } });
  const value = settingsSchema.parse(Object.fromEntries(rows.map((r) => [r.key, r.value])));
  // Through the internet no server can see a MAC address. There the device key and the approval identify a device.
  if (isCloud()) value.security.addressCheck = 'OFF';
  cached = { at: Date.now(), value };
  return value;
}
export async function getState<T>(key: string): Promise<T | null> {
  return ((await db.systemSetting.findUnique({ where: { key: `state.${key}` } }))?.value as T) ?? null;
}
export async function setState(key: string, value: string | number) {
  await db.systemSetting.upsert({ where: { key: `state.${key}` }, create: { key: `state.${key}`, value }, update: { value } });
}
