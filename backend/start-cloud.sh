#!/bin/sh
# The host mounts lasting storage as root. Hand its backup folder to the ordinary user, then go on without root rights.
set -e
if [ "$(id -u)" = 0 ]; then
  if [ -n "$RAILWAY_VOLUME_MOUNT_PATH" ]; then mkdir -p "$RAILWAY_VOLUME_MOUNT_PATH/backups"; chown -R node:node "$RAILWAY_VOLUME_MOUNT_PATH/backups"; fi
  exec su-exec node "$@"
fi
exec "$@"
