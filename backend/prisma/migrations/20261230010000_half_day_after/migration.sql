-- Clock time after which a check-in counts as a half day for this department. Empty: no such rule.
ALTER TABLE "Department" ADD COLUMN "halfDayAfter" TEXT CHECK ("halfDayAfter" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
-- The rules the school asked for. They can be changed under Departments.
UPDATE "Department" SET "halfDayAfter" = '09:00' WHERE "name" = 'Education';
UPDATE "Department" SET "halfDayAfter" = '11:00' WHERE "name" = 'Accounts';
