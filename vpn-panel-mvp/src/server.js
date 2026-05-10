import 'dotenv/config';
import { createHmac, timingSafeEqual, randomUUID, randomBytes, scryptSync } from 'node:crypto';
import express from 'express';
import morgan from 'morgan';
import { listAccounts, upsertAccount, deleteAccount, setStatus, listXray, upsertXray, deleteXray, setXrayStatus, renewXray, getXray, getTenantQuota, setTenantQuota, countActive, saveBillingEvent, updateBillingEventStatus, listBillingEvents, getBillingEvent, enqueueBillingWebhook, listDueBillingWebhookQueue, markBillingWebhookSent, markBillingWebhookRetry, markBillingWebhookFailed, listBillingWebhookQueue, getBillingWebhookQueueStats, requeueFailedBillingWebhook } from './lib/db.js';
import { createOrUpdateLinuxUser, deleteLinuxUser, lockLinuxUser } from './lib/system.js';
import { applyXrayAccounts } from './lib/xray-runtime.js';

const app = express();
const port = Number(process.env.PORT || 8789);
const host = process.env.HOST || '127.0.0.1';
const apiKey = process.env.API_KEY;
const adminApiKey = process.env.ADMIN_API_KEY || apiKey;
const xrayDomain = process.env.XRAY_DOMAIN || 'example.com';
const billingWebhookUrl = process.env.BILLING_WEBHOOK_URL || '';
const billingWebhookTimeoutMs = Number(process.env.BILLING_WEBHOOK_TIMEOUT_MS || 3000);
const billingCallbackSecret = process.env.BILLING_CALLBACK_SECRET || '';
const billingSigSkewSec = Number(process.env.BILLING_SIG_SKEW_SEC || 300);
const billingWebhookMaxAttempts = Number(process.env.BILLING_WEBHOOK_MAX_ATTEMPTS || 5);
const billingWebhookRetryBaseSec = Number(process.env.BILLING_WEBHOOK_RETRY_BASE_SEC || 15);

if (!apiKey || apiKey === 'change-me' || apiKey.length < 16) {
  console.error(JSON.stringify({ level: 'ERROR', service: 'vpn-panel-mvp', event: 'startup_config_invalid', message: 'API_KEY must be set, not default, min 16 chars' }));
  process.exit(1);
}

const JSON_LIMIT = process.env.JSON_LIMIT || '32kb';
const RATE_WINDOW_MS = Number(process.env.RATE_WINDOW_MS || 60_000);
const RATE_LIMIT_GLOBAL = Number(process.env.RATE_LIMIT_GLOBAL || 300);
const RATE_LIMIT_IP = Number(process.env.RATE_LIMIT_IP || 120);
const RATE_LIMIT_KEY = Number(process.env.RATE_LIMIT_KEY || 180);
const USERNAME_REGEX = /^[a-zA-Z0-9_][a-zA-Z0-9_-]{2,31}$/;
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 128;
const DAYS_MIN = 1;
const DAYS_MAX = 365;
const TENANT_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,31}$/;
const EVENT_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{5,127}$/;
const rateState = {
  global: { count: 0, resetAt: Date.now() + RATE_WINDOW_MS },
  perIp: new Map(),
  perKey: new Map(),
};

function nowIso() {
  return new Date().toISOString();
}

function getClientIp(req) {
  return req.ip || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown';
}

function validateUsername(username) {
  return USERNAME_REGEX.test(String(username || '').trim());
}

function parseDays(days, fallback = 30) {
  const value = days === undefined || days === null ? fallback : Number(days);
  if (!Number.isInteger(value) || value < DAYS_MIN || value > DAYS_MAX) return null;
  return value;
}

function validatePassword(password) {
  const value = String(password || '');
  return value.length >= PASSWORD_MIN && value.length <= PASSWORD_MAX;
}

