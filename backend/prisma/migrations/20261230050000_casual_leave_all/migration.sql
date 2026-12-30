-- The general days of a leave type can also be in proportion to the months since joining.
ALTER TABLE "LeaveType" ADD COLUMN "prorated" BOOLEAN NOT NULL DEFAULT false;
-- Decided on 30 December 2026: 12 paid days of casual leave for all staff, in proportion.
UPDATE "LeaveType" SET "defaultDays" = 12, "prorated" = true, "updatedAt" = now() WHERE "name" = 'Casual Leave';
-- A department rule that says the same is no longer needed: the department follows the general days.
DELETE FROM "LeaveRule" r USING "LeaveType" t WHERE t."id" = r."leaveTypeId" AND t."name" = 'Casual Leave' AND r."days" = 12 AND r."prorated" AND r."allowed";
UPDATE "Policy" SET "version" = "version" + 1, "updatedAt" = now(), "approvedAt" = NULL, "approvedById" = NULL,
  "body" = replace("body", E'\n- Casual leave: 12 paid days a year. Whoever joins during the year gets one day for each month from the month of joining to December.', '') || E'\n\n## Casual leave\nAll staff in all departments get 12 paid days of casual leave a year. Whoever joins during the year gets one day for each month from the month of joining to December.'
  WHERE "slug" = 'attendance' AND position('- Casual leave: 12 paid days' in "body") > 0;
