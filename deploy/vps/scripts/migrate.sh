#!/bin/bash
# Applies supabase/migrations/*.sql that haven't run yet, in filename
# order, each in its own transaction. Applied files are recorded in
# supabase_migrations.schema_migrations (the same table the Supabase CLI
# uses), so running this again only applies new files.
#
#   ./crm migrate              apply pending migrations
#   ./crm migrate --status     list applied / pending, change nothing
#   ./crm migrate --baseline   mark every file as applied WITHOUT running
#                              it (only for a database that already has
#                              the schema, e.g. after a restore)
set -euo pipefail
export PGUSER=postgres PGOPTIONS='-c client_min_messages=warning'
DIR=${MIGRATIONS_DIR:-/migrations}
mode=${1:-apply}

psql_q() { psql -X -v ON_ERROR_STOP=1 -qAt "$@"; }

for i in $(seq 1 30); do
  pg_isready -q && break
  echo "[migrate] waiting for the database..."; sleep 2
done

psql_q <<'SQL'
CREATE SCHEMA IF NOT EXISTS supabase_migrations;
CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
  version text PRIMARY KEY,
  statements text[],
  name text
);
SQL

applied=$(psql_q -c "SELECT version FROM supabase_migrations.schema_migrations")
is_applied() { grep -qxF "$1" <<<"$applied"; }

# Refuse to replay everything onto a database that already has the CRM
# schema but no record of it (would fail half-way, or worse, not fail).
if [ -z "$applied" ] && [ "$mode" = "apply" ] && \
   [ "$(psql_q -c "SELECT to_regclass('public.accounts') IS NOT NULL")" = "t" ]; then
  echo "[migrate] The database already contains CRM tables but no migration history."
  echo "          If the schema is complete, run: ./crm migrate --baseline"
  exit 1
fi

count=0
for file in "$DIR"/*.sql; do
  base=$(basename "$file" .sql)
  version=${base%%_*}
  name=${base#*_}
  if is_applied "$version"; then
    [ "$mode" = "--status" ] && echo "  applied  $base"
    continue
  fi
  case "$mode" in
    --status)
      echo "  PENDING  $base" ;;
    --baseline)
      psql_q -v v="$version" -v n="$name" \
        -c "INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES (:'v', :'n') ON CONFLICT DO NOTHING"
      count=$((count + 1)) ;;
    apply)
      echo "[migrate] applying $base"
      {
        cat "$file"
        printf '\n;\nINSERT INTO supabase_migrations.schema_migrations (version, name) VALUES (%s, %s);\n' \
          "'$version'" "'${name//\'/\'\'}'"
      } | psql -X -v ON_ERROR_STOP=1 -q --single-transaction -f - >/dev/null
      count=$((count + 1)) ;;
    *)
      echo "unknown option: $mode"; exit 2 ;;
  esac
done

if [ "$mode" = "apply" ] && [ "$count" -gt 0 ]; then
  # Tell PostgREST to pick up new tables/functions right away.
  psql_q -c "NOTIFY pgrst, 'reload schema'"
fi
case "$mode" in
  apply) echo "[migrate] done: $count new migration(s) applied" ;;
  --baseline) echo "[migrate] marked $count migration(s) as applied" ;;
esac