function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(String(password || ''), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function getCounter(map, key) {
  const now = Date.now();
  const current = map.get(key);
  if (!current || current.resetAt <= now) {
    const next = { count: 0, resetAt: now + RATE_WINDOW_MS };
    map.set(key, next);
    return next;
  }
  return current;
}

function consumeRate(req) {
  const now = Date.now();
  if (rateState.global.resetAt <= now) {
    rateState.global = { count: 0, resetAt: now + RATE_WINDOW_MS };
  }

  const ip = getClientIp(req);
  const key = String(req.headers['x-api-key'] || '');
  const ipCounter = getCounter(rateState.perIp, ip);
  const keyCounter = getCounter(rateState.perKey, key);

  if (rateState.global.count >= RATE_LIMIT_GLOBAL) return { ok: false, scope: 'global', retryAfter: Math.ceil((rateState.global.resetAt - now) / 1000) };
  if (ipCounter.count >= RATE_LIMIT_IP) return { ok: false, scope: 'ip', retryAfter: Math.ceil((ipCounter.resetAt - now) / 1000) };
  if (keyCounter.count >= RATE_LIMIT_KEY) return { ok: false, scope: 'key', retryAfter: Math.ceil((keyCounter.resetAt - now) / 1000) };

  rateState.global.count += 1;
  ipCounter.count += 1;
  keyCounter.count += 1;
  return { ok: true };
}

function audit(req, event, extra = {}) {
  const payload = {
    level: 'INFO',
    service: 'vpn-panel-mvp',
    event,
    requestId: req.requestId,
    method: req.method,
    path: req.originalUrl,
    ip: getClientIp(req),
    at: nowIso(),
    ...extra,
  };
  console.log(JSON.stringify(payload));
}

function sendOk(res, requestId, data = {}) {
  return res.json({ ok: true, ...data, requestId });
}

function sendError(res, status, requestId, error, extra = {}) {
  return res.status(status).json({ ok: false, error, requestId, ...extra });
}

function vmessLink({ username, uuid }) {
  const payload = {
    v: '2',
    ps: username,
    add: xrayDomain,
    port: '443',
    id: uuid,
    aid: '0',
    net: 'ws',
    type: 'none',
    host: xrayDomain,
    path: '/vmess',
    tls: 'tls',
    sni: xrayDomain,
  };
  return `vmess://${Buffer.from(JSON.stringify(payload)).toString('base64')}`;
}

function vlessLink({ username, uuid }) {
  return `vless://${uuid}@${xrayDomain}:443?encryption=none&security=tls&type=ws&host=${xrayDomain}&path=%2Fvless&sni=${xrayDomain}#${encodeURIComponent(username)}`;
}

function syncXrayRuntime(req) {
  const result = applyXrayAccounts({
    vlessRows: listXray('vless'),
    vmessRows: listXray('vmess'),
  });
  audit(req, 'xray_runtime_sync', result);
}

function getLimitByType(quota, type) {
  if (type === 'ssh') return Number(quota.ssh_limit || 0);
  if (type === 'vmess') return Number(quota.vmess_limit || 0);
  return Number(quota.vless_limit || 0);
}

function enforceQuota(req, type) {
  const quota = getTenantQuota(req.tenantId);
  const active = countActive(req.tenantId, type);
  const limit = getLimitByType(quota, type);
  if (active >= limit) {
    return { ok: false, active, limit };
  }
  return { ok: true, active, limit };
}

function emitBillingEvent(req, event, data = {}) {
  if (!billingWebhookUrl) return;
  const queueId = randomUUID();
  const payload = {
    event,
    tenantId: req.tenantId,
    requestId: req.requestId,
    at: nowIso(),
    data,
  };
  const payloadJson = JSON.stringify(payload);
  enqueueBillingWebhook({ id: queueId, tenantId: req.tenantId, eventType: event, payloadJson });
  sendBillingWebhookQueueItem({
    id: queueId,
    tenant_id: req.tenantId,
    event_type: event,
    payload_json: payloadJson,
    attempts: 0,
  }, req);
}

function safeEqualHex(hexA, hexB) {
  try {
    const a = Buffer.from(String(hexA || ''), 'hex');
    const b = Buffer.from(String(hexB || ''), 'hex');
    if (a.length === 0 || b.length === 0 || a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function verifyBillingSignature(req) {
  if (!billingCallbackSecret) return { ok: true, skipped: true };
  const raw = req.rawBody || '';
  const sigHeader = String(req.headers['x-billing-signature'] || '').trim();
  if (!sigHeader) return { ok: false, error: 'missing_signature' };

  const parts = Object.fromEntries(sigHeader.split(',').map((s) => s.trim().split('=').map((v) => v.trim())).filter((p) => p.length === 2));
  const ts = Number(parts.t || 0);
  const v1 = parts.v1 || '';
  if (!Number.isFinite(ts) || !v1) return { ok: false, error: 'invalid_signature_header' };

  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - ts) > billingSigSkewSec) return { ok: false, error: 'signature_expired' };

  const expected = createHmac('sha256', billingCallbackSecret).update(`${ts}.${raw}`).digest('hex');
  if (!safeEqualHex(expected, v1)) return { ok: false, error: 'invalid_signature' };
  return { ok: true };
}

async function postBillingWebhook(payloadJson) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), billingWebhookTimeoutMs);
  try {
    const res = await fetch(billingWebhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payloadJson,
      signal: c.signal,
    });
    if (!res.ok) {
      throw new Error(`http_${res.status}`);
    }
  } finally {
    clearTimeout(t);
  }
}

