# RELEASE NOTES

## Version
`v0.1.0-hardened` (2026-05-11)

## Summary
Rilis ini fokus pada hardening MVP agar aman untuk operasional awal dan siap dipakai terbatas.

## Delivered

### Security & API Hardening
- API key fail-fast saat startup (tidak boleh default/lemah).
- Rate limit global + per IP + per API key.
- Validasi input ketat (`username`, `password`, `days`, `tenant_id`).
- Structured audit log JSON untuk aksi mutasi.
- Response envelope konsisten (`ok`, `error`, `requestId`).
- Error code registry + HTTP status mapping didokumentasikan.

### Multi-tenant & Quota
- Tenant scoping dasar via `x-tenant-id`.
- Quota per tenant (`ssh`, `vmess`, `vless`) + enforcement saat create.

### Billing Flow
- Billing callback endpoint (`/v1/billing/callback`, admin-only).
- Signature verification callback (HMAC + timestamp skew).
- Idempotency callback by `eventId`.
- Auto-apply quota untuk `payment.success`.
- Billing events history endpoint.

### Billing Webhook Reliability
- Outbound webhook queue (`pending/retry/sent/failed`).
- Exponential backoff retry + max attempts.
- Observability endpoint queue + stats.
- Manual requeue endpoint untuk item `failed`.

### Secret Handling
- Password SSH tidak disimpan plaintext di DB.
- DB menyimpan marker redacted + hash (`scrypt`).

### Ops Hardening
- App bind ke localhost (`HOST=127.0.0.1`).
- Reverse proxy TLS via Nginx (template disediakan).
- Firewall UFW aktif (default deny incoming; 80/443 publik; 8789 localhost-only).
- Key rotation helper script.

### Backup & Recovery
- Backup SQLite otomatis via systemd timer.
- Retention cleanup otomatis.
- Restore-check script dan drill tervalidasi.

### Observability Minimum
- Check periodik untuk health, 401, 429, 5xx, dan queue failed.
- systemd service+timer observability siap pakai.

## Key Artifacts Added/Updated
- `src/server.js`
- `src/lib/db.js`
- `.env.example`
- `README.md`
- `docs/OPS.md`
- `docs/api-errors.md`
- `scripts/rotate-keys.sh`
- `scripts/apply-hardening-host.sh`
- `scripts/obs-check.sh`
- `installer/nginx-vpn-panel.conf.example`
- `systemd/vpn-panel-observability.service`
- `systemd/vpn-panel-observability.timer`

## Known Limitations (Next Phase)
- DB masih SQLite (belum PostgreSQL).
- Queue masih lightweight internal (belum Redis/BullMQ worker).
- Auth masih API key global (belum token per-tenant/per-user + RBAC penuh).
- Alerting external (Slack/Telegram) belum diintegrasikan.

## Recommended Next
1. Lock baseline release + tag git.
2. Mulai Phase 2: PostgreSQL + queue worker async.
3. Tambah alerting eksternal dan dashboard ringkas operasional.
