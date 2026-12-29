-- Rules that Prisma's schema language cannot express. They hold even if application code has a bug.
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- No more than two Super Administrators, and the slot must agree with the role.
ALTER TABLE "User" ADD CONSTRAINT user_super_admin_slot
  CHECK (("roleKey" = 'SUPER_ADMIN' AND "superAdminSlot" IS NOT NULL AND "superAdminSlot" IN (1, 2)) OR ("roleKey" <> 'SUPER_ADMIN' AND "superAdminSlot" IS NULL));

-- One employee = one registered device = one active session.
CREATE UNIQUE INDEX device_one_live_per_user ON "Device" ("userId") WHERE "status" IN ('PENDING', 'APPROVED', 'ACTIVE');
CREATE UNIQUE INDEX session_one_active_per_user ON "Session" ("userId") WHERE "stage" = 'FULL' AND "revokedAt" IS NULL;

-- Attendance integrity.
ALTER TABLE "AttendanceRecord"
  ADD CONSTRAINT attendance_checkout_needs_checkin CHECK ("checkOutAt" IS NULL OR "checkInAt" IS NOT NULL),
  ADD CONSTRAINT attendance_checkout_after_checkin CHECK ("checkOutAt" IS NULL OR "checkOutAt" >= "checkInAt"),
  ADD CONSTRAINT attendance_minutes_positive CHECK ("workedMinutes" >= 0 AND "lateMinutes" >= 0 AND "earlyMinutes" >= 0);
CREATE UNIQUE INDEX attendance_one_event_per_action ON "AttendanceEvent" ("recordId", "type") WHERE "type" IN ('CHECK_IN', 'CHECK_OUT');
CREATE UNIQUE INDEX correction_one_pending_per_day ON "AttendanceCorrectionRequest" ("employeeId", "date") WHERE "status" = 'PENDING';

-- Leave integrity.
ALTER TABLE "LeaveRequest"
  ADD CONSTRAINT leave_dates_ordered CHECK ("endDate" >= "startDate"),
  ADD CONSTRAINT leave_no_overlap EXCLUDE USING gist ("employeeId" WITH =, daterange("startDate", "endDate", '[]') WITH &&)
    WHERE ("status" IN ('PENDING', 'APPROVED'));
ALTER TABLE "LeaveBalance" ADD CONSTRAINT leave_balance_valid CHECK ("allocated" >= 0 AND "used" >= 0 AND "used" <= "allocated");
ALTER TABLE "Holiday" ADD CONSTRAINT holiday_dates_ordered CHECK ("endDate" >= "startDate");

ALTER TABLE "ShiftAssignment" ADD CONSTRAINT assignment_scope_target CHECK (
  ("scope" = 'ALL' AND "departmentId" IS NULL AND "employeeId" IS NULL) OR
  ("scope" = 'DEPARTMENT' AND "departmentId" IS NOT NULL AND "employeeId" IS NULL) OR
  ("scope" = 'EMPLOYEE' AND "employeeId" IS NOT NULL AND "departmentId" IS NULL));

-- Append-only logs. Only the database owner, inside a retention run, may delete expired rows. Nobody may update them.
CREATE FUNCTION msms_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('msms.retention', true) = 'on'
     AND current_user = (SELECT tableowner FROM pg_tables WHERE schemaname = TG_TABLE_SCHEMA AND tablename = TG_TABLE_NAME) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '42501';
END $$;

CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION msms_append_only();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON "SecurityEvent" FOR EACH ROW EXECUTE FUNCTION msms_append_only();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON "AttendanceEvent" FOR EACH ROW EXECUTE FUNCTION msms_append_only();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON "AuditLog" EXECUTE FUNCTION msms_append_only();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON "SecurityEvent" EXECUTE FUNCTION msms_append_only();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON "AttendanceEvent" EXECUTE FUNCTION msms_append_only();

-- Least privilege for the running application.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'msms_app') THEN
    GRANT USAGE ON SCHEMA public TO msms_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO msms_app;
    REVOKE UPDATE, DELETE ON "AuditLog", "SecurityEvent", "AttendanceEvent" FROM msms_app;
    REVOKE DELETE ON "User", "Employee", "AttendanceRecord", "AttendanceCorrectionRequest", "LeaveRequest", "Device" FROM msms_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO msms_app;
  END IF;
END $$;
