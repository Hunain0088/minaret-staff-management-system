-- The Wi-Fi hardware address (MAC) and last network address of a registered device, as read by the server.
ALTER TABLE "Device" ADD COLUMN "macAddress" TEXT, ADD COLUMN "ipAddress" TEXT, ADD COLUMN "addressSetAt" TIMESTAMPTZ(3);
CREATE INDEX "Device_macAddress_idx" ON "Device"("macAddress");
