# API

Base address: `https://<hostname>/api`. JSON in and out, except file uploads.

```json
{ "success": true, "data": {} }
{ "success": false, "error": { "code": "CHECK_IN_NOT_ALLOWED", "message": "Text to show", "details": [] } }
```

Requests other than GET need the header `X-CSRF-Token` from `GET /auth/session`. Dates are `YYYY-MM-DD`, times `HH:MM` in Karachi, timestamps ISO 8601. "Re-auth" means `POST /auth/reauth` within the last 5 minutes; otherwise the answer is 403 `REAUTH_REQUIRED`.

| Status | Meaning |
|---|---|
| 400 | Invalid input; `details` lists `{field, message}` |
| 401 | `SESSION_REQUIRED`, `SESSION_EXPIRED`, `SESSION_REVOKED`, `INVALID_CREDENTIALS`, `ACCOUNT_INACTIVE` |
| 403 | `NETWORK_UNAUTHORIZED`, `DEVICE_UNAUTHORIZED`, `ACCESS_DENIED`, `CSRF_FAILED`, `REAUTH_REQUIRED`, `SELF_APPROVAL`, `WRONG_STAGE` |
| 404, 409, 413 | Not found, conflict, too large |
| 423, 429, 503 | Account locked, too many requests, restore in progress |

## Public (still limited to the school network)
`GET /public/config`, `/public/logo`, `/public/policies`, `/public/policies/:slug`

## Authentication
| Endpoint | Body |
|---|---|
| `POST /auth/login` | `employeeId, password` |
| `GET /auth/session` | |
| `POST /auth/change-password` | `currentPassword?, newPassword` |
| `POST /auth/device/request` | `label, platform` |
| `POST /auth/device/enroll/options`, `/enroll/verify` | stores the browser's public key (ECDSA P-256) after approval |
| `POST /auth/device/verify/options`, `/auth/device/verify` | one-time challenge, signed by that key |
| `POST /auth/forgot/change` | new password with the old one; at once on the registered device, otherwise `changed: false` and a request is needed |
| `POST /auth/forgot`, `/auth/forgot/status` | request a new password; the answer never tells whether the account exists |
| `POST /auth/mfa/setup`, `/auth/mfa/verify` | `code` |
| `POST /employees/:id/super-admin` (`grant`, `reason`) | main Super Administrator, password confirmed |
| `POST /auth/device/auto` (registered phone, no password; the device check follows) | |
| `POST /auth/reauth` | `password` |
| `POST /auth/view-as/stop` | back from another account |
| `POST /auth/logout` | |

## Attendance
| Endpoint | Permission |
|---|---|
| `GET /attendance/today`, `/mine?from&to`, `/records/:id` | own |
| `POST /attendance/options` `{action}` then `POST /attendance/mark` `{action, key, assertion}` | own; `key` is a UUID that makes retries safe |
| `GET, POST /attendance/corrections/mine`, `/corrections`; `POST /corrections/:id/cancel` | own |
| `GET /attendance/live?date`, `/history?from&to&departmentId&employeeId&status&q&page&size` | `attendance.view` |
| `GET /attendance/corrections?status` | `attendance.view` or `attendance.correct` |
| `POST /attendance/corrections/:id/decision` `{approve, reason?}`, `/corrections/direct` | `attendance.correct` |

## Employees
| Endpoint | Permission |
|---|---|
| `GET, PATCH /employees/me` | own |
| `GET /employees?q&departmentId&status`, `/:id`, `/:id/photo` | `employees.view` |
| `GET /employees/export?format=csv,xlsx,pdf` | `employees.export` |
| `PUT /employees/:id`, `/:id/photo` | `employees.edit` |
| `GET /employees/import-template` (Excel) | `employees.accounts` |
| `POST /devices/:id/address-decision` (`approve`) | `devices.manage` |
| `GET /leaves/rules`, `PUT /leaves/rules/:departmentId` (`rules`) | `leaves.allocate` |
| `POST /devices/:id/accept-address` (`reason`) | `devices.manage` |
| `GET /attendance/mine/export` (Excel) | own records, administrators only |
| `GET /employees/next-code`, `POST /employees` (optional `password`), `/import` (`file, commit`), `/:id/status`, `/:id/unlock` | `employees.accounts` |
| `POST /employees/:id/reset-password` | `employees.accounts`, re-auth |
| `GET /employees/password-requests`, `POST /employees/password-requests/:id/decision` | Super Administrator |
| `POST /employees/passwords` | Super Administrator, re-auth |
| `POST /employees/:id/view-as` (view only; every change then answers `VIEW_ONLY`) | Super Administrator, re-auth |
| `POST /employees/:id/force-logout` | `sessions.manage` |
| `PUT /employees/:id/access` | `permissions.manage`, re-auth |

## Devices (`devices.manage`)
`GET /devices`, `/devices/:id/activity`; `POST /devices/:id/decision` `{approve, reason?}`, `/devices/:id/revoke` `{reason, replacement?}`

## Organization
| Endpoint | Permission |
|---|---|
| `GET /org/departments`, `/org/designations`, `/org/holidays?year` | any |
| `POST, PUT /org/departments`, `/org/designations` | `org.manage` |
| `GET /org/roles`; `PUT /org/roles/ADMIN` (re-auth) | `permissions.manage` |
| `GET, POST /org/shifts`, `PUT /org/shifts/:id`, `POST /org/shifts/:id/versions` | `shifts.manage` |
| `GET, POST /org/shift-assignments`, `POST /:id/end` | `shifts.manage` |
| `POST, DELETE /org/holidays` | `holidays.manage` |

## Leave
| Endpoint | Permission |
|---|---|
| `GET /leaves/types`, `/mine?year`; `POST /leaves`, `/preview`, `/:id/cancel` | own |
| `GET /leaves?status`, `/balances/:employeeId` | `leaves.view` |
| `POST /leaves/:id/decision` | `leaves.review` |
| `POST, PUT /leaves/types`, `PUT /leaves/balances/:employeeId` | `leaves.allocate` |

## Reports and dashboard
`GET /reports` lists the reports this account may use. `GET /reports/:key?from&to&departmentId&employeeId&status&q&format=json,csv,xlsx,pdf` with key `daily, weekly, monthly, employee, department, late, early, absent, hours, leave, missing, corrections` (`reports.view`) or `devices, security` (`reports.security`). `GET /dashboard/admin` (`attendance.view`).

## System
| Endpoint | Permission |
|---|---|
| `GET /notifications`, `/count`; `POST /notifications/read` `{ids?}` | own |
| `GET /announcements`; `POST /announcements`, `/:id/withdraw` | any; `announcements.publish` |
| `GET /logs/security`, `/logs/audit` `?from&to&type&q&page` | `logs.view` |
| `GET /network` (networks, connect address and QR, who is connected from which address); `PUT /network` (re-auth) | `network.manage` |
| `GET /settings`; `PUT /settings`, `/settings/logo` (re-auth); `PUT /settings/policies/:slug` | `settings.manage` |
| `GET, POST /backups`, `POST /:id/verify`, `POST /:id/restore` (re-auth) | `backups.manage` |

`GET /health` (outside `/api`, reachable only on the server) reports whether the API and database are up.
