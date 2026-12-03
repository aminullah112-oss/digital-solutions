#!/usr/bin/env bash
# Recreate the local test database: shim + all migrations + seed. Usage: DATABASE_URL=... reset-db.sh
set -euo pipefail
DB_URL="${TEST_DATABASE_URL:-postgres://postgres:postgres@localhost:5432/vaani_test}"
ADMIN_URL="${DB_URL%/*}/postgres"
DB_NAME="${DB_URL##*/}"
DIR="$(cd "$(dirname "$0")/.." && pwd)"
psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -q -c "drop database if exists \"$DB_NAME\" with (force)" -c "create database \"$DB_NAME\""
psql "$DB_URL" -v ON_ERROR_STOP=1 -q -f "$DIR/tests/supabase_shim.sql"
for f in "$DIR"/migrations/*.sql; do psql "$DB_URL" -v ON_ERROR_STOP=1 -q -f "$f"; done
echo "reset $DB_NAME ok"
