-- Decided on 30 December 2026: the salary month runs from the 26th to the 25th, and late arrivals are counted for the same month. The changed policy waits for approval again.
UPDATE "Policy" SET "version" = "version" + 1, "updatedAt" = now(), "approvedAt" = NULL, "approvedById" = NULL,
  "body" = replace("body", 'Three late arrivals in one calendar month count as one absent day.', 'Three late arrivals in one salary month count as one absent day. The salary month runs from the 26th to the 25th of the next month.')
  WHERE "slug" = 'attendance' AND position('Three late arrivals in one calendar month count as one absent day.' in "body") > 0;