async function sendBillingWebhookQueueItem(item, reqLike = null) {
  try {
    await postBillingWebhook(item.payload_json);
    markBillingWebhookSent(item.id);
    return;
  } catch (e) {
    const attempts = Number(item.attempts || 0) + 1;
    const error = String(e?.message || e);
    if (attempts >= billingWebhookMaxAttempts) {
      markBillingWebhookFailed(item.id, attempts, error);
    } else {
      const delaySec = billingWebhookRetryBaseSec * (2 ** (attempts - 1));
      const nextAttemptAt = new Date(Date.now() + delaySec * 1000).toISOString().slice(0, 19).replace('T', ' ');
      markBillingWebhookRetry(item.id, attempts, nextAttemptAt, error);
    }
    if (reqLike) audit(reqLike, 'billing_webhook_failed', { event: item.event_type, error, attempts });
  }
}

let webhookDrainRunning = false;
async function drainBillingWebhookQueue() {
  if (!billingWebhookUrl || webhookDrainRunning) return;
  webhookDrainRunning = true;
  try {
    const rows = listDueBillingWebhookQueue(20);
    for (const row of rows) {
      await sendBillingWebhookQueueItem(row, null);
    }
  } finally {
    webhookDrainRunning = false;
  }
}

app.use(express.json({
  limit: JSON_LIMIT,
  verify: (req, _res, buf) => {
    req.rawBody = buf.toString('utf8');
  },
}));
app.use(morgan('tiny'));

app.use((req, _res, next) => {
  req.requestId = req.headers['x-request-id'] || randomUUID();
  const tenantId = String(req.headers['x-tenant-id'] || 'default').trim();
  if (!TENANT_REGEX.test(tenantId)) {
    req.tenantId = null;
  } else {
    req.tenantId = tenantId;
  }
  next();
});

app.use((req, res, next) => {
  res.setHeader('x-request-id', req.requestId);
  if (!req.path.startsWith('/v1/')) return next();

  if (!req.tenantId) {
    return res.status(400).json({ ok: false, error: 'invalid_tenant_id', requestId: req.requestId });
  }

  const rate = consumeRate(req);
  if (!rate.ok) {
    res.setHeader('retry-after', String(rate.retryAfter));
    return res.status(429).json({ ok: false, error: 'rate_limited', scope: rate.scope, requestId: req.requestId });
  }

  if (req.headers['x-api-key'] !== apiKey) {
    return res.status(401).json({ ok: false, error: 'unauthorized', requestId: req.requestId });
  }
  next();
});

app.get('/health', (req, res) => sendOk(res, req.requestId));
app.get('/v1/ssh/accounts', (req, res) => sendOk(res, req.requestId, { data: listAccounts(req.tenantId) }));

app.post('/v1/ssh/accounts', (req, res) => {
  const { username, password, days } = req.body || {};
  const cleanUsername = String(username || '').trim();
  const validDays = parseDays(days, 30);

  if (!validateUsername(cleanUsername)) return res.status(400).json({ ok: false, error: 'invalid_username', requestId: req.requestId });
  if (!validatePassword(password)) return res.status(400).json({ ok: false, error: 'invalid_password_length', requestId: req.requestId, min: PASSWORD_MIN, max: PASSWORD_MAX });
  if (validDays === null) return res.status(400).json({ ok: false, error: 'invalid_days_range', requestId: req.requestId, min: DAYS_MIN, max: DAYS_MAX });

  const expiresAt = new Date(Date.now() + validDays * 86400000).toISOString().slice(0, 19).replace('T', ' ');
  const quotaCheck = enforceQuota(req, 'ssh');
  if (!quotaCheck.ok) return res.status(409).json({ ok: false, error: 'quota_exceeded', type: 'ssh', active: quotaCheck.active, limit: quotaCheck.limit, requestId: req.requestId });

  upsertAccount({ tenantId: req.tenantId, username: cleanUsername, passwordHash: hashPassword(password), expiresAt });
  createOrUpdateLinuxUser(cleanUsername, password);
  audit(req, 'ssh_account_upsert', { username: cleanUsername, expiresAt });
  emitBillingEvent(req, 'ssh.account.upsert', { username: cleanUsername, expiresAt });
  return res.json({ ok: true, data: { username: cleanUsername, expiresAt }, requestId: req.requestId });
});

