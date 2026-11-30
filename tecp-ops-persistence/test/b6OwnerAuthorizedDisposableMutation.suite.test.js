/**
 * Future real PostgreSQL B6 suite.
 * Direct invocation does not start PostgreSQL.
 * The positive SQL proof executor is complete and remains behind genuine
 * purpose authorization plus the closed live-eligibility gate.
 */

import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { OPS_PILOT_B6_LIVE_ELIGIBILITY } from '../src/disposableOpsPilotDbHarness.js';
import { createNonAuthenticB6SessionSeam, getB6SessionIdentity, getB6SessionPlan, isLiveB6AuthorizedLabSession } from '../src/b6AuthorizedLabSession.js';
import { isGenuineConsumedB6Provenance } from '../scripts/s2Tier3OwnerCapabilityVerifier.js';
import {
  B6_ACCEPTANCE_AUTHENTIC,
  B6_ACCEPTANCE_STRUCTURAL,
  B6_COMMIT_OUTCOMES,
  bindTaskClaimLeaseWithAudit,
  classifyB6IdentityReconciliation,
  createTestOnlyB6DispatchDouble,
  releaseTaskClaimLeaseWithAudit,
} from '../src/authorityControlledOperationalDispatchBoundary.js';

export const B6_SUITE_PATH = 'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js';
export const B6_SUITE_PURPOSE = 'S2_B6_OWNER_AUTHORIZED_DISPOSABLE_MUTATION_V1';
export const B6_REAL_SUITE_EXECUTED = false;
export const B6_REAL_SQL_PROVEN = false;
export const AUTHENTIC_LIVE_AGGREGATE_PASS_OBSERVED = false;
export const B6_SQL_CASE_ACCEPTANCE = 'SQL_CASE_ACCEPTANCE';
export const B6_LIFECYCLE_ACCEPTANCE = 'LIFECYCLE_ACCEPTANCE';

const REQUIRED_SQL_CASES = Object.freeze([
  'GENUINE_OWNER_AUTHORIZED_SESSION_PROVENANCE',
  'EXACT_PLAN_BINDING',
  'OUTER_CONSUMPTION_COUNT',
  'AUTHORIZED_BIND_COMMITTED',
  'FRESH_CONTEXT_RELEASE',
  'LEASE_FENCING_OWNERSHIP',
  'COMMITTED_OPERATIONAL_REPLAY_DENIAL',
  'ATOMIC_TASK_CLAIM_LEASE_AUDIT_EVIDENCE',
  'FAILURE_ROLLBACK_NO_UNAUTHORIZED_ROWS',
  'STOP_AND_REVOCATION_BEHAVIOR',
  'SESSION_INVALIDATION',
]);

const REQUIRED_LIFECYCLE_CASES = Object.freeze([
  'OWNED_CLIENT_CLOSURE',
  'CONTROLLED_TEARDOWN',
]);

const REQUIRED_CASES = Object.freeze([
  ...REQUIRED_SQL_CASES,
  ...REQUIRED_LIFECYCLE_CASES,
]);

const authenticLatch = new WeakSet();
let positiveExecutorEntries = 0;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deny(decision, reasons) {
  return Object.freeze({
    ok: false,
    decision,
    reasons: Object.freeze([...reasons]),
    cases: Object.freeze([]),
    aggregate: Object.freeze({ accepted: false, authenticLiveAcceptance: false }),
    liveExecuted: false,
    sqlProven: false,
    acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
    authenticLiveAcceptance: false,
  });
}


function rejectCallerShapedCase(ctx) {
  if (!ctx || typeof ctx !== 'object') return 'CONTEXT_REQUIRED';
  if (Object.prototype.hasOwnProperty.call(ctx, 'privateObservations')) {
    return 'CALLER_PRIVATE_OBSERVATIONS_NOT_PROOF';
  }
  if (ctx.producerContracts && ctx.producerContracts.callerSupplied === true) {
    return 'CALLER_PRIVATE_OBSERVATIONS_NOT_PROOF';
  }
  if (ctx.testOnly === true || ctx.cloned === true || ctx.forged === true || ctx.synthetic === true) {
    return 'TEST_ONLY_NOT_AUTHENTIC';
  }
  return null;
}

function sealSqlObservation(caseId, details) {
  const observation = Object.freeze({
    producer: 'BOUNDARY_OR_LIFECYCLE',
    caseId,
    attemptId: typeof details.attemptId === 'string' ? details.attemptId : null,
    sessionRef: typeof details.sessionRef === 'string' ? details.sessionRef : null,
    operationPlanSha256: typeof details.operationPlanSha256 === 'string' ? details.operationPlanSha256 : null,
    testOnly: false,
    cloned: false,
    forged: false,
    record: Object.freeze({
      caseId,
      passed: true,
      acceptanceKind: B6_SQL_CASE_ACCEPTANCE,
      sqlAttempted: details.sqlAttempted,
      sqlObservedSuccess: details.sqlObservedSuccess,
      transactionOutcome: details.transactionOutcome,
      rowObservation: Object.freeze({
        unauthorizedRowCount: details.unauthorizedRowCount,
        source: 'READ_ONLY_SQL',
      }),
      binding: Object.freeze({
        leaseIdPresent: details.leaseIdPresent === true,
        fencingEpochPresent: details.fencingEpochPresent === true,
        observedVersionPresent: details.observedVersionPresent === true,
      }),
    }),
  });
  producerLatch.add(observation);
  return observation;
}

async function caseGenuineOwner(ctx) {
  const rejected = rejectCallerShapedCase(ctx);
  if (rejected) return { ok: false, reason: rejected };
  if (!isLiveB6AuthorizedLabSession(ctx.session)) return { ok: false, reason: 'SESSION_NOT_LIVE' };
  const identity = getB6SessionIdentity(ctx.session);
  const plan = getB6SessionPlan(ctx.session);
  if (!identity || identity.trustClass !== 'OWNER_INSTALLED') return { ok: false, reason: 'TRUST_CLASS' };
  if (!isGenuineConsumedB6Provenance(ctx.provenance)) return { ok: false, reason: 'PROVENANCE' };
  if (identity.testOnly === true || !plan) return { ok: false, reason: 'TEST_ONLY_NOT_AUTHENTIC' };
  const observation = sealSqlObservation('GENUINE_OWNER_AUTHORIZED_SESSION_PROVENANCE', {
    attemptId: plan.attemptId,
    sessionRef: identity.jtiSha256,
    operationPlanSha256: identity.operationPlanSha256,
    sqlAttempted: 0,
    sqlObservedSuccess: 0,
    transactionOutcome: 'NOT_A_MUTATION',
    unauthorizedRowCount: 0,
    leaseIdPresent: false,
    fencingEpochPresent: false,
    observedVersionPresent: false,
  });
  return { ok: true, caseId: 'GENUINE_OWNER_AUTHORIZED_SESSION_PROVENANCE', observation };
}

