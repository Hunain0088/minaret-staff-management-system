#!/usr/bin/env bash
# Ubuntu firewall: web access from the school networks only, SSH from one administrator computer only.
# Usage: sudo ./deploy/firewall.sh 192.168.10.0/24[,192.168.20.0/24] 192.168.10.5
set -euo pipefail
nets=${1:?School networks, comma separated}; admin=${2:?Address of the computer used for server administration}
command -v ufw >/dev/null || { echo "Install ufw first: sudo apt install ufw"; exit 1; }
ufw default deny incoming; ufw default allow outgoing
ufw allow from "$admin" to any port 22 proto tcp comment 'MSMS admin SSH'
IFS=, read -ra list <<<"$nets"
for n in "${list[@]}"; do ufw allow from "$n" to any port 80,443 proto tcp comment 'MSMS web'; done
ufw --force enable; ufw status verbose
