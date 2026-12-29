-- Other working hours on Friday. Both empty: Friday is like the other days.
ALTER TABLE "ShiftVersion" ADD COLUMN "fridayStart" TEXT, ADD COLUMN "fridayEnd" TEXT;
ALTER TABLE "ShiftVersion" ADD CONSTRAINT "ShiftVersion_friday_check" CHECK (("fridayStart" IS NULL) = ("fridayEnd" IS NULL));