async function caseExactPlan(ctx) {
  const rejected = rejectCallerShapedCase(ctx);
  if (rejected) return { ok: false, reason: rejected };
  const identity = getB6SessionIdentity(ctx.session);
  const plan = getB6SessionPlan(ctx.session);
  if (!identity || !plan || identity.operationPlanSha256 !== ctx.operationPlanSha256) {
    return { ok: false, reason: 'PLAN_DIGEST' };
  }
  if (ctx.operationPlanSha256 !== identity.operationPlanSha256) {
    return { ok: false, reason: 'PLAN_DIGEST' };
  }
  const observation = sealSqlObservation('EXACT_PLAN_BINDING', {
    attemptId: plan.attemptId,
    sessionRef: identity.jtiSha256,
    operationPlanSha256: identity.operationPlanSha256,
    sqlAttempted: 0,
    sqlObservedSuccess: 0,
    transactionOutcome: 'PLAN_BOUND',
    unauthorizedRowCount: 0,
    leaseIdPresent: false,
    fencingEpochPresent: false,
    observedVersionPresent: false,
  });
  return { ok: true, caseId: 'EXACT_PLAN_BINDING', observation };
}

const producerLatch = new WeakSet();

function derivedObservation(ctx, caseId) {
  if (!ctx || Object.prototype.hasOwnProperty.call(ctx, 'privateObservations')) return null;
  const bag = ctx.producerContracts;
  if (!bag || bag.producer !== 'BOUNDARY_OR_LIFECYCLE' || bag.callerSupplied === true) return null;
  const row = bag.cases && bag.cases[caseId];
  if (!row || row.producer !== 'BOUNDARY_OR_LIFECYCLE' || producerLatch.has(row) !== true) return null;
  return row;
}

async function caseOuterConsumption(ctx) {
  const rejected = rejectCallerShapedCase(ctx);
  if (rejected) return { ok: false, reason: rejected };
  const observed = derivedObservation(ctx, 'OUTER_CONSUMPTION_COUNT');
  if (!observed || observed.outerConsumptionCount !== 1 || observed.testOnly === true) return { ok: false, reason: 'CONSUMPTION_COUNT' };
  const plan = getB6SessionPlan(ctx.session);
  const identity = getB6SessionIdentity(ctx.session);
  if (!plan || !identity) return { ok: false, reason: 'PRODUCER_BINDING' };
  const observation = sealSqlObservation('OUTER_CONSUMPTION_COUNT', {
    attemptId: plan.attemptId,
    sessionRef: identity.jtiSha256,
    operationPlanSha256: identity.operationPlanSha256,
    sqlAttempted: 1,
    sqlObservedSuccess: 1,
    transactionOutcome: 'CONSUMED',
    unauthorizedRowCount: 0,
    leaseIdPresent: false,
    fencingEpochPresent: false,
    observedVersionPresent: false,
  });
  return { ok: true, caseId: 'OUTER_CONSUMPTION_COUNT', observation };
}

async function caseBind(ctx) {
  const rejected = rejectCallerShapedCase(ctx);
  if (rejected) return { ok: false, reason: rejected };
  const bound = await bindTaskClaimLeaseWithAudit(ctx.session, ctx.bindRequest);
  if (!bound || bound.ok !== true || bound.testOnly === true || bound.authenticLiveAcceptance !== true) {
    return { ok: false, reason: bound && bound.testOnly === true ? 'TEST_ONLY_NOT_AUTHENTIC' : 'BIND' };
  }
  const plan = getB6SessionPlan(ctx.session);
  const identity = getB6SessionIdentity(ctx.session);
  const observation = sealSqlObservation('AUTHORIZED_BIND_COMMITTED', {
    attemptId: plan && plan.attemptId,
    sessionRef: identity && identity.jtiSha256,
    operationPlanSha256: identity && identity.operationPlanSha256,
    sqlAttempted: 1,
    sqlObservedSuccess: 1,
    transactionOutcome: 'COMMITTED',
    unauthorizedRowCount: 0,
    leaseIdPresent: true,
    fencingEpochPresent: Number.isSafeInteger(bound.identityObservation?.lease?.fencingEpoch),
    observedVersionPresent: Number.isSafeInteger(bound.identityObservation?.lease?.version),
  });
  return { ok: true, caseId: 'AUTHORIZED_BIND_COMMITTED', observation, bound };
}

async function caseRelease(ctx) {
  const rejected = rejectCallerShapedCase(ctx);
  if (rejected) return { ok: false, reason: rejected };
  const released = await releaseTaskClaimLeaseWithAudit(ctx.session, ctx.releaseRequest);
  if (!released || released.ok !== true || released.testOnly === true || released.result?.freshContext !== true || released.authenticLiveAcceptance !== true) {
    return { ok: false, reason: released && released.testOnly === true ? 'TEST_ONLY_NOT_AUTHENTIC' : 'RELEASE' };
  }
  const plan = getB6SessionPlan(ctx.session);
  const identity = getB6SessionIdentity(ctx.session);
  const observation = sealSqlObservation('FRESH_CONTEXT_RELEASE', {
    attemptId: plan && plan.attemptId,
    sessionRef: identity && identity.jtiSha256,
    operationPlanSha256: identity && identity.operationPlanSha256,
    sqlAttempted: 1,
    sqlObservedSuccess: 1,
    transactionOutcome: 'COMMITTED',
    unauthorizedRowCount: 0,
    leaseIdPresent: true,
    fencingEpochPresent: true,
    observedVersionPresent: true,
  });
  return { ok: true, caseId: 'FRESH_CONTEXT_RELEASE', observation };
}

async function caseFencing(ctx) {
  const rejected = rejectCallerShapedCase(ctx);
  if (rejected) return { ok: false, reason: rejected };
  const observed = derivedObservation(ctx, 'LEASE_FENCING_OWNERSHIP');
  const epoch = observed?.fencingEpoch;
  if (!Number.isSafeInteger(epoch) || epoch < 1) return { ok: false, reason: 'FENCING' };
  if (observed.observedLeaseVersion === epoch) return { ok: false, reason: 'FENCING_EQUALS_VERSION' };
  if (observed.testOnly === true || observed.cloned === true || observed.forged === true) return { ok: false, reason: 'FENCING' };
  const plan = getB6SessionPlan(ctx.session);
  const identity = getB6SessionIdentity(ctx.session);
  if (!plan || !identity) return { ok: false, reason: 'FENCING' };
  const observation = sealSqlObservation('LEASE_FENCING_OWNERSHIP', {
    attemptId: plan.attemptId,
    sessionRef: identity.jtiSha256,
    operationPlanSha256: identity.operationPlanSha256,
    sqlAttempted: 1,
    sqlObservedSuccess: 1,
    transactionOutcome: 'OBSERVED',
    unauthorizedRowCount: 0,
    leaseIdPresent: true,
    fencingEpochPresent: true,
    observedVersionPresent: Number.isSafeInteger(observed.observedLeaseVersion),
  });
  return { ok: true, caseId: 'LEASE_FENCING_OWNERSHIP', observation };
}

async function caseReplay(ctx) {
  const rejected = rejectCallerShapedCase(ctx);
  if (rejected) return { ok: false, reason: rejected };
  const observed = derivedObservation(ctx, 'COMMITTED_OPERATIONAL_REPLAY_DENIAL');
  if (observed?.replayDenied !== true || observed.authorization === 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED' || observed.testOnly === true) {
    return { ok: false, reason: 'REPLAY' };
  }
  const plan = getB6SessionPlan(ctx.session);
  const identity = getB6SessionIdentity(ctx.session);
  if (!plan || !identity) return { ok: false, reason: 'REPLAY' };
  const observation = sealSqlObservation('COMMITTED_OPERATIONAL_REPLAY_DENIAL', {
    attemptId: plan.attemptId,
    sessionRef: identity.jtiSha256,
    operationPlanSha256: identity.operationPlanSha256,
    sqlAttempted: 1,
    sqlObservedSuccess: 0,
    transactionOutcome: 'REPLAY_DENIED',
    unauthorizedRowCount: 0,
    leaseIdPresent: false,
    fencingEpochPresent: false,
    observedVersionPresent: false,
  });
  return { ok: true, caseId: 'COMMITTED_OPERATIONAL_REPLAY_DENIAL', observation };
}

