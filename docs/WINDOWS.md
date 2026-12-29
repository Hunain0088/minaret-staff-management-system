# Running on one Windows computer

For a trial, or for a small school that has a Windows computer which stays on. A dedicated Ubuntu server ([INSTALLATION.md](INSTALLATION.md)) remains the recommended choice for permanent use: it starts without anyone signing in, runs each part separately and restarts parts that fail.

## Install

Needs Windows 10 or 11, 64-bit. Nothing is downloaded: Node.js 22 and PostgreSQL 17 are inside the folder.

1. Extract `MinaretStaffPortal-Windows.zip` and double-click `START.cmd`.
2. Read what will change, type `Y`, and choose Yes when Windows asks for permission.
3. Type the name of the first Super Administrator. Sign in in the browser with the name or ID and the password, press **Request approval**, and type the code from the browser into the black window.

More administrators: `CREATE-ADMIN.cmd` (or `ADMIN-TOOLS.cmd`, option 1) asks for Super Administrator or School Administration, the ID, the name and a first password.

Start again with an empty system: `RESET-ALL-DATA.cmd`. It removes all accounts, records, settings and backups, keeps a copy in `old-data-…` if you want, and makes a new Super Administrator.

What changes in Windows: one line in the hosts file (`127.0.0.1 minaret.local`), the school's certificate in the trusted roots, two firewall rules for this program (TCP 80 and 443, UDP 5353; local network only; private networks only), and, if you ask for it, a shortcut in the Startup folder. `REMOVE.cmd` takes them back.

## Connecting phones and computers by IP address

`START.cmd` and the **IP & Network** page show the server's address, for example `http://192.168.1.20`, with a QR code. A device on the same Wi-Fi opens it and sees a **Login** button. Without the school's certificate the browser shows a warning once, and the page explains how to continue. With the certificate the portal opens by itself, without button or warning. That is the safer way, because a false server can then not pretend to be the school's. The employee then signs in and an administrator approves the device.

**Name or IP address:** browsers allow the device key only over HTTPS. A phone uses the IP address of the server, `https://192.168.x.x`, because many phones cannot find names ending in `.local`. This computer, and phones that were set up earlier under `minaret.local`, use the name. The registration of a phone belongs to the address it was made with. **So reserve this computer's IP address in the router.** If it changes, phones registered under the old address need approval again.

**Connected now** on the same page lists who is signed in, with device and IP address as seen by the server. An address alone never proves who somebody is: addresses change and can be copied. Attendance therefore needs the authorized network and the registered device and the person's password.

| Problem | Answer |
|---|---|
| The phone cannot open the IP address | Same Wi-Fi, not a guest network? Mobile data off? In Windows, is the network "Private"? Some routers separate Wi-Fi devices ("AP isolation"): turn that off for staff |
| "This network is not authorized" | The computer moved to another network, or the phone is on another one. `ADMIN-TOOLS.cmd`, option 5, or the IP & Network page |
| Login does not open the portal | Mobile data or a VPN is on, or the computer's IP address changed: read the present one in `START.cmd`. `logs/server.log` has a line "Start page opened by" for each phone that got through |
| Port 80 or 443 is in use | Close IIS, XAMPP, Skype or VMware sharing, then start again |

Reserve the computer's address in the router, so that the address on your notice does not change. When it changes, the certificate is renewed by itself, but phones registered under the old address need approval again.

## Data and backups

Everything is in `%LOCALAPPDATA%\MinaretStaffPortal`: `database`, `backups` (daily, encrypted), `certs`, `logs` and `config.json`. Keep a copy of `backupKey` from `config.json` somewhere else; no backup can be opened without it. `ADMIN-TOOLS.cmd`, option 7, sets a second folder, for example on a USB drive.

Update: extract the new ZIP and run its `START.cmd`. It ends the earlier version, copies itself to `%LOCALAPPDATA%\MinaretStaffPortal\program` and updates the database. The extracted folder can then be deleted; use the shortcut on the desktop. If the database stops answering, the server restarts it by itself.

Stop the server before switching the computer off. After a sudden power cut the database repairs itself at the next start. Turn off sleep in Windows; while the computer sleeps nobody can check in.

## Limits compared with Ubuntu

- It runs only while this Windows user is signed in.
- Anyone who can use this Windows account, or is administrator of the computer, controls the data. Use a separate account with a password.
- The files are not signed, so Windows may show a SmartScreen notice.

## Building the folder

`windows/build.sh SOURCE TARGET` assembles it on Linux. `SOURCE` holds the unpacked conda-forge packages for win-64: `nodejs` 22 (the official nodejs.org binary), `postgresql` and `libpq` 17, `icu`, `krb5`, `openssl`, `libxml2`, `libxml2-16`, `libiconv`, `liblzma`, `libzlib`, `libxslt`, `lz4-c`, `zstd`, `vc14_runtime`, each checked against its published SHA-256.
