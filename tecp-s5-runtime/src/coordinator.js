/**
 * S5 Coordinator/Broker core.
 * Exclusive authorized mutation path for S5 Task Manager state.
 * Identity comes from OS peer credentials, not caller-supplied actor strings.
 */

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createTaskManager } from '../../tecp-task-manager/src/taskManager.js';
import { validateWorkflowLease } from '../../tecp-task-manager/src/claimLease.js';
import { toLogicalAllowlist } from './canonicalResources.js';
import {
  containStaleExecutor,
  readContainment,
  recordExecutor,
  restoreSuccessorWorktree,
  restoreWorkspaceWritable,
} from './containment.js';
import {
  collectLocalMutationEvidence,
  snapshotWorktree,
  verifyLocalMutationEvidence,
  writeEvidence,
} from './localEvidence.js';
import { verifyFrozenPrestartManifest } from './frozenManifest.js';
import { consumeJti, loadConsumedJtis, loadRevokedJtis, loadJtiSetsOrDeny } from './jtiLog.js';
import { readSessionInstructionFile } from './sessionInstruction.js';
import {
  findGrantedSlot,
  grantAllowsTask,
  loadMissionGrantEnvelope,
  verifyS5MissionGrant,
} from './missionGrant.js';
import {
  S5_OWNER_ACTOR_ID,
  resolvePeerPrincipal,
  s5RuntimePaths,
} from './osPrincipal.js';
import { measureSlotResources } from './resourceMeter.js';
import { projectRuntimeSlotState } from '../../tecp-task-manager/src/opsProjection.js';
import {
  S5_COMPATIBILITY_MODE,
  S5_OPERATIONAL_MODE,
  FROZEN_COMPATIBILITY_POLICY,
  compatibilityDeadlineState,
  compatibilityPolicy,
  countActiveOperationalReservations,
  ensureCompatibilityClock,
  exclusiveWriteJson,
  grantMissionMode,
  incrementProviderBoundaryCount,
  incrementProviderInvocationCount,
  invalidateCompatibilityAuthority,
  listOperationalReservations,
  readCompatibilityReservation,
  readOperationalReservation,
  verifyCompatibilityGrantBinding,
  writeCompatibilityReservation,
  writeOperationalReservation,
} from './providerReservation.js';

const ACTIVE = new Set(['CLAIMED', 'PREPARED', 'RUNNING']);
const RECOVERY_OPEN = new Set(['RECOVERY_REQUIRED', 'UNCERTAIN_RUNNING']);

function recordDecision(decision) {
  const paths = s5RuntimePaths();
  mkdirSync(path.dirname(paths.decisionsLog), { recursive: true, mode: 0o700 });
  appendFileSync(paths.decisionsLog, `${JSON.stringify({ ...decision, atMs: Date.now() })}\n`);
}

function heartbeatPath(slot, paths = s5RuntimePaths()) {
  return path.join(paths.heartbeatDir, `slot-${slot}.json`);
}

function grantAllowlistForTask(grant, task) {
  const logical = toLogicalAllowlist(task && task.fileAllowlist);
  return grantAllowsTask(
    grant,
    task.taskId,
    logical.ok ? logical.allowlist : (task.fileAllowlist || []),
  );
}

function mailboxExecutionGate(task, paths = s5RuntimePaths()) {
  if (!task || !task.mailboxRequestId) return { ok: true, code: 'OK' };
  if (task.pendingOwnerAuthorization === true || !task.ownerAuthorization) {
    return { ok: false, code: 'PENDING_OWNER_AUTHORIZATION' };
  }
  const intentPath = path.join(paths.dataDir, 'dispatch-intents', `${task.taskId}.json`);
  if (!existsSync(intentPath)) {
    return { ok: false, code: 'DISPATCH_INTENT_REQUIRED' };
  }
  return { ok: true, code: 'OK' };
}

function bindCoordinatorSlotTask(tasks, principalId, heartbeat) {
  const owned = (tasks || []).filter((task) => task.actorId === principalId);
  const active = owned.find((task) => ACTIVE.has(task.status));
  if (active) return active;
  if (heartbeat && heartbeat.taskId) {
    const matched = owned.find((task) => task.taskId === heartbeat.taskId)
      || (tasks || []).find((task) => task.taskId === heartbeat.taskId);
    if (matched) return matched;
  }
  return owned.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0))[0] || null;
}

function bindingPath(slot, paths = s5RuntimePaths()) {
  return path.join(paths.bindingDir, `slot-${slot}.json`);
}

export function readAgentBinding(slot, paths = s5RuntimePaths()) {
  const filePath = bindingPath(slot, paths);
  if (!existsSync(filePath)) return null;
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

async function withManager(fn, options = {}) {
  const paths = s5RuntimePaths();
  mkdirSync(paths.dataDir, { recursive: true, mode: 0o700 });
  let manager = null;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      manager = await createTaskManager({
        dataDir: paths.dataDir,
        claimTtlMs: options.claimTtlMs || 60_000,
        runningTtlMs: options.runningTtlMs || 120_000,
        nowMs: options.nowMs,
      });
      break;
    } catch (err) {
      if (!err || err.code !== 'MANAGER_LOCK_HELD' || attempt === 39) throw err;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  try {
    return await fn(manager);
  } finally {
    await manager.close();
  }
}

function authenticateGrant({ principal, phase, nowMs, allowReplay }) {
  const paths = s5RuntimePaths();
  const loaded = loadMissionGrantEnvelope(paths.grantPath);
  if (!loaded.ok) return loaded;
  const frozen = existsSync(paths.frozenManifestPath)
    ? JSON.parse(readFileSync(paths.frozenManifestPath, 'utf8'))
    : null;
  const expectedHash = frozen ? loaded.envelope.claims.frozenManifestSha256 : null;
  if (phase === 'prestart' || phase === 'claim') {
    if (!frozen) return { ok: false, code: 'FROZEN_MANIFEST_MISSING' };
    const freezeCheck = verifyFrozenPrestartManifest(loaded.envelope.claims.frozenManifestSha256);
    if (!freezeCheck.ok) return freezeCheck;
  }
  const jtis = loadJtiSetsOrDeny();
  if (!jtis.ok) return jtis;
  const verified = verifyS5MissionGrant(loaded.envelope, {
    principalId: principal.principalId,
    sessionId: principal.sessionId,
    worktreePath: principal.worktreePath,
    frozenManifestSha256: expectedHash,
    allowReplay,
  }, {
    nowMs,
    consumedJtis: jtis.consumedJtis,
    revokedJtis: jtis.revokedJtis,
  });
  if (!verified.ok) return verified;
  const slot = findGrantedSlot(verified.grant, principal);
  if (!slot) {
    return { ok: false, code: 'DENY_SESSION_SLOT_SUBSTITUTION', reasons: ['SLOT_BINDING_MISMATCH'] };
  }
  return { ok: true, code: 'OK', grant: verified.grant, envelope: loaded.envelope, slot };
}

function effectiveLeaseCapMs(grant, nowMs, paths = s5RuntimePaths()) {
  const deadline = compatibilityDeadlineState(grant, nowMs, paths);
  const deadlineAtMs = deadline.deadlineAtMs || grant.exp;
  return Math.min(grant.exp, deadlineAtMs);
}

async function capLeaseToGrant(manager, task, grant, nowMs) {
  if (!task || !task.lease || task.lease.status !== 'ACTIVE') return { ok: true, task };
  const capMs = effectiveLeaseCapMs(grant, nowMs);
  if (task.lease.expiresAtMs <= capMs) return { ok: true, task };
  return manager.heartbeat({
    taskId: task.taskId,
    actorId: task.actorId,
    attempt: task.attempt,
    fencingToken: task.lease.leaseKey,
    ttlMs: Math.max(1, capMs - nowMs),
    maxExpiresAtMs: capMs,
    nowMs,
  });
}

function countActiveSessions(tasks) {
  const actors = new Set();
  for (const task of tasks) {
    if (ACTIVE.has(task.status) && task.actorId) actors.add(task.actorId);
  }
  return actors.size;
}

let mutationChain = Promise.resolve();

function serialize(fn) {
  const run = mutationChain.then(fn, fn);
  mutationChain = run.then(() => undefined, () => undefined);
  return run;
}

function executorPid(peer, slot) {
  const recorded = slot ? readContainment(slot) : null;
  if (peer && peer.role === 'SESSION' && Number.isInteger(peer.pid) && peer.pid > 1) return peer.pid;
  if (recorded && Number.isInteger(recorded.pid) && recorded.pid > 1) return recorded.pid;
  return null;
}

function retiredBindingDir(paths) {
  return paths.retiredBindingDir;
}

function archiveAndClearBinding(slot, paths, nowMs, reason) {
  const current = readAgentBinding(slot, paths);
  if (!current) return null;
  mkdirSync(retiredBindingDir(paths), { recursive: true, mode: 0o700 });
  const generation = Number.isInteger(current.generation) ? current.generation : 1;
  const archived = {
    ...current,
    retired: true,
    retiredAtMs: nowMs,
    retireReason: reason || 'S5_SLOT_RETIRED',
    generation,
  };
  writeFileSync(
    path.join(retiredBindingDir(paths), `slot-${slot}-g${generation}-${current.agentId}.json`),
    `${JSON.stringify(archived, null, 2)}\n`,
    { mode: 0o600 },
  );
  try { unlinkSync(bindingPath(slot, paths)); } catch { /* already gone */ }
  return archived;
}

function retiredAgentIds(paths) {
  const dir = retiredBindingDir(paths);
  if (!existsSync(dir)) return new Set();
  const ids = new Set();
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const rec = JSON.parse(readFileSync(path.join(dir, name), 'utf8'));
      if (rec && rec.agentId) ids.add(rec.agentId);
    } catch { /* ignore malformed historical records */ }
  }
  return ids;
}

