import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, ChevronsUpDown, FileSpreadsheet, Inbox, Info, Loader2, Search, X } from 'lucide-react';
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ComponentProps, type ComponentType, type FormEvent, type ReactNode } from 'react';
import { Link, NavLink } from 'react-router';
import { api, ApiError, fmtClock, fmtDate, label, type Loaded } from './lib';
import { useMayDownload } from './session';

// ---- Notices ----------------------------------------------------------------
type Toast = { id: number; ok: boolean; text: string };
const ToastCtx = createContext<{ ok: (t: string) => void; fail: (e: unknown) => void }>(null!);
export const useToast = () => useContext(ToastCtx);
export const message = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');
export function ToastProvider({ children }: { children: ReactNode }) {
  const [list, set] = useState<Toast[]>([]), n = useRef(0);
  const v = useMemo(() => {
    const add = (ok: boolean, text: string) => { const id = ++n.current; set((l) => [...l.slice(-2), { id, ok, text }]); setTimeout(() => set((l) => l.filter((t) => t.id !== id)), ok ? 5000 : 9000); };
    return { ok: (t: string) => add(true, t), fail: (e: unknown) => add(false, message(e)) };
  }, []);
  return <ToastCtx value={v}>{children}
    <div className="no-print fixed inset-x-4 bottom-20 z-[100] lg:bottom-4 flex flex-col items-end gap-2 pointer-events-none" aria-live="polite">
      {list.map((t) => <div key={t.id} role={t.ok ? 'status' : 'alert'} className="pop panel pointer-events-auto flex w-full max-w-sm items-start gap-3 p-3 shadow-lg">
        {t.ok ? <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-ok" /> : <AlertTriangle className="mt-0.5 size-5 shrink-0 text-bad" />}
        <p className="grow">{t.text}</p><button aria-label="Dismiss" onClick={() => set((l) => l.filter((x) => x.id !== t.id))}><X className="size-4 text-muted" /></button>
      </div>)}
    </div></ToastCtx>;
}

// ---- Small pieces -----------------------------------------------------------
export function Button({ variant = 'plain', small, busy, children, className = '', ...p }: ComponentProps<'button'> & { variant?: 'primary' | 'plain' | 'danger' | 'gold'; small?: boolean; busy?: boolean }) {
  return <button type="button" {...p} disabled={p.disabled || busy} aria-busy={busy} className={`btn btn-${variant} ${small ? 'btn-sm' : ''} ${className}`}>{busy && <Loader2 className="size-4 animate-spin" />}{children}</button>;
}
const TONE: Record<string, string> = {
  PRESENT: 'ok', ON_TIME: 'ok', GRACE: 'grace', ACTIVE: 'ok', APPROVED: 'ok', SUCCESS: 'ok', INFO: 'off', LATE: 'warn', HALF_DAY: 'part', EARLY_DEPARTURE: 'part', MISSING_CHECKOUT: 'part', PENDING: 'warn', SUSPENDED: 'warn', RUNNING: 'warn', WARNING: 'warn',
  ABSENT: 'bad', REJECTED: 'bad', REVOKED: 'bad', FAILED: 'bad', BLOCKED: 'bad', CRITICAL: 'bad', ON_LEAVE: 'leave',
};
const TONES: Record<string, string> = { ok: 'bg-ok-bg text-ok', grace: 'bg-grace-bg text-grace', warn: 'bg-warn-bg text-warn', part: 'bg-surface text-warn ring-1 ring-inset ring-current', bad: 'bg-bad-bg text-bad', leave: 'bg-leave-bg text-leave', info: 'bg-info-bg text-info', off: 'bg-off-bg text-off' };
export const Badge = ({ value, children, tone }: { value?: string | null; children?: ReactNode; tone?: string }) => (value || children ? <span className={`tag ${TONES[tone ?? TONE[value ?? ''] ?? 'off']}`}>{children ?? label(value)}</span> : null);

type Arrival = { date?: string; status?: string; checkInAt?: string | null; lateMinutes?: number; shift?: { startTime: string } | null };
/** How someone arrived: on time, inside the grace period, or late. Based on the server's times, for display only. */
export function arrival(r: Arrival, date = r.date): 'ON_TIME' | 'GRACE' | 'LATE' | null {
  if (!r.checkInAt) return null; if (r.lateMinutes) return 'LATE'; if (!r.shift || !date) return 'ON_TIME';
  return Date.parse(r.checkInAt) >= Date.parse(`${date}T${r.shift.startTime}:00+05:00`) + 6e4 ? 'GRACE' : 'ON_TIME';
}
/** The status of a day. A plain "present" is shown as on time or within grace. */
export const DayStatus = ({ r, date }: { r: Arrival; date?: string }) => <Badge value={r.status === 'PRESENT' ? arrival(r, date) : r.status} />;
export const dayColor = (r: Arrival, date?: string) => { const a = arrival(r, date); return `var(--c-${r.status === 'ON_LEAVE' ? 'leave' : r.status === 'ABSENT' ? 'absent' : a === 'GRACE' ? 'grace' : a === 'LATE' ? 'late' : a ? 'ontime' : 'other'})`; };
export const Legend = ({ items }: { items: [string, string][] }) => <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">{items.map(([k, l]) => <li key={k} className="flex items-center gap-2"><span className="gem" style={{ background: `var(--c-${k})` }} />{l}</li>)}</ul>;
export const STATUS_LEGEND: [string, string][] = [['ontime', 'On time'], ['grace', 'Grace period'], ['late', 'Late'], ['absent', 'Absent'], ['leave', 'On leave'], ['other', 'Holiday or off day']];

export const Tooltip = ({ text, children, below }: { text: string; children: ReactNode; below?: boolean }) => { const id = useId(); return <span className="tip inline-flex" aria-describedby={id}>{children}<span role="tooltip" id={id} style={below ? { bottom: 'auto', top: 'calc(100% + 8px)' } : undefined}>{text}</span></span>; };
export const Switch = ({ label: l, checked, onChange, hint, disabled }: { label: ReactNode; checked: boolean; onChange: (v: boolean) => void; hint?: string; disabled?: boolean }) => <button type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)} className="flex min-h-11 w-full items-center gap-3 text-left disabled:opacity-60"><span className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${checked ? 'bg-brand dark:bg-accent' : 'bg-[var(--c-other)]'}`}><span className={`absolute left-1 top-1 size-4 rounded-full bg-white transition-transform ${checked ? 'translate-x-5' : ''}`} /></span><span>{l}{hint && <span className="block text-sm text-muted">{hint}</span>}</span></button>;
export const Skeleton = ({ rows = 5 }: { rows?: number }) => <div role="status" className="space-y-3 p-4"><span className="sr-only">Loading</span><div className="skel h-8 w-1/3" />{Array.from({ length: rows }, (_, i) => <div key={i} className="flex gap-3"><div className="skel size-9 shrink-0" /><div className="grow space-y-2 py-1"><div className="skel h-3" style={{ width: `${80 - i * 9}%` }} /><div className="skel h-3 w-1/4" /></div></div>)}</div>;
/** A button that opens a small panel under it. Closes on Escape, on a click elsewhere, and after a choice. */
export function Dropdown({ button, label: l, children, width = 'w-64' }: { button: ReactNode; label: string; children: (close: () => void) => ReactNode; width?: string }) {
  const [open, set] = useState(false), ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!open) return; const off = (e: Event) => { if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) set(false); }; addEventListener('pointerdown', off); addEventListener('keydown', off); return () => { removeEventListener('pointerdown', off); removeEventListener('keydown', off); }; }, [open]);
  return <div ref={ref} className="relative"><button aria-label={l} aria-expanded={open} onClick={() => set(!open)} className="flex min-h-11 items-center gap-2 rounded-[9px] px-2 hover:bg-sunken">{button}</button>{open && <div className={`menu ${width} max-w-[calc(100vw-1.5rem)]`}>{children(() => set(false))}</div>}</div>;
}
/** Two dates with the ranges people ask for most. */
export function DateRange({ from, to, today, onChange }: { from: string; to: string; today: string; onChange: (r: { from: string; to: string }) => void }) {
  const add = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10), wd = new Date(`${today}T00:00:00Z`).getUTCDay() || 7, last = add(`${today.slice(0, 7)}-01`, -1);
  const P: [string, string, string][] = [['Today', today, today], ['This week', add(today, 1 - wd), today], ['This month', `${today.slice(0, 7)}-01`, today], ['Last month', `${last.slice(0, 7)}-01`, last]];
  return <fieldset className="min-w-0"><legend className="sr-only">Date range</legend><div className="flex flex-wrap items-end gap-3"><div className="grid grow grid-cols-2 gap-3 sm:max-w-sm"><Text label="From" type="date" value={from} max={to} onChange={(v) => v && onChange({ from: v, to })} /><Text label="To" type="date" value={to} min={from} onChange={(v) => v && onChange({ from, to: v })} /></div><div className="flex flex-wrap gap-1.5 pb-6">{P.map(([l, f, t]) => <button key={l} type="button" aria-pressed={f === from && t === to} onClick={() => onChange({ from: f, to: t })} className={`btn btn-sm ${f === from && t === to ? 'btn-primary' : 'btn-plain'}`}>{l}</button>)}</div></div></fieldset>;
}
/** One month on a seven-column grid. "cell" fills each day. */
export function MonthGrid({ ym, cell }: { ym: string; cell: (iso: string, n: number) => ReactNode }) {
  const [y, m] = ym.split('-').map(Number), lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7, days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return <div><div className="grid grid-cols-7 gap-1 pb-1 text-center text-sm text-muted">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <span key={d}>{d}</span>)}</div><div className="grid grid-cols-7 gap-1">{Array.from({ length: lead }, (_, i) => <span key={`x${i}`} />)}{Array.from({ length: days }, (_, i) => <div key={i} className="min-w-0">{cell(`${ym}-${String(i + 1).padStart(2, '0')}`, i + 1)}</div>)}</div></div>;
}
export const Page = ({ title, intro, actions, children }: { title: string; intro?: ReactNode; actions?: ReactNode; children: ReactNode }) => {
  useEffect(() => { document.title = `${title} | Minaret Staff Portal`; }, [title]);
  return <><header className="mb-[22px] flex flex-wrap items-end justify-between gap-4"><div className="max-w-2xl"><h1>{title}</h1>{intro && <p className="mt-1.5 text-sm text-muted">{intro}</p>}</div>{actions && <div className="actions no-print flex flex-wrap gap-2">{actions}</div>}</header>{children}</>;
};
export const Panel = ({ title, action, children, className = '', flush }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; flush?: boolean }) => (
  <section className={`panel min-w-0 ${className}`}>{title && <div className="flex items-center justify-between gap-3 px-[15px] pt-[17px] sm:px-[19px]"><h2>{title}</h2>{action}</div>}<div className={flush ? 'pt-1' : 'p-[15px] sm:p-[19px]'}>{children}</div></section>);
export const Empty = ({ title, children }: { title: string; children?: ReactNode }) => <div className="flex flex-col items-center px-6 py-10 text-center"><Inbox className="mb-2 size-7 text-muted" strokeWidth={1.5} /><p className="font-semibold">{title}</p>{children && <div className="mt-1 max-w-md text-muted">{children}</div>}</div>;
export const Note = ({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'bad' | 'ok'; children: ReactNode }) => <div className={`flex gap-2.5 rounded-[10px] border border-current/15 p-3.5 text-sm ${TONES[tone]}`} role={tone === 'bad' ? 'alert' : undefined}>{tone === 'ok' ? <CheckCircle2 className="mt-0.5 size-[18px] shrink-0" /> : tone === 'info' ? <Info className="mt-0.5 size-[18px] shrink-0" /> : <AlertTriangle className="mt-0.5 size-[18px] shrink-0" />}<div className="min-w-0">{children}</div></div>;
/** One figure in a row of figures, with its icon at the right, as in the approved design. */
export function Metric({ title, value, note, icon: I, tone = '', to }: { title: string; value: ReactNode; note: string; icon: ComponentType<{ className?: string; strokeWidth?: number }>; tone?: '' | 'gold' | 'green' | 'red' | 'blue' | 'purple'; to?: string }) {
  const c = { '': 'bg-info-bg text-brand-ink', gold: 'bg-[#fff4d8] text-[#8a6218] dark:bg-[#4a3a16] dark:text-[#ffd98a]', green: 'bg-ok-bg text-ok', red: 'bg-bad-bg text-bad', blue: 'bg-grace-bg text-grace', purple: 'bg-leave-bg text-leave' }[tone];
  const body = <><div className="min-w-0"><p className="text-[13px] text-muted">{title}</p><p className="figure my-2.5 text-[26px] sm:text-[32px]">{value}</p><p className="text-[11px] text-muted sm:text-xs">{note}</p></div><span className={`grid size-[33px] shrink-0 place-items-center rounded-xl sm:size-[41px] ${c}`}><I className="size-[17px] sm:size-5" strokeWidth={1.9} /></span></>, k = 'panel flex items-start justify-between gap-2.5 p-[15px] sm:p-[19px]';
  return to ? <Link to={to} className={`${k} hover:border-muted/50`}>{body}</Link> : <div className={k}>{body}</div>;
}
/** A line in a card: words on the left, a value or a tag on the right. */
export const Row = ({ title, note, children }: { title: ReactNode; note?: ReactNode; children?: ReactNode }) => <div className="flex items-center justify-between gap-3 border-b py-3 last:border-0"><div className="min-w-0"><p className={note ? 'font-bold' : ''}>{title}</p>{note && <p className="mt-1 text-[13px] text-muted">{note}</p>}</div><div className="shrink-0 text-right">{children}</div></div>;
/** Two related pages under one menu entry. */
export const PageTabs = ({ items }: { items: [string, string][] }) => <nav aria-label="Views" className="no-print mb-4 flex gap-1 overflow-x-auto overflow-y-hidden border-b">{items.map(([to, l]) => <NavLink key={to} to={to} end className={({ isActive }) => `-mb-px whitespace-nowrap border-b-[3px] px-3 py-2 font-medium ${isActive ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'}`}>{l}</NavLink>)}</nav>;
/** Saves the list on this page as an Excel file. */
export function ExcelButton({ path, small }: { path: string; small?: boolean }) { const [busy, set] = useState(false), toast = useToast(), may = useMayDownload(); if (!may) return null; return <Button small={small} busy={busy} onClick={async () => { set(true); try { await api.download(path); toast.ok('Excel file saved to your downloads.'); } catch (e) { toast.fail(e); } finally { set(false); } }}>{!busy && <FileSpreadsheet className="size-4" />}Excel</Button>; }
export const Spinner = () => <div className="grid place-items-center py-14 text-muted" role="status"><Loader2 className="size-6 animate-spin" /><span className="sr-only">Loading</span></div>;
export function Load<T>({ from, children }: { from: Loaded<T>; children: (d: T) => ReactNode }) {
  if (from.data) return <div className={from.loading ? 'opacity-60 transition-opacity' : 'transition-opacity'}>{children(from.data)}</div>;
  if (from.error) return <div className="space-y-3"><Note tone="bad">{from.error.message}</Note><Button onClick={() => from.reload()}>Try again</Button></div>;
  return <Skeleton />;
}
export const Facts = ({ items }: { items: [string, ReactNode][] }) => <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">{items.map(([k, v]) => <div key={k} className="min-w-0"><dt className="text-sm text-muted">{k}</dt><dd className="break-words font-medium">{v === null || v === undefined || v === '' ? <span className="font-normal text-muted">Not recorded</span> : v}</dd></div>)}</dl>;
export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: [T, string, number?][] }) {
  return <div role="tablist" className="no-print mb-4 flex gap-1 overflow-x-auto overflow-y-hidden border-b">{items.map(([k, l, n]) => <button key={k} role="tab" aria-selected={k === value} onClick={() => onChange(k)} className={`-mb-px whitespace-nowrap border-b-[3px] px-3 py-2 font-medium ${k === value ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'}`}>{l}{!!n && <span className="ml-1.5 rounded-full bg-warn-bg px-1.5 text-xs font-bold text-warn">{n}</span>}</button>)}</div>;
}

