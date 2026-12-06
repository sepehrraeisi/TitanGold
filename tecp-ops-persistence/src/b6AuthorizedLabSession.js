/**
 * TECP-OPS-PILOT-001 S2 B6 — genuine private bounded laboratory session.
 * One consumed outer grant → at most one live session.
 * TEST_ONLY fixtures and non-authentic seams cannot satisfy the live predicate.
 */

import { createOperationalEmergencyStop } from '../../tecp-ops/src/operationalEmergencyStop.js';
import {
  B6_OPERATION_PLAN_DECISIONS,
  getValidatedB6OperationPlanDigest,
  isValidatedB6OperationPlan,
} from './b6OperationPlan.js';
import {
  getB6ConsumedProvenanceMeta,
  isGenuineConsumedB6Provenance,
} from '../scripts/s2Tier3OwnerCapabilityVerifier.js';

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
  DENY_CALLER_CLOCK: 'DENY_CALLER_CLOCK',
  DENY_CONCURRENCY: 'DENY_CONCURRENCY',
  DENY_CALLER_PERSISTED_IDS: 'DENY_CALLER_PERSISTED_IDS',
  DENY_DEFAULT_FAIL_CLOSED: 'DENY_DEFAULT_FAIL_CLOSED',
});

const liveSessions = new WeakSet();
const terminalSessions = new WeakSet();
const sessionPriv = new WeakMap();
const terminalEvidenceBySession = new WeakMap();
const provenanceConsumedForSession = new WeakSet();
const testOnlySessionBrand = new WeakSet();
const nonAuthenticSeams = new WeakSet();
const genuineSessionsByJti = new Map();
const genuineSessionsByGrant = new Map();
const seamSessionsByKey = new Map();

const internalClock = Object.freeze({
  nowMs() {
    const n = Date.now();
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  },
});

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
    authentic: false,
    testOnly: false,
  });
}

function allow(reasons, extra) {
  return Object.freeze({
    ok: true,
    decision: B6_LAB_SESSION_DECISIONS.ALLOW,
    reasons: Object.freeze(reasons),
    authentic: false,
    ...extra,
  });
}

function copyFrozenPlan(plan) {
  return Object.freeze({
    schemaVersion: plan.schemaVersion,
    repositoryId: plan.repositoryId,
    canonicalMainSha: plan.canonicalMainSha,
    governanceRevision: plan.governanceRevision,
    rule02Blob: plan.rule02Blob,
    rule02Digest: plan.rule02Digest,
    suitePath: plan.suitePath,
    venue: plan.venue,
    attemptId: plan.attemptId,
    syntheticLabPrincipalId: plan.syntheticLabPrincipalId,
    taskScope: Object.freeze([...plan.taskScope]),
    resourceScope: Object.freeze([...plan.resourceScope]),
    permittedOperations: Object.freeze([...plan.permittedOperations]),
    maxOperationCount: plan.maxOperationCount,
    allowedOrdering: Object.freeze([...plan.allowedOrdering]),
    leaseIdempotencyBindingRules: Object.freeze({ ...plan.leaseIdempotencyBindingRules }),
    exp: plan.exp,
    expectedNegativeBoundaries: Object.freeze(
      Array.isArray(plan.expectedNegativeBoundaries)
        ? plan.expectedNegativeBoundaries.map((item) => Object.freeze({ ...item }))
        : [],
    ),
    workerMcpProductionAuthority: plan.workerMcpProductionAuthority,
    scenarioRole: plan.scenarioRole,
    attemptRole: plan.attemptRole,
    scenarioId: plan.scenarioId,
    // Pre-execution rule only — never a post-execution R1 seal/hash.
    preExecutionReplayTargetRule: plan.preExecutionReplayTargetRule,
  });
}

