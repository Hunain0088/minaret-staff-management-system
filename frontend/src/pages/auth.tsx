import { ArrowLeft, Loader2, LockKeyhole, Smartphone, WifiOff } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
// Bundled as well, so the logo also shows when the server refuses the network or cannot be reached.
import officialLogo from '../assets/logo.png';
import { KeyMissing, prove } from '../devicekey';
import { api, ApiError, fmtDate, fmtTime, useLoad, useServerClock } from '../lib';
import { appIsOld, AppUpdate, MustUpdate } from '../app';
import { useSession, type Problem } from '../session';
import { Button, Form, Load, Note, Password, Text } from '../ui';

type Ink = { x: number; y: number; w: number; h: number; ratio: number };
const inkCache = new Map<string, Ink>();
/** Finds the drawn part of the logo so that empty margins in the file do not shrink it on screen. The picture itself is never changed. */
function inkOf(img: HTMLImageElement): Ink {
  const k = 160 / Math.max(img.naturalWidth, img.naturalHeight), W = Math.max(1, Math.round(img.naturalWidth * k)), H = Math.max(1, Math.round(img.naturalHeight * k)), full = { x: 0, y: 0, w: 1, h: 1, ratio: img.naturalWidth / img.naturalHeight };
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true }); if (!g) return full;
  g.drawImage(img, 0, 0, W, H); const px = g.getImageData(0, 0, W, H).data; let l = W, t = H, r = -1, b = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; if (px[i + 3] > 90 && Math.min(px[i], px[i + 1], px[i + 2]) < 225) { l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y); } }
  if (r < l) return full;
  l = Math.max(0, l - 2); t = Math.max(0, t - 2); r = Math.min(W, r + 3); b = Math.min(H, b + 3);
  return { x: l / W, y: t / H, w: (r - l) / W, h: (b - t) / H, ratio: (r - l) / (b - t) };
}
export function Brand({ slim, size = 'w-[138px]' }: { slim?: boolean; size?: string }) {
  const { config } = useSession(), name = config?.organization.name ?? 'Minaret Education System', src = config?.logoVersion ? `/api/public/logo?v=${config.logoVersion}` : officialLogo, [ink, setInk] = useState<Ink | null>(inkCache.get(src) ?? null);
  return <span className={`relative block max-w-full overflow-hidden ${slim ? 'w-[138px] lg:w-[46px]' : size}`} style={{ aspectRatio: ink?.ratio ?? 2.2 }}>
    <img src={src} alt={name} onLoad={(e) => { const k = inkOf(e.currentTarget); inkCache.set(src, k); setInk(k); }} className="absolute max-w-none" style={ink ? { width: `${100 / ink.w}%`, left: `${(-ink.x / ink.w) * 100}%`, top: `${(-ink.y / ink.h) * 100}%` } : { opacity: 0 }} /></span>;
}
/** The navy half of the approved design beside the form. On phones the steps after sign-in keep only the logo, so the task stays on screen. */
function Frame({ children, brief }: { children: ReactNode; brief?: boolean }) {
  const { network } = useSession(), bad = { blocked: 'This device is not on the school network', offline: 'The school server is not answering' }[network as string];
  return <div className="grid min-h-dvh bg-surface max-md:grid-rows-[auto_1fr] md:grid-cols-[49%_51%]">
    <aside className={`hero flex flex-col justify-between gap-7 px-6 md:px-[clamp(25px,5vw,76px)] md:py-[52px] ${brief ? 'py-5' : 'pb-[30px] pt-6'}`}>
      <div className="w-fit rounded-[13px] bg-white px-4 py-2.5"><Brand size="w-[128px] md:w-[158px]" /></div>
      <div className={brief ? 'max-md:hidden' : ''}><div className="mb-[15px] h-1 w-[58px] rounded-lg bg-accent md:mb-6" /><p className="text-[34px] font-[650] leading-[1.06] tracking-[-1px] md:text-[clamp(38px,4.6vw,64px)] md:tracking-[-2px]">One school.<br />One secure<br /><span className="text-[#e8bc53]">staff portal.</span></p>
        <p className="mt-3 max-w-[420px] text-sm leading-[1.65] text-[#d7def4] md:mt-5 md:text-[17px]">Manage attendance, staff records and daily school operations through one dedicated internal workspace.</p></div>
      <p className="hidden items-center gap-3.5 text-[13px] text-[#d9dff2] md:flex" role="status"><span className="grid size-11 place-items-center rounded-xl border border-white/10 bg-white/10">{bad ? <WifiOff className="size-[18px] text-[#ffb0a8]" /> : <LockKeyhole className="size-[18px]" />}</span>{bad ?? 'Private school network · Authorized employees only'}</p>
    </aside>
    <main className="flex items-start justify-center px-6 pb-10 pt-8 md:items-center md:p-9"><div className="w-full max-w-[428px]">{children}<Copyright className="mt-10" /></div></main></div>;
}
export const Copyright = ({ className = '' }: { className?: string }) => <footer className={`no-print text-center text-xs text-muted ${className}`}>Copyright © 2027 by Minaret Education System</footer>;
const Head = ({ title, children }: { title: string; children?: ReactNode }) => <div className="mb-6"><h1 className="!text-[29px] md:!text-[34px] md:!tracking-[-1.3px]">{title}</h1>{children && <p className="mt-2.5 leading-[1.55] text-muted">{children}</p>}</div>;
const Eyebrow = ({ children }: { children: ReactNode }) => <p className="mb-3.5 text-xs font-bold uppercase tracking-[1.4px] text-[#8a6718] dark:text-accent">{children}</p>;