// ---- Forms ------------------------------------------------------------------
const ErrCtx = createContext<ApiError | null>(null);
/** A form that shows server-side validation messages beside the matching fields. */
export function Form({ onSubmit, submit, children, onCancel, danger, wide }: { onSubmit: () => Promise<unknown>; submit: string; children: ReactNode; onCancel?: () => void; danger?: boolean; wide?: boolean }) {
  const [error, setError] = useState<ApiError | null>(null), [busy, setBusy] = useState(false);
  const go = async (e: FormEvent) => { e.preventDefault(); if (busy) return; setBusy(true); setError(null); try { await onSubmit(); } catch (x) { setError(x instanceof ApiError ? x : new ApiError(0, '', message(x))); } finally { setBusy(false); } };
  return <ErrCtx value={error}><form onSubmit={go} noValidate className="space-y-4">{error && <Note tone="bad">{error.message}{Array.isArray(error.details) && <ul className="mt-1 list-disc pl-4 text-sm">{error.details.map((d: any, i: number) => <li key={i}>{d.message}</li>)}</ul>}</Note>}{children}
    <div className={`flex flex-wrap gap-2 ${wide ? '' : 'justify-end'}`}>{onCancel && <Button onClick={onCancel}>Cancel</Button>}<Button type="submit" variant={danger ? 'danger' : 'primary'} busy={busy} className={wide ? 'w-full' : ''}>{submit}</Button></div></form></ErrCtx>;
}
export function Field({ label: l, name, hint, children }: { label: string; name?: string; hint?: ReactNode; children: (p: { id: string; 'aria-invalid'?: boolean; 'aria-describedby'?: string }) => ReactNode }) {
  const id = useId(), err = useContext(ErrCtx)?.field(name ?? '');
  return <div className="min-w-0"><label htmlFor={id} className="mb-[7px] block text-[13px] font-[650] text-ink/80">{l}</label>{children({ id, 'aria-invalid': !!err || undefined, 'aria-describedby': err || hint ? `${id}-d` : undefined })}{(err || hint) && <p id={`${id}-d`} className={`mt-1 text-sm ${err ? 'font-medium text-bad' : 'text-muted'}`}>{err ?? hint}</p>}</div>;
}
type Base = { label: string; name?: string; hint?: ReactNode };
export const Text = ({ label: l, name, hint, value, onChange, ...p }: Base & Omit<ComponentProps<'input'>, 'onChange' | 'value'> & { value: string; onChange: (v: string) => void }) => <Field label={l} name={name} hint={p.type === 'time' && /^\d\d:\d\d$/.test(value) ? <>{fmtClock(value)}{hint && <>. {hint}</>}</> : hint ?? (p.type === 'date' && value ? fmtDate(value) : undefined)}>{(f) => <input {...f} {...p} className="input" value={value} onChange={(e) => onChange(e.target.value)} />}</Field>;
export const Num = ({ label: l, name, hint, value, onChange, ...p }: Base & Omit<ComponentProps<'input'>, 'onChange' | 'value'> & { value: number; onChange: (v: number) => void }) => <Field label={l} name={name} hint={hint}>{(f) => <input {...f} {...p} type="number" className="input" value={Number.isNaN(value) ? '' : value} onChange={(e) => onChange(e.target.valueAsNumber)} />}</Field>;
export const Area = ({ label: l, name, hint, value, onChange, rows = 3, maxLength = 1000 }: Base & { value: string; onChange: (v: string) => void; rows?: number; maxLength?: number }) => <Field label={l} name={name} hint={hint}>{(f) => <textarea {...f} rows={rows} maxLength={maxLength} className="input" value={value} onChange={(e) => onChange(e.target.value)} />}</Field>;
export const Select = ({ label: l, name, hint, value, onChange, options, blank }: Base & { value: string; onChange: (v: string) => void; options: [string, string][]; blank?: string }) => <Field label={l} name={name} hint={hint}>{(f) => <select {...f} className="input" value={value} onChange={(e) => onChange(e.target.value)}>{blank !== undefined && <option value="">{blank}</option>}{options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>}</Field>;
export const Check = ({ label: l, checked, onChange, hint, disabled }: { label: ReactNode; checked: boolean; onChange: (v: boolean) => void; hint?: string; disabled?: boolean }) => <label className="flex items-start gap-2.5 py-1"><input type="checkbox" className="mt-1 size-[18px] accent-[var(--brand)]" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /><span>{l}{hint && <span className="block text-sm text-muted">{hint}</span>}</span></label>;
export function Password({ label: l = 'Password', name, value, onChange, hint, ...p }: Partial<Base> & Omit<ComponentProps<'input'>, 'onChange' | 'value'> & { value: string; onChange: (v: string) => void }) {
  const [show, set] = useState(false);
  return <Field label={l} name={name} hint={hint}>{(f) => <div className="relative"><input {...f} {...p} type={show ? 'text' : 'password'} className="input !pr-16" value={value} onChange={(e) => onChange(e.target.value)} /><button type="button" onClick={() => set(!show)} aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show} className="absolute inset-y-0 right-0 px-3.5 text-[13px] text-muted">{show ? 'Hide' : 'Show'}</button></div>}</Field>;
}
export const Filters = ({ children }: { children: ReactNode }) => <div className="no-print mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5">{children}</div>;