function latchTerminal(session, reason) {
  const priv = sessionPriv.get(session);
  if (!priv) return false;
  if (priv.terminal === true) return false;
  if (!terminalEvidenceBySession.has(session)) {
    terminalEvidenceBySession.set(session, freezeTerminalEvidence(priv));
  }
  priv.terminal = true;
  priv.terminalReason = String(reason || 'INVALIDATED');
  priv.terminalStopLatch = true;
  priv.inFlight = false;
  liveSessions.delete(session);
  terminalSessions.add(session);
  return true;
}

function readStop(controller) {
  if (!controller || typeof controller.isStopped !== 'function') {
    return { ok: false, reason: 'STOP_OWNER_UNUSABLE' };
  }
  let state;
  try {
    state = controller.isStopped();
  } catch {
    return { ok: false, reason: 'STOP_CONTROLLER_THREW' };
  }
  if (!isPlainObject(state)) return { ok: false, reason: 'STOP_OBSERVATION_MALFORMED' };
  if (state.ok === false && state.decision === 'DENY_ACTIVE') {
    return { ok: true, stopped: true };
  }
  if (state.ok === true && state.allowed === true && state.decision === 'ALLOW') {
    return { ok: true, stopped: false };
  }
  return { ok: false, reason: 'STOP_OBSERVATION_MALFORMED' };
}

function installStop(plan, now) {
  let stopController;
  try {
    stopController = createOperationalEmergencyStop({
      ttlMs: Math.max(1, plan.exp - now),
      clock: internalClock,
    });
  } catch {
    return { ok: false, reason: 'STOP_OWNER_UNAVAILABLE' };
  }
  if (
    !stopController
    || stopController.kind !== 'OPERATIONAL_EMERGENCY_STOP'
    || typeof stopController.isStopped !== 'function'
    || typeof stopController.activate !== 'function'
  ) {
    return { ok: false, reason: 'STOP_OWNER_UNUSABLE' };
  }
  const observed = readStop(stopController);
  if (!observed.ok) return { ok: false, reason: observed.reason };
  if (observed.stopped) return { ok: false, reason: 'STOP_ACTIVE_AT_CREATE' };
  return { ok: true, stopController };
}

function claimIdentity(map, key, session) {
  if (!key) return { ok: false, reason: 'IDENTITY_REQUIRED' };
  if (map.has(key)) return { ok: false, reason: 'IDENTITY_ALREADY_BOUND' };
  map.set(key, session);
  return { ok: true };
}

function checkpoint(session) {
  const priv = sessionPriv.get(session);
  if (!priv) return deny(B6_LAB_SESSION_DECISIONS.DENY_INVALIDATED, ['SESSION_UNKNOWN']);
  if (priv.terminal === true || terminalSessions.has(session)) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_INVALIDATED, [priv.terminalReason || 'TERMINAL']);
  }
  const now = internalClock.nowMs();
  if (now == null) {
    latchTerminal(session, 'CLOCK_UNAVAILABLE');
    return deny(B6_LAB_SESSION_DECISIONS.DENY_CLOCK_UNAVAILABLE, ['CLOCK']);
  }
  if (priv.plan.exp <= now) {
    latchTerminal(session, 'EXPIRED');
    return deny(B6_LAB_SESSION_DECISIONS.DENY_EXPIRED, ['PLAN_EXPIRED']);
  }
  if (priv.identity && Number.isSafeInteger(priv.identity.expiry) && priv.identity.expiry <= now) {
    latchTerminal(session, 'GRANT_EXPIRED');
    return deny(B6_LAB_SESSION_DECISIONS.DENY_EXPIRED, ['GRANT_EXPIRED']);
  }
  const stopObs = readStop(priv.stopController);
  if (!stopObs.ok) {
    latchTerminal(session, stopObs.reason);
    return deny(B6_LAB_SESSION_DECISIONS.DENY_EMERGENCY_STOP, [stopObs.reason]);
  }
  if (stopObs.stopped || priv.terminalStopLatch === true) {
    latchTerminal(session, 'EMERGENCY_STOP');
    return deny(B6_LAB_SESSION_DECISIONS.DENY_EMERGENCY_STOP, ['STOP_ACTIVE']);
  }
  return Object.freeze({
    ok: true,
    decision: B6_LAB_SESSION_DECISIONS.ALLOW,
    authentic: priv.authentic === true,
    testOnly: priv.testOnly === true,
    inFlight: priv.inFlight === true,
    attempted: priv.attempted,
    now,
  });
}