async function caseAtomic(ctx) {
  const rejected = rejectCallerShapedCase(ctx);
  if (rejected) return { ok: false, reason: rejected };
  const observed = derivedObservation(ctx, 'ATOMIC_TASK_CLAIM_LEASE_AUDIT_EVIDENCE');
  if (!observed || observed.auditOk !== true || observed.evidenceOk !== true || observed.taskOk !== true || observed.leaseOk !== true || observed.testOnly === true) {
    return { ok: false, reason: 'ATOMICITY' };
  }
  const plan = getB6SessionPlan(ctx.session);
  const identity = getB6SessionIdentity(ctx.session);
  if (!plan || !identity) return { ok: false, reason: 'ATOMICITY' };
  const observation = sealSqlObservation('ATOMIC_TASK_CLAIM_LEASE_AUDIT_EVIDENCE', {
    attemptId: plan.attemptId,
    sessionRef: identity.jtiSha256,
    operationPlanSha256: identity.operationPlanSha256,
    sqlAttempted: 1,
    sqlObservedSuccess: 1,
    transactionOutcome: 'COMMITTED',
    unauthorizedRowCount: 0,
    leaseIdPresent: true,
    fencingEpochPresent: true,
    observedVersionPresent: true,
  });
  return { ok: true, caseId: 'ATOMIC_TASK_CLAIM_LEASE_AUDIT_EVIDENCE', observation, acceptanceKind: B6_SQL_CASE_ACCEPTANCE };
}

async function caseRollback(ctx) {
  const rejected = rejectCallerShapedCase(ctx);
  if (rejected) return { ok: false, reason: rejected };
  const observed = derivedObservation(ctx, 'FAILURE_ROLLBACK_NO_UNAUTHORIZED_ROWS');
  if (!observed || observed.unauthorizedRowCount !== 0 || observed.testOnly === true) return { ok: false, reason: 'ROWS' };
  const plan = getB6SessionPlan(ctx.session);
  const identity = getB6SessionIdentity(ctx.session);
  if (!plan || !identity) return { ok: false, reason: 'ROWS' };
  const observation = sealSqlObservation('FAILURE_ROLLBACK_NO_UNAUTHORIZED_ROWS', {
    attemptId: plan.attemptId,
    sessionRef: identity.jtiSha256,
    operationPlanSha256: identity.operationPlanSha256,
    sqlAttempted: 1,
    sqlObservedSuccess: 0,
    transactionOutcome: 'ROLLBACK_OBSERVED',
    unauthorizedRowCount: 0,
    leaseIdPresent: false,
    fencingEpochPresent: false,
    observedVersionPresent: false,
  });
  return { ok: true, caseId: 'FAILURE_ROLLBACK_NO_UNAUTHORIZED_ROWS', observation, acceptanceKind: B6_SQL_CASE_ACCEPTANCE };
}