app.patch('/v1/ssh/accounts/:username/lock', (req, res) => {
  const username = String(req.params.username || '').trim();
  if (!validateUsername(username)) return res.status(400).json({ ok: false, error: 'invalid_username', requestId: req.requestId });
  setStatus(req.tenantId, username, 'LOCK');
  lockLinuxUser(username);
  audit(req, 'ssh_account_lock', { username });
  return res.json({ ok: true, requestId: req.requestId });
});

app.delete('/v1/ssh/accounts/:username', (req, res) => {
  const username = String(req.params.username || '').trim();
  if (!validateUsername(username)) return res.status(400).json({ ok: false, error: 'invalid_username', requestId: req.requestId });
  deleteAccount(req.tenantId, username);
  deleteLinuxUser(username);
  audit(req, 'ssh_account_delete', { username });
  return res.json({ ok: true, requestId: req.requestId });
});

app.get('/v1/xray/:type/accounts', (req, res) => {
  const type = String(req.params.type || '').toLowerCase();
  if (!['vmess', 'vless'].includes(type)) return sendError(res, 400, req.requestId, 'unsupported_type');
  return sendOk(res, req.requestId, { data: listXray(type, req.tenantId) });
});

app.get('/v1/xray/:type/accounts/:username/config', (req, res) => {
  const type = String(req.params.type || '').toLowerCase();
  const username = String(req.params.username || '').trim();
  if (!['vmess', 'vless'].includes(type)) return sendError(res, 400, req.requestId, 'unsupported_type');
  if (!validateUsername(username)) return res.status(400).json({ ok: false, error: 'invalid_username', requestId: req.requestId });
  const row = getXray(req.tenantId, type, username);
  if (!row) return res.status(404).json({ ok: false, error: 'not_found', requestId: req.requestId });
  const link = type === 'vmess' ? vmessLink({ username: row.username, uuid: row.uuid }) : vlessLink({ username: row.username, uuid: row.uuid });
  const vmessPayload = type === 'vmess' ? {
    v: '2',
    ps: row.username,
    add: xrayDomain,
    port: '443',
    id: row.uuid,
    aid: '0',
    net: 'ws',
    type: 'none',
    host: xrayDomain,
    path: '/vmess',
    tls: 'tls',
    sni: xrayDomain,
  } : null;
  return res.json({ ok: true, data: { ...row, link, vmessPayload }, requestId: req.requestId });
});

app.post('/v1/xray/:type/accounts', (req, res) => {
  const type = String(req.params.type || '').toLowerCase();
  if (!['vmess', 'vless'].includes(type)) return sendError(res, 400, req.requestId, 'unsupported_type');
  const { username, days } = req.body || {};
  const cleanUsername = String(username || '').trim();
  const validDays = parseDays(days, 30);
  if (!validateUsername(cleanUsername)) return res.status(400).json({ ok: false, error: 'invalid_username', requestId: req.requestId });
  if (validDays === null) return res.status(400).json({ ok: false, error: 'invalid_days_range', requestId: req.requestId, min: DAYS_MIN, max: DAYS_MAX });
  const uuid = randomUUID();
  const expiresAt = new Date(Date.now() + validDays * 86400000).toISOString().slice(0, 19).replace('T', ' ');
  try {
    const quotaCheck = enforceQuota(req, type);
    if (!quotaCheck.ok) return res.status(409).json({ ok: false, error: 'quota_exceeded', type, active: quotaCheck.active, limit: quotaCheck.limit, requestId: req.requestId });

    upsertXray({ tenantId: req.tenantId, type, username: cleanUsername, uuid, expiresAt });
    syncXrayRuntime(req);
    const link = type === 'vmess' ? vmessLink({ username: cleanUsername, uuid }) : vlessLink({ username: cleanUsername, uuid });
    audit(req, 'xray_account_create', { type, username: cleanUsername, expiresAt });
    emitBillingEvent(req, 'xray.account.create', { type, username: cleanUsername, expiresAt, uuid });
    return res.json({ ok: true, data: { type, username: cleanUsername, uuid, expiresAt, link }, requestId: req.requestId });
  } catch (e) {
    audit(req, 'xray_account_create_failed', { type, username: cleanUsername, error: String(e?.message || e) });
    return res.status(500).json({ ok: false, error: 'xray_apply_failed', requestId: req.requestId });
  }
});

