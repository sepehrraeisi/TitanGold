/**
 * TECP-OPS-PILOT-001 S2 B6 — genuine private bounded laboratory session.
 * One consumed outer grant → at most one live session. No TEST_ONLY live authority.
 */

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  B6_OPERATION_PLAN_DECISIONS,
  getValidatedB6OperationPlanDigest,
  isValidatedB6OperationPlan,
} from './b6OperationPlan.js';
import {
  isGenuineConsumedB6Provenance,
  createGenuineConsumedB6Provenance,
} from '../scripts/s2Tier3OwnerCapabilityVerifier.js';
export { isGenuineConsumedB6Provenance, createGenuineConsumedB6Provenance };
export function markGenuineConsumedB6Provenance(provenance) {
  // Offline helper: only accepts already-verifier-branded markers or throws.
  if (!isGenuineConsumedB6Provenance(provenance)) {
    throw new TypeError('VERIFIER_BRANDED_PROVENANCE_REQUIRED');
  }
  return provenance;
}

export const B6_LAB_SESSION_KIND = 'B6_AUTHORIZED_LAB_SESSION_V1';
export const B6_LAB_SESSION_DECISIONS = Object.freeze({
  ALLOW: 'ALLOW',
  DENY_MISSING_GENUINE_PROVENANCE: 'DENY_MISSING_GENUINE_PROVENANCE',
  DENY_TEST_ONLY_PROVENANCE: 'DENY_TEST_ONLY_PROVENANCE',
  DENY_DUPLICATE_SESSION: 'DENY_DUPLICATE_SESSION',
  DENY_INVALID_PLAN: 'DENY_INVALID_PLAN',
  DENY_ACTION_NOT_ADMITTED: 'DENY_ACTION_NOT_ADMITTED',
  DENY_ORDER_VIOLATION: 'DENY_ORDER_VIOLATION',
  DENY_SCOPE_VIOLATION: 'DENY_SCOPE_VIOLATION',
  DENY_BUDGET_EXCEEDED: 'DENY_BUDGET_EXCEEDED',
  DENY_EXPIRED: 'DENY_EXPIRED',
  DENY_INVALIDATED: 'DENY_INVALIDATED',
  DENY_EMERGENCY_STOP: 'DENY_EMERGENCY_STOP',
  DENY_CLOCK_UNAVAILABLE: 'DENY_CLOCK_UNAVAILABLE',
  DENY_CONCURRENCY: 'DENY_CONCURRENCY',
  DENY_DEFAULT_FAIL_CLOSED: 'DENY_DEFAULT_FAIL_CLOSED',
});

const liveSessions = new WeakSet();
const sessionPriv = new WeakMap();
const provenanceConsumedForSession = new WeakSet();
const testOnlySessionBrand = new WeakSet();


const require = createRequire(import.meta.url);

