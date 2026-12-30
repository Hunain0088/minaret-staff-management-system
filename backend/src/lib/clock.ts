import dgram from 'node:dgram';
import { DateTime } from 'luxon';
import { env, isTest, TIMEZONE } from '../env.js';

let testNow: Date | null = null;
/** The only source of "now" for attendance. Nothing sent by a phone is ever used as a timestamp. */
export const now = (): Date => (testNow ? new Date(testNow) : new Date());
export function setTestClock(d: Date | null) {
  if (!isTest) throw new Error('The clock can only be replaced in automated tests');
  testNow = d;
}

/** Calendar dates travel as 'YYYY-MM-DD' strings; date columns use midnight UTC of that date. */
export const toDbDate = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
export const fromDbDate = (d: Date) => d.toISOString().slice(0, 10);
export const localDate = (d: Date = now()) => DateTime.fromJSDate(d, { zone: TIMEZONE }).toISODate()!;
export const addDays = (iso: string, n: number) => fromDbDate(new Date(toDbDate(iso).getTime() + n * 86_400_000));
export const isoWeekday = (iso: string) => toDbDate(iso).getUTCDay() || 7;
export function dateRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
/** A wall-clock time in Karachi on a given date, as an instant. */
export const localInstant = (iso: string, hhmm: string) => DateTime.fromISO(`${iso}T${hhmm}`, { zone: TIMEZONE }).toJSDate();
export const minutesBetween = (a: Date, b: Date) => Math.floor((b.getTime() - a.getTime()) / 60_000);

const fmt = (d: Date, f: string) => DateTime.fromJSDate(d, { zone: TIMEZONE }).setLocale('en-US').toFormat(f);
export const formatDate = (d: Date) => fmt(d, 'dd/MM/yyyy');
export const formatTime = (d: Date) => fmt(d, 'h:mm a');
export const formatDateTime = (d: Date) => fmt(d, 'dd/MM/yyyy h:mm a');
/** 07:40 as people say it: 7:40 AM. */
export const formatClock = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
export const formatIsoDate = (iso: string) => iso.split('-').reverse().join('/');
export const formatMinutes = (m: number) => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;

export interface ClockHealth { ok: boolean; source: string; driftMs: number | null; checkedAt: string; message: string }
let lastWall = Date.now();
let lastMono = performance.now();
export let clockHealth: ClockHealth = { ok: true, source: 'none', driftMs: null, checkedAt: new Date().toISOString(), message: 'Not checked yet' };

/** Milliseconds the local clock differs from an SNTP server on the school network. */
export function sntpOffset(host: string, timeoutMs = 3000): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = dgram.createSocket(host.includes(':') ? 'udp6' : 'udp4');
    const finish = (e?: Error, v?: number) => { clearTimeout(t); s.close(); if (e) reject(e); else resolve(v!); };
    const t = setTimeout(() => finish(new Error('time server did not answer')), timeoutMs);
    const pkt = Buffer.alloc(48);
    pkt[0] = 0x23;
    const sent = Date.now();
    s.once('error', (e) => finish(e));
    s.once('message', (m) => {
      if (m.length < 48) return finish(new Error('invalid answer from time server'));
      const ts = (o: number) => (m.readUInt32BE(o) - 2_208_988_800) * 1000 + (m.readUInt32BE(o + 4) * 1000) / 2 ** 32;
      const back = Date.now();
      finish(undefined, (sent - ts(32) + (back - ts(40))) / 2);
    });
    s.send(pkt, 123, host, (e) => e && finish(e));
  });
}

/** Detects sudden clock changes on the server, and drift against the configured time server. */
export async function checkClock(maxDriftSeconds: number): Promise<ClockHealth> {
  const wall = Date.now(), mono = performance.now();
  const jump = wall - lastWall - (mono - lastMono);
  lastWall = wall; lastMono = mono;
  const base = { checkedAt: new Date(wall).toISOString() };
  if (Math.abs(jump) > maxDriftSeconds * 1000)
    return (clockHealth = { ...base, ok: false, source: 'internal', driftMs: Math.round(jump), message: `The server clock was changed by ${Math.round(jump / 1000)} seconds while running` });
  if (!env.NTP_SERVER)
    return (clockHealth = { ...base, ok: true, source: 'internal', driftMs: null, message: 'No time server configured; only sudden changes are detected' });
  try {
    const d = Math.round(await sntpOffset(env.NTP_SERVER));
    const ok = Math.abs(d) <= maxDriftSeconds * 1000;
    return (clockHealth = { ...base, ok, source: env.NTP_SERVER, driftMs: d, message: ok ? 'In step with the time server' : `Server clock is off by ${Math.round(d / 1000)} seconds` });
  } catch (e) {
    return (clockHealth = { ...base, ok: false, source: env.NTP_SERVER, driftMs: null, message: `Time server check failed: ${(e as Error).message}` });
  }
}