app.patch('/v1/xray/:type/accounts/:username/lock', (req, res) => {
  const type = String(req.params.type || '').toLowerCase();
  const username = String(req.params.username || '').trim();
  if (!['vmess', 'vless'].includes(type)) return sendError(res, 400, req.requestId, 'unsupported_type');
  if (!validateUsername(username)) return res.status(400).json({ ok: false, error: 'invalid_username', requestId: req.requestId });
  try {
    setXrayStatus(req.tenantId, type, username, 'LOCK');
    syncXrayRuntime(req);
    audit(req, 'xray_account_lock', { type, username });
    return res.json({ ok: true, requestId: req.requestId });
  } catch (e) {
    audit(req, 'xray_account_lock_failed', { type, username, error: String(e?.message || e) });
    return res.status(500).json({ ok: false, error: 'xray_apply_failed', requestId: req.requestId });
  }
});

app.patch('/v1/xray/:type/accounts/:username/unlock', (req, res) => {
  const type = String(req.params.type || '').toLowerCase();
  const username = String(req.params.username || '').trim();
  if (!['vmess', 'vless'].includes(type)) return sendError(res, 400, req.requestId, 'unsupported_type');
  if (!validateUsername(username)) return res.status(400).json({ ok: false, error: 'invalid_username', requestId: req.requestId });
  try {
    setXrayStatus(req.tenantId, type, username, 'ACTIVE');
    syncXrayRuntime(req);
    audit(req, 'xray_account_unlock', { type, username });
    return res.json({ ok: true, requestId: req.requestId });
  } catch (e) {
    audit(req, 'xray_account_unlock_failed', { type, username, error: String(e?.message || e) });
    return res.status(500).json({ ok: false, error: 'xray_apply_failed', requestId: req.requestId });
  }
});

app.patch('/v1/xray/:type/accounts/:username/renew', (req, res) => {
  const type = String(req.params.type || '').toLowerCase();
  const username = String(req.params.username || '').trim();
  if (!['vmess', 'vless'].includes(type)) return sendError(res, 400, req.requestId, 'unsupported_type');
  if (!validateUsername(username)) return res.status(400).json({ ok: false, error: 'invalid_username', requestId: req.requestId });
  const days = parseDays((req.body || {}).days, 30);
  if (days === null) return res.status(400).json({ ok: false, error: 'invalid_days_range', requestId: req.requestId, min: DAYS_MIN, max: DAYS_MAX });
  try {
    const next = renewXray(req.tenantId, type, username, days);
    if (!next) return res.status(404).json({ ok: false, error: 'not_found', requestId: req.requestId });
    syncXrayRuntime(req);
    audit(req, 'xray_account_renew', { type, username, days, expiresAt: next });
    emitBillingEvent(req, 'xray.account.renew', { type, username, days, expiresAt: next });
    return res.json({ ok: true, data: { expiresAt: next }, requestId: req.requestId });
  } catch (e) {
    audit(req, 'xray_account_renew_failed', { type, username, error: String(e?.message || e) });
    return res.status(500).json({ ok: false, error: 'xray_apply_failed', requestId: req.requestId });
  }
});

app.patch('/v1/xray/:type/batch/accounts/lock', (req, res) => {
  const type = String(req.params.type || '').toLowerCase();
  if (!['vmess', 'vless'].includes(type)) return sendError(res, 400, req.requestId, 'unsupported_type');
  const usernames = Array.isArray((req.body || {}).usernames) ? req.body.usernames : [];
  const clean = [...new Set(usernames.map((x) => String(x || '').trim()).filter((x) => validateUsername(x)))];
  if (clean.length === 0) return res.status(400).json({ ok: false, error: 'empty_usernames', requestId: req.requestId });
  try {
    for (const u of clean) setXrayStatus(req.tenantId, type, u, 'LOCK');
    syncXrayRuntime(req);
    audit(req, 'xray_account_batch_lock', { type, total: clean.length });
    return res.json({ ok: true, data: { total: clean.length, usernames: clean }, requestId: req.requestId });
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'xray_apply_failed', requestId: req.requestId });
  }
});

