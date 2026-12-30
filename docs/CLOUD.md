# Running in the cloud for free

One container on Railway serves the website and the API. The data is in PostgreSQL on Neon. Both have a free plan that needs no payment card (checked in December 2026). The version for a server inside the school (Windows or Docker) works as before; `DEPLOYMENT` decides which rules apply.

## What is different from the school server

| | School server | Cloud |
|---|---|---|
| Opening the portal | Only from authorized networks | From anywhere, with password, approved device and its key |
| Check-in and check-out | Same networks | Only from the school's public internet address, registered under IP & Network. Closed until one is registered |
| Device check | Key, MAC address, approval | Key and approval (two devices for a Super Administrator, one for everybody else). No server on the internet can see a MAC address |
| Passwords | Super Administrators can look up a copy | Off by default: nothing readable is stored. A Super Administrator can switch on an encrypted copy (System Settings > Security); switching it off erases all copies. Only a new one can be set |
| Open pages | Read their data every 8 to 30 seconds | The same, but only when something changed (`lib/pulse.ts`), and the jobs run once an hour while nobody uses the portal, so that the database can sleep |
| Backups | Files on the server | Made by itself every 24 hours, encrypted, on lasting storage of the website's host, apart from the database. Download by hand for a copy of your own |

## Setting it up

1. **Neon:** create a project (PostgreSQL 17 or 18, region Singapore). Set the compute size to 0.25 CU at most. Copy the connection string of the owner.
2. **Railway:** new empty project > empty service > region Singapore > generate a domain. Under Variables > Raw Editor set `DEPLOYMENT=cloud`, `PORT=10000`, `CLIENT_IP_HEADER=x-real-ip`, `FIRST_ADMIN_ID` (for example MES-0001), `FIRST_ADMIN_NAME`, `FIRST_ADMIN_PASSWORD` (at least 16 characters), `APP_ENCRYPTION_KEY`, `BACKUP_ENCRYPTION_KEY`, `BACKUP_PULL_KEY` (three different random values) and `DATABASE_ADMIN_URL` (the string from Neon). Then connect this repository and deploy; `railway.json` holds the rest. Leave CDN caching off, or the visitor's address may be wrong.
3. When the service is live, sign in with `FIRST_ADMIN_PASSWORD`, set up the authenticator, then change the password on the profile page. The first device needs no approval; every later one does.
4. **Copy `BACKUP_ENCRYPTION_KEY` and `APP_ENCRYPTION_KEY` to a safe place outside Railway.** Without the first no backup can be opened.
5. At the school, on the school Wi-Fi: IP & Network > "Use this address for the school" > Save.
6. **Daily backup:** in Railway add a volume to the service with the mount path `/data`. After the next start the portal makes an encrypted backup there every 24 hours, and a missed one as soon as it is awake. It tests one fully every week and removes old ones. Nothing else has to be set.
7. **A third place (optional, needed on a host without a volume):** create a second, private repository. Put `deploy/cloud/nightly-backup.yml` there as `.github/workflows/nightly-backup.yml` and add the secrets `PORTAL_URL` and `BACKUP_PULL_KEY`. Run it once by hand to test.

At every start the program creates or updates the restricted role `msms_app`, applies new migrations and then runs with that role. The owner's connection is used only for migrations, backups and log retention.

## Restoring

Backup & restore > choose a backup in the list, or Upload one you downloaded > Test > Restore. A safety copy is made first and everyone is signed out. If the database itself is lost: create a new Neon project, change `DATABASE_ADMIN_URL`, sign in with the first password and upload the backup. The same `BACKUP_ENCRYPTION_KEY` must be set.

## A Super Administrator lost phone or authenticator

To close the Developer account: in Railway, under Variables, set `REMOVE_DEVELOPER` to its ID, for example `DEV-0001`. After the restart take the variable out again.

The other Super Administrator can approve a new device. If nobody can: in Railway, under Variables, set `RECOVER_ADMIN` to the ID, a space and a new password of at least 16 characters, for example `MES-0001 ...`. After the restart sign in with it and set up the authenticator again. Then remove the setting. It works once for each value.

## Updating

Push to `main`. Railway builds and starts the new version by itself; data and sessions stay. The old version runs until the new one answers.

## Limits of the free plans

Read them again now and then, because providers change them.

- Railway: 30 days of trial, then choose the **Free** plan (not Hobby, which costs money). Until it is chosen the website is stopped.
- Free plan: $5 of use a month. When it is used up, the website stops until the next month; nothing is charged. It sleeps after 5 to 10 idle minutes, the first visit then waits. Railway chooses the region.
- Neon: 1 GB of data, 100 compute hours a month (about 400 hours awake at 0.25 CU), 6 hours of history. When the hours are used up, the database stops until the next month.
- Little computing power: signing in with a password takes about a second for one person, longer when many do it at once. Registered phones open without a password.
- Work by the clock (closing attendance days, reminders to check out) runs when the service is awake, and catches up on everything missed at the next start. A reminder can therefore come late.
- No promise of uptime. For daily use by a whole school a small paid plan, or the server inside the school, is more dependable.
- Most home and school connections change their public address. Attendance then stops until the new one is saved. A fixed address from the internet company solves this. Some companies share one address among many customers; then people outside the school may have it too, and only the registered phone protects attendance.

## Render instead

`render.yaml` still works on Render (New > Blueprint), with `CLIENT_IP_HEADER=cf-connecting-ip`. In December 2026 Render asked for a payment card even for its free plan.
