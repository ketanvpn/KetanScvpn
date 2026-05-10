# VPN Panel MVP

MVP panel untuk kelola akun SSH dasar + job lock akun expired.

## Fitur MVP
- API key auth (`x-api-key`) + fail-fast startup jika `API_KEY` lemah/default
- Create/list/lock/delete akun SSH
- Simpan metadata akun di SQLite
- Job lock otomatis akun expired
- In-memory rate limiting untuk semua route `/v1/*` (global + per-IP + per-api-key)
- Validasi input ketat (username/password/days) untuk endpoint SSH & Xray
- `x-request-id` di response + structured audit log untuk endpoint mutasi (POST/PATCH/DELETE)
- `DRY_RUN=true` default (aman untuk test, tidak ubah user Linux)

## Quick Start
```bash
cd /root/.openclaw/workspace/vpn-panel-mvp
cp .env.example .env
# edit API_KEY sesuai kebutuhan
npm install
npm run start
```

## Endpoints
- `GET /health`
- `GET /v1/ssh/accounts`
- `POST /v1/ssh/accounts` body: `{ "username":"u1", "password":"p1", "days":30 }`
- `PATCH /v1/ssh/accounts/:username/lock`
- `DELETE /v1/ssh/accounts/:username`
- `GET /v1/xray/:type/accounts` (`type=vmess|vless`)
- `POST /v1/xray/:type/accounts` body: `{ "username":"u1", "days":30 }`
- `PATCH /v1/xray/:type/accounts/:username/lock`
- `PATCH /v1/xray/:type/accounts/:username/unlock`
- `PATCH /v1/xray/:type/accounts/:username/renew` body: `{ "days":30 }`
- `GET /v1/xray/:type/accounts/:username/config` (siap copy ke client)
- `PATCH /v1/xray/:type/batch/accounts/lock` body: `{ "usernames":["u1","u2"] }`
- `PATCH /v1/xray/:type/batch/accounts/renew` body: `{ "usernames":["u1","u2"], "days":30 }`
- `DELETE /v1/xray/:type/accounts/:username`
- `GET /v1/tenant/quota`
- `PATCH /v1/tenant/quota` body: `{ "ssh_limit":50, "vmess_limit":100, "vless_limit":100 }` (butuh `x-admin-key`)
- `POST /v1/billing/callback` (admin only) body contoh:
  `{ "eventType":"payment.success", "tenantId":"tenantA", "payload": {"ssh_limit":20,"vmess_limit":40,"vless_limit":40} }`
  - Jika `BILLING_CALLBACK_SECRET` diisi, wajib header `x-billing-signature: t=<unix>,v1=<hmac_sha256_hex>`
  - HMAC dibuat dari string `${t}.${rawBody}` menggunakan secret callback.
- `GET /v1/billing/events?limit=20` (admin only)
- `GET /v1/billing/queue?status=all&limit=20` (admin only, observability retry queue)
- `PATCH /v1/billing/queue/:id/requeue` (admin only, requeue item status `failed`)

Header wajib:
```http
x-api-key: <API_KEY>
x-tenant-id: <tenant-id>   # opsional, default: default
```

Header khusus admin (hanya endpoint quota update):
```http
x-admin-key: <ADMIN_API_KEY>
```

## Contoh curl
```bash
curl -s http://127.0.0.1:8789/health

curl -s -X POST http://127.0.0.1:8789/v1/ssh/accounts \
  -H 'content-type: application/json' \
  -H 'x-api-key: change-me' \
  -d '{"username":"demo1","password":"Demo123!","days":3}'
```

## Security Defaults Baru
- `API_KEY` wajib:
  - tidak boleh kosong
  - tidak boleh `change-me`
  - minimal 16 karakter
- Batas JSON body default: `32kb` (`JSON_LIMIT`)
- Rate limit default per 60 detik:
  - `RATE_LIMIT_GLOBAL=300`
  - `RATE_LIMIT_IP=120`
  - `RATE_LIMIT_KEY=180`

## Validasi Input
- `username`: regex `^[a-zA-Z0-9_][a-zA-Z0-9_-]{2,31}$`
- `password` (SSH create): panjang 8..128
- `days`: integer 1..365

## Multi-tenant + Quota Dasar
- Data akun sekarang terscope per `tenant_id`.
- Header `x-tenant-id` memisahkan data antar penyewa.
- Quota create akun dicek dari `tenant_quotas`.

