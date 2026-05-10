import { execFileSync } from 'node:child_process';

const dryRun = String(process.env.DRY_RUN || 'true').toLowerCase() === 'true';

function run(cmd, args = [], input = undefined) {
  if (dryRun) return { dryRun: true, cmd, args };
  execFileSync(cmd, args, { stdio: 'pipe', input });
  return { dryRun: false, cmd, args };
}

export function createOrUpdateLinuxUser(username, password) {
  try {
    run('id', [username]);
  } catch {
    run('useradd', ['-m', '-d', `/home/${username}`, '-s', '/bin/bash', username]);
  }
  run('chpasswd', [], `${username}:${password}\n`);
  run('passwd', ['-u', username]);
}

export function lockLinuxUser(username) {
  run('passwd', ['-l', username]);
}

export function deleteLinuxUser(username) {
  run('userdel', ['-r', username]);
}
