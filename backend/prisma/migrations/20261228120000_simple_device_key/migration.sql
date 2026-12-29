-- The browser now signs with a key of its own, without asking for a fingerprint or PIN. Devices registered the old way get such a key at their next use.
ALTER TABLE "DeviceCredential" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'KEY';
UPDATE "DeviceCredential" SET "kind" = 'WEBAUTHN';
-- "Forgot password": the person chooses a new password, a Super Administrator compares the code and approves.
CREATE TABLE "PasswordRequest" (
  "id" UUID NOT NULL PRIMARY KEY,
  "userId" UUID NOT NULL REFERENCES "User"("id"),
  "tokenHash" TEXT NOT NULL UNIQUE,
  "passwordHash" TEXT,
  "passwordEnc" TEXT,
  "code" TEXT NOT NULL,
  "ip" TEXT NOT NULL,
  "platform" TEXT NOT NULL,
  "status" "RequestStatus" NOT NULL DEFAULT 'PENDING',
  "decidedById" UUID,
  "decidedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL
);
CREATE UNIQUE INDEX password_one_request_per_user ON "PasswordRequest" ("userId") WHERE "status" = 'PENDING';
-- The policies describe the new way. Only unchanged sentences of the original text are replaced.
UPDATE "Policy" SET "body" = replace("body", '- It does not receive or store your fingerprint, face or device PIN. Your phone checks these itself and only reports that the check succeeded.', '- It does not ask for, receive or store your fingerprint, face or device PIN. Your browser keeps a key that shows it is the approved device.');
UPDATE "Policy" SET "body" = replace("body", 'After your first sign-in, your device shows a verification code. Show it to a Super Administrator in person. Your device can be used once the request is approved and you have confirmed with your fingerprint, face or device PIN.', 'When you sign in on a new device, it shows a verification code. Tell it to a Super Administrator. When the request is approved, you are signed in on that device and your old device is signed out.');