function rejectCallerClock(input) {
  if (!isPlainObject(input)) return false;
  return input.trustedClock != null
    || input.clock != null
    || input.nowMs != null
    || input.emergencyStop != null
    || input.stopController != null;
}

/**
 * Live session. Requires a verifier-latched genuine consumed B6 provenance.
 * Caller clocks, caller stop controllers, and caller-minted brands are refused.
 */
export function createB6AuthorizedLabSession(input) {
  if (!isPlainObject(input)) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_DEFAULT_FAIL_CLOSED, ['INPUT_REQUIRED']);
  }
  if (rejectCallerClock(input)) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_CALLER_CLOCK, ['CALLER_CLOCK_OR_STOP_FORBIDDEN']);
  }
  const provenance = input.genuineConsumedProvenance;
  if (provenance == null || typeof provenance !== 'object') {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_MISSING_GENUINE_PROVENANCE, ['PROVENANCE_REQUIRED']);
  }
  if (
    input.testOnly === true
    || provenance.testOnly === true
    || provenance.TEST_ONLY === true
    || isTestOnlyB6SessionFixture(provenance)
  ) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_TEST_ONLY_PROVENANCE, ['TEST_ONLY_REJECTED']);
  }
  if (isGenuineConsumedB6Provenance(provenance) !== true) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_MISSING_GENUINE_PROVENANCE, ['PROVENANCE_UNBRANDED']);
  }
  if (provenance.reusable === true || provenance.authenticConsumedB6Grant !== true) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_MISSING_GENUINE_PROVENANCE, ['PROVENANCE_NOT_CONSUMED_GRANT']);
  }
  const meta = getB6ConsumedProvenanceMeta(provenance);
  if (
    !meta
    || meta.trustClass !== 'OWNER_INSTALLED'
    || meta.durable !== true
    || meta.consumed !== true
    || meta.testOnly === true
  ) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_TEST_ONLY_PROVENANCE, ['GENUINE_TRUST_CLASS_REQUIRED']);
  }
  if (provenanceConsumedForSession.has(provenance)) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_DUPLICATE_SESSION, ['PROVENANCE_ALREADY_BOUND']);
  }

  const plan = input.plan;
  if (!isValidatedB6OperationPlan(plan)) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_INVALID_PLAN, ['PLAN_NOT_VALIDATED']);
  }
  const digest = getValidatedB6OperationPlanDigest(plan);
  if (!digest || meta.operationPlanSha256 !== digest) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_INVALID_PLAN, ['PLAN_DIGEST_BINDING']);
  }
  if (provenance.operationPlanSha256 != null && provenance.operationPlanSha256 !== digest) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_INVALID_PLAN, ['PUBLIC_DIGEST_CONFLICT']);
  }
  if (
    meta.purpose !== 'S2_B6_OWNER_AUTHORIZED_DISPOSABLE_MUTATION_V1'
    || meta.repository !== plan.repositoryId
    || meta.canonicalMain !== plan.canonicalMainSha
    || meta.venue !== plan.venue
    || meta.suitePath !== plan.suitePath
    || meta.governanceRevision !== plan.governanceRevision
    || meta.rule02Blob !== plan.rule02Blob
    || meta.rule02Digest !== plan.rule02Digest
  ) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_INVALID_PLAN, ['PLAN_GRANT_BINDING']);
  }
  if (!Number.isSafeInteger(meta.expiry) || plan.exp > meta.expiry) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_EXPIRED, ['PLAN_EXPIRES_AFTER_GRANT']);
  }
  if (input.operationPlanSha256 != null && input.operationPlanSha256 !== digest) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_INVALID_PLAN, ['CALLER_DIGEST_MISMATCH']);
  }
  if (meta.suitePath !== plan.suitePath) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_INVALID_PLAN, ['SUITE_BINDING']);
  }
  if (provenance.suitePath != null && provenance.suitePath !== plan.suitePath) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_INVALID_PLAN, ['PUBLIC_SUITE_CONFLICT']);
  }
  if (typeof meta.jtiSha256 !== 'string' || meta.jtiSha256.length !== 64) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_MISSING_GENUINE_PROVENANCE, ['JTI_SHA256_REQUIRED']);
  }
  if (typeof meta.capabilityId !== 'string' || meta.capabilityId.length === 0) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_MISSING_GENUINE_PROVENANCE, ['GRANT_ID_REQUIRED']);
  }
  if (genuineSessionsByJti.has(meta.jtiSha256) || genuineSessionsByGrant.has(meta.capabilityId)) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_DUPLICATE_SESSION, ['GRANT_IDENTITY_ALREADY_BOUND']);
  }

  const now = internalClock.nowMs();
  if (now == null) return deny(B6_LAB_SESSION_DECISIONS.DENY_CLOCK_UNAVAILABLE, ['CLOCK']);
  if (plan.exp <= now) return deny(B6_LAB_SESSION_DECISIONS.DENY_EXPIRED, ['PLAN_EXPIRED_AT_SESSION_CREATE']);

  const stop = installStop(plan, now);
  if (!stop.ok) return deny(B6_LAB_SESSION_DECISIONS.DENY_EMERGENCY_STOP, [stop.reason]);

  const privatePlan = copyFrozenPlan(plan);
  const session = Object.freeze({
    kind: B6_LAB_SESSION_KIND,
    operationPlanSha256: digest,
    testOnly: false,
    authenticConsumedB6Grant: true,
  });
  sessionPriv.set(session, {
    plan: privatePlan,
    digest,
    authentic: true,
    testOnly: false,
    stopController: stop.stopController,
    attempted: 0,
    nextOrderIndex: 0,
    committedReplaySeedRecord: null,
    terminal: false,
    terminalReason: null,
    terminalStopLatch: false,
    inFlight: false,
    boundPrincipal: privatePlan.syntheticLabPrincipalId,
    taskScope: new Set(privatePlan.taskScope),
    resourceScope: new Set(privatePlan.resourceScope),
    identity: Object.freeze({
      jtiSha256: meta.jtiSha256,
      capabilityId: meta.capabilityId,
      operationPlanSha256: digest,
      suitePath: privatePlan.suitePath,
      repository: meta.repository,
      canonicalMain: meta.canonicalMain,
      purpose: meta.purpose,
      venue: meta.venue,
      expiry: meta.expiry,
      governanceRevision: meta.governanceRevision,
      rule02Blob: meta.rule02Blob,
      rule02Digest: meta.rule02Digest,
      trustClass: 'OWNER_INSTALLED',
    }),
  });
  const jtiClaim = claimIdentity(genuineSessionsByJti, meta.jtiSha256, session);
  const grantClaim = claimIdentity(genuineSessionsByGrant, meta.capabilityId, session);
  if (!jtiClaim.ok || !grantClaim.ok) {
    sessionPriv.delete(session);
    return deny(B6_LAB_SESSION_DECISIONS.DENY_DUPLICATE_SESSION, ['GRANT_IDENTITY_ALREADY_BOUND']);
  }
  liveSessions.add(session);
  provenanceConsumedForSession.add(provenance);

  return Object.freeze({
    ok: true,
    decision: B6_LAB_SESSION_DECISIONS.ALLOW,
    reasons: Object.freeze(['SESSION_CREATED']),
    session,
    authentic: true,
    testOnly: false,
    observation: Object.freeze({
      operationPlanSha256: digest,
      maxOperationCount: privatePlan.maxOperationCount,
      jtiSha256: meta.jtiSha256,
    }),
  });
}

