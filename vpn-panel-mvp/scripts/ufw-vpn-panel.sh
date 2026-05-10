#!/usr/bin/env bash
set -euo pipefail

# SAFE helper script: prints and applies additive UFW rules only.
# It does NOT reset firewall or change default deny/allow policies.
# Review before running in production.

SSH_PORT="${SSH_PORT:-22}"
APP_PORT="${APP_PORT:-8789}"
APP_BIND_CIDR="${APP_BIND_CIDR:-127.0.0.1/32}"

cmd() {
  echo "+ $*"
  "$@"
}

echo "Applying safe additive UFW rules for vpn-panel-mvp..."
cmd ufw allow "${SSH_PORT}/tcp" comment 'SSH access'
cmd ufw allow from "${APP_BIND_CIDR}" to any port "${APP_PORT}" proto tcp comment 'vpn-panel-mvp API restricted source'

echo
echo "Recommended manual checks:"
echo "  ufw status numbered"
echo "  ss -ltnp | grep :${APP_PORT}"
