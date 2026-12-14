#!/bin/bash
# Calls one of the app's cron endpoints with the shared secret and logs
# anything other than HTTP 200. Usage: ping.sh /api/automations/cron
path="$1"
if [ -z "${AUTOMATION_CRON_SECRET:-}" ]; then
  echo "[cron] $(date '+%F %T') AUTOMATION_CRON_SECRET is empty, skipping $path"
  exit 0
fi
out=$(mktemp)
code=$(curl -s -o "$out" -w '%{http_code}' -m 110 \
  -H "x-cron-secret: ${AUTOMATION_CRON_SECRET}" "${APP_URL:-http://app:3000}${path}") || code=000
if [ "$code" != "200" ]; then
  echo "[cron] $(date '+%F %T') $path -> HTTP $code $(head -c 300 "$out")"
fi
rm -f "$out"
