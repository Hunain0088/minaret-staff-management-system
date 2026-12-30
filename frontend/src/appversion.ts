/**
 * The newest Android app. The file itself is public/app/Minaret-Staff.apk; raise the number and the time of the release together with it. The address for older apps lies
 * outside the portal on purpose, because they open only other addresses in the browser, which can download.
 */
export const APP = { version: '1.5', released: '2026-12-30T12:51:00+05:00', byHand: 'https://raw.githubusercontent.com/Hunain0088/minaret-staff-management-system/main/frontend/public/app/Minaret-Staff.apk' };
const mine = /MinaretStaffApp\/(\d+)\.(\d+)/.exec(navigator.userAgent), num = (v: string) => { const [a, b] = v.split('.').map(Number); return a * 1000 + b; };
/** The version of the app this page is shown in, or null in an ordinary browser. */
export const appVersion = mine && `${mine[1]}.${mine[2]}`;
export const appIsOld = !!appVersion && num(appVersion) < num(APP.version);

