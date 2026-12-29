#!/bin/sh
# Runs once, when the database is first created. The application itself uses this restricted role.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -v pw="$DB_APP_PASSWORD" <<'SQL'
CREATE ROLE msms_app LOGIN PASSWORD :'pw' NOSUPERUSER NOCREATEDB NOCREATEROLE;
REVOKE ALL ON DATABASE msms FROM PUBLIC;
GRANT CONNECT ON DATABASE msms TO msms_app;
SQL