app.patch('/v1/xray/:type/batch/accounts/renew', (req, res) => {
  const type = String(req.params.type || '').toLowerCase();
  if (!['vmess', 'vless'].includes(type)) return sendError(res, 400, req.requestId, 'unsupported_type');
  const usernames = Array.isArray((req.body || {}).usernames) ? req.body.usernames : [];
  const days = parseDays((req.body || {}).days, 30);
  if (days === null) return res.status(400).json({ ok: false, error: 'invalid_days_range', requestId: req.requestId, min: DAYS_MIN, max: DAYS_MAX });
  const clean = [...new Set(usernames.map((x) => String(x || '').trim()).filter((x) => validateUsername(x)))];
  if (clean.length === 0) return res.status(400).json({ ok: false, error: 'empty_usernames', requestId: req.requestId });
  try {
    const renewed = [];
    for (const u of clean) {
      const next = renewXray(req.tenantId, type, u, days);
      if (next) renewed.push({ username: u, expiresAt: next });
    }
    syncXrayRuntime(req);
    audit(req, 'xray_account_batch_renew', { type, days, total: renewed.length });
    emitBillingEvent(req, 'xray.account.batch_renew', { type, days, total: renewed.length, renewed });
    return res.json({ ok: true, data: { total: renewed.length, renewed }, requestId: req.requestId });
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'xray_apply_failed', requestId: req.requestId });
  }
});

app.delete('/v1/xray/:type/accounts/:username', (req, res) => {
  const type = String(req.params.type || '').toLowerCase();
  const username = String(req.params.username || '').trim();
  if (!['vmess', 'vless'].includes(type)) return sendError(res, 400, req.requestId, 'unsupported_type');
  if (!validateUsername(username)) return res.status(400).json({ ok: false, error: 'invalid_username', requestId: req.requestId });
  try {
    deleteXray(req.tenantId, type, username);
    syncXrayRuntime(req);
    audit(req, 'xray_account_delete', { type, username });
    emitBillingEvent(req, 'xray.account.delete', { type, username });
    return res.json({ ok: true, requestId: req.requestId });
  } catch (e) {
    audit(req, 'xray_account_delete_failed', { type, username, error: String(e?.message || e) });
    return res.status(500).json({ ok: false, error: 'xray_apply_failed', requestId: req.requestId });
  }
});

app.get('/v1/tenant/quota', (req, res) => {
  return res.json({ ok: true, data: getTenantQuota(req.tenantId), requestId: req.requestId });
});

app.patch('/v1/tenant/quota', (req, res) => {
  if (req.headers['x-admin-key'] !== adminApiKey) {
    return res.status(403).json({ ok: false, error: 'forbidden_admin_only', requestId: req.requestId });
  }

  const sshLimit = Number((req.body || {}).ssh_limit);
  const vmessLimit = Number((req.body || {}).vmess_limit);
  const vlessLimit = Number((req.body || {}).vless_limit);
  if (![sshLimit, vmessLimit, vlessLimit].every((n) => Number.isInteger(n) && n >= 1 && n <= 5000)) {
    return res.status(400).json({ ok: false, error: 'invalid_quota_limit', requestId: req.requestId });
  }
  const data = setTenantQuota(req.tenantId, { sshLimit, vmessLimit, vlessLimit });
  audit(req, 'tenant_quota_update', { tenantId: req.tenantId, sshLimit, vmessLimit, vlessLimit });
  emitBillingEvent(req, 'tenant.quota.update', { tenantId: req.tenantId, sshLimit, vmessLimit, vlessLimit });
  return res.json({ ok: true, data, requestId: req.requestId });
});