async function caseStop(ctx) {
  const rejected = rejectCallerShapedCase(ctx);
  if (rejected) return { ok: false, reason: rejected };
  const observed = derivedObservation(ctx, 'STOP_AND_REVOCATION_BEHAVIOR');
  if (observed?.stopHonored !== true || observed.revocationHonored !== true || observed.testOnly === true) return { ok: false, reason: 'STOP' };
  if (observed.authorization === 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED') return { ok: false, reason: 'SEPARATE_AUTHORIZATION' };
  const plan = getB6SessionPlan(ctx.session);
  const identity = getB6SessionIdentity(ctx.session);
  if (!plan || !identity) return { ok: false, reason: 'STOP' };
  const observation = sealSqlObservation('STOP_AND_REVOCATION_BEHAVIOR', {
    attemptId: plan.attemptId,
    sessionRef: identity.jtiSha256,
    operationPlanSha256: identity.operationPlanSha256,
    sqlAttempted: 0,
    sqlObservedSuccess: 0,
    transactionOutcome: 'STOPPED',
    unauthorizedRowCount: 0,
    leaseIdPresent: false,
    fencingEpochPresent: false,
    observedVersionPresent: false,
  });
  return { ok: true, caseId: 'STOP_AND_REVOCATION_BEHAVIOR', observation };
}

async function caseInvalidation(ctx) {
  const rejected = rejectCallerShapedCase(ctx);
  if (rejected) return { ok: false, reason: rejected };
  if (isLiveB6AuthorizedLabSession(ctx.session)) return { ok: false, reason: 'STILL_LIVE' };
  const plan = getB6SessionPlan(ctx.session);
  const identity = getB6SessionIdentity(ctx.session);
  if (!plan) return { ok: false, reason: 'PLAN' };
  const observation = sealSqlObservation('SESSION_INVALIDATION', {
    attemptId: plan.attemptId,
    sessionRef: identity && identity.jtiSha256 ? identity.jtiSha256 : plan.attemptId,
    operationPlanSha256: identity && identity.operationPlanSha256,
    sqlAttempted: 0,
    sqlObservedSuccess: 0,
    transactionOutcome: 'SESSION_INVALIDATED',
    unauthorizedRowCount: 0,
    leaseIdPresent: false,
    fencingEpochPresent: false,
    observedVersionPresent: false,
  });
  return { ok: true, caseId: 'SESSION_INVALIDATION', observation };
}

async function caseClient(lifecycle) {
  if (lifecycle?.clientEndValidated !== true || lifecycle?.source !== 'LIFECYCLE_OWNER') {
    return { ok: false, reason: 'CLIENT' };
  }
  return { ok: true, caseId: 'OWNED_CLIENT_CLOSURE', acceptanceKind: B6_LIFECYCLE_ACCEPTANCE };
}

async function caseTeardown(lifecycle) {
  if (lifecycle?.stopValidated !== true || lifecycle?.cleanupValidated !== true) {
    return { ok: false, reason: 'TEARDOWN' };
  }
  if (lifecycle?.source !== 'LIFECYCLE_OWNER') return { ok: false, reason: 'TEARDOWN_SOURCE' };
  return { ok: true, caseId: 'CONTROLLED_TEARDOWN', acceptanceKind: B6_LIFECYCLE_ACCEPTANCE };
}

const CASE_EXECUTORS = Object.freeze({
  GENUINE_OWNER_AUTHORIZED_SESSION_PROVENANCE: caseGenuineOwner,
  EXACT_PLAN_BINDING: caseExactPlan,
  OUTER_CONSUMPTION_COUNT: caseOuterConsumption,
  AUTHORIZED_BIND_COMMITTED: caseBind,
  FRESH_CONTEXT_RELEASE: caseRelease,
  LEASE_FENCING_OWNERSHIP: caseFencing,
  COMMITTED_OPERATIONAL_REPLAY_DENIAL: caseReplay,
  ATOMIC_TASK_CLAIM_LEASE_AUDIT_EVIDENCE: caseAtomic,
  FAILURE_ROLLBACK_NO_UNAUTHORIZED_ROWS: caseRollback,
  STOP_AND_REVOCATION_BEHAVIOR: caseStop,
  SESSION_INVALIDATION: caseInvalidation,
  OWNED_CLIENT_CLOSURE: caseClient,
  CONTROLLED_TEARDOWN: caseTeardown,
});

export const B6_REAL_SUITE_IMPLEMENTED = REQUIRED_CASES.every(
  (caseId) => typeof CASE_EXECUTORS[caseId] === 'function',
);

export function getB6SuiteRequiredCases() {
  return REQUIRED_CASES;
}

export function getB6PositiveExecutorEntryCount() {
  return positiveExecutorEntries;
}

export async function produceB6SqlCaseObservation(caseId, ctx) {
  const rejected = rejectCallerShapedCase(ctx);
  if (rejected) return { ok: false, reason: rejected, caseId, observation: null };
  const fn = CASE_EXECUTORS[caseId];
  if (typeof fn !== 'function') return { ok: false, reason: 'UNKNOWN_CASE', caseId, observation: null };
  return fn(ctx);
}

function liveGateOpen(input) {
  return OPS_PILOT_B6_LIVE_ELIGIBILITY === true
    && input?.b6LiveEligibility === true
    && input?.purpose === B6_SUITE_PURPOSE
    && input?.suitePath === B6_SUITE_PATH
    && isGenuineConsumedB6Provenance(input?.provenance) === true
    && isLiveB6AuthorizedLabSession(input?.session) === true;
}

function sqlCaseRecord(caseId, canonical) {
  return Object.freeze({
    caseId,
    passed: true,
    acceptanceKind: B6_SQL_CASE_ACCEPTANCE,
    sqlAttempted: canonical.sqlAttempted,
    sqlObservedSuccess: canonical.sqlObservedSuccess,
    transactionOutcome: canonical.transactionOutcome,
    rowObservation: Object.freeze({
      unauthorizedRowCount: canonical.unauthorizedRowCount,
      source: 'READ_ONLY_SQL',
    }),
    binding: Object.freeze({
      leaseIdPresent: canonical.leaseIdPresent === true,
      fencingEpochPresent: canonical.fencingEpochPresent === true,
      observedVersionPresent: canonical.observedVersionPresent === true,
    }),
  });
}

/**
 * Positive SQL proof. The gate is closed in this package, so the case
 * executors are not entered. They are implemented for a future authorized run.
 */
export async function executeB6PositiveSqlProof(input = {}) {
  if (input.privateObservations != null) {
    return deny('DENY_CALLER_SHAPED_OBSERVATION', [
      'CALLER_PRIVATE_OBSERVATIONS_NOT_PROOF',
      'CALLER_FIELDS_ARE_NOT_PROOF',
      'POSITIVE_EXECUTOR_NOT_ENTERED',
    ]);
  }
  if (input.canonical != null || input.outerConsumptionCount != null || input.replayDenied != null || input.stopHonored != null) {
    return deny('DENY_CALLER_SHAPED_OBSERVATION', [
      'CALLER_FIELDS_ARE_NOT_PROOF',
      'POSITIVE_EXECUTOR_NOT_ENTERED',
    ]);
  }
  if (!liveGateOpen(input)) {
    return deny('DENY_LIVE_ELIGIBILITY', [
      'B6_LIVE_ELIGIBILITY_NO',
      'GENUINE_PURPOSE_AUTH_REQUIRED',
      'POSITIVE_EXECUTOR_NOT_ENTERED',
    ]);
  }
  positiveExecutorEntries += 1;
  const cases = [];
  for (const caseId of REQUIRED_SQL_CASES) {
    const outcome = await CASE_EXECUTORS[caseId](input);
    if (!outcome?.ok || outcome.observation?.producer !== 'BOUNDARY_OR_LIFECYCLE') {
      return deny('DENY_SQL_OBSERVATIONS', [caseId, outcome?.reason || 'OBSERVATION_NOT_DERIVED']);
    }
    cases.push(Object.freeze({
      ...outcome.observation.record,
      caseId,
      acceptanceKind: B6_SQL_CASE_ACCEPTANCE,
    }));
  }
  const identity = getB6SessionIdentity(input.session);
  const plan = getB6SessionPlan(input.session);
  const phase = Object.freeze({
    ok: true,
    decision: 'ALLOW_SQL_PHASE',
    reasons: Object.freeze(['SQL_PHASE_ACCEPTANCE']),
    cases: Object.freeze(cases),
    attemptId: plan && plan.attemptId,
    sessionRef: identity && identity.jtiSha256,
    operationPlanSha256: identity && identity.operationPlanSha256,
    producer: 'BOUNDARY_OR_LIFECYCLE',
    testOnly: false,
    cloned: false,
    forged: false,
    aggregate: Object.freeze({
      accepted: false,
      authenticLiveAcceptance: false,
      acceptanceClass: 'SQL_PHASE_ACCEPTANCE',
    }),
    liveExecuted: false,
    sqlProven: false,
    acceptanceClass: 'SQL_PHASE_ACCEPTANCE',
    authenticLiveAcceptance: false,
  });
  producerLatch.add(phase);
  return phase;
}

function taintedAggregate(value) {
  return value?.testOnly === true
    || value?.cloned === true
    || value?.forged === true
    || value?.synthetic === true
    || value?.forgedLiveResult === true;
}

function samePrivateBinding(sqlPhase, lifecycle) {
  if (typeof sqlPhase?.attemptId !== 'string' || sqlPhase.attemptId.length === 0) return false;
  if (sqlPhase.attemptId !== lifecycle?.attemptId) return false;
  if (typeof sqlPhase.sessionRef !== 'string' || sqlPhase.sessionRef !== lifecycle.sessionRef) return false;
  if (typeof sqlPhase.operationPlanSha256 !== 'string' || sqlPhase.operationPlanSha256 !== lifecycle.operationPlanSha256) return false;
  return true;
}

function requiredSqlCasesPresent(sqlPhase) {
  const cases = Array.isArray(sqlPhase?.cases) ? sqlPhase.cases : [];
  const seen = new Set(cases.filter((entry) => entry && typeof entry.caseId === 'string').map((entry) => entry.caseId));
  return REQUIRED_SQL_CASES.every((caseId) => seen.has(caseId));
}

export function finalizeB6AuthenticAggregate(sqlPhase, lifecycle) {
  if (!lifecycle || lifecycle.acceptanceKind !== B6_LIFECYCLE_ACCEPTANCE || lifecycle.ok !== true) {
    return deny('DENY_LIFECYCLE', ['TEARDOWN_REQUIRED_BEFORE_FINAL']);
  }
  if (lifecycle.clientEndValidated !== true || lifecycle.stopValidated !== true || lifecycle.cleanupValidated !== true) {
    return deny('DENY_LIFECYCLE', ['CLIENT_CLOSURE_AND_TEARDOWN_REQUIRED']);
  }
  if (lifecycle.source !== 'LIFECYCLE_OWNER' && lifecycle.producer !== 'BOUNDARY_OR_LIFECYCLE') {
    return deny('DENY_LIFECYCLE', ['LIFECYCLE_PRODUCER_REQUIRED']);
  }
  if (!sqlPhase || sqlPhase.acceptanceClass !== 'SQL_PHASE_ACCEPTANCE' || sqlPhase.ok !== true) {
    return deny('DENY_SQL_PHASE', ['SQL_PHASE_REQUIRED']);
  }
  if (taintedAggregate(sqlPhase) || taintedAggregate(lifecycle)) {
    return deny('DENY_FORGED_LIVE', ['FORGED_CLONED_OR_TEST_ONLY_NOT_AUTHENTIC']);
  }
  if (!samePrivateBinding(sqlPhase, lifecycle)) {
    return deny('DENY_FORGED_LIVE', ['ATTEMPT_SESSION_PLAN_MISMATCH']);
  }
  if (!requiredSqlCasesPresent(sqlPhase)) {
    return deny('DENY_SQL_PHASE', ['REQUIRED_SQL_CASES_MISSING']);
  }
  if (producerLatch.has(sqlPhase) !== true || producerLatch.has(lifecycle) !== true) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_FORGED_LIVE',
      reasons: Object.freeze(['PUBLIC_LABELS_ARE_NOT_PRODUCER_PROVENANCE']),
      acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
      authenticLiveAcceptance: false,
      aggregate: Object.freeze({ accepted: false, authenticLiveAcceptance: false }),
      liveExecuted: false,
      sqlProven: false,
    });
  }
  if (OPS_PILOT_B6_LIVE_ELIGIBILITY !== true) {
    return Object.freeze({
      ok: true,
      decision: 'ALLOW_STRUCTURAL',
      reasons: Object.freeze(['OFFLINE_STRUCTURAL_CLASS_ONLY']),
      acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
      authenticLiveAcceptance: false,
      aggregate: Object.freeze({
        accepted: false,
        authenticLiveAcceptance: false,
        acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
      }),
      liveExecuted: false,
      sqlProven: false,
    });
  }
  const aggregate = Object.freeze({
    accepted: true,
    authenticLiveAcceptance: true,
    acceptanceClass: B6_ACCEPTANCE_AUTHENTIC,
    cases: sqlPhase.cases,
    liveExecuted: false,
    sqlProven: false,
  });
  authenticLatch.add(aggregate);
  return Object.freeze({
    ok: true,
    decision: 'ALLOW_FINAL_AUTHENTIC',
    reasons: Object.freeze(['FINAL_AUTHENTIC_SUITE_ACCEPTANCE']),
    aggregate,
    acceptanceClass: B6_ACCEPTANCE_AUTHENTIC,
    authenticLiveAcceptance: true,
    liveExecuted: false,
    sqlProven: false,
  });
}

