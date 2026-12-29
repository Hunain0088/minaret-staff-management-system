# Running in the cloud for free

One container on Render (free plan) serves the website and the API. The data is in PostgreSQL on Neon (free plan). Both plans need no payment card. The version for a server inside the school (Windows or Docker) works as before; `DEPLOYMENT` decides which rules apply.

## What is different from the school server

| | School server | Cloud |
|---|---|---|
| Opening the portal | Only from authorized networks | From anywhere, with password, approved device and its key |
| Check-in and check-out | Same networks | Only from the school's public internet address, registered under IP & Network. Closed until one is registered |
| Device check | Key, MAC address, approval | Key and approval. No server on the internet can see a MAC address |
| Passwords | Super Administrators can look up a copy | Never stored readable. Only a new one can be set |
| Backups | Files on the server | Encrypted copy fetched every night into a private repository, and download by hand |

## Setting it up

1. **Neon:** create a project (PostgreSQL 17 or 18, region Singapore). Set the compute size to 0.25 CU at most. Copy the connection string of the owner.
2. **Render:** New > Blueprint > this repository. Fill in `DATABASE_ADMIN_URL` (the string from Neon), `FIRST_ADMIN_ID` (for example MES-0001) and `FIRST_ADMIN_NAME`. All keys are random and made by Render.
3. When the service is live, open Environment in Render and read `FIRST_ADMIN_PASSWORD`. Sign in, set up the authenticator, then change the password on the profile page. The first device needs no approval; every later one does.
4. **Copy `BACKUP_ENCRYPTION_KEY` and `APP_ENCRYPTION_KEY` to a safe place outside Render.** Without the first no backup can be opened.
5. At the school, on the school Wi-Fi: IP & Network > "Use this address for the school" > Save.
6. **Nightly backup:** create a second, private repository. Put `deploy/cloud/nightly-backup.yml` there as `.github/workflows/nightly-backup.yml` and add the secrets `PORTAL_URL` and `BACKUP_PULL_KEY`. Run it once by hand to test.

At every start the program creates or updates the restricted role `msms_app`, applies new migrations and then runs with that role. The owner's connection is used only for migrations, backups and log retention.

## Restoring

Backup & restore > Upload a backup (from the private repository: Actions > a run > minaret-backup) > Test > Restore. A safety copy is made first and everyone is signed out. If the database itself is lost: create a new Neon project, change `DATABASE_ADMIN_URL`, sign in with the first password and upload the backup. The same `BACKUP_ENCRYPTION_KEY` must be set.

## A Super Administrator lost phone or authenticator

The other Super Administrator can approve a new device. If nobody can: in Render set `RECOVER_ADMIN` to the ID, a space and a new password of at least 16 characters, for example `MES-0001 ...`. After the restart sign in with it and set up the authenticator again. Then remove the setting. It works once for each value.

## Updating

Push to `main`. Render builds and starts the new version by itself; data and sessions stay. The old version runs until the new one answers.

## Limits of the free plans

Read them again now and then, because providers change them.

- Render stops the service after 15 minutes without a visitor. The next visit waits about a minute. Attendance is never lost by this, but the first person in the morning waits.
- 750 running hours, 5 GB traffic and 500 build minutes a month on Render. When they are used up, the service stops until the next month.
- Neon: 1 GB of data, 100 compute hours a month (about 400 hours awake at 0.25 CU), 6 hours of history. When the hours are used up, the database stops until the next month.
- 0.1 CPU: signing in with a password takes about a second for one person, longer when many do it at once. Registered phones open without a password.
- Work by the clock (closing attendance days, reminders to check out) runs when the service is awake, and catches up on everything missed at the next start. A reminder can therefore come late.
- No promise of uptime. For daily use by a whole school a small paid plan, or the server inside the school, is more dependable.
- Most home and school connections change their public address. Attendance then stops until the new one is saved. A fixed address from the internet company solves this. Some companies share one address among many customers; then people outside the school may have it too, and only the registered phone protects attendance.
