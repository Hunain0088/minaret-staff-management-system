-- A Super Administrator may delete a recorded day. The day becomes empty, but a full copy stays here with who, when and why. Nobody can change or remove that copy.
CREATE TABLE "DeletedAttendance" (
  "id" UUID NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
  "employeeId" UUID NOT NULL REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "date" DATE NOT NULL,
  "record" JSONB NOT NULL,
  "events" JSONB NOT NULL,
  "reason" TEXT NOT NULL,
  "deletedById" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "deletedAt" TIMESTAMPTZ(3) NOT NULL
);
CREATE INDEX "DeletedAttendance_employeeId_date_idx" ON "DeletedAttendance"("employeeId", "date");
CREATE INDEX "DeletedAttendance_date_idx" ON "DeletedAttendance"("date");
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON "DeletedAttendance" FOR EACH ROW EXECUTE FUNCTION msms_append_only();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON "DeletedAttendance" EXECUTE FUNCTION msms_append_only();

-- The only way to remove a day. The application itself has no right to delete attendance; this runs with the owner's rights and always writes the copy first.
CREATE FUNCTION msms_delete_attendance(p_record UUID, p_actor UUID, p_reason TEXT, p_at TIMESTAMPTZ) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE r public."AttendanceRecord"%ROWTYPE; made UUID;
BEGIN
  IF length(btrim(coalesce(p_reason, ''))) < 5 THEN RAISE EXCEPTION 'A reason is needed'; END IF;
  SELECT * INTO r FROM public."AttendanceRecord" WHERE "id" = p_record FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public."DeletedAttendance" ("employeeId", "date", "record", "events", "reason", "deletedById", "deletedAt")
    VALUES (r."employeeId", r."date", to_jsonb(r), coalesce((SELECT jsonb_agg(to_jsonb(e) ORDER BY e."occurredAt") FROM public."AttendanceEvent" e WHERE e."recordId" = r."id"), '[]'::jsonb), btrim(p_reason), p_actor, p_at)
    RETURNING "id" INTO made;
  PERFORM set_config('msms.retention', 'on', true);
  DELETE FROM public."AttendanceEvent" WHERE "recordId" = r."id";
  PERFORM set_config('msms.retention', '', true);
  DELETE FROM public."AttendanceRecord" WHERE "id" = r."id";
  RETURN made;
END $$;
REVOKE ALL ON FUNCTION msms_delete_attendance(UUID, UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'msms_app') THEN
    GRANT EXECUTE ON FUNCTION msms_delete_attendance(UUID, UUID, TEXT, TIMESTAMPTZ) TO msms_app;
    REVOKE INSERT, UPDATE, DELETE ON "DeletedAttendance" FROM msms_app; GRANT SELECT ON "DeletedAttendance" TO msms_app;
  END IF;
END $$;
