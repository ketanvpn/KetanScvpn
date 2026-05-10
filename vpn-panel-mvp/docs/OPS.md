# OPS Runbook - VPN Panel MVP

## 1) Secret & Runtime Hygiene (.gitignore)
This project now ignores:
- secrets/env files (`.env`, `.env.*` except `.env.example`)
- runtime DB files (`*.db`, `*.sqlite`, and sidecar files)
- backup directory (`data/backups/`)
- logs (`logs/`, `*.log`)

## 2) SQLite Backup Automation (systemd)
Artifacts:
- Script: `scripts/backup-sqlite.sh`
- Unit: `systemd/vpn-panel-backup.service`
- Timer: `systemd/vpn-panel-backup.timer`

Behavior:
- backup source DB: `data/panel.db`
- output: `data/backups/app-YYYYmmdd-HHMMSS.db`
- integrity check via `PRAGMA integrity_check` when `sqlite3` available
- retention cleanup: default 14 days

Install on host:
```bash
sudo cp systemd/vpn-panel-backup.service /etc/systemd/system/
sudo cp systemd/vpn-panel-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now vpn-panel-backup.timer
sudo systemctl start vpn-panel-backup.service
sudo systemctl status vpn-panel-backup.timer --no-pager
```

View logs:
```bash
journalctl -u vpn-panel-backup.service -n 100 --no-pager
```

## 3) Restore Validation (Non-Destructive)
Script:
- `scripts/restore-check.sh /path/to/backup.db [current_db]`

What it validates:
- backup file exists
- sqlite integrity check
- compares table set with current DB (warn only)
- no overwrite to production DB

Example:
```bash
./scripts/restore-check.sh data/backups/app-20260511-014146.db
```

> Note: requires `sqlite3` package.

## 4) UFW Hardening (Safe, Additive)
Prepared helper script:
- `scripts/ufw-vpn-panel.sh`

Default behavior:
- allow SSH tcp/22
- allow panel port 8789 only from `127.0.0.1/32`
- does not reset firewall and does not change default policies

Recommended manual command set:
```bash
sudo ufw status verbose
sudo ufw allow 22/tcp comment 'SSH access'
sudo ufw allow from 127.0.0.1/32 to any port 8789 proto tcp comment 'vpn-panel-mvp API restricted source'
sudo ufw status numbered
```

If remote management API must be reachable externally, replace source CIDR accordingly (example office IP/CIDR), not `0.0.0.0/0`.

## 5) Bind Localhost + Reverse Proxy TLS

Set panel bind local only:

```env
HOST=127.0.0.1
PORT=8789
```

Nginx example config:
- `installer/nginx-vpn-panel.conf.example`

Basic install flow:

```bash
sudo cp installer/nginx-vpn-panel.conf.example /etc/nginx/sites-available/vpn-panel-mvp
sudo ln -s /etc/nginx/sites-available/vpn-panel-mvp /etc/nginx/sites-enabled/vpn-panel-mvp
sudo nginx -t
sudo systemctl reload nginx
```

## 6) API/Admin Key Rotation

Generate new keys:

```bash
./scripts/rotate-keys.sh
```

Then update `.env` and restart service:

```bash
sudo systemctl restart vpn-panel-mvp.service
sudo systemctl status vpn-panel-mvp.service --no-pager
```

## 7) Main Service Status
Check service:
```bash
systemctl status vpn-panel-mvp.service --no-pager
```

Expected:
- `Active: active (running)`
- running command similar to: `/usr/bin/node .../src/server.js`

Restart safely:
```bash
sudo systemctl restart vpn-panel-mvp.service
sudo systemctl status vpn-panel-mvp.service --no-pager
curl -s http://127.0.0.1:8789/health
```

## 8) Observability Minimum (401/429/5xx + queue failed)

Artifacts:
- Script: `scripts/obs-check.sh`
- Unit: `systemd/vpn-panel-observability.service`
- Timer: `systemd/vpn-panel-observability.timer`

Install:
```bash
sudo cp systemd/vpn-panel-observability.service /etc/systemd/system/
sudo cp systemd/vpn-panel-observability.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now vpn-panel-observability.timer
sudo systemctl start vpn-panel-observability.service
```

Check result:
```bash
sudo journalctl -u vpn-panel-observability.service -n 20 --no-pager
```

Output JSON example:
```json
{"status":"ok","health_ok":1,"window_min":15,"http_401":0,"http_429":0,"http_5xx":0,"queue_failed":0}
```

If `status=warn`, investigate app logs + billing queue immediately.