// ---- Dialogs ----------------------------------------------------------------
export function Modal({ title, onClose, children, size = 'max-w-lg' }: { title: string; onClose: () => void; children: ReactNode; size?: string }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => { const d = ref.current!; d.showModal(); return () => d.close(); }, []);
  return <dialog ref={ref} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }} className={`sheet panel m-auto w-[calc(100%-1.5rem)] ${size} max-h-[92dvh] overflow-y-auto p-0 text-ink`}>
    <div className="sticky top-0 z-10 flex items-center justify-between gap-4 border-b bg-surface px-5 py-3.5 sm:px-6 sm:py-4"><h2 id={id}>{title}</h2><button onClick={onClose} aria-label="Close" className="grid size-9 place-items-center rounded-lg bg-sunken hover:bg-line"><X className="size-5" /></button></div><div className="p-5 sm:p-6">{children}</div></dialog>;
}
type Ask = { title: string; body: ReactNode; action: string; danger?: boolean; reason?: boolean | 'optional'; run: (reason: string) => Promise<unknown> };
const AskCtx = createContext<(a: Ask) => void>(null!);
export const useConfirm = () => useContext(AskCtx);
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [a, set] = useState<Ask | null>(null), [reason, setReason] = useState('');
  const close = () => set(null);
  return <AskCtx value={(x) => { setReason(''); set(x); }}>{children}{a && <Modal title={a.title} onClose={close}><Form submit={a.action} danger={a.danger} onCancel={close} onSubmit={async () => { await a.run(reason.trim()); close(); }}><div>{a.body}</div>{a.reason && <Area label={a.reason === 'optional' ? 'Note (optional)' : 'Reason'} name="reason" value={reason} onChange={setReason} hint="This is kept in the record." />}</Form></Modal>}</AskCtx>;
}

