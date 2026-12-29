-- Place 1 belongs to the main Super Administrator, who alone may add and remove the other one. If place 1 is empty, the one at place 2 moves up.
UPDATE "User" SET "superAdminSlot" = 1 WHERE "superAdminSlot" = 2 AND NOT EXISTS (SELECT 1 FROM "User" x WHERE x."superAdminSlot" = 1);
