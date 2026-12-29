-- An employee's own registered phone signs in by its key alone for some time after the last sign-in with the password.
ALTER TABLE "Device" ADD COLUMN "passwordAt" TIMESTAMPTZ(3);
ALTER TABLE "Session" ADD COLUMN "byDevice" BOOLEAN NOT NULL DEFAULT false;
