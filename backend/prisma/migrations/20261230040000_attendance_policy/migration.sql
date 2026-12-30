-- Clock time after which a check-in counts as an absent day for this department. Empty: no such rule.
ALTER TABLE "Department" ADD COLUMN "absentAfter" TEXT CHECK ("absentAfter" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
-- Leave in proportion to the months of the year since joining.
ALTER TABLE "LeaveRule" ADD COLUMN "prorated" BOOLEAN NOT NULL DEFAULT false;

-- The policy the school decided on 30 December 2026. Everything here can be changed on the website.
UPDATE "Department" SET "halfDayAfter" = '09:00', "absentAfter" = '11:00' WHERE "name" IN ('Education', 'IT');
UPDATE "Department" SET "halfDayAfter" = '10:00', "absentAfter" = '12:00' WHERE "name" = 'Accounts';
INSERT INTO "LeaveRule" ("id", "leaveTypeId", "departmentId", "days", "allowed", "prorated")
  SELECT gen_random_uuid(), t."id", d."id", 12, true, true FROM "LeaveType" t, "Department" d WHERE t."name" = 'Casual Leave' AND d."name" = 'Education'
  ON CONFLICT ("leaveTypeId", "departmentId") DO UPDATE SET "days" = 12, "allowed" = true, "prorated" = true;
-- Added to the written policy only where the school has not changed the text itself. It stays a draft until a Super Administrator approves it.
UPDATE "Policy" SET "version" = "version" + 1, "updatedAt" = now(), "approvedAt" = NULL, "approvedById" = NULL, "body" = "body" || E'\n\n## Late arrivals\nThree late arrivals in one calendar month count as one absent day. This applies to all staff in all departments. A day that already counts as a half day or as absent is not counted again as a late arrival.\n\n## Teachers\n- Check-in after the grace period and up to 9:00 AM: late.\n- Check-in after 9:00 AM and up to 11:00 AM: half day.\n- Check-in after 11:00 AM: absent.\n- Casual leave: 12 paid days a year. Whoever joins during the year gets one day for each month from the month of joining to December.\n\n## Accounts and school administration\n- Check-in after the grace period and up to 10:00 AM: late.\n- Check-in after 10:00 AM and up to 12:00 noon: half day.\n- Check-in after 12:00 noon: absent.\n\n## IT\n- Check-in after the grace period and up to 9:00 AM: late.\n- Check-in after 9:00 AM and up to 11:00 AM: half day.\n- Check-in after 11:00 AM: absent.'
  WHERE "slug" = 'attendance' AND "version" = 1;
