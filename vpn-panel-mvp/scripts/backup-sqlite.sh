#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/root/.openclaw/workspace/vpn-panel-mvp}"
DB_PATH="${DB_PATH:-$APP_DIR/data/panel.db}"
BACKUP_DIR="${BACKUP_DIR:-$APP_DIR/data/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"

mkdir -p "$BACKUP_DIR"

if [ ! -f "$DB_PATH" ]; then
  echo "[ERROR] DB file not found: $DB_PATH" >&2
  exit 1
fi

TS="$(date +%Y%m%d-%H%M%S)"
BASENAME="app-${TS}.db"
OUT="$BACKUP_DIR/$BASENAME"

if command -v sqlite3 >/dev/null 2>&1; then
  sqlite3 "$DB_PATH" ".backup '$OUT'"
else
  cp -a "$DB_PATH" "$OUT"
fi

# integrity check on backup file
if command -v sqlite3 >/dev/null 2>&1; then
  INTEGRITY="$(sqlite3 "$OUT" 'PRAGMA integrity_check;' || true)"
  if [ "$INTEGRITY" != "ok" ]; then
    echo "[ERROR] Integrity check failed for backup $OUT: $INTEGRITY" >&2
    exit 2
  fi
fi

# retention cleanup
find "$BACKUP_DIR" -type f -name 'app-*.db' -mtime +"$RETENTION_DAYS" -print -delete

echo "[OK] Backup created: $OUT"