/** Line drawings for each situation, built from the shapes of the identity. */
const Art = ({ kind }: { kind: 'device' | 'network' | 'lock' | 'clock' | 'denied' | 'server' }) => {
  const line = { fill: 'none', stroke: 'var(--brand-ink)', strokeWidth: 3, strokeLinejoin: 'round', strokeLinecap: 'round' } as const, gem = (x: number, y: number, r = 9, c = 'var(--accent)') => <circle cx={x} cy={y} r={r * 0.85} fill={c} />;
  return <svg viewBox="0 0 220 130" className="mb-7 h-32 w-auto" aria-hidden>{{
    device: <><path {...line} d="M34 14h50a8 8 0 0 1 8 8v86a8 8 0 0 1-8 8H34a8 8 0 0 1-8-8V22a8 8 0 0 1 8-8zM50 104h18" />{gem(59, 58, 13)}<path {...line} strokeDasharray="6 8" d="M104 65h22" /><path {...line} stroke="var(--c-absent)" d="M142 14h50a8 8 0 0 1 8 8v86a8 8 0 0 1-8 8h-50a8 8 0 0 1-8-8V22a8 8 0 0 1 8-8zM156 54l22 22M178 54l-22 22" /></>,
    network: <><path {...line} d="M22 116V52a38 38 0 0 1 38-38h40v102" /><path {...line} d="M10 116h104M44 116V92h22v24M44 52h12M72 52h12M44 72h12M72 72h12" /><path {...line} stroke="var(--c-other)" d="M150 50a42 42 0 0 1 58 0M162 66a25 25 0 0 1 34 0" />{gem(179, 86, 9, 'var(--c-absent)')}<path {...line} stroke="var(--c-absent)" d="M150 104l58-72" /></>,
    lock: <><path {...line} d="M62 116V74a22 22 0 0 1 22-22h74v64zM86 52V38a24 24 0 0 1 48 0v14" />{gem(110, 80, 12)}<path {...line} d="M110 92v10" /><g>{[0, 1, 2, 3, 4].map((i) => <g key={i}>{gem(14, 30 + i * 21, 6, 'var(--c-absent)')}</g>)}</g></>,
    clock: <><path {...line} d="M54 116V66a52 52 0 0 1 52-52h60v102z" /><path {...line} d="M110 40v28l18 12" />{gem(110, 40, 6)}<path {...line} stroke="var(--c-other)" d="M66 116h88" />{[0, 1, 2].map((i) => <g key={i}>{gem(184, 104 - i * 24, 8, i ? 'var(--c-other)' : 'var(--accent)')}</g>)}</>,
    denied: <><path {...line} d="M40 118V62a46 46 0 0 1 46-46h54v102zM30 118h120" />{gem(122, 70, 7)}<path {...line} stroke="var(--c-absent)" strokeWidth={5} d="M20 92h180" />{[60, 110, 160].map((x) => <g key={x}>{gem(x, 92, 10, 'var(--c-absent)')}</g>)}</>,
    server: <><path {...line} d="M30 58V38a24 24 0 0 1 24-24h76v44zM30 66h100v44H30zM52 36h30M52 88h30" />{gem(112, 36, 7, 'var(--c-other)')}{gem(112, 88, 7, 'var(--c-other)')}<path {...line} strokeDasharray="6 8" stroke="var(--c-other)" d="M140 62h20" /><path {...line} stroke="var(--c-absent)" d="M172 52l20 20M192 52l-20 20" /></>,
  }[kind]}</svg>;
};
const Steps = ({ items }: { items: ReactNode[] }) => <ul className="mb-7 space-y-3">{items.map((t, i) => <li key={i} className="flex gap-3"><span className="gem mt-2" /><span>{t}</span></li>)}</ul>;
const toContact = <Link to="/policies/contact" className="btn btn-plain">Contact administration</Link>;
type Kind = Parameters<typeof Art>[0]['kind'];
const SCREENS: Record<string, { art: Kind; title: string; text?: string; steps?: ReactNode[]; contact?: boolean; action?: string }> = {
  ACCOUNT_LOCKED: { art: 'lock', title: 'Your account is locked', text: 'There were too many wrong passwords.', steps: ['Wait for the lock to end, then try again carefully.', 'If you have forgotten your password, use "Forgot password?" on the sign-in page.', 'If it was not you, tell administration now.'], contact: true },
  SESSION_EXPIRED: { art: 'clock', title: 'Your session has ended', text: 'You were signed out to protect your account. Anything you saved is safe.', action: 'Sign in again' },
  SESSION_REVOKED: { art: 'clock', title: 'You were signed out', action: 'Sign in again' },
  DEVICE_UNAUTHORIZED: { art: 'device', title: 'This is not your registered device', text: 'The device is no longer approved for your account.', steps: ['Use your own phone or computer.', 'New phone? Sign in on it and ask for approval.', 'Never let a colleague sign in for you.'], contact: true },
  DEVICE_ADDRESS: { art: 'device', title: 'This is not your registered phone', text: 'The Wi-Fi address (MAC) of this device is not the one saved for your account.', steps: ['Use the phone you registered, on the staff Wi-Fi.', 'iPhone: Wi-Fi settings of this network, Private Wi-Fi Address, choose Fixed. Android: Privacy, keep the same choice as on the day you registered.', 'Same phone, but the Wi-Fi was forgotten or reset? Sign in again. Administration can then approve the new address.'], contact: true },
  ADDRESS_UNREADABLE: { art: 'network', title: 'The server cannot see this device', text: 'Its Wi-Fi address could not be read, so it cannot be registered.', steps: ['Connect to the staff Wi-Fi and turn off any VPN.', 'If it happens on every phone, a Super Administrator must check the address setting on the server.'], contact: true },
  DEVICE_TAKEN: { art: 'device', title: 'This device belongs to another account', text: 'Each phone or computer works for one person only, so you cannot sign in here.', steps: ['Sign in on your own phone or computer.', 'Is this now your device? Administration must first remove the earlier account from it.'], contact: true },
  DEVICE_REJECTED: { art: 'device', title: 'Your request was not approved', text: 'If this is your own device, speak to administration.', contact: true },
  ACCOUNT_INACTIVE: { art: 'denied', title: 'This account is not active', text: 'Administration can tell you why and activate it again.', contact: true },
  NETWORK_UNAUTHORIZED: { art: 'network', title: 'You are not on the school network', text: 'The Staff Portal opens only inside the school.', steps: ['Turn on Wi-Fi and choose the staff network.', 'Turn off mobile data.', 'Turn off any VPN.'], action: 'Check again' },
  OFFLINE: { art: 'server', title: 'The school server is not answering', steps: ['Check that you are connected to the staff Wi-Fi.', 'If you are, tell administration that the server may be off.'], action: 'Check again' },
  ACCESS_DENIED: { art: 'denied', title: 'You cannot open this page', text: 'Your account does not have permission for it. A Super Administrator can change what you may do.', contact: true },
};
export function ProblemScreen({ p, onBack, action = 'Back to sign in' }: { p: NonNullable<Problem> & { details?: any }; onBack: () => void; action?: string }) {
  const s = SCREENS[p.code] ?? { ...SCREENS.ACCESS_DENIED, title: 'Sign-in was not completed', text: undefined }, until = p.details?.until ? Date.parse(p.details.until) : 0, now = useServerClock(), left = Math.max(0, Math.ceil((until - +now) / 1000));
  useEffect(() => { document.title = `${s.title} | Minaret Staff Portal`; }, [s.title]);
  return <div role="alert"><Art kind={s.art} /><Head title={s.title}>{s.text ?? p.message}</Head>
    {!!until && <div className="mb-6 flex items-baseline gap-3 border-y py-4"><span className="figure text-4xl">{String(Math.floor(left / 60)).padStart(2, '0')}:{String(left % 60).padStart(2, '0')}</span><span className="text-muted">{left ? `until ${fmtTime(new Date(until))}` : 'You can try again now'}</span></div>}
    {s.steps && <Steps items={s.steps} />}<div className="flex flex-wrap gap-2"><Button variant="primary" onClick={onBack}>{s.action ?? action}</Button>{s.contact && toContact}</div></div>;
}
/** The two steps of a new device. They are a real sequence, so they are numbered. */
const Progress = ({ at }: { at: number }) => <ol className="mb-8 grid grid-cols-2 gap-2 text-sm" aria-label={`Step ${at} of 2`}>{['Device', 'Approval'].map((t, i) => <li key={t} aria-current={i + 1 === at ? 'step' : undefined} className={i + 1 <= at ? 'font-semibold' : 'text-muted'}><span className="mb-1.5 block h-1.5 rounded-full" style={{ background: i + 1 <= at ? 'var(--accent)' : 'var(--line)' }} />{i + 1}. {t}</li>)}</ol>;
function Login({ onProblem, onForgot }: { onProblem: (p: ApiError) => void; onForgot: () => void }) {
  const { refresh, clear } = useSession(), [employeeId, setId] = useState(''), [password, setP] = useState('');
  useEffect(() => { document.title = 'Sign in | Minaret Staff Portal'; }, []);
  return <><AppUpdate /><Eyebrow>Staff access</Eyebrow><Head title="Welcome back.">Sign in to your Minaret staff account.</Head>
    <Form submit="Sign in" wide onSubmit={async () => { try { await api.post('/auth/login', { employeeId, password }, { quiet: true }); clear(); await refresh(); } catch (e) { if (e instanceof ApiError && SCREENS[e.code]) return onProblem(e); setP(''); throw e; } }}>
      <Text label="Name or Employee ID" name="employeeId" value={employeeId} onChange={setId} placeholder="Your full name or MES-0001" autoComplete="username" autoCapitalize="words" spellCheck={false} autoFocus /><Password name="password" value={password} onChange={setP} placeholder="Enter your password" autoComplete="current-password" /></Form>
    <p className="mt-4 flex justify-between gap-4 text-[13px]"><button onClick={onForgot} className="font-[650] text-brand-ink hover:underline">Forgot password?</button><Link to="/policies/privacy" className="font-[650] text-brand-ink hover:underline">Privacy policy</Link></p></>;
}
export function NewPassword({ min, onDone, seen }: { min: number; onDone: () => Promise<unknown>; seen?: boolean }) {
  const { config } = useSession();
  const [cur, setCur] = useState(''), [a, setA] = useState(''), [b, setB] = useState('');
  return <Form submit="Change password" onSubmit={async () => { if (a !== b) throw new Error('The two new passwords are not the same.'); await api.post('/auth/change-password', { currentPassword: cur, newPassword: a }); setCur(''); setA(''); setB(''); await onDone(); }}>
    <Password label="Current password" value={cur} onChange={setCur} autoComplete="current-password" /><Password label="New password" value={a} onChange={setA} autoComplete="new-password" hint={`At least ${min} characters. Three or four unrelated words work well.`} /><Password label="Repeat new password" value={b} onChange={setB} autoComplete="new-password" />
    {seen && config?.passwordsSeen && <Note>School administration (Super Administrators) can see this password. Do not use one that you also use for email, a bank or anything else.</Note>}</Form>;
}
/** Only the system name, for example "Android / Chrome". Nothing that could identify the person's phone uniquely. */
function platform() {
  const u = navigator.userAgent, os = /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) || (/Mac/.test(u) && navigator.maxTouchPoints > 1) ? 'iPad' : /Android ([\d.]+)/.exec(u)?.[0] ?? (/Windows/.test(u) ? 'Windows' : /Mac/.test(u) ? 'macOS' : /Linux/.test(u) ? 'Linux' : 'Other system');
  return `${os} / ${/Edg/.test(u) ? 'Edge' : /SamsungBrowser/.test(u) ? 'Samsung Internet' : /Firefox/.test(u) ? 'Firefox' : /Chrome|CriOS/.test(u) ? 'Chrome' : /Safari/.test(u) ? 'Safari' : 'Browser'}`;
}
function DeviceRequest() {
  const { refresh, session } = useSession(), old = session!.replaces, [label, setL] = useState(() => `My ${/iPhone/.test(navigator.userAgent) ? 'iPhone' : /Mobi|Android/.test(navigator.userAgent) ? 'phone' : 'computer'}`);
  return <><Progress at={1} /><Head title={old ? 'New device' : 'Set up this device'}>{old ? `Your account is registered on "${old}". Ask administration to approve this device instead. When they do, the old one is signed out.` : session!.user.role === 'SUPER_ADMIN' ? 'A Super Administrator may use two devices. Approve this one on the device where you are already signed in.' : 'You will use this device, and only this one, to sign in and mark attendance. An administrator must approve it.'}</Head>
    <Form submit="Request approval" wide onSubmit={async () => { await api.post('/auth/device/request', { label, platform: platform() }); await refresh(); }}><Text label="Name for this device" name="label" value={label} onChange={setL} maxLength={60} /></Form></>;
}
function Pending() {
  const { session, refresh } = useSession();
  useEffect(() => { const t = setInterval(refresh, 3000); return () => clearInterval(t); }, [refresh]);
  return <><Progress at={2} /><Head title="Waiting for approval">{session!.device?.newAddress ? 'This is your registered device, but it has a new address on the Wi-Fi. ' : ''}A Super Administrator has been notified. Tell them this code. Keep this page open: when they approve, you are signed in automatically.</Head>
    <div className="navy frame mb-6 p-8 text-center"><p className="text-muted">Verification code</p><p className="figure mt-2 text-4xl tracking-[0.16em]" data-testid="code">{session!.device?.verificationCode}</p><p className="mt-4 flex items-center justify-center gap-2 text-muted"><Smartphone className="size-4" />{session!.device?.label}</p></div><p className="mb-6 flex items-center gap-3" role="status"><span className="gem animate-pulse" />Waiting for a Super Administrator</p></>;
}
/** Proves by itself that this is the approved device. Nothing to press, unless something goes wrong. */
function DeviceStep({ enroll }: { enroll?: boolean }) {
  const { refresh } = useSession(), [error, setError] = useState(''), started = useRef(false);
  const another = () => api.post('/auth/device/new').then(refresh, (e) => setError(e.message));
  const go = async () => {
    setError('');
    const base = enroll ? '/auth/device/enroll' : '/auth/device/verify';
    try { await api.post(enroll ? `${base}/verify` : base, await prove(await api.post(`${base}/options`, {}, { quiet: true })), { quiet: true }); await refresh(); }
    catch (e) { if (e instanceof KeyMissing && !enroll) return void another(); setError((e as Error).message); }
  };
  useEffect(() => { if (!started.current) { started.current = true; void go(); } }, []);
  if (!error) return <div role="status"><Loader2 className="mb-5 size-9 animate-spin text-brand-ink" /><Head title={enroll ? 'Approved' : 'Signing you in'}>{enroll ? 'Your device was approved. Signing you in…' : 'Checking this device…'}</Head></div>;
  return <><Head title="Sign-in was not completed" /><div className="mb-5"><Note tone="bad">{error}</Note></div><div className="flex flex-wrap gap-2"><Button variant="primary" onClick={go}>Try again</Button>{!enroll && <Button onClick={another}>Ask for approval again</Button>}</div></>;
}
/** The person chooses the new password here. It starts to work when a Super Administrator has compared the code and approved. */
function Forgot({ onDone }: { onDone: (e?: ApiError) => void }) {
  const { config, clear, refresh } = useSession(), [who, setWho] = useState(''), [old, setOld] = useState(''), [lost, setLost] = useState(false), [a, setA] = useState(''), [b, setB] = useState(''), [asked, setAsked] = useState<{ token: string; code: string } | null>(null), [end, setEnd] = useState(''), min = config?.minPasswordLength ?? 10;
  useEffect(() => { document.title = 'Forgot password | Minaret Staff Portal'; }, []);
  useEffect(() => {
    if (!asked || end) return;
    let on = true;
    const t = setInterval(async () => {
      const r = await api.post('/auth/forgot/status', { token: asked.token }, { quiet: true }).catch(() => null);
      if (!on || !r || r.status === 'PENDING') return;
      on = false; clearInterval(t);
      if (r.status !== 'APPROVED') return setEnd(r.status === 'REJECTED' ? 'Administration did not approve this request. Your old password still works.' : 'This request is no longer open. Send a new one.');
      try { await api.post('/auth/login', { employeeId: who, password: a }, { quiet: true }); clear(); await refresh(); onDone(); } catch (e) { onDone(e instanceof ApiError && SCREENS[e.code] ? e : undefined); }
    }, 4000);
    return () => { on = false; clearInterval(t); };
  }, [asked, end]);
  const back = <button onClick={() => onDone()} className="-ml-1 mb-5 flex min-h-9 items-center gap-1.5 rounded-lg px-1 text-[13px] font-[650] text-brand-ink hover:underline"><ArrowLeft className="size-4" />Back to sign in</button>;
  if (end) return <>{back}<Head title="Password not changed">{end}</Head><Button variant="primary" onClick={() => { setEnd(''); setAsked(null); }}>Try again</Button></>;
  if (asked) return <>{back}<Head title="Waiting for approval">A Super Administrator has been notified. Tell them this code. Keep this page open: when they approve, your new password works and you are signed in.</Head><div className="navy frame mb-6 p-8 text-center"><p className="text-muted">Verification code</p><p className="figure mt-2 text-4xl tracking-[0.16em]" data-testid="code">{asked.code}</p><p className="mt-4 text-muted">{who}</p></div><p className="flex items-center gap-3" role="status"><span className="gem animate-pulse" />Waiting for a Super Administrator</p></>;
  const ask = async () => setAsked(await api.post('/auth/forgot', { employeeId: who, newPassword: a, platform: platform() }, { quiet: true }));
  const change = async () => {
    try { if (!(await api.post('/auth/forgot/change', { employeeId: who, oldPassword: old, newPassword: a }, { quiet: true })).changed) return await ask(); }
    catch (e) { if (e instanceof ApiError && SCREENS[e.code]) return onDone(e); throw e; }
    try { await api.post('/auth/login', { employeeId: who, password: a }, { quiet: true }); clear(); await refresh(); onDone(); } catch (e) { onDone(e instanceof ApiError && SCREENS[e.code] ? e : undefined); }
  };
  return <>{back}<Head title="Forgot password">{lost ? 'Choose a new password. It starts to work after a Super Administrator approves it.' : 'Enter your old password and choose a new one. On your registered device it works at once; on another device a Super Administrator approves it.'}</Head><Form key={String(lost)} submit={lost ? 'Send request' : 'Change password'} wide onSubmit={async () => { if (a !== b) throw new Error('The two new passwords are not the same.'); await (lost ? ask() : change()); }}>
    <Text label="Name or Employee ID" name="employeeId" value={who} onChange={setWho} placeholder="Your full name or MES-0001" autoComplete="username" spellCheck={false} autoFocus />{!lost && <Password label="Old password" name="oldPassword" value={old} onChange={setOld} autoComplete="current-password" />}<Password label="New password" name="newPassword" value={a} onChange={setA} autoComplete="new-password" hint={`At least ${min} characters. You may use your name with something added, not your name alone.`} /><Password label="Repeat new password" value={b} onChange={setB} autoComplete="new-password" /></Form>
    <p className="mt-4 text-[13px]"><button onClick={() => { setLost(!lost); setOld(''); }} className="font-[650] text-brand-ink hover:underline">{lost ? 'I know my old password' : 'I do not remember my old password'}</button></p>
    <p className="mt-5 text-[13px] text-muted">{config?.cloud ? `${config.passwordsSeen ? 'Super Administrators can see staff passwords, so do' : 'Do'} not use a password from your email or bank. A Super Administrator who forgot the own password asks the person who manages the hosting account.` : 'Super Administrators can see staff passwords, so do not use one from your email or bank. A Super Administrator who forgot the own password uses ADMIN-TOOLS on the server computer.'}</p></>;
}
function Mfa({ setup }: { setup?: boolean }) {
  const { refresh } = useSession(), [code, setCode] = useState(''), [s, setS] = useState<{ qr: string; secret: string } | null>(null);
  useEffect(() => { if (setup) void api.post('/auth/mfa/setup').then(setS); }, [setup]);
  return <><Head title={setup ? 'Set up your authenticator' : 'Enter your authenticator code'}>{setup ? 'Super Administrators need a second step. Scan this with any authenticator app; it works without internet.' : 'Open your authenticator app and enter the current code.'}</Head>
    {setup && s && <div className="panel mb-5 flex flex-wrap items-center gap-5 p-4"><img src={s.qr} alt="QR code for the authenticator app" className="size-44 rounded-xl bg-white" /><div className="min-w-0 flex-1 basis-40"><p className="text-muted">Or type this key</p><p className="break-all font-semibold" data-testid="secret">{s.secret.match(/.{4}/g)!.join(' ')}</p></div></div>}
    <Form submit="Continue" wide onSubmit={async () => { await api.post('/auth/mfa/verify', { code }); await refresh(); }}><Text label="6-digit code" name="code" value={code} onChange={(v) => setCode(v.replace(/\D/g, ''))} inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus /></Form></>;
}

