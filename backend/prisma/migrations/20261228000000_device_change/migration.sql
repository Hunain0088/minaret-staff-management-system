-- A person may ask for a new device while the old one still works. Approval switches over. Still at most one working device and one open request.
DROP INDEX device_one_live_per_user;
CREATE UNIQUE INDEX device_one_working_per_user ON "Device" ("userId") WHERE "status" IN ('APPROVED', 'ACTIVE');
CREATE UNIQUE INDEX device_one_request_per_user ON "Device" ("userId") WHERE "status" = 'PENDING';
-- Passwords that a Super Administrator may look up, encrypted with the server's key. Sign-in keeps using the one-way hash. Never filled for Super Administrators.
ALTER TABLE "User" ADD COLUMN "passwordEnc" TEXT;
ALTER TABLE "User" ALTER COLUMN "mustChangePassword" SET DEFAULT false;
-- The account policy must say so. Only the unchanged sentence of the original text is replaced.
UPDATE "Policy" SET "body" = replace("body", 'Choose a password you do not use anywhere else. Do not write it down where others can see it, and do not share it with anyone, including administration.', 'Choose a password you do not use anywhere else. Super Administrators can see the password of a staff account; each look is recorded. Do not write it down where others can see it, and do not share it with colleagues.') WHERE "slug" = 'account-security';
