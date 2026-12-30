# Testing and acceptance

**The system is not declared production-ready until the manual checklist below is completed with the school's own network and phones.**

## Automated tests: 112, all passing

Run with `npm test` in `backend/`. They use a real PostgreSQL database and a software authenticator that produces real signatures.

| Required scenario | Where |
|---|---|
| Unique Employee ID; right and wrong sign-in; first password change | `auth.test.ts` |
| Device enrollment, approval, replacement, revocation | `auth.test.ts` |
| Shared credentials on another device; another person's device; copied cookie without its key | `auth.test.ts` |
| One active session; session expiry; suspension; lockout | `auth.test.ts` |
| Role and department restrictions on every administrative route | `auth.test.ts` |
| School network accepted; other networks refused; forged address headers | `auth.test.ts` |
| Lockout prevention in network settings; log protection; no secrets in logs | `auth.test.ts` |
| Opening another account: Super Administrator only, view only, recorded, employee told | `auth.test.ts` |
| Name sign-in; a second account on one device; new device request, approval and automatic sign-out of the old one; devices of the earlier version; Accounts page passwords; forgotten password; registered phone opening without password and its limits | `newdevice.test.ts` |
| Phone clock ignored; duplicate and simultaneous attendance; valid and invalid check-out | `attendance.test.ts` |
| Closing days after downtime; corrections; leave; holidays; shifts, Ramadan, night shift | `attendance.test.ts` |
| All 14 reports in every format; totals; spreadsheet formula safety | `attendance.test.ts` |
| MAC and IP check at sign-in, attendance and moved sessions; approving, rejecting and resetting a new address, with history; chosen first password; Excel import and export | `address.test.ts` |
| Leave of each department; check-in and check-out times and departments on the account form | `departments.test.ts` |
| Main Super Administrator adds and removes the other one; limits | `superadmin.test.ts` |
| Cloud version: first administrator, address of visitors, attendance only from the school, readable passwords only when switched on, backup and recovery | `cloud.test.ts` |
| Single-computer server: settings, certificates, redirects, no files outside the website | `local.test.ts` |
| Backup, damage detection, restore, schedule, retention | `backup.test.ts` |


## 500 people at once

Run on 28/12/2026 against the real server program, with 500 simulated staff. Each had an own name, password, IP address, MAC address and device key. Server and simulated phones shared one computer with two processor cores, so a separate server should do better.

| Situation | Result |
|---|---|
| Import of 500 employees | 10 s |
| First day: 500 sign in and ask for approval within a minute | 500 of 500, at most 0.1 s each |
| Morning: 500 sign in again and check in within a minute | 500 of 500, typically 0.1 s each for all steps |
| All press check-in again in the same second | 500 of 500 refused |
| 100 people try a colleague's account from their own phone | 100 of 100 refused |
| All 500 sign in in the same second | 500 of 500, the last one after 17 s |
| All 500 check out in the same second | 500 of 500, the last one after 5 s |
| Administrator pages and the Excel report with 500 staff | 0.1 to 0.2 s |

Afterwards the database held exactly 500 records with 500 check-ins and 500 check-outs, and the server log no errors. Problems found and corrected by this test: a limit of 1000 connections, transactions that gave up after 2 seconds, connections closed too early, password settings that were too heavy, and an import of over a minute. Not covered: real phones, the capacity of the school's Wi-Fi, and a Windows computer.

## Also checked during development, on the real containers

The complete Docker deployment was started on a simulated school network and used through Chromium: registration of an administrator and an employee, device approval, check-in and check-out, a second phone with the same password (refused), leave, corrections, announcements, reports, logo upload, permissions, backup, restore and restart. Desktop and phone sizes, light and dark. No browser errors and no sideways scrolling. Requests from a second network, with and without forged headers, were refused.

The Windows package was run with its own Windows programs (Node.js 22.24, PostgreSQL 17.12) under Wine, a Windows-compatible layer on Linux: first start, administrator, sign-in, device approval, check-in from another address, backup, stop. The connect page, name service and network change were tested on a simulated network. **Not tested on real Windows:** the permission prompt, firewall, hosts file, certificate import, Windows Hello and the Startup shortcut (`setup.ps1` was only checked for syntax).

These checks used Chromium's virtual authenticator, **not physical phones**.

## Manual checklist for the school

Network
- [ ] Staff Wi-Fi: sign-in page opens on the chosen name
- [ ] Mobile data with Wi-Fi off: does not open
- [ ] Guest or student Wi-Fi: does not open
- [ ] From home: does not open
- [ ] School VPN, if any: refused
- [ ] Network page shows the phone's own address as "Your address", not the server's or 172.30.250.1
- [ ] Internet cable unplugged: sign-in and check-in still work

Windows package, if used
- [ ] `START.cmd` completes, and the portal opens without a warning
- [ ] A phone opens the IP address and reaches sign-in
- [ ] Restart the computer: the portal works after signing in to Windows
- [ ] `REMOVE.cmd` takes the changes back

Phones (repeat for each common model; at least one Android, Samsung and iPhone)
- [ ] Certificate installs and the address shows no warning
- [ ] Registration and approval
- [ ] Same phone next day, and after switching Wi-Fi off and on: sign-in still works (MAC address unchanged)
- [ ] Check-in and check-out on Android, iPhone and Windows
- [ ] Wrong date and time set on the phone: the recorded time is still correct
- [ ] Employee ID and password on a colleague's phone: refused
- [ ] Sign-in still works after two weeks without use

Operation
- [ ] A full trial week with a few staff, compared with the present register
- [ ] Shift times, grace periods and half-day limits match school policy
- [ ] Printed report and Excel file open correctly
- [ ] Power cut: server restarts by itself and data is complete
- [ ] Restore a backup from the external drive on another computer
- [ ] Both administrators can sign in; each can approve the other's device
- [ ] Load: the busiest arrival time works without delay

Approval
- [ ] Logo and colours
- [ ] Five policies approved by the school
- [ ] Residual risks in SECURITY.md accepted

Tested by: ____________________  Date: ____________  Approved by: ____________________

## Progress

| Phase | State |
|---|---|
| 1 to 8: design, database, authentication, roles, dashboards, attendance, shifts, leave, reports, logs | Done, tested |
| 9: hardening, server configuration, backup | Done, tested on containers |
| 10: tests and documentation | Done |
| 10: production acceptance | **Open.** Needs the school's network, phones, shift times, leave policy and approvals |

Not done: independent penetration test, load test, screen-reader test.