// ---- Table ------------------------------------------------------------------
export interface Col<T> { key: string; label: string; cell?: (r: T) => ReactNode; sort?: (r: T) => string | number; right?: boolean }
export function Table<T extends Record<string, any>>({ rows, cols, rowKey = 'id', empty, onRow, size: want, search, tools, total, page, onPage }: {
  rows: T[]; cols: Col<T>[]; rowKey?: string; empty?: ReactNode; onRow?: (r: T) => void; size?: number; search?: (r: T) => string; tools?: ReactNode; total?: number; page?: number; onPage?: (n: number) => void;
}) {
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null), [q, setQ] = useState(''), [local, setLocal] = useState(1);
  // On a phone each row is a block, so ten of them already fill several screens.
  const server = !!onPage, size = want ?? (matchMedia('(max-width: 639px)').matches ? 10 : 25);
  const list = useMemo(() => {
    let l = rows; const t = q.trim().toLowerCase();
    if (t && search) l = l.filter((r) => search(r).toLowerCase().includes(t));
    const c = sort && cols.find((x) => x.key === sort.key);
    if (c) { const g = c.sort ?? ((r: T) => r[c.key] ?? ''); l = [...l].sort((a, b) => { const x = g(a), y = g(b); return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * sort!.dir; }); }
    return l;
  }, [rows, q, sort, cols, search]);
  const count = server ? total! : list.length, pages = Math.max(1, Math.ceil(count / size)), cur = Math.min(server ? page! : local, pages), shown = server ? list : list.slice((cur - 1) * size, cur * size), go = server ? onPage! : setLocal;
  return <div className="p-[15px] sm:p-[19px]">
    {(search || tools) && <div className="tools no-print mb-4 flex flex-wrap items-center gap-2.5">{search && <div className="relative min-w-52 grow sm:max-w-xs"><Search className="pointer-events-none absolute left-3 top-3 size-[18px] text-muted" /><input className="input pl-10" type="search" placeholder="Search" aria-label="Search this list" value={q} onChange={(e) => { setQ(e.target.value); setLocal(1); }} /></div>}{tools}</div>}
    {!count ? (empty ?? <Empty title={q ? 'Nothing matches your search' : 'Nothing here yet'} />) : <div className="overflow-x-auto"><table className="rows data w-full border-collapse text-left">
      <thead><tr>{cols.map((c) => <th key={c.key} scope="col" aria-sort={sort?.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined} className={`${c.right ? 'text-right' : ''}`}>{c.label && !server ? <button className="inline-flex items-center gap-1 hover:text-ink" onClick={() => setSort((s) => (s?.key === c.key ? (s.dir === 1 ? { key: c.key, dir: -1 } : null) : { key: c.key, dir: 1 }))}>{c.label}<ChevronsUpDown className={`no-print size-3.5 ${sort?.key === c.key ? 'text-ink' : 'opacity-40'}`} /></button> : c.label}</th>)}</tr></thead>
      <tbody>{shown.map((r, i) => <tr key={r[rowKey] ?? i} onClick={onRow ? (e) => { if (!(e.target as HTMLElement).closest('button,a,input')) onRow(r); } : undefined} className={`border-b last:border-0 ${onRow ? 'cursor-pointer hover:bg-sunken/50' : ''}`}>{cols.map((c) => { const v = c.cell ? c.cell(r) : r[c.key]; return <td key={c.key} data-l={c.label} className={`align-middle ${c.right ? 'text-right' : ''} ${v === '' || v === null || v === undefined || v === false ? 'void' : ''}`}><div className="min-w-0">{v}</div></td>; })}</tr>)}</tbody></table></div>}
    {pages > 1 && <div className="no-print flex items-center justify-between gap-3 border-t pt-3.5 text-sm"><span className="text-muted">{(cur - 1) * size + 1} to {Math.min(cur * size, count)} of {count}</span><div className="flex gap-1"><Button small aria-label="Previous page" disabled={cur <= 1} onClick={() => go(cur - 1)}><ChevronLeft className="size-4" /></Button><Button small aria-label="Next page" disabled={cur >= pages} onClick={() => go(cur + 1)}><ChevronRight className="size-4" /></Button></div></div>}
  </div>;
}
export const Person = ({ r }: { r: { fullName: string; employeeCode: string; id?: string; photoVersion?: number | null } }) => <div className="flex min-w-40 items-center gap-2.5"><Avatar id={r.id ?? ''} version={r.photoVersion} name={r.fullName} size="size-8 !text-[11px]" /><div className="min-w-0"><b className="block font-[650]">{r.fullName}</b><span className="block text-[11px] text-muted">{r.employeeCode}</span></div></div>;
export const Avatar = ({ id, name, version, size = 'size-12' }: { id: string; name: string; version?: number | null; size?: string }) => version ? <img src={`/api/employees/${id}/photo?v=${version}`} alt="" className={`${size} shrink-0 rounded-full object-cover`} /> : <div aria-hidden className={`${size} grid shrink-0 place-items-center rounded-full bg-[#e8eaf6] text-lg font-bold text-[#101949] dark:bg-[#293652] dark:text-white`}>{name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('')}</div>;

