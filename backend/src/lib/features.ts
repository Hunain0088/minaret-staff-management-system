import type { RequestHandler } from 'express';
import { db } from '../db.js';
import type { Auth } from '../middleware/http.js';
import { forbidden, notFound } from './errors.js';

/** The place of the Developer. Places 1 and 2 are the Super Administrators. */
export const DEVELOPER = 0;
export interface Feature { key: string; title: string; text: string; added: string }
/**
 * New features that only the Developer sees until they are released on the page "New features". The key is asked on the server with
 * `needFeature` and in the pages with `useFeature`. When a feature has been released for good, its entry and the checks are taken out.
 */
export const FEATURES: Feature[] = [
  { key: 'leave-people', title: 'Leave of each person', text: 'Leave Management has a new tab, "Each person": how many days of every leave type each person has, has used, is waiting for and has left, who is on leave today, and an Excel file of it.', added: '2026-12-30' },
  { key: 'overtime', title: 'Overtime', text: 'Time worked after the end of the shift counts as overtime. It shows on the attendance record, under My Attendance and Working Hours, in the reports and Excel files, and in a report of its own.', added: '2026-12-30' },
  { key: 'delete-account', title: 'Delete an account', text: 'Super Administrators can delete the account of a staff member for good, on the profile in Staff Management. Attendance, leave, devices and the password go with it. A copy of the attendance and leave stays in the database.', added: '2026-12-30' },
];

const STORE = 'state.released';
const who = (a: Auth) => (a.viewer ?? a).user;
export const isDeveloper = (a: Auth) => who(a).superAdminSlot === DEVELOPER;
export async function releasedFeatures(): Promise<string[]> { const v = (await db.systemSetting.findUnique({ where: { key: STORE } }))?.value; return Array.isArray(v) ? (v as string[]) : []; }
export async function saveReleased(keys: string[]) { await db.systemSetting.upsert({ where: { key: STORE }, create: { key: STORE, value: keys }, update: { value: keys } }); }
/** The new features this person may use: all for the Developer, the released ones for everybody else. */
export async function featuresOf(a: Auth): Promise<string[]> {
  if (!FEATURES.length) return [];
  const released = isDeveloper(a) ? null : await releasedFeatures();
  return FEATURES.map((f) => f.key).filter((k) => !released || released.includes(k));
}
/** Guards a new route. To everybody else it does not exist yet. */
export const needFeature = (key: string): RequestHandler => async (req, _res, next) => { if (!(await featuresOf(req.auth!)).includes(key)) throw notFound('Page'); next(); };
export const developerOnly: RequestHandler = (req, _res, next) => { if (req.auth!.viewer || !isDeveloper(req.auth!)) throw forbidden('Only the Developer can open this page.'); next(); };
