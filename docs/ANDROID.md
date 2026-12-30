# Android app

`android/` holds a small app that opens the live portal in its own window. All pages, rules and records come from the server, so an update of the website is in the app at once. A new app file is needed only when the address, the name, the icon or the app itself changes.

- Only the portal's own address opens inside the app. Other links open in the phone's browser.
- Files are saved in Downloads, and printing uses the phone's print window. Both go through `res/raw/bridge.js`.
- The app counts as a device of its own. A phone that used the portal in Chrome asks for approval once more.
- Attendance rules do not change: check-in works only from the registered school internet.
- Build: `android/build.sh` (see its first lines). The signing key is **not** in this repository. Without the same key, phones refuse an update and the app must be removed and installed again.

## A new version of the app

Raise `versionCode` and `versionName` in the manifest and the number in `MainActivity.java`, build, put the file in the download folder and raise `APP.version` in `frontend/src/app.tsx`. Older apps then show **Update app** on the sign-in page and at the top of every page. The running line on the sign-in page is a setting (Settings > School and branding).
