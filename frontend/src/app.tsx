import { Download, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSession } from './session';

/**
 * The newest Android app. The file itself is public/app/Minaret-Staff.apk; raise the number together with it. The address for older apps lies
 * outside the portal on purpose, because they open only other addresses in the browser, which can download.
 */
export const APP = { version: '1.2', byHand: 'https://raw.githubusercontent.com/Hunain0088/minaret-staff-management-system/main/frontend/public/app/Minaret-Staff.apk' };
const mine = /MinaretStaffApp\/(\d+)\.(\d+)/.exec(navigator.userAgent), num = (v: string) => { const [a, b] = v.split('.').map(Number); return a * 1000 + b; };
/** The version of the app this page is shown in, or null in an ordinary browser. */
export const appVersion = mine && `${mine[1]}.${mine[2]}`;
export const appIsOld = !!appVersion && num(appVersion) < num(APP.version);

/** The running line. A touch stops it and starts it again; without motion the text stands still. */
function Ticker({ text }: { text: string }) {
  const [still, setStill] = useState(false);
  return <button type="button" onClick={() => setStill(!still)} aria-label={`${text} ${still ? 'Start' : 'Stop'} the moving line`} className="ticker block w-full overflow-hidden rounded-xl bg-accent py-2.5 text-left text-sm font-[650] text-on-accent"><span aria-hidden className="ticker-run" style={{ animationDuration: `${Math.max(12, text.length / 6)}s`, animationPlayState: still ? 'paused' : 'running' }}>{[0, 1].map((i) => <span key={i} className="ticker-part">{text}</span>)}</span></button>;
}
type Step = 'loading' | 'installing' | 'confirm' | 'cancelled' | 'failed' | 'newest';
declare global { interface Window { MinaretApp?: { update?: () => void }; minaretUpdate?: (step: Step, percent: number) => void } }
/** From version 1.2 on the app fetches and installs its own update. Before that the browser downloads the file, once more by hand. */
function UpdateButton({ small }: { small?: boolean }) {
  const [at, setAt] = useState<{ step: Step; percent: number } | null>(null), itself = typeof window.MinaretApp?.update === 'function', busy = !!at && ['loading', 'installing'].includes(at.step);
  useEffect(() => { if (!itself) return; const f = (step: Step, percent: number) => setAt({ step, percent }); window.minaretUpdate = f; return () => { if (window.minaretUpdate === f) delete window.minaretUpdate; }; }, [itself]);
  const cls = `btn btn-primary ${small ? 'btn-sm' : 'w-full'}`, say = at && { loading: 'The app closes when it is done. Then open it again.', installing: 'The app closes when it is done. Then open it again.', confirm: 'Press Update in the window on your phone. If it asks for permission, allow Minaret Staff to install.', cancelled: 'The update was cancelled.', failed: 'The update did not work. Check your internet and try again.', newest: 'You have the newest version. Close the app and open it again.' }[at.step];
  if (!itself) return <a href={APP.byHand} className={cls}><Download className="size-4" />Update app</a>;
  return <div className={small ? 'flex flex-wrap items-center gap-2' : 'grid gap-2'}><button type="button" disabled={busy} className={cls} onClick={() => { setAt({ step: 'loading', percent: 0 }); window.MinaretApp!.update!(); }}>{busy ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}{at?.step === 'loading' ? `Updating, ${at.percent}%` : at?.step === 'installing' ? 'Installing' : at ? 'Try again' : 'Update app'}</button>{say && <p role="status" className={`text-[13px] ${small ? '' : 'text-center text-muted'}`}>{say}</p>}</div>;
}
/** On the sign-in page, only inside the app. The button is there only while a newer app is out. */
export function AppUpdate() {
  const { config } = useSession(); if (!appVersion) return null;
  const news = appIsOld ? `New update: Minaret Staff app ${APP.version} is ready. Press Update app.` : config?.organization.appNews?.trim();
  return <div className="mb-7 grid gap-3">{news && <Ticker text={news} />}{appIsOld && <UpdateButton />}<p className="text-center text-[13px] text-muted">App version {appVersion}</p></div>;
}
/** After signing in: people stay signed in for weeks and rarely see the sign-in page. */
export const OldAppBar = () => (appIsOld ? <div className="no-print flex flex-wrap items-center justify-between gap-2 bg-accent px-4 py-2.5 text-sm font-[650] text-on-accent"><span>New app update {APP.version} is ready.</span><UpdateButton small /></div> : null);
