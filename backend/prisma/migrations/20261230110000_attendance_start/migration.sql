-- Decided on 30 December 2026: attendance counts from 31 December 2026. Earlier days with a check-in are working days without any deduction; nobody is absent before.
UPDATE "SystemSetting" SET "value" = jsonb_set("value"::jsonb, '{startDate}', '"2026-12-31"'), "updatedAt" = now() WHERE "key" = 'attendance' AND "value"::jsonb->>'startDate' IS NULL;
