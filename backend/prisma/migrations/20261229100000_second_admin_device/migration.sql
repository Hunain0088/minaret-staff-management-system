-- A Super Administrator may work on two devices, for example a computer and a phone. Everybody else still has one: the program never marks a device of theirs as second.
ALTER TABLE "Device" ADD COLUMN "second" BOOLEAN NOT NULL DEFAULT false;
DROP INDEX device_one_working_per_user;
CREATE UNIQUE INDEX device_working_per_user ON "Device" ("userId", "second") WHERE "status" IN ('APPROVED', 'ACTIVE');
-- One open session for each working device, so still one session for everybody with one device.
DROP INDEX session_one_active_per_user;
CREATE UNIQUE INDEX session_one_active_per_device ON "Session" ("userId", COALESCE("deviceId", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "stage" = 'FULL' AND "revokedAt" IS NULL;
