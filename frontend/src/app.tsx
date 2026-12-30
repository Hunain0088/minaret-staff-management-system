import { Download, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useSession } from './session';

/** The newest Android app and where to get it. Raise the number when a new file is in the folder. */
export const APP = { version: '1.1', url: 'https://drive.google.com/drive/folders/1IM6fQLx3D_5zmvCT91FQbiNSkzq46oZA' };
const mine = /MinaretStaffApp\/(\d+)\.(\d+)/.exec(navigator.userAgent), num = (v: string) => { const [a, b] = v.split('.').map(Number); return a * 1000 + b; };
/** The version of the app this page is shown in, or null in an ordinary browser. */
export const appVersion = mine && `${mine[1]}.${mine[2]}`;
export const appIsOld = !!appVersion && num(appVersion) < num(APP.version);

/** The running line. A touch stops it and starts it again; without motion the text stands still. */
function Ticker({ text }: { text: string }) {
  const [still, setStill] = useState(false);
  return <button type="button" onClick={() => setStill(!still)} aria-label={`${text} ${still ? 'Start' : 'Stop'} the moving line`} className="ticker block w-full overflow-hidden rounded-xl bg-accent py-2.5 text-left text-sm font-[650] text-on-accent"><span aria-hidden className="ticker-run" style={{ animationDuration: `${Math.max(12, text.length / 6)}s`, animationPlayState: still ? 'paused' : 'running' }}>{[0, 1].map((i) => <span key={i} className="ticker-part">{text}</span>)}</span></button>;
}
/** On the sign-in page, only inside the app. */
export function AppUpdate() {
  const { config, reloadConfig } = useSession(), [checked] = useState(() => { try { const was = sessionStorage.getItem('msms-checked') === '1'; sessionStorage.removeItem('msms-checked'); return was; } catch { return false; } }), [busy, setBusy] = useState(false); if (!appVersion) return null;
  const news = appIsOld ? `New update: Minaret Staff app ${APP.version} is ready. Press Update app, then install it over this one.` : config?.organization.appNews?.trim();
  // The pages come from the website, so loading them again is the whole update as long as the app itself is the newest.
  const check = async () => { setBusy(true); await reloadConfig(); try { sessionStorage.setItem('msms-checked', '1'); } catch { /* only the message is lost */ } location.reload(); };
  return <div className="mb-7 grid gap-3">{news && <Ticker text={news} />}
    {appIsOld ? <a href={APP.url} className="btn btn-primary w-full"><Download className="size-4" />Update app</a> : <button type="button" disabled={busy} onClick={check} className="btn btn-plain w-full"><RefreshCw className={`size-4 ${busy ? 'animate-spin' : ''}`} />Update</button>}
    <p className="text-center text-[13px] text-muted" role="status">{checked && !appIsOld ? 'You have the newest version. ' : ''}App version {appVersion}</p></div>;
}
/** After signing in: people stay signed in for weeks and rarely see the sign-in page. */
export const OldAppBar = () => (appIsOld ? <p className="no-print flex flex-wrap items-center justify-between gap-2 bg-accent px-4 py-2.5 text-sm font-[650] text-on-accent"><span>New app update {APP.version} is ready.</span><a href={APP.url} className="btn btn-sm btn-primary">Update app</a></p> : null);