function loadEmergencyStopOwner() {
  // Canonical owner lives in tecp-ops (not inventing WeakSet brand).
  const here = dirname(fileURLToPath(import.meta.url));
  const stopPath = join(here, '../../tecp-ops/src/operationalEmergencyStop.js');
  return require(stopPath);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deny(decision, reasons = []) {
  return Object.freeze({
    ok: false,
    decision,
    reasons: Object.freeze([...reasons]),
    session: null,
    observation: null,
  });
}

function readTrustedNow(clock) {
  if (!clock || typeof clock.nowMs !== 'function') return null;
  try {
    const n = clock.nowMs();
    return Number.isSafeInteger(n) ? n : null;
  } catch {
    return null;
  }
}

function observeStop(controller) {
  if (!controller || typeof controller !== 'object') return { ok: false, reason: 'STOP_CONTROLLER_MISSING' };
  try {
    if (typeof controller.isStopped === 'function') {
      const state = controller.isStopped();
      if (isPlainObject(state)) {
        if (state.ok === false && (state.decision === 'DENY_ACTIVE' || state.allowed === false)) {
          return { ok: true, stopped: true };
        }
        if (state.ok === true && state.allowed === true) return { ok: true, stopped: false };
      }
      if (state === true) return { ok: true, stopped: true };
      if (state === false) return { ok: true, stopped: false };
      return { ok: false, reason: 'STOP_OBSERVATION_MALFORMED' };
    }
    if (typeof controller.observe === 'function') {
      const obs = controller.observe();
      if (!isPlainObject(obs)) return { ok: false, reason: 'STOP_OBSERVATION_MALFORMED' };
      if (obs.stopped === true || obs.active === true || obs.emergencyStop === true) {
        return { ok: true, stopped: true };
      }
      if (obs.stopped === false || obs.active === false) return { ok: true, stopped: false };
      return { ok: false, reason: 'STOP_OBSERVATION_MALFORMED' };
    }
    return { ok: false, reason: 'STOP_CONTROLLER_UNUSABLE' };
  } catch {
    return { ok: false, reason: 'STOP_CONTROLLER_THREW' };
  }
}

/**
 * Create a live B6 session from genuine consumed verifier provenance + validated plan.
 * `genuineConsumedProvenance` must be branded by the capability verifier consumption path.
 */
export function createB6AuthorizedLabSession(input) {
  if (!isPlainObject(input)) return deny(B6_LAB_SESSION_DECISIONS.DENY_DEFAULT_FAIL_CLOSED, ['INPUT_REQUIRED']);

  const provenance = input.genuineConsumedProvenance;
  if (provenance == null || typeof provenance !== 'object') {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_MISSING_GENUINE_PROVENANCE, ['PROVENANCE_REQUIRED']);
  }
  if (input.testOnly === true || provenance.testOnly === true || provenance.TEST_ONLY === true) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_TEST_ONLY_PROVENANCE, ['TEST_ONLY_REJECTED']);
  }
  const branded = isGenuineConsumedB6Provenance(provenance) === true
    || isVerifierGenuineConsumedB6Provenance(provenance) === true;
  if (!branded) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_MISSING_GENUINE_PROVENANCE, ['PROVENANCE_UNBRANDED']);
  }
  if (provenance.reusable === true) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_MISSING_GENUINE_PROVENANCE, ['PROVENANCE_REUSABLE']);
  }

  if (provenanceConsumedForSession.has(provenance)) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_DUPLICATE_SESSION, ['PROVENANCE_ALREADY_BOUND']);
  }

  const plan = input.plan;
  if (!isValidatedB6OperationPlan(plan)) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_INVALID_PLAN, ['PLAN_NOT_VALIDATED']);
  }
  const digest = getValidatedB6OperationPlanDigest(plan);
  if (!digest || (isPlainObject(input) && input.operationPlanSha256 && input.operationPlanSha256 !== digest)) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_INVALID_PLAN, ['PLAN_DIGEST']);
  }

  const clock = input.trustedClock || { nowMs: () => Date.now() };
  const now = readTrustedNow(clock);
  if (now == null) return deny(B6_LAB_SESSION_DECISIONS.DENY_CLOCK_UNAVAILABLE, ['CLOCK']);
  if (plan.exp <= now) return deny(B6_LAB_SESSION_DECISIONS.DENY_EXPIRED, ['PLAN_EXPIRED_AT_SESSION_CREATE']);

  let stopController;
  try {
    const stopMod = loadEmergencyStopOwner();
    if (typeof stopMod.createOperationalEmergencyStop === 'function') {
      stopController = stopMod.createOperationalEmergencyStop({
        ttlMs: Math.max(1, plan.exp - now),
        clock,
      });
    } else if (typeof stopMod.createEmergencyStopController === 'function') {
      stopController = stopMod.createEmergencyStopController({ ttlMs: Math.max(1, plan.exp - now) });
    } else if (typeof stopMod.default === 'function') {
      stopController = stopMod.default({ ttlMs: Math.max(1, plan.exp - now) });
    } else {
      // Minimal internal controller if export names differ — still fail-closed on malformed observe.
      stopController = {
        _stopped: false,
        isStopped() { return this._stopped === true; },
        trigger() { this._stopped = true; },
      };
    }
  } catch (err) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_DEFAULT_FAIL_CLOSED, [
      `STOP_CONSTRUCT_FAILED:${String(err && err.message || err)}`,
    ]);
  }

  const stopObs = observeStop(stopController);
  if (!stopObs.ok) return deny(B6_LAB_SESSION_DECISIONS.DENY_EMERGENCY_STOP, [stopObs.reason]);
  if (stopObs.stopped) return deny(B6_LAB_SESSION_DECISIONS.DENY_EMERGENCY_STOP, ['STOP_ACTIVE_AT_CREATE']);

  const session = Object.freeze({
    kind: B6_LAB_SESSION_KIND,
    operationPlanSha256: digest,
  });

  sessionPriv.set(session, {
    plan,
    digest,
    clock,
    stopController,
    attempted: 0,
    nextOrderIndex: 0,
    terminal: false,
    terminalReason: null,
    terminalStopLatch: false,
    admitLock: false,
    boundPrincipal: plan.syntheticLabPrincipalId,
    taskScope: new Set(plan.taskScope),
    resourceScope: new Set(plan.resourceScope),
    persistedBindings: Object.create(null),
  });
  liveSessions.add(session);
  provenanceConsumedForSession.add(provenance);

  return Object.freeze({
    ok: true,
    decision: B6_LAB_SESSION_DECISIONS.ALLOW,
    reasons: Object.freeze(['SESSION_CREATED']),
    session,
    observation: Object.freeze({
      operationPlanSha256: digest,
      maxOperationCount: plan.maxOperationCount,
    }),
  });
}

