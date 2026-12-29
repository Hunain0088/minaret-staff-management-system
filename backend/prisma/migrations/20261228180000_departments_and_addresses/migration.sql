-- The authenticator code is asked once for each device of a Super Administrator. Devices in use today have already passed it.
ALTER TABLE "Device" ADD COLUMN "mfaVerifiedAt" TIMESTAMPTZ(3);
UPDATE "Device" d SET "mfaVerifiedAt" = now() FROM "User" u WHERE u."id" = d."userId" AND d."status" = 'ACTIVE' AND u."mfaEnabledAt" IS NOT NULL AND u."lastLoginAt" >= d."enrolledAt";
-- A registered device that comes with a new address waits for a decision. The old address is kept in the history.
ALTER TABLE "Device" ADD COLUMN "newMac" TEXT, ADD COLUMN "newIp" TEXT, ADD COLUMN "newCode" TEXT, ADD COLUMN "newAt" TIMESTAMPTZ(3), ADD COLUMN "newState" "RequestStatus";
CREATE TABLE "DeviceAddress" (
  "id" UUID NOT NULL PRIMARY KEY,
  "deviceId" UUID NOT NULL REFERENCES "Device"("id"),
  "macAddress" TEXT,
  "ipAddress" TEXT,
  "since" TIMESTAMPTZ(3),
  "until" TIMESTAMPTZ(3) NOT NULL,
  "decidedById" UUID
);
CREATE INDEX "DeviceAddress_deviceId_idx" ON "DeviceAddress" ("deviceId");
-- Leave differs from department to department. Without a row, the general number of days of the leave type applies.
CREATE TABLE "LeaveRule" (
  "id" UUID NOT NULL PRIMARY KEY,
  "leaveTypeId" UUID NOT NULL REFERENCES "LeaveType"("id"),
  "departmentId" UUID NOT NULL REFERENCES "Department"("id"),
  "days" INTEGER,
  "allowed" BOOLEAN NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX "LeaveRule_leaveTypeId_departmentId_key" ON "LeaveRule" ("leaveTypeId", "departmentId");
