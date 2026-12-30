-- A Super Administrator may delete the account of a staff member with everything that belongs to it. A copy of the name, the attendance and the leave
-- stays here with who, when and why, because salaries are worked out from it. It holds no password, no device key, no phone number and no email.
CREATE TABLE "DeletedAccount" (
  "id" UUID NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
  "employeeCode" TEXT NOT NULL,
  "fullName" TEXT NOT NULL,
  "department" TEXT,
  "joiningDate" DATE NOT NULL,
  "attendance" JSONB NOT NULL,
  "leaves" JSONB NOT NULL,
  "reason" TEXT NOT NULL,
  "deletedById" UUID NOT NULL,
  "deletedAt" TIMESTAMPTZ(3) NOT NULL
);
CREATE INDEX "DeletedAccount_deletedAt_idx" ON "DeletedAccount"("deletedAt");
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON "DeletedAccount" FOR EACH ROW EXECUTE FUNCTION msms_append_only();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON "DeletedAccount" EXECUTE FUNCTION msms_append_only();

-- The only way to remove an account. The application itself has no right to delete people or attendance; this runs with the owner's rights, never touches
-- a Super Administrator or the Developer, and writes the copy first. The audit log and the security log are left as they are.
CREATE FUNCTION msms_delete_account(p_employee UUID, p_actor UUID, p_reason TEXT, p_at TIMESTAMPTZ) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE e public."Employee"%ROWTYPE; u public."User"%ROWTYPE; made UUID;
BEGIN
  IF length(btrim(coalesce(p_reason, ''))) < 5 THEN RAISE EXCEPTION 'A reason is needed'; END IF;
  SELECT * INTO e FROM public."Employee" WHERE "id" = p_employee FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO u FROM public."User" WHERE "id" = e."userId" FOR UPDATE;
  IF u."superAdminSlot" IS NOT NULL OR u."roleKey" = 'SUPER_ADMIN' OR u."id" = p_actor THEN RAISE EXCEPTION 'This account cannot be deleted'; END IF;
  INSERT INTO public."DeletedAccount" ("employeeCode", "fullName", "department", "joiningDate", "attendance", "leaves", "reason", "deletedById", "deletedAt") VALUES (
    e."employeeCode", e."fullName", (SELECT "name" FROM public."Department" WHERE "id" = e."departmentId"), e."joiningDate",
    coalesce((SELECT jsonb_agg(jsonb_build_object('date', a."date", 'status', a."status", 'checkInAt', a."checkInAt", 'checkOutAt', a."checkOutAt", 'workedMinutes', a."workedMinutes", 'lateMinutes', a."lateMinutes", 'overtimeMinutes', a."overtimeMinutes") ORDER BY a."date") FROM public."AttendanceRecord" a WHERE a."employeeId" = e."id"), '[]'::jsonb),
    coalesce((SELECT jsonb_agg(jsonb_build_object('type', t."name", 'from', l."startDate", 'to', l."endDate", 'days', l."days", 'status', l."status") ORDER BY l."startDate") FROM public."LeaveRequest" l JOIN public."LeaveType" t ON t."id" = l."leaveTypeId" WHERE l."employeeId" = e."id"), '[]'::jsonb),
    btrim(p_reason), p_actor, p_at) RETURNING "id" INTO made;
  PERFORM set_config('msms.retention', 'on', true);
  DELETE FROM public."AttendanceEvent" WHERE "recordId" IN (SELECT "id" FROM public."AttendanceRecord" WHERE "employeeId" = e."id");
  DELETE FROM public."DeletedAttendance" WHERE "employeeId" = e."id";
  PERFORM set_config('msms.retention', '', true);
  DELETE FROM public."AttendanceRecord" WHERE "employeeId" = e."id";
  DELETE FROM public."AttendanceCorrectionRequest" WHERE "employeeId" = e."id";
  DELETE FROM public."LeaveRequest" WHERE "employeeId" = e."id";
  DELETE FROM public."LeaveBalance" WHERE "employeeId" = e."id";
  DELETE FROM public."ShiftAssignment" WHERE "employeeId" = e."id";
  UPDATE public."Session" SET "viewAsUserId" = NULL WHERE "viewAsUserId" = u."id";
  DELETE FROM public."Session" WHERE "userId" = u."id";
  DELETE FROM public."DeviceCredential" WHERE "deviceId" IN (SELECT "id" FROM public."Device" WHERE "userId" = u."id");
  DELETE FROM public."DeviceRegistrationRequest" WHERE "deviceId" IN (SELECT "id" FROM public."Device" WHERE "userId" = u."id");
  DELETE FROM public."DeviceAddress" WHERE "deviceId" IN (SELECT "id" FROM public."Device" WHERE "userId" = u."id");
  DELETE FROM public."Device" WHERE "userId" = u."id";
  DELETE FROM public."PasswordRequest" WHERE "userId" = u."id";
  DELETE FROM public."Notification" WHERE "userId" = u."id";
  DELETE FROM public."UserPermission" WHERE "userId" = u."id";
  DELETE FROM public."UserDepartmentScope" WHERE "userId" = u."id";
  DELETE FROM public."EmployeePhoto" WHERE "employeeId" = e."id";
  DELETE FROM public."Employee" WHERE "id" = e."id";
  DELETE FROM public."User" WHERE "id" = u."id";
  RETURN made;
END $$;
REVOKE ALL ON FUNCTION msms_delete_account(UUID, UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'msms_app') THEN
    GRANT EXECUTE ON FUNCTION msms_delete_account(UUID, UUID, TEXT, TIMESTAMPTZ) TO msms_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON "DeletedAccount" FROM msms_app; GRANT SELECT ON "DeletedAccount" TO msms_app;
  END IF;
END $$;
