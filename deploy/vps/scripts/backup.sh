#!/bin/bash
# Nightly backup: CRM data (database) + uploaded files (storage).
# Writes backups/crm-YYYYmmdd-HHMMSS.tar.gz and deletes archives older
# than BACKUP_KEEP_DAYS. Copy that folder off the VPS regularly (see
# PANDUAN.md) — a backup that lives only on the same disk is not a backup.
set -euo pipefail
export PGUSER=supabase_admin
OUT=${BACKUP_DIR:-/backups}
KEEP=${BACKUP_KEEP_DAYS:-14}
stamp=$(date +%Y%m%d-%H%M%S)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$OUT"

echo "[backup] $(date '+%F %T') starting"

# Extensions the CRM schema relies on (pgvector, uuid-ossp, ...).
psql -X -v ON_ERROR_STOP=1 -qAt -c "
  SELECT format('CREATE EXTENSION IF NOT EXISTS %I WITH SCHEMA %I;', e.extname, n.nspname)
  FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname <> 'plpgsql'" > "$work/extensions.sql"

# CRM tables, functions, policies and grants.
pg_dump --schema-only --no-comments \
  --schema=public --schema=supabase_migrations \
  -f "$work/schema.sql"

# All rows: CRM data, user logins (auth) and file metadata (storage).
# The services' own migration bookkeeping is left out: a fresh stack
# recreates it.
pg_dump --data-only \
  --schema=public --schema=auth --schema=storage --schema=supabase_migrations \
  --exclude-table=auth.schema_migrations --exclude-table=storage.migrations \
  -f "$work/data.sql"

# Uploaded and received files.
if [ -d /storage ]; then
  tar -C /storage -czf "$work/storage.tar.gz" .
fi

printf 'created=%s\n' "$(date -Iseconds)" > "$work/BACKUP_INFO"
tar -C "$work" -czf "$OUT/crm-$stamp.tar.gz.part" .
mv "$OUT/crm-$stamp.tar.gz.part" "$OUT/crm-$stamp.tar.gz"
chmod 600 "$OUT/crm-$stamp.tar.gz"

find "$OUT" -maxdepth 1 -name 'crm-*.tar.gz' -mtime +"$KEEP" -print -delete | sed 's/^/[backup] removed old /'
echo "[backup] $(date '+%F %T') done: crm-$stamp.tar.gz ($(du -h "$OUT/crm-$stamp.tar.gz" | cut -f1))"
