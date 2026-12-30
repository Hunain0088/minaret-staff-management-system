# Database

The full definition is `backend/prisma/schema.prisma`. Rules that Prisma cannot express are in the migration `20260101000100_integrity`.

```mermaid
erDiagram
  Role ||--o{ User : has
  Role ||--o{ RolePermission : grants
  Permission ||--o{ RolePermission : in
  User ||--o{ UserPermission : "extra grants"
  User ||--o{ UserDepartmentScope : "may see"
  Department ||--o{ UserDepartmentScope : ""
  User ||--|| Employee : is
  User ||--o{ Device : registers
  Device ||--o| DeviceCredential : "public key"
  Device ||--o| DeviceRegistrationRequest : "asked by"
  User ||--o{ Session : has
  User ||--o{ Notification : receives
  Department ||--o{ Employee : contains
  Designation ||--o{ Employee : titles
  Employee ||--o| EmployeePhoto : has
  Shift ||--|{ ShiftVersion : "rules from date"
  Shift ||--o{ ShiftAssignment : used
  Employee ||--o{ ShiftAssignment : for
  Department ||--o{ ShiftAssignment : for
  Employee ||--o{ AttendanceRecord : "one per day"
  AttendanceRecord ||--|{ AttendanceEvent : history
  Employee ||--o{ AttendanceCorrectionRequest : asks
  Employee ||--o{ LeaveBalance : "per type and year"
  Employee ||--o{ LeaveRequest : asks
  LeaveType ||--o{ LeaveBalance : ""
  LeaveType ||--o{ LeaveRule : ""
  Department ||--o{ LeaveRule : "own days"
  Device ||--o{ DeviceAddress : "earlier addresses"
  LeaveType ||--o{ LeaveRequest : ""
  Department |o--o{ Holiday : "optional"
```

Standing alone: `AuthorizedNetwork`, `Announcement`, `SecurityEvent`, `AuditLog`, `SystemSetting`, `BrandAsset`, `Policy`, `BackupRecord`.

## Rules the database enforces itself

| Rule | How |
|---|---|
| At most two Super Administrators | Unique slot 1 or 2 (0 is the Developer), tied to the role by a check |
| One live device per account | Partial unique index |
| One active session per account | Partial unique index |
| One attendance record per employee per day | Unique key |
| One check-in and one check-out per record | Partial unique index on events |
| No check-out without, or before, check-in | Check constraints |
| A repeated request cannot be recorded twice | Unique idempotency key |
| No overlapping leave | Exclusion constraint on date ranges |
| Leave used never exceeds the allocation | Check constraint |
| Logs and attendance history cannot be changed | Triggers, plus no update or delete rights for the application |

## Roles

`msms_owner` runs migrations, backups, restores and log retention. `msms_app` runs the application and cannot change logs, or delete employees, attendance, leave, corrections or devices.

Timestamps are stored with time zone and shown in Asia/Karachi. Calendar dates are stored as dates.