export function AuthFlow() {
  const { session, problem, network, clear, reloadConfig, refresh, signOut, config } = useSession(), [local, setLocal] = useState<ApiError | null>(null), [forgot, setForgot] = useState(false);
  const retry = async () => { await reloadConfig(); await refresh(); };
  let view: ReactNode;
  if (network === 'blocked') view = <ProblemScreen p={{ code: 'NETWORK_UNAUTHORIZED', message: '' }} onBack={retry} />;
  else if (network === 'offline') view = <ProblemScreen p={{ code: 'OFFLINE', message: 'No answer from the school server.' }} onBack={retry} />;
  else if (local || problem) view = <ProblemScreen p={(local ?? problem)!} onBack={() => { setLocal(null); clear(); }} />;
  else if (!session && appIsOld && config?.newestAppOnly !== false) view = <MustUpdate />;
  else if (!session) view = forgot ? <Forgot onDone={(e) => { setForgot(false); if (e) setLocal(e); }} /> : <Login onProblem={setLocal} onForgot={() => setForgot(true)} />;
  else view = { DEVICE_REQUEST: <DeviceRequest />, DEVICE_PENDING: <Pending />, DEVICE_ENROLL: <DeviceStep enroll />, DEVICE_VERIFY: <DeviceStep />, MFA_SETUP: <Mfa setup />, MFA_VERIFY: <Mfa />, FULL: null }[session.stage];
  // Every step after the password can be left again.
  const leave = session && !problem && !local && network === 'ok' ? <button onClick={signOut} className="-ml-1 mb-5 flex min-h-9 items-center gap-1.5 rounded-lg px-1 text-[13px] font-[650] text-brand-ink hover:underline"><ArrowLeft className="size-4" />Back to sign in</button> : null;
  return <Frame brief={!!session || forgot || !!problem || !!local || network === 'blocked' || network === 'offline'}><div key={session?.stage ?? (forgot ? 'forgot' : undefined) ?? local?.code ?? problem?.code ?? network} className="enter">{leave}{view}</div></Frame>;
}