function nextSlotGeneration(slot, paths) {
  const dir = retiredBindingDir(paths);
  if (!existsSync(dir)) return 1;
  let max = 0;
  for (const name of readdirSync(dir)) {
    if (!name.startsWith(`slot-${slot}-g`)) continue;
    const match = name.match(/^slot-\d+-g(\d+)-/);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return max + 1;
}

function groupStatePath(groupId, paths) {
  return path.join(paths.groupDir, `${groupId}.json`);
}

function readGroupState(groupId, paths) {
  const filePath = groupStatePath(groupId, paths);
  if (!existsSync(filePath)) return null;
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function writeGroupState(state, paths) {
  mkdirSync(paths.groupDir, { recursive: true, mode: 0o700 });
  writeFileSync(groupStatePath(state.groupId, paths), `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  return state;
}

function containPrincipal(principal, peer, reason, nowMs) {
  return containStaleExecutor({
    slot: principal.slot,
    worktreePath: principal.worktreePath,
    pid: executorPid(peer, principal.slot),
    reason,
    nowMs,
  });
}

function grantHasTask(grant, taskId) {
  return Array.isArray(grant.tasks) && grant.tasks.some((task) => task && task.taskId === taskId);
}

function currentSlotReservation(principal, paths, grant) {
  if (grantMissionMode(grant) === S5_COMPATIBILITY_MODE) {
    const reserved = readCompatibilityReservation(grant.jti, paths);
    if (!reserved || reserved.slot !== principal.slot || reserved.sessionId !== principal.sessionId) return null;
    return reserved;
  }
  const reserved = readOperationalReservation(grant.jti, principal.slot, paths);
  if (!reserved || reserved.sessionId !== principal.sessionId || reserved.released === true) return null;
  return reserved;
}

function enforceMissionMode(grant, request, principal) {
  const binding = verifyCompatibilityGrantBinding(grant);
  if (!binding.ok) return binding;
  if (grantMissionMode(grant) !== S5_COMPATIBILITY_MODE) {
    if (request && request.phase === S5_COMPATIBILITY_MODE) {
      return { ok: false, code: 'DENY_OPERATIONAL_MODE_REQUIRED' };
    }
    return { ok: true, code: 'OK', mode: S5_OPERATIONAL_MODE };
  }
  if (request && request.phase && request.phase !== S5_COMPATIBILITY_MODE) {
    return { ok: false, code: 'DENY_OPERATIONAL_PHASE_UNDER_COMPATIBILITY' };
  }
  if (principal.slot !== FROZEN_COMPATIBILITY_POLICY.authorizedSlot) {
    return { ok: false, code: 'DENY_COMPATIBILITY_SLOT' };
  }
  if (request && request.taskId && !grantHasTask(grant, request.taskId)) {
    return { ok: false, code: 'DENY_TASK_NOT_IN_GRANT' };
  }
  return { ok: true, code: 'OK', mode: S5_COMPATIBILITY_MODE };
}

function containCompatibilityTimeout(grant, paths, nowMs, reason) {
  invalidateCompatibilityAuthority(grant, nowMs, reason, paths);
  for (const slot of paths.slots) {
    containStaleExecutor({
      slot: slot.slot,
      worktreePath: slot.worktreePath,
      pid: executorPid(null, slot.slot),
      reason: 'DENY_COMPATIBILITY_DEADLINE',
      nowMs,
    });
  }
}

function denyIfCompatibilityDeadline(auth, paths, nowMs, principal, peer) {
  const deadline = compatibilityDeadlineState(auth.grant, nowMs, paths);
  if (deadline.ok) return null;
  containCompatibilityTimeout(auth.grant, paths, nowMs, deadline.code);
  if (principal) containPrincipal(principal, peer, deadline.code, nowMs);
  return deadline;
}

function handleProviderReservation(op, request, principal, paths, auth, nowMs) {
  const grant = auth.grant;
  const modeCheck = enforceMissionMode(grant, request, principal);
  if (!modeCheck.ok) return modeCheck;
  const existingDeadline = compatibilityDeadlineState(grant, nowMs, paths);
  if (!existingDeadline.ok && (op === 'reserveProviderCreation' || op === 'beginProviderCreation' || op === 'assertProviderReservation')) {
    return existingDeadline;
  }
  const mode = grantMissionMode(grant);
  const policy = compatibilityPolicy(grant);

  if (op === 'reserveProviderCreation') {
    if (!request.taskId || !grantHasTask(grant, request.taskId)) {
      return { ok: false, code: 'DENY_TASK_NOT_IN_GRANT' };
    }
    if (mode === S5_COMPATIBILITY_MODE) {
      if (policy.authorizedTaskId && request.taskId !== policy.authorizedTaskId) {
        return { ok: false, code: 'DENY_TASK_NOT_IN_GRANT' };
      }
      const clock = ensureCompatibilityClock(grant, nowMs, paths);
      const afterClock = compatibilityDeadlineState(grant, nowMs, paths);
      if (!afterClock.ok) return afterClock;
      const existing = readCompatibilityReservation(grant.jti, paths);
      if (existing) {
        return { ok: false, code: 'DENY_COMPATIBILITY_ATTEMPT_CONSUMED', reservation: existing };
      }
      const record = {
        kind: 'S5_PROVIDER_CREATION_RESERVATION',
        mode: S5_COMPATIBILITY_MODE,
        jti: grant.jti,
        missionId: grant.missionId,
        principalId: principal.principalId,
        sessionId: principal.sessionId,
        slot: principal.slot,
        taskId: request.taskId,
        resourceAllowlist: [...(grant.resourceAllowlist || [])],
        reservedAtMs: nowMs,
        deadlineAtMs: clock.deadlineAtMs,
        providerInvocationStarted: false,
        providerCreationOutcome: 'RESERVED',
        released: false,
      };
      try {
        exclusiveWriteJson(path.join(paths.reservationDir, `compat-${grant.jti}.json`), record);
      } catch (err) {
        if (err && err.code === 'EEXIST') {
          return {
            ok: false,
            code: 'DENY_COMPATIBILITY_ATTEMPT_CONSUMED',
            reservation: readCompatibilityReservation(grant.jti, paths),
          };
        }
        throw err;
      }
      return { ok: true, code: 'OK', ...record };
    }
    const cap = Number.isInteger(policy.maxAgents) ? policy.maxAgents : grant.maxConcurrentSessions;
    const existing = readOperationalReservation(grant.jti, principal.slot, paths);
    if (existing && existing.released !== true) {
      if (existing.sessionId === principal.sessionId && existing.taskId === request.taskId
        && existing.providerInvocationStarted !== true) {
        return { ok: true, code: 'OK', ...existing, replay: true };
      }
      return { ok: false, code: 'DENY_OPERATIONAL_RESERVATION_ACTIVE', reservation: existing };
    }
    if (countActiveOperationalReservations(grant.jti, paths) >= cap) {
      return { ok: false, code: 'DENY_USAGE_LIMIT', maxAgents: cap };
    }
    const activeBinding = readAgentBinding(principal.slot, paths);
    if (activeBinding && activeBinding.retired !== true) {
      return { ok: false, code: 'DENY_SLOT_REUSE', binding: activeBinding };
    }
    const activeForTask = listOperationalReservations(grant.jti, paths)
      .filter((entry) => entry && entry.released !== true && entry.taskId === request.taskId && entry.slot !== principal.slot);
    if (activeForTask.length > 0) {
      return { ok: false, code: 'DENY_TASK_RESERVED', reservation: activeForTask[0] };
    }
    const containedNow = readContainment(principal.slot, paths);
    if (containedNow && containedNow.workspaceWritable === false) {
      restoreWorkspaceWritable(principal.worktreePath);
      recordExecutor(principal.slot, {
        kind: 'S5_SLOT_RESTORED_FOR_REUSE',
        slot: principal.slot,
        worktreePath: principal.worktreePath,
        workspaceWritable: true,
        atMs: nowMs,
      }, paths);
    }
    const record = {
      kind: 'S5_PROVIDER_CREATION_RESERVATION',
      mode: S5_OPERATIONAL_MODE,
      jti: grant.jti,
      missionId: grant.missionId,
      principalId: principal.principalId,
      sessionId: principal.sessionId,
      slot: principal.slot,
      taskId: request.taskId,
      reservedAtMs: nowMs,
      providerInvocationStarted: false,
      providerCreationOutcome: 'RESERVED',
      released: false,
    };
    writeOperationalReservation(record, paths);
    return { ok: true, code: 'OK', ...record };
  }

  const reserved = currentSlotReservation(principal, paths, grant);
  if (!reserved) return { ok: false, code: 'DENY_PROVIDER_RESERVATION_MISSING' };
  if (request.taskId && reserved.taskId !== request.taskId) {
    return { ok: false, code: 'DENY_TASK_NOT_IN_GRANT' };
  }

  if (op === 'assertProviderReservation') {
    return { ok: true, code: 'OK', ...reserved, deadlineAtMs: reserved.deadlineAtMs || grant.exp };
  }

  if (op === 'beginProviderCreation') {
    if (reserved.providerInvocationStarted === true) {
      return { ok: false, code: 'DENY_PROVIDER_CREATION_ALREADY_STARTED', reservation: reserved };
    }
    const started = {
      ...reserved,
      providerInvocationStarted: true,
      providerCreationOutcome: 'STARTED',
      startedAtMs: nowMs,
    };
    if (mode === S5_COMPATIBILITY_MODE) writeCompatibilityReservation(started, paths);
    else writeOperationalReservation(started, paths);
    incrementProviderBoundaryCount(paths);
    return { ok: true, code: 'OK', ...started };
  }

  if (op === 'recordProviderCreationOutcome') {
    const outcome = request.outcome === 'CREATED' ? 'CREATED'
      : request.outcome === 'FAILED' ? 'FAILED'
        : request.outcome === 'INTERCEPTED' ? 'INTERCEPTED'
          : 'UNCERTAIN';
    const updated = {
      ...reserved,
      providerCreationOutcome: outcome,
      providerInvocationStarted: true,
      outcomeAtMs: nowMs,
      agentId: typeof request.agentId === 'string' ? request.agentId : reserved.agentId || null,
    };
    if (mode === S5_COMPATIBILITY_MODE) writeCompatibilityReservation(updated, paths);
    else {
      if (outcome === 'FAILED') {
        writeOperationalReservation({ ...updated, released: true, releasedAtMs: nowMs }, paths);
        return { ok: true, code: 'OK', ...updated, released: true };
      }
      writeOperationalReservation(updated, paths);
    }
    if (outcome === 'CREATED') incrementProviderInvocationCount(paths);
    return { ok: true, code: 'OK', ...updated };
  }

  if (op === 'releaseOperationalProviderReservation') {
    if (mode === S5_COMPATIBILITY_MODE) {
      return { ok: false, code: 'DENY_COMPATIBILITY_ALLOWANCE_RELEASE' };
    }
    const updated = { ...reserved, released: true, releasedAtMs: nowMs };
    writeOperationalReservation(updated, paths);
    return { ok: true, code: 'OK', ...updated };
  }

  return { ok: false, code: 'DENY_OP' };
}

async function recoverTaskUnlocked(request, peer, options, nowMs, paths, principal) {
  return withManager(async (manager) => {
    const status = await manager.status({ taskId: request.taskId });
    if (!status.ok) return status;
    if ((!peer || peer.role !== 'PROVISIONING') && (!principal || status.task.actorId !== principal.principalId)) {
      return { ok: false, code: 'DENY_CROSS_SESSION_RECOVERY' };
    }
    const recovered = await manager.recover({
      taskId: request.taskId,
      actorId: status.task.ownerActorId,
      nowMs,
      reason: request.reason || 'S5_LEASE_OR_INTERRUPT',
    });
    if (status.task.actorId) {
      const slot = paths.slots.find((entry) => entry.principalId === status.task.actorId);
      if (slot) {
        containStaleExecutor({
          slot: slot.slot,
          worktreePath: slot.worktreePath,
          pid: executorPid(null, slot.slot),
          reason: recovered.code,
          nowMs,
        });
        const loaded = loadMissionGrantEnvelope(paths.grantPath);
        if (recovered.ok && loaded.ok && loaded.envelope && loaded.envelope.claims
          && grantMissionMode(loaded.envelope.claims) === S5_OPERATIONAL_MODE) {
          const reserved = readOperationalReservation(loaded.envelope.claims.jti, slot.slot, paths);
          if (reserved && reserved.released !== true && reserved.providerCreationOutcome !== 'UNCERTAIN') {
            writeOperationalReservation({ ...reserved, released: true, releasedAtMs: nowMs }, paths);
          }
          archiveAndClearBinding(slot.slot, paths, nowMs, 'S5_RECOVERY_RETIRE');
        }
      }
    }
    return recovered;
  }, options);
}

function allowlistOverlap(left, right) {
  const mine = new Set(left || []);
  return (right || []).some((resource) => mine.has(resource));
}

async function assertResourceEligibleUnlocked(manager, grant, request, principal, paths) {
  if (!request.taskId || !grantHasTask(grant, request.taskId)) {
    return { ok: false, code: 'DENY_TASK_NOT_IN_GRANT' };
  }
  const status = await manager.status({ taskId: request.taskId });
  if (!status.ok) return status;
  const mine = status.task.fileAllowlist || [];
  const all = await manager.status({});
  for (const task of all.tasks || []) {
    if (!task || task.taskId === request.taskId) continue;
    if (!ACTIVE.has(task.status)) continue;
    if (allowlistOverlap(mine, task.fileAllowlist)) {
      return {
        ok: false,
        code: 'RESOURCE_CONFLICT',
        owner: task.actorId,
        taskId: task.taskId,
      };
    }
  }
  if (grantMissionMode(grant) === S5_OPERATIONAL_MODE) {
    for (const reserved of listOperationalReservations(grant.jti, paths)) {
      if (!reserved || reserved.released === true) continue;
      if (reserved.slot === principal.slot) continue;
      if (!reserved.taskId || reserved.taskId === request.taskId) continue;
      const other = await manager.status({ taskId: reserved.taskId });
      if (other.ok && allowlistOverlap(mine, other.task.fileAllowlist)) {
        return {
          ok: false,
          code: 'RESOURCE_CONFLICT',
          owner: reserved.principalId,
          taskId: reserved.taskId,
        };
      }
    }
  }
  return { ok: true, code: 'OK', task: status.task };
}

async function assertTaskClaimableUnlocked(manager, grant, request, principal, paths = s5RuntimePaths()) {
  if (!request.taskId || !grantHasTask(grant, request.taskId)) {
    return { ok: false, code: 'DENY_TASK_NOT_IN_GRANT' };
  }
  const status = await manager.status({ taskId: request.taskId });
  if (!status.ok) return status;
  const allowed = grantAllowlistForTask(grant, status.task);
  if (!allowed.ok) return allowed;
  const gated = mailboxExecutionGate(status.task, paths);
  if (!gated.ok) return gated;
  if (ACTIVE.has(status.task.status)) {
    if (status.task.actorId === principal.principalId) {
      return { ok: true, code: 'OK', task: status.task, replay: true };
    }
    return { ok: false, code: 'DENY_DUPLICATE_CLAIM', owner: status.task.actorId };
  }
  if (status.task.status !== 'PENDING') {
    return { ok: false, code: 'DENY_TASK_NOT_CLAIMABLE', status: status.task.status };
  }
  const resources = await assertResourceEligibleUnlocked(manager, grant, request, principal, paths);
  if (!resources.ok) return resources;
  return { ok: true, code: 'OK', task: status.task };
}

async function reconcileFailedLaunchUnlocked(request, peer, options, nowMs, paths, principal, auth) {
  const reserved = currentSlotReservation(principal, paths, auth.grant);
  if (!reserved) return { ok: false, code: 'DENY_PROVIDER_RESERVATION_MISSING' };
  if (reserved.providerCreationOutcome === 'UNCERTAIN') {
    return {
      ok: false,
      code: 'DENY_UNCERTAIN_PROVIDER_OUTCOME',
      reservation: reserved,
    };
  }
  return withManager(async (manager) => {
    const taskId = request.taskId || reserved.taskId;
    if (taskId) {
      const status = await manager.status({ taskId });
      if (status.ok && status.task && status.task.actorId === principal.principalId && ACTIVE.has(status.task.status)) {
        await manager.recover({
          taskId,
          actorId: status.task.ownerActorId,
          nowMs,
          reason: request.reason || 'S5_LAUNCH_FAILURE',
        });
      }
    }
    containStaleExecutor({
      slot: principal.slot,
      worktreePath: principal.worktreePath,
      pid: executorPid(peer, principal.slot),
      reason: request.reason || 'S5_LAUNCH_FAILURE',
      nowMs,
    });
    if (grantMissionMode(auth.grant) === S5_OPERATIONAL_MODE && reserved.released !== true) {
      writeOperationalReservation({ ...reserved, released: true, releasedAtMs: nowMs, launchFailed: true }, paths);
    }
    archiveAndClearBinding(principal.slot, paths, nowMs, request.reason || 'S5_LAUNCH_FAILURE');
    recordDecision({
      op: 'reconcileFailedLaunch',
      decision: 'RECONCILED',
      principalId: principal.principalId,
      taskId,
      outcome: reserved.providerCreationOutcome,
      reason: request.reason || 'S5_LAUNCH_FAILURE',
    });
    return { ok: true, code: 'RECONCILED', taskId, outcome: reserved.providerCreationOutcome };
  }, options);
}

function validGroupId(groupId) {
  return typeof groupId === 'string' && /^[A-Za-z0-9._-]{4,80}$/.test(groupId);
}

function handleGroupOp(op, request, principal, paths, nowMs) {
  if (!validGroupId(request.groupId)) return { ok: false, code: 'INVALID_GROUP_ID' };
  const current = readGroupState(request.groupId, paths);
  if (op === 'groupStatus') {
    if (!current) return { ok: false, code: 'GROUP_NOT_FOUND' };
    return { ok: true, code: 'OK', group: current };
  }
  if (op === 'groupDeclare') {
    const slots = Array.isArray(request.slots) ? request.slots.map(Number) : [];
    if (slots.length < 1 || slots.length > 5 || new Set(slots).size !== slots.length) {
      return { ok: false, code: 'INVALID_GROUP_SLOTS' };
    }
    if (slots.some((slot) => !paths.slots.some((entry) => entry.slot === slot))) {
      return { ok: false, code: 'INVALID_GROUP_SLOTS' };
    }
    if (current && current.state !== 'ABORTED' && current.state !== 'COMPLETED') {
      return { ok: false, code: 'GROUP_ALREADY_DECLARED', group: current };
    }
    const deadlineAtMs = Number.isFinite(request.deadlineAtMs)
      ? request.deadlineAtMs
      : nowMs + 120_000;
    const group = {
      kind: 'S5_GROUP_EXECUTION',
      groupId: request.groupId,
      slots,
      taskIds: Array.isArray(request.taskIds) ? request.taskIds : [],
      size: slots.length,
      state: 'PREPARING',
      ready: {},
      declaredAtMs: nowMs,
      deadlineAtMs,
    };
    writeGroupState(group, paths);
    return { ok: true, code: 'OK', group };
  }
  if (!current) return { ok: false, code: 'GROUP_NOT_FOUND' };
  if (nowMs >= current.deadlineAtMs && current.state === 'PREPARING') {
    const aborted = { ...current, state: 'ABORTED', abortReason: 'GROUP_PREPARE_DEADLINE', abortedAtMs: nowMs };
    writeGroupState(aborted, paths);
    return { ok: false, code: 'GROUP_PREPARE_DEADLINE', group: aborted };
  }
  if (op === 'groupReady') {
    if (!principal) return { ok: false, code: 'DENY_UNAUTHORIZED_PRINCIPAL' };
    if (!current.slots.includes(principal.slot)) return { ok: false, code: 'DENY_GROUP_MEMBERSHIP' };
    if (current.state === 'ABORTED') return { ok: false, code: 'GROUP_ABORTED', group: current };
    if (current.state === 'STARTED' || current.state === 'COMPLETED') {
      return { ok: true, code: 'OK', group: current };
    }
    const ready = { ...current.ready, [principal.slot]: { atMs: nowMs, principalId: principal.principalId } };
    const group = { ...current, ready, state: 'PREPARING' };
    writeGroupState(group, paths);
    return { ok: true, code: 'OK', group };
  }
  if (op === 'groupAwaitStart') {
    if (!principal) return { ok: false, code: 'DENY_UNAUTHORIZED_PRINCIPAL' };
    if (!current.slots.includes(principal.slot)) return { ok: false, code: 'DENY_GROUP_MEMBERSHIP' };
    if (current.state === 'ABORTED') return { ok: false, code: 'GROUP_ABORTED', group: current };
    if (current.state === 'STARTED' || current.state === 'COMPLETED') {
      return { ok: true, code: 'GROUP_STARTED', group: current };
    }
    return { ok: true, code: 'GROUP_WAITING', group: current };
  }
  if (op === 'groupRelease') {
    if (current.state === 'ABORTED') return { ok: false, code: 'GROUP_ABORTED', group: current };
    const readyCount = current.slots.filter((slot) => current.ready && current.ready[slot]).length;
    if (readyCount !== current.size) {
      return { ok: false, code: 'GROUP_NOT_READY', readyCount, size: current.size, group: current };
    }
    const group = { ...current, state: 'STARTED', startedAtMs: nowMs };
    writeGroupState(group, paths);
    return { ok: true, code: 'GROUP_STARTED', group };
  }
  if (op === 'groupAbort') {
    const group = {
      ...current,
      state: 'ABORTED',
      abortReason: request.reason || 'GROUP_ABORTED',
      abortedAtMs: nowMs,
    };
    writeGroupState(group, paths);
    return { ok: true, code: 'GROUP_ABORTED', group };
  }
  return { ok: false, code: 'DENY_OP' };
}

export async function coordinatorHandle(request, peer, options = {}) {
  return serialize(() => coordinatorHandleUnlocked(request, peer, options));
}

async function coordinatorHandleUnlocked(request, peer, options = {}) {
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const paths = s5RuntimePaths();
  const op = request && request.op;
  if (!op) return { ok: false, code: 'OP_REQUIRED' };
  if (!paths.isolated) {
    const processUid = typeof process.getuid === 'function' ? process.getuid() : null;
    if (processUid !== 0) {
      return { ok: false, code: 'DENY_DIRECT_COORDINATOR' };
    }
  }

  if (op === 'prepareTasks' || op === 'closeRecovery' || op === 'sweepExpired'
    || op === 'groupDeclare' || op === 'groupRelease' || op === 'groupAbort' || op === 'groupStatus'
    || op === 'projectSlots' || op === 'controlledStop' || op === 'requestDispatch'
    || (op === 'recoverExpired' && peer && peer.role === 'PROVISIONING')) {
    if (!peer || peer.role !== 'PROVISIONING') {
      const code = op === 'closeRecovery'
        ? 'DENY_RECOVERY_CLOSURE_REQUIRES_PROVISIONING'
        : op === 'recoverExpired'
          ? 'DENY_CROSS_SESSION_RECOVERY'
          : op === 'controlledStop'
            ? 'DENY_CONTROLLED_STOP_REQUIRES_PROVISIONING'
            : op === 'projectSlots' || op === 'requestDispatch'
              ? 'DENY_PROVISIONING_REQUIRED'
              : 'DENY_UNAUTHORIZED_TASK_CREATION';
      return { ok: false, code };
    }
    if (op === 'sweepExpired') {
      return sweepExpiredLeasesUnlocked(nowMs);
    }
    if (op === 'recoverExpired') {
      return recoverTaskUnlocked(request, peer, options, nowMs, paths, null);
    }
    if (op === 'projectSlots') {
      return withManager(async (manager) => {
        const listed = await manager.status({});
        const tasks = listed.ok ? listed.tasks : [];
        const slots = [];
        for (const slot of paths.slots) {
          const heartbeatFile = heartbeatPath(slot.slot, paths);
          let heartbeat = null;
          if (existsSync(heartbeatFile)) {
            try {
              heartbeat = JSON.parse(readFileSync(heartbeatFile, 'utf8'));
            } catch {
              heartbeat = null;
            }
          }
          const boundTask = bindCoordinatorSlotTask(tasks, slot.principalId, heartbeat);
          slots.push(projectRuntimeSlotState({
            slot: slot.slot,
            principalId: slot.principalId,
            sessionId: slot.sessionId,
            task: boundTask,
            heartbeat,
            nowMs,
            resources: measureSlotResources({ slot: slot.slot, pid: executorPid(null, slot.slot) }),
            processAlive: executorPid(null, slot.slot) ? true : null,
            runtimeObserved: true,
          }));
        }
        return {
          ok: true,
          code: 'OK',
          slots,
          runtimeObserved: true,
          inferredSuccessFromProcessDisappearance: false,
        };
      }, options);
    }
    if (op === 'controlledStop') {
      const stopped = await recoverTaskUnlocked({
        ...request,
        reason: request.reason || 'S5_CONTROLLED_STOP',
      }, peer, options, nowMs, paths, null);
      return {
        ...stopped,
        operation: 'CONTROLLED_STOP',
        recoveryDistinct: true,
        runtimeTerminated: true,
        runtimeBoundary: 'S5_COORDINATOR',
      };
    }
    if (op === 'requestDispatch') {
      const loaded = loadMissionGrantEnvelope(paths.grantPath);
      if (!loaded.ok) return loaded;
      const jtis = loadJtiSetsOrDeny();
      if (!jtis.ok) return jtis;
      const verified = verifyS5MissionGrant(loaded.envelope, { allowReplay: true }, {
        nowMs,
        consumedJtis: jtis.consumedJtis,
        revokedJtis: jtis.revokedJtis,
      });
      if (!verified.ok) return verified;
      return withManager(async (manager) => {
        const status = await manager.status({ taskId: request.taskId });
        if (!status.ok) return status;
        if (status.task.pendingOwnerAuthorization === true || !status.task.ownerAuthorization) {
          return { ok: false, code: 'PENDING_OWNER_AUTHORIZATION' };
        }
        const logicalAllowlist = toLogicalAllowlist(status.task.fileAllowlist);
        const allowed = grantAllowsTask(
          verified.grant,
          status.task.taskId,
          logicalAllowlist.ok ? logicalAllowlist.allowlist : status.task.fileAllowlist,
        );
        if (!allowed.ok) return allowed;
        if (status.task.status !== 'PENDING') {
          return { ok: false, code: 'INVALID_TRANSITION', status: status.task.status };
        }
        const listed = await manager.status({});
        if (countActiveSessions(listed.tasks || []) >= (verified.grant.maxConcurrentSessions || 5)) {
          return { ok: false, code: 'CAPACITY_EXCEEDED' };
        }
        const intentDir = path.join(paths.dataDir, 'dispatch-intents');
        mkdirSync(intentDir, { recursive: true, mode: 0o700 });
        const intent = {
          kind: 'S5_DISPATCH_INTENT',
          taskId: request.taskId,
          grantJti: verified.grant.jti,
          requestedAtMs: nowMs,
          awaitingSlotSession: true,
          slotPeerRequired: true,
          controlCenterDoesNotImpersonateSlot: true,
        };
        writeFileSync(
          path.join(intentDir, `${request.taskId}.json`),
          `${JSON.stringify(intent, null, 2)}\n`,
          { mode: 0o600 },
        );
        return {
          ok: true,
          code: 'DISPATCH_REQUESTED_AWAITING_SLOT_SESSION',
          intent,
          task: status.task,
        };
      }, options);
    }
    if (op === 'groupDeclare' || op === 'groupRelease' || op === 'groupAbort' || op === 'groupStatus') {
      return handleGroupOp(op, request, null, paths, nowMs);
    }
    if (op === 'closeRecovery') {
      return withManager(async (manager) => {
        const status = await manager.status({ taskId: request.taskId });
        if (!status.ok) return status;
        if (!RECOVERY_OPEN.has(status.task.status)) {
          return { ok: false, code: 'RECOVERY_NOT_OPEN', status: status.task.status };
        }
        const closed = await manager.reject({
          taskId: request.taskId,
          actorId: S5_OWNER_ACTOR_ID,
          nowMs,
          reason: 'S5_SUPPORTED_RECOVERY_CLOSURE',
        });
        if (!closed.ok) return closed;
        const loaded = loadMissionGrantEnvelope(paths.grantPath);
        if (loaded.ok && loaded.envelope && loaded.envelope.claims) {
          for (const slot of paths.slots) {
            const reserved = readOperationalReservation(loaded.envelope.claims.jti, slot.slot, paths);
            if (reserved && reserved.taskId === request.taskId) {
              restoreSuccessorWorktree({
                slot: slot.slot,
                worktreePath: slot.worktreePath,
                principalId: slot.principalId,
              });
            }
          }
        }
        return closed;
      }, options);
    }
    return withManager(async (manager) => {
      const created = [];
      for (const task of request.tasks || []) {
        const canonical = toLogicalAllowlist(task.fileAllowlist);
        if (!canonical.ok) return canonical;
        const result = await manager.create({
          taskId: task.taskId,
          ownerActorId: S5_OWNER_ACTOR_ID,
          goal: task.goal,
          repository: 'sepehrraeisi/TitanGold',
          baseSha: paths.baselineSha,
          fileAllowlist: canonical.allowlist,
        });
        if (!result.ok) return result;
        created.push(result.task.taskId);
      }
      return { ok: true, code: 'OK', created };
    }, options);
  }

  const resolved = resolvePeerPrincipal(peer && peer.uid, paths);
  if (!resolved.ok) {
    recordDecision({ op, decision: resolved.code, peerUid: peer && peer.uid });
    return resolved;
  }
  const principal = resolved.principal;
  if (request.sessionId && request.sessionId !== principal.sessionId) {
    recordDecision({ op, decision: 'DENY_SESSION_MISMATCH', principalId: principal.principalId });
    return { ok: false, code: 'DENY_SESSION_MISMATCH' };
  }
  if (request.principalId && request.principalId !== principal.principalId) {
    recordDecision({ op, decision: 'DENY_PRINCIPAL_MISMATCH', principalId: principal.principalId });
    return { ok: false, code: 'DENY_PRINCIPAL_MISMATCH' };
  }

  const contained = readContainment(principal.slot, paths);
  if (contained && contained.workspaceWritable === false && op !== 'status' && op !== 'reserveProviderCreation') {
    return { ok: false, code: 'DENY_STALE_EXECUTOR_CONTAINED', containment: contained };
  }

  if (op === 'reserveProviderCreation' || op === 'beginProviderCreation'
    || op === 'assertProviderReservation' || op === 'recordProviderCreationOutcome'
    || op === 'releaseOperationalProviderReservation') {
    const auth = authenticateGrant({ principal, phase: 'claim', nowMs, allowReplay: true });
    if (!auth.ok) {
      if (auth.decision === 'DENY_EXPIRED' || auth.code === 'DENY_EXPIRED' || auth.decision === 'DENY_REVOKED') {
        containPrincipal(principal, peer, auth.decision || auth.code, nowMs);
      }
      return auth;
    }
    if (op === 'reserveProviderCreation' && grantMissionMode(auth.grant) === S5_OPERATIONAL_MODE) {
      const resources = await withManager(
        (manager) => assertResourceEligibleUnlocked(manager, auth.grant, request, principal, paths),
        options,
      );
      if (!resources.ok) return resources;
    }
    const reserved = handleProviderReservation(op, request, principal, paths, auth, nowMs);
    if (!reserved.ok && reserved.code === 'DENY_COMPATIBILITY_DEADLINE') {
      containCompatibilityTimeout(auth.grant, paths, nowMs, reserved.code);
    }
    return reserved;
  }

  if (op === 'assertTaskClaimable') {
    const auth = authenticateGrant({ principal, phase: 'claim', nowMs, allowReplay: true });
    if (!auth.ok) return auth;
    const modeCheck = enforceMissionMode(auth.grant, request, principal);
    if (!modeCheck.ok) return modeCheck;
    return withManager(async (manager) => assertTaskClaimableUnlocked(manager, auth.grant, request, principal), options);
  }

  if (op === 'reconcileFailedLaunch') {
    const auth = authenticateGrant({ principal, phase: 'claim', nowMs, allowReplay: true });
    if (!auth.ok) return auth;
    return reconcileFailedLaunchUnlocked(request, peer, options, nowMs, paths, principal, auth);
  }

  if (op === 'groupReady' || op === 'groupAwaitStart') {
    const auth = authenticateGrant({ principal, phase: 'poststart', nowMs, allowReplay: true });
    if (!auth.ok) return auth;
    return handleGroupOp(op, request, principal, paths, nowMs);
  }

  if (op === 'bindAgentId') {
    const auth = authenticateGrant({ principal, phase: 'claim', nowMs, allowReplay: true });
    if (!auth.ok) {
      if (auth.decision === 'DENY_EXPIRED' || auth.code === 'DENY_EXPIRED' || auth.decision === 'DENY_REVOKED') {
        containPrincipal(principal, peer, auth.decision || auth.code, nowMs);
      }
      return auth;
    }
    const modeCheck = enforceMissionMode(auth.grant, request, principal);
    if (!modeCheck.ok) return modeCheck;
    const deadline = denyIfCompatibilityDeadline(auth, paths, nowMs, principal, peer);
    if (deadline) return deadline;
    const reserved = currentSlotReservation(principal, paths, auth.grant);
    if (!reserved) {
      return { ok: false, code: 'DENY_PROVIDER_RESERVATION_MISSING' };
    }
    if (reserved.providerCreationOutcome !== 'CREATED' && reserved.providerCreationOutcome !== 'INTERCEPTED') {
      return { ok: false, code: 'DENY_PROVIDER_CREATION_INCOMPLETE' };
    }
    if (reserved.taskId && request.taskId && reserved.taskId !== request.taskId) {
      return { ok: false, code: 'DENY_TASK_NOT_IN_GRANT' };
    }
    const agentId = request.agentId;
    if (typeof agentId !== 'string' || agentId.length < 8) {
      return { ok: false, code: 'INVALID_AGENT_ID' };
    }
    mkdirSync(paths.bindingDir, { recursive: true, mode: 0o700 });
    if (retiredAgentIds(paths).has(agentId)) {
      return { ok: false, code: 'DENY_STALE_AGENT_ID', agentId };
    }
    const existing = readAgentBinding(principal.slot, paths);
    if (existing) {
      if (existing.agentId === agentId && existing.sessionId === principal.sessionId && existing.retired !== true) {
        return { ok: true, code: 'IDEMPOTENT_REPLAY', binding: existing };
      }
      return { ok: false, code: 'DENY_SLOT_REUSE', binding: existing };
    }
    for (const slot of paths.slots) {
      const other = readAgentBinding(slot.slot, paths);
      if (other && other.agentId === agentId) {
        return { ok: false, code: 'DENY_AGENT_ID_SUBSTITUTION' };
      }
    }
    const binding = {
      slot: principal.slot,
      sessionId: principal.sessionId,
      principalId: principal.principalId,
      worktreePath: principal.worktreePath,
      agentId,
      generation: nextSlotGeneration(principal.slot, paths),
      retired: false,
      boundAtMs: nowMs,
    };
    writeFileSync(bindingPath(principal.slot, paths), `${JSON.stringify(binding, null, 2)}\n`, { mode: 0o600 });
    return { ok: true, code: 'OK', binding };
  }

  if (op === 'claim') {
    const auth = authenticateGrant({ principal, phase: 'claim', nowMs, allowReplay: false });
    let grantAuth = auth;
    if (!auth.ok && auth.decision === 'DENY_REPLAY') {
      grantAuth = authenticateGrant({ principal, phase: 'claim', nowMs, allowReplay: true });
    }
    if (!grantAuth.ok) {
      if (grantAuth.decision === 'DENY_EXPIRED' || grantAuth.code === 'DENY_EXPIRED' || grantAuth.decision === 'DENY_REVOKED') {
        containPrincipal(principal, peer, grantAuth.decision || grantAuth.code, nowMs);
      }
      recordDecision({ op, decision: grantAuth.code || grantAuth.decision, principalId: principal.principalId });
      return grantAuth;
    }
    const modeCheck = enforceMissionMode(grantAuth.grant, request, principal);
    if (!modeCheck.ok) return modeCheck;
    const deadline = denyIfCompatibilityDeadline(grantAuth, paths, nowMs, principal, peer);
    if (deadline) return deadline;
    const reserved = currentSlotReservation(principal, paths, grantAuth.grant);
    if (!reserved) return { ok: false, code: 'DENY_PROVIDER_RESERVATION_MISSING' };
    if (reserved.taskId && reserved.taskId !== request.taskId) {
      return { ok: false, code: 'DENY_RESERVATION_TASK_MISMATCH' };
    }
    if (grantMissionMode(grantAuth.grant) === S5_OPERATIONAL_MODE) {
      const binding = readAgentBinding(principal.slot, paths);
      if (!binding || binding.sessionId !== principal.sessionId || binding.retired === true) {
        return { ok: false, code: 'DENY_AGENT_BINDING_REQUIRED' };
      }
    }
    return withManager(async (manager) => {
      const status = await manager.status({ taskId: request.taskId });
      if (!status.ok) return status;
      const allowed = grantAllowlistForTask(grantAuth.grant, status.task);
      if (!allowed.ok) return allowed;
      const gated = mailboxExecutionGate(status.task, paths);
      if (!gated.ok) return gated;
      if (ACTIVE.has(status.task.status)) {
        if (status.task.actorId === principal.principalId
          && request.idempotencyKey
          && status.task.idempotencyRecords
          && status.task.idempotencyRecords[request.idempotencyKey]) {
          return {
            ok: true,
            code: 'IDEMPOTENT_REPLAY',
            task: status.task,
            fencingToken: status.task.lease && status.task.lease.leaseKey,
          };
        }
        recordDecision({
          op,
          decision: 'DENY_DUPLICATE_CLAIM',
          taskId: request.taskId,
          owner: status.task.actorId,
          caller: principal.principalId,
        });
        return {
          ok: false,
          code: 'DENY_DUPLICATE_CLAIM',
          owner: status.task.actorId,
          caller: principal.principalId,
        };
      }
      const all = await manager.status({});
      if (countActiveSessions(all.tasks || []) >= grantAuth.grant.maxConcurrentSessions
        && !ACTIVE.has(status.task.status)) {
        const already = (all.tasks || []).some((task) => task.actorId === principal.principalId && ACTIVE.has(task.status));
        if (!already) {
          return { ok: false, code: 'DENY_MAX_CONCURRENCY' };
        }
      }
      const maxAgents = grantAuth.grant.usageLimits && grantAuth.grant.usageLimits.maxAgents;
      if (Number.isInteger(maxAgents) && maxAgents >= 1
        && countActiveSessions(all.tasks || []) >= maxAgents
        && !ACTIVE.has(status.task.status)) {
        const already = (all.tasks || []).some((task) => task.actorId === principal.principalId && ACTIVE.has(task.status));
        if (!already) {
          return { ok: false, code: 'DENY_MAX_AGENTS' };
        }
      }
      const claimed = await manager.claim({
        taskId: request.taskId,
        actorId: principal.principalId,
        actorType: 'CURSOR_WORKER',
        idempotencyKey: request.idempotencyKey,
      });
      if (!claimed.ok) return claimed;
      const capped = await capLeaseToGrant(manager, claimed.task, grantAuth.grant, nowMs);
      if (!capped.ok) return capped;
      claimed.task = capped.task;
      restoreWorkspaceWritable(principal.worktreePath);
      const consumed = loadJtiSetsOrDeny();
      if (!consumed.ok) return consumed;
      if (!consumed.consumedJtis.has(grantAuth.grant.jti)) {
        consumeJti(grantAuth.grant.jti);
      }
      recordDecision({ op, decision: claimed.code, taskId: request.taskId, principalId: principal.principalId });
      return {
        ...claimed,
        principal,
        fencingToken: claimed.task.lease.leaseKey,
      };
    }, options);
  }

  const auth = authenticateGrant({ principal, phase: op === 'complete' ? 'poststart' : 'poststart', nowMs, allowReplay: true });
  if (!auth.ok && op !== 'status') {
    if (auth.decision === 'DENY_EXPIRED' || auth.code === 'DENY_EXPIRED' || auth.decision === 'DENY_REVOKED') {
      containPrincipal(principal, peer, auth.decision || auth.code, nowMs);
    }
    return auth;
  }
  if (auth.ok && op !== 'status') {
    const modeCheck = enforceMissionMode(auth.grant, request, principal);
    if (!modeCheck.ok) return modeCheck;
    const deadline = denyIfCompatibilityDeadline(auth, paths, nowMs, principal, peer);
    if (deadline) return deadline;
  }

  if (op === 'prepare') {
    return withManager((manager) => manager.prepare({
      taskId: request.taskId,
      actorId: principal.principalId,
      nowMs,
    }), options);
  }

  if (op === 'start') {
    return withManager(async (manager) => {
      const started = await manager.ackRunning({
        taskId: request.taskId,
        actorId: principal.principalId,
        nowMs,
      });
      if (!started.ok) return started;
      const capped = await capLeaseToGrant(manager, started.task, auth.grant, nowMs);
      if (!capped.ok) return capped;
      started.task = capped.task;
      mkdirSync(paths.dataDir, { recursive: true, mode: 0o700 });
      const snapshot = snapshotWorktree(principal.worktreePath, paths.baselineSha);
      writeFileSync(
        path.join(paths.dataDir, `${request.taskId}.prestart-snapshot.json`),
        `${JSON.stringify(snapshot, null, 2)}\n`,
        { mode: 0o600 },
      );
      restoreWorkspaceWritable(principal.worktreePath);
      recordExecutor(principal.slot, {
        kind: 'S5_ACTIVE_EXECUTOR',
        slot: principal.slot,
        worktreePath: principal.worktreePath,
        pid: executorPid(peer, principal.slot),
        principalId: principal.principalId,
        sessionId: principal.sessionId,
        taskId: request.taskId,
        workspaceWritable: true,
        atMs: nowMs,
      }, paths);
      return { ...started, snapshot };
    }, options);
  }

  if (op === 'heartbeat') {
    return withManager(async (manager) => {
      const status = await manager.status({ taskId: request.taskId });
      if (!status.ok) return status;
      if (status.task.actorId !== principal.principalId) {
        return { ok: false, code: 'ACTOR_MISMATCH' };
      }
      if (request.fencingToken && status.task.lease && request.fencingToken !== status.task.lease.leaseKey) {
        return { ok: false, code: 'STALE_FENCING_TOKEN' };
      }
      const grantExp = auth.grant.exp;
      const capMs = effectiveLeaseCapMs(auth.grant, nowMs, paths);
      if (!ACTIVE.has(status.task.status) && status.task.status === 'LOCAL_UNPUBLISHED_VERIFIED'
        && status.task.actorId === principal.principalId) {
        return {
          ok: true,
          code: 'HEARTBEAT_IGNORED_TERMINAL',
          ignored: true,
          task: status.task,
        };
      }
      const beat = await manager.heartbeat({
        taskId: request.taskId,
        actorId: principal.principalId,
        attempt: status.task.attempt,
        fencingToken: request.fencingToken || (status.task.lease && status.task.lease.leaseKey),
        ttlMs: (auth.grant.heartbeatPolicy && auth.grant.heartbeatPolicy.ttlMs) || 30_000,
        maxExpiresAtMs: capMs,
        nowMs,
      });
      if (!beat.ok) {
        const refreshed = await manager.status({ taskId: request.taskId });
        const terminalRace = beat.code === 'INVALID_TRANSITION'
          && refreshed.ok
          && refreshed.task
          && refreshed.task.actorId === principal.principalId
          && refreshed.task.status === 'LOCAL_UNPUBLISHED_VERIFIED';
        if (terminalRace) {
          return {
            ok: true,
            code: 'HEARTBEAT_IGNORED_TERMINAL',
            ignored: true,
            task: refreshed.task,
          };
        }
        containPrincipal(principal, peer, beat.code, nowMs);
        return beat;
      }
      mkdirSync(paths.heartbeatDir, { recursive: true, mode: 0o700 });
      writeFileSync(heartbeatPath(principal.slot, paths), `${JSON.stringify({
        slot: principal.slot,
        taskId: request.taskId,
        principalId: principal.principalId,
        sessionId: principal.sessionId,
        attempt: beat.task.attempt,
        leaseKey: beat.task.lease.leaseKey,
        fencingToken: beat.task.lease.leaseKey,
        expiresAtMs: beat.task.lease.expiresAtMs,
        grantExp,
        deadlineAtMs: capMs,
        atMs: nowMs,
      }, null, 2)}\n`, { mode: 0o600 });
      return beat;
    }, options);
  }

  if (op === 'assertMutation') {
    return withManager(async (manager) => {
      const status = await manager.status({ taskId: request.taskId });
      if (!status.ok) return status;
      if (status.task.actorId !== principal.principalId) return { ok: false, code: 'ACTOR_MISMATCH' };
      const leaseCheck = validateWorkflowLease(status.task.lease, {
        taskId: request.taskId,
        actorId: principal.principalId,
        attempt: status.task.attempt,
        nowMs,
      });
      if (!leaseCheck.ok) {
        containPrincipal(principal, peer, leaseCheck.code, nowMs);
        return { ok: false, code: leaseCheck.code };
      }
      if (request.fencingToken && request.fencingToken !== status.task.lease.leaseKey) {
        return { ok: false, code: 'STALE_FENCING_TOKEN' };
      }
      return { ok: true, code: 'OK', fencingToken: status.task.lease.leaseKey };
    }, options);
  }

  if (op === 'complete') {
    return withManager(async (manager) => {
      const status = await manager.status({ taskId: request.taskId });
      if (!status.ok) return status;
      const snapshotPath = path.join(paths.dataDir, `${request.taskId}.prestart-snapshot.json`);
      let prestartFiles = null;
      if (existsSync(snapshotPath)) {
        try {
          const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8'));
          if (snapshot && snapshot.files && typeof snapshot.files === 'object') {
            prestartFiles = snapshot.files;
          }
        } catch {
          prestartFiles = null;
        }
      }
      const evidence = collectLocalMutationEvidence({
        worktreePath: principal.worktreePath,
        baselineSha: paths.baselineSha,
        allowlist: status.task.fileAllowlist,
        sessionId: principal.sessionId,
        principalId: principal.principalId,
        taskId: request.taskId,
        attempt: status.task.attempt,
        prestartFiles,
      });
      const instruction = readSessionInstructionFile(request.taskId, paths);
      if (request.taskId === 'tecp-s5-e2e-001' && !instruction.ok) {
        return { ok: false, code: instruction.code || 'SESSION_INSTRUCTION_MISSING' };
      }
      if (instruction.ok) {
        const launchRecordPath = path.join(paths.controlDir, 'slot-launches', `${request.taskId}.json`);
        if (existsSync(launchRecordPath)) {
          try {
            const launchRecord = JSON.parse(readFileSync(launchRecordPath, 'utf8'));
            if (launchRecord.instructionDigest && launchRecord.instructionDigest !== instruction.instruction.digest) {
              return { ok: false, code: 'SESSION_INSTRUCTION_DIGEST_MISMATCH' };
            }
            if (instruction.instruction.grantJti && auth.grant && instruction.instruction.grantJti !== auth.grant.jti) {
              return { ok: false, code: 'SESSION_INSTRUCTION_GRANT_MISMATCH' };
            }
          } catch {
            return { ok: false, code: 'SESSION_INSTRUCTION_MALFORMED' };
          }
        }
      }
      const expected = instruction.ok ? instruction.instruction.expectedResult : null;
      const verified = verifyLocalMutationEvidence(evidence, {
        taskId: request.taskId,
        expectedResult: expected,
      });
      if (!verified.ok) return verified;
      if (instruction.ok) {
        evidence.instructionDigest = instruction.instruction.digest;
        evidence.grantJti = instruction.instruction.grantJti || (auth.grant && auth.grant.jti) || null;
      }
      const reserved = currentSlotReservation(principal, paths, auth.grant);
      if (!reserved) return { ok: false, code: 'DENY_PROVIDER_RESERVATION_MISSING' };
      if (grantMissionMode(auth.grant) === S5_OPERATIONAL_MODE) {
        if (reserved.providerCreationOutcome !== 'CREATED') {
          return { ok: false, code: 'PROVIDER_CREATION_EVIDENCE_REQUIRED', outcome: reserved.providerCreationOutcome || null };
        }
        if (!reserved.agentId) {
          return { ok: false, code: 'PROVIDER_CREATION_EVIDENCE_REQUIRED' };
        }
      } else if (reserved.providerCreationOutcome !== 'CREATED' && reserved.providerCreationOutcome !== 'INTERCEPTED') {
        return { ok: false, code: 'PROVIDER_CREATION_EVIDENCE_REQUIRED', outcome: reserved.providerCreationOutcome || null };
      }
      writeEvidence(request.taskId, evidence);
      const completed = await manager.completeLocalUnpublished({
        taskId: request.taskId,
        actorId: principal.principalId,
        sessionId: principal.sessionId,
        fencingToken: status.task.lease && status.task.lease.leaseKey,
        leaseKey: status.task.lease && status.task.lease.leaseKey,
        attempt: status.task.attempt,
        localEvidence: { evidence, verified },
        nowMs,
      });
      if (completed.ok && grantMissionMode(auth.grant) === S5_OPERATIONAL_MODE) {
        const reserved = readOperationalReservation(auth.grant.jti, principal.slot, paths);
        if (reserved && reserved.released !== true && reserved.providerCreationOutcome !== 'UNCERTAIN') {
          writeOperationalReservation({ ...reserved, released: true, releasedAtMs: nowMs }, paths);
        }
        archiveAndClearBinding(principal.slot, paths, nowMs, 'S5_COMPLETE_RETIRE');
      }
      return { ...completed, evidence };
    }, options);
  }

  if (op === 'recoverExpired') {
    return recoverTaskUnlocked(request, peer, options, nowMs, paths, principal);
  }

  if (op === 'status') {
    return withManager((manager) => manager.status({ taskId: request.taskId }), options);
  }

  return { ok: false, code: 'UNKNOWN_OP', op };
}

export async function sweepExpiredLeases(nowMs = Date.now()) {
  return serialize(() => sweepExpiredLeasesUnlocked(nowMs));
}

async function sweepExpiredLeasesUnlocked(nowMs = Date.now()) {
  return withManager(async (manager) => {
    const all = await manager.status({});
    const swept = [];
    const paths = s5RuntimePaths();
    const loaded = loadMissionGrantEnvelope(paths.grantPath);
    const grantExp = loaded.ok && loaded.envelope && loaded.envelope.claims
      ? loaded.envelope.claims.exp
      : null;
    const grantExpired = Number.isSafeInteger(grantExp) && nowMs >= grantExp;
    const grant = loaded.ok && loaded.envelope ? loaded.envelope.claims : null;
    const compatibilityTimedOut = Boolean(
      grant
      && grantMissionMode(grant) === S5_COMPATIBILITY_MODE
      && !compatibilityDeadlineState(grant, nowMs, paths).ok,
    );
    if (compatibilityTimedOut) {
      containCompatibilityTimeout(grant, paths, nowMs, 'DENY_COMPATIBILITY_DEADLINE');
    }
    for (const task of all.tasks || []) {
      if (!task.lease || task.lease.status !== 'ACTIVE') continue;
      if (!ACTIVE.has(task.status)) continue;
      const check = validateWorkflowLease(task.lease, {
        taskId: task.taskId,
        actorId: task.actorId,
        attempt: task.attempt,
        nowMs,
      });
      if (check.expired || grantExpired || compatibilityTimedOut) {
        const recovered = await manager.recover({
          taskId: task.taskId,
          actorId: task.ownerActorId,
          nowMs,
          reason: compatibilityTimedOut
            ? 'S5_COMPATIBILITY_DEADLINE'
            : (grantExpired ? 'S5_GRANT_EXPIRY' : 'S5_HEARTBEAT_OR_LEASE_EXPIRY'),
        });
        const slot = paths.slots.find((entry) => entry.principalId === task.actorId);
        if (slot) {
          containStaleExecutor({
            slot: slot.slot,
            worktreePath: slot.worktreePath,
            pid: executorPid(null, slot.slot),
            reason: compatibilityTimedOut
              ? 'DENY_COMPATIBILITY_DEADLINE'
              : (grantExpired ? 'DENY_EXPIRED' : 'LEASE_EXPIRED'),
            nowMs,
          });
        }
        swept.push({ taskId: task.taskId, recovered });
      }
    }
    return { ok: true, code: 'OK', swept };
  }, { nowMs });
}
