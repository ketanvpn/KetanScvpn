# Go-Live Acceptance Checklist

Gunakan checklist ini sebelum rollout produksi.

## A. App Security Baseline
- [ ] `API_KEY` kuat, bukan default, panjang >= 16.
- [ ] `ADMIN_API_KEY` berbeda dengan `API_KEY`.
- [ ] `BILLING_CALLBACK_SECRET` terpasang untuk produksi.
- [ ] Validasi input endpoint utama lulus uji negatif.
- [ ] Error envelope konsisten (`ok/error/requestId`).

## B. Infra & Network
- [ ] App bind ke localhost (`HOST=127.0.0.1`).
- [ ] Nginx reverse proxy HTTPS aktif.
- [ ] Sertifikat TLS valid dan renew path jelas.
- [ ] UFW active, default deny incoming.
- [ ] Port 8789 hanya localhost/allowlist.

## C. Data & Recovery
- [ ] Timer backup aktif (`vpn-panel-backup.timer`).
- [ ] Backup terbaru terbentuk sesuai jadwal.
- [ ] Restore-check lulus pada backup terbaru.
- [ ] Retention backup terkonfigurasi.

## D. Billing Reliability
- [ ] Callback signature verification aktif.
- [ ] Idempotency callback by `eventId` tervalidasi.
- [ ] Queue retry berjalan (`pending/retry/sent/failed`).
- [ ] Endpoint queue observability bisa diakses admin.
- [ ] Manual requeue `failed` item tervalidasi.

## E. Monitoring & Ops
- [ ] Timer observability aktif (`vpn-panel-observability.timer`).
- [ ] Check output status normal (`status=ok`).
- [ ] Baseline log review harian disepakati.
- [ ] Runbook (`docs/OPS.md`) sudah final dan dipahami operator.

## F. Final Verification
- [ ] `/health` via HTTPS return 200.
- [ ] Smoke test SSH/Xray/Billing pass.
- [ ] Tidak ada konflik konfigurasi Nginx domain.
- [ ] Key rotation procedure pernah diuji sekali.

## Go/No-Go
- [ ] **GO** jika semua item kritikal terpenuhi.
- [ ] **NO-GO** jika salah satu item A/B/C gagal.