app.post('/v1/billing/callback', (req, res) => {
  const adminKey = req.headers['x-admin-key'];
  if (adminKey !== adminApiKey) {
    return res.status(403).json({ ok: false, error: 'forbidden_admin_only', requestId: req.requestId });
  }

  const sig = verifyBillingSignature(req);
  if (!sig.ok) {
    return res.status(401).json({ ok: false, error: sig.error, requestId: req.requestId });
  }

  const { eventId, eventType, tenantId, payload } = req.body || {};
  const id = String(eventId || '').trim();
  const tId = String(tenantId || req.tenantId || 'default').trim();
  const eType = String(eventType || '').trim();
  if (!EVENT_ID_REGEX.test(id)) return res.status(400).json({ ok: false, error: 'invalid_event_id', requestId: req.requestId });
  if (!TENANT_REGEX.test(tId)) return res.status(400).json({ ok: false, error: 'invalid_tenant_id', requestId: req.requestId });
  if (!eType) return res.status(400).json({ ok: false, error: 'event_type_required', requestId: req.requestId });

  const inserted = saveBillingEvent({ id, tenantId: tId, eventType: eType, payloadJson: JSON.stringify(payload || {}) });
  if (!inserted) {
    const existing = getBillingEvent(id);
    audit(req, 'billing_callback_duplicate', { eventId: id, eventType: eType, tenantId: tId });
    return res.json({ ok: true, duplicate: true, data: existing || { eventId: id, tenantId: tId, eventType: eType }, requestId: req.requestId });
  }

  if (eType === 'payment.success') {
    const p = payload || {};
    const sshLimit = Number(p.ssh_limit || 50);
    const vmessLimit = Number(p.vmess_limit || 100);
    const vlessLimit = Number(p.vless_limit || 100);
    if ([sshLimit, vmessLimit, vlessLimit].every((n) => Number.isInteger(n) && n >= 1 && n <= 5000)) {
      setTenantQuota(tId, { sshLimit, vmessLimit, vlessLimit });
      updateBillingEventStatus(id, 'applied');
    } else {
      updateBillingEventStatus(id, 'invalid_payload');
    }
  }

  audit(req, 'billing_callback_received', { eventId: id, eventType: eType, tenantId: tId });
  return res.json({ ok: true, data: { eventId: id, eventType: eType, tenantId: tId }, requestId: req.requestId });
});

app.get('/v1/billing/events', (req, res) => {
  if (req.headers['x-admin-key'] !== adminApiKey) {
    return res.status(403).json({ ok: false, error: 'forbidden_admin_only', requestId: req.requestId });
  }
  const limit = Math.max(1, Math.min(200, Number(req.query.limit || 20)));
  return res.json({ ok: true, data: listBillingEvents(req.tenantId, limit), requestId: req.requestId });
});

app.get('/v1/billing/queue', (req, res) => {
  if (req.headers['x-admin-key'] !== adminApiKey) {
    return res.status(403).json({ ok: false, error: 'forbidden_admin_only', requestId: req.requestId });
  }
  const limit = Math.max(1, Math.min(200, Number(req.query.limit || 20)));
  const status = String(req.query.status || 'all').toLowerCase();
  if (!['all', 'pending', 'retry', 'sent', 'failed'].includes(status)) {
    return res.status(400).json({ ok: false, error: 'invalid_status_filter', requestId: req.requestId });
  }
  return res.json({
    ok: true,
    data: listBillingWebhookQueue(req.tenantId, status, limit),
    stats: getBillingWebhookQueueStats(req.tenantId),
    requestId: req.requestId,
  });
});

app.patch('/v1/billing/queue/:id/requeue', (req, res) => {
  if (req.headers['x-admin-key'] !== adminApiKey) {
    return res.status(403).json({ ok: false, error: 'forbidden_admin_only', requestId: req.requestId });
  }
  const id = String(req.params.id || '').trim();
  if (!id) return res.status(400).json({ ok: false, error: 'invalid_queue_id', requestId: req.requestId });
  const ok = requeueFailedBillingWebhook(id, req.tenantId);
  if (!ok) return res.status(404).json({ ok: false, error: 'failed_item_not_found', requestId: req.requestId });
  drainBillingWebhookQueue().catch(() => {});
  return res.json({ ok: true, data: { id, status: 'pending' }, requestId: req.requestId });
});

app.listen(port, host, () => {
  console.log(JSON.stringify({ level: 'INFO', service: 'vpn-panel-mvp', message: `listening on ${host}:${port}` }));
});

if (billingWebhookUrl) {
  setInterval(() => {
    drainBillingWebhookQueue().catch(() => {});
  }, 15_000).unref();
}
