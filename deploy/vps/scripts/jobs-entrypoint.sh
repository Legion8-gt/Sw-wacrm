#!/bin/bash
# Runs in the crm-jobs container (same image as the database, so psql and
# pg_dump match the server version exactly). A tiny scheduler: every
# minute it pings the app's cron endpoints, polls YouTube/TikTok every
# POLL_EVERY_MINUTES, and makes the nightly backup at BACKUP_HOUR:00.
# Everything it does shows up in `./crm logs jobs`.
set -uo pipefail

POLL=${POLL_EVERY_MINUTES:-3}
HOUR=${BACKUP_HOUR:-2}
(( POLL >= 1 )) || POLL=3

# Run a job in the background unless the previous run is still going.
run() {
  local name="$1"; shift
  mkdir "/tmp/lock.$name" 2>/dev/null || return 0
  ( "$@"; rmdir "/tmp/lock.$name" ) &
}

trap 'echo "[jobs] stopping"; exit 0' TERM INT

echo "[jobs] started (TZ=${TZ:-UTC}, backup daily at ${HOUR}:00, comments poll every ${POLL} min)"
last=""
while true; do
  stamp=$(date +%Y%m%d%H%M)
  if [ "$stamp" != "$last" ]; then
    last=$stamp
    m=$((10#$(date +%M))); h=$((10#$(date +%H)))
    run automations bash /scripts/ping.sh /api/automations/cron
    run flows bash /scripts/ping.sh /api/flows/cron
    (( m % POLL == 0 )) && run poll bash /scripts/ping.sh /api/channels/poll
    (( m == 0 && h == HOUR )) && run backup bash /scripts/backup.sh
  fi
  s=$((10#$(date +%S)))
  sleep $(( s < 59 ? 60 - s : 1 )) &
  wait $!
done
