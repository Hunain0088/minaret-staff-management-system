# Architecture

```mermaid
flowchart LR
  P[Staff phones and computers] -->|HTTPS, staff Wi-Fi| R[School router and firewall]
  R --> N[Nginx: HTTPS, website files, real client address]
  N -->|127.0.0.1:4000| B[Express API]
  B -->|restricted role| D[(PostgreSQL)]
  B -->|encrypted| K[backups folder, external drive]
```

| Part | Choice |
|---|---|
| Frontend | React 19, TypeScript, Tailwind CSS 4, Recharts. Fonts and icons are bundled |
| Backend | Node.js 22, Express 5, Zod validation |
| Database | PostgreSQL 17, Prisma 7 migrations |
| Device check | ECDSA P-256 key held by the browser (WebCrypto, not extractable), one-time challenge |
| Second factor | TOTP (RFC 6238), works offline |
| Deployment | Docker Compose; database on an internal network with no outside access |

## Order of checks for every API request

Restore in progress > request rate > **authorized network** > request origin > session > CSRF token > sign-in complete and device active > permission > department scope > input. Attendance adds a fresh device signature and then, in one locked transaction, the attendance rules and the server's timestamp.

## Sign-in stages

`PASSWORD_CHANGE > DEVICE_REQUEST > DEVICE_PENDING > DEVICE_ENROLL > (MFA_SETUP) > FULL` the first time, then `DEVICE_VERIFY > (MFA_VERIFY) > FULL`. Until `FULL`, only the endpoint for the current stage answers. A partial sign-in never disturbs the owner's active session.

## Permission matrix

S = Super Administrator, A = School Administration by default, G = can be granted to School Administration. Employees have none of these.

| Permission | S | A | G |
|---|:-:|:-:|:-:|
| View employee records, monitor attendance, view leave, generate reports | yes | yes | |
| Edit or export employees | yes | | yes |
| Decide corrections, decide leave, manage allocations | yes | | yes |
| Manage shifts, holidays, departments, designations | yes | | yes |
| Publish announcements | yes | | yes |
| Device and security reports, logs | yes | | yes |
| Approve or revoke devices, force logout | yes | | yes |
| Create accounts, change status, reset passwords, import | yes | | never |
| Roles and permissions, networks, settings, backups | yes | | never |

All School Administration access is limited to the departments assigned to that person. The definitions are in `backend/src/lib/permissions.ts`.

## Design system

The approved design is kept in `docs/design/Minaret_Staff_Portal_UIUX.html`. The system follows it: navy `#101949`, gold `#d5a22d`, a pale page, white cards with 16px corners, pill status tags, a navy menu with a gold mark on the open page, and Inter for all text (bundled, so no internet is needed). Both colours can be changed in Settings, where text stays readable. The values for light and dark are in `frontend/src/index.css`; shared pieces (`Metric`, `Row`, `Panel`, `Table`, `Badge`) are in `frontend/src/ui.tsx`. The logo is always the original file, on white.

Attendance colours: green on time, blue in the grace period, orange late, red absent, purple on leave, gray holiday or day off. A text label always goes with them. Half day, early departure and missing check-out use an orange outline. "Grace period" is worked out for display from the reporting time; the server still records present or late. On the dashboard, "Present today" counts everyone who came on time or in the grace period, and late arrivals are counted separately. Both bars of the weekly chart use one scale.

Device requests and the audit log are second tabs under Device Management and Security Logs, so the menu stays as in the design.

Every shared component is shown on one page, `/design-system`, which exists only while developing (`npm run dev`).

## Decisions worth knowing

- **Shift rules are versions, not edits**, and each attendance record keeps a copy of the rules it was judged by.
- **Corrections, leave and holidays never overwrite**: every change adds an `AttendanceEvent` with the values before and after.
- **Photographs and logo are in the database**, so one backup holds everything.
- **Background jobs run inside the API process**: closing days, reminders, clock check, backups. Run only one backend instance.

## Running without Docker

`backend/src/local` starts the same API on one computer: it creates the settings, database and certificates, applies the migration files, serves the website over HTTPS (doing what Nginx does on Linux) and answers for `minaret.local` over mDNS. Clients connect directly, so no proxy is trusted. The API modules are identical in both setups.
