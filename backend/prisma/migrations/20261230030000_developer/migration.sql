-- Place 0 is the Developer: one account above the two Super Administrators, which sees new features first.
ALTER TABLE "User" DROP CONSTRAINT user_super_admin_slot;
ALTER TABLE "User" ADD CONSTRAINT user_super_admin_slot
  CHECK (("roleKey" = 'SUPER_ADMIN' AND "superAdminSlot" IS NOT NULL AND "superAdminSlot" IN (0, 1, 2)) OR ("roleKey" <> 'SUPER_ADMIN' AND "superAdminSlot" IS NULL));
