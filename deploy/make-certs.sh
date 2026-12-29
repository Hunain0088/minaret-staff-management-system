#!/usr/bin/env bash
# Creates the school's own certificate authority (once) and a server certificate (each run renews it).
# The authority is limited to this one hostname and address, so trusting it on a phone cannot affect other websites.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
val() { grep -E "^$1=" .env | head -1 | cut -d= -f2- | sed 's/[[:space:]]*#.*//;s/[[:space:]]*$//'; }
host=$(val SERVER_HOSTNAME); addr=$(val SERVER_ADDRESS)
mkdir -p certs; cd certs
if [ ! -f ca.key ]; then
  if [ -f ca.crt ]; then echo "certs/ca.key is stored elsewhere. Put it back in certs/ to renew the certificate."; exit 1; fi
  constraint="permitted;DNS:$host"; [ -n "$addr" ] && constraint="$constraint,permitted;IP:$addr/255.255.255.255"
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout ca.key -out ca.crt -days 3650 -sha256 -subj "/O=Minaret Education System/CN=Minaret Staff System CA" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" -addext "keyUsage=critical,keyCertSign,cRLSign" -addext "nameConstraints=critical,$constraint"
fi
san="DNS:$host"; [ -n "$addr" ] && san="$san,IP:$addr"
openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout server.key -out server.csr -subj "/CN=$host" 2>/dev/null
# 820 days: Apple devices refuse longer server certificates.
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out server.crt -days 820 -sha256 \
  -extfile <(printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=%s\n' "$san") 2>/dev/null
rm -f server.csr
openssl verify -CAfile ca.crt server.crt
chmod 644 ca.crt server.crt
echo "Server certificate for $host ($addr) valid until: $(openssl x509 -in server.crt -noout -enddate | cut -d= -f2)"
echo "Fingerprint to compare on phones (SHA-256):"; openssl x509 -in ca.crt -noout -fingerprint -sha256 | cut -d= -f2
