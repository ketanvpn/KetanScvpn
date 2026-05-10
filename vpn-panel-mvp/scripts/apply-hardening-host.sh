#!/usr/bin/env bash
set -euo pipefail

# Run on target host (with sudo privileges)
# Usage:
#   sudo bash scripts/apply-hardening-host.sh vpn.example.com

DOMAIN="${1:-vpn.example.com}"
APP_DIR="/root/.openclaw/workspace/vpn-panel-mvp"
ENV_FILE="$APP_DIR/.env"
NGINX_AVAIL="/etc/nginx/sites-available/vpn-panel-mvp"
NGINX_ENABLED="/etc/nginx/sites-enabled/vpn-panel-mvp"

if ! command -v nginx >/dev/null 2>&1; then
  echo "[ERROR] nginx not installed" >&2
  exit 1
fi

if ! command -v ufw >/dev/null 2>&1; then
  echo "[WARN] ufw not installed, skipping firewall section"
  SKIP_UFW=1
else
  SKIP_UFW=0
fi

if [ ! -f "$ENV_FILE" ]; then
  echo "[ERROR] .env not found: $ENV_FILE" >&2
  exit 1
fi

# Ensure localhost bind
if grep -q '^HOST=' "$ENV_FILE"; then
  sed -i 's/^HOST=.*/HOST=127.0.0.1/' "$ENV_FILE"
else
  echo 'HOST=127.0.0.1' >> "$ENV_FILE"
fi

# Prepare nginx config from template
cp "$APP_DIR/installer/nginx-vpn-panel.conf.example" "$NGINX_AVAIL"
sed -i "s/vpn.example.com/${DOMAIN}/g" "$NGINX_AVAIL"

ln -sfn "$NGINX_AVAIL" "$NGINX_ENABLED"
nginx -t
systemctl reload nginx

# Firewall additive rules
if [ "$SKIP_UFW" -eq 0 ]; then
  ufw allow 22/tcp comment 'SSH access' || true
  ufw allow from 127.0.0.1/32 to any port 8789 proto tcp comment 'vpn-panel-mvp API restricted source' || true
  ufw status numbered || true
fi

# Restart app service if present
if systemctl list-unit-files | grep -q '^vpn-panel-mvp.service'; then
  systemctl restart vpn-panel-mvp.service
  systemctl status vpn-panel-mvp.service --no-pager -l | sed -n '1,12p'
fi

echo "[OK] Hardening applied. Next: ensure TLS cert exists for ${DOMAIN} and run HTTPS health check."
