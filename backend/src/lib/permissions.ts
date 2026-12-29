export const SUPER = 'SUPER_ADMIN', ADMIN = 'ADMIN', EMPLOYEE = 'EMPLOYEE';

export const ROLES = [
  { key: SUPER, name: 'Super Administrator', description: 'Complete system control. Exactly two people, created only on the server.' },
  { key: ADMIN, name: 'School Administration', description: 'Restricted permissions, assigned by a Super Administrator.' },
  { key: EMPLOYEE, name: 'Employee', description: 'Own attendance, leave, announcements and account only.' },
] as const;

// [key, name, group, superOnly, granted to every ADMIN by default]
const P: [string, string, string, boolean, boolean][] = [
  ['employees.view', 'View authorized employee records', 'Employees', false, true],
  ['employees.edit', 'Edit employee details', 'Employees', false, false],
  ['employees.export', 'Export employee records', 'Employees', false, false],
  ['employees.create', 'Create accounts for ordinary staff', 'Employees', false, true],
  ['employees.accounts', 'Create accounts, change status, reset passwords, import', 'Employees', true, false],
  ['permissions.manage', 'Assign roles and permissions', 'Employees', true, false],
  ['attendance.view', 'Monitor attendance', 'Attendance', false, true],
  ['attendance.correct', 'Review and make attendance corrections', 'Attendance', false, false],
  ['leaves.view', 'View leave records', 'Leave', false, true],
  ['leaves.review', 'Approve or reject leave', 'Leave', false, false],
  ['leaves.allocate', 'Manage leave types and allocations', 'Leave', false, false],
  ['shifts.manage', 'Manage shifts and schedules', 'Organization', false, false],
  ['holidays.manage', 'Manage the holiday calendar', 'Organization', false, false],
  ['org.manage', 'Manage departments and designations', 'Organization', false, false],
  ['reports.view', 'Generate reports', 'Reports', false, true],
  ['reports.security', 'Generate device and security reports', 'Reports', false, false],
  ['announcements.publish', 'Publish announcements', 'Communication', false, false],
  ['devices.manage', 'Approve and revoke devices', 'Security', false, false],
  ['sessions.manage', 'Force logout', 'Security', false, false],
  ['logs.view', 'View security and audit logs', 'Security', false, false],
  ['network.manage', 'Manage authorized networks', 'System', true, false],
  ['settings.manage', 'Manage system settings, branding and policies', 'System', true, false],
  ['backups.manage', 'Create and restore backups', 'System', true, false],
];
export const PERMISSIONS = P.map(([key, name, group, superOnly, adminDefault]) => ({ key, name, group, superOnly, adminDefault }));
