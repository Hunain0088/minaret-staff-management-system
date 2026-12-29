# Installation guide

Selected system: **Ubuntu Server 24.04 LTS** on a dedicated computer.

Do not run the live system with Docker Desktop on Windows or macOS. It replaces the visitor's address, so the network check cannot work.

## 1. Before you start

| Needed | Notes |
|---|---|
| Computer | 4 GB memory, 2 processor cores, 100 GB SSD or more, wired to the network. Suggested, not load-tested |
| UPS | Lets the server shut down cleanly in a power cut |
| Fixed address | For example 192.168.10.10. Set it on the server or reserve it on the router |
| Staff network range | For example 192.168.10.0/24. Keep student and guest Wi-Fi on a different range |
| Name | For example `staff.minaret.internal`. **Choose once.** Devices are registered to this name; changing it means registering every device again |
| Router access | To add a local DNS name |

Avoid names ending in `.local`, including the example in the original brief. Phones treat `.local` as a special case and often cannot find the server.

## 2. Prepare the server

```bash
sudo timedatectl set-timezone Asia/Karachi
sudo apt update && sudo apt upgrade -y
sudo apt install -y docker.io docker-compose-v2 ufw chrony openssl unzip
sudo systemctl enable --now docker chrony
```

Set a clock source. If the router offers a time service, add `server 192.168.10.1 iburst` to `/etc/chrony/chrony.conf` and run `sudo systemctl restart chrony`. Check with `chronyc tracking`. Without any time source, compare the clock with a phone every week.

## 3. Install

```bash
sudo mkdir -p /opt/msms && sudo unzip msms.zip -d /opt && cd /opt/msms
sudo ./deploy/setup.sh
sudo docker compose up -d --build
sudo docker compose ps          # db, backend and web should be "healthy"
```

The build downloads its parts from the internet once. After that the system runs without internet.

**Now copy `BACKUP_ENCRYPTION_KEY` from `/opt/msms/.env` to a safe place away from this server.** Without it no backup can ever be opened.

## 4. Firewall

```bash
sudo ./deploy/firewall.sh 192.168.10.0/24 192.168.10.5
```

The first value is the staff network. The second is the one computer allowed to manage the server by SSH. On the router, do **not** forward any port to this server.

## 5. Local name

On the router or the school's DNS server, add `staff.minaret.internal` pointing to `192.168.10.10`. Test from a phone on staff Wi-Fi: `http://staff.minaret.internal` should reach the server (a certificate warning is expected until step 6).

If an Android phone cannot find the name, turn off **Settings > Network > Private DNS** for that phone, or use a router that answers it.

## 6. Trust the certificate on each device

Device registration works only over trusted HTTPS. The certificate authority made by the setup script is limited to this one name and address, so installing it cannot affect other websites.

On each device, open `http://staff.minaret.internal/msms-ca.crt`. Compare the SHA-256 fingerprint with the one printed by the setup script. To print it again: `sudo openssl x509 -in certs/ca.crt -noout -fingerprint -sha256`.

- **Android:** Settings > Security > More security settings > Install a certificate > CA certificate. Choose the file. Use Chrome.
- **iPhone, iPad:** Allow the download in Safari. Settings > General > VPN & Device Management > install the profile. Then Settings > General > About > Certificate Trust Settings > turn it on. iCloud Keychain must be on for passkeys.
- **Windows:** Open the file > Install Certificate > Local Machine > place in **Trusted Root Certification Authorities**.
- **macOS:** Open the file in Keychain Access > double-click it > Trust > Always Trust.

Menu names vary by manufacturer and version. Use a screen lock on every phone.

Move `certs/ca.key` to an offline USB drive afterwards. The server certificate lasts 820 days: put the key back, run `sudo ./deploy/make-certs.sh` and `sudo docker compose restart web`. Phones do not need anything new.

## 7. Create the two Super Administrators

```bash
sudo ./deploy/msms create-super-admin --id MES-0001 --name "First Person"
sudo ./deploy/msms create-super-admin --id MES-0002 --name "Second Person"
```

Each command prints a password once. The first person signs in and requests device approval. A code appears on the device. Approve it on the server:

```bash
sudo ./deploy/msms approve-device --id MES-0001 --code ABC234
```

The first administrator finishes setup with an authenticator app (any app that supports 6-digit codes works offline), then approves the second administrator on the website.

## 8. Before live use

- [ ] Check the logo and colours. The official logo is included; a newer one can be uploaded in Settings
- [ ] Add departments, designations and shifts, and assign the shifts
- [ ] Set yearly leave days (Leave > Leave by department). They start at zero
- [ ] Enter the holiday calendar
- [ ] Have the school approve the five policies (Settings > Policies)
- [ ] Connect the external backup drive and create a backup ([guide](BACKUP-AND-RECOVERY.md))
- [ ] Complete the manual checklist in [TESTING.md](TESTING.md) with real phones

## Updating

Create a backup, replace the project files (keep `.env`, `certs` and `backups`), then run `sudo docker compose up -d --build`. Database changes are applied automatically.
