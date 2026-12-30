-- In the cloud a Super Administrator can switch on seeing staff passwords. The policies said that nobody can see them. Only this text changes; an approved policy becomes a draft again.
UPDATE "Policy" SET "version" = "version" + 1, "updatedAt" = now(), "approvedAt" = NULL, "approvedById" = NULL,
  "body" = replace("body", 'Nobody can see it, not even administration; they can only set a new one.', 'When the school has switched this on, Super Administrators can see the password of a staff account; each look is recorded.')
  WHERE "slug" = 'account-security' AND position('Nobody can see it, not even administration; they can only set a new one.' in "body") > 0;
UPDATE "Policy" SET "version" = "version" + 1, "updatedAt" = now(), "approvedAt" = NULL, "approvedById" = NULL,
  "body" = replace("body", 'leave requests and correction requests.', 'leave requests and correction requests. When the school has switched this on, also an encrypted copy of your password that Super Administrators can look up.')
  WHERE "slug" = 'privacy' AND position('internet (IP) address' in "body") > 0 AND position('encrypted copy of your password' in "body") = 0;