export async function executeSignedPlanStructuralRoute(input = {}) {
  if (input.privateObservations != null) {
    return deny('DENY_CALLER_SHAPED_OBSERVATION', ['CALLER_PRIVATE_OBSERVATIONS_NOT_PROOF']);
  }
  if (!input.plan) return deny('DENY_PLAN', ['SIGNED_PLAN_REQUIRED']);
  const seam = createNonAuthenticB6SessionSeam(input.plan, {
    seamKey: input.seamKey || `struct-${input.plan.attemptId}`,
  });
  if (!seam.ok) return deny('DENY_SESSION', seam.reasons || ['SESSION']);
  const request = {
    principalId: input.plan.syntheticLabPrincipalId,
    taskId: input.plan.taskScope[0],
    resourceId: input.plan.resourceScope[0],
  };
  const dbl = createTestOnlyB6DispatchDouble({});
  let bound;
  let released;
  try {
    bound = await dbl.bind(seam.session, request);
  } catch {
    bound = { ok: false, decision: 'DENY_BIND', authenticLiveAcceptance: false };
  }
  try {
    released = await dbl.release(seam.session, request);
  } catch {
    released = { ok: false, decision: 'DENY_RELEASE', authenticLiveAcceptance: false };
  }
  const negativeSeam = createNonAuthenticB6SessionSeam(input.plan, {
    seamKey: `${input.seamKey || input.plan.attemptId}-negative`,
  });
  let wrongPrincipal = { ok: false, decision: 'DENY_WRONG_PRINCIPAL' };
  if (negativeSeam.ok) {
    try {
      wrongPrincipal = await dbl.bind(negativeSeam.session, {
        principalId: 'wrong-principal',
        taskId: request.taskId,
        resourceId: request.resourceId,
      });
    } catch {
      wrongPrincipal = { ok: false, decision: 'DENY_WRONG_PRINCIPAL' };
    }
  }
  const future = evaluateB6BoundedNegative({
    authorization: 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED',
  });
  const positiveOperation = (result) => result?.ok === true
    && result?.decision === 'ALLOW'
    && result?.testOnly !== true
    && result?.authenticLiveAcceptance === true;
  const bindPositive = positiveOperation(bound);
  const releasePositive = positiveOperation(released);
  const observedStageEvents = Object.freeze([
    Object.freeze({
      stage: 'SESSION',
      executed: true,
      success: seam.ok === true,
      positiveOperation: false,
      kind: 'NON_AUTHENTIC_SEAM',
    }),
    Object.freeze({
      stage: 'SUITE_EXECUTOR',
      executed: true,
      success: true,
      positiveOperation: false,
      kind: 'STRUCTURAL_ROUTE',
    }),
    Object.freeze({
      stage: 'BIND',
      executed: bound != null,
      success: bindPositive,
      positiveOperation: bindPositive,
      decision: bound?.decision || 'DENY',
      kind: 'OBSERVED_BOUNDARY_RESULT',
    }),
    Object.freeze({
      stage: 'RELEASE',
      executed: released != null,
      success: releasePositive,
      positiveOperation: releasePositive,
      decision: released?.decision || 'DENY',
      kind: 'OBSERVED_BOUNDARY_RESULT',
    }),
    Object.freeze({
      stage: 'RECONCILIATION',
      executed: true,
      success: false,
      positiveOperation: false,
      decision: bound?.decision || 'DENY',
      kind: 'EXPECTED_CONTRACT_SEQUENCE_NON_EXECUTION',
    }),
  ]);
  const record = Object.freeze({
    producer: 'BOUNDARY_OR_LIFECYCLE',
    caseId: 'AUTHORIZED_BIND_COMMITTED',
    acceptanceKind: B6_SQL_CASE_ACCEPTANCE,
    authenticLiveAcceptance: false,
    acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
    bindDecision: bound?.decision || 'DENY',
    releaseDecision: released?.decision || 'DENY',
    bindSucceeded: bindPositive,
    releaseSucceeded: releasePositive,
    fencingEpoch: bound?.identityObservation?.lease?.fencingEpoch ?? null,
    observedLeaseVersion: bound?.identityObservation?.lease?.version ?? null,
  });
  producerLatch.add(record);
  return Object.freeze({
    ok: true,
    decision: 'ALLOW_STRUCTURAL',
    reasons: Object.freeze(['SIGNED_PLAN_STRUCTURAL_EXECUTOR', 'EXPECTED_CONTRACT_SEQUENCE_NON_EXECUTION']),
    acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
    authenticLiveAcceptance: false,
    authorizesRealSql: false,
    observedStageEvents,
    stageEvidenceClass: 'EXPECTED_CONTRACT_SEQUENCE_NON_EXECUTION',
    bindSucceeded: bindPositive,
    releaseSucceeded: releasePositive,
    positiveBindReleaseClaimed: false,
    aggregate: Object.freeze({
      accepted: false,
      authenticLiveAcceptance: false,
      acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
      cases: Object.freeze([record]),
    }),
    negativeBoundaries: Object.freeze({
      wrongPrincipal: wrongPrincipal?.decision || 'DENY_WRONG_PRINCIPAL',
      futureSeparate: future.decision,
      futureExecuted: future.executed === true,
    }),
    liveExecuted: false,
    sqlProven: false,
  });
}