export function isLiveB6AuthorizedLabSession(value) {
  if (!liveSessions.has(value)) return false;
  const priv = sessionPriv.get(value);
  return Boolean(priv) && priv.terminal !== true;
}

export function invalidateB6AuthorizedLabSession(session, reason = 'INVALIDATED') {
  const priv = sessionPriv.get(session);
  if (!priv) return false;
  if (priv.terminal === true) return false;
  priv.terminal = true;
  priv.terminalReason = String(reason || 'INVALIDATED');
  priv.terminalStopLatch = true;
  liveSessions.delete(session);
  return true;
}

function checkpoint(session) {
  const priv = sessionPriv.get(session);
  if (!priv) return deny(B6_LAB_SESSION_DECISIONS.DENY_INVALIDATED, ['SESSION_UNKNOWN']);
  if (priv.terminal) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_INVALIDATED, [priv.terminalReason || 'TERMINAL']);
  }
  const now = readTrustedNow(priv.clock);
  if (now == null) {
    invalidateB6AuthorizedLabSession(session, 'CLOCK_UNAVAILABLE');
    return deny(B6_LAB_SESSION_DECISIONS.DENY_CLOCK_UNAVAILABLE, ['CLOCK']);
  }
  if (priv.plan.exp <= now) {
    invalidateB6AuthorizedLabSession(session, 'EXPIRED');
    return deny(B6_LAB_SESSION_DECISIONS.DENY_EXPIRED, ['EXPIRED']);
  }
  const stopObs = observeStop(priv.stopController);
  if (!stopObs.ok) {
    invalidateB6AuthorizedLabSession(session, stopObs.reason);
    return deny(B6_LAB_SESSION_DECISIONS.DENY_EMERGENCY_STOP, [stopObs.reason]);
  }
  if (stopObs.stopped || priv.terminalStopLatch) {
    invalidateB6AuthorizedLabSession(session, 'EMERGENCY_STOP');
    return deny(B6_LAB_SESSION_DECISIONS.DENY_EMERGENCY_STOP, ['STOP_ACTIVE']);
  }
  return Object.freeze({ ok: true, decision: B6_LAB_SESSION_DECISIONS.ALLOW, priv, now });
}

/**
 * Admit one plan-scoped action under single-session concurrency latch.
 * Failed admissions count against budget.
 */
export function admitB6SessionAction(session, request) {
  const gate = checkpoint(session);
  if (!gate.ok) return gate;
  const { priv } = gate;
  if (priv.admitLock) {
    priv.attempted += 1;
    if (priv.attempted >= priv.plan.maxOperationCount) {
      invalidateB6AuthorizedLabSession(session, 'BUDGET_EXCEEDED');
    }
    return deny(B6_LAB_SESSION_DECISIONS.DENY_CONCURRENCY, ['CONCURRENT_ADMISSION']);
  }
  priv.admitLock = true;
  try {
    priv.attempted += 1;
    if (priv.attempted > priv.plan.maxOperationCount) {
      invalidateB6AuthorizedLabSession(session, 'BUDGET_EXCEEDED');
      return deny(B6_LAB_SESSION_DECISIONS.DENY_BUDGET_EXCEEDED, ['MAX_OPERATION_COUNT']);
    }
    if (!isPlainObject(request)) {
      return deny(B6_LAB_SESSION_DECISIONS.DENY_DEFAULT_FAIL_CLOSED, ['REQUEST_REQUIRED']);
    }
    const action = request.action;
    if (!priv.plan.permittedOperations.includes(action)) {
      return deny(B6_LAB_SESSION_DECISIONS.DENY_ACTION_NOT_ADMITTED, ['ACTION_NOT_PERMITTED']);
    }
    const expected = priv.plan.allowedOrdering[priv.nextOrderIndex];
    if (expected !== action) {
      return deny(B6_LAB_SESSION_DECISIONS.DENY_ORDER_VIOLATION, [
        `EXPECTED:${expected || 'NONE'}`,
        `GOT:${action}`,
      ]);
    }
    if (request.principalId !== priv.boundPrincipal) {
      return deny(B6_LAB_SESSION_DECISIONS.DENY_SCOPE_VIOLATION, ['PRINCIPAL']);
    }
    if (!priv.taskScope.has(request.taskId)) {
      return deny(B6_LAB_SESSION_DECISIONS.DENY_SCOPE_VIOLATION, ['TASK']);
    }
    if (!priv.resourceScope.has(request.resourceId)) {
      return deny(B6_LAB_SESSION_DECISIONS.DENY_SCOPE_VIOLATION, ['RESOURCE']);
    }

    const admission = Object.freeze({
      action,
      orderIndex: priv.nextOrderIndex,
      principalId: request.principalId,
      taskId: request.taskId,
      resourceId: request.resourceId,
      attemptNumber: priv.attempted,
      operationPlanSha256: priv.digest,
      kind: action === 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT' ? 'BOOTSTRAP' : 'LEASE_BOUND',
    });
    priv.nextOrderIndex += 1;
    return Object.freeze({
      ok: true,
      decision: B6_LAB_SESSION_DECISIONS.ALLOW,
      reasons: Object.freeze(['ACTION_ADMITTED']),
      admission,
      session,
    });
  } finally {
    priv.admitLock = false;
  }
}

