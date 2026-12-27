/**
 * Root-only S5 slot launcher.
 * Fixed executable paths and validated argument schemas. No shell interpolation.
 */

import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  fsyncSync,
  renameSync,
} from 'node:fs';
import path from 'node:path';
import { s5RuntimePaths, slotById } from './osPrincipal.js';
import { requireLiveInstallationBaseline } from './installationBaseline.js';
import { verifyFrozenPrestartManifest, hashFrozenManifest } from './frozenManifest.js';
import { findGrantedSlot, verifyS5MissionGrant } from './missionGrant.js';
import { loadJtiSetsOrDeny } from './jtiLog.js';
import { readSessionInstructionFile } from './sessionInstruction.js';

function occupancyRoot(paths) {
  return paths.controlDir;
}

function launchRecordPath(paths, taskId) {
  return path.join(occupancyRoot(paths), 'slot-launches', `${taskId}.json`);
}

function slotLockPath(paths, slot) {
  return path.join(occupancyRoot(paths), 'slot-locks', `slot-${slot}.lock`);
}

function acquireSlotLock(paths, slot, taskId) {
  mkdirSync(path.dirname(slotLockPath(paths, slot)), { recursive: true, mode: 0o700 });
  try {
    const fd = openSync(slotLockPath(paths, slot), 'wx', 0o600);
    writeFileSync(fd, `${JSON.stringify({ slot, taskId, atMs: Date.now() })}\n`);
    closeSync(fd);
    return true;
  } catch (err) {
    if (err && err.code === 'EEXIST') return false;
    throw err;
  }
}

function releaseSlotLock(paths, slot) {
  try {
    unlinkSync(slotLockPath(paths, slot));
  } catch {
    // lock already released
  }
}

function dispatchIntentPath(paths, taskId) {
  return path.join(paths.dataDir, 'dispatch-intents', `${taskId}.json`);
}

export function sanitizedLauncherEnv(paths) {
  const env = {
    PATH: `${path.dirname(paths.nodeBin)}:/usr/sbin:/usr/bin:/bin`,
    HOME: '/tmp',
    USER: 'root',
    LOGNAME: 'root',
  };
  if (paths.isolated) {
    env.TECP_S5_ISOLATED_TEST = '1';
    env.TECP_S5_TEST_ROOT = paths.stateDir;
    env.TECP_S5_TEST_BASELINE_SHA = paths.baselineSha;
    env.TECP_S5_SOCKET = paths.socketPath;
    env.TECP_S5_NODE = paths.nodeBin;
    if (process.env.TECP_S5_PROVIDER_SUBSTITUTE === '1') {
      env.TECP_S5_PROVIDER_SUBSTITUTE = '1';
    }
    if (process.env.TECP_S5_CHECKSUM_ROUNDS) {
      env.TECP_S5_CHECKSUM_ROUNDS = process.env.TECP_S5_CHECKSUM_ROUNDS;
    }
    if (process.env.TECP_S5_TASK_OUTPUT) {
      env.TECP_S5_TASK_OUTPUT = process.env.TECP_S5_TASK_OUTPUT;
    }
  }
  return env;
}