// ---- Day strip --------------------------------------------------------------
/** The working day as a line: the shift is the track, attendance is the fill, and "now" moves along it. */
export function DayStrip({ date, shift, checkInAt, checkOutAt, now, large }: { date: string; shift: { startTime: string; endTime: string; graceMinutes?: number } | null; checkInAt?: string | null; checkOutAt?: string | null; now: Date; large?: boolean }) {
  if (!shift) return null;
  const at = (t: string, next = false) => Date.parse(`${date}T${t}:00+05:00`) + (next ? 864e5 : 0), s = at(shift.startTime), e = at(shift.endTime, shift.endTime <= shift.startTime);
  const inn = checkInAt ? Date.parse(checkInAt) : null, out = checkOutAt ? Date.parse(checkOutAt) : null, n = +now;
  const pad = (e - s) * 0.12, a = Math.min(s - pad, inn ?? s), b = Math.max(e + pad, out ?? e), x = (t: number) => `${Math.min(100, Math.max(0, ((t - a) / (b - a)) * 100))}%`, w = (f: number, t: number) => `${Math.max(0, ((Math.min(t, b) - Math.max(f, a)) / (b - a)) * 100)}%`;
  const end = out ?? (inn ? Math.min(n, b) : null), h = large ? 'h-4' : 'h-2';
  return <div className={large ? 'w-full' : 'w-40'} role="img" aria-label={`Shift ${shift.startTime} to ${shift.endTime}`}><div className={`relative ${h}`}>
    <div className={`absolute inset-y-0 rounded-full bg-line`} style={{ left: x(s), width: w(s, e) }} />
    {!!shift.graceMinutes && !inn && <div className="absolute inset-y-0" style={{ left: x(s), width: w(s, s + shift.graceMinutes * 6e4), background: 'var(--c-grace)' }} />}
    {inn && end && <div className="absolute inset-y-0 rounded-full" style={{ left: x(inn), width: w(inn, end), background: 'var(--c-ontime)' }} />}
    {inn && inn > s && <div className="absolute inset-y-0" style={{ left: x(s), width: w(s, Math.min(inn, e)), background: 'repeating-linear-gradient(135deg, var(--c-late) 0 3px, transparent 3px 6px)' }} />}
    {n > a && n < b && !out && <div className={`gem absolute top-1/2 ${large ? "!size-5" : "!size-3"} ring-2 ring-[var(--ring,var(--surface))]`} style={{ left: x(n), translate: "-50% -50%" }} />}
  </div></div>;
}
