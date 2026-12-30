import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { api, ApiError, setCsrf, setHandlers, syncClock } from './lib';
import { appIsOld } from './appversion';
import { Form, Modal, Password, Text } from './ui';

export interface Config { organization: { name: string; contactPhone: string; contactEmail: string; contactNote: string }; branding: { primary: string; accent: string }; logoVersion: number | null; minPasswordLength?: number; newestAppOnly?: boolean; passwordsSeen?: boolean; cloud?: boolean }
export interface Session {
  stage: 'DEVICE_REQUEST' | 'DEVICE_PENDING' | 'DEVICE_ENROLL' | 'DEVICE_VERIFY' | 'MFA_SETUP' | 'MFA_VERIFY' | 'FULL'; csrfToken: string; serverTime: string; minPasswordLength: number;
  /** New features this person may already use. */
  features?: string[];
  /** The day of the month on which the salary month starts. */
  payrollStartDay?: number;
  user: { main?: boolean; developer?: boolean; id: string; employeeId: string; employeeCode: string; fullName: string; role: 'SUPER_ADMIN' | 'ADMIN' | 'EMPLOYEE'; permissions: string[]; attendanceExempt: boolean; category: string; designation: string | null }; replaces?: string | null; viewer?: { fullName: string; employeeCode: string } | null; device: { label: string; newAddress?: boolean; verificationCode?: string } | null;
}
export type Problem = { code: string; message: string } | null;
interface Ctx { config: Config | null; session: Session | null; ready: boolean; problem: Problem; network: 'checking' | 'ok' | 'blocked' | 'offline'; refresh: () => Promise<void>; reloadConfig: () => Promise<void>; signOut: () => Promise<void>; clear: () => void; can: (...p: string[]) => boolean }
const C = createContext<Ctx>(null!);
export const useSession = () => useContext(C);

/** True when this person may use a feature that is not released to everybody yet. */
export const useFeature = (key: string) => !!useSession().session?.features?.includes(key);
/** Only administrators take lists out as files, and not while looking at somebody else's account. */
export const useMayDownload = () => { const s = useSession().session; return !!s && s.user.role !== 'EMPLOYEE' && !s.viewer; };
export const luminance = (hex: string) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
/** Darkens a colour until text in it is readable on white, so any logo colour gives an accessible interface. */
export function readable(hex: string) { let c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)); const h = () => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join(''); while (contrast(h(), '#ffffff') < 5) c = c.map((v) => v * 0.94); return h(); }
function paint(b: Config['branding']) {
  const s = document.documentElement.style;
  s.setProperty('--brand', b.primary); s.setProperty('--on-brand', contrast(b.primary, '#ffffff') >= 4.5 ? '#ffffff' : '#10202a'); s.setProperty('--accent', b.accent); s.setProperty('--brand-light', readable(b.primary));
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<Config | null>(null), [session, setSession] = useState<Session | null>(null), [ready, setReady] = useState(false), [problem, setProblem] = useState<Problem>(null), [network, setNetwork] = useState<Ctx['network']>('checking');
  const nav = useNavigate(), [ask, setAsk] = useState<((ok: boolean) => void) | null>(null);
  const role = useRef<string>('');
  /** An app that must be updated first does not sign in by itself either. */
  const must = useRef(true);
  const again = useRef<Promise<boolean> | null>(null);
  /** A registered phone signs in by itself when the last session ran out. */
  const byPhone = useCallback(() => (appIsOld && must.current ? Promise.resolve(false) : again.current ??= api.post('/auth/device/auto', {}, { quiet: true }).then((r) => !!r.signedIn, () => false).finally(() => { again.current = null; })), []);
  const refresh = useCallback(async () => {
    try { const s = await api.get<Session>('/auth/session', { quiet: true }); setCsrf(s.csrfToken); syncClock(s.serverTime); role.current = s.user.role; setProblem(null); setSession(s); }
    catch (e) {
      if (e instanceof ApiError && ['SESSION_REQUIRED', 'SESSION_EXPIRED'].includes(e.code) && await byPhone()) {
        const s = await api.get<Session>('/auth/session', { quiet: true }).catch(() => null);
        if (s) { setCsrf(s.csrfToken); syncClock(s.serverTime); role.current = s.user.role; setProblem(null); setSession(s); return; }
      }
      setSession(null); if (e instanceof ApiError && !['SESSION_REQUIRED', 'NETWORK_UNAUTHORIZED', 'OFFLINE'].includes(e.code)) setProblem(e);
    }
  }, [byPhone]);
  const reloadConfig = useCallback(async () => {
    try { const c = await api.get<Config & { serverTime: string }>('/public/config', { quiet: true }); syncClock(c.serverTime); must.current = c.newestAppOnly !== false; paint(c.branding); setConfig(c); setNetwork('ok'); }
    catch (e) { setNetwork(e instanceof ApiError && e.code === 'NETWORK_UNAUTHORIZED' ? 'blocked' : 'offline'); }
  }, []);
  useEffect(() => {
    setHandlers({ lost: (e) => { if (e.code === 'NETWORK_UNAUTHORIZED') setNetwork('blocked'); else if (['SESSION_REQUIRED', 'SESSION_EXPIRED'].includes(e.code)) void refresh(); else { setSession(null); setProblem(e); } }, identity: () => new Promise((r) => setAsk(() => (ok: boolean) => { setAsk(null); r(ok); })) });
    void (async () => { await reloadConfig(); await refresh(); setReady(true); })();
  }, [refresh, reloadConfig]);
  const v = useMemo<Ctx>(() => ({
    config, session, ready, problem, network, refresh, reloadConfig, clear: () => setProblem(null),
    signOut: async () => { await api.post('/auth/logout', {}, { quiet: true }).catch(() => {}); nav('/', { replace: true }); setSession(null); setProblem(null); },
    can: (...p) => p.some((x) => session?.user.permissions.includes(x)),
  }), [config, session, ready, problem, network, refresh, reloadConfig, nav]);
  return <C value={v}>{children}{ask && <Identity done={ask} />}</C>;
}
function Identity({ done }: { done: (ok: boolean) => void }) {
  const [password, setP] = useState('');
  return <Modal title="Confirm it is you" onClose={() => done(false)} size="max-w-sm"><Form submit="Confirm" onCancel={() => done(false)} onSubmit={async () => { await api.post('/auth/reauth', { password }); done(true); }}>
    <p>This is a sensitive action. Enter your password.</p><Password value={password} onChange={setP} autoComplete="current-password" autoFocus /></Form></Modal>;
}