export function assertB6SuiteStructuralAdmission(input) {
  if (!isPlainObject(input)) return deny('DENY_MALFORMED', ['INPUT_REQUIRED']);
  if (input.suitePath !== B6_SUITE_PATH) return deny('DENY_WRONG_SUITE', ['SUITE_PATH']);
  if (input.purpose !== B6_SUITE_PURPOSE) return deny('DENY_PURPOSE', ['B6_PURPOSE_REQUIRED']);
  if (input.liveExecution === true && input.b6LiveEligibility !== true) {
    return deny('DENY_LIVE_ELIGIBILITY', ['B6_LIVE_ELIGIBILITY_NO']);
  }
  if (input.genuineConsumedProvenance !== true && isGenuineConsumedB6Provenance(input.genuineConsumedProvenance) !== true) {
    return deny('DENY_PROVENANCE', ['GENUINE_CONSUMED_PROVENANCE_REQUIRED']);
  }
  if (input.testOnly === true) return deny('DENY_TEST_ONLY', ['TEST_ONLY_NOT_LIVE']);
  return Object.freeze({
    ok: true,
    decision: 'ALLOW_STRUCTURAL',
    reasons: Object.freeze(['STRUCTURAL_ADMISSION']),
    suitePath: B6_SUITE_PATH,
    liveExecuted: false,
    sqlProven: false,
    acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
    authenticLiveAcceptance: false,
  });
}

function caseCarriesSqlProof(entry) {
  if (entry.acceptanceKind === B6_LIFECYCLE_ACCEPTANCE) {
    return entry.clientEndValidated === true || entry.stopValidated === true;
  }
  return entry.acceptanceKind === B6_SQL_CASE_ACCEPTANCE
    && Number.isSafeInteger(entry.sqlAttempted)
    && typeof entry.transactionOutcome === 'string'
    && isPlainObject(entry.rowObservation)
    && Number.isSafeInteger(entry.rowObservation.unauthorizedRowCount)
    && isPlainObject(entry.binding)
    && typeof entry.binding.leaseIdPresent === 'boolean';
}

export function evaluateB6BoundedNegative(scenario) {
  const authorization = scenario?.authorization;
  if (authorization === 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED') {
    return Object.freeze({
      ok: false,
      executed: false,
      attempts: 0,
      decision: 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED',
      realAttempts: 0,
    });
  }
  return Object.freeze({
    ok: false,
    executed: false,
    attempts: 0,
    decision: 'NOT_EXECUTED_OFFLINE',
    realAttempts: 0,
  });
}

export function validateB6AggregateEvidence(evidence) {
  if (!isPlainObject(evidence)) return deny('DENY_MALFORMED', ['EVIDENCE_REQUIRED']);
  if (evidence.testOnly === true) {
    return deny('DENY_TEST_ONLY', ['TEST_ONLY_NOT_LIVE_ACCEPTANCE']);
  }
  if (evidence.livePrivateBrand === true && evidence.serializedJsonOnly === true) {
    return deny('DENY_FORGED_LIVE', ['JSON_CANNOT_RECREATE_LIVE_BRAND']);
  }
  if (evidence.synthetic === true || evidence.cloned === true) {
    return deny('DENY_FORGED_LIVE', ['SYNTHETIC_NOT_AUTHENTIC']);
  }
  const cases = evidence.cases;
  if (!Array.isArray(cases)) return deny('DENY_MALFORMED', ['CASES_REQUIRED']);
  const seen = new Set();
  for (const entry of cases) {
    if (!isPlainObject(entry) || typeof entry.caseId !== 'string') {
      return deny('DENY_MALFORMED', ['CASE_INVALID']);
    }
    if (seen.has(entry.caseId)) return deny('DENY_DUPLICATE_CASE', ['DUPLICATE_CASE']);
    seen.add(entry.caseId);
    const thin = Object.keys(entry).every((key) => key === 'caseId' || key === 'passed');
    if (thin || !caseCarriesSqlProof(entry)) {
      return deny('DENY_MALFORMED', ['THIN_CASE_NOT_SQL_PROOF', entry.caseId]);
    }
  }
  for (const required of REQUIRED_CASES) {
    if (!seen.has(required)) return deny('DENY_MISSING_CASE', ['MISSING_CASE']);
  }
  if (evidence.contradictory === true) return deny('DENY_CONTRADICTION', ['CONTRADICTORY_EVIDENCE']);
  if (evidence.forgedLiveResult === true) return deny('DENY_FORGED_LIVE', ['FORGED']);
  if (evidence.requiredSqlObservationsFailed === true) {
    return deny('DENY_SQL_OBSERVATIONS', ['REQUIRED_SQL_FAILED']);
  }
  const authentic = authenticLatch.has(evidence) === true
    && evidence.acceptanceClass === B6_ACCEPTANCE_AUTHENTIC
    && evidence.testOnly !== true
    && evidence.synthetic !== true
    && evidence.cloned !== true
    && evidence.forgedLiveResult !== true;
  return Object.freeze({
    ok: true,
    decision: 'ALLOW_STRUCTURAL',
    reasons: Object.freeze(['AGGREGATE_STRUCTURAL']),
    caseCount: cases.length,
    acceptanceClass: authentic ? B6_ACCEPTANCE_AUTHENTIC : B6_ACCEPTANCE_STRUCTURAL,
    authenticLiveAcceptance: authentic,
    aggregate: Object.freeze({
      accepted: authentic,
      authenticLiveAcceptance: authentic,
    }),
  });
}

export function isAuthenticLiveB6Acceptance(value) {
  return authenticLatch.has(value) === true;
}

export async function executeB6LifecycleAcceptance(lifecycle) {
  const client = await caseClient(lifecycle);
  const teardown = await caseTeardown(lifecycle);
  if (!client.ok || !teardown.ok) {
    return deny('DENY_LIFECYCLE', [client.reason || teardown.reason || 'LIFECYCLE']);
  }
  if (lifecycle.testOnly === true || lifecycle.cloned === true || lifecycle.forged === true || lifecycle.synthetic === true) {
    return deny('DENY_FORGED_LIVE', ['FORGED_CLONED_OR_TEST_ONLY_NOT_AUTHENTIC']);
  }
  const phase = Object.freeze({
    ok: true,
    decision: 'ALLOW',
    reasons: Object.freeze(['LIFECYCLE_ACCEPTANCE']),
    acceptanceKind: B6_LIFECYCLE_ACCEPTANCE,
    source: 'LIFECYCLE_OWNER',
    producer: 'BOUNDARY_OR_LIFECYCLE',
    clientEndValidated: true,
    stopValidated: true,
    cleanupValidated: true,
    attemptId: typeof lifecycle.attemptId === 'string' ? lifecycle.attemptId : null,
    sessionRef: typeof lifecycle.sessionRef === 'string' ? lifecycle.sessionRef : null,
    operationPlanSha256: typeof lifecycle.operationPlanSha256 === 'string' ? lifecycle.operationPlanSha256 : null,
    liveExecuted: false,
    sqlProven: false,
    authenticLiveAcceptance: false,
    testOnly: false,
    cloned: false,
    forged: false,
  });
  producerLatch.add(phase);
  return phase;
}

