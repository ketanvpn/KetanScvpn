#!/usr/bin/env bash
set -euo pipefail

APP_DIR="/opt/vpn-panel-mvp"
SERVICE="vpn-panel-mvp"

apt-get update -y
apt-get install -y curl ca-certificates gnupg
if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi

mkdir -p "$APP_DIR"
cp -r . "$APP_DIR"
cd "$APP_DIR"

[ -f .env ] || cp .env.example .env
npm install --omit=dev

cat >/etc/systemd/system/${SERVICE}.service <<EOF
[Unit]
Description=VPN Panel MVP
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
ExecStart=/usr/bin/node src/server.js
Restart=always
RestartSec=3
User=root

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now ${SERVICE}
echo "installed: ${SERVICE}"
