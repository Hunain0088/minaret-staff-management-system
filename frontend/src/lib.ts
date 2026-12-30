import { useCallback, useEffect, useRef, useState } from 'react';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: any) { super(message); }
  field(name: string) { return Array.isArray(this.details) ? this.details.find((d: any) => d.field === name)?.message as string | undefined : undefined; }
}
let csrf = '';
export const setCsrf = (t: string) => { csrf = t; };
let onSessionLost: (e: ApiError) => void = () => {};
let askIdentity: () => Promise<boolean> = async () => false;
export const setHandlers = (h: { lost: typeof onSessionLost; identity: typeof askIdentity }) => { onSessionLost = h.lost; askIdentity = h.identity; };

async function send(method: string, path: string, body?: unknown, background?: boolean): Promise<Response> {
  const headers: Record<string, string> = { 'X-CSRF-Token': csrf };
  if (background) headers['X-Background'] = '1';
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body; else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  let res: Response;
  try { res = await fetch(`/api${path}`, { method, headers, body: payload, credentials: 'same-origin' }); } catch { throw new ApiError(0, 'OFFLINE', 'The school server cannot be reached. Check that you are connected to the school Wi-Fi.'); }
  if (res.ok) return res;
  const e = (await res.json().catch(() => null))?.error;
  throw new ApiError(res.status, e?.code ?? 'SERVER_ERROR', e?.message ?? (res.status === 413 ? 'The file is too large.' : 'The server did not answer correctly. Try again.'), e?.details);
}
async function call(method: string, path: string, body?: unknown, o: { background?: boolean; quiet?: boolean } = {}): Promise<Response> {
  // Weak Wi-Fi drops a request now and then. Reading again is always safe; anything that changes something is not repeated here.
  const first = () => send(method, path, body, o.background).catch(async (e) => { if (method !== 'GET' || e.code !== 'OFFLINE') throw e; await new Promise((r) => setTimeout(r, 900)); return send(method, path, body, o.background); });
  try { return await first(); } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    if (e.code === 'REAUTH_REQUIRED' && (await askIdentity())) return send(method, path, body);
    if (!o.quiet && (e.status === 401 || e.code === 'NETWORK_UNAUTHORIZED') && !path.startsWith('/auth/login')) onSessionLost(e);
    throw e;
  }
}
const data = async <T,>(r: Promise<Response>) => (await (await r).json()).data as T;
export const api = {
  get: <T = any,>(p: string, o?: { background?: boolean; quiet?: boolean }) => data<T>(call('GET', p, undefined, o)),
  post: <T = any,>(p: string, b: unknown = {}, o?: { quiet?: boolean }) => data<T>(call('POST', p, b, o)),
  put: <T = any,>(p: string, b: unknown = {}) => data<T>(call('PUT', p, b)),
  patch: <T = any,>(p: string, b: unknown = {}) => data<T>(call('PATCH', p, b)),
  del: <T = any,>(p: string) => data<T>(call('DELETE', p)),
  async download(p: string) {
    const r = await call('GET', p), name = /filename="([^"]+)"/.exec(r.headers.get('Content-Disposition') ?? '')?.[1] ?? 'download';
    saveBlob(await r.blob(), name);
  },
};
export function saveBlob(b: Blob, name: string) { const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10_000); }
export const qs = (o: Record<string, unknown>) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v)); return p.toString(); };

/** The server's change number, asked at most every two seconds for the whole page. Null when the server did not answer. */
let asked = { at: 0, v: Promise.resolve(null as string | null) };
export function pulse() {
  if (Date.now() - asked.at > 2000) asked = { at: Date.now(), v: api.get<{ v: string }>('/pulse', { background: true, quiet: true }).then((x) => x.v, () => null) };
  return asked.v;
}
/** Runs "f" every few seconds, but only when something changed on the server since the last time, and always the first time. */
export function whenChanged(f: () => unknown, ms: number, o: { hidden?: boolean; also?: () => boolean } = {}) {
  let seen = '', on = true;
  const t = setInterval(async () => {
    if (document.hidden && !o.hidden) return;
    const v = await pulse(); if (!on || (v !== null && v === seen && !o.also?.())) return;
    seen = v ?? ''; void f();
  }, ms);
  return () => { on = false; clearInterval(t); };
}
let touched = 0;
for (const x of ['pointerdown', 'keydown']) addEventListener(x, () => { touched = Date.now(); }, { passive: true, capture: true });
/** Some of what a page shows depends on the time of day. It is read again when it is old and somebody is there. */
const OLD_MS = 10 * 60_000;

export interface Loaded<T> { data: T | null; error: ApiError | null; loading: boolean; reload: () => Promise<void> }
export function useLoad<T = any>(path: string | null, o: { every?: number } = {}): Loaded<T> {
  const [s, set] = useState<{ path: string | null; data: T | null; error: ApiError | null; loading: boolean }>({ path, data: null, error: null, loading: !!path });
  const cur = useRef(path); cur.current = path;
  const run = useCallback(async (background = false) => {
    if (!path) return;
    try { const d = await api.get<T>(path, { background }); if (cur.current === path) set({ path, data: d, error: null, loading: false }); }
    catch (e) { if (cur.current === path) set((p) => ({ path, data: background ? p.data : null, error: e as ApiError, loading: false })); }
  }, [path]);
  useEffect(() => { set((p) => ({ path, data: p.path?.split('?')[0] === path?.split('?')[0] ? p.data : null, error: null, loading: !!path })); void run(); }, [run, path]);
  useEffect(() => {
    if (!o.every) return;
    let at = Date.now();
    return whenChanged(() => { at = Date.now(); return run(true); }, o.every, { also: () => Date.now() - at > OLD_MS && Date.now() - touched < 60_000 });
  }, [run, o.every]);
  return { ...s, reload: () => run() };
}