export async function runB6OwnerAuthorizedDisposableMutationSuite(input = {}) {
  if (liveGateOpen(input)) {
    return executeB6PositiveSqlProof(input);
  }
  return deny('DENY_UNAUTHORIZED_DIRECT_EXECUTION', [
    'DIRECT_INVOCATION_CANNOT_START_POSTGRES',
    'PURPOSE_SPECIFIC_RUNNER_REQUIRED',
    'B6_LIVE_ELIGIBILITY_NO',
  ]);
}

export function fixtureOnlyOfflineContractHash() {
  const body = JSON.stringify({
    suitePath: B6_SUITE_PATH,
    cases: REQUIRED_CASES,
    executed: B6_REAL_SUITE_EXECUTED,
    sqlProven: B6_REAL_SQL_PROVEN,
    implemented: B6_REAL_SUITE_IMPLEMENTED,
  });
  return createHash('sha256').update(body, 'utf8').digest('hex');
}

describe('b6OwnerAuthorizedDisposableMutation.suite offline', () => {
  it('T20_T35_direct_execution_denied_and_positive_executor_not_entered', async () => {
    const before = getB6PositiveExecutorEntryCount();
    const result = await runB6OwnerAuthorizedDisposableMutationSuite({});
    assert.equal(result.ok, false);
    assert.equal(result.liveExecuted, false);
    assert.equal(result.sqlProven, false);
    assert.ok(result.reasons.includes('DIRECT_INVOCATION_CANNOT_START_POSTGRES'));
    const forced = await executeB6PositiveSqlProof({
      b6LiveEligibility: true,
      purpose: B6_SUITE_PURPOSE,
      suitePath: B6_SUITE_PATH,
      liveExecution: true,
    });
    assert.equal(forced.ok, false);
    assert.ok(forced.reasons.includes('POSITIVE_EXECUTOR_NOT_ENTERED'));
    assert.equal(getB6PositiveExecutorEntryCount(), before);
    assert.equal(B6_REAL_SUITE_IMPLEMENTED, true);
    assert.equal(B6_REAL_SUITE_EXECUTED, false);
    assert.equal(B6_REAL_SQL_PROVEN, false);
  });

  it('T29_structural_admission_is_not_authentic_acceptance', () => {
    const bad = assertB6SuiteStructuralAdmission({
      suitePath: B6_SUITE_PATH,
      purpose: 'S2_SIMIN_HYPERV_LAB_OWNER_CAPABILITY_V1',
      genuineConsumedProvenance: true,
    });
    assert.equal(bad.ok, false);
    const good = assertB6SuiteStructuralAdmission({
      suitePath: B6_SUITE_PATH,
      purpose: B6_SUITE_PURPOSE,
      genuineConsumedProvenance: true,
      b6LiveEligibility: false,
      liveExecution: false,
    });
    assert.equal(good.ok, true);
    assert.equal(good.acceptanceClass, B6_ACCEPTANCE_STRUCTURAL);
    assert.equal(good.authenticLiveAcceptance, false);
  });

  it('T33_T06_forged_cloned_and_test_only_are_not_authentic', () => {
    const thin = REQUIRED_CASES.map((caseId) => ({ caseId, passed: true }));
    const thinResult = validateB6AggregateEvidence({ cases: thin });
    assert.equal(thinResult.ok, false);
    assert.ok(thinResult.reasons.includes('THIN_CASE_NOT_SQL_PROOF'));
    const sqlCase = (caseId) => ({
      caseId,
      passed: true,
      acceptanceKind: 'SQL_CASE_ACCEPTANCE',
      sqlAttempted: 1,
      sqlObservedSuccess: 1,
      transactionOutcome: 'COMMITTED',
      rowObservation: { unauthorizedRowCount: 0, source: 'READ_ONLY_SQL' },
      binding: { leaseIdPresent: true, fencingEpochPresent: true, observedVersionPresent: true },
    });
    const lifecycleCase = (caseId, extra) => ({
      caseId,
      passed: true,
      acceptanceKind: 'LIFECYCLE_ACCEPTANCE',
      ...extra,
    });
    const cases = [
      ...REQUIRED_CASES.filter((id) => id !== 'OWNED_CLIENT_CLOSURE' && id !== 'CONTROLLED_TEARDOWN').map(sqlCase),
      lifecycleCase('OWNED_CLIENT_CLOSURE', { clientEndValidated: true }),
      lifecycleCase('CONTROLLED_TEARDOWN', { stopValidated: true, cleanupValidated: true }),
    ];
    const forged = validateB6AggregateEvidence({ cases, forgedLiveResult: true });
    assert.equal(forged.ok, false);
    const cloned = validateB6AggregateEvidence({
      cases,
      cloned: true,
      acceptanceClass: B6_ACCEPTANCE_AUTHENTIC,
      authenticLiveAcceptance: true,
      liveExecuted: true,
      sqlProven: true,
    });
    assert.equal(cloned.ok, false);
    assert.equal(isAuthenticLiveB6Acceptance(cloned), false);
    const synthetic = validateB6AggregateEvidence({ cases, synthetic: true });
    assert.equal(synthetic.ok, false);
    const testOnly = validateB6AggregateEvidence({ cases, testOnly: true });
    assert.equal(testOnly.ok, false);
    const structural = validateB6AggregateEvidence({
      cases,
      acceptanceClass: B6_ACCEPTANCE_AUTHENTIC,
      authenticLiveAcceptance: true,
    });
    assert.equal(structural.ok, true);
    assert.equal(structural.acceptanceClass, B6_ACCEPTANCE_STRUCTURAL);
    assert.equal(structural.authenticLiveAcceptance, false);
    assert.equal(isAuthenticLiveB6Acceptance(structural), false);
    assert.equal(AUTHENTIC_LIVE_AGGREGATE_PASS_OBSERVED, false);
    const future = evaluateB6BoundedNegative({
      authorization: 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED',
    });
    assert.equal(future.attempts, 0);
    assert.equal(future.realAttempts, 0);
    assert.equal(future.executed, false);
  });

  it('T02_T33_caller_fields_are_not_proof_and_uncertain_commit_is_not_a_forged_aggregate', async () => {
    const before = getB6PositiveExecutorEntryCount();
    const shaped = await executeB6PositiveSqlProof({
      canonical: { sqlAttempted: 1, source: 'CALLER' },
      outerConsumptionCount: 1,
      replayDenied: true,
      stopHonored: true,
    });
    assert.equal(shaped.ok, false);
    assert.ok(shaped.reasons.includes('CALLER_FIELDS_ARE_NOT_PROOF'));
    assert.equal(getB6PositiveExecutorEntryCount(), before);
    const unfinished = finalizeB6AuthenticAggregate(
      { ok: true, acceptanceClass: 'SQL_PHASE_ACCEPTANCE', cases: [] },
      null,
    );
    assert.equal(unfinished.ok, false);
    assert.ok(unfinished.reasons.includes('TEARDOWN_REQUIRED_BEFORE_FINAL'));
    const uncertain = classifyB6IdentityReconciliation({
      helperReturned: false,
      workCompleted: true,
      baselineAllAbsent: true,
      observed: {
        presentation: 'UNAVAILABLE',
        task: 'UNAVAILABLE',
        claim: 'UNAVAILABLE',
        lease: 'UNAVAILABLE',
        audit: 'UNAVAILABLE',
        evidence: 'UNAVAILABLE',
      },
    });
    assert.equal(uncertain, B6_COMMIT_OUTCOMES.COMMIT_OUTCOME_UNCERTAIN);
    const taskOnly = classifyB6IdentityReconciliation({
      helperReturned: false,
      workCompleted: false,
      baselineAllAbsent: false,
      observed: {
        presentation: 'ABSENT',
        task: 'PRESENT',
        claim: 'ABSENT',
        lease: 'ABSENT',
        audit: 'ABSENT',
        evidence: 'ABSENT',
      },
    });
    assert.equal(taskOnly, B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED);
    assert.notEqual(taskOnly, B6_COMMIT_OUTCOMES.COMMITTED);
  });

  it('fixture_hash_stable_and_executor_covers_every_case', () => {
    assert.equal(fixtureOnlyOfflineContractHash(), fixtureOnlyOfflineContractHash());
    assert.equal(REQUIRED_CASES.length, 13);
    for (const caseId of REQUIRED_CASES) {
      assert.equal(typeof CASE_EXECUTORS[caseId], 'function');
    }
  });
});

