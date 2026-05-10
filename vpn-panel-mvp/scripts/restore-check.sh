#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "Usage: $0 /path/to/backup.db [original.db]" >&2
  exit 1
fi

BACKUP_FILE="$1"
ORIGINAL_DB="${2:-/root/.openclaw/workspace/vpn-panel-mvp/data/panel.db}"

if [ ! -f "$BACKUP_FILE" ]; then
  echo "[ERROR] Backup file not found: $BACKUP_FILE" >&2
  exit 1
fi

if ! command -v sqlite3 >/dev/null 2>&1; then
  echo "[ERROR] sqlite3 is required for restore check" >&2
  exit 1
fi

TMP_RESTORE="$(mktemp /tmp/vpn-panel-restorecheck-XXXXXX.db)"
cleanup() {
  rm -f "$TMP_RESTORE"
}
trap cleanup EXIT

cp -a "$BACKUP_FILE" "$TMP_RESTORE"

INTEGRITY="$(sqlite3 "$TMP_RESTORE" 'PRAGMA integrity_check;' || true)"
if [ "$INTEGRITY" != "ok" ]; then
  echo "[ERROR] Integrity check failed on backup: $INTEGRITY" >&2
  exit 2
fi

TABLES_BACKUP="$(sqlite3 "$TMP_RESTORE" "SELECT group_concat(name, ',') FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;")"

if [ -f "$ORIGINAL_DB" ]; then
  TABLES_ORIG="$(sqlite3 "$ORIGINAL_DB" "SELECT group_concat(name, ',') FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;")"
  if [ "$TABLES_BACKUP" != "$TABLES_ORIG" ]; then
    echo "[WARN] Table set differs from original DB"
    echo "  backup : ${TABLES_BACKUP:-<none>}"
    echo "  current: ${TABLES_ORIG:-<none>}"
  fi
fi

COUNT_ROWS="$(sqlite3 "$TMP_RESTORE" "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%';")"

echo "[OK] Restore-check passed"
echo "  backup_file: $BACKUP_FILE"
echo "  tables: $COUNT_ROWS"
echo "  table_names: ${TABLES_BACKUP:-<none>}"
