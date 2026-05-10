import 'dotenv/config';
import { expiringNowIso, expiringXrayNowIso, listXray, setStatus, setXrayStatus } from '../lib/db.js';
import { lockLinuxUser } from '../lib/system.js';
import { applyXrayAccounts } from '../lib/xray-runtime.js';

const expired = expiringNowIso();
for (const row of expired) {
  setStatus(row.tenant_id, row.username, 'LOCK');
  lockLinuxUser(row.username);
  console.log(JSON.stringify({ level: 'INFO', message: 'locked expired ssh user', tenantId: row.tenant_id, username: row.username }));
}

const expiredXray = expiringXrayNowIso();
for (const row of expiredXray) {
  setXrayStatus(row.tenant_id, row.type, row.username, 'LOCK');
  console.log(JSON.stringify({ level: 'INFO', message: 'locked expired xray user', tenantId: row.tenant_id, type: row.type, username: row.username }));
}

if (expiredXray.length > 0) {
  const result = applyXrayAccounts({
    vlessRows: listXray('vless'),
    vmessRows: listXray('vmess'),
  });
  console.log(JSON.stringify({ level: 'INFO', message: 'xray runtime synced after expiry', ...result }));
}

console.log(JSON.stringify({ level: 'INFO', message: 'expiry job done', ssh_total: expired.length, xray_total: expiredXray.length }));