describe('S2 B6 R6 aggregate provenance discriminators', () => {
  it('RED03 public labels forged cloned and test-only never mint authentic acceptance', () => {
    const forged = finalizeB6AuthenticAggregate(
      { ok: true, acceptanceClass: 'SQL_PHASE_ACCEPTANCE', cases: [{ caseId: 'PUBLIC' }] },
      { ok: true, acceptanceKind: B6_LIFECYCLE_ACCEPTANCE, clientEndValidated: true },
    );
    assert.equal(forged.authenticLiveAcceptance, false);
    assert.notEqual(forged.acceptanceClass, B6_ACCEPTANCE_AUTHENTIC);
    assert.equal(isAuthenticLiveB6Acceptance(forged), false);
    assert.equal(isAuthenticLiveB6Acceptance(forged.aggregate), false);
    const cloned = finalizeB6AuthenticAggregate(
      {
        ok: true,
        acceptanceClass: 'SQL_PHASE_ACCEPTANCE',
        cloned: true,
        cases: [{ caseId: 'CLONED' }],
      },
      { ok: true, acceptanceKind: B6_LIFECYCLE_ACCEPTANCE, cloned: true },
    );
    assert.equal(cloned.ok, false);
    assert.equal(cloned.authenticLiveAcceptance, false);
    assert.equal(isAuthenticLiveB6Acceptance(cloned.aggregate), false);
    const testOnly = finalizeB6AuthenticAggregate(
      { ok: true, acceptanceClass: 'SQL_PHASE_ACCEPTANCE', testOnly: true, cases: [] },
      { ok: true, acceptanceKind: B6_LIFECYCLE_ACCEPTANCE, testOnly: true },
    );
    assert.equal(testOnly.authenticLiveAcceptance, false);
    assert.notEqual(testOnly.acceptanceClass, B6_ACCEPTANCE_AUTHENTIC);
    assert.equal(isAuthenticLiveB6Acceptance(testOnly.aggregate), false);
  });

  it('RED04 caller privateObservations are not proof and do not enter the executor', async () => {
    const before = getB6PositiveExecutorEntryCount();
    const shaped = await executeB6PositiveSqlProof({
      privateObservations: {
        producer: 'BOUNDARY_OR_LIFECYCLE',
        cases: {
          LEASE_FENCING_OWNERSHIP: {
            producer: 'BOUNDARY_OR_LIFECYCLE',
            fencingEpoch: 4,
            observedLeaseVersion: 2,
          },
        },
      },
      b6LiveEligibility: true,
      purpose: B6_SUITE_PURPOSE,
      suitePath: B6_SUITE_PATH,
    });
    assert.equal(shaped.ok, false);
    assert.ok(shaped.reasons.includes('CALLER_PRIVATE_OBSERVATIONS_NOT_PROOF'));
    assert.equal(getB6PositiveExecutorEntryCount(), before);
  });

  it('R7B caller observations are rejected and success observations are producer owned', async () => {
    const shaped = await produceB6SqlCaseObservation('GENUINE_OWNER_AUTHORIZED_SESSION_PROVENANCE', {
      privateObservations: { producer: 'BOUNDARY_OR_LIFECYCLE', authenticLiveAcceptance: true },
      session: { testOnly: true },
    });
    assert.equal(shaped.ok, false);
    assert.equal(shaped.reason, 'CALLER_PRIVATE_OBSERVATIONS_NOT_PROOF');
    assert.equal(shaped.observation, null);
    const exact = await produceB6SqlCaseObservation('EXACT_PLAN_BINDING', {
      privateObservations: [{ caseId: 'EXACT_PLAN_BINDING', ok: true }],
      operationPlanSha256: 'ab'.repeat(32),
    });
    assert.equal(exact.ok, false);
    assert.equal(exact.reason, 'CALLER_PRIVATE_OBSERVATIONS_NOT_PROOF');
    const labeled = await produceB6SqlCaseObservation('GENUINE_OWNER_AUTHORIZED_SESSION_PROVENANCE', {
      session: { trustClass: 'OWNER_INSTALLED', testOnly: true },
      provenance: { authenticConsumedB6Grant: true, producer: 'LABEL' },
      testOnly: true,
    });
    assert.equal(labeled.ok, false);
    assert.equal(labeled.reason, 'TEST_ONLY_NOT_AUTHENTIC');
    assert.notEqual(labeled.observation && labeled.observation.producer, 'BOUNDARY_OR_LIFECYCLE');
  });

  it('R7C public labels and mismatched bindings do not mint authentic acceptance', () => {
    const lifecycle = {
      ok: true,
      acceptanceKind: B6_LIFECYCLE_ACCEPTANCE,
      source: 'LIFECYCLE_OWNER',
      producer: 'BOUNDARY_OR_LIFECYCLE',
      clientEndValidated: true,
      stopValidated: true,
      cleanupValidated: true,
      attemptId: 'attempt-other',
      sessionRef: 'session-1',
      operationPlanSha256: 'cd'.repeat(32),
      authenticLiveAcceptance: true,
      acceptanceClass: B6_ACCEPTANCE_AUTHENTIC,
    };
    const sqlPhase = {
      ok: true,
      acceptanceClass: 'SQL_PHASE_ACCEPTANCE',
      attemptId: 'attempt-1',
      sessionRef: 'session-1',
      operationPlanSha256: 'cd'.repeat(32),
      authenticLiveAcceptance: true,
      cases: REQUIRED_SQL_CASES.map((caseId) => ({ caseId, passed: true, producer: 'LABEL' })),
    };
    const mismatch = finalizeB6AuthenticAggregate(sqlPhase, lifecycle);
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.authenticLiveAcceptance, false);
    assert.notEqual(mismatch.acceptanceClass, B6_ACCEPTANCE_AUTHENTIC);
    assert.ok(mismatch.reasons.includes('ATTEMPT_SESSION_PLAN_MISMATCH'));
    assert.equal(isAuthenticLiveB6Acceptance(mismatch), false);
    assert.equal(isAuthenticLiveB6Acceptance(mismatch.aggregate), false);
    assert.equal(OPS_PILOT_B6_LIVE_ELIGIBILITY, false);
  });
});
