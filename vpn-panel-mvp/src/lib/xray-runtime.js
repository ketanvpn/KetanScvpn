import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const CONFIG_PATH = process.env.XRAY_CONFIG_PATH || '/usr/local/etc/xray/config.json';
const XRAY_SERVICE = process.env.XRAY_SERVICE || 'xray';
const XRAY_APPLY = String(process.env.XRAY_APPLY || 'true').toLowerCase() === 'true';

function toTs(s) {
  return new Date(String(s || '').replace(' ', 'T') + 'Z').getTime();
}

function activeRows(rows = []) {
  const now = Date.now();
  return rows.filter((r) => String(r.status || '').toUpperCase() === 'ACTIVE' && toTs(r.expires_at) > now);
}

function ensureInbound(config, { tag, port, protocol, path }) {
  config.inbounds ||= [];
  let inbound = config.inbounds.find((x) => x.tag === tag);
  if (!inbound) {
    inbound = {
      tag,
      listen: '127.0.0.1',
      port,
      protocol,
      settings: {},
      streamSettings: { network: 'ws', wsSettings: { path } },
    };
    config.inbounds.push(inbound);
  }
  inbound.listen = '127.0.0.1';
  inbound.port = port;
  inbound.protocol = protocol;
  inbound.streamSettings ||= { network: 'ws', wsSettings: { path } };
  inbound.streamSettings.network = 'ws';
  inbound.streamSettings.wsSettings ||= {};
  inbound.streamSettings.wsSettings.path = path;
  return inbound;
}

export function applyXrayAccounts({ vlessRows = [], vmessRows = [] }) {
  if (!XRAY_APPLY) return { applied: false, reason: 'XRAY_APPLY=false' };
  if (!fs.existsSync(CONFIG_PATH)) throw new Error(`xray config not found: ${CONFIG_PATH}`);

  const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
  const config = JSON.parse(raw);

  const vlessInbound = ensureInbound(config, { tag: 'vless-ws', port: 10000, protocol: 'vless', path: '/vless' });
  const vmessInbound = ensureInbound(config, { tag: 'vmess-ws', port: 10001, protocol: 'vmess', path: '/vmess' });

  vlessInbound.settings ||= {};
  vlessInbound.settings.decryption = 'none';
  vlessInbound.settings.clients = activeRows(vlessRows).map((r) => ({ id: r.uuid, email: `${r.username}@panel` }));

  vmessInbound.settings ||= {};
  vmessInbound.settings.clients = activeRows(vmessRows).map((r) => ({ id: r.uuid, alterId: 0, email: `${r.username}@panel` }));

  const tmp = `${CONFIG_PATH}.tmp`;
  const bak = `${CONFIG_PATH}.bak`;
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2));
  fs.copyFileSync(CONFIG_PATH, bak);
  fs.renameSync(tmp, CONFIG_PATH);

  execFileSync('systemctl', ['restart', XRAY_SERVICE], { stdio: 'pipe' });
  return {
    applied: true,
    counts: { vless: vlessInbound.settings.clients.length, vmess: vmessInbound.settings.clients.length },
    configPath: CONFIG_PATH,
  };
}
