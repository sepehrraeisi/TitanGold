/**
 * Stale-executor containment.
 * Broker denial is insufficient: the workspace is made non-writable and the
 * recorded executor process group is terminated.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { s5RuntimePaths } from './osPrincipal.js';

function chmodTree(root, mode) {
  if (!existsSync(root)) return;
  execFileSync('chmod', ['-R', mode, root], { timeout: 15_000 });
}

export function containmentRecordPath(slot, paths = s5RuntimePaths()) {
  return path.join(paths.containmentDir, `slot-${slot}.json`);
}

export function readContainment(slot, paths = s5RuntimePaths()) {
  const filePath = containmentRecordPath(slot, paths);
  if (!existsSync(filePath)) return null;
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

export function recordExecutor(slot, record, paths = s5RuntimePaths()) {
  mkdirSync(paths.containmentDir, { recursive: true, mode: 0o700 });
  writeFileSync(containmentRecordPath(slot, paths), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
}

export function restoreWorkspaceWritable(worktreePath) {
  if (!existsSync(worktreePath)) return;
  chmodTree(worktreePath, 'u+rwX');
}

export function restoreSuccessorWorktree({ slot, worktreePath, principalId } = {}) {
  const paths = s5RuntimePaths();
  if (!worktreePath || !existsSync(worktreePath)) {
    return { ok: false, code: 'WORKTREE_MISSING' };
  }
  chmodTree(worktreePath, 'u+rwX');
  execFileSync('chmod', ['0700', worktreePath], { timeout: 15_000 });
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  if (principalId && uid === 0 && process.env.TECP_S5_ISOLATED_TEST !== '1') {
    execFileSync('chown', ['-R', `${principalId}:tecp-s5`, worktreePath], { timeout: 30_000 });
  }
  const recordPath = containmentRecordPath(slot, paths);
  const previous = readContainment(slot, paths);
  if (existsSync(recordPath)) {
    writeFileSync(recordPath, `${JSON.stringify({
      kind: 'S5_SUCCESSOR_WORKTREE_RESTORED',
      slot,
      worktreePath,
      previous,
      workspaceWritable: true,
      atMs: Date.now(),
    }, null, 2)}\n`, { mode: 0o600 });
  }
  return { ok: true, code: 'RESTORED', slot, worktreePath };
}

export function containStaleExecutor({
  slot,
  worktreePath,
  pid = null,
  reason,
  nowMs = Date.now(),
} = {}) {
  const paths = s5RuntimePaths();
  mkdirSync(paths.containmentDir, { recursive: true, mode: 0o700 });
  let killed = false;
  if (Number.isInteger(pid) && pid > 1) {
    try {
      process.kill(-pid, 'SIGKILL');
      killed = true;
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
        killed = true;
      } catch {
        killed = false;
      }
    }
  }
  if (worktreePath && existsSync(worktreePath)) {
    chmodTree(worktreePath, 'a-w');
  }
  const record = {
    kind: 'S5_STALE_EXECUTOR_CONTAINMENT',
    slot,
    worktreePath,
    pid: pid || null,
    killed,
    workspaceWritable: false,
    reason: reason || 'LEASE_OR_AUTHORITY_LOSS',
    atMs: nowMs,
  };
  recordExecutor(slot, record, paths);
  return { ok: true, code: 'CONTAINED', record };
}

export function assertWorkspaceMutable(worktreePath) {
  if (!existsSync(worktreePath)) {
    return { ok: false, code: 'WORKTREE_MISSING' };
  }
  try {
    chmodSync(worktreePath, 0o755);
    return { ok: true, code: 'OK' };
  } catch (err) {
    return { ok: false, code: 'WORKSPACE_NOT_WRITABLE', message: err.message };
  }
}
