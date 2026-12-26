/**
 * Durable provider-creation reservations and frozen compatibility policy.
 * Compatibility mode consumes a single lifetime attempt before Agent.create.
 * Operational mode reserves concurrent capacity only.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { s4RuntimePaths } from './osPrincipal.js';

export const S4_COMPATIBILITY_MODE = 'COMPATIBILITY';
export const S4_OPERATIONAL_MODE = 'OPERATIONAL';
export const S4_COMPATIBILITY_MAX_RUNTIME_MS = 900_000;
export const S4_COMPATIBILITY_RESOURCE = 'repo:sepehrraeisi/TitanGold:FILE:s4-compat/marker.txt';

export const FROZEN_COMPATIBILITY_POLICY = Object.freeze({
  mode: S4_COMPATIBILITY_MODE,
  authorizedSlot: 5,
  maxProviderCreationAttemptsTotal: 1,
  maxTasks: 1,
  maxAgents: 1,
  maxExperimentRuntimeSeconds: 900,
  authorizedResource: S4_COMPATIBILITY_RESOURCE,
  noReplacement: true,
  noProviderCreationRetry: true,
});

function reservationDir(paths = s4RuntimePaths()) {
  return paths.reservationDir;
}

export function compatibilityReservationPath(jti, paths = s4RuntimePaths()) {
  return path.join(reservationDir(paths), `compat-${jti}.json`);
}

export function compatibilityClockPath(jti, paths = s4RuntimePaths()) {
  return path.join(reservationDir(paths), `compat-${jti}.clock.json`);
}

export function compatibilityInvalidationPath(jti, paths = s4RuntimePaths()) {
  return path.join(reservationDir(paths), `compat-${jti}.invalidated.json`);
}

export function operationalReservationPath(jti, slot, paths = s4RuntimePaths()) {
  return path.join(reservationDir(paths), `oper-${jti}-slot-${slot}.json`);
}

export function boundaryCountPath(paths = s4RuntimePaths()) {
  return path.join(reservationDir(paths), 'provider-boundary.count.json');
}

function readJson(filePath) {
  if (!existsSync(filePath)) return null;
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function writeJson(filePath, value) {
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

export function exclusiveWriteJson(filePath, value) {
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
}

export function grantMissionMode(grant) {
  const sequence = Array.isArray(grant && grant.validationSequence) ? grant.validationSequence : [];
  const usageMode = grant && grant.usageLimits && grant.usageLimits.mode;
  if (usageMode === S4_COMPATIBILITY_MODE || (sequence.length === 1 && sequence[0] === S4_COMPATIBILITY_MODE)) {
    return S4_COMPATIBILITY_MODE;
  }
  return S4_OPERATIONAL_MODE;
}

export function compatibilityPolicy(grant) {
  const usage = (grant && grant.usageLimits) || {};
  const tasks = Array.isArray(grant && grant.tasks) ? grant.tasks : [];
  const resources = Array.isArray(grant && grant.resourceAllowlist) ? grant.resourceAllowlist : [];
  return {
    mode: grantMissionMode(grant),
    authorizedSlot: Number.isInteger(usage.authorizedSlot) ? usage.authorizedSlot : FROZEN_COMPATIBILITY_POLICY.authorizedSlot,
    maxProviderCreationAttemptsTotal: Number.isInteger(usage.maxProviderCreationAttemptsTotal)
      ? usage.maxProviderCreationAttemptsTotal
      : FROZEN_COMPATIBILITY_POLICY.maxProviderCreationAttemptsTotal,
    maxExperimentRuntimeSeconds: Number.isInteger(usage.maxExperimentRuntimeSeconds)
      ? usage.maxExperimentRuntimeSeconds
      : FROZEN_COMPATIBILITY_POLICY.maxExperimentRuntimeSeconds,
    authorizedTaskId: typeof usage.authorizedTaskId === 'string'
      ? usage.authorizedTaskId
      : (tasks.length === 1 ? tasks[0].taskId : null),
    authorizedResource: typeof usage.authorizedResource === 'string'
      ? usage.authorizedResource
      : (resources.length === 1 ? resources[0] : FROZEN_COMPATIBILITY_POLICY.authorizedResource),
    maxAgents: Number.isInteger(usage.maxAgents) ? usage.maxAgents : grant.maxConcurrentSessions,
    maxTasks: FROZEN_COMPATIBILITY_POLICY.maxTasks,
  };
}

export function verifyCompatibilityGrantBinding(grant) {
  if (grantMissionMode(grant) !== S4_COMPATIBILITY_MODE) {
    return { ok: true, code: 'OK', mode: S4_OPERATIONAL_MODE };
  }
  const sequence = Array.isArray(grant.validationSequence) ? grant.validationSequence : [];
  if (sequence.length !== 1 || sequence[0] !== S4_COMPATIBILITY_MODE) {
    return { ok: false, code: 'DENY_COMPATIBILITY_SEQUENCE' };
  }
  const usage = grant.usageLimits || {};
  if (usage.mode && usage.mode !== S4_COMPATIBILITY_MODE) {
    return { ok: false, code: 'DENY_COMPATIBILITY_MODE' };
  }
  const policy = compatibilityPolicy(grant);
  if (policy.maxProviderCreationAttemptsTotal !== 1) {
    return { ok: false, code: 'DENY_COMPATIBILITY_POLICY' };
  }
  if (policy.maxExperimentRuntimeSeconds !== 900) {
    return { ok: false, code: 'DENY_COMPATIBILITY_POLICY' };
  }
  if (policy.authorizedSlot !== 5) {
    return { ok: false, code: 'DENY_COMPATIBILITY_SLOT' };
  }
  if (!Array.isArray(grant.tasks) || grant.tasks.length !== 1) {
    return { ok: false, code: 'DENY_COMPATIBILITY_TASK_SCOPE' };
  }
  if (!Array.isArray(grant.resourceAllowlist) || grant.resourceAllowlist.length !== 1
    || grant.resourceAllowlist[0] !== FROZEN_COMPATIBILITY_POLICY.authorizedResource) {
    return { ok: false, code: 'DENY_RESOURCE_OUT_OF_SCOPE' };
  }
  const task = grant.tasks[0];
  if (!task || !Array.isArray(task.allowlist) || task.allowlist.length !== 1
    || task.allowlist[0] !== FROZEN_COMPATIBILITY_POLICY.authorizedResource) {
    return { ok: false, code: 'DENY_RESOURCE_OUT_OF_SCOPE' };
  }
  if (policy.authorizedTaskId && task.taskId !== policy.authorizedTaskId) {
    return { ok: false, code: 'DENY_TASK_NOT_IN_GRANT' };
  }
  if (policy.authorizedResource !== FROZEN_COMPATIBILITY_POLICY.authorizedResource) {
    return { ok: false, code: 'DENY_RESOURCE_OUT_OF_SCOPE' };
  }
  if (Number.isInteger(usage.maxAgents) && usage.maxAgents !== 1) {
    return { ok: false, code: 'DENY_COMPATIBILITY_POLICY' };
  }
  if (usage.noReplacement === false || usage.noProviderCreationRetry === false) {
    return { ok: false, code: 'DENY_COMPATIBILITY_POLICY' };
  }
  return { ok: true, code: 'OK', mode: S4_COMPATIBILITY_MODE, policy };
}

export function readCompatibilityReservation(jti, paths = s4RuntimePaths()) {
  return readJson(compatibilityReservationPath(jti, paths));
}

export function readCompatibilityClock(jti, paths = s4RuntimePaths()) {
  return readJson(compatibilityClockPath(jti, paths));
}

export function readCompatibilityInvalidation(jti, paths = s4RuntimePaths()) {
  return readJson(compatibilityInvalidationPath(jti, paths));
}

export function readOperationalReservation(jti, slot, paths = s4RuntimePaths()) {
  return readJson(operationalReservationPath(jti, slot, paths));
}

export function listOperationalReservations(jti, paths = s4RuntimePaths()) {
  const dir = reservationDir(paths);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.startsWith(`oper-${jti}-slot-`) && name.endsWith('.json'))
    .map((name) => readJson(path.join(dir, name)))
    .filter(Boolean);
}

export function countActiveOperationalReservations(jti, paths = s4RuntimePaths()) {
  return listOperationalReservations(jti, paths)
    .filter((entry) => entry && entry.released !== true)
    .length;
}

export function ensureCompatibilityClock(grant, nowMs, paths = s4RuntimePaths()) {
  const existing = readCompatibilityClock(grant.jti, paths);
  if (existing) return existing;
  const runtimeMs = FROZEN_COMPATIBILITY_POLICY.maxExperimentRuntimeSeconds * 1000;
  const clock = {
    kind: 'S4_COMPATIBILITY_EXPERIMENT_CLOCK',
    jti: grant.jti,
    missionId: grant.missionId,
    startedAtMs: nowMs,
    deadlineAtMs: Math.min(nowMs + runtimeMs, grant.exp),
    grantExp: grant.exp,
    maxExperimentRuntimeSeconds: FROZEN_COMPATIBILITY_POLICY.maxExperimentRuntimeSeconds,
  };
  try {
    exclusiveWriteJson(compatibilityClockPath(grant.jti, paths), clock);
    return clock;
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      return readCompatibilityClock(grant.jti, paths);
    }
    throw err;
  }
}

export function compatibilityDeadlineState(grant, nowMs, paths = s4RuntimePaths()) {
  if (grantMissionMode(grant) !== S4_COMPATIBILITY_MODE) {
    return { ok: true, mode: S4_OPERATIONAL_MODE, deadlineAtMs: grant.exp };
  }
  const invalidated = readCompatibilityInvalidation(grant.jti, paths);
  if (invalidated) {
    return {
      ok: false,
      code: 'DENY_COMPATIBILITY_DEADLINE',
      mode: S4_COMPATIBILITY_MODE,
      deadlineAtMs: invalidated.deadlineAtMs,
      startedAtMs: invalidated.startedAtMs,
      invalidated: true,
    };
  }
  const clock = readCompatibilityClock(grant.jti, paths);
  if (!clock) {
    return {
      ok: true,
      mode: S4_COMPATIBILITY_MODE,
      deadlineAtMs: Math.min(nowMs + S4_COMPATIBILITY_MAX_RUNTIME_MS, grant.exp),
      started: false,
    };
  }
  if (nowMs >= clock.deadlineAtMs) {
    return {
      ok: false,
      code: 'DENY_COMPATIBILITY_DEADLINE',
      mode: S4_COMPATIBILITY_MODE,
      deadlineAtMs: clock.deadlineAtMs,
      startedAtMs: clock.startedAtMs,
    };
  }
  return {
    ok: true,
    mode: S4_COMPATIBILITY_MODE,
    deadlineAtMs: clock.deadlineAtMs,
    startedAtMs: clock.startedAtMs,
    started: true,
  };
}

export function invalidateCompatibilityAuthority(grant, nowMs, reason, paths = s4RuntimePaths()) {
  const clock = readCompatibilityClock(grant.jti, paths) || {
    startedAtMs: nowMs,
    deadlineAtMs: nowMs,
  };
  const record = {
    kind: 'S4_COMPATIBILITY_AUTHORITY_INVALIDATED',
    jti: grant.jti,
    missionId: grant.missionId,
    reason: reason || 'DENY_COMPATIBILITY_DEADLINE',
    startedAtMs: clock.startedAtMs,
    deadlineAtMs: clock.deadlineAtMs,
    invalidatedAtMs: nowMs,
  };
  writeJson(compatibilityInvalidationPath(grant.jti, paths), record);
  return record;
}

export function writeCompatibilityReservation(record, paths = s4RuntimePaths()) {
  writeJson(compatibilityReservationPath(record.jti, paths), record);
  return record;
}

export function writeOperationalReservation(record, paths = s4RuntimePaths()) {
  writeJson(operationalReservationPath(record.jti, record.slot, paths), record);
  return record;
}

export function incrementProviderBoundaryCount(paths = s4RuntimePaths()) {
  const current = readJson(boundaryCountPath(paths)) || {
    kind: 'S4_PROVIDER_BOUNDARY_COUNT',
    reached: 0,
    invokedProvider: 0,
  };
  current.reached += 1;
  writeJson(boundaryCountPath(paths), current);
  return current;
}

export function incrementProviderInvocationCount(paths = s4RuntimePaths()) {
  const current = readJson(boundaryCountPath(paths)) || {
    kind: 'S4_PROVIDER_BOUNDARY_COUNT',
    reached: 0,
    invokedProvider: 0,
  };
  current.invokedProvider += 1;
  writeJson(boundaryCountPath(paths), current);
  return current;
}

export function readProviderBoundaryCount(paths = s4RuntimePaths()) {
  return readJson(boundaryCountPath(paths)) || {
    kind: 'S4_PROVIDER_BOUNDARY_COUNT',
    reached: 0,
    invokedProvider: 0,
  };
}
