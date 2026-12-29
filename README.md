# Minaret Staff Management System (MSMS)

Staff management and attendance for Minaret Education System. It runs either on one server inside the school, without internet, or in the cloud on free plans.

**Secure Identity. Verified Device. Authorized Network. Accurate Attendance.**

## Start here

| You want to | Read |
|---|---|
| Install it on the school server | [docs/INSTALLATION.md](docs/INSTALLATION.md) |
| Run it on one Windows computer | [docs/WINDOWS.md](docs/WINDOWS.md) |
| Run it in the cloud | [docs/CLOUD.md](docs/CLOUD.md) |
| Run it day to day | [docs/ADMINISTRATOR-GUIDE.md](docs/ADMINISTRATOR-GUIDE.md) |
| Explain it to staff | [docs/EMPLOYEE-GUIDE.md](docs/EMPLOYEE-GUIDE.md) |
| Recover from a failure | [docs/BACKUP-AND-RECOVERY.md](docs/BACKUP-AND-RECOVERY.md) |
| Configure the network and understand the risks | [docs/SECURITY.md](docs/SECURITY.md) |
| Change the code | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/API.md](docs/API.md), [docs/DATABASE.md](docs/DATABASE.md) |
| See what is tested and what is still open | [docs/TESTING.md](docs/TESTING.md) |

## Quick install (Ubuntu Server 24.04)

```bash
./deploy/setup.sh                       # asks for name, address and networks; creates secrets and certificate
docker compose up -d --build            # needs internet this one time
sudo ./deploy/msms create-super-admin --id MES-0001 --name "Full Name"
```

## Layout

```
backend/    Node.js, Express, Prisma, PostgreSQL. src/modules has one file per API area
frontend/   React, TypeScript, Tailwind. nginx/ holds the web server configuration
windows/    Start, stop and setup files for running on one Windows computer
deploy/     Setup, certificates, firewall, server commands, nightly cloud backup
Dockerfile, railway.json  Cloud version, one container
docs/       Guides
```

## Development

Needs Node.js 22 and a PostgreSQL 16 or 17 server for which you have a superuser.

```bash
cd backend && npm ci && npx prisma generate
TEST_ADMIN_URL=postgresql://user:pass@127.0.0.1:5432/postgres npm test   # uses throwaway databases only
cd ../frontend && npm ci && npm run dev                                   # proxies /api to port 4000
```

For a local backend, copy the variable names from `docker-compose.yml` into `backend/.env`, with `APP_ORIGIN=http://localhost:5173`, `NODE_ENV=development`, `INITIAL_AUTHORIZED_NETWORKS=127.0.0.1/32,::1/128` and `BACKUP_DIR=./backups`. Then run `npm run migrate` and `npm run dev`.

No accounts, passwords or sample staff are included anywhere in this project.

The Minaret name and logo belong to Minaret Education System. No licence to use the code is given.
