# Backup and recovery guide

Run all commands from `/opt/msms`.

## What happens automatically

- **Every day** after 10:00 PM an encrypted backup of the whole database is made. It includes photographs, the logo, settings and logs.
- **Every Sunday** a second one is made and actually restored into a scratch database, to prove it works.
- Older files are removed: 30 daily, 26 weekly and 50 manual are kept. All of this can be changed in Settings.
- If a backup fails, both Super Administrators are notified.

If the server is off at 10:00 PM, that day's backup is only made if it is started again before midnight. Leave the server on.

Files are in `/opt/msms/backups`. They cannot be opened without `BACKUP_ENCRYPTION_KEY` from `.env`. **Keep a copy of that key, and of `.env` and `certs/`, away from the server.** Backups do not contain them.

## External drive

1. Mount the drive, for example at `/mnt/msms-backup`, and add it to `/etc/fstab` with the `nofail` option.
2. Create the marker file: `sudo touch /mnt/msms-backup/.msms-external`, then `sudo chown -R 1000:1000 /mnt/msms-backup`. The marker stops backups going to an empty folder when the drive is unplugged.
3. Set `EXTERNAL_BACKUP_PATH=/mnt/msms-backup` in `.env` and run `sudo docker compose up -d`.

New backups are then copied to the drive as well. Use two drives and keep one away from the school. After reconnecting a drive, restart with `sudo docker compose restart backend`.

## Restore on the website

Backup and restore > Restore. It needs your password and code, a reason and the word RESTORE. The current data is saved first. Everything recorded after the backup is replaced, and everyone is signed out. If anything goes wrong during the restore, the current data stays as it was.

## Restore on the server

```bash
sudo docker compose stop backend
sudo ls backups
sudo ./deploy/msms restore --file msms-daily-20260201T170000Z-ab12.msmsbak
sudo docker compose up -d
```

The last command also updates a backup made by an older version.

## New computer after total loss

Install as in the installation guide, but put the saved `.env` and `certs/` in place **before** running `setup.sh`. Start the system, copy the backup into `backups/`, run `sudo chown 1000:1000 backups/*`, then restore as above. Registered phones keep working if the name is the same.

## Other failures

| Problem | What to do |
|---|---|
| **Power failure** | Everything starts by itself. Check the server clock on the dashboard, and that yesterday's attendance is complete. Staff submit corrections for the hours without power |
| **Server restart** | Nothing to do. Check `sudo docker compose ps` |
| **Network failure** | The server is fine; staff cannot reach it. Repair the Wi-Fi or router, then use corrections for missed check-ins. Never open the system to the internet as a workaround |
| **Website shows an error** | `sudo docker compose logs --tail 100 backend web`, then `sudo docker compose restart` |
| **Locked out by a network change** | `sudo ./deploy/msms allow-network --cidr 192.168.10.0/24 --label "Staff"` |
| **Both administrators cannot sign in** | `sudo ./deploy/msms recover-account --id MES-0001`. This gives a new password and removes the device and authenticator. Then approve the device with `approve-device` |
| **Wrong clock** | `sudo timedatectl set-ntp false`, `sudo timedatectl set-time "2026-02-02 09:00:00"`, turn it back on, then correct affected attendance |
| **Certificate expired** | See step 6 of the installation guide |

`sudo ./deploy/msms` lists all server commands. Every one of them is written to the audit log.
