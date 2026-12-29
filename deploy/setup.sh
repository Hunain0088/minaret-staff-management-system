#!/usr/bin/env bash
# First-time setup: writes .env with random secrets and creates the HTTPS certificate. Never overwrites existing secrets.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
ask() { local v; read -r -p "$1 [$2]: " v; echo "${v:-$2}"; }
if [ -f .env ]; then echo ".env already exists; keeping it."; else
  ip_guess=$(hostname -I 2>/dev/null | awk '{print $1}')
  host=${SERVER_HOSTNAME:-$(ask "Name staff will type in the browser" staff.minaret.internal)}
  addr=${SERVER_ADDRESS:-$(ask "Fixed address of this server" "${ip_guess:-192.168.10.10}")}
  nets=${INITIAL_AUTHORIZED_NETWORKS:-$(ask "School networks that may use the system, comma separated" "${addr%.*}.0/24")}
  ntp=${NTP_SERVER-$(ask "Time server on the school network, or none" none)}; [ "$ntp" = none ] && ntp=
  cat > .env <<EOF
SERVER_HOSTNAME=$host
SERVER_ADDRESS=$addr
INITIAL_AUTHORIZED_NETWORKS=$nets
NTP_SERVER=$ntp
EXTERNAL_BACKUP_PATH=${EXTERNAL_BACKUP_PATH:-./external}
DB_OWNER_PASSWORD=$(openssl rand -hex 24)
DB_APP_PASSWORD=$(openssl rand -hex 24)
APP_ENCRYPTION_KEY=$(openssl rand -base64 32)
BACKUP_ENCRYPTION_KEY=$(openssl rand -base64 32)
EOF
  echo "Created .env."
fi
mkdir -p backups external
# The application runs as user 1000 inside its container.
chown 1000:1000 backups 2>/dev/null || echo "Note: run 'sudo chown 1000:1000 backups' so that backups can be written."
chmod 700 backups
./deploy/make-certs.sh
echo
echo "IMPORTANT: copy BACKUP_ENCRYPTION_KEY from .env to a safe place outside this server. Backups cannot be opened without it."
echo "Next: docker compose up -d --build"
