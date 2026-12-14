#!/bin/bash
# Restores a backup made by backup.sh into a FRESH, EMPTY installation.
# `./crm restore <file>` takes care of wiping the old data first.
set -euo pipefail
export PGUSER=supabase_admin PGOPTIONS='-c client_min_messages=warning'
file="$1"
[ -f "$file" ] || { echo "[restore] file not found: $file"; exit 1; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
tar -C "$work" -xzf "$file"

if [ "$(psql -X -qAt -c "SELECT to_regclass('public.accounts') IS NOT NULL")" = "t" ]; then
  echo "[restore] This database already has CRM tables. Restore only into an empty install."
  exit 1
fi

echo "[restore] extensions + schema"
psql -X -v ON_ERROR_STOP=1 -q -f "$work/extensions.sql"
# The fresh install already has the public schema; pg_dump still emits
# CREATE SCHEMA for it.
sed -E 's/^CREATE SCHEMA ([^ ;]+);$/CREATE SCHEMA IF NOT EXISTS \1;/' "$work/schema.sql" \
  | psql -X -v ON_ERROR_STOP=1 -q --single-transaction -f - >/dev/null

echo "[restore] data"
{
  echo "SET session_replication_role = replica;"
  cat "$work/data.sql"
} | psql -X -v ON_ERROR_STOP=1 -q --single-transaction -f - >/dev/null

if [ -f "$work/storage.tar.gz" ] && [ -d /storage ]; then
  echo "[restore] files"
  tar -C /storage -xzf "$work/storage.tar.gz"
fi

psql -X -qAt -c "NOTIFY pgrst, 'reload schema'" >/dev/null
echo "[restore] done"
