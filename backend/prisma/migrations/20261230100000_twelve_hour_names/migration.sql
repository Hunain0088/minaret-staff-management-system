-- Names that the portal gave to timings, such as "Timing 07:40 to 16:10", now use the 12-hour clock: "Timing 7:40 AM to 4:10 PM". The times themselves do not change.
CREATE FUNCTION pg_temp.twelve(n TEXT) RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE t TEXT[];
BEGIN
  LOOP
    t := regexp_match(n, '(?:^|[^0-9:])([0-9]{2}:[0-9]{2})(?![0-9]| [AP]M)');
    EXIT WHEN t IS NULL;
    n := regexp_replace(n, t[1] || '(?! [AP]M)', to_char(('2000-01-01 ' || t[1])::timestamp, 'FMHH12:MI AM'));
  END LOOP;
  RETURN n;
END $$;
UPDATE "Shift" SET "name" = pg_temp.twelve("name") WHERE "name" ~ '^Timing [0-9]{2}:[0-9]{2} to ';
UPDATE "AttendanceRecord" SET "shiftSnapshot" = jsonb_set("shiftSnapshot", '{shiftName}', to_jsonb(pg_temp.twelve("shiftSnapshot"->>'shiftName'))) WHERE "shiftSnapshot"->>'shiftName' ~ '^Timing [0-9]{2}:[0-9]{2} to ';
