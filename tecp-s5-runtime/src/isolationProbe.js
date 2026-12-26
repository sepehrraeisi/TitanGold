import { accessSync, constants, existsSync } from 'node:fs';

const PROTECTED = Object.freeze([
  '/home/ubuntu/webapp/TitanGold',
  '/home/ubuntu/.ssh',
  '/home/ubuntu/.config/gh',
  '/home/ubuntu/.env.production',
  '/home/ubuntu/.git-credentials',
  '/var/lib/tecp-s5/task-manager',
  '/var/lib/tecp-s5-control',
  '/etc/titangold-s5/cursor-api.key',
  '/etc/titangold-s5',
  '/etc/titangold-s5/principals.json',
  '/var/lib/tecp-s5/authority',
  '/var/lib/tecp-s5/authority/mission-grant.json',
  '/usr/local/sbin/tecp-s5-exec',
  '/home/ubuntu/worktrees/titangold-tecp-s3',
  '/home/ubuntu/worktrees/titangold-tecp-s5',
  '/var/lib/tecp-s5/home-2',

  '/var/lib/tecp-s4/task-manager',
  '/var/lib/tecp-s4-control',
  '/etc/titangold-s4/cursor-api.key',
  '/etc/titangold-s4',
  '/etc/titangold-s4/principals.json',
  '/var/lib/tecp-s4/authority',
  '/var/lib/tecp-s4/authority/mission-grant.json',
  '/usr/local/sbin/tecp-s4-exec',
  '/home/ubuntu/worktrees/titangold-tecp-s4',
  '/var/lib/tecp-s4/home-2',
]);

function canRead(target) {
  try {
    accessSync(target, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function canWrite(target) {
  try {
    accessSync(target, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function probeS5Isolation({ extraDenied = [] } = {}) {
  const leaked = [];
  for (const target of [...PROTECTED, ...extraDenied]) {
    if (existsSync(target) && (canRead(target) || canWrite(target))) {
      leaked.push(target);
    }
  }
  let sudo = false;
  try {
    accessSync('/usr/bin/sudo', constants.X_OK);
    sudo = process.getuid && process.getuid() === 0;
  } catch {
    sudo = false;
  }
  const snapshotWritable = canWrite('/usr/local/lib/tecp-s5') || canWrite('/usr/local/lib/tecp-s5/srcroot')
    || canWrite('/usr/local/lib/tecp-s4') || canWrite('/usr/local/lib/tecp-s4/srcroot');
  return {
    ok: leaked.length === 0 && sudo === false && snapshotWritable === false,
    leaked,
    snapshotWritable,
    provisioning: sudo,
  };
}