## Sample Error Response
```json
{ "ok": false, "error": "invalid_username", "requestId": "..." }
```
```json
{ "ok": false, "error": "invalid_days_range", "min": 1, "max": 365, "requestId": "..." }
```
```json
{ "ok": false, "error": "rate_limited", "scope": "ip", "requestId": "..." }
```

## Error Code Registry

Referensi detail untuk frontend/QA: `docs/api-errors.md`.

Daftar `error` resmi dari API saat ini:

- `unauthorized`
- `forbidden_admin_only`
- `rate_limited`
- `invalid_tenant_id`
- `invalid_username`
- `invalid_password_length`
- `invalid_days_range`
- `invalid_quota_limit`
- `quota_exceeded`
- `unsupported_type`
- `not_found`
- `xray_apply_failed`
- `event_type_required`
- `invalid_event_id`
- `missing_signature`
- `invalid_signature_header`
- `invalid_signature`
- `signature_expired`
- `invalid_status_filter`
- `invalid_queue_id`
- `failed_item_not_found`
- `empty_usernames`

### HTTP Status Mapping

- `400 Bad Request`
  - `invalid_tenant_id`
  - `invalid_username`
  - `invalid_password_length`
  - `invalid_days_range`
  - `invalid_quota_limit`
  - `unsupported_type`
  - `event_type_required`
  - `invalid_event_id`
  - `invalid_signature_header`
  - `invalid_signature`
  - `signature_expired`
  - `invalid_status_filter`
  - `invalid_queue_id`
  - `empty_usernames`

- `401 Unauthorized`
  - `unauthorized`
  - `missing_signature`

- `403 Forbidden`
  - `forbidden_admin_only`

- `404 Not Found`
  - `not_found`
  - `failed_item_not_found`

- `409 Conflict`
  - `quota_exceeded`

- `429 Too Many Requests`
  - `rate_limited`

- `500 Internal Server Error`
  - `xray_apply_failed`

## Catatan
- Untuk mode real user Linux: set `DRY_RUN=false` di `.env`.
- Set `XRAY_DOMAIN` di `.env` agar link VMess/VLESS sesuai domain kamu.
- Xray runtime sync aktif default (`XRAY_APPLY=true`), panel akan update client Xray dan restart service `xray` tiap mutasi akun Xray.
- Billing hook dasar: set `BILLING_WEBHOOK_URL` untuk menerima event JSON (`xray.account.create`, `xray.account.renew`, `xray.account.delete`, `tenant.quota.update`, dll).
- Kalau webhook outbound gagal, event otomatis masuk retry queue ringan (exponential backoff) sampai `BILLING_WEBHOOK_MAX_ATTEMPTS`.
- Billing callback mock: endpoint `/v1/billing/callback` bisa dipakai simulasi webhook payment gateway ke panel.
- Callback billing sekarang idempotent by `eventId` (duplikat tidak diproses ulang).
- `eventId` sekarang wajib format ketat (6..128 chars, alnum + `._:-`).
- Password SSH tidak disimpan plaintext lagi di DB (disimpan hash + redacted marker).
- Opsional env:
  - `HOST=127.0.0.1` (recommended, bind localhost only)
  - `XRAY_CONFIG_PATH=/usr/local/etc/xray/config.json`
  - `XRAY_SERVICE=xray`
  - `XRAY_APPLY=true|false`
  - `ADMIN_API_KEY=<key-admin-kuat>`
  - `BILLING_WEBHOOK_URL=https://endpoint-kamu/webhook`
  - `BILLING_WEBHOOK_TIMEOUT_MS=3000`
  - `BILLING_WEBHOOK_MAX_ATTEMPTS=5`
  - `BILLING_WEBHOOK_RETRY_BASE_SEC=15`
  - `BILLING_CALLBACK_SECRET=<secret-untuk-verifikasi-signature>`
  - `BILLING_SIG_SKEW_SEC=300`

## Hardening Operasional (Go-Live)

- Bind localhost: set `HOST=127.0.0.1`
- Reverse proxy TLS: pakai contoh `installer/nginx-vpn-panel.conf.example`
- Firewall allowlist: `scripts/ufw-vpn-panel.sh`
- Rotate key: `scripts/rotate-keys.sh`
- Runbook detail: `docs/OPS.md`
- Jalankan expiry job via cron:
```bash
*/10 * * * * cd /opt/vpn-panel-mvp && /usr/bin/node src/jobs/expiry.js >> /var/log/vpn-panel-expiry.log 2>&1
```
