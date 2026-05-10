import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const dbPath = process.env.DB_PATH || './data/panel.db';
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

export const db = new Database(dbPath);

db.exec(`
CREATE TABLE IF NOT EXISTS ssh_accounts (
  tenant_id TEXT NOT NULL DEFAULT 'default',
  username TEXT NOT NULL,
  password TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(tenant_id, username)
);

CREATE TABLE IF NOT EXISTS xray_accounts (
  tenant_id TEXT NOT NULL DEFAULT 'default',
  type TEXT NOT NULL,
  username TEXT NOT NULL,
  uuid TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(tenant_id, type, username)
);

CREATE TABLE IF NOT EXISTS tenant_quotas (
  tenant_id TEXT PRIMARY KEY,
  ssh_limit INTEGER NOT NULL DEFAULT 50,
  vmess_limit INTEGER NOT NULL DEFAULT 100,
  vless_limit INTEGER NOT NULL DEFAULT 100,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS billing_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'received',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS billing_webhook_queue (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

function ensureColumn(table, columnDef) {
  const [colName] = columnDef.split(' ');
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name);
  if (!cols.includes(colName)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${columnDef}`);
}

ensureColumn('ssh_accounts', "tenant_id TEXT NOT NULL DEFAULT 'default'");
ensureColumn('xray_accounts', "tenant_id TEXT NOT NULL DEFAULT 'default'");
ensureColumn('ssh_accounts', 'password_hash TEXT');

db.prepare("UPDATE ssh_accounts SET password='[REDACTED]' WHERE password <> '[REDACTED]'").run();

function pkColumns(table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
}

