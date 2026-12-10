#!/bin/sh
# Daily database backups, run by the "backup" service in docker-compose.yml.
#
# Once an hour it checks the newest dump in /backups; when it's older than
# BACKUP_EVERY_HOURS (default 24), or there is none, it dumps the database
# again. So a computer that's off at night still gets a backup soon after
# it's turned on. The newest BACKUP_KEEP dumps (default 7) are kept.
#
# Restore one (this replaces the current data):
#   docker compose exec -T db pg_restore -U rag -d rag --clean --if-exists < backups/rag-<date>.dump
set -eu

EVERY_HOURS="${BACKUP_EVERY_HOURS:-24}"
KEEP="${BACKUP_KEEP:-7}"
DIR=/backups

newest_age_minutes() {
  newest=$(ls -1t "$DIR"/rag-*.dump 2>/dev/null | head -n 1 || true)
  [ -n "$newest" ] || { echo 999999; return; }
  echo $(( ($(date +%s) - $(stat -c %Y "$newest")) / 60 ))
}

backup() {
  name="rag-$(date +%Y-%m-%d_%H%M).dump"
  # Written under a temporary name, so a dump cut off halfway never
  # counts as the newest backup.
  if pg_dump -h db -U rag -d rag -Fc -f "$DIR/.partial.dump"; then
    mv "$DIR/.partial.dump" "$DIR/$name"
    echo "$(date -Iseconds) Backed up to backups/$name ($(du -h "$DIR/$name" | cut -f1))."
    ls -1t "$DIR"/rag-*.dump | tail -n +"$((KEEP + 1))" | while read -r old; do
      rm -f "$old" && echo "$(date -Iseconds) Removed old backup $(basename "$old")."
    done
  else
    rm -f "$DIR/.partial.dump"
    echo "$(date -Iseconds) Backup failed; trying again in an hour." >&2
  fi
}

mkdir -p "$DIR"
echo "$(date -Iseconds) Backups every ${EVERY_HOURS}h into backups/, keeping the newest ${KEEP}."
while true; do
  if [ "$(newest_age_minutes)" -ge $((EVERY_HOURS * 60 - 30)) ]; then backup; fi
  sleep 3600
done