export function isLiveB6AuthorizedLabSession(value) {
  if (!liveSessions.has(value) || terminalSessions.has(value)) return false;
  const priv = sessionPriv.get(value);
  return Boolean(priv) && priv.authentic === true && priv.testOnly !== true && priv.terminal !== true;
}

export function invalidateB6AuthorizedLabSession(session, reason = 'INVALIDATED') {
  return latchTerminal(session, reason);
}

export function assertB6SessionSecurityCheckpoint(session) {
  const gate = checkpoint(session);
  if (!gate.ok) return gate;
  return Object.freeze({
    ok: true,
    decision: B6_LAB_SESSION_DECISIONS.ALLOW,
    reasons: Object.freeze(['CHECKPOINT_CLEAR']),
    authentic: gate.authentic === true,
    testOnly: gate.testOnly === true,
    inFlight: gate.inFlight === true,
    now: gate.now,
  });
}

export function admitB6SessionAction(session, request, options = {}) {
  const gate = checkpoint(session);
  if (!gate.ok) return gate;
  const priv = sessionPriv.get(session);
  if (!priv) return deny(B6_LAB_SESSION_DECISIONS.DENY_INVALIDATED, ['SESSION_UNKNOWN']);
  if (priv.inFlight === true) {
    priv.attempted += 1;
    if (priv.attempted > priv.plan.maxOperationCount) {
      latchTerminal(session, 'BUDGET_EXCEEDED');
    }
    return deny(B6_LAB_SESSION_DECISIONS.DENY_CONCURRENCY, ['CONCURRENT_ADMISSION']);
  }
  const hold = isPlainObject(options) && options.holdInFlight === true;
  if (hold) priv.inFlight = true;
  let admitted = false;
  try {
    priv.attempted += 1;
    if (priv.attempted > priv.plan.maxOperationCount) {
      latchTerminal(session, 'BUDGET_EXCEEDED');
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
        `EXPECTED_${expected || 'NONE'}`,
        `GOT_${action}`,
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
    const admissionKind = (() => {
      if (action === 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT') return 'BOOTSTRAP';
      if (action === 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT') return 'LEASE_BOUND';
      if (action === 'COMMITTED_OPERATIONAL_REPLAY_SEED') return 'REPLAY_SEED';
      if (action === 'COMMITTED_OPERATIONAL_REPLAY_PROBE') return 'REPLAY_PROBE';
      if (action === 'FAILURE_ROLLBACK_BOUNDED_MUTATION') return 'BOUNDED_ROLLBACK';
      if (action === 'TRIGGER_EMERGENCY_STOP') return 'EMERGENCY_STOP';
      if (action === 'DURABLE_REVOKE_OUTER_JTI') return 'DURABLE_REVOKE';
      return 'OPERATION';
    })();
    // R2 requires the pre-execution rule that probe targets only the immediately
    // preceding authorized in-session seed — never a caller-supplied commitment.
    if (action === 'COMMITTED_OPERATIONAL_REPLAY_PROBE') {
      if (priv.plan.preExecutionReplayTargetRule
        !== 'PROBE_TARGETS_IMMEDIATELY_PRECEDING_IN_SESSION_SEED') {
        return deny(B6_LAB_SESSION_DECISIONS.DENY_SCOPE_VIOLATION, ['REPLAY_TARGET_RULE']);
      }
      if (!priv.committedReplaySeedRecord) {
        return deny(B6_LAB_SESSION_DECISIONS.DENY_DEFAULT_FAIL_CLOSED, ['MISSING_IN_SESSION_SEED']);
      }
    }
    const admission = Object.freeze({
      action,
      orderIndex: priv.nextOrderIndex,
      principalId: request.principalId,
      taskId: request.taskId,
      resourceId: request.resourceId,
      attemptNumber: priv.attempted,
      operationPlanSha256: priv.digest,
      kind: admissionKind,
      scenarioRole: priv.plan.scenarioRole,
      attemptRole: priv.plan.attemptRole,
      inFlight: hold === true,
    });
    priv.nextOrderIndex += 1;
    admitted = true;
    return Object.freeze({
      ok: true,
      decision: B6_LAB_SESSION_DECISIONS.ALLOW,
      reasons: Object.freeze(['ACTION_ADMITTED']),
      admission,
      session,
      authentic: priv.authentic === true,
      testOnly: priv.testOnly === true,
    });
  } finally {
    if (!admitted) priv.inFlight = false;
  }
}

function clearInFlightPrivately(session) {
  const priv = sessionPriv.get(session);
  if (!priv) return false;
  priv.inFlight = false;
  return true;
}

/**
 * Holds the private in-flight lease across the awaited work, then clears it.
 * There is no public release. Callers cannot clear another attempt's lease.
 */
export async function withB6AdmittedInFlight(session, request, work) {
  const admission = admitB6SessionAction(session, request, { holdInFlight: true });
  if (!admission.ok) return admission;
  try {
    return await work(admission.admission);
  } finally {
    clearInFlightPrivately(session);
  }
}

export function isB6SessionInFlight(session) {
  const priv = sessionPriv.get(session);
  return Boolean(priv) && priv.inFlight === true && priv.terminal !== true;
}

/**
 * Caller-supplied persisted identifiers are never authority.
 * Canonical rows are recorded only by the dispatch boundary after its own DB call.
 */
export function bindPersistedIdentifiersFromCanonicalDb(session, binding) {
  void session;
  void binding;
  return deny(B6_LAB_SESSION_DECISIONS.DENY_CALLER_PERSISTED_IDS, [
    'CALLER_SUPPLIED_PERSISTED_IDS_FORBIDDEN',
  ]);
}

export function getB6SessionPersistedBindings() {
  return null;
}

function freezeTerminalEvidence(priv) {
  const plan = priv.plan;
  const identity = priv.identity && typeof priv.identity === 'object' ? priv.identity : null;
  return Object.freeze({
    kind: 'B6_TERMINAL_EVIDENCE_SNAPSHOT',
    authorization: false,
    authenticAuthority: false,
    attemptId: plan && typeof plan.attemptId === 'string' ? plan.attemptId : null,
    sessionRef: identity && typeof identity.jtiSha256 === 'string' ? identity.jtiSha256 : null,
    operationPlanSha256: typeof priv.digest === 'string' ? priv.digest : null,
    grantId: identity && typeof identity.capabilityId === 'string' ? identity.capabilityId : null,
    suitePath: plan && typeof plan.suitePath === 'string' ? plan.suitePath : null,
    principalId: plan && typeof plan.syntheticLabPrincipalId === 'string' ? plan.syntheticLabPrincipalId : null,
    maxOperationCount: plan && Number.isSafeInteger(plan.maxOperationCount) ? plan.maxOperationCount : null,
    governanceRevision: plan && typeof plan.governanceRevision === 'string' ? plan.governanceRevision : null,
    venue: plan && typeof plan.venue === 'string' ? plan.venue : null,
    expiry: identity && Number.isSafeInteger(identity.expiry)
      ? identity.expiry
      : (plan && Number.isSafeInteger(plan.exp) ? plan.exp : null),
    trustClass: identity && typeof identity.trustClass === 'string' ? identity.trustClass : null,
    purpose: identity && typeof identity.purpose === 'string' ? identity.purpose : null,
    repository: identity && typeof identity.repository === 'string'
      ? identity.repository
      : (plan && typeof plan.repositoryId === 'string' ? plan.repositoryId : null),
    canonicalMain: identity && typeof identity.canonicalMain === 'string'
      ? identity.canonicalMain
      : (plan && typeof plan.canonicalMainSha === 'string' ? plan.canonicalMainSha : null),
    attemptNumber: Number.isSafeInteger(priv.attempted) ? priv.attempted : null,
    reconciliationOnly: true,
  });
}

/**
 * Evidence captured before invalidation. Not an authorization object.
 * A terminal session returns the existing snapshot, or null if none was captured.
 */
export function captureB6TerminalEvidenceSnapshot(session) {
  const existing = terminalEvidenceBySession.get(session) || null;
  const priv = sessionPriv.get(session);
  if (!priv) return existing;
  if (priv.terminal === true || terminalSessions.has(session)) return existing;
  if (existing) return existing;
  const snap = freezeTerminalEvidence(priv);
  terminalEvidenceBySession.set(session, snap);
  return snap;
}

export function readB6TerminalEvidenceSnapshot(session) {
  return terminalEvidenceBySession.get(session) || null;
}

export function getB6SessionIdentity(session) {
  const priv = sessionPriv.get(session);
  if (!priv || priv.terminal === true || priv.authentic !== true) return null;
  return priv.identity;
}

export function getB6SessionPlan(session) {
  const priv = sessionPriv.get(session);
  if (!priv || priv.terminal === true) return null;
  return priv.plan;
}

/**
 * Retain the private committed R1 seed record for authorized same-session R2.
 * Execution evidence only — does not mutate the signed plan digest.
 */
export function retainCommittedOperationalReplaySeedRecord(session, record) {
  const priv = sessionPriv.get(session);
  if (!priv || priv.terminal === true) {
    return Object.freeze({ ok: false, decision: 'DENY_SESSION_NOT_LIVE' });
  }
  if (priv.plan.scenarioRole !== 'R_REPLAY') {
    return Object.freeze({ ok: false, decision: 'DENY_WRONG_SCENARIO' });
  }
  if (priv.committedReplaySeedRecord) {
    return Object.freeze({ ok: false, decision: 'DENY_SEED_ALREADY_RETAINED' });
  }
  if (!isPlainObject(record)
    || typeof record.presentationId !== 'string'
    || record.presentationId.length === 0
    || typeof record.presentationIdCommitment !== 'string'
    || !/^[0-9a-f]{64}$/.test(record.presentationIdCommitment)
    || record.committed !== true
    || record.operationPlanSha256 !== priv.digest
    || record.attemptId !== priv.plan.attemptId
    || record.seedAction !== 'COMMITTED_OPERATIONAL_REPLAY_SEED') {
    return Object.freeze({ ok: false, decision: 'DENY_MALFORMED_SEED_RECORD' });
  }
  // Lab-private immutable custody. Public commitments only leave via boundary.
  priv.committedReplaySeedRecord = Object.freeze({
    presentationId: record.presentationId,
    presentationIdCommitment: record.presentationIdCommitment,
    presentationBindingCommitment: typeof record.presentationBindingCommitment === 'string'
      ? record.presentationBindingCommitment
      : null,
    presentationBinding: isPlainObject(record.presentationBinding)
      ? Object.freeze({ ...record.presentationBinding })
      : null,
    operationPlanSha256: record.operationPlanSha256,
    attemptId: record.attemptId,
    sessionRef: typeof record.sessionRef === 'string' ? record.sessionRef : null,
    seedAction: 'COMMITTED_OPERATIONAL_REPLAY_SEED',
    committed: true,
    retainedAtMs: Number.isSafeInteger(record.retainedAtMs) ? record.retainedAtMs : Date.now(),
  });
  return Object.freeze({ ok: true, decision: 'SEED_RETAINED' });
}

/**
 * Retrieve the private committed seed for authorized R2. Does not expose to callers
 * as a mutable object; returns a frozen copy for boundary-owned probe use.
 */
export function getCommittedOperationalReplaySeedRecord(session) {
  const priv = sessionPriv.get(session);
  if (!priv || priv.terminal === true) return null;
  return priv.committedReplaySeedRecord || null;
}

export function triggerB6SessionEmergencyStop(session) {
  const priv = sessionPriv.get(session);
  if (!priv) return false;
  priv.terminalStopLatch = true;
  try {
    if (typeof priv.stopController.activate === 'function') {
      priv.stopController.activate({ reason: 'B6_SESSION_STOP' });
    }
  } catch {
    // Terminal latch still engages. No alternate stop implementation.
  }
  latchTerminal(session, 'EMERGENCY_STOP');
  return true;
}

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

/**
 * Offline admission seam. Same order, scope, budget, and in-flight rules.
 * isLiveB6AuthorizedLabSession is permanently false.
 */
export function createNonAuthenticB6SessionSeam(plan, options = {}) {
  if (!isPlainObject(options)) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_DEFAULT_FAIL_CLOSED, ['OPTIONS_REQUIRED']);
  }
  if (options.authentic === true || options.trustClass === 'OWNER_INSTALLED') {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_TEST_ONLY_PROVENANCE, ['SEAM_CANNOT_CLAIM_GENUINE']);
  }
  if (rejectCallerClock(options)) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_CALLER_CLOCK, ['CALLER_CLOCK_OR_STOP_FORBIDDEN']);
  }
  if (!isValidatedB6OperationPlan(plan)) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_INVALID_PLAN, ['PLAN_NOT_VALIDATED']);
  }
  const digest = getValidatedB6OperationPlanDigest(plan);
  const seamKey = typeof options.seamKey === 'string' && options.seamKey.length > 0
    ? options.seamKey
    : null;
  if (seamKey && seamSessionsByKey.has(seamKey)) {
    return deny(B6_LAB_SESSION_DECISIONS.DENY_DUPLICATE_SESSION, ['SEAM_KEY_ALREADY_BOUND']);
  }
  const now = internalClock.nowMs();
  if (now == null) return deny(B6_LAB_SESSION_DECISIONS.DENY_CLOCK_UNAVAILABLE, ['CLOCK']);
  if (plan.exp <= now) return deny(B6_LAB_SESSION_DECISIONS.DENY_EXPIRED, ['PLAN_EXPIRED_AT_SESSION_CREATE']);
  const stop = installStop(plan, now);
  if (!stop.ok) return deny(B6_LAB_SESSION_DECISIONS.DENY_EMERGENCY_STOP, [stop.reason]);
  const privatePlan = copyFrozenPlan(plan);
  const session = Object.freeze({
    kind: 'B6_NON_AUTHENTIC_SESSION_SEAM',
    testOnly: true,
    authenticConsumedB6Grant: false,
    operationPlanSha256: digest,
  });
  sessionPriv.set(session, {
    plan: privatePlan,
    digest,
    authentic: false,
    testOnly: true,
    stopController: stop.stopController,
    attempted: 0,
    nextOrderIndex: 0,
    committedReplaySeedRecord: null,
    terminal: false,
    terminalReason: null,
    terminalStopLatch: false,
    inFlight: false,
    boundPrincipal: privatePlan.syntheticLabPrincipalId,
    taskScope: new Set(privatePlan.taskScope),
    resourceScope: new Set(privatePlan.resourceScope),
    identity: null,
  });
  if (seamKey) seamSessionsByKey.set(seamKey, session);
  nonAuthenticSeams.add(session);
  return Object.freeze({
    ok: true,
    decision: B6_LAB_SESSION_DECISIONS.ALLOW,
    reasons: Object.freeze(['NON_AUTHENTIC_SEAM_CREATED']),
    session,
    authentic: false,
    testOnly: true,
    observation: Object.freeze({ operationPlanSha256: digest }),
  });
}

export function isNonAuthenticB6SessionSeam(value) {
  if (!nonAuthenticSeams.has(value)) return false;
  const priv = sessionPriv.get(value);
  return Boolean(priv) && priv.authentic !== true && priv.testOnly === true && priv.terminal !== true;
}

export { B6_OPERATION_PLAN_DECISIONS };
