# API Error Reference

Dokumen ini jadi referensi cepat untuk integrasi frontend/QA.
Semua error API menggunakan envelope:

```json
{ "ok": false, "error": "<error_code>", "requestId": "..." }
```

## Error Codes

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

## HTTP Status Mapping

### 400 Bad Request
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

### 401 Unauthorized
- `unauthorized`
- `missing_signature`

### 403 Forbidden
- `forbidden_admin_only`

### 404 Not Found
- `not_found`
- `failed_item_not_found`

### 409 Conflict
- `quota_exceeded`

### 429 Too Many Requests
- `rate_limited`

### 500 Internal Server Error
- `xray_apply_failed`
