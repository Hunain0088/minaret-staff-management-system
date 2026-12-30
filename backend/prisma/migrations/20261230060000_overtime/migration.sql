-- Minutes worked after the end of the shift. Counted from now on; earlier days stay at 0.
ALTER TABLE "AttendanceRecord" ADD COLUMN "overtimeMinutes" INTEGER NOT NULL DEFAULT 0;
