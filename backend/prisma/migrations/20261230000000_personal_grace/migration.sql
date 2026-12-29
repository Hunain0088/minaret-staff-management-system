-- Minutes of grace for one person. Empty: the grace period of the shift applies.
ALTER TABLE "Employee" ADD COLUMN "graceMinutes" INTEGER CHECK ("graceMinutes" BETWEEN 0 AND 120);

-- The shift made at installation is used by all staff, not only by teachers. A name the school changed itself stays.
UPDATE "Shift" SET "name" = 'Standard shift' WHERE "name" = 'Standard teacher shift' AND NOT EXISTS (SELECT 1 FROM "Shift" WHERE "name" = 'Standard shift');
