/**
 * Root-only S5 slot launcher.
 * Fixed executable paths and validated argument schemas. No shell interpolation.
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { s5RuntimePaths, slotById } from './osPrincipal.js';
import { requireLiveInstallationBaseline } from './installationBaseline.js';

const launched = new Map();

function launchRecordPath(paths, taskId) {
  return path.join(paths.dataDir, 'slot-launches', `${taskId}.json`);
}

export function sanitizedLauncherEnv(paths) {
  return {
    PATH: `${path.dirname(paths.nodeBin)}:/usr/bin:/bin`,
    HOME: '/tmp',
    USER: 'root',
    LOGNAME: 'root',
  };
}

export function buildLaunchArgv({ slot, taskId, paths = s5RuntimePaths() } = {}) {
  if (!Number.isInteger(slot) || slot < 1 || slot > 5) {
    return { ok: false, code: 'SLOT_SCHEMA_INVALID' };
  }
  if (typeof taskId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(taskId)) {
    return { ok: false, code: 'TASK_SCHEMA_INVALID' };
  }
  const binding = slotById(slot, paths);
  if (!binding) return { ok: false, code: 'SLOT_NOT_GRANT_AUTHORIZED' };
  return {
    ok: true,
    executable: paths.wrapperPath,
    argv: [
      String(slot),
      paths.nodeBin,
      `${paths.snapshotRoot}/tecp-s5-runtime/src/cli.js`,
      'run-session',
      '--slot',
      String(slot),
      '--task-id',
      taskId,
      '--operational',
      'true',
    ],
  };
}

export function selectIdleAuthorizedSlot({ occupiedSlots = [], preferredSlot = 1 } = {}) {
  const occupied = new Set(occupiedSlots);
  if (!occupied.has(preferredSlot)) return preferredSlot;
  for (let slot = 1; slot <= 5; slot += 1) {
    if (!occupied.has(slot)) return slot;
  }
  return null;
}

export async function launchAuthorizedSlotSession({
  taskId,
  slot = null,
  occupiedSlots = [],
  spawnImpl = spawn,
  nowMs = Date.now(),
} = {}) {
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  const paths = s5RuntimePaths();
  if (!paths.isolated && uid !== 0) {
    return { ok: false, code: 'LAUNCHER_REQUIRES_ROOT' };
  }
  const baseline = requireLiveInstallationBaseline(paths);
  if (!baseline.ok) {
    return { ok: false, code: baseline.code || 'INSTALLATION_BASELINE_REQUIRED' };
  }
  try {
    const grant = JSON.parse(readFileSync(paths.grantPath, 'utf8'));
    const tasks = grant && grant.claims && Array.isArray(grant.claims.tasks) ? grant.claims.tasks : [];
    if (tasks.length > 0 && !tasks.some((row) => row && row.taskId === taskId)) {
      return { ok: false, code: 'GRANT_TASK_MISMATCH' };
    }
  } catch {
    return { ok: false, code: 'EXECUTION_GRANT_REQUIRED' };
  }
  const chosen = slot || selectIdleAuthorizedSlot({
    occupiedSlots,
    preferredSlot: taskId === 'tecp-s5-e2e-001' ? 1 : 1,
  });
  if (!chosen) return { ok: false, code: 'NO_IDLE_GRANT_AUTHORIZED_SLOT' };
  const built = buildLaunchArgv({ slot: chosen, taskId, paths });
  if (!built.ok) return built;
  const recordFile = launchRecordPath(paths, taskId);
  if (existsSync(recordFile) || launched.has(taskId)) {
    return { ok: false, code: 'DUPLICATE_DISPATCH_REJECTED', taskId };
  }
  mkdirSync(path.dirname(recordFile), { recursive: true, mode: 0o700 });
  const record = {
    kind: 'S5_SLOT_LAUNCH_RECORD',
    taskId,
    slot: chosen,
    launchedAtMs: nowMs,
    executable: built.executable,
    argv: built.argv,
    state: 'LAUNCH_ATTEMPTED',
  };
  writeFileSync(recordFile, `${JSON.stringify(record, null, 2)}\n`);
  launched.set(taskId, record);

  const child = spawnImpl(built.executable, built.argv, {
    env: sanitizedLauncherEnv(paths),
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
    detached: paths.isolated !== true,
  });
  return await new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      resolve(payload);
    };
    if (child.stdout) child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    if (child.stderr) child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', (err) => {
      const next = { ...record, state: 'LAUNCH_FAILED', message: err.message };
      writeFileSync(recordFile, `${JSON.stringify(next, null, 2)}\n`);
      launched.set(taskId, next);
      finish({
        ok: false,
        code: 'SLOT_LAUNCH_FAILED',
        taskId,
        slot: chosen,
        message: err.message,
        intentPreserved: true,
        invocationBoundaryReached: true,
      });
    });
    child.on('close', (code) => {
      if (settled) {
        const next = {
          ...record,
          state: code === 0 ? 'SESSION_EXITED' : 'SESSION_FAILED',
          exitCode: code,
        };
        writeFileSync(recordFile, `${JSON.stringify(next, null, 2)}\n`);
        launched.set(taskId, next);
        return;
      }
      const next = {
        ...record,
        state: code === 0 ? 'LAUNCHED' : 'LAUNCH_FAILED',
        exitCode: code,
      };
      writeFileSync(recordFile, `${JSON.stringify(next, null, 2)}\n`);
      launched.set(taskId, next);
      finish({
        ok: code === 0,
        code: code === 0 ? 'SLOT_SESSION_LAUNCHED' : 'SLOT_LAUNCH_FAILED',
        taskId,
        slot: chosen,
        argv: built.argv,
        executable: built.executable,
        stdout,
        stderr,
        invocationBoundaryReached: true,
      });
    });
    setTimeout(() => {
      if (settled) return;
      const next = { ...record, state: 'LAUNCHED', pid: child.pid || null };
      writeFileSync(recordFile, `${JSON.stringify(next, null, 2)}\n`);
      launched.set(taskId, next);
      if (typeof child.unref === 'function' && paths.isolated !== true) child.unref();
      finish({
        ok: true,
        code: 'SLOT_SESSION_LAUNCHED',
        taskId,
        slot: chosen,
        argv: built.argv,
        executable: built.executable,
        stdout,
        stderr,
        pid: child.pid || null,
        invocationBoundaryReached: true,
      });
    }, 50);
  });
}

export function readLaunchRecord(taskId, paths = s5RuntimePaths()) {
  const file = launchRecordPath(paths, taskId);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8'));
}
