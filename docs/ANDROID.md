# Android app

`android/` holds a small app that opens the live portal in its own window. All pages, rules and records come from the server, so an update of the website is in the app at once. A new app file is needed only when the address, the name, the icon or the app itself changes.

- Only the portal's own address opens inside the app. Other links open in the phone's browser.
- Files are saved in Downloads, and printing uses the phone's print window. Both go through `res/raw/bridge.js`.
- The app counts as a device of its own. A phone that used the portal in Chrome asks for approval once more.
- Attendance rules do not change: check-in works only from the registered school internet.
- Build: `android/build.sh` (see its first lines). The signing key is **not** in this repository. Without the same key, phones refuse an update and the app must be removed and installed again.

## A new version of the app

1. Raise `versionCode` and `versionName` in the manifest and the number in `MainActivity.java`, and build with the same signing key.
2. Put the file at `frontend/public/app/Minaret-Staff.apk` and in the download folder, and raise `APP.version` and set `APP.released` to the time of the release in `frontend/src/appversion.ts`.

Older apps from 1.2 on then update by themselves: at once on the sign-in page, and for somebody who is signed in after 15 seconds without a touch, once for each opening of the app. The button **Update app** is there as well. The app downloads the file from the portal and installs it (`Updater.java`). Android asks the person the first time; from Android 12 on it usually does not ask again. Versions 1.0 and 1.1 can only download it with the browser. While a newer app is out, an older one cannot sign in (Settings > Security > **Old app cannot sign in**). Whoever is signed in goes on until the session ends. Android accepts an update only with the same signature, so a changed file cannot replace the app.

The running line on the sign-in page of the app is there for two days after `APP.released`. An app that comes back to the front looks for a new version of the page every five minutes at most.
