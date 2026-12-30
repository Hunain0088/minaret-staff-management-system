import { Download, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { APP, appIsOld, appVersion } from './appversion';

export { appIsOld } from './appversion';
/** The running line. A touch stops it and starts it again; without motion the text stands still. */
function Ticker({ text }: { text: string }) {
  const [still, setStill] = useState(false);
  return <button type="button" onClick={() => setStill(!still)} aria-label={`${text} ${still ? 'Start' : 'Stop'} the moving line`} className="ticker block w-0 min-w-full overflow-hidden rounded-xl bg-accent py-2.5 text-left text-sm font-[650] text-on-accent"><span aria-hidden className="ticker-run" style={{ animationDuration: `${Math.max(12, text.length / 6)}s`, animationPlayState: still ? 'paused' : 'running' }}>{[0, 1].map((i) => <span key={i} className="ticker-part">{text}</span>)}</span></button>;
}
type Step = 'loading' | 'installing' | 'confirm' | 'cancelled' | 'failed' | 'newest';
declare global { interface Window { MinaretApp?: { update?: () => void }; minaretUpdate?: (step: Step, percent: number) => void } }
/** From version 1.2 on the app fetches and installs its own update. Before that the browser downloads the file, once more by hand. */
function UpdateButton({ small }: { small?: boolean }) {
  const [at, setAt] = useState<{ step: Step; percent: number } | null>(null), itself = typeof window.MinaretApp?.update === 'function', busy = !!at && ['loading', 'installing'].includes(at.step);
  useEffect(() => { if (!itself) return; const f = (step: Step, percent: number) => setAt({ step, percent }); window.minaretUpdate = f; return () => { if (window.minaretUpdate === f) delete window.minaretUpdate; }; }, [itself]);
  const cls = `btn btn-primary ${small ? 'btn-sm' : 'w-full'}`, say = at && { loading: 'The app closes when it is done. Then open it again.', installing: 'The app closes when it is done. Then open it again.', confirm: 'Press Update in the window on your phone. If it asks for permission, allow Minaret Staff to install.', cancelled: 'The update was cancelled.', failed: 'The update did not work. Check your internet and try again.', newest: 'You have the newest version. Close the app and open it again.' }[at.step];
  if (!itself) return small ? <a href={APP.byHand} className={cls}><Download className="size-4" />Update app</a> : <div className="grid gap-2"><a href={APP.byHand} className={cls}><Download className="size-4" />Download the update</a><p className="text-[13px] text-muted">Only this once by hand, because this app is older than 1.2. Your browser opens and downloads the file. Open the file and press Update. After that the app updates itself.</p></div>;
  return <div className={small ? 'flex flex-wrap items-center gap-2' : 'grid gap-2'}><button type="button" disabled={busy} className={cls} onClick={() => { setAt({ step: 'loading', percent: 0 }); window.MinaretApp!.update!(); }}>{busy ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}{at?.step === 'loading' ? `Updating, ${at.percent}%` : at?.step === 'installing' ? 'Installing' : at ? 'Try again' : 'Update app'}</button>{say && <p role="status" className={`text-[13px] ${small ? '' : 'text-center text-muted'}`}>{say}{at?.step === 'failed' && <> <a href={APP.byHand} className="font-semibold underline">Or download it by hand</a>.</>}</p>}</div>;
}
/** On the sign-in page, only inside the app. The running line and the button are there only while a newer app is out. */
export function AppUpdate() {
  if (!appVersion) return null;
  return <div className="mb-7 grid gap-3">{appIsOld && <><Ticker text={`New update: Minaret Staff app ${APP.version} is ready. Press Update app.`} /><UpdateButton /></>}<p className="text-center text-[13px] text-muted">App version {appVersion}</p></div>;
}
/** Instead of the sign-in form while the app is old. Whoever is signed in already goes on until the session ends. */
export const MustUpdate = () => <div><div className="mb-7"><Ticker text={`New update: Minaret Staff app ${APP.version} is ready. Press Update app.`} /></div><h1 className="!text-[29px]">Update the app first</h1><p className="mb-6 mt-2.5 leading-[1.55] text-muted">A new version is out. You can sign in again as soon as the app is updated. Your account and your attendance stay as they are.</p><UpdateButton /><p className="mt-4 text-center text-[13px] text-muted">Your version {appVersion}, newest version {APP.version}</p></div>;
/** After signing in: people stay signed in for weeks and rarely see the sign-in page. */
export const OldAppBar = () => (appIsOld ? <div className="no-print flex flex-wrap items-center justify-between gap-2 bg-accent px-4 py-2.5 text-sm font-[650] text-on-accent"><span>New app update {APP.version} is ready.</span><UpdateButton small /></div> : null);