/** Policies use a tiny subset of Markdown: "## " headings, "- " lists and paragraphs. Rendered as text, never as HTML. */
export function PolicyText({ text }: { text: string }) {
  return <div className="prose-policy max-w-[70ch]">{text.split(/\n{1,}(?=## )|\n\n+/).map((b, i) => {
    const lines = b.split('\n'), out: ReactNode[] = []; let li: string[] = [];
    const flush = () => { if (li.length) out.push(<ul key={out.length}>{li.map((l, j) => <li key={j}>{l}</li>)}</ul>); li = []; };
    for (const l of lines) { if (l.startsWith('- ')) { li.push(l.slice(2)); continue; } flush(); if (l.startsWith('## ')) out.push(<h2 key={out.length}>{l.slice(3)}</h2>); else if (l.trim()) out.push(<p key={out.length}>{l}</p>); }
    flush(); return <div key={i}>{out}</div>;
  })}</div>;
}
export function Policies({ slug }: { slug: string }) {
  const { config, network } = useSession(), list = useLoad<any[]>('/public/policies'), p = useLoad<any>(slug === 'contact' ? null : `/public/policies/${slug}`);
  useEffect(() => { document.title = `${slug === 'contact' ? 'Contact administration' : p.data?.title ?? 'Policy'} | Minaret Staff Portal`; }, [slug, p.data]);
  if (network === 'blocked' || network === 'offline') return <AuthFlow />;
  const o = config?.organization;
  return <div className="mx-auto max-w-5xl px-5 py-8"><div className="mb-8 flex flex-wrap items-center justify-between gap-4 border-b pb-5"><div className="logo-plate"><Brand size="w-44" /></div><Link to="/" className="btn btn-plain btn-sm no-print text-ink">Back to the system</Link></div>
    <div className="grid gap-8 md:grid-cols-[220px_1fr]"><nav className="no-print flex flex-col gap-1">{[...(list.data ?? []), { slug: 'contact', title: 'Contact administration' }].map((x) => <Link key={x.slug} to={`/policies/${x.slug}`} aria-current={x.slug === slug ? 'page' : undefined} className={`rounded-lg px-3 py-2 ${x.slug === slug ? 'bg-sunken font-semibold' : 'hover:bg-sunken'}`}>{x.title}</Link>)}</nav>
      <article>{slug === 'contact' ? <><h1>Contact administration</h1><p className="mt-3">{o?.contactNote}</p>{o?.contactPhone && <p className="mt-2">Phone: {o.contactPhone}</p>}{o?.contactEmail && <p className="mt-2">Email: {o.contactEmail}</p>}</> : <Load from={p}>{(d) => <><h1>{d.title}</h1><p className="mt-1 mb-4 text-muted">Version {d.version}, {d.approvedAt ? `approved ${fmtDate(d.approvedAt)}` : `updated ${fmtDate(d.updatedAt)}`}</p>{!d.approvedAt && <Note tone="warn">Draft. This policy has not yet been approved by the school.</Note>}<PolicyText text={d.body} /></>}</Load>}</article></div><Copyright className="mt-10 border-t pt-5" /></div>;
}
