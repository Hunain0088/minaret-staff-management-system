import { Download, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { APP, appIsOld, appVersion } from './appversion';
import { serverNow } from './lib';

export { appIsOld } from './appversion';
/** The running line. A touch stops it and starts it again; without motion the text stands still. */
function Ticker({ text }: { text: string }) {
  const [still, setStill] = useState(false);
  return <button type="button" onClick={() => setStill(!still)} aria-label={`${text} ${still ? 'Start' : 'Stop'} the moving line`} className="ticker block w-0 min-w-full overflow-hidden rounded-xl bg-accent py-2.5 text-left text-sm font-[650] text-on-accent"><span aria-hidden className="ticker-run" style={{ animationDuration: `${Math.max(12, text.length / 6)}s`, animationPlayState: still ? 'paused' : 'running' }}>{[0, 1].map((i) => <span key={i} className="ticker-part">{text}</span>)}</span></button>;
}
/** The line about a new app runs for two days from its release, then it goes by itself. */
const NEWS_MS = 2 * 864e5;
function News() {
  const age = +serverNow() - Date.parse(APP.released);
  return age >= 0 && age < NEWS_MS ? <Ticker text={appIsOld ? `New update: Minaret Staff app ${APP.version} is ready.${typeof window.MinaretApp?.update === 'function' ? ' The app updates itself.' : ''}` : `New update: you have the new Minaret Staff app ${APP.version}.`} /> : null;
}
/** An app that stays open for days would never hear of a new version. When it comes back to the front, it looks, and loads the new page unless somebody is typing. */
let looked = Date.now();
if (appVersion) document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || Date.now() - looked < 5 * 60_000) return;
  looked = Date.now();
  const mine = document.querySelector<HTMLScriptElement>('script[type=module][src*="/assets/index-"]')?.getAttribute('src'), page = await fetch('/', { cache: 'no-store' }).then((r) => (r.ok ? r.text() : ''), () => '');
  const busy = !!document.querySelector('[role=dialog], [role=alertdialog]') || [...document.querySelectorAll<HTMLInputElement>('input:not([type=checkbox]):not([type=radio]), textarea')].some((x) => x.value !== x.defaultValue && x.value);
  if (mine && page.includes('/assets/index-') && !page.includes(mine) && !busy) location.reload();
});
type Step = 'loading' | 'installing' | 'confirm' | 'cancelled' | 'failed' | 'newest';
declare global { interface Window { MinaretApp?: { update?: () => void }; minaretUpdate?: (step: Step, percent: number) => void } }
let begun = false;
/** From version 1.2 on the app fetches and installs its own update. Before that the browser downloads the file, once more by hand. */
function UpdateButton({ small, wait = 0 }: { small?: boolean; wait?: number }) {
  const [at, setAt] = useState<{ step: Step; percent: number } | null>(null), itself = typeof window.MinaretApp?.update === 'function', busy = !!at && ['loading', 'installing'].includes(at.step);
  useEffect(() => { if (!itself) return; const f = (step: Step, percent: number) => setAt({ step, percent }); window.minaretUpdate = f; return () => { if (window.minaretUpdate === f) delete window.minaretUpdate; }; }, [itself]);
  const start = () => { setAt({ step: 'loading', percent: 0 }); window.MinaretApp!.update!(); };
  // The update starts by itself, once for each opening of the app. "wait": only after that long without a touch, so that nobody is interrupted while checking in.
  useEffect(() => {
    if (!itself || begun) return;
    let t = 0; const go = () => { if (!begun) { begun = true; start(); } }, again = () => { clearTimeout(t); t = window.setTimeout(go, wait); }, on = ['pointerdown', 'keydown', 'scroll'];
    again(); if (wait) for (const x of on) addEventListener(x, again, { passive: true, capture: true });
    return () => { clearTimeout(t); for (const x of on) removeEventListener(x, again, { capture: true }); };
  }, [itself]);
  const cls = `btn btn-primary ${small ? 'btn-sm' : 'w-full'}`, say = at && { loading: 'The app closes when it is done. Then open it again.', installing: 'The app closes when it is done. Then open it again.', confirm: 'Press Update in the window on your phone. If it asks for permission, allow Minaret Staff to install.', cancelled: 'The update was cancelled.', failed: 'The update did not work. Check your internet and try again.', newest: 'You have the newest version. Close the app and open it again.' }[at.step];
  if (!itself) return small ? <a href={APP.byHand} className={cls}><Download className="size-4" />Update app</a> : <div className="grid gap-2"><a href={APP.byHand} className={cls}><Download className="size-4" />Download the update</a><p className="text-[13px] text-muted">Only this once by hand, because this app is older than 1.2. Your browser opens and downloads the file. Open the file and press Update. After that the app updates itself.</p></div>;
  return <div className={small ? 'flex flex-wrap items-center gap-2' : 'grid gap-2'}><button type="button" disabled={busy} className={cls} onClick={() => { begun = true; start(); }}>{busy ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}{at?.step === 'loading' ? `Updating, ${at.percent}%` : at?.step === 'installing' ? 'Installing' : at ? 'Try again' : 'Update app'}</button>{say && <p role="status" className={`text-[13px] ${small ? '' : 'text-center text-muted'}`}>{say}{at?.step === 'failed' && <> <a href={APP.byHand} className="font-semibold underline">Or download it by hand</a>.</>}</p>}</div>;
}
/** On the sign-in page, only inside the app. The button is there only while a newer app is out. */
export function AppUpdate() {
  if (!appVersion) return null;
  return <div className="mb-7 grid gap-3"><News />{appIsOld && <UpdateButton />}<p className="text-center text-[13px] text-muted">App version {appVersion}</p></div>;
}
/** Instead of the sign-in form while the app is old. Whoever is signed in already goes on until the session ends. */
export const MustUpdate = () => <div><div className="mb-7"><News /></div><h1 className="!text-[29px]">Updating the app</h1><p className="mb-6 mt-2.5 leading-[1.55] text-muted">A new version is out. You can sign in again as soon as the app is updated. Your account and your attendance stay as they are.</p><UpdateButton /><p className="mt-4 text-center text-[13px] text-muted">Your version {appVersion}, newest version {APP.version}</p></div>;
/** After signing in: people stay signed in for weeks and rarely see the sign-in page. */
export const OldAppBar = () => (appIsOld ? <div className="no-print flex flex-wrap items-center justify-between gap-2 bg-accent px-4 py-2.5 text-sm font-[650] text-on-accent"><span>New app update {APP.version} is ready.</span><UpdateButton small wait={15_000} /></div> : null);