export function buildLaunchArgv({ slot, taskId, paths = s5RuntimePaths() } = {}) {
  if (!Number.isInteger(slot) || slot < 1 || slot > 5) {
    return { ok: false, code: 'SLOT_SCHEMA_INVALID' };
  }
  if (typeof taskId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(taskId)) {
    return { ok: false, code: 'TASK_SCHEMA_INVALID' };
  }
  const binding = slotById(slot, paths);
  if (!binding) return { ok: false, code: 'SLOT_NOT_REGISTERED' };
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

function loadJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function grantAuthorizedSlots(grant, paths) {
  const slots = Array.isArray(grant.sessionSlots) ? grant.sessionSlots : [];
  return slots
    .map((entry) => {
      const binding = slotById(entry && entry.slot, paths);
      if (!binding) return null;
      return findGrantedSlot(grant, {
        slot: binding.slot,
        principalId: binding.principalId,
        sessionId: binding.sessionId,
        worktreePath: binding.worktreePath,
      });
    })
    .filter(Boolean)
    .map((entry) => entry.slot);
}

export function observeOccupiedSlots(paths = s5RuntimePaths()) {
  const occupied = new Set();
  const lockDir = path.join(occupancyRoot(paths), 'slot-locks');
  if (existsSync(lockDir)) {
    for (const name of readdirSync(lockDir)) {
      const match = String(name).match(/^slot-([1-5])\.lock$/);
      if (match) occupied.add(Number(match[1]));
    }
  }
  const launchDir = path.join(occupancyRoot(paths), 'slot-launches');
  if (existsSync(launchDir)) {
    for (const name of readdirSync(launchDir)) {
      if (!name.endsWith('.json')) continue;
      const record = loadJson(path.join(launchDir, name));
      if (!record || !record.slot) continue;
      if (['LAUNCH_ATTEMPTED', 'PROCESS_STARTED', 'SESSION_ESTABLISHED', 'RUNNING'].includes(record.state)) {
        occupied.add(record.slot);
      }
    }
  }
  if (existsSync(paths.reservationDir)) {
    for (const name of readdirSync(paths.reservationDir)) {
      if (!name.endsWith('.json')) continue;
      const record = loadJson(path.join(paths.reservationDir, name));
      if (record && record.released !== true && Number.isInteger(record.slot)) {
        occupied.add(record.slot);
      }
    }
  }
  const tasksDir = path.join(paths.dataDir, 'tasks');
  if (existsSync(tasksDir)) {
    for (const name of readdirSync(tasksDir)) {
      if (!name.endsWith('.json')) continue;
      const task = loadJson(path.join(tasksDir, name));
      if (!task || !['CLAIMED', 'PREPARED', 'RUNNING'].includes(task.status)) continue;
      const match = String(task.actorId || '').match(/^tecp-s5-([1-5])$/);
      if (match) occupied.add(Number(match[1]));
    }
  }
  return [...occupied].sort((a, b) => a - b);
}

export function selectIdleAuthorizedSlot({
  occupiedSlots = [],
  authorizedSlots = [],
  preferredSlot = 1,
} = {}) {
  const occupied = new Set(occupiedSlots);
  const authorized = authorizedSlots.length > 0 ? authorizedSlots : [];
  if (authorized.includes(preferredSlot) && !occupied.has(preferredSlot)) return preferredSlot;
  for (const slot of authorized) {
    if (!occupied.has(slot)) return slot;
  }
  return null;
}

function fsyncDirectory(dirPath) {
  const dirFd = openSync(dirPath, 'r');
  try {
    fsyncSync(dirFd);
  } finally {
    closeSync(dirFd);
  }
}

function durableWriteFile(filePath, contents, { exclusive = false, mode = 0o600 } = {}) {
  const dirPath = path.dirname(filePath);
  mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  const flags = exclusive ? 'wx' : 'w';
  const fd = openSync(filePath, flags, mode);
  try {
    writeFileSync(fd, contents);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  fsyncDirectory(dirPath);
}

function exclusiveReserve(recordFile, record) {
  try {
    durableWriteFile(recordFile, `${JSON.stringify(record, null, 2)}\n`, { exclusive: true });
    return { ok: true };
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      return { ok: false, code: 'DUPLICATE_DISPATCH_REJECTED' };
    }
    throw err;
  }
}

function writeRecord(recordFile, record) {
  const dirPath = path.dirname(recordFile);
  const tmpPath = `${recordFile}.${process.pid}.${Date.now()}.tmp`;
  durableWriteFile(tmpPath, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(tmpPath, recordFile);
  fsyncDirectory(dirPath);
}

export async function launchAuthorizedSlotSession({
  taskId,
  slot = null,
  occupiedSlots = null,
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
  let grant;
  try {
    const envelope = JSON.parse(readFileSync(paths.grantPath, 'utf8'));
    const jtis = loadJtiSetsOrDeny();
    if (!jtis.ok) return { ok: false, code: jtis.code };
    const verified = verifyS5MissionGrant(envelope, { allowReplay: true }, {
      consumedJtis: jtis.consumedJtis,
      revokedJtis: jtis.revokedJtis,
    });
    if (!verified.ok) {
      return { ok: false, code: verified.decision || verified.code || 'GRANT_VERIFICATION_FAILED' };
    }
    grant = verified.grant;
    const tasks = Array.isArray(grant.tasks) ? grant.tasks : [];
    if (tasks.length > 0 && !tasks.some((row) => row && row.taskId === taskId)) {
      return { ok: false, code: 'GRANT_TASK_MISMATCH' };
    }
    const freeze = loadJson(paths.frozenManifestPath);
    if (!freeze) return { ok: false, code: 'FROZEN_MANIFEST_HASH_REQUIRED' };
    if (hashFrozenManifest(freeze) !== grant.frozenManifestSha256) {
      return { ok: false, code: 'FROZEN_MANIFEST_HASH_MISMATCH' };
    }
    const liveFreeze = verifyFrozenPrestartManifest(grant.frozenManifestSha256);
    if (!liveFreeze.ok) {
      return { ok: false, code: liveFreeze.code || 'DENY_FROZEN_MANIFEST_MISMATCH' };
    }
  } catch {
    return { ok: false, code: 'EXECUTION_GRANT_REQUIRED' };
  }
  const intent = loadJson(dispatchIntentPath(paths, taskId));
  if (!intent || intent.kind !== 'S5_DISPATCH_INTENT' || intent.taskId !== taskId) {
    return { ok: false, code: 'DISPATCH_INTENT_REQUIRED' };
  }
  const authorization = loadJson(path.join(paths.controlDir, 'dispatch-authorizations', `${taskId}.json`));
  if (!authorization || authorization.kind !== 'S5_DISPATCH_AUTHORIZATION'
    || authorization.taskId !== taskId || authorization.recordedBy !== 'ROOT_BRIDGE'
    || !authorization.fencingToken) {
    return { ok: false, code: 'DISPATCH_AUTHORIZATION_REQUIRED' };
  }
  if (authorization.grantJti && grant.jti && authorization.grantJti !== grant.jti) {
    return { ok: false, code: 'GRANT_JTI_MISMATCH' };
  }
  const task = loadJson(path.join(paths.dataDir, 'tasks', `${taskId}.json`));
  if (!task || task.taskId !== taskId) {
    return { ok: false, code: 'TASK_REQUIRED' };
  }
  if (task.status !== 'PENDING') {
    return { ok: false, code: 'LAUNCH_REQUIRES_PENDING_TASK', status: task.status };
  }
  const grantJti = grant.jti || grant.grantId;
  const expectedFence = (task.lease && task.lease.leaseKey) || `${grantJti}:${taskId}`;
  if (authorization.fencingToken !== expectedFence) {
    return { ok: false, code: 'FENCING_TOKEN_MISMATCH' };
  }
  if (intent.fencingToken && intent.fencingToken !== authorization.fencingToken
    && (!task.lease || intent.fencingToken !== task.lease.leaseKey)) {
    return { ok: false, code: 'FENCING_TOKEN_MISMATCH' };
  }
  const authorizedSlots = grantAuthorizedSlots(grant, paths);
  if (authorizedSlots.length === 0) {
    return { ok: false, code: 'NO_GRANT_AUTHORIZED_SLOT' };
  }
  const observedOccupied = observeOccupiedSlots(paths);
  const occupied = Array.isArray(occupiedSlots)
    ? [...new Set([...occupiedSlots, ...observedOccupied])]
    : observedOccupied;
  const candidates = slot
    ? [slot]
    : authorizedSlots.filter((entry) => !occupied.includes(entry));
  if (slot && !authorizedSlots.includes(slot)) {
    return { ok: false, code: 'SLOT_NOT_GRANT_AUTHORIZED' };
  }
  let chosen = null;
  for (const candidate of (slot ? candidates : [
    ...((!occupied.includes(1) && authorizedSlots.includes(1)) ? [1] : []),
    ...candidates.filter((entry) => entry !== 1),
  ])) {
    if (!authorizedSlots.includes(candidate) || occupied.includes(candidate)) continue;
    if (acquireSlotLock(paths, candidate, taskId)) {
      chosen = candidate;
      break;
    }
  }
  if (!chosen) return { ok: false, code: slot ? 'SLOT_OCCUPIED' : 'NO_IDLE_GRANT_AUTHORIZED_SLOT', slot: slot || null };
  const built = buildLaunchArgv({ slot: chosen, taskId, paths });
  if (!built.ok) {
    releaseSlotLock(paths, chosen);
    return built;
  }
  const recordFile = launchRecordPath(paths, taskId);
  const record = {
    kind: 'S5_SLOT_LAUNCH_RECORD',
    requestId: intent.requestId || null,
    taskId,
    slot: chosen,
    launchedAtMs: nowMs,
    executable: built.executable,
    argv: built.argv,
    grantJti: grant.jti || grant.grantId || null,
    fencingToken: authorization.fencingToken,
    dispatchIntentBound: true,
    state: 'LAUNCH_ATTEMPTED',
    sessionEstablished: false,
    providerSessionSuccessful: false,
  };
  const existingInstruction = readSessionInstructionFile(taskId, paths);
  if (!existingInstruction.ok) {
    releaseSlotLock(paths, chosen);
    return { ok: false, code: existingInstruction.code || 'SESSION_INSTRUCTION_MISSING', taskId };
  }
  record.instructionDigest = existingInstruction.instruction.digest;
  const reserved = exclusiveReserve(recordFile, record);
  if (!reserved.ok) {
    releaseSlotLock(paths, chosen);
    return { ok: false, code: reserved.code, taskId };
  }

  const child = spawnImpl(built.executable, built.argv, {
    env: sanitizedLauncherEnv(paths),
    stdio: ['ignore', 'ignore', 'ignore'],
    shell: false,
    detached: true,
  });
  return await new Promise((resolve) => {
    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      resolve(payload);
    };
    const correlation = {
      requestId: record.requestId,
      grantJti: record.grantJti,
      fencingToken: record.fencingToken,
      instructionDigest: record.instructionDigest,
    };
    child.on('error', (err) => {
      const next = {
        ...record,
        state: 'LAUNCH_FAILED',
        message: err.message,
        sessionEstablished: false,
        providerSessionSuccessful: false,
      };
      writeRecord(recordFile, next);
      releaseSlotLock(paths, chosen);
      finish({
        ok: false,
        code: 'SLOT_LAUNCH_FAILED',
        taskId,
        slot: chosen,
        state: 'LAUNCH_FAILED',
        message: err.message,
        intentPreserved: true,
        invocationBoundaryReached: true,
        sessionEstablished: false,
        providerSessionSuccessful: false,
        ...correlation,
      });
    });
    child.on('close', (code) => {
      const next = {
        ...record,
        state: code === 0 ? 'PROCESS_EXITED' : 'LAUNCH_FAILED',
        exitCode: code,
        sessionEstablished: false,
        providerSessionSuccessful: false,
      };
      writeRecord(recordFile, next);
      releaseSlotLock(paths, chosen);
      if (settled) return;
      finish({
        ok: false,
        code: code === 0 ? 'SLOT_PROCESS_EXITED' : 'SLOT_LAUNCH_FAILED',
        taskId,
        slot: chosen,
        state: next.state,
        argv: built.argv,
        executable: built.executable,
        invocationBoundaryReached: true,
        sessionEstablished: false,
        providerSessionSuccessful: false,
        ...correlation,
      });
    });
    setTimeout(() => {
      if (settled) return;
      const next = {
        ...record,
        state: 'PROCESS_STARTED',
        pid: child.pid || null,
        sessionEstablished: false,
        providerSessionSuccessful: false,
      };
      writeRecord(recordFile, next);
      if (typeof child.unref === 'function') child.unref();
      finish({
        ok: true,
        code: 'SLOT_PROCESS_STARTED',
        taskId,
        slot: chosen,
        state: 'PROCESS_STARTED',
        argv: built.argv,
        executable: built.executable,
        pid: child.pid || null,
        invocationBoundaryReached: true,
        sessionEstablished: false,
        providerSessionSuccessful: false,
        ...correlation,
      });
    }, 50);
  });
}

export function readLaunchRecord(taskId, paths = s5RuntimePaths()) {
  const file = launchRecordPath(paths, taskId);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8'));
}
