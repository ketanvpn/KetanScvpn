#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/root/.openclaw/workspace/vpn-panel-mvp}"
DB_PATH="${DB_PATH:-$APP_DIR/data/panel.db}"
WINDOW_MIN="${WINDOW_MIN:-15}"
THRESHOLD_401="${THRESHOLD_401:-30}"
THRESHOLD_429="${THRESHOLD_429:-30}"
THRESHOLD_5XX="${THRESHOLD_5XX:-10}"
THRESHOLD_QUEUE_FAILED="${THRESHOLD_QUEUE_FAILED:-20}"
HEALTH_URL="${HEALTH_URL:-https://vpn.ketantech.my.id/health}"

health_ok=0
if curl -fsS --max-time 5 "$HEALTH_URL" >/dev/null 2>&1; then
  health_ok=1
fi

logs="$(journalctl -u vpn-panel-mvp.service --since "${WINDOW_MIN} min ago" --no-pager 2>/dev/null || true)"
count_401="$(printf '%s\n' "$logs" | grep -cE ' [0-9]{3} .* 401 ' || true)"
count_429="$(printf '%s\n' "$logs" | grep -cE ' [0-9]{3} .* 429 ' || true)"
count_5xx="$(printf '%s\n' "$logs" | grep -cE ' [0-9]{3} .* 5[0-9]{2} ' || true)"

queue_failed=0
if command -v sqlite3 >/dev/null 2>&1 && [ -f "$DB_PATH" ]; then
  queue_failed="$(sqlite3 "$DB_PATH" "SELECT COUNT(*) FROM billing_webhook_queue WHERE status='failed';" 2>/dev/null || echo 0)"
fi

status="ok"
if [ "$health_ok" -ne 1 ] || [ "$count_401" -gt "$THRESHOLD_401" ] || [ "$count_429" -gt "$THRESHOLD_429" ] || [ "$count_5xx" -gt "$THRESHOLD_5XX" ] || [ "$queue_failed" -gt "$THRESHOLD_QUEUE_FAILED" ]; then
  status="warn"
fi

echo "{\"status\":\"$status\",\"health_ok\":$health_ok,\"window_min\":$WINDOW_MIN,\"http_401\":$count_401,\"http_429\":$count_429,\"http_5xx\":$count_5xx,\"queue_failed\":$queue_failed}"

if [ "$status" = "warn" ]; then
  exit 2
fi