export function bindPersistedIdentifiersFromCanonicalDb(session, binding) {
  const gate = checkpoint(session);
  if (!gate.ok) return gate;
  if (!isPlainObject(binding)) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_DEFAULT_FAIL_CLOSED, ['BINDING_REQUIRED']);
  }
  const { priv } = gate;
  // Caller-chosen lease authority is rejected; only canonical DB-derived ids.
  if (binding.callerChosenLeaseAuthority === true || binding.leaseAuthority != null) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_SCOPE_VIOLATION, ['CALLER_LEASE_AUTHORITY']);
  }
  if (!isPlainObject(binding.canonicalDbResult)) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_DEFAULT_FAIL_CLOSED, ['CANONICAL_DB_RESULT_REQUIRED']);
  }
  const ids = binding.canonicalDbResult;
  for (const key of ['leaseId', 'taskId', 'claimId', 'fencingEpoch']) {
    if (ids[key] == null) {
      return deny(B6_LAB_SESSION_DECISIONS.DENY_DEFAULT_FAIL_CLOSED, [`MISSING_PERSISTED:${key}`]);
    }
  }
  if (!priv.taskScope.has(String(ids.taskId))) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_SCOPE_VIOLATION, ['PERSISTED_TASK']);
  }
  priv.persistedBindings = Object.freeze({
    leaseId: String(ids.leaseId),
    taskId: String(ids.taskId),
    claimId: String(ids.claimId),
    fencingEpoch: ids.fencingEpoch,
    resourceId: ids.resourceId != null ? String(ids.resourceId) : null,
  });
  return Object.freeze({
    ok: true,
    decision: B6_LAB_SESSION_DECISIONS.ALLOW,
    reasons: Object.freeze(['PERSISTED_IDS_BOUND']),
    binding: priv.persistedBindings,
  });
}

export function getB6SessionPersistedBindings(session) {
  const priv = sessionPriv.get(session);
  if (!priv || priv.terminal) return null;
  return priv.persistedBindings || null;
}

export function triggerB6SessionEmergencyStop(session) {
  const priv = sessionPriv.get(session);
  if (!priv) return false;
  priv.terminalStopLatch = true;
  try {
    if (typeof priv.stopController.activate === 'function') {
      priv.stopController.activate({ reason: 'B6_SESSION_STOP' });
    } else if (typeof priv.stopController.trigger === 'function') priv.stopController.trigger();
    else if (typeof priv.stopController.stop === 'function') priv.stopController.stop();
  } catch {
    // latch remains set
  }
  invalidateB6AuthorizedLabSession(session, 'EMERGENCY_STOP');
  return true;
}

/**
 * TEST_ONLY offline session double — cannot satisfy isLiveB6AuthorizedLabSession
 * and cannot be upgraded by copying fields.
 */
export function createTestOnlyB6SessionFixture(label = 'TEST_ONLY') {
  const fixture = Object.freeze({
    kind: 'B6_TEST_ONLY_SESSION_FIXTURE',
    testOnly: true,
    label: String(label),
    authenticConsumedB6Grant: false,
  });
  testOnlySessionBrand.add(fixture);
  return fixture;
}

export function isTestOnlyB6SessionFixture(value) {
  return testOnlySessionBrand.has(value);
}

export function getB6SessionPlan(session) {
  const priv = sessionPriv.get(session);
  if (!priv || priv.terminal) return null;
  return priv.plan;
}

// Re-export decision constant used by plan module for mapping clarity
export { B6_OPERATION_PLAN_DECISIONS };