const TZ = 'Asia/Karachi';
const part = (d: Date, o: Intl.DateTimeFormatOptions, l = 'en-GB') => new Intl.DateTimeFormat(l, { timeZone: TZ, ...o }).format(d);
export const isoDate = (d: Date) => part(d, { year: 'numeric', month: '2-digit', day: '2-digit' }, 'en-CA');
export const fmtDate = (v?: string | Date | null) => (!v ? '' : typeof v === 'string' && v.length === 10 ? v.split('-').reverse().join('/') : part(new Date(v), { day: '2-digit', month: '2-digit', year: 'numeric' }));
export const fmtTime = (v?: string | Date | null, seconds = false) => (v ? part(new Date(v), { hour: 'numeric', minute: '2-digit', second: seconds ? '2-digit' : undefined, hour12: true }, 'en-US') : '');
export const fmtDateTime = (v?: string | Date | null) => (v ? `${fmtDate(new Date(v))} ${fmtTime(v)}` : '');
export const fmtMinutes = (m?: number | null) => (m ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : '0h 00m');
/** A short delay: minutes alone up to an hour. */
export const fmtDelay = (m?: number | null) => (!m ? '' : m < 60 ? `${m} min` : fmtMinutes(m));
export const fmtClock = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
export const weekday = (iso: string, w: 'long' | 'short' = 'long') => new Intl.DateTimeFormat('en-GB', { weekday: w, timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
/** Saturday, 26 December 2026 */
export const longDate = (iso: string) => { const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...o }).format(new Date(`${iso}T00:00:00Z`)); return `${f({ weekday: 'long' })}, ${f({ day: '2-digit', month: 'long', year: 'numeric' })}`; };
export const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
export const monthName = (ym: string) => new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${ym}-01T00:00:00Z`));
export const monthEnd = (ym: string) => { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
const WORDS: Record<string, string> = { GRACE: 'Grace period', NOT_YET: 'Not in yet', UNASSIGNED: 'No shift', NOT_STARTED: 'Not counted yet', PENDING: 'Pending', IT: 'IT', MISSING_CHECKOUT: 'No check-out', MFA: 'MFA', ADMIN: 'School Administration', SUPER_ADMIN: 'Super Administrator' };
export const label = (s?: string | null) => (!s ? '' : WORDS[s] ?? s.toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()).replace(/\bmfa\b/i, 'MFA'));
export const CATEGORIES: [string, string][] = [['TEACHER', 'Teacher'], ['COORDINATOR', 'Coordinator'], ['ACCOUNTANT', 'Accountant'], ['RECEPTION', 'Reception staff'], ['ADMINISTRATIVE', 'Administrative staff'], ['IT', 'IT staff'], ['SECURITY', 'Security staff'], ['SUPPORT', 'Support staff'], ['OTHER', 'Other']];
export const categoryName = (c?: string | null) => CATEGORIES.find(([k]) => k === c)?.[1] ?? 'Staff';
export const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** Seconds between this device's clock and the server's, so the clock on screen always shows school time. */
let offset = 0;
export const syncClock = (server: string) => { offset = Date.parse(server) - Date.now(); };
export const serverNow = () => new Date(Date.now() + offset);
export const today = () => isoDate(serverNow());
export function useServerClock(ms = 1000) { const [t, set] = useState(serverNow); useEffect(() => { const i = setInterval(() => set(serverNow()), ms); return () => clearInterval(i); }, [ms]); return t; }

/** A short number for one phone or computer, so that two with the same name can be told apart. It never changes and is no secret. */
export const deviceNo = (id?: string | null) => (id ? `D-${id.replace(/-/g, '').slice(0, 5).toUpperCase()}` : '');

/** Everything that waits for Approve or Reject: a new device, or a registered device that came with a new address. */
export type Waiting = { id: string; key: string; address: boolean; own: boolean; fullName: string; employeeCode: string; label: string; platform: string; code: string; at: string; macAddress: string | null; privateMac: boolean; ipAddress: string; sameMac: string[]; replaces: boolean; first: boolean; old: { macAddress: string | null; ipAddress: string | null } | null; row: any };
export const waitingRequests = (rows?: any[] | null): Waiting[] => (rows ?? []).filter((r) => r.status === 'PENDING' || r.addressRequest).map((r) => {
  const a = r.status === 'PENDING' ? null : r.addressRequest;
  return { id: r.id, key: r.id + (a?.code ?? ''), address: !!a, own: r.own, fullName: r.fullName, employeeCode: r.employeeCode, label: r.label, platform: r.platform, code: a?.code ?? r.verificationCode, at: a?.at ?? r.requestedAt, macAddress: (a ?? r).macAddress, privateMac: (a ?? r).privateMac, ipAddress: a?.ipAddress ?? r.requestIp, sameMac: (a ?? r).sameMac ?? [], replaces: !a && !!r.replaces, first: r.requestType === 'INITIAL', old: a ? { macAddress: r.macAddress, ipAddress: r.ipAddress } : null, row: r };
});
export const decideRequest = (w: Waiting, approve: boolean, reason?: string) => api.post(w.address ? `/devices/${w.id}/address-decision` : `/devices/${w.id}/decision`, w.address ? { approve } : { approve, reason });