function migrateIfOldPrimaryKey() {
  const sshPk = pkColumns('ssh_accounts').join(',');
  if (sshPk !== 'tenant_id,username') {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ssh_accounts_v2 (
        tenant_id TEXT NOT NULL DEFAULT 'default',
        username TEXT NOT NULL,
        password TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY(tenant_id, username)
      );
      INSERT OR REPLACE INTO ssh_accounts_v2(tenant_id, username, password, expires_at, status, created_at)
      SELECT COALESCE(NULLIF(tenant_id,''), 'default'), username, password, expires_at, status, created_at FROM ssh_accounts;
      DROP TABLE ssh_accounts;
      ALTER TABLE ssh_accounts_v2 RENAME TO ssh_accounts;
    `);
  }

  const xrayPk = pkColumns('xray_accounts').join(',');
  if (xrayPk !== 'tenant_id,type,username') {
    db.exec(`
      CREATE TABLE IF NOT EXISTS xray_accounts_v2 (
        tenant_id TEXT NOT NULL DEFAULT 'default',
        type TEXT NOT NULL,
        username TEXT NOT NULL,
        uuid TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY(tenant_id, type, username)
      );
      INSERT OR REPLACE INTO xray_accounts_v2(tenant_id, type, username, uuid, expires_at, status, created_at)
      SELECT COALESCE(NULLIF(tenant_id,''), 'default'), type, username, uuid, expires_at, status, created_at FROM xray_accounts;
      DROP TABLE xray_accounts;
      ALTER TABLE xray_accounts_v2 RENAME TO xray_accounts;
    `);
  }
}

migrateIfOldPrimaryKey();

export function ensureTenantQuota(tenantId) {
  db.prepare(`
    INSERT INTO tenant_quotas(tenant_id)
    VALUES (?)
    ON CONFLICT(tenant_id) DO NOTHING
  `).run(tenantId);
}

export function getTenantQuota(tenantId) {
  ensureTenantQuota(tenantId);
  return db.prepare('SELECT tenant_id, ssh_limit, vmess_limit, vless_limit, updated_at FROM tenant_quotas WHERE tenant_id=?').get(tenantId);
}

export function setTenantQuota(tenantId, { sshLimit, vmessLimit, vlessLimit }) {
  ensureTenantQuota(tenantId);
  db.prepare(`
    UPDATE tenant_quotas
    SET ssh_limit=?, vmess_limit=?, vless_limit=?, updated_at=datetime('now')
    WHERE tenant_id=?
  `).run(sshLimit, vmessLimit, vlessLimit, tenantId);
  return getTenantQuota(tenantId);
}

export function countActive(tenantId, kind) {
  if (kind === 'ssh') {
    return db.prepare("SELECT COUNT(*) c FROM ssh_accounts WHERE tenant_id=? AND status='ACTIVE' AND expires_at > datetime('now')").get(tenantId).c;
  }
  return db.prepare("SELECT COUNT(*) c FROM xray_accounts WHERE tenant_id=? AND type=? AND status='ACTIVE' AND expires_at > datetime('now')").get(tenantId, kind).c;
}

export function listAccounts(tenantId = 'default') {
  return db.prepare('SELECT username, expires_at, status, created_at FROM ssh_accounts WHERE tenant_id=? ORDER BY created_at DESC').all(tenantId);
}

export function upsertAccount({ tenantId = 'default', username, passwordHash, expiresAt }) {
  const upd = db.prepare(`
    UPDATE ssh_accounts
    SET password='[REDACTED]', password_hash=?, expires_at=?, status='ACTIVE'
    WHERE tenant_id=? AND username=?
  `).run(String(passwordHash || ''), expiresAt, tenantId, username);
  if (upd.changes === 0) {
    db.prepare("INSERT INTO ssh_accounts(tenant_id, username, password, password_hash, expires_at, status) VALUES (?, ?, '[REDACTED]', ?, ?, 'ACTIVE')")
      .run(tenantId, username, String(passwordHash || ''), expiresAt);
  }
}

export function setStatus(tenantId = 'default', username, status) {
  db.prepare('UPDATE ssh_accounts SET status=? WHERE tenant_id=? AND username=?').run(status, tenantId, username);
}

export function deleteAccount(tenantId = 'default', username) {
  return db.prepare('DELETE FROM ssh_accounts WHERE tenant_id=? AND username=?').run(tenantId, username);
}

export function expiringNowIso() {
  return db.prepare("SELECT tenant_id, username FROM ssh_accounts WHERE status='ACTIVE' AND expires_at <= datetime('now')").all();
}

export function listXray(type, tenantId = null) {
  if (tenantId) {
    return db.prepare('SELECT tenant_id, username, uuid, expires_at, status, created_at FROM xray_accounts WHERE tenant_id=? AND type=? ORDER BY created_at DESC').all(tenantId, type);
  }
  return db.prepare('SELECT tenant_id, username, uuid, expires_at, status, created_at FROM xray_accounts WHERE type=? ORDER BY created_at DESC').all(type);
}

export function upsertXray({ tenantId = 'default', type, username, uuid, expiresAt }) {
  const upd = db.prepare(`
    UPDATE xray_accounts
    SET uuid=?, expires_at=?, status='ACTIVE'
    WHERE tenant_id=? AND type=? AND username=?
  `).run(uuid, expiresAt, tenantId, type, username);
  if (upd.changes === 0) {
    db.prepare("INSERT INTO xray_accounts(tenant_id, type, username, uuid, expires_at, status) VALUES (?, ?, ?, ?, ?, 'ACTIVE')")
      .run(tenantId, type, username, uuid, expiresAt);
  }
}

export function deleteXray(tenantId = 'default', type, username) {
  return db.prepare('DELETE FROM xray_accounts WHERE tenant_id=? AND type=? AND username=?').run(tenantId, type, username);
}

export function setXrayStatus(tenantId = 'default', type, username, status) {
  return db.prepare('UPDATE xray_accounts SET status=? WHERE tenant_id=? AND type=? AND username=?').run(status, tenantId, type, username);
}

export function renewXray(tenantId = 'default', type, username, days) {
  const row = db.prepare('SELECT expires_at FROM xray_accounts WHERE tenant_id=? AND type=? AND username=?').get(tenantId, type, username);
  if (!row) return null;
  const baseTs = Math.max(Date.now(), new Date(String(row.expires_at).replace(' ', 'T') + 'Z').getTime());
  const next = new Date(baseTs + Number(days) * 86400000).toISOString().slice(0, 19).replace('T', ' ');
  db.prepare("UPDATE xray_accounts SET expires_at=?, status='ACTIVE' WHERE tenant_id=? AND type=? AND username=?").run(next, tenantId, type, username);
  return next;
}

export function getXray(tenantId = 'default', type, username) {
  return db.prepare('SELECT tenant_id, type, username, uuid, expires_at, status, created_at FROM xray_accounts WHERE tenant_id=? AND type=? AND username=?').get(tenantId, type, username);
}

export function expiringXrayNowIso() {
  return db.prepare("SELECT tenant_id, type, username FROM xray_accounts WHERE status='ACTIVE' AND expires_at <= datetime('now')").all();
}

export function saveBillingEvent({ id, tenantId, eventType, payloadJson, status = 'received' }) {
  const result = db.prepare(`
    INSERT OR IGNORE INTO billing_events(id, tenant_id, event_type, payload_json, status)
    VALUES (@id, @tenantId, @eventType, @payloadJson, @status)
  `).run({ id, tenantId, eventType, payloadJson, status });
  return result.changes > 0;
}

export function updateBillingEventStatus(id, status) {
  db.prepare('UPDATE billing_events SET status=? WHERE id=?').run(status, id);
}

export function listBillingEvents(tenantId = 'default', limit = 20) {
  return db.prepare('SELECT id, tenant_id, event_type, status, created_at FROM billing_events WHERE tenant_id=? ORDER BY created_at DESC LIMIT ?').all(tenantId, limit);
}

export function getBillingEvent(id) {
  return db.prepare('SELECT id, tenant_id, event_type, status, created_at FROM billing_events WHERE id=?').get(id);
}

export function enqueueBillingWebhook({ id, tenantId, eventType, payloadJson }) {
  db.prepare(`
    INSERT INTO billing_webhook_queue(id, tenant_id, event_type, payload_json)
    VALUES (@id, @tenantId, @eventType, @payloadJson)
  `).run({ id, tenantId, eventType, payloadJson });
}

export function listDueBillingWebhookQueue(limit = 20) {
  return db.prepare(`
    SELECT id, tenant_id, event_type, payload_json, attempts
    FROM billing_webhook_queue
    WHERE status IN ('pending', 'retry')
      AND datetime(next_attempt_at) <= datetime('now')
    ORDER BY datetime(next_attempt_at) ASC
    LIMIT ?
  `).all(limit);
}

export function markBillingWebhookSent(id) {
  db.prepare(`
    UPDATE billing_webhook_queue
    SET status='sent', updated_at=datetime('now')
    WHERE id=?
  `).run(id);
}

export function markBillingWebhookRetry(id, attempts, nextAttemptAt, lastError) {
  db.prepare(`
    UPDATE billing_webhook_queue
    SET status='retry', attempts=?, next_attempt_at=?, last_error=?, updated_at=datetime('now')
    WHERE id=?
  `).run(attempts, nextAttemptAt, String(lastError || '').slice(0, 500), id);
}

export function markBillingWebhookFailed(id, attempts, lastError) {
  db.prepare(`
    UPDATE billing_webhook_queue
    SET status='failed', attempts=?, last_error=?, updated_at=datetime('now')
    WHERE id=?
  `).run(attempts, String(lastError || '').slice(0, 500), id);
}

export function listBillingWebhookQueue(tenantId = 'default', status = 'all', limit = 20) {
  if (status === 'all') {
    return db.prepare(`
      SELECT id, tenant_id, event_type, status, attempts, next_attempt_at, last_error, created_at, updated_at
      FROM billing_webhook_queue
      WHERE tenant_id=?
      ORDER BY datetime(created_at) DESC
      LIMIT ?
    `).all(tenantId, limit);
  }
  return db.prepare(`
    SELECT id, tenant_id, event_type, status, attempts, next_attempt_at, last_error, created_at, updated_at
    FROM billing_webhook_queue
    WHERE tenant_id=? AND status=?
    ORDER BY datetime(created_at) DESC
    LIMIT ?
  `).all(tenantId, status, limit);
}

export function getBillingWebhookQueueStats(tenantId = 'default') {
  const rows = db.prepare(`
    SELECT status, COUNT(*) c
    FROM billing_webhook_queue
    WHERE tenant_id=?
    GROUP BY status
  `).all(tenantId);
  return rows.reduce((acc, r) => {
    acc[r.status] = r.c;
    return acc;
  }, { pending: 0, retry: 0, sent: 0, failed: 0 });
}

export function requeueFailedBillingWebhook(id, tenantId = 'default') {
  const result = db.prepare(`
    UPDATE billing_webhook_queue
    SET status='pending', attempts=0, next_attempt_at=datetime('now'), last_error=NULL, updated_at=datetime('now')
    WHERE id=? AND tenant_id=? AND status='failed'
  `).run(id, tenantId);
  return result.changes > 0;
}
