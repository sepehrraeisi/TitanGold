/**
 * TECP-OPS-PILOT-001 S2 B6 production runtime.
 * Importing this module does not register node:test tests or TAP.
 * The suite file is a consumer. Live eligibility stays closed here.
 */

import { createHash, createPublicKey, generateKeyPairSync, sign as cryptoSign, verify as cryptoVerify } from 'node:crypto';
import { closeSync, constants as fsConstants, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { resolve as pathResolve } from 'node:path';
import assert from 'node:assert/strict';
import { OPS_PILOT_B6_LIVE_ELIGIBILITY, isB6HarnessInvocationContext } from './disposableOpsPilotDbHarness.js';
import {
  projectSanitizedOperationalEvidence,
  verifyRetainedScenarioEvidenceSignature,
  hasRetainedSignedMaterial,
} from './sanitizedOperationalEvidence.js';

/** F04: privately owned trust issuance — not exported, not claimable by import order. */
const issuedCanonicalOwnedTrust = new WeakSet();

function attachPrivateCanonicalOwnedTrust(trust) {
  if (!trust || typeof trust !== 'object' || trust.ok !== true || trust.provisioned !== true) {
    return null;
  }
  if (trust.authoritative !== true || trust.publicKey == null) return null;
  if (trust.decision !== 'ALLOW_INSTALLED_TRUST') return null;
  if (trust.domain !== SCENARIO_TRUST_DOMAIN) return null;
  const issued = Object.freeze({
    ok: true,
    provisioned: true,
    authoritative: true,
    decision: trust.decision,
    domain: trust.domain,
    kid: trust.kid || null,
    publicKey: trust.publicKey,
    reasons: trust.reasons,
  });
  issuedCanonicalOwnedTrust.add(issued);
  return issued;
}
import {
  captureB6TerminalEvidenceSnapshot,
  createNonAuthenticB6SessionSeam,
  getB6SessionIdentity,
  getB6SessionPlan,
  invalidateB6AuthorizedLabSession,
  isLiveB6AuthorizedLabSession,
  readB6TerminalEvidenceSnapshot,
} from './b6AuthorizedLabSession.js';
import { getB6ConsumedProvenanceMeta, isGenuineConsumedB6Provenance } from '../scripts/s2Tier3OwnerCapabilityVerifier.js';
import { validateB6OperationPlan } from './b6OperationPlan.js';
import {
  B6_ACCEPTANCE_AUTHENTIC,
  B6_ACCEPTANCE_STRUCTURAL,
  B6_COMMIT_OUTCOMES,
  bindTaskClaimLeaseWithLifecycleTicket,
  classifyB6IdentityReconciliation,
  createTestOnlyB6DispatchDouble,
  isBoundConsumedPrivateRoleObservation,
  readConsumedPrivateRoleObservation,
  releaseTaskClaimLeaseWithLifecycleTicket,
} from './authorityControlledOperationalDispatchBoundary.js';

export const B6_SUITE_PATH = 'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js';
export const B6_SUITE_PURPOSE = 'S2_B6_OWNER_AUTHORIZED_DISPOSABLE_MUTATION_V1';
export const B6_REAL_SUITE_EXECUTED = false;
export const B6_REAL_SQL_PROVEN = false;
export const AUTHENTIC_LIVE_AGGREGATE_PASS_OBSERVED = false;
export const B6_SQL_CASE_ACCEPTANCE = 'SQL_CASE_ACCEPTANCE';
export const B6_LIFECYCLE_ACCEPTANCE = 'LIFECYCLE_ACCEPTANCE';
export const S2_B6_SCENARIO_EVIDENCE_ATTESTATION = 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION';
export const B6_SCENARIO_EVIDENCE_SCHEMA_VERSION = 'B6_SCENARIO_EVIDENCE_V1';
export const B6_FUTURE_LIVE_DISCRIMINATORS = Object.freeze({
  M14: 'FUTURE_LIVE',
  M15: 'FUTURE_LIVE',
  M16: 'FUTURE_LIVE',
});

const B6_REQUIRED_CLOSEOUT_SCENARIOS = Object.freeze([
  'P_BIND_RELEASE',
  'R_REPLAY',
  'B_ROLLBACK',
  'S_STOP',
  'S_REVOKE',
]);

const PROGRAM_ROLE_BY_SCENARIO = Object.freeze({
  P_BIND_RELEASE: 'P',
  R_REPLAY: 'R',
  B_ROLLBACK: 'B',
  S_STOP: 'S_STOP',
  S_REVOKE: 'S_REVOKE',
});

const FIXTURE_GOVERNANCE_PINS = Object.freeze({
  canonicalMainSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  rule02Blob: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  rule02Digest: 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
  governanceRevision: 'FIXTURE_STRUCTURAL_NOT_A_GRANT',
});

const SEAL_BODY_KEYS = Object.freeze([
  'acceptanceClass',
  'attestationRole',
  'attemptId',
  'authenticLiveAcceptance',
  'authorityConsumptionSha256',
  'canonicalMainSha',
  'closeoutSetId',
  'fixtureClass',
  'governanceRevision',
  'grantsAuthority',
  'lifecycleTerminalReason',
  'observationDigest',
  'operationPlanSha256',
  'presentationBindingCommitment',
  'presentationIdCommitment',
  'programId',
  'programRole',
  'rule02Blob',
  'rule02Digest',
  'scenarioId',
  'schemaVersion',
  'sessionRefCommitment',
]);

const KNOWN_TRANSACTION_OUTCOMES = new Set([
  'NOT_A_MUTATION',
  'PLAN_BOUND',
  'NOT_EXECUTED',
  'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED',
  'CONSUMED',
  'COMMITTED',
  'OBSERVED',
  'REPLAY_DENIED',
  'ROLLBACK_OBSERVED',
  'ROLLBACK_UNVERIFIED',
  'COMMIT_OUTCOME_UNCERTAIN',
  'RECONCILIATION_UNRESOLVED',
  'STOPPED',
  'SESSION_INVALIDATED',
  'SESSION_NOT_LIVE',
  'ORDER_VIOLATION',
]);

const NON_ACCEPTING_OUTCOMES = new Set([
  'ROLLBACK_UNVERIFIED',
  'COMMIT_OUTCOME_UNCERTAIN',
  'RECONCILIATION_UNRESOLVED',
  'SESSION_NOT_LIVE',
  'ORDER_VIOLATION',
]);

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
const executionBindingByAggregate = new WeakMap();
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
  if (ctx.producerContracts) {
    if (ctx.producerContracts.callerSupplied === true || producerLatch.has(ctx.producerContracts) !== true) {
      return 'CALLER_PRIVATE_OBSERVATIONS_NOT_PROOF';
    }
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
      passed: details.negativeExecuted !== false,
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
      negativeExecuted: details.negativeExecuted !== false,
      authorization: typeof details.authorization === 'string' ? details.authorization : null,
    }),
  });
  rememberProducer(observation);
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
const moduleProduced = new WeakSet();

function parseCanonicalDbInteger(value) {
  if (typeof value === 'bigint') return value >= 1n ? value : null;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 1) return null;
    return BigInt(value);
  }
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) return null;
  try {
    const parsed = BigInt(value);
    return parsed >= 1n ? parsed : null;
  } catch {
    return null;
  }
}

function dbIntegerPresent(value) {
  return parseCanonicalDbInteger(value) != null;
}

function rememberProducer(value) {
  if (!value || typeof value !== 'object') return false;
  moduleProduced.add(value);
  if (value.cloned === true || value.testOnly === true || value.forged === true || value.synthetic === true) {
    return false;
  }
  producerLatch.add(value);
  return true;
}

function derivedObservation(ctx, caseId) {
  if (!ctx || Object.prototype.hasOwnProperty.call(ctx, 'privateObservations')) return null;
  const bag = ctx.producerContracts;
  if (!bag || bag.producer !== 'BOUNDARY_OR_LIFECYCLE' || bag.callerSupplied === true) return null;
  if (producerLatch.has(bag) !== true) return null;
  const row = bag.cases && bag.cases[caseId];
  if (!row || row.producer !== 'BOUNDARY_OR_LIFECYCLE' || producerLatch.has(row) !== true) return null;
  return row;
}

function sessionEvidence(ctx) {
  const session = ctx && ctx.session;
  const plan = getB6SessionPlan(session);
  const identity = getB6SessionIdentity(session);
  const snap = readB6TerminalEvidenceSnapshot(session);
  const attemptId = (plan && plan.attemptId) || (snap && snap.attemptId) || null;
  const sessionRef = (identity && identity.jtiSha256) || (snap && snap.sessionRef) || null;
  const operationPlanSha256 = (identity && identity.operationPlanSha256)
    || (snap && snap.operationPlanSha256)
    || null;
  if (typeof attemptId !== 'string' || attemptId.length === 0) return null;
  if (typeof sessionRef !== 'string' || sessionRef.length === 0) return null;
  if (typeof operationPlanSha256 !== 'string' || operationPlanSha256.length === 0) return null;
  return { attemptId, sessionRef, operationPlanSha256 };
}

function honestNegativeObservation(caseId, evidence, authorization) {
  const outcome = authorization === 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED'
    ? 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED'
    : 'NOT_EXECUTED';
  return sealSqlObservation(caseId, {
    attemptId: evidence.attemptId,
    sessionRef: evidence.sessionRef,
    operationPlanSha256: evidence.operationPlanSha256,
    sqlAttempted: 0,
    sqlObservedSuccess: 0,
    transactionOutcome: outcome,
    unauthorizedRowCount: 0,
    leaseIdPresent: false,
    fencingEpochPresent: false,
    observedVersionPresent: false,
    negativeExecuted: false,
    authorization: outcome,
  });
}

function countedSql(source) {
  if (!source || typeof source !== 'object') return null;
  if (!Object.prototype.hasOwnProperty.call(source, 'sqlAttempted')) return null;
  if (!Object.prototype.hasOwnProperty.call(source, 'sqlObservedSuccess')) return null;
  const sqlAttempted = source.sqlAttempted;
  const sqlObservedSuccess = source.sqlObservedSuccess;
  if (!Number.isSafeInteger(sqlAttempted) || !Number.isSafeInteger(sqlObservedSuccess)) return null;
  if (sqlAttempted < 0 || sqlObservedSuccess < 0 || sqlObservedSuccess > sqlAttempted) return null;
  return { sqlAttempted, sqlObservedSuccess };
}

function independentOperationReceipt(action, evidence) {
  const receipt = Object.freeze({
    kind: 'B6_INDEPENDENT_OPERATION_RECEIPT',
    action,
    attemptId: evidence.attemptId,
    sessionRef: evidence.sessionRef,
    operationPlanSha256: evidence.operationPlanSha256,
    producer: 'BOUNDARY_OR_LIFECYCLE',
  });
  rememberProducer(receipt);
  return receipt;
}

async function caseOuterConsumption(ctx) {
  const rejected = rejectCallerShapedCase(ctx);
  if (rejected) return { ok: false, reason: rejected };
  const observed = derivedObservation(ctx, 'OUTER_CONSUMPTION_COUNT');
  if (!observed || observed.outerConsumptionCount !== 1 || observed.testOnly === true) return { ok: false, reason: 'CONSUMPTION_COUNT' };
  if (observed.copied === true || observed.callerSupplied === true) return { ok: false, reason: 'COPIED_METADATA' };
  const evidence = sessionEvidence(ctx);
  if (!evidence) return { ok: false, reason: 'PRODUCER_BINDING' };
  const sql = countedSql(observed);
  if (!sql) return { ok: false, reason: 'SQL_COUNTS_MISSING_OR_CONTRADICTORY' };
  const observation = sealSqlObservation('OUTER_CONSUMPTION_COUNT', {
    attemptId: evidence.attemptId,
    sessionRef: evidence.sessionRef,
    operationPlanSha256: evidence.operationPlanSha256,
    sqlAttempted: sql.sqlAttempted,
    sqlObservedSuccess: sql.sqlObservedSuccess,
    transactionOutcome: 'CONSUMED',
    unauthorizedRowCount: 0,
    leaseIdPresent: false,
    fencingEpochPresent: false,
    observedVersionPresent: false,
  });
  return { ok: true, caseId: 'OUTER_CONSUMPTION_COUNT', observation };
}

function boundaryEvidenceCounts(result) {
  const evidence = result && result.evidence;
  const sqlAttempted = evidence && Number.isSafeInteger(evidence.sqlAttempted) ? evidence.sqlAttempted : null;
  const sqlObservedSuccess = evidence && Number.isSafeInteger(evidence.sqlObservedSuccess)
    ? evidence.sqlObservedSuccess
    : null;
  return { sqlAttempted, sqlObservedSuccess };
}

function selectBindApiDenialReason(bound) {
  // Preserve fail-closed denial. Do not invent success. Prefer the boundary's
  // specific reason so AUTHORIZED_BIND_COMMITTED is not mistaken for a commit.
  if (!bound || typeof bound !== 'object') return 'BIND';
  if (Array.isArray(bound.reasons)) {
    for (const reason of bound.reasons) {
      if (typeof reason === 'string' && reason.length > 0 && reason !== 'NO_BLIND_RETRY') {
        return reason;
      }
    }
  }
  if (typeof bound.decision === 'string' && bound.decision.length > 0 && bound.decision !== 'ALLOW') {
    return bound.decision;
  }
  return 'BIND';
}

async function caseBind(ctx) {
  const rejected = rejectCallerShapedCase(ctx);
  if (rejected) return { ok: false, reason: rejected };
  // Distinguish missing session evidence from bind-API denial before mutation.
  // Retained live reasons [AUTHORIZED_BIND_COMMITTED, BIND] previously conflated both.
  const evidenceBefore = sessionEvidence(ctx);
  if (!evidenceBefore) return { ok: false, reason: 'BIND_SESSION_EVIDENCE' };
  captureB6TerminalEvidenceSnapshot(ctx.session);
  const bound = await bindTaskClaimLeaseWithLifecycleTicket(ctx.session, ctx.bindRequest, ctx.lifecycleTicket);
  if (!bound || bound.ok !== true || bound.testOnly === true || bound.authenticLiveAcceptance !== true) {
    if (bound && bound.testOnly === true) return { ok: false, reason: 'TEST_ONLY_NOT_AUTHENTIC' };
    return { ok: false, reason: selectBindApiDenialReason(bound) };
  }
  // Post-bind session evidence is mandatory. Pre-bind evidence must not substitute.
  const evidence = sessionEvidence(ctx);
  if (!evidence) return { ok: false, reason: 'BIND_SESSION_EVIDENCE' };
  const observed = bound.identityObservation;
  const counts = boundaryEvidenceCounts(bound);
  const fencingEpochPresent = dbIntegerPresent(observed?.lease?.fencingEpoch);
  const observedVersionPresent = dbIntegerPresent(observed?.lease?.version);
  const leaseIdPresent = typeof observed?.lease?.identity === 'string' && observed.lease.identity.length > 0;
  if (
    counts.sqlAttempted == null
    || counts.sqlAttempted < 1
    || counts.sqlObservedSuccess == null
    || counts.sqlObservedSuccess < 1
    || counts.sqlObservedSuccess > counts.sqlAttempted
    || !fencingEpochPresent
    || !observedVersionPresent
    || !leaseIdPresent
    || bound.result?.transactionOutcome !== 'COMMITTED'
  ) {
    return { ok: false, reason: 'BIND_EVIDENCE' };
  }
  const observation = sealSqlObservation('AUTHORIZED_BIND_COMMITTED', {
    attemptId: evidence.attemptId,
    sessionRef: evidence.sessionRef,
    operationPlanSha256: evidence.operationPlanSha256,
    sqlAttempted: counts.sqlAttempted,
    sqlObservedSuccess: counts.sqlObservedSuccess,
    transactionOutcome: 'COMMITTED',
    unauthorizedRowCount: Number.isSafeInteger(bound.evidence?.unauthorizedRowCount)
      ? bound.evidence.unauthorizedRowCount
      : 0,
    leaseIdPresent,
    fencingEpochPresent,
    observedVersionPresent,
  });
  return {
    ok: true,
    caseId: 'AUTHORIZED_BIND_COMMITTED',
    observation,
    bound,
    receipt: independentOperationReceipt('AUTHORIZED_BIND_COMMITTED', evidence),
  };
}

async function caseRelease(ctx) {
  const rejected = rejectCallerShapedCase(ctx);
  if (rejected) return { ok: false, reason: rejected };
  captureB6TerminalEvidenceSnapshot(ctx.session);
  const released = await releaseTaskClaimLeaseWithLifecycleTicket(ctx.session, ctx.releaseRequest, ctx.lifecycleTicket);
  if (!released || released.ok !== true || released.testOnly === true || released.result?.freshContext !== true || released.authenticLiveAcceptance !== true) {
    return { ok: false, reason: released && released.testOnly === true ? 'TEST_ONLY_NOT_AUTHENTIC' : 'RELEASE' };
  }
  const evidence = sessionEvidence(ctx);
  if (!evidence) return { ok: false, reason: 'RELEASE' };
  const observed = released.identityObservation;
  const counts = boundaryEvidenceCounts(released);
  const fencingEpochPresent = dbIntegerPresent(observed?.lease?.fencingEpoch);
  const observedVersionPresent = dbIntegerPresent(observed?.lease?.version);
  const leaseIdPresent = typeof observed?.lease?.identity === 'string' && observed.lease.identity.length > 0;
  const releasedState = observed?.lease?.status === 'RELEASED' && observed?.lease?.releasedAt != null;
  if (
    counts.sqlAttempted == null
    || counts.sqlAttempted < 1
    || counts.sqlObservedSuccess == null
    || counts.sqlObservedSuccess < 1
    || counts.sqlObservedSuccess > counts.sqlAttempted
    || !fencingEpochPresent
    || !observedVersionPresent
    || !leaseIdPresent
    || !releasedState
    || released.result?.transactionOutcome !== 'COMMITTED'
  ) {
    return { ok: false, reason: 'RELEASE_EVIDENCE' };
  }
  const observation = sealSqlObservation('FRESH_CONTEXT_RELEASE', {
    attemptId: evidence.attemptId,
    sessionRef: evidence.sessionRef,
    operationPlanSha256: evidence.operationPlanSha256,
    sqlAttempted: counts.sqlAttempted,
    sqlObservedSuccess: counts.sqlObservedSuccess,
    transactionOutcome: 'COMMITTED',
    unauthorizedRowCount: Number.isSafeInteger(released.evidence?.unauthorizedRowCount)
      ? released.evidence.unauthorizedRowCount
      : 0,
    leaseIdPresent,
    fencingEpochPresent,
    observedVersionPresent,
  });
  let privateRoleObservationReceipt = null;
  const boundary = await import('./authorityControlledOperationalDispatchBoundary.js');
  if (boundary.peekPrivateRoleObservationReceipt(released.privateRoleObservationReceipt)) {
    privateRoleObservationReceipt = released.privateRoleObservationReceipt;
  }
  return {
    ok: true,
    caseId: 'FRESH_CONTEXT_RELEASE',
    observation,
    receipt: independentOperationReceipt('FRESH_CONTEXT_RELEASE', evidence),
    privateRoleObservationReceipt,
  };
}

async function caseFencing(ctx) {
  const rejected = rejectCallerShapedCase(ctx);
  if (rejected) return { ok: false, reason: rejected };
  const observed = derivedObservation(ctx, 'LEASE_FENCING_OWNERSHIP');
  if (!observed) return { ok: false, reason: 'FENCING_PRODUCER_MISSING' };
  const evidence = sessionEvidence(ctx);
  if (!evidence) return { ok: false, reason: 'FENCING' };
  if (
    observed.executed !== true
    || observed.authorization === 'NOT_EXECUTED'
    || observed.authorization === 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED'
    || observed.testOnly === true
    || observed.cloned === true
    || observed.forged === true
  ) {
    const authorization = observed.authorization === 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED'
      ? 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED'
      : 'NOT_EXECUTED';
    return {
      ok: true,
      caseId: 'LEASE_FENCING_OWNERSHIP',
      observation: honestNegativeObservation('LEASE_FENCING_OWNERSHIP', evidence, authorization),
      honestNonExecution: true,
    };
  }
  const epoch = parseCanonicalDbInteger(observed.fencingEpoch);
  const version = parseCanonicalDbInteger(observed.observedLeaseVersion);
  if (epoch == null || version == null) return { ok: false, reason: 'FENCING' };
  if (
    observed.expectedVersionSource === 'FENCING_EPOCH'
    || (
      observed.expectedVersion != null
      && parseCanonicalDbInteger(observed.expectedVersion) != null
      && parseCanonicalDbInteger(observed.expectedVersion) === epoch
      && parseCanonicalDbInteger(observed.expectedVersion) !== version
    )
  ) {
    return { ok: false, reason: 'FENCING_IS_NOT_EXPECTED_VERSION' };
  }
  const fencingSql = countedSql(observed);
  if (!fencingSql) return { ok: false, reason: 'SQL_COUNTS_MISSING_OR_CONTRADICTORY' };
  const observation = sealSqlObservation('LEASE_FENCING_OWNERSHIP', {
    attemptId: evidence.attemptId,
    sessionRef: evidence.sessionRef,
    operationPlanSha256: evidence.operationPlanSha256,
    sqlAttempted: fencingSql.sqlAttempted,
    sqlObservedSuccess: fencingSql.sqlObservedSuccess,
    transactionOutcome: 'OBSERVED',
    unauthorizedRowCount: 0,
    leaseIdPresent: true,
    fencingEpochPresent: dbIntegerPresent(observed.fencingEpoch),
    observedVersionPresent: dbIntegerPresent(observed.observedLeaseVersion),
  });
  return { ok: true, caseId: 'LEASE_FENCING_OWNERSHIP', observation };
}

async function caseReplay(ctx) {
  const rejected = rejectCallerShapedCase(ctx);
  if (rejected) return { ok: false, reason: rejected };
  const observed = derivedObservation(ctx, 'COMMITTED_OPERATIONAL_REPLAY_DENIAL');
  if (!observed) return { ok: false, reason: 'REPLAY_PRODUCER_MISSING' };
  const evidence = sessionEvidence(ctx);
  if (!evidence) return { ok: false, reason: 'REPLAY' };
  const registryReplay = observed.durable === true
    && observed.testOnly !== true
    && observed.replayDenied === true
    && observed.executed === true
    && observed.orderViolation !== true
    && observed.sessionNotLive !== true
    && observed.authorization !== 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED'
    && (
      observed.registryDecision === 'DENY_REPLAY'
      || observed.registryDecision === 'JTI_REPLAY'
      || observed.registryDecision === 'JTI_UNIQUE_CONFLICT'
    );
  if (!registryReplay) {
    const authorization = observed.authorization === 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED'
      ? 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED'
      : 'NOT_EXECUTED';
    return {
      ok: true,
      caseId: 'COMMITTED_OPERATIONAL_REPLAY_DENIAL',
      observation: honestNegativeObservation('COMMITTED_OPERATIONAL_REPLAY_DENIAL', evidence, authorization),
      honestNonExecution: true,
    };
  }
  const replaySql = countedSql(observed);
  if (!replaySql) return { ok: false, reason: 'SQL_COUNTS_MISSING_OR_CONTRADICTORY' };
  const observation = sealSqlObservation('COMMITTED_OPERATIONAL_REPLAY_DENIAL', {
    attemptId: evidence.attemptId,
    sessionRef: evidence.sessionRef,
    operationPlanSha256: evidence.operationPlanSha256,
    sqlAttempted: replaySql.sqlAttempted,
    sqlObservedSuccess: replaySql.sqlObservedSuccess,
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
  if (!observed) return { ok: false, reason: 'ATOMICITY_PRODUCER_MISSING' };
  const evidence = sessionEvidence(ctx);
  if (!evidence) return { ok: false, reason: 'ATOMICITY' };
  if (
    observed.executed !== true
    || observed.authorization === 'NOT_EXECUTED'
    || observed.authorization === 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED'
    || observed.testOnly === true
  ) {
    const authorization = observed.authorization === 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED'
      ? 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED'
      : 'NOT_EXECUTED';
    return {
      ok: true,
      caseId: 'ATOMIC_TASK_CLAIM_LEASE_AUDIT_EVIDENCE',
      observation: honestNegativeObservation('ATOMIC_TASK_CLAIM_LEASE_AUDIT_EVIDENCE', evidence, authorization),
      honestNonExecution: true,
    };
  }
  if (observed.auditOk !== true || observed.evidenceOk !== true || observed.taskOk !== true || observed.leaseOk !== true) {
    return { ok: false, reason: 'ATOMICITY' };
  }
  const atomicSql = countedSql(observed);
  if (!atomicSql) return { ok: false, reason: 'SQL_COUNTS_MISSING_OR_CONTRADICTORY' };
  const observation = sealSqlObservation('ATOMIC_TASK_CLAIM_LEASE_AUDIT_EVIDENCE', {
    attemptId: evidence.attemptId,
    sessionRef: evidence.sessionRef,
    operationPlanSha256: evidence.operationPlanSha256,
    sqlAttempted: atomicSql.sqlAttempted,
    sqlObservedSuccess: atomicSql.sqlObservedSuccess,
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
  if (!observed) return { ok: false, reason: 'ROWS_PRODUCER_MISSING' };
  const evidence = sessionEvidence(ctx);
  if (!evidence) return { ok: false, reason: 'ROWS' };
  if (
    observed.executed !== true
    || observed.authorization === 'NOT_EXECUTED'
    || observed.authorization === 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED'
    || observed.testOnly === true
  ) {
    const authorization = observed.authorization === 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED'
      ? 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED'
      : 'NOT_EXECUTED';
    return {
      ok: true,
      caseId: 'FAILURE_ROLLBACK_NO_UNAUTHORIZED_ROWS',
      observation: honestNegativeObservation('FAILURE_ROLLBACK_NO_UNAUTHORIZED_ROWS', evidence, authorization),
      honestNonExecution: true,
    };
  }
  if (observed.unauthorizedRowCount !== 0) return { ok: false, reason: 'ROWS' };
  if (observed.transactionOutcome !== 'ROLLBACK_OBSERVED') {
    return { ok: false, reason: 'UNKNOWN_OR_UNVERIFIED_ROLLBACK' };
  }
  const rollbackSql = countedSql(observed);
  if (!rollbackSql) return { ok: false, reason: 'SQL_COUNTS_MISSING_OR_CONTRADICTORY' };
  const observation = sealSqlObservation('FAILURE_ROLLBACK_NO_UNAUTHORIZED_ROWS', {
    attemptId: evidence.attemptId,
    sessionRef: evidence.sessionRef,
    operationPlanSha256: evidence.operationPlanSha256,
    sqlAttempted: rollbackSql.sqlAttempted,
    sqlObservedSuccess: rollbackSql.sqlObservedSuccess,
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
  if (!observed) return { ok: false, reason: 'STOP_PRODUCER_MISSING' };
  const evidence = sessionEvidence(ctx);
  if (!evidence) return { ok: false, reason: 'STOP' };
  if (
    observed.executed !== true
    || observed.stopHonored !== true
    || observed.revocationHonored !== true
    || observed.authorization === 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED'
    || observed.testOnly === true
  ) {
    const authorization = observed.authorization === 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED'
      ? 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED'
      : 'NOT_EXECUTED';
    return {
      ok: true,
      caseId: 'STOP_AND_REVOCATION_BEHAVIOR',
      observation: honestNegativeObservation('STOP_AND_REVOCATION_BEHAVIOR', evidence, authorization),
      honestNonExecution: true,
    };
  }
  const observation = sealSqlObservation('STOP_AND_REVOCATION_BEHAVIOR', {
    attemptId: evidence.attemptId,
    sessionRef: evidence.sessionRef,
    operationPlanSha256: evidence.operationPlanSha256,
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
  if (isLiveB6AuthorizedLabSession(ctx.session)) {
    captureB6TerminalEvidenceSnapshot(ctx.session);
    invalidateB6AuthorizedLabSession(ctx.session, 'SESSION_INVALIDATION');
  } else {
    captureB6TerminalEvidenceSnapshot(ctx.session);
  }
  if (isLiveB6AuthorizedLabSession(ctx.session)) return { ok: false, reason: 'STILL_LIVE' };
  const evidence = sessionEvidence(ctx);
  if (!evidence) return { ok: false, reason: 'PLAN' };
  const observation = sealSqlObservation('SESSION_INVALIDATION', {
    attemptId: evidence.attemptId,
    sessionRef: evidence.sessionRef,
    operationPlanSha256: evidence.operationPlanSha256,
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
export async function classifyConnectedRoleExecution(role, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return Object.freeze({ semanticOutcomeMet: false, reason: 'EXECUTOR_RESULT_REQUIRED', receipt: null });
  }
  if (raw.privateObservations != null || raw.callerSuppliedObservation != null || raw.roleObservations != null) {
    return Object.freeze({ semanticOutcomeMet: false, reason: 'CALLER_OBSERVATION_REJECTED', receipt: null });
  }
  const fields = raw.publicFields && typeof raw.publicFields === 'object' ? raw.publicFields : raw;
  const receipt = raw.privateRoleObservationReceipt || null;
  const decision = raw.decision;
  const fail = (reason) => Object.freeze({
    semanticOutcomeMet: false,
    reason,
    receipt: null,
    mutationAdmissionOk: raw.ok === true,
    decision,
  });
  if (raw.seedFailed === true) return fail('REPLAY_SEED_FAILED');
  if (!receipt || receipt.kind !== 'B6_PRIVATE_ROLE_OBSERVATION_RECEIPT') return fail('PRIVATE_RECEIPT_REQUIRED');
  const boundary = await import('./authorityControlledOperationalDispatchBoundary.js');
  const peeked = boundary.peekPrivateRoleObservationReceipt(receipt);
  if (!peeked || peeked.scenarioId !== role) return fail('PRIVATE_RECEIPT_REQUIRED');
  const observed = peeked.roleObservations && typeof peeked.roleObservations === 'object' ? peeked.roleObservations : {};
  if (role === 'P_BIND_RELEASE') {
    const met = raw.ok === true
      && decision !== 'DENY_REPLAY'
      && decision !== 'DENY_REVOKED'
      && observed.bindCommitted === true
      && observed.releaseCommitted === true
      && observed.freshContextRelease === true
      && observed.operationOrder === 'BIND_THEN_RELEASE';
    return Object.freeze({
      semanticOutcomeMet: met,
      reason: met ? 'POSITIVE_BIND_RELEASE' : 'POSITIVE_OBSERVATION_NOT_MET',
      receipt: met ? receipt : null,
      mutationAdmissionOk: raw.ok === true,
      decision,
    });
  }
  if (role === 'R_REPLAY') {
    const met = raw.seedRetained === true
      && decision === 'DENY_REPLAY'
      && observed.replayDeniedAttributable === true
      && observed.r1SeedCommitted === true
      && observed.r2ProbeObserved === true;
    return Object.freeze({
      semanticOutcomeMet: met,
      reason: met ? 'DENY_REPLAY' : 'REPLAY_SEMANTIC_NOT_MET',
      receipt: met ? receipt : null,
      mutationAdmissionOk: false,
      decision,
    });
  }
  if (role === 'B_ROLLBACK') {
    const met = observed.boundedRollbackObserved === true
      && observed.reconciliationIdentityExact === true
      && observed.classifiedOutcome === 'ROLLBACK_OBSERVED'
      && decision === 'ROLLBACK_OBSERVED';
    return Object.freeze({
      semanticOutcomeMet: met,
      reason: met ? 'ROLLBACK_OBSERVED' : 'ROLLBACK_SEMANTIC_NOT_MET',
      receipt: met ? receipt : null,
      mutationAdmissionOk: false,
      decision,
    });
  }
  if (role === 'S_STOP') {
    const met = observed.emergencyStopTriggered === true
      && observed.subsequentMutationDeniedViaAdmit === true
      && observed.denialReason === 'EMERGENCY_STOP'
      && decision === 'DENY_STOP_OR_REVOCATION';
    return Object.freeze({
      semanticOutcomeMet: met,
      reason: met ? 'EMERGENCY_STOP' : 'STOP_SEMANTIC_NOT_MET',
      receipt: met ? receipt : null,
      mutationAdmissionOk: false,
      decision,
    });
  }
  if (role === 'S_REVOKE') {
    const met = decision === 'DENY_REVOKED'
      && observed.revocationCommitted === true
      && observed.independentRevocationReconcile === true
      && (observed.subsequentDenialViaCanonicalEnforcement === true || observed.subsequentDenialViaCanonicalMutationAdmission === true)
      && observed.denialReason === 'DENY_REVOKED';
    return Object.freeze({
      semanticOutcomeMet: met,
      reason: met ? 'DENY_REVOKED' : 'REVOCATION_SEMANTIC_NOT_MET',
      receipt: met ? receipt : null,
      mutationAdmissionOk: false,
      decision,
    });
  }
  return fail('UNKNOWN_SCENARIO_ROLE');
}

export async function executeB6ConnectedRoleProof(input = {}) {
  const plan = input.plan && typeof input.plan === 'object' ? input.plan : null;
  const role = plan && typeof plan.scenarioRole === 'string' && plan.scenarioRole.length > 0
    ? plan.scenarioRole
    : 'P_BIND_RELEASE';
  if (input.privateObservations != null || input.roleObservations != null) {
    return Object.freeze({
      ok: false,
      semanticOutcomeMet: false,
      reasons: Object.freeze(['CALLER_OBSERVATION_REJECTED']),
      scenarioRole: role,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    });
  }
  if (role === 'P_BIND_RELEASE') {
    const result = await executeB6PositiveSqlProof(input);
    if (!result || typeof result !== 'object') return result;
    const classified = await classifyConnectedRoleExecution('P_BIND_RELEASE', result);
    return {
      ...result,
      scenarioRole: 'P_BIND_RELEASE',
      semanticOutcomeMet: classified.semanticOutcomeMet === true,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    };
  }
  const boundary = await import('./authorityControlledOperationalDispatchBoundary.js');
  const session = input.session;
  const request = input.bindRequest && typeof input.bindRequest === 'object' ? input.bindRequest : {};
  const denied = (reasons, extra = {}) => Object.freeze({
    ok: false,
    semanticOutcomeMet: false,
    reasons: Object.freeze(reasons),
    scenarioRole: role,
    authenticLiveAcceptance: false,
    grantsAuthority: false,
    ...extra,
  });
  if (!Object.prototype.hasOwnProperty.call(B6_CONNECTED_ROLE_EXECUTORS, role)) return denied(['UNKNOWN_SCENARIO_ROLE']);
  try {
    if (role === 'R_REPLAY') {
      const seeded = await boundary.committedOperationalReplaySeed(session, request, undefined, input.lifecycleTicket);
      if (!seeded || seeded.ok !== true || seeded.seedRetained !== true) {
        return denied(['REPLAY_SEED_FAILED'], {
          seedFailed: true,
          decision: seeded && seeded.decision,
          privateRoleObservationReceipt: null,
        });
      }
      const probed = await boundary.committedOperationalReplayProbe(session, request, undefined, input.lifecycleTicket);
      const raw = {
        ...probed,
        seedRetained: true,
        seedFailed: false,
        privateRoleObservationReceipt: probed && probed.privateRoleObservationReceipt,
      };
      const classified = await classifyConnectedRoleExecution(role, raw);
      return Object.freeze({
        ok: probed && probed.ok === true,
        semanticOutcomeMet: classified.semanticOutcomeMet === true,
        reasons: Object.freeze((probed && probed.reasons) || []),
        decision: probed && probed.decision,
        scenarioRole: role,
        seedRetained: true,
        privateRoleObservationReceipt: classified.receipt,
        publicFields: probed && probed.publicFields,
        phaseAObservation: probed || null,
        authenticLiveAcceptance: false,
        grantsAuthority: false,
      });
    }
    let raw;
    if (role === 'B_ROLLBACK') raw = await boundary.failureRollbackBoundedMutation(session, request, undefined, input.lifecycleTicket);
    else if (role === 'S_STOP') raw = await boundary.triggerEmergencyStopBounded(session, request, undefined, input.lifecycleTicket);
    else raw = await boundary.durableRevokeOuterJti(session, request, undefined, input.lifecycleTicket);
    const classified = await classifyConnectedRoleExecution(role, raw || {});
    return Object.freeze({
      ok: raw && raw.ok === true,
      semanticOutcomeMet: classified.semanticOutcomeMet === true,
      reasons: Object.freeze((raw && raw.reasons) || []),
      decision: raw && raw.decision,
      scenarioRole: role,
      privateRoleObservationReceipt: classified.receipt,
      publicFields: raw && raw.publicFields,
      phaseAObservation: raw || null,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    });
  } catch {
    return denied(['ROLE_EXECUTOR_FAILED_CLOSED']);
  }
}

const OBSERVATION_TRANSFER_ROOT = '/home/titanlab/.tecp-ops-pilot/s2-b6-observation-transfer';

function offlineOwnerRoot(name) {
  if (process.env.TECP_B6_OFFLINE_CAPTURE !== '1') return null;
  const value = process.env[name];
  if (typeof value !== 'string' || !value.startsWith('/tmp/') || value.includes('..') || value.includes('\0')) return null;
  return value;
}
export const ATTESTATION_OUTBOX_ROOT = '/etc/titangold/s2-b6/attestation-outbox';

function safeAttemptDir(attemptId) {
  return typeof attemptId === 'string' && /^[A-Za-z0-9_.:-]{1,96}$/.test(attemptId);
}

export function stagePhaseAObservationDossier(input = {}) {
  const boundaryPromise = import('./authorityControlledOperationalDispatchBoundary.js');
  return boundaryPromise.then((boundary) => {
    const receipt = input.receipt;
    const binding = input.binding && typeof input.binding === 'object' ? input.binding : {};
    const nowMs = Number.isSafeInteger(input.nowMs) ? input.nowMs : Date.now();
    if (Number.isSafeInteger(input.expMs) && !(nowMs < input.expMs)) {
      return Object.freeze({ ok: false, staged: false, reason: 'HANDOFF_EXPIRED', authenticLiveAcceptance: false, grantsAuthority: false });
    }
    const peeked = boundary.peekPrivateRoleObservationReceipt(receipt);
    if (!peeked) {
      return Object.freeze({ ok: false, staged: false, reason: 'PRIVATE_RECEIPT_REQUIRED', authenticLiveAcceptance: false, grantsAuthority: false });
    }
    const sessionRefCommitment = isSha256Hex(binding.sessionRefCommitment)
      ? binding.sessionRefCommitment
      : (typeof binding.sessionRef === 'string' && /^[0-9a-f]{64}$/.test(binding.sessionRef)
        ? sha256Utf8(binding.sessionRef)
        : '');
    if (peeked.attemptId !== binding.attemptId || peeked.scenarioId !== binding.scenarioId) {
      return Object.freeze({ ok: false, staged: false, reason: 'OBSERVATION_BINDING_MISMATCH', authenticLiveAcceptance: false, grantsAuthority: false });
    }
    if (peeked.operationPlanSha256 !== binding.operationPlanSha256 || peeked.sessionRefCommitment !== sessionRefCommitment) {
      return Object.freeze({ ok: false, staged: false, reason: 'OBSERVATION_BINDING_MISMATCH', authenticLiveAcceptance: false, grantsAuthority: false });
    }
    const token = boundary.consumePrivateRoleObservationReceipt(receipt);
    const material = boundary.readConsumedPrivateRoleObservation(token);
    if (!token || !material) {
      return Object.freeze({ ok: false, staged: false, reason: 'RECEIPT_NOT_IN_CUSTODY', authenticLiveAcceptance: false, grantsAuthority: false });
    }
    if (!safeAttemptDir(material.attemptId)) {
      return Object.freeze({ ok: false, staged: false, reason: 'ATTEMPT_ID_UNSAFE', token, authenticLiveAcceptance: false, grantsAuthority: false });
    }
    const dossier = {
      schemaVersion: 'B6_UNSIGNED_OBSERVATION_DOSSIER_V1',
      proofClass: 'UNSIGNED_OBSERVATION_CLAIM',
      attemptId: material.attemptId,
      scenarioId: material.scenarioId,
      operationPlanSha256: material.operationPlanSha256,
      sessionRefCommitment: material.sessionRefCommitment,
      decision: material.decision,
      producerModule: material.producerModule,
      roleObservations: material.roleObservations,
      authorityCommitment: material.authorityCommitment,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    };
    const canonical = JSON.stringify(dossier);
    const dossierSha256 = sha256Utf8(canonical);
    const root = typeof input.transferRoot === 'string'
      ? input.transferRoot
      : (offlineOwnerRoot('TECP_B6_TRANSFER_ROOT') || OBSERVATION_TRANSFER_ROOT);
    const dir = `${root}/${material.attemptId}`;
    mkdirSync(dir, { recursive: true, mode: 0o750 });
    writeFileSync(`${dir}/dossier.json`, `${canonical}\n`, { mode: 0o640 });
    return Object.freeze({
      ok: true,
      staged: true,
      acknowledged: false,
      dossierSha256,
      attemptId: material.attemptId,
      scenarioId: material.scenarioId,
      token,
      transferDir: dir,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    });
  });
}

const PROTECTED_ACK_ROOT = '/etc/titangold/s2-b6/owner-observation-ack';
const PROTECTED_ACK_ORIGIN = 'S2_B6_PROTECTED_OWNER_ACK_V1';
const TEST_ACK_ORIGIN = 'TEST_ONLY_NON_AUTHORITATIVE';
const CLEANUP_RESERVE_MS = 20000;
const PHASE_B_RESERVE_MS = 30000;

const PROTECTED_SIGNATURE_ACTIVATION_ROOT = '/etc/titangold/s2-b6/signature-activation';
export const PROTECTED_OWNER_SIGNATURE_ACTIVATION_ORIGIN = 'S2_B6_PROTECTED_OWNER_SIGNATURE_ACTIVATION_V1';
const consumedProtectedActivations = new Set();
const consumedFixtureActivations = new Set();

export function assertSharedSignatureActivationFormula(record, options = {}) {
  if (!record || typeof record !== 'object') {
    return { ok: false, decision: 'DENY_ACTIVATION_PAYLOAD', reasons: ['PAYLOAD_MISSING'] };
  }
  const reasons = [];
  if (record.schemaVersion !== PROTECTED_OWNER_SIGNATURE_ACTIVATION_ORIGIN) reasons.push('SCHEMA_VERSION');
  if (record.origin !== PROTECTED_OWNER_SIGNATURE_ACTIVATION_ORIGIN) reasons.push('ORIGIN');
  if (record.authoritative !== true) reasons.push('AUTHORITATIVE');
  if (typeof record.attemptId !== 'string' || !safeAttemptDir(record.attemptId)) reasons.push('ATTEMPT_ID');
  if (typeof record.contentSha256 !== 'string' || !isSha256Hex(record.contentSha256)) reasons.push('CONTENT_SHA256');
  if (options.fixtureFlexibleWindow === true) {
    if (!Number.isSafeInteger(record.signatureWindowMs) || record.signatureWindowMs < 0) reasons.push('SIGNATURE_WINDOW');
  } else if (record.signatureWindowMs !== PHASE_B_RESERVE_MS) {
    reasons.push('SIGNATURE_WINDOW');
  }
  for (const k of ['signatureOpenAtMs', 'phaseBDeadlineMs', 'signatureDeadlineMs', 'activatedAtMs']) {
    if (!Number.isSafeInteger(record[k]) || record[k] < 0) reasons.push(k);
  }
  if (record.activatedAtMs !== record.signatureOpenAtMs) reasons.push('ACTIVATED_AT_OPEN_MISMATCH');
  if (reasons.length) return { ok: false, decision: 'DENY_ACTIVATION_PAYLOAD', reasons };
  const expected = Math.min(record.phaseBDeadlineMs, record.signatureOpenAtMs + record.signatureWindowMs);
  if (record.signatureDeadlineMs !== expected) {
    return { ok: false, decision: 'DENY_ACTIVATION_FORMULA', reasons: ['SIGNATURE_DEADLINE_FORMULA'] };
  }
  return { ok: true, decision: 'ALLOW_ACTIVATION_FORMULA', reasons: [] };
}

function verifyActivationOriginStat(st) {
  return st && !st.isSymbolicLink() && st.isFile() && st.uid === 0 && (st.mode & 0o022) === 0;
}

export function readProtectedOwnerSignatureActivation(attemptId, contentSha256, phaseBDeadlineMs) {
  const actPath = protectedPath(PROTECTED_SIGNATURE_ACTIVATION_ROOT, attemptId, 'activation.json');
  if (!actPath || !isSha256Hex(contentSha256) || !Number.isSafeInteger(phaseBDeadlineMs)) {
    return Object.freeze({ ok: false, authoritative: false, reason: 'ACTIVATION_BINDING_REQUIRED' });
  }
  const reuseKey = `${attemptId}:${contentSha256}`;
  if (consumedProtectedActivations.has(reuseKey)) {
    return Object.freeze({ ok: false, authoritative: false, reason: 'STALE_ACTIVATION_REUSE' });
  }
  let st;
  try { st = lstatSync(actPath); } catch {
    return Object.freeze({ ok: false, authoritative: false, reason: 'ACTIVATION_ABSENT' });
  }
  if (!verifyActivationOriginStat(st)) {
    return Object.freeze({ ok: false, authoritative: false, reason: 'ACTIVATION_ORIGIN_REJECTED' });
  }
  const parent = actPath.slice(0, actPath.lastIndexOf('/'));
  let parentSt;
  try { parentSt = lstatSync(parent); } catch {
    return Object.freeze({ ok: false, authoritative: false, reason: 'ACTIVATION_ORIGIN_REJECTED' });
  }
  if (parentSt.isSymbolicLink() || !parentSt.isDirectory() || parentSt.uid !== 0 || (parentSt.mode & 0o022) !== 0) {
    return Object.freeze({ ok: false, authoritative: false, reason: 'ACTIVATION_ORIGIN_REJECTED' });
  }
  const read = readBoundedNoFollow(actPath, 4096);
  if (read.ok !== true) {
    return Object.freeze({ ok: false, authoritative: false, reason: read.reason || 'ACTIVATION_UNREADABLE' });
  }
  if (!read.opened || read.opened.isFile !== true || read.opened.uid !== 0
    || (read.opened.mode & 0o022) !== 0 || read.opened.dev !== st.dev || read.opened.ino !== st.ino) {
    return Object.freeze({ ok: false, authoritative: false, reason: 'ACTIVATION_ORIGIN_REJECTED' });
  }
  let parsed;
  try { parsed = JSON.parse(read.text); } catch {
    return Object.freeze({ ok: false, authoritative: false, reason: 'ACTIVATION_MALFORMED' });
  }
  const formula = assertSharedSignatureActivationFormula(parsed);
  if (formula.ok !== true) {
    return Object.freeze({ ok: false, authoritative: false, reason: formula.decision, reasons: formula.reasons });
  }
  if (parsed.attemptId !== attemptId || parsed.contentSha256 !== contentSha256) {
    return Object.freeze({ ok: false, authoritative: false, reason: 'ACTIVATION_BINDING_MISMATCH' });
  }
  if (parsed.phaseBDeadlineMs > phaseBDeadlineMs) {
    return Object.freeze({ ok: false, authoritative: false, reason: 'ACTIVATION_PHASE_B_CAP_EXCEEDED' });
  }
  consumedProtectedActivations.add(reuseKey);
  return Object.freeze({
    ok: true,
    authoritative: true,
    reason: 'PROTECTED_OWNER_SIGNATURE_ACTIVATION',
    record: Object.freeze({ ...parsed }),
    sharedSignatureDeadlineMs: parsed.signatureDeadlineMs,
    signatureOpenAtMs: parsed.signatureOpenAtMs,
    signatureWindowMs: parsed.signatureWindowMs,
    phaseBDeadlineMs: parsed.phaseBDeadlineMs,
  });
}

export function readFixtureOwnerSignatureActivation(fixtureRoot, attemptId, contentSha256, phaseBDeadlineMs) {
  if (typeof fixtureRoot !== 'string' || fixtureRoot.length === 0) {
    return Object.freeze({ ok: false, authoritative: false, reason: 'FIXTURE_ACTIVATION_ROOT_REQUIRED' });
  }
  const root = pathResolve(fixtureRoot);
  if (root === PROTECTED_SIGNATURE_ACTIVATION_ROOT || root.startsWith('/etc/titangold/')) {
    return Object.freeze({ ok: false, authoritative: false, reason: 'FIXTURE_ACTIVATION_PRODUCTION_ROOT_FORBIDDEN' });
  }
  if (!isSha256Hex(contentSha256) || !safeAttemptDir(attemptId) || !Number.isSafeInteger(phaseBDeadlineMs)) {
    return Object.freeze({ ok: false, authoritative: false, reason: 'ACTIVATION_BINDING_REQUIRED' });
  }
  const reuseKey = `fixture:${root}:${attemptId}:${contentSha256}`;
  if (consumedFixtureActivations.has(reuseKey)) {
    return Object.freeze({ ok: false, authoritative: false, reason: 'STALE_ACTIVATION_REUSE' });
  }
  const actPath = protectedPath(root, attemptId, 'activation.json');
  if (!actPath) {
    return Object.freeze({ ok: false, authoritative: false, reason: 'ACTIVATION_BINDING_REQUIRED' });
  }
  let st;
  try { st = lstatSync(actPath); } catch {
    return Object.freeze({ ok: false, authoritative: false, reason: 'ACTIVATION_ABSENT' });
  }
  if (st.isSymbolicLink() || !st.isFile() || (st.mode & 0o022) !== 0) {
    return Object.freeze({ ok: false, authoritative: false, reason: 'ACTIVATION_ORIGIN_REJECTED' });
  }
  const read = readBoundedNoFollow(actPath, 4096);
  if (read.ok !== true) {
    return Object.freeze({ ok: false, authoritative: false, reason: read.reason || 'ACTIVATION_UNREADABLE' });
  }
  let parsed;
  try { parsed = JSON.parse(read.text); } catch {
    return Object.freeze({ ok: false, authoritative: false, reason: 'ACTIVATION_MALFORMED' });
  }
  const formula = assertSharedSignatureActivationFormula(parsed, { fixtureFlexibleWindow: true });
  if (formula.ok !== true) {
    return Object.freeze({ ok: false, authoritative: false, reason: formula.decision, reasons: formula.reasons });
  }
  if (parsed.attemptId !== attemptId || parsed.contentSha256 !== contentSha256) {
    return Object.freeze({ ok: false, authoritative: false, reason: 'ACTIVATION_BINDING_MISMATCH' });
  }
  if (parsed.phaseBDeadlineMs > phaseBDeadlineMs) {
    return Object.freeze({ ok: false, authoritative: false, reason: 'ACTIVATION_PHASE_B_CAP_EXCEEDED' });
  }
  consumedFixtureActivations.add(reuseKey);
  return Object.freeze({
    ok: true,
    authoritative: false,
    reason: 'FIXTURE_OWNER_SIGNATURE_ACTIVATION',
    record: Object.freeze({ ...parsed }),
    sharedSignatureDeadlineMs: parsed.signatureDeadlineMs,
    signatureOpenAtMs: parsed.signatureOpenAtMs,
    signatureWindowMs: parsed.signatureWindowMs,
    phaseBDeadlineMs: parsed.phaseBDeadlineMs,
    grantsAuthority: false,
  });
}

export function writeFixtureOwnerSignatureActivation(fixtureRoot, record) {
  if (typeof fixtureRoot !== 'string' || fixtureRoot.length === 0) {
    throw new Error('FIXTURE_ACTIVATION_ROOT_REQUIRED');
  }
  const root = pathResolve(fixtureRoot);
  if (root === PROTECTED_SIGNATURE_ACTIVATION_ROOT || root.startsWith('/etc/titangold/')) {
    throw new Error('FIXTURE_ACTIVATION_PRODUCTION_ROOT_FORBIDDEN');
  }
  const formula = assertSharedSignatureActivationFormula(record, { fixtureFlexibleWindow: true });
  if (formula.ok !== true) throw new Error(formula.decision);
  const dir = `${root}/${record.attemptId}`;
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  const dest = `${dir}/activation.json`;
  writeFileSync(dest, `${JSON.stringify(record)}\n`, { flag: 'wx', mode: 0o644 });
  return dest;
}

function buildFixtureActivationRecord(attemptId, contentSha256, phaseBDeadlineMs, signatureWindowMs) {
  const signatureOpenAtMs = Date.now();
  const windowMs = Number.isSafeInteger(signatureWindowMs) && signatureWindowMs >= 0
    ? signatureWindowMs : PHASE_B_RESERVE_MS;
  const signatureDeadlineMs = Math.min(phaseBDeadlineMs, signatureOpenAtMs + windowMs);
  return {
    schemaVersion: PROTECTED_OWNER_SIGNATURE_ACTIVATION_ORIGIN,
    origin: PROTECTED_OWNER_SIGNATURE_ACTIVATION_ORIGIN,
    authoritative: true,
    attemptId,
    contentSha256,
    phaseBDeadlineMs,
    signatureOpenAtMs,
    signatureWindowMs: windowMs,
    signatureDeadlineMs,
    activatedAtMs: signatureOpenAtMs,
  };
}


const MIN_OBSERVATION_MS = 20000;
const HANDOFF_RESERVE_MS = CLEANUP_RESERVE_MS + PHASE_B_RESERVE_MS;

export function deriveConnectedHandoffWindows(expMs, nowMs) {
  if (!Number.isSafeInteger(expMs) || !Number.isSafeInteger(nowMs)) {
    return Object.freeze({ ok: false, reason: 'HANDOFF_DEADLINE_REQUIRED' });
  }
  if (nowMs >= expMs) return Object.freeze({ ok: false, reason: 'HANDOFF_EXPIRED', remainingMs: expMs - nowMs });
  const remainingMs = expMs - nowMs;
  if (remainingMs <= HANDOFF_RESERVE_MS + MIN_OBSERVATION_MS) {
    return Object.freeze({ ok: false, reason: 'INSUFFICIENT_AUTHORIZED_WINDOW', remainingMs });
  }
  return Object.freeze({
    ok: true,
    remainingMs,
    observationDeadlineMs: expMs - HANDOFF_RESERVE_MS,
    phaseBDeadlineMs: expMs,
    cleanupReserveMs: CLEANUP_RESERVE_MS,
    phaseBReserveMs: PHASE_B_RESERVE_MS,
    minObservationMs: MIN_OBSERVATION_MS,
  });
}

export function classifyPrivatelyObservedExecution(material, options = {}) {
  const none = Object.freeze({ liveExecuted: false, sqlProven: false });
  if (!options || options.fixture === true || options.provenanceGenuine !== true || options.lifecycleVerified !== true
    || options.authoritativePhaseA !== true || options.bindingsVerified !== true) {
    return none;
  }
  const scenarioId = material && typeof material.scenarioId === 'string' ? material.scenarioId : '';
  const obs = material && material.roleObservations && typeof material.roleObservations === 'object'
    ? material.roleObservations : null;
  if (!obs) return none;
  if (scenarioId === 'P_BIND_RELEASE') {
    const sql = obs.bindCommitted === true && obs.releaseCommitted === true
      && obs.freshContextRelease === true && obs.operationOrder === 'BIND_THEN_RELEASE';
    return Object.freeze({ liveExecuted: sql, sqlProven: sql });
  }
  if (scenarioId === 'R_REPLAY') {
    const observed = obs.replayDeniedAttributable === true && obs.r1SeedCommitted === true && obs.r2ProbeObserved === true;
    return Object.freeze({ liveExecuted: observed, sqlProven: observed });
  }
  if (scenarioId === 'B_ROLLBACK') {
    const observed = obs.boundedRollbackObserved === true && obs.reconciliationIdentityExact === true
      && obs.classifiedOutcome === 'ROLLBACK_OBSERVED';
    return Object.freeze({ liveExecuted: observed, sqlProven: observed });
  }
  if (scenarioId === 'S_STOP') {
    const observed = obs.emergencyStopTriggered === true && obs.subsequentMutationDeniedViaAdmit === true
      && obs.denialReason === 'EMERGENCY_STOP';
    return Object.freeze({ liveExecuted: observed, sqlProven: false });
  }
  if (scenarioId === 'S_REVOKE') {
    const observed = obs.revocationCommitted === true && obs.independentRevocationReconcile === true
      && obs.denialReason === 'DENY_REVOKED';
    return Object.freeze({ liveExecuted: observed, sqlProven: false });
  }
  return none;
}

function sessionCommitmentMatches(sessionRef, commitment) {
  if (typeof commitment !== 'string' || !/^[0-9a-f]{64}$/.test(commitment)) return false;
  if (sessionRef === commitment) return true;
  return typeof sessionRef === 'string' && sessionRef.length > 0 && sha256Utf8(sessionRef) === commitment;
}

const privateRoleExecutionCustody = new Map();

function rememberPrivateRoleExecution(record, facts) {
  if (!record || typeof record.contentSha256 !== 'string' || !facts) return;
  privateRoleExecutionCustody.set(record.contentSha256, Object.freeze({
    attemptId: facts.attemptId,
    sessionRefCommitment: facts.sessionRefCommitment,
    operationPlanSha256: facts.operationPlanSha256,
    scenarioId: facts.scenarioId,
    authoritativePhaseA: facts.authoritativePhaseA === true,
    bindingsVerified: facts.bindingsVerified === true,
    lifecycleVerified: facts.lifecycleVerified === true,
    fixture: facts.fixture === true,
  }));
}

export function readConnectedRoleExecutionCustody(record) {
  if (!record || typeof record.contentSha256 !== 'string') return null;
  const slot = privateRoleExecutionCustody.get(record.contentSha256);
  if (!slot) return null;
  if (slot.attemptId !== record.attemptId
    || slot.sessionRefCommitment !== record.sessionRefCommitment
    || slot.operationPlanSha256 !== record.operationPlanSha256
    || slot.scenarioId !== record.scenarioId) {
    return null;
  }
  return slot;
}

export function projectRoleScenarioExecution(scenarioRetained, options = {}) {
  const records = scenarioRetained && Array.isArray(scenarioRetained.sealedRecords)
    ? scenarioRetained.sealedRecords : [];
  const provenanceGenuine = isGenuineConsumedB6Provenance(options && options.provenance) === true;
  let liveExecuted = false;
  let sqlProven = false;
  for (const record of records) {
    const check = verifyScenarioEvidence(record);
    const verified = check && check.scenarioVerified === true
      && check.authenticLiveAcceptance === false
      && check.grantsAuthority === false;
    const material = check && check.record ? check.record : record;
    const slot = readConnectedRoleExecutionCustody(material) || readConnectedRoleExecutionCustody(record);
    const kid = record && record.signerKid;
    const fixture = !slot || slot.fixture === true || verified !== true
      || kid === FIXTURE_CRYPTO_KID || (record && record.fixtureClass === 'FIXTURE_STRUCTURAL');
    const derived = classifyPrivatelyObservedExecution(material, {
      provenanceGenuine: provenanceGenuine === true && slot != null,
      lifecycleVerified: slot != null && slot.lifecycleVerified === true,
      authoritativePhaseA: slot != null && slot.authoritativePhaseA === true,
      bindingsVerified: slot != null && slot.bindingsVerified === true,
      fixture,
    });
    if (derived.liveExecuted === true) liveExecuted = true;
    if (derived.sqlProven === true) sqlProven = true;
  }
  return Object.freeze({
    liveExecuted,
    sqlProven,
    authenticLiveAcceptance: false,
    grantsAuthority: false,
  });
}
const handoffByToken = new WeakMap();
const consumedProtectedAcks = new Set();
const nonAuthenticAckSeams = new WeakMap();
const nonAuthenticFixtureKeys = new WeakMap();

function downgradePhaseB(reason) {
  return Object.freeze({
    ok: false,
    downgraded: true,
    scenarioVerified: false,
    cryptoVerified: false,
    liveExecuted: false,
    sqlProven: false,
    verifiedPhaseA: false,
    bindingsVerified: false,
    reason,
    record: null,
    authenticLiveAcceptance: false,
    grantsAuthority: false,
  });
}

function protectedPath(root, attemptId, leaf) {
  if (!safeAttemptDir(attemptId)) return null;
  const expected = `${root}/${attemptId}/${leaf}`;
  if (pathResolve(expected) !== expected) return null;
  if (!expected.startsWith(`${root}/`)) return null;
  return expected;
}

function rejectSymlinkPath(absPath) {
  const parts = absPath.split('/').filter((part) => part.length > 0);
  let current = '';
  for (const part of parts) {
    current += `/${part}`;
    let st;
    try { st = lstatSync(current); } catch { return 'ABSENT'; }
    if (st.isSymbolicLink()) return 'SYMLINK';
  }
  return null;
}

function readBoundedNoFollow(absPath, maxBytes) {
  const link = rejectSymlinkPath(absPath);
  if (link) return { ok: false, reason: link };
  let fd;
  try {
    fd = openSync(absPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    const opened = fstatSync(fd);
    if (!opened.isFile()) return { ok: false, reason: 'DESCRIPTOR_NOT_FILE' };
    const buf = Buffer.alloc(maxBytes);
    const n = readSync(fd, buf, 0, maxBytes, 0);
    if (n >= maxBytes) return { ok: false, reason: 'UNBOUNDED' };
    return {
      ok: true,
      text: buf.subarray(0, n).toString('utf8'),
      opened: {
        dev: opened.dev,
        ino: opened.ino,
        uid: opened.uid,
        mode: opened.mode,
        isFile: true,
      },
    };
  } catch {
    return { ok: false, reason: 'UNREADABLE' };
  } finally {
    if (fd != null) {
      try { closeSync(fd); } catch { /* already closed */ }
    }
  }
}

export function createNonAuthenticOwnerAckSeam(options = {}) {
  const delay = options && Number.isSafeInteger(options.deliverAfterMs) && options.deliverAfterMs > 0
    ? options.deliverAfterMs : 0;
  const readDelayMs = options && Number.isSafeInteger(options.readDelayMs) && options.readDelayMs > 0
    ? options.readDelayMs : 0;
  const seam = Object.freeze({ kind: 'B6_NON_AUTHENTIC_OWNER_ACK_SEAM', authoritative: false });
  nonAuthenticAckSeams.set(seam, {
    used: false, authoritative: false, deliverAfterMs: delay, deliverAt: null, readDelayMs,
  });
  return seam;
}

export function createNonAuthenticFixtureSignatureSeam(publicKey) {
  if (!publicKey) return null;
  const seam = Object.freeze({ kind: 'B6_NON_AUTHENTIC_FIXTURE_SIGNATURE_SEAM', authoritative: false });
  nonAuthenticFixtureKeys.set(seam, publicKey);
  return seam;
}

export function canonicalScenarioSigningBody(record) {
  return canonicalSealBody(record);
}

export function recordOwnerObservationAcknowledgement(input = {}) {
  if (!safeAttemptDir(input.attemptId) || !isSha256Hex(input.dossierSha256)) {
    return Object.freeze({ ok: false, authoritative: false, verifiedPhaseA: false, reason: 'ACK_BINDING_REQUIRED' });
  }
  const root = typeof input.transferRoot === 'string' ? input.transferRoot : OBSERVATION_TRANSFER_ROOT;
  const dossierPath = protectedPath(root, input.attemptId, 'dossier.json');
  if (!dossierPath || !existsSync(dossierPath)) {
    return Object.freeze({ ok: false, authoritative: false, verifiedPhaseA: false, reason: 'DOSSIER_ABSENT' });
  }
  const raw = readFileSync(dossierPath, 'utf8');
  const actual = sha256Utf8(raw.endsWith('\n') ? raw.slice(0, -1) : raw);
  if (actual !== input.dossierSha256) {
    return Object.freeze({ ok: false, authoritative: false, verifiedPhaseA: false, reason: 'DOSSIER_DIGEST_MISMATCH' });
  }
  const body = JSON.stringify({
    origin: TEST_ACK_ORIGIN,
    authoritative: false,
    verifiedPhaseA: false,
    dossierSha256: input.dossierSha256,
    attemptId: input.attemptId,
  });
  writeFileSync(`${root}/${input.attemptId}/acknowledgement.json`, `${body}\n`, { mode: 0o640 });
  return Object.freeze({
    ok: true,
    authoritative: false,
    verifiedPhaseA: false,
    attemptId: input.attemptId,
    dossierSha256: input.dossierSha256,
    reason: 'TEST_ONLY_NON_AUTHORITATIVE',
  });
}

export function readProtectedOwnerAcknowledgement(attemptId, dossierSha256) {
  const ackPath = protectedPath(PROTECTED_ACK_ROOT, attemptId, 'acknowledgement.json');
  if (!ackPath || !isSha256Hex(dossierSha256)) {
    return Object.freeze({ ok: false, verifiedPhaseA: false, authoritative: false, reason: 'ACK_BINDING_REQUIRED' });
  }
  const reuseKey = `${attemptId}:${dossierSha256}`;
  if (consumedProtectedAcks.has(reuseKey)) {
    return Object.freeze({ ok: false, verifiedPhaseA: false, authoritative: false, reason: 'STALE_ACK_REUSE' });
  }
  let st;
  try { st = lstatSync(ackPath); } catch {
    return Object.freeze({ ok: false, verifiedPhaseA: false, authoritative: false, reason: 'ACK_ABSENT' });
  }
  if (st.isSymbolicLink() || !st.isFile() || st.uid !== 0 || (st.mode & 0o022) !== 0) {
    return Object.freeze({ ok: false, verifiedPhaseA: false, authoritative: false, reason: 'ACK_ORIGIN_REJECTED' });
  }
  const parent = ackPath.slice(0, ackPath.lastIndexOf('/'));
  let parentSt;
  try { parentSt = lstatSync(parent); } catch {
    return Object.freeze({ ok: false, verifiedPhaseA: false, authoritative: false, reason: 'ACK_ORIGIN_REJECTED' });
  }
  if (parentSt.isSymbolicLink() || !parentSt.isDirectory() || parentSt.uid !== 0 || (parentSt.mode & 0o022) !== 0) {
    return Object.freeze({ ok: false, verifiedPhaseA: false, authoritative: false, reason: 'ACK_ORIGIN_REJECTED' });
  }
  const read = readBoundedNoFollow(ackPath, 4096);
  if (read.ok !== true) {
    return Object.freeze({ ok: false, verifiedPhaseA: false, authoritative: false, reason: read.reason || 'ACK_UNREADABLE' });
  }
  if (!read.opened || read.opened.isFile !== true || read.opened.uid !== 0
    || (read.opened.mode & 0o022) !== 0 || read.opened.dev !== st.dev || read.opened.ino !== st.ino) {
    return Object.freeze({ ok: false, verifiedPhaseA: false, authoritative: false, reason: 'ACK_ORIGIN_REJECTED' });
  }
  let parsed;
  try { parsed = JSON.parse(read.text); } catch {
    return Object.freeze({ ok: false, verifiedPhaseA: false, authoritative: false, reason: 'ACK_MALFORMED' });
  }
  if (!parsed || parsed.origin !== PROTECTED_ACK_ORIGIN || parsed.authoritative !== true) {
    return Object.freeze({ ok: false, verifiedPhaseA: false, authoritative: false, reason: 'ACK_ORIGIN_REJECTED' });
  }
  if (parsed.attemptId !== attemptId || parsed.dossierSha256 !== dossierSha256) {
    return Object.freeze({ ok: false, verifiedPhaseA: false, authoritative: false, reason: 'ACK_BINDING_MISMATCH' });
  }
  consumedProtectedAcks.add(reuseKey);
  return Object.freeze({
    ok: true,
    verifiedPhaseA: true,
    authoritative: true,
    attemptId,
    dossierSha256,
    reason: 'PROTECTED_OWNER_ACK',
  });
}

const consumedFixtureAcks = new Set();

export function readFixtureOwnerAcknowledgement(fixtureAckRoot, attemptId, dossierSha256) {
  if (typeof fixtureAckRoot !== 'string' || fixtureAckRoot.length === 0) {
    return Object.freeze({ ok: false, verifiedPhaseA: false, authoritative: false, reason: 'FIXTURE_ACK_ROOT_REQUIRED' });
  }
  const root = pathResolve(fixtureAckRoot);
  if (root !== fixtureAckRoot && pathResolve(root) !== pathResolve(fixtureAckRoot)) {
    // still allow if resolve-equivalent
  }
  if (root === PROTECTED_ACK_ROOT || root.startsWith('/etc/titangold/')) {
    return Object.freeze({ ok: false, verifiedPhaseA: false, authoritative: false, reason: 'FIXTURE_ACK_PRODUCTION_ROOT_FORBIDDEN' });
  }
  if (!isSha256Hex(dossierSha256) || !safeAttemptDir(attemptId)) {
    return Object.freeze({ ok: false, verifiedPhaseA: false, authoritative: false, reason: 'ACK_BINDING_REQUIRED' });
  }
  const ackPath = protectedPath(root, attemptId, 'acknowledgement.json');
  if (!ackPath) {
    return Object.freeze({ ok: false, verifiedPhaseA: false, authoritative: false, reason: 'ACK_BINDING_REQUIRED' });
  }
  const reuseKey = `fixture:${root}:${attemptId}:${dossierSha256}`;
  if (consumedFixtureAcks.has(reuseKey)) {
    return Object.freeze({ ok: false, verifiedPhaseA: false, authoritative: false, reason: 'STALE_ACK_REUSE' });
  }
  let st;
  try { st = lstatSync(ackPath); } catch {
    return Object.freeze({ ok: false, verifiedPhaseA: false, authoritative: false, reason: 'ACK_ABSENT' });
  }
  if (st.isSymbolicLink() || !st.isFile() || (st.mode & 0o022) !== 0) {
    return Object.freeze({ ok: false, verifiedPhaseA: false, authoritative: false, reason: 'ACK_ORIGIN_REJECTED' });
  }
  const read = readBoundedNoFollow(ackPath, 4096);
  if (read.ok !== true) {
    return Object.freeze({ ok: false, verifiedPhaseA: false, authoritative: false, reason: read.reason || 'ACK_UNREADABLE' });
  }
  let parsed;
  try { parsed = JSON.parse(read.text); } catch {
    return Object.freeze({ ok: false, verifiedPhaseA: false, authoritative: false, reason: 'ACK_MALFORMED' });
  }
  if (!parsed || parsed.origin !== PROTECTED_ACK_ORIGIN || parsed.authoritative !== true) {
    return Object.freeze({ ok: false, verifiedPhaseA: false, authoritative: false, reason: 'ACK_ORIGIN_REJECTED' });
  }
  if (parsed.attemptId !== attemptId || parsed.dossierSha256 !== dossierSha256) {
    return Object.freeze({ ok: false, verifiedPhaseA: false, authoritative: false, reason: 'ACK_BINDING_MISMATCH' });
  }
  consumedFixtureAcks.add(reuseKey);
  return Object.freeze({
    ok: true,
    verifiedPhaseA: false,
    authoritative: false,
    attemptId,
    dossierSha256,
    reason: 'FIXTURE_OWNER_ACK',
    authenticLiveAcceptance: false,
    grantsAuthority: false,
  });
}

export function readOwnerObservationAcknowledgement(attemptId, dossierSha256, transferRoot = OBSERVATION_TRANSFER_ROOT) {
  const worker = protectedPath(transferRoot, attemptId, 'acknowledgement.json');
  if (!worker || !existsSync(worker)) {
    return readProtectedOwnerAcknowledgement(attemptId, dossierSha256);
  }
  return Object.freeze({
    ok: false,
    verifiedPhaseA: false,
    authoritative: false,
    reason: 'WORKER_ACK_NOT_OWNER_CONFIRMATION',
  });
}

export async function awaitConnectedPhaseA(input = {}) {
  const nowMs = Number.isSafeInteger(input.nowMs) ? input.nowMs : Date.now();
  const expMs = Number.isSafeInteger(input.expMs) ? input.expMs : null;
  if (expMs != null && !(nowMs < expMs)) {
    return Object.freeze({
      ok: false, staged: false, verifiedPhaseA: false, acknowledgementAccepted: false, reason: 'HANDOFF_EXPIRED',
      authenticLiveAcceptance: false, grantsAuthority: false,
    });
  }
  const boundary = await import('./authorityControlledOperationalDispatchBoundary.js');
  const peeked = boundary.peekPrivateRoleObservationReceipt(input.receipt);
  if (!peeked) {
    return Object.freeze({
      ok: false, staged: false, verifiedPhaseA: false, acknowledgementAccepted: false, reason: 'PRIVATE_RECEIPT_REQUIRED',
      authenticLiveAcceptance: false, grantsAuthority: false,
    });
  }
  const windows = deriveConnectedHandoffWindows(expMs, nowMs);
  if (!windows.ok) {
    return Object.freeze({
      ok: false, staged: false, verifiedPhaseA: false, acknowledgementAccepted: false, reason: windows.reason,
      authenticLiveAcceptance: false, grantsAuthority: false,
    });
  }
  const observedBinding = {
    attemptId: peeked.attemptId,
    scenarioId: peeked.scenarioId,
    operationPlanSha256: peeked.operationPlanSha256,
    sessionRefCommitment: peeked.sessionRefCommitment,
  };
  const staged = await stagePhaseAObservationDossier({
    receipt: input.receipt,
    binding: peeked,
    transferRoot: typeof input.transferRoot === 'string' ? input.transferRoot : offlineOwnerRoot('TECP_B6_TRANSFER_ROOT'),
    expMs,
    nowMs,
  });
  if (!staged || staged.staged !== true) {
    return Object.freeze({
      ok: false, staged: false, verifiedPhaseA: false, acknowledgementAccepted: false,
      reason: staged && staged.reason ? staged.reason : 'DOSSIER_NOT_STAGED',
      authenticLiveAcceptance: false, grantsAuthority: false,
    });
  }
  if (expMs != null && !(Date.now() < expMs)) {
    return Object.freeze({
      ok: false, staged: true, verifiedPhaseA: false, acknowledgementAccepted: false, reason: 'HANDOFF_EXPIRED',
      token: staged.token, dossierSha256: staged.dossierSha256, attemptId: staged.attemptId,
      authenticLiveAcceptance: false, grantsAuthority: false,
    });
  }
  let observationDeadline = windows.observationDeadlineMs;
  if (Number.isSafeInteger(input.timeoutMs) && input.timeoutMs >= 0) {
    observationDeadline = Math.min(observationDeadline, Date.now() + input.timeoutMs);
  }
  const pollAck = () => {
    const protectedAck = readProtectedOwnerAcknowledgement(staged.attemptId, staged.dossierSha256);
    if (protectedAck.ok === true && protectedAck.verifiedPhaseA === true) {
      return { accepted: true, verified: true, reason: 'PROTECTED_OWNER_ACK', terminal: true };
    }
    const offlineAckRoot = offlineOwnerRoot('TECP_B6_ACK_ROOT');
    if ((typeof input.fixtureAckRoot === 'string' && input.fixtureAckRoot.length > 0) || offlineAckRoot) {
      const ackRoot = (typeof input.fixtureAckRoot === 'string' && input.fixtureAckRoot.length > 0)
        ? input.fixtureAckRoot
        : offlineAckRoot;
      const fixtureAck = readFixtureOwnerAcknowledgement(
        ackRoot,
        staged.attemptId,
        staged.dossierSha256,
      );
      if (fixtureAck.ok === true && fixtureAck.reason === 'FIXTURE_OWNER_ACK') {
        return { accepted: true, verified: false, reason: 'FIXTURE_OWNER_ACK', terminal: true };
      }
      if (fixtureAck.reason === 'STALE_ACK_REUSE') {
        return { accepted: false, verified: false, reason: 'STALE_ACK_REUSE', terminal: true };
      }
      // Practical separate-process rehearsal: do not fall through to in-process auto-seam.
      return { accepted: false, verified: false, reason: fixtureAck.reason || 'ACK_ABSENT', terminal: false };
    }
    if (nonAuthenticAckSeams.has(input.nonAuthenticAckSeam)) {
      const seam = nonAuthenticAckSeams.get(input.nonAuthenticAckSeam);
      if (seam.used === true) return { accepted: false, verified: false, reason: 'STALE_ACK_REUSE', terminal: true };
      if (seam.deliverAt == null) seam.deliverAt = Date.now() + seam.deliverAfterMs;
      if (Date.now() >= seam.deliverAt) {
        if (seam.readDelayMs > 0) {
          const readyAt = Date.now() + seam.readDelayMs;
          while (Date.now() < readyAt) { /* the non-authentic read finishes before acceptance is decided */ }
        }
        seam.used = true;
        seam.attemptId = staged.attemptId;
        seam.dossierSha256 = staged.dossierSha256;
        return { accepted: true, verified: false, reason: 'NON_AUTHENTIC_SEQUENCING_ACK', terminal: true };
      }
    }
    return { accepted: false, verified: false, reason: protectedAck.reason || 'ACK_ABSENT', terminal: false };
  };
  const observationOpen = () => Date.now() < observationDeadline && Date.now() < expMs;
  let polled = { accepted: false, verified: false, reason: 'ACK_ABSENT', terminal: false };
  while (observationOpen()) {
    const candidate = pollAck();
    if (candidate.accepted === true) {
      if (!observationOpen()) {
        polled = { accepted: false, verified: false, reason: 'ACK_AFTER_DEADLINE', terminal: true };
        break;
      }
      polled = candidate;
      break;
    }
    if (candidate.terminal === true) {
      polled = candidate;
      break;
    }
    const remaining = Math.min(observationDeadline, expMs) - Date.now();
    if (!(remaining > 0)) break;
    await new Promise((resolve) => { setTimeout(resolve, Math.min(10, remaining)); });
  }
  if (polled.accepted !== true && polled.terminal !== true) {
    const late = pollAck();
    if (late.accepted === true) {
      polled = { accepted: false, verified: false, reason: 'ACK_AFTER_DEADLINE', terminal: true };
    } else if (!observationOpen()) {
      polled = { accepted: false, verified: false, reason: 'ACK_TIMEOUT', terminal: true };
    }
  }
  const acknowledgementAccepted = polled.accepted === true;
  const verifiedPhaseA = acknowledgementAccepted && polled.verified === true;
  const reason = acknowledgementAccepted
    ? polled.reason
    : (polled.reason === 'STALE_ACK_REUSE' || polled.reason === 'ACK_AFTER_DEADLINE'
      ? polled.reason
      : (Date.now() >= observationDeadline || Date.now() >= expMs ? 'ACK_TIMEOUT' : polled.reason));
  const acknowledgedAt = acknowledgementAccepted ? Date.now() : null;
  handoffByToken.set(staged.token, {
    attemptId: observedBinding.attemptId,
    scenarioId: observedBinding.scenarioId,
    operationPlanSha256: observedBinding.operationPlanSha256,
    sessionRefCommitment: observedBinding.sessionRefCommitment,
    dossierSha256: staged.dossierSha256,
    acknowledgementAccepted,
    verifiedPhaseA,
    authoritative: verifiedPhaseA === true,
    ackAt: acknowledgedAt,
    expMs,
    phaseBDeadlineMs: windows.phaseBDeadlineMs,
  });
  return Object.freeze({
    ok: acknowledgementAccepted,
    staged: true,
    acknowledgementAccepted,
    verifiedPhaseA,
    authoritative: verifiedPhaseA === true,
    reason,
    token: staged.token,
    dossierSha256: staged.dossierSha256,
    attemptId: observedBinding.attemptId,
    scenarioId: observedBinding.scenarioId,
    operationPlanSha256: observedBinding.operationPlanSha256,
    sessionRefCommitment: observedBinding.sessionRefCommitment,
    acknowledgedAt,
    observationDeadlineMs: observationDeadline,
    transferDir: staged.transferDir,
    authenticLiveAcceptance: false,
    grantsAuthority: false,
  });
}

export function completePhaseBIntake(input = {}) {
  if (!input || input.liveExecuted != null || input.sqlProven != null || input.scenarioVerified != null
    || input.phaseABeforeCleanup != null || input.material != null || input.acknowledgement != null) {
    return downgradePhaseB('CALLER_SHAPED_PHASE_B_REJECTED');
  }
  return downgradePhaseB('USE_COMPLETE_CONNECTED_PHASE_B');
}


const PROTECTED_LIFECYCLE_ROOT = '/etc/titangold/s2-b6/lifecycle-evidence';
const PROTECTED_LIFECYCLE_VERIFICATION_ROOT = '/etc/titangold/s2-b6/lifecycle-verification';
export const PROTECTED_OWNER_LIFECYCLE_ORIGIN = 'S2_B6_PROTECTED_OWNER_LIFECYCLE_VERIFICATION_V1';

function lifecycleRecordAccepted(record, attemptId, sessionRefCommitment, operationPlanSha256, expected) {
  if (!record || typeof record !== 'object') return 'OWNER_LIFECYCLE_VERIFICATION_REQUIRED';
  if (!expected || typeof expected !== 'object') return 'LIFECYCLE_BINDING_REQUIRED';
  if (record.origin !== PROTECTED_OWNER_LIFECYCLE_ORIGIN) return 'LIFECYCLE_ORIGIN_REJECTED';
  if (record.attemptId !== attemptId) return 'PHASE_B_ATTEMPT_MISMATCH';
  if (record.sessionRefCommitment !== sessionRefCommitment) return 'SESSION_BINDING_MISMATCH';
  if (record.operationPlanSha256 !== operationPlanSha256) return 'PLAN_BINDING_MISMATCH';
  if (typeof record.runId !== 'string' || record.runId.length < 8) return 'EXECUTION_IDENTITY_MISMATCH';
  if (record.scenarioId !== expected.scenarioId) return 'SCENARIO_BINDING_MISMATCH';
  if (!isSha256Hex(record.dossierSha256) || record.dossierSha256 !== expected.dossierSha256) return 'DOSSIER_BINDING_MISMATCH';
  if (record.acknowledgementBound !== true || !isSha256Hex(record.acknowledgementSha256)) return 'ACK_BINDING_MISMATCH';
  if (!isSha256Hex(record.clusterIdentitySha256)) return 'CLUSTER_IDENTITY_MISMATCH';
  if (!Number.isSafeInteger(record.phaseBDeadlineMs) || record.phaseBDeadlineMs !== expected.phaseBDeadlineMs) {
    return 'DEADLINE_BINDING_MISMATCH';
  }
  if (!Number.isSafeInteger(record.observationDeadlineMs)
    || record.observationDeadlineMs !== record.phaseBDeadlineMs - HANDOFF_RESERVE_MS) {
    return 'DEADLINE_BINDING_MISMATCH';
  }
  if (!(Date.now() < record.phaseBDeadlineMs)) return 'PHASE_B_DEADLINE_EXPIRED';
  if (record.clientEndIndependentlyObserved !== true || record.stopVerified !== true || record.cleanupVerified !== true) {
    return 'CLEANUP_EVIDENCE_INCOMPLETE';
  }
  if (record.phaseAObserved !== true) return 'PHASE_A_DATABASE_OBSERVATION_REQUIRED';
  return null;
}

export function readProtectedOwnerLifecycleVerification(attemptId, sessionRefCommitment, operationPlanSha256, fixtureRoot = null, expected = null) {
  if (!safeAttemptDir(attemptId) || !isSha256Hex(sessionRefCommitment) || !isSha256Hex(operationPlanSha256)) {
    return Object.freeze({ ok: false, reason: 'LIFECYCLE_BINDING_REQUIRED' });
  }
  if (!expected || typeof expected.scenarioId !== 'string' || !isSha256Hex(expected.dossierSha256)
    || !Number.isSafeInteger(expected.phaseBDeadlineMs)) {
    return Object.freeze({ ok: false, reason: 'LIFECYCLE_BINDING_REQUIRED' });
  }
  const production = fixtureRoot == null;
  const root = production ? PROTECTED_LIFECYCLE_VERIFICATION_ROOT : pathResolve(fixtureRoot);
  if (!production && (root === PROTECTED_LIFECYCLE_ROOT || root === PROTECTED_LIFECYCLE_VERIFICATION_ROOT || root.startsWith('/etc/titangold/'))) {
    return Object.freeze({ ok: false, reason: 'FIXTURE_LIFECYCLE_PRODUCTION_ROOT_FORBIDDEN' });
  }
  const path = `${root}/${attemptId}/lifecycle-verification.json`;
  let st;
  try { st = lstatSync(path); } catch { return Object.freeze({ ok: false, reason: 'OWNER_LIFECYCLE_VERIFICATION_ABSENT' }); }
  if (!st.isFile() || st.isSymbolicLink()) return Object.freeze({ ok: false, reason: 'LIFECYCLE_ORIGIN_REJECTED' });
  if (production && (st.uid !== 0 || (st.mode & 0o022) !== 0)) return Object.freeze({ ok: false, reason: 'LIFECYCLE_ORIGIN_REJECTED' });
  const read = readBoundedNoFollow(path, 8192);
  if (read.ok !== true) return Object.freeze({ ok: false, reason: 'OWNER_LIFECYCLE_VERIFICATION_ABSENT' });
  let parsed;
  try { parsed = JSON.parse(read.text); } catch { return Object.freeze({ ok: false, reason: 'LIFECYCLE_RECORD_MALFORMED' }); }
  const rejected = lifecycleRecordAccepted(parsed, attemptId, sessionRefCommitment, operationPlanSha256, expected);
  if (rejected) return Object.freeze({ ok: false, reason: rejected });
  return Object.freeze({ ok: true, reason: 'OWNER_LIFECYCLE_VERIFIED', record: parsed });
}

async function awaitOwnerLifecycleVerification(attemptId, sessionRefCommitment, operationPlanSha256, phaseBDeadline, fixtureRoot, expected) {
  while (Date.now() < phaseBDeadline) {
    const read = readProtectedOwnerLifecycleVerification(attemptId, sessionRefCommitment, operationPlanSha256, fixtureRoot, expected);
    if (read.ok === true) return read;
    if (read.reason !== 'OWNER_LIFECYCLE_VERIFICATION_ABSENT') return read;
    await new Promise((resolve) => { setTimeout(resolve, 10); });
  }
  return Object.freeze({ ok: false, reason: 'OWNER_LIFECYCLE_VERIFICATION_TIMEOUT' });
}

export async function completeConnectedPhaseB(input = {}) {
  if (!input || input.liveExecuted != null || input.sqlProven != null || input.scenarioVerified != null
    || input.material != null || input.phaseABeforeCleanup != null) {
    return downgradePhaseB('CALLER_SHAPED_PHASE_B_REJECTED');
  }
  const lifecycle = consumePrivateLifecycleReceipt(input.lifecycleReceipt);
  if (!lifecycle || lifecycle.ok !== true) return downgradePhaseB('TERMINAL_LIFECYCLE_UNVERIFIED');
  const state = handoffByToken.get(input.observationToken);
  if (!state || state.acknowledgementAccepted !== true || state.ackAt == null) {
    return downgradePhaseB('PHASE_A_ACK_REQUIRED');
  }
  if (state.attemptId !== lifecycle.attemptId) return downgradePhaseB('PHASE_B_ATTEMPT_MISMATCH');
  const boundary = await import('./authorityControlledOperationalDispatchBoundary.js');
  const held = boundary.readConsumedPrivateRoleObservation(input.observationToken);
  if (!held || held.attemptId !== state.attemptId || held.attemptId !== lifecycle.attemptId) {
    return downgradePhaseB('PRIVATE_OBSERVATION_BINDING_REQUIRED');
  }
  if (held.scenarioId !== state.scenarioId) return downgradePhaseB('SCENARIO_BINDING_MISMATCH');
  if (held.operationPlanSha256 !== state.operationPlanSha256 || held.operationPlanSha256 !== lifecycle.operationPlanSha256) {
    return downgradePhaseB('PLAN_BINDING_MISMATCH');
  }
  if (!sessionCommitmentMatches(lifecycle.sessionRef, held.sessionRefCommitment)
    || held.sessionRefCommitment !== state.sessionRefCommitment) {
    return downgradePhaseB('SESSION_BINDING_MISMATCH');
  }
  const transferRootForDossier = typeof input.transferRoot === 'string'
    ? input.transferRoot
    : (offlineOwnerRoot('TECP_B6_TRANSFER_ROOT') || OBSERVATION_TRANSFER_ROOT);
  const dossierPath = protectedPath(transferRootForDossier, state.attemptId, 'dossier.json');
  const dossierRead = dossierPath ? readBoundedNoFollow(dossierPath, 65536) : { ok: false };
  if (dossierRead.ok !== true) return downgradePhaseB('ACK_BINDING_MISMATCH');
  const dossierCanonical = dossierRead.text.endsWith('\n') ? dossierRead.text.slice(0, -1) : dossierRead.text;
  if (sha256Utf8(dossierCanonical) !== state.dossierSha256) return downgradePhaseB('ACK_BINDING_MISMATCH');
  const storedDeadline = state.phaseBDeadlineMs;
  const suppliedDeadline = Number.isSafeInteger(input.expMs) ? input.expMs : storedDeadline;
  const phaseBDeadline = Math.min(storedDeadline, suppliedDeadline);
  if (!Number.isSafeInteger(phaseBDeadline) || !(Date.now() < phaseBDeadline)) {
    return downgradePhaseB('PHASE_B_DEADLINE_EXPIRED');
  }
  const offlineLifecycleRoot = offlineOwnerRoot('TECP_B6_LIFECYCLE_VERIFICATION_ROOT');
  const fixtureLifecycleRoot = typeof input.fixtureLifecycleRoot === 'string' && input.fixtureLifecycleRoot.length > 0
    ? input.fixtureLifecycleRoot
    : offlineLifecycleRoot;
  if (fixtureLifecycleRoot && !offlineLifecycleRoot && !nonAuthenticFixtureKeys.has(input.fixtureSignatureSeam)) {
    return downgradePhaseB('CALLER_FIXTURE_ROOT_FORBIDDEN');
  }
  if (fixtureLifecycleRoot && offlineLifecycleRoot && fixtureLifecycleRoot !== offlineLifecycleRoot
    && !nonAuthenticFixtureKeys.has(input.fixtureSignatureSeam)) {
    return downgradePhaseB('CALLER_FIXTURE_ROOT_FORBIDDEN');
  }
  const ownerLife = await awaitOwnerLifecycleVerification(
    state.attemptId,
    held.sessionRefCommitment,
    state.operationPlanSha256,
    phaseBDeadline,
    fixtureLifecycleRoot,
    {
      scenarioId: held.scenarioId,
      dossierSha256: state.dossierSha256,
      phaseBDeadlineMs: phaseBDeadline,
    },
  );
  if (!ownerLife.ok) return downgradePhaseB(ownerLife.reason || 'OWNER_LIFECYCLE_VERIFICATION_REQUIRED');
  const observedLifecycle = held.roleObservations
    && typeof held.roleObservations.lifecycleTerminalReason === 'string'
    && held.roleObservations.lifecycleTerminalReason.length > 0
    ? held.roleObservations.lifecycleTerminalReason
    : 'CONNECTED_LIFECYCLE_OBSERVED';
  const attested = produceOwnedDomainScenarioAttestation({
    scenarioId: held.scenarioId,
    ownedPrivateObservationToken: input.observationToken,
    canonicalMainSha: B6_APPROVED_CANONICAL_MAIN_SHA,
    rule02Blob: B6_APPROVED_RULE02_BLOB,
    rule02Digest: B6_APPROVED_RULE02_SHA256,
    governanceRevision: B6_APPROVED_GOVERNANCE_REVISION,
    lifecycleTerminalReason: observedLifecycle,
  });
  if (!attested || attested.ok !== true || !attested.record) {
    return Object.freeze({
      ...downgradePhaseB(attested && attested.decision ? attested.decision : 'CANONICAL_BODY_DENIED'),
      reasons: attested && attested.reasons ? attested.reasons : undefined,
    });
  }
  const canonical = canonicalSealBody(attested.record);
  if (sha256Utf8(canonical) !== attested.record.contentSha256) return downgradePhaseB('MODIFIED_DOSSIER');
  const transferRoot = typeof input.transferRoot === 'string'
    ? input.transferRoot
    : (offlineOwnerRoot('TECP_B6_TRANSFER_ROOT') || OBSERVATION_TRANSFER_ROOT);
  const signingPath = protectedPath(transferRoot, attested.record.attemptId, 'signing-body.json');
  if (!signingPath) return downgradePhaseB('SIGNING_BODY_PATH_REJECTED');
  if (!(Date.now() < phaseBDeadline)) return downgradePhaseB('PHASE_B_DEADLINE_EXPIRED');
  writeFileSync(signingPath, canonical, { mode: 0o640 });
  // Transfer attempt directory carries dossier and signing-body only.
  // Lifecycle witness filenames are not Runtime transfer products.
  // Protected lifecycle evidence is produced later by the Owner workflow from independent observation.
  // The private lifecycle receipt remains an in-process Runtime latch and is not exported here.
  // B1 shared activation: signing clock opens only via protected Owner activation record.
  // mtime is never authoritative; Runtime must not mint a substitute openAt on the authentic path.
  const offlineActivationRoot = offlineOwnerRoot('TECP_B6_ACTIVATION_ROOT');
  const fixtureActivationRequested = (typeof input.fixtureSignatureActivationRoot === 'string'
    && input.fixtureSignatureActivationRoot.length > 0) || offlineActivationRoot != null;
  const activationRoot = (typeof input.fixtureSignatureActivationRoot === 'string'
    && input.fixtureSignatureActivationRoot.length > 0)
    ? input.fixtureSignatureActivationRoot
    : offlineActivationRoot;
  const nonAuthenticFixtureSeam = nonAuthenticFixtureKeys.has(input.fixtureSignatureSeam);
  const harnessInvocation = isB6HarnessInvocationContext(input.harnessCtx);
  if (typeof input.afterUnsignedBody === 'function' && nonAuthenticFixtureSeam) {
    input.afterUnsignedBody({
      canonicalBody: canonical,
      contentSha256: attested.record.contentSha256,
      attemptId: attested.record.attemptId,
      signingPath,
      phaseBDeadlineMs: phaseBDeadline,
    });
  }
  let activation = null;
  if (fixtureActivationRequested) {
    while (Date.now() < phaseBDeadline) {
      activation = readFixtureOwnerSignatureActivation(
        activationRoot,
        attested.record.attemptId,
        attested.record.contentSha256,
        phaseBDeadline,
      );
      if (activation.ok === true) break;
      if (activation.reason !== 'ACTIVATION_ABSENT') break;
      await new Promise((resolve) => { setTimeout(resolve, 10); });
    }
  } else if (nonAuthenticFixtureSeam) {
    // Non-authoritative harness/fixture seam only — never a production openAt substitute.
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const root = mkdtempSync(`${tmpdir()}/b6-fixture-sig-act-`);
    const record = buildFixtureActivationRecord(
      attested.record.attemptId,
      attested.record.contentSha256,
      phaseBDeadline,
      input.signatureWindowMs,
    );
    writeFixtureOwnerSignatureActivation(root, record);
    activation = readFixtureOwnerSignatureActivation(
      root,
      attested.record.attemptId,
      attested.record.contentSha256,
      phaseBDeadline,
    );
  } else {
    while (Date.now() < phaseBDeadline) {
      activation = readProtectedOwnerSignatureActivation(
        attested.record.attemptId,
        attested.record.contentSha256,
        phaseBDeadline,
      );
      if (activation.ok === true) break;
      if (activation.reason !== 'ACTIVATION_ABSENT') break;
      await new Promise((resolve) => { setTimeout(resolve, 10); });
    }
  }
  if (!activation || activation.ok !== true) {
    return Object.freeze({
      ...downgradePhaseB('PROTECTED_OWNER_SIGNATURE_ACTIVATION_REQUIRED'),
      reasons: Object.freeze([activation && activation.reason ? activation.reason : 'ACTIVATION_ABSENT']),
      contentSha256: attested.record.contentSha256,
    });
  }
  const signatureOpenAtMs = activation.signatureOpenAtMs;
  const signatureWindowMs = activation.signatureWindowMs;
  const signatureDeadlineMs = activation.sharedSignatureDeadlineMs;
  const signatureOpenAt = signatureOpenAtMs;
  const outbox = typeof input.outboxRoot === 'string'
    ? input.outboxRoot
    : (offlineOwnerRoot('TECP_B6_OUTBOX_ROOT') || ATTESTATION_OUTBOX_ROOT);
  const sigPath = `${outbox}/${attested.record.attemptId}.signature`;
  const expectedSig = pathResolve(sigPath);
  if (expectedSig !== sigPath || !safeAttemptDir(attested.record.attemptId)) {
    return downgradePhaseB('SIGNATURE_PATH_REJECTED');
  }
  const signatureDeadline = signatureDeadlineMs;
  let parsed = null;
  let signatureFailure = 'DOWNGRADE_MISSING_SIGNATURE';
  const signatureStillOpen = () => Date.now() < signatureDeadline && Date.now() < phaseBDeadline;
  while (signatureStillOpen()) {
    let st;
    try { st = lstatSync(sigPath); } catch { st = null; }
    if (st && st.isSymbolicLink()) {
      signatureFailure = 'DOWNGRADE_MALFORMED_SIGNATURE';
      break;
    }
    if (st && st.isFile()) {
      const read = readBoundedNoFollow(sigPath, 8192);
      if (read.ok !== true) {
        signatureFailure = 'DOWNGRADE_MALFORMED_SIGNATURE';
      } else {
        try { parsed = JSON.parse(read.text); } catch { parsed = null; }
        if (parsed && parsed.attemptId === attested.record.attemptId && typeof parsed.signature === 'string' && typeof parsed.signerKid === 'string') {
          if (!signatureStillOpen()) {
            signatureFailure = 'DOWNGRADE_SIGNATURE_AFTER_DEADLINE';
            parsed = null;
            break;
          }
          signatureFailure = null;
          break;
        }
        signatureFailure = parsed ? 'WRONG_ATTEMPT_SIGNATURE' : 'DOWNGRADE_MALFORMED_SIGNATURE';
      }
    }
    if (Date.now() >= signatureDeadline || Date.now() >= phaseBDeadline) break;
    await new Promise((resolve) => { setTimeout(resolve, 10); });
  }
  if (signatureFailure === 'DOWNGRADE_MISSING_SIGNATURE' && !signatureStillOpen()) {
    let lateStat = null;
    try { lateStat = lstatSync(sigPath); } catch { lateStat = null; }
    if (lateStat && lateStat.isFile() && !lateStat.isSymbolicLink()) {
      signatureFailure = 'DOWNGRADE_SIGNATURE_AFTER_DEADLINE';
    }
  }
  if (signatureFailure) {
    return Object.freeze({
      ...downgradePhaseB(signatureFailure),
      record: signatureFailure === 'DOWNGRADE_MISSING_SIGNATURE' ? attested.record : attested.record,
      contentSha256: attested.record.contentSha256,
    });
  }
  const current = readFileSync(signingPath, 'utf8');
  if (current !== canonical || sha256Utf8(current) !== attested.record.contentSha256) {
    return Object.freeze({ ...downgradePhaseB('MODIFIED_DOSSIER'), record: null });
  }
  const signed = Object.freeze({
    ...attested.record,
    signature: parsed.signature,
    signatureAlgorithm: 'ed25519',
    signerKid: parsed.signerKid,
    authenticLiveAcceptance: false,
    grantsAuthority: false,
  });
  const trust = readFixedScenarioAttestation();
  if (parsed.signerKid === (trust && trust.kid)) {
    const verifier = await import('../scripts/s2Tier3OwnerCapabilityVerifier.js');
    const execution = classifyPrivatelyObservedExecution(held, {
      provenanceGenuine: verifier.isGenuineConsumedB6Provenance(input.provenance) === true,
      lifecycleVerified: lifecycle.ok === true,
      authoritativePhaseA: state.verifiedPhaseA === true,
      bindingsVerified: true,
      fixture: false,
    });
    const verified = verifyScenarioEvidence(signed);
    const installedVerified = verified.scenarioVerified === true && verified.ok === true;
    if (!signatureStillOpen()) {
      return Object.freeze({
        ...downgradePhaseB('DOWNGRADE_SIGNATURE_AFTER_DEADLINE'),
        record: null,
        contentSha256: attested.record.contentSha256,
      });
    }
    const acceptedRecord = verified.record || signed;
    rememberPrivateRoleExecution(acceptedRecord, {
      attemptId: state.attemptId,
      sessionRefCommitment: state.sessionRefCommitment,
      operationPlanSha256: state.operationPlanSha256,
      scenarioId: state.scenarioId,
      authoritativePhaseA: state.verifiedPhaseA === true,
      bindingsVerified: true,
      lifecycleVerified: lifecycle.ok === true,
      fixture: false,
    });
    return Object.freeze({
      ok: verified.ok === true,
      downgraded: verified.scenarioVerified !== true,
      scenarioVerified: verified.scenarioVerified === true,
      cryptoVerified: verified.ok === true,
      liveExecuted: installedVerified && execution.liveExecuted === true,
      sqlProven: installedVerified && execution.sqlProven === true,
      verifiedPhaseA: state.verifiedPhaseA === true,
      bindingsVerified: true,
      reason: verified.ok === true ? 'SIGNED_RECORD_VERIFIED' : (verified.decision || 'DOWNGRADE_SIGNATURE_REJECTED'),
      record: verified.record || null,
      contentSha256: attested.record.contentSha256,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    });
  }
  const offlinePubkeyPath = offlineOwnerRoot('TECP_B6_FIXTURE_PUBKEY');
  if (parsed.signerKid === FIXTURE_CRYPTO_KID && (nonAuthenticFixtureKeys.has(input.fixtureSignatureSeam) || offlinePubkeyPath)) {
    const key = nonAuthenticFixtureKeys.has(input.fixtureSignatureSeam)
      ? nonAuthenticFixtureKeys.get(input.fixtureSignatureSeam)
      : createPublicKey(readFileSync(offlinePubkeyPath, 'utf8'));
    let cryptoOk = false;
    try {
      cryptoOk = cryptoVerify(null, Buffer.from(canonical, 'utf8'), key, Buffer.from(parsed.signature, 'base64')) === true;
    } catch {
      cryptoOk = false;
    }
    if (cryptoOk !== true) return Object.freeze({ ...downgradePhaseB('DOWNGRADE_SIGNATURE_REJECTED'), record: null });
    const retained = verifyScenarioEvidence(signed);
    if (!signatureStillOpen()) {
      return Object.freeze({
        ...downgradePhaseB('DOWNGRADE_SIGNATURE_AFTER_DEADLINE'),
        record: null,
        contentSha256: attested.record.contentSha256,
      });
    }
    rememberPrivateRoleExecution(retained.ok === true ? retained.record : signed, {
      attemptId: state.attemptId,
      sessionRefCommitment: state.sessionRefCommitment,
      operationPlanSha256: state.operationPlanSha256,
      scenarioId: state.scenarioId,
      authoritativePhaseA: false,
      bindingsVerified: true,
      lifecycleVerified: lifecycle.ok === true,
      fixture: true,
    });
    return Object.freeze({
      ok: retained.ok === true,
      downgraded: true,
      scenarioVerified: false,
      cryptoVerified: true,
      liveExecuted: false,
      sqlProven: false,
      verifiedPhaseA: false,
      bindingsVerified: false,
      reason: 'NON_AUTHENTIC_SIGNATURE_VERIFIED',
      record: retained.ok === true ? retained.record : signed,
      contentSha256: attested.record.contentSha256,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    });
  }
  if (parsed.signerKid === FIXTURE_CRYPTO_KID && nonAuthenticFixtureKeys.has(input.fixtureSignatureSeam)) {
    const key = nonAuthenticFixtureKeys.get(input.fixtureSignatureSeam);
    let cryptoOk = false;
    try {
      cryptoOk = cryptoVerify(null, Buffer.from(canonical, 'utf8'), key, Buffer.from(parsed.signature, 'base64')) === true;
    } catch {
      cryptoOk = false;
    }
    if (cryptoOk !== true) return Object.freeze({ ...downgradePhaseB('DOWNGRADE_SIGNATURE_REJECTED'), record: null });
    const retained = verifyScenarioEvidence(signed);
    if (typeof input.afterCryptographicVerification === 'function') {
      await input.afterCryptographicVerification();
    }
    if (!signatureStillOpen()) {
      return Object.freeze({
        ...downgradePhaseB('DOWNGRADE_SIGNATURE_AFTER_DEADLINE'),
        record: null,
        contentSha256: attested.record.contentSha256,
      });
    }
    rememberPrivateRoleExecution(retained.ok === true ? retained.record : signed, {
      attemptId: state.attemptId,
      sessionRefCommitment: state.sessionRefCommitment,
      operationPlanSha256: state.operationPlanSha256,
      scenarioId: state.scenarioId,
      authoritativePhaseA: false,
      bindingsVerified: true,
      lifecycleVerified: lifecycle.ok === true,
      fixture: true,
    });
    const fixtureExecution = classifyPrivatelyObservedExecution(held, {
      provenanceGenuine: false,
      lifecycleVerified: lifecycle.ok === true,
      fixture: true,
    });
    return Object.freeze({
      ok: retained.ok === true,
      downgraded: true,
      scenarioVerified: false,
      cryptoVerified: true,
      liveExecuted: fixtureExecution.liveExecuted === true,
      sqlProven: fixtureExecution.sqlProven === true,
      verifiedPhaseA: false,
      bindingsVerified: false,
      reason: 'NON_AUTHENTIC_SIGNATURE_VERIFIED',
      record: retained.ok === true ? retained.record : signed,
      contentSha256: attested.record.contentSha256,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    });
  }
  return Object.freeze({ ...downgradePhaseB('DOWNGRADE_SIGNATURE_REJECTED'), record: null });
}

async function executeConnectedRoleOnSeam(input) {
  const role = input.role;
  const plan = input.plan;
  const request = input.request && typeof input.request === 'object' ? input.request : {};
  const sessionMod = await import('./b6AuthorizedLabSession.js');
  const boundary = await import('./authorityControlledOperationalDispatchBoundary.js');
  const seamOpts = { seamKey: String(input.seamKey || plan.attemptId) };
  if (input.fixtureIdentity) seamOpts.fixtureIdentity = input.fixtureIdentity;
  const seam = sessionMod.createNonAuthenticB6SessionSeam(plan, seamOpts);
  const dbl = boundary.createTestOnlyB6DispatchDouble({ sharedOfflineMechanics: true });
  let raw;
  if (process.env.TECP_B6_OWNER_DISPOSABLE_DB === '1') {
    const sessionCommitment = process.env.TECP_B6_OWNER_SESSION;
    if (typeof sessionCommitment !== 'string' || !/^[0-9a-f]{64}$/.test(sessionCommitment)
      || boundary.bindNonAuthenticGrantSession(seam.session, sessionCommitment) !== true) {
      raw = { ok: false, decision: 'SESSION_BINDING_REJECTED', scenarioRole: role };
    } else {
      raw = await boundary.executeOwnedDisposableRole(role, seam.session, request);
    }
  } else if (role === 'P_BIND_RELEASE') {
    const bound = await dbl.bind(seam.session, request);
    const released = await dbl.release(seam.session, request);
    raw = {
      ok: bound && bound.ok === true && released && released.ok === true,
      decision: released && released.decision,
      privateRoleObservationReceipt: released && released.privateRoleObservationReceipt,
      scenarioRole: role,
    };
  } else if (role === 'R_REPLAY') {
    const seeded = await dbl.replaySeed(seam.session, request, { simulateCommitted: input.failSeed !== true });
    if (!seeded || seeded.ok !== true || seeded.seedRetained !== true) {
      raw = { ok: false, seedFailed: true, decision: seeded && seeded.decision, scenarioRole: role };
    } else {
      const probed = await dbl.replayProbe(seam.session, request);
      raw = { ...probed, seedRetained: true, seedFailed: false, privateRoleObservationReceipt: probed && probed.privateRoleObservationReceipt };
    }
  } else if (role === 'B_ROLLBACK') raw = await dbl.boundedRollback(seam.session, request);
  else if (role === 'S_STOP') raw = await dbl.emergencyStop(seam.session, request);
  else if (role === 'S_REVOKE') raw = await dbl.durableRevoke(seam.session, request);
  else raw = { ok: false, decision: 'UNKNOWN_SCENARIO_ROLE', scenarioRole: role };
  const classified = await classifyConnectedRoleExecution(role, raw || {});
  return { raw, classified, seam };
}

export async function orchestrateConnectedRoleHandoff(input = {}) {
  const events = [];
  const executed = await executeConnectedRoleOnSeam(input);
  const expired = input.expireBeforeHandoff === true
    || (Number.isSafeInteger(input.expMs) && Date.now() >= input.expMs);
  if (expired || executed.classified.semanticOutcomeMet !== true) {
    events.push('cleanup');
    if (typeof input.cleanup === 'function') await input.cleanup();
    return Object.freeze({
      events: Object.freeze(events),
      classified: executed.classified,
      rawDecision: executed.raw && executed.raw.decision,
      rawOk: executed.raw && executed.raw.ok === true,
      verifiedPhaseA: false,
      acknowledgementAccepted: false,
      phaseB: downgradePhaseB(expired ? 'HANDOFF_EXPIRED' : (executed.classified.reason || 'SEMANTIC_NOT_MET')),
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    });
  }
  const prepared = await awaitConnectedPhaseA({
    receipt: executed.classified.receipt,
    expMs: input.expMs,
    timeoutMs: input.timeoutMs,
    transferRoot: input.transferRoot,
    nonAuthenticAckSeam: input.nonAuthenticAckSeam,
    fixtureAckRoot: input.fixtureAckRoot,
  });
  if (prepared.staged === true) events.push('stage');
  if (prepared.acknowledgementAccepted === true) events.push('ack');
  if (prepared.acknowledgementAccepted === true && typeof input.afterPhaseA === 'function') {
    await input.afterPhaseA({
      prepared,
      attemptId: prepared.attemptId,
      dossierSha256: prepared.dossierSha256,
      transferRoot: input.transferRoot,
    });
    events.push('owner');
  }
  events.push('cleanup');
  if (typeof input.cleanup === 'function') await input.cleanup();
  let phaseB = downgradePhaseB(prepared.reason || 'PHASE_A_ACK_REQUIRED');
  if (prepared.token && input.harnessCtx) {
    const lifecycleReceipt = issueOwnedLifecycleReceipt({
      source: 'LIFECYCLE_OWNER',
      clientEndValidated: input.lifecycleUnverified !== true,
      stopValidated: input.lifecycleUnverified !== true,
      cleanupValidated: input.lifecycleUnverified !== true,
      attemptId: prepared.attemptId,
      sessionRef: prepared.sessionRefCommitment,
      operationPlanSha256: prepared.operationPlanSha256,
    }, input.harnessCtx);
    phaseB = await completeConnectedPhaseB({
      observationToken: prepared.token,
      lifecycleReceipt,
      fixtureSignatureSeam: input.fixtureSignatureSeam,
      fixtureSignatureActivationRoot: input.fixtureSignatureActivationRoot,
      fixtureLifecycleRoot: input.fixtureLifecycleRoot,
      outboxRoot: input.outboxRoot,
      transferRoot: input.transferRoot,
      afterUnsignedBody: input.afterUnsignedBody,
      expMs: input.expMs,
      signatureWindowMs: input.signatureWindowMs,
      provenance: input.provenance,
      harnessCtx: input.harnessCtx,
    });
  }
  return Object.freeze({
    events: Object.freeze(events),
    classified: executed.classified,
    rawDecision: executed.raw && executed.raw.decision,
    rawOk: executed.raw && executed.raw.ok === true,
    prepared,
    phaseB,
    verifiedPhaseA: prepared.verifiedPhaseA === true,
    acknowledgementAccepted: prepared.acknowledgementAccepted === true,
    authenticLiveAcceptance: false,
    grantsAuthority: false,
  });
}

export async function rehearseNonAuthenticConnectedRole(input = {}) {
  return orchestrateConnectedRoleHandoff(input);
}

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
  if (input.producerContracts != null) {
    if (input.producerContracts.callerSupplied === true || producerLatch.has(input.producerContracts) !== true) {
      return deny('DENY_CALLER_SHAPED_OBSERVATION', [
        'CALLER_PRODUCER_CONTRACTS_NOT_PROOF',
        'POSITIVE_EXECUTOR_NOT_ENTERED',
      ]);
    }
  }
  if (!liveGateOpen(input)) {
    return deny('DENY_LIVE_ELIGIBILITY', [
      'B6_LIVE_ELIGIBILITY_NO',
      'GENUINE_PURPOSE_AUTH_REQUIRED',
      'POSITIVE_EXECUTOR_NOT_ENTERED',
    ]);
  }
  positiveExecutorEntries += 1;
  captureB6TerminalEvidenceSnapshot(input.session);
  const cases = [];
  for (const caseId of REQUIRED_SQL_CASES) {
    const outcome = await CASE_EXECUTORS[caseId](input);
    if (!outcome?.ok || outcome.observation?.producer !== 'BOUNDARY_OR_LIFECYCLE') {
      return deny('DENY_SQL_OBSERVATIONS', [caseId, outcome?.reason || 'OBSERVATION_NOT_DERIVED']);
    }
    const caseRow = {
      ...outcome.observation.record,
      caseId,
      acceptanceKind: B6_SQL_CASE_ACCEPTANCE,
      producer: 'BOUNDARY_OR_LIFECYCLE',
      attemptId: outcome.observation.attemptId,
      sessionRef: outcome.observation.sessionRef,
      operationPlanSha256: outcome.observation.operationPlanSha256,
      testOnly: false,
      cloned: false,
      forged: false,
    };
    if (outcome.receipt) caseRow.receipt = outcome.receipt;
    if (outcome.privateRoleObservationReceipt) {
      caseRow.privateRoleObservationReceipt = outcome.privateRoleObservationReceipt;
    }
    cases.push(Object.freeze(caseRow));
  }
  const identity = getB6SessionIdentity(input.session);
  const plan = getB6SessionPlan(input.session);
  const releaseCase = cases.find((row) => row && row.caseId === 'FRESH_CONTEXT_RELEASE');
  let positiveReceipt = null;
  if (releaseCase && releaseCase.privateRoleObservationReceipt) {
    const boundary = await import('./authorityControlledOperationalDispatchBoundary.js');
    if (boundary.peekPrivateRoleObservationReceipt(releaseCase.privateRoleObservationReceipt)) {
      positiveReceipt = releaseCase.privateRoleObservationReceipt;
    }
  }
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
    scenarioRole: 'P_BIND_RELEASE',
    privateRoleObservationReceipt: positiveReceipt,
  });
  rememberProducer(phase);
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

function caseCountsTruthful(entry) {
  const attempted = entry.sqlAttempted;
  const success = entry.sqlObservedSuccess;
  if (!Number.isSafeInteger(attempted) || attempted < 0) return false;
  if (!Number.isSafeInteger(success) || success < 0 || success > attempted) return false;
  const outcome = entry.transactionOutcome;
  if (typeof outcome !== 'string' || !KNOWN_TRANSACTION_OUTCOMES.has(outcome)) return false;
  if (outcome === 'NOT_EXECUTED' || outcome === 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED') {
    return attempted === 0 && success === 0 && entry.passed !== true && entry.negativeExecuted === false;
  }
  if (NON_ACCEPTING_OUTCOMES.has(outcome)) {
    return entry.passed !== true;
  }
  if (
    (entry.caseId === 'AUTHORIZED_BIND_COMMITTED' || entry.caseId === 'FRESH_CONTEXT_RELEASE')
    && outcome === 'COMMITTED'
  ) {
    return attempted >= 1 && success >= 1 && entry.passed === true;
  }
  return true;
}

function requiredSqlCasesPresent(sqlPhase) {
  const cases = Array.isArray(sqlPhase?.cases) ? sqlPhase.cases : null;
  if (!cases || cases.length !== REQUIRED_SQL_CASES.length) return false;
  const seen = new Set();
  const seenReceipts = new Set();
  for (const entry of cases) {
    if (!entry || typeof entry !== 'object' || typeof entry.caseId !== 'string') return false;
    if (seen.has(entry.caseId) || !REQUIRED_SQL_CASES.includes(entry.caseId)) return false;
    seen.add(entry.caseId);
    if (entry.cloned === true || entry.testOnly === true || entry.forged === true || entry.synthetic === true) {
      return false;
    }
    if (entry.producer != null && entry.producer !== 'BOUNDARY_OR_LIFECYCLE') return false;
    if (entry.acceptanceKind != null && entry.acceptanceKind !== B6_SQL_CASE_ACCEPTANCE) return false;
    if (entry.attemptId != null && entry.attemptId !== sqlPhase.attemptId) return false;
    if (entry.sessionRef != null && entry.sessionRef !== sqlPhase.sessionRef) return false;
    if (entry.operationPlanSha256 != null && entry.operationPlanSha256 !== sqlPhase.operationPlanSha256) return false;
    const receipt = entry.receipt;
    if (receipt != null) {
      if (typeof receipt !== 'object') return false;
      if (seenReceipts.has(receipt)) return false;
      seenReceipts.add(receipt);
      if (receipt.action != null && receipt.action !== entry.caseId) return false;
      if (receipt.cloned === true || receipt.testOnly === true || receipt.forged === true) return false;
      if (receipt.producer != null && receipt.producer !== 'BOUNDARY_OR_LIFECYCLE') return false;
      if (receipt.attemptId !== sqlPhase.attemptId) return false;
      if (receipt.sessionRef !== sqlPhase.sessionRef) return false;
      if (receipt.operationPlanSha256 !== sqlPhase.operationPlanSha256) return false;
    }
    if (!caseCountsTruthful(entry)) return false;
  }
  return REQUIRED_SQL_CASES.every((caseId) => seen.has(caseId));
}

function scenarioBudgetClass(sqlPhase) {
  const cases = Array.isArray(sqlPhase?.cases) ? sqlPhase.cases : [];
  const watched = [
    ['LEASE_FENCING_OWNERSHIP', 'OBSERVED'],
    ['COMMITTED_OPERATIONAL_REPLAY_DENIAL', 'REPLAY_DENIED'],
    ['ATOMIC_TASK_CLAIM_LEASE_AUDIT_EVIDENCE', 'COMMITTED'],
    ['FAILURE_ROLLBACK_NO_UNAUTHORIZED_ROWS', 'ROLLBACK_OBSERVED'],
    ['STOP_AND_REVOCATION_BEHAVIOR', 'STOPPED'],
  ];
  let future = false;
  let notExecuted = false;
  let verified = 0;
  for (const [caseId, successOutcome] of watched) {
    const entry = cases.find((item) => item && item.caseId === caseId);
    if (!entry) {
      notExecuted = true;
      continue;
    }
    if (
      entry.authorization === 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED'
      || entry.transactionOutcome === 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED'
    ) {
      future = true;
      continue;
    }
    if (
      entry.negativeExecuted === false
      || entry.authorization === 'NOT_EXECUTED'
      || entry.transactionOutcome === 'NOT_EXECUTED'
    ) {
      notExecuted = true;
      continue;
    }
    if (entry.transactionOutcome === successOutcome && entry.passed === true && entry.negativeExecuted !== false) {
      verified += 1;
    } else {
      notExecuted = true;
    }
  }
  if (future) return 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED';
  if (notExecuted || verified !== watched.length) return 'NOT_EXECUTED';
  return 'VERIFIED_WITHIN_AUTHORIZED_SCENARIO';
}


function integerAtLeastOne(value) {
  return Number.isSafeInteger(value) && value >= 1;
}

function committedReceipt(entry) {
  const receipt = entry && entry.receipt;
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return false;
  if (receipt.callerSupplied === true || receipt.testOnly === true || receipt.forged === true) return false;
  return receipt.action === entry.caseId
    && receipt.committed === true
    && receipt.transactionOutcome === 'COMMITTED'
    && receipt.attemptId === entry.attemptId
    && receipt.sessionRef === entry.sessionRef
    && receipt.operationPlanSha256 === entry.operationPlanSha256;
}

function privateSurfacesPresent(entry) {
  const observed = entry && entry.privateObservations;
  if (!observed || typeof observed !== 'object' || observed.callerSupplied === true) return false;
  return ['task', 'claim', 'lease', 'audit', 'evidence'].every((key) => {
    const row = observed[key];
    return row && typeof row === 'object' && row.present === true && row.callerSupplied !== true;
  });
}

function semanticBindReleaseProof(sqlPhase, lifecycle) {
  const reasons = [];
  const cases = Array.isArray(sqlPhase?.cases) ? sqlPhase.cases : [];
  const bindRows = cases.filter((entry) => entry && entry.caseId === 'AUTHORIZED_BIND_COMMITTED');
  const releaseRows = cases.filter((entry) => entry && entry.caseId === 'FRESH_CONTEXT_RELEASE');
  if (bindRows.length > 1 || releaseRows.length > 1) {
    return { reasons: ['DUPLICATE_OBSERVATION'], mandatoryComplete: false, sqlProven: false, sqlAttempted: null, sqlObservedSuccess: null };
  }
  if (bindRows.length === 1 && releaseRows.length === 0) {
    return { reasons: ['BIND_ONLY'], mandatoryComplete: false, sqlProven: false, sqlAttempted: null, sqlObservedSuccess: null };
  }
  if (releaseRows.length === 1 && bindRows.length === 0) {
    return { reasons: ['RELEASE_ONLY'], mandatoryComplete: false, sqlProven: false, sqlAttempted: null, sqlObservedSuccess: null };
  }
  if (bindRows.length !== 1 || releaseRows.length !== 1) {
    return { reasons: ['MISSING_MANDATORY_COMMITTED_OUTCOMES'], mandatoryComplete: false, sqlProven: false, sqlAttempted: null, sqlObservedSuccess: null };
  }
  const bind = bindRows[0];
  const release = releaseRows[0];
  const bindIndex = cases.indexOf(bind);
  const releaseIndex = cases.indexOf(release);
  if (!committedReceipt(bind) || !committedReceipt(release)) {
    reasons.push('BOTH_CASE_IDS_WITHOUT_COMMITTED_RECEIPTS');
  }
  for (const entry of [bind, release]) {
    if (typeof entry.transactionOutcome !== 'string' || !KNOWN_TRANSACTION_OUTCOMES.has(entry.transactionOutcome)) {
      reasons.push('UNKNOWN_OUTCOME');
    } else if (entry.transactionOutcome === 'COMMIT_OUTCOME_UNCERTAIN') {
      reasons.push('UNCERTAIN_COMMIT');
    } else if (entry.transactionOutcome !== 'COMMITTED') {
      reasons.push('NON_COMMITTED_OUTCOME');
    }
  }
  let sqlAttempted = null;
  let sqlObservedSuccess = null;
  for (const entry of [bind, release]) {
    const counts = countedSql(entry);
    if (!counts) {
      reasons.push(Number.isSafeInteger(entry.sqlAttempted) && Number.isSafeInteger(entry.sqlObservedSuccess)
        ? 'CONTRADICTORY_SQL_COUNTS'
        : 'MISSING_SQL_COUNTS');
      continue;
    }
    if (entry.transactionOutcome === 'COMMITTED' && (counts.sqlAttempted === 0 || counts.sqlObservedSuccess === 0)) {
      reasons.push('FABRICATED_ZERO');
    }
    sqlAttempted = counts.sqlAttempted;
    sqlObservedSuccess = counts.sqlObservedSuccess;
  }
  if (bindIndex > releaseIndex) reasons.push('ORDER_VIOLATION');
  if (typeof bind.ownedTransactionId !== 'string' || bind.ownedTransactionId.length === 0
    || typeof release.ownedTransactionId !== 'string' || release.ownedTransactionId.length === 0) {
    reasons.push('MISSING_OWNED_TRANSACTION');
  } else if (bind.ownedTransactionId === release.ownedTransactionId) {
    reasons.push('SHARED_TRANSACTION');
  }
  const phaseAttempt = sqlPhase && sqlPhase.attemptId;
  const phaseSession = sqlPhase && sqlPhase.sessionRef;
  const phasePlan = sqlPhase && sqlPhase.operationPlanSha256;
  for (const entry of [bind, release]) {
    if (entry.attemptId !== phaseAttempt || entry.sessionRef !== phaseSession || entry.operationPlanSha256 !== phasePlan) {
      reasons.push('IDENTITY_MISMATCH');
    }
  }
  if (!integerAtLeastOne(bind.fencingEpoch) || !integerAtLeastOne(release.fencingEpoch)
    || !integerAtLeastOne(bind.observedLeaseVersion) || !integerAtLeastOne(release.observedLeaseVersion)
    || bind.fencingEpoch !== release.fencingEpoch
    || release.observedLeaseVersion !== bind.observedLeaseVersion + 1) {
    reasons.push('FENCING_OR_LEASE_DISCONTINUITY');
  }
  if (!privateSurfacesPresent(bind) || !privateSurfacesPresent(release)) {
    reasons.push('MISSING_PRIVATE_OBSERVATIONS');
  }
  if (!lifecycle
    || lifecycle.clientEndValidated !== true
    || lifecycle.stopValidated !== true
    || lifecycle.cleanupValidated !== true) {
    reasons.push('INCOMPLETE_MANDATORY_PROOF');
  } else if (lifecycle.terminalBindingRetained !== true
    || lifecycle.attemptId !== phaseAttempt
    || lifecycle.sessionRef !== phaseSession
    || lifecycle.operationPlanSha256 !== phasePlan) {
    reasons.push('INVALID_TERMINAL_BINDING');
  }
  if (bind.passed !== true || release.passed !== true) reasons.push('INCOMPLETE_MANDATORY_PROOF');
  const unique = Object.freeze([...new Set(reasons)]);
  const sqlProven = unique.includes('MISSING_SQL_COUNTS') !== true
    && unique.includes('CONTRADICTORY_SQL_COUNTS') !== true
    && unique.includes('FABRICATED_ZERO') !== true
    && sqlAttempted != null;
  return {
    reasons: unique,
    mandatoryComplete: unique.length === 0,
    sqlProven,
    sqlAttempted: unique.includes('MISSING_SQL_COUNTS') ? null : sqlAttempted,
    sqlObservedSuccess: unique.includes('MISSING_SQL_COUNTS') ? null : sqlObservedSuccess,
  };
}

function deriveAuthenticLiveProofFlags(sqlPhase, lifecycle) {
  const budget = scenarioBudgetClass(sqlPhase);
  const semantic = semanticBindReleaseProof(sqlPhase, lifecycle);
  if (!requiredSqlCasesPresent(sqlPhase) || budget !== 'VERIFIED_WITHIN_AUTHORIZED_SCENARIO') {
    return Object.freeze({
      liveExecuted: false,
      sqlProven: false,
      mandatoryComplete: false,
      reasons: Object.freeze(['SCENARIO_BUDGET_OR_CASES', ...semantic.reasons]),
    });
  }
  const provenance = producerLatch.has(sqlPhase) === true
    && producerLatch.has(lifecycle) === true
    && samePrivateBinding(sqlPhase, lifecycle) === true;
  const reasons = [...semantic.reasons];
  if (!provenance) reasons.push('MISSING_PRIVATE_PROVENANCE');
  const liveExecuted = semantic.mandatoryComplete === true && provenance === true;
  return Object.freeze({
    liveExecuted,
    sqlProven: semantic.sqlProven === true,
    mandatoryComplete: liveExecuted,
    reasons: Object.freeze(reasons),
  });
}

export function evaluateAuthenticBindReleaseProof(sqlPhase, lifecycle) {
  const semantic = semanticBindReleaseProof(sqlPhase, lifecycle);
  const provenance = sqlPhase && lifecycle
    && producerLatch.has(sqlPhase) === true
    && producerLatch.has(lifecycle) === true
    && samePrivateBinding(sqlPhase, lifecycle) === true;
  const reasons = [...semantic.reasons];
  if (semantic.mandatoryComplete === true && provenance !== true) reasons.push('MISSING_PRIVATE_PROVENANCE');
  return Object.freeze({
    ok: false,
    decision: reasons.length === 0 ? 'PROOF_PREDICATE_HOLD' : 'DENY_INCOMPLETE_AUTHENTIC_PROOF',
    liveExecuted: semantic.mandatoryComplete === true && provenance === true,
    mandatoryComplete: semantic.mandatoryComplete === true,
    authenticLiveAcceptance: false,
    grantsAuthority: false,
    reasons: Object.freeze(reasons),
    sqlAttempted: semantic.sqlAttempted,
    sqlObservedSuccess: semantic.sqlObservedSuccess,
  });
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
  const scenarioBudget = scenarioBudgetClass(sqlPhase);
  if (OPS_PILOT_B6_LIVE_ELIGIBILITY !== true || scenarioBudget !== 'VERIFIED_WITHIN_AUTHORIZED_SCENARIO') {
    const offline = OPS_PILOT_B6_LIVE_ELIGIBILITY !== true;
    return Object.freeze({
      ok: true,
      decision: 'ALLOW_STRUCTURAL',
      reasons: Object.freeze([
        offline ? 'OFFLINE_STRUCTURAL_CLASS_ONLY' : 'SCENARIO_BUDGET_NOT_VERIFIED',
        scenarioBudget,
      ]),
      acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
      authenticLiveAcceptance: false,
      scenarioBudget: offline && scenarioBudget === 'VERIFIED_WITHIN_AUTHORIZED_SCENARIO'
        ? 'STRUCTURAL_ONLY'
        : scenarioBudget,
      aggregate: Object.freeze({
        accepted: false,
        authenticLiveAcceptance: false,
        acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
        scenarioBudget: offline && scenarioBudget === 'VERIFIED_WITHIN_AUTHORIZED_SCENARIO'
          ? 'STRUCTURAL_ONLY'
          : scenarioBudget,
      }),
      liveExecuted: false,
      sqlProven: false,
    });
  }
  const proofFlags = deriveAuthenticLiveProofFlags(sqlPhase, lifecycle);
  if (proofFlags.mandatoryComplete !== true || proofFlags.liveExecuted !== true) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_INCOMPLETE_AUTHENTIC_PROOF',
      reasons: Object.freeze(proofFlags.reasons || ['INCOMPLETE_MANDATORY_PROOF']),
      acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
      authenticLiveAcceptance: false,
      scenarioBudget,
      aggregate: Object.freeze({ accepted: false, authenticLiveAcceptance: false }),
      liveExecuted: false,
      sqlProven: proofFlags.sqlProven === true,
    });
  }
  const aggregate = Object.freeze({
    accepted: true,
    authenticLiveAcceptance: true,
    acceptanceClass: B6_ACCEPTANCE_AUTHENTIC,
    cases: sqlPhase.cases,
    scenarioBudget: 'VERIFIED_WITHIN_AUTHORIZED_SCENARIO',
    liveExecuted: proofFlags.liveExecuted,
    sqlProven: proofFlags.sqlProven,
  });
  executionBindingByAggregate.set(aggregate, Object.freeze({
    attemptId: sqlPhase.attemptId,
    sessionRef: sqlPhase.sessionRef,
    operationPlanSha256: sqlPhase.operationPlanSha256,
  }));
  authenticLatch.add(aggregate);
  return Object.freeze({
    ok: true,
    decision: 'ALLOW_FINAL_AUTHENTIC',
    reasons: Object.freeze(['FINAL_AUTHENTIC_SUITE_ACCEPTANCE']),
    aggregate,
    acceptanceClass: B6_ACCEPTANCE_AUTHENTIC,
    authenticLiveAcceptance: true,
    liveExecuted: proofFlags.liveExecuted,
    sqlProven: proofFlags.sqlProven,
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
  rememberProducer(record);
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

/**
 * Runtime-owned trusted projection. Authenticity requires exact authenticLatch
 * membership of the provided aggregate object identity.
 */
export const EXECUTION_BINDING_COMPARATOR_AUTHORITATIVE = false;

function completeExecutionBinding(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const attemptId = typeof value.attemptId === 'string' ? value.attemptId : '';
  const sessionRef = typeof value.sessionRef === 'string' ? value.sessionRef : '';
  const operationPlanSha256 = typeof value.operationPlanSha256 === 'string' ? value.operationPlanSha256 : '';
  if (!attemptId || !sessionRef || !operationPlanSha256) return null;
  return Object.freeze({ attemptId, sessionRef, operationPlanSha256 });
}

/**
 * Non-authoritative field comparison. MATCH_NON_AUTHORITATIVE does not grant
 * authenticity, latch membership, or live proof.
 */
export function compareIndependentExecutionBinding(previous, current) {
  const left = completeExecutionBinding(previous);
  const right = completeExecutionBinding(current);
  let decision = 'INCOMPLETE';
  if (left && right) {
    decision = (
      left.attemptId === right.attemptId
      && left.sessionRef === right.sessionRef
      && left.operationPlanSha256 === right.operationPlanSha256
    ) ? 'MATCH_NON_AUTHORITATIVE' : 'MISMATCH';
  }
  return Object.freeze({
    authoritative: EXECUTION_BINDING_COMPARATOR_AUTHORITATIVE,
    grantsAuthenticity: false,
    authenticLiveAcceptance: false,
    decision,
  });
}

function boundedNonAuthenticEvidence(generic) {
  return Object.freeze({
    classification: generic.classification,
    redactionFinding: generic.redactionFinding,
    ok: false,
    decision: generic.decision || 'DENY',
    reasons: generic.reasons,
    accepted: false,
    acceptanceClass: generic.acceptanceClass || 'STRUCTURAL_CONTRACT_VALIDATION',
    authenticLiveAcceptance: false,
    scenarioBudget: generic.scenarioBudget,
    sqlAttemptCount: generic.sqlAttemptCount,
    sqlSuccessCount: generic.sqlSuccessCount,
    sqlRollbackCount: generic.sqlRollbackCount,
    cases: generic.cases,
    observations: generic.observations,
    liveExecuted: false,
    sqlProven: false,
    testOnly: generic.testOnly === true,
  });
}

/**
 * Runtime-owned trusted projection.
 * Generic scrub stays non-authentic. Authenticity is restored only when the
 * exact latched aggregate identity carries the producer execution binding.
 * A complete independent expectedBinding is required. Omission is non-authentic.
 * Comparator success does not grant authenticity. Caller booleans, clones,
 * wrappers, and detached sidecars are not evidence.
 */
export function projectTrustedLatchedAggregateEvidence(aggregate, expectedBinding) {
  const source = aggregate !== null && typeof aggregate === 'object' ? aggregate : {};
  const generic = projectSanitizedOperationalEvidence({
    ok: false,
    decision: source.decision,
    reasons: source.reasons,
    accepted: false,
    acceptanceClass: source.acceptanceClass,
    authenticLiveAcceptance: false,
    scenarioBudget: source.scenarioBudget,
    cases: source.cases,
    observations: source.observations,
    sqlAttemptCount: source.sqlAttemptCount,
    sqlSuccessCount: source.sqlSuccessCount,
    sqlRollbackCount: source.sqlRollbackCount,
    liveExecuted: false,
    sqlProven: false,
    testOnly: source.testOnly === true,
  });
  const latched = aggregate !== null && typeof aggregate === 'object' && authenticLatch.has(aggregate) === true;
  const stored = latched ? executionBindingByAggregate.get(aggregate) : undefined;
  const tainted = source.testOnly === true
    || source.cloned === true
    || source.forged === true
    || source.synthetic === true
    || source.forgedLiveResult === true;
  const storedComplete = completeExecutionBinding(stored);
  const comparison = compareIndependentExecutionBinding(storedComplete, expectedBinding);
  // Omitted or incomplete expectedBinding is never a match, including when a latch exists.
  const bindingOk = storedComplete !== null && comparison.decision === 'MATCH_NON_AUTHORITATIVE';
  if (!latched || tainted || !bindingOk) return boundedNonAuthenticEvidence(generic);
  return Object.freeze({
    classification: 'TRUSTED_RUNTIME_LATCHED_EVIDENCE_V1',
    redactionFinding: generic.redactionFinding,
    ok: true,
    decision: generic.decision || 'ALLOW_FINAL_AUTHENTIC',
    reasons: generic.reasons,
    accepted: true,
    acceptanceClass: 'AUTHENTIC_LIVE_ACCEPTANCE',
    authenticLiveAcceptance: true,
    scenarioBudget: generic.scenarioBudget,
    sqlAttemptCount: generic.sqlAttemptCount,
    sqlSuccessCount: generic.sqlSuccessCount,
    sqlRollbackCount: generic.sqlRollbackCount,
    cases: generic.cases,
    observations: generic.observations,
    liveExecuted: source.liveExecuted === true,
    sqlProven: source.sqlProven === true,
    testOnly: false,
    attemptId: stored.attemptId,
    sessionRef: stored.sessionRef,
    operationPlanSha256: stored.operationPlanSha256,
  });
}


/**
 * Bounded serialization of a trusted projection.
 * Requires latched identity plus an independent expected binding.
 * The returned JSON string is not independently authoritative.
 * Offline delivery keeps liveExecuted, sqlProven, and authenticLiveAcceptance
 * false and classifies acceptance as NOT_EXECUTED.
 */
export function serializeTrustedLatchedAggregateEvidence(aggregate, expectedBinding) {
  const projected = projectTrustedLatchedAggregateEvidence(aggregate, expectedBinding);
  const authentic = projected.authenticLiveAcceptance === true
    && isAuthenticLiveB6Acceptance(aggregate) === true;
  const body = {
    schema: 'TRUSTED_BOUNDED_EVIDENCE_V1',
    authoritative: false,
    grantsAuthenticity: false,
    serializedFormAuthoritative: false,
    authenticLiveAcceptance: authentic,
    acceptanceClass: authentic ? projected.acceptanceClass : 'NOT_EXECUTED',
    liveExecuted: authentic ? projected.liveExecuted === true : false,
    sqlProven: authentic ? projected.sqlProven === true : false,
    scenarioBudget: typeof projected.scenarioBudget === 'string' ? projected.scenarioBudget : null,
    sqlAttemptCount: Number.isSafeInteger(projected.sqlAttemptCount) ? projected.sqlAttemptCount : null,
    sqlSuccessCount: Number.isSafeInteger(projected.sqlSuccessCount) ? projected.sqlSuccessCount : null,
    sqlRollbackCount: Number.isSafeInteger(projected.sqlRollbackCount) ? projected.sqlRollbackCount : null,
    cases: Array.isArray(projected.cases) ? projected.cases : [],
    observations: Array.isArray(projected.observations) ? projected.observations : [],
    attemptId: authentic ? projected.attemptId : null,
    sessionRef: authentic ? projected.sessionRef : null,
    operationPlanSha256: authentic ? projected.operationPlanSha256 : null,
    redactionFinding: typeof projected.redactionFinding === 'string'
      ? projected.redactionFinding
      : 'S2_EVIDENCE_REDACTION_001_OPEN',
  };
  return JSON.stringify(body);
}

function stableStringifyObservations(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map((v) => stableStringifyObservations(v)).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringifyObservations(value[k])).join(',') + '}';
}

function sha256Utf8(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function isSha256Hex(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

function isSha1Hex(value) {
  return typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
}

function isScenarioCode(value) {
  return typeof value === 'string' && /^[A-Z0-9_.:-]{1,96}$/.test(value);
}

function isAttemptToken(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,96}$/.test(value);
}

function canonicalSealBody(body) {
  const ordered = {};
  for (const key of SEAL_BODY_KEYS) ordered[key] = body[key];
  // F04: preserve complete nested signed content when present (optional for fixture seals).
  if (body && body.roleObservations != null) {
    ordered.roleObservations = body.roleObservations;
  }
  return JSON.stringify(ordered);
}

export const SCENARIO_TRUST_DOMAIN = 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION';
const OWNER_TRUST_BRAND = Symbol('s2.b6.ownerScenarioTrust');
const SELF_OWNED_TRUST_KID = 'S2_B6_OWNED_SCENARIO_TRUST_V1';
const FIXTURE_CRYPTO_KID = 'S2_B6_FIXTURE_CRYPTO_NOT_GENUINE';
export const B6_HISTORICAL_ACTIVATION_MAIN_SHA = 'cdbc4bcf4dd9646b6d2355b1a65ad8fa8a268b52';
export const B6_HISTORICAL_ACTIVATION_RULE02_BLOB = '2901264c960427fe059024e515b9cdb11003c726';
export const B6_HISTORICAL_ACTIVATION_RULE02_SHA256 = 'c24bc234a880c1dd4ce0b3bd2ec1e8eb59f119269768ba7f316646e99267b21c';
export const B6_HISTORICAL_ACTIVATION_GOVERNANCE_REVISION = 'OPS_PILOT_001_S2_B6_FINAL_LIVE_ACTIVATION_GOVERNANCE_20261212';
export const B6_APPROVED_CANONICAL_MAIN_SHA = '86c6803e991080f89a019ad1d4ba39e032eb325b';
export const B6_APPROVED_RULE02_BLOB = 'da7820aa38d1f5d0c686f1891cbb71b47bcba81c';
export const B6_APPROVED_RULE02_SHA256 = '118222175a259702aae4d026dcc8cce3d4e0e8924c63454aab04cdb86fd818db';
export const B6_APPROVED_GOVERNANCE_REVISION = 'OPS_PILOT_001_S2_B6_OWNER_LIFECYCLE_OBSERVER_PIN_RECOVERY_GOVERNANCE_20261221';
export const B6_CONNECTED_ROLE_EXECUTORS = Object.freeze({
  P_BIND_RELEASE: 'POSITIVE_BIND_RELEASE',
  R_REPLAY: 'COMMITTED_OPERATIONAL_REPLAY',
  B_ROLLBACK: 'VERIFIED_BOUNDED_ROLLBACK',
  S_STOP: 'EMERGENCY_STOP',
  S_REVOKE: 'DURABLE_REVOCATION',
});

const FIXED_SCENARIO_ATTESTATION_DIR = '/etc/titangold/s2-b6/scenario-attestation';

function denyTrust(decision, reason) {
  return Object.freeze({
    ok: false,
    provisioned: false,
    authoritative: false,
    decision,
    reasons: Object.freeze([reason]),
    publicKey: null,
    kid: null,
  });
}

function spkiSha256OfPem(pem) {
  const key = createPublicKey(pem);
  const der = key.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('hex');
}

function fixedPathOwnedAndUnlinked(absPath) {
  const parts = absPath.split('/').filter((part) => part.length > 0);
  let current = '';
  for (const part of parts) {
    current += `/${part}`;
    let st;
    try {
      st = lstatSync(current);
    } catch {
      return false;
    }
    if (st.isSymbolicLink()) return false;
    if (typeof st.uid === 'number' && st.uid !== 0) return false;
    if ((st.mode & 0o022) !== 0) return false;
  }
  return true;
}

export function classifyScenarioAttestationInstallation(facts) {
  if (!facts || typeof facts !== 'object' || Array.isArray(facts) || facts.callerSupplied === true || facts.path != null) {
    return denyTrust('DENY_CALLER_TRUST_MATERIAL', 'CALLER_TRUST_OVERRIDE_REJECTED');
  }
  if (facts.ownerUid !== 0 || facts.symlink === true || facts.groupOrWorldWritable === true) {
    return denyTrust('DENY_TRUST_UNPROVISIONED', 'INSTALLATION_NOT_ROOT_OWNED');
  }
  const policy = facts.policy;
  const spki = facts.spkiSha256;
  if (!policy || typeof policy !== 'object' || typeof policy.expectedSpkiSha256 !== 'string' || typeof spki !== 'string') {
    return denyTrust('DENY_TRUST_UNPROVISIONED', 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION_UNPROVISIONED');
  }
  if (policy.purpose !== SCENARIO_TRUST_DOMAIN) {
    return denyTrust('DENY_WRONG_DOMAIN', 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION_REQUIRED');
  }
  if (!/^S2_B6_OWNER_PROVISIONED_[A-Z0-9_]+$/.test(policy.kid || '')) {
    return denyTrust('DENY_WRONG_ANCHOR', 'SIGNER_KID_MISMATCH');
  }
  if (policy.kid === SELF_OWNED_TRUST_KID || policy.kid === FIXTURE_CRYPTO_KID) {
    return denyTrust('DENY_WRONG_ANCHOR', 'FIXTURE_KID_NOT_INSTALLATION');
  }
  if (!/^[0-9a-f]{64}$/.test(policy.expectedSpkiSha256) || !/^[0-9a-f]{64}$/.test(spki)) {
    return denyTrust('DENY_WRONG_ANCHOR', 'SPKI_PIN_MALFORMED');
  }
  if (policy.expectedSpkiSha256 !== spki) {
    return denyTrust('DENY_WRONG_ANCHOR', 'EXPECTED_SPKI_MISMATCH');
  }
  return Object.freeze({
    ok: true,
    provisioned: true,
    authoritative: facts.readByFixedResolver === true,
    decision: 'ALLOW_INSTALLED_TRUST',
    reasons: Object.freeze(['POLICY_AND_PUBKEY_SPKI_MATCH']),
    kid: policy.kid,
    domain: SCENARIO_TRUST_DOMAIN,
    dormant: facts.readByFixedResolver !== true,
  });
}

function readFixedScenarioAttestation() {
  if (!fixedPathOwnedAndUnlinked(FIXED_SCENARIO_ATTESTATION_DIR)) {
    return denyTrust('DENY_TRUST_UNPROVISIONED', 'FIXED_PATH_NOT_ROOT_OWNED');
  }
  let names;
  try {
    names = readdirSync(FIXED_SCENARIO_ATTESTATION_DIR);
  } catch {
    return denyTrust('DENY_TRUST_UNPROVISIONED', 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION_UNPROVISIONED');
  }
  if (!names.includes('policy.json') || !names.includes('pubkey.pem')) {
    return denyTrust('DENY_TRUST_UNPROVISIONED', 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION_UNPROVISIONED');
  }
  const policyPath = `${FIXED_SCENARIO_ATTESTATION_DIR}/policy.json`;
  const keyPath = `${FIXED_SCENARIO_ATTESTATION_DIR}/pubkey.pem`;
  if (!fixedPathOwnedAndUnlinked(policyPath) || !fixedPathOwnedAndUnlinked(keyPath)) {
    return denyTrust('DENY_TRUST_UNPROVISIONED', 'INSTALLATION_NOT_ROOT_OWNED');
  }
  let policy;
  let spki;
  try {
    policy = JSON.parse(readFileSync(policyPath, 'utf8'));
    spki = spkiSha256OfPem(readFileSync(keyPath));
  } catch {
    return denyTrust('DENY_TRUST_UNPROVISIONED', 'INSTALLATION_UNREADABLE');
  }
  const classified = classifyScenarioAttestationInstallation({
    ownerUid: 0,
    symlink: false,
    groupOrWorldWritable: false,
    callerSupplied: false,
    readByFixedResolver: true,
    policy,
    spkiSha256: spki,
  });
  if (classified.ok !== true) return classified;
  let publicKey;
  try {
    publicKey = createPublicKey(readFileSync(keyPath));
  } catch {
    return denyTrust('DENY_TRUST_UNPROVISIONED', 'INSTALLATION_UNREADABLE');
  }
  const issued = attachPrivateCanonicalOwnedTrust(Object.freeze({
    ok: true,
    provisioned: true,
    authoritative: true,
    decision: 'ALLOW_INSTALLED_TRUST',
    domain: SCENARIO_TRUST_DOMAIN,
    kid: classified.kid,
    publicKey,
    reasons: classified.reasons,
  }));
  if (!issued || issuedCanonicalOwnedTrust.has(issued) !== true) {
    return denyTrust('DENY_TRUST_UNPROVISIONED', 'CANONICAL_TRUST_ISSUANCE_FAILED');
  }
  return issued;
}

export function isCanonicalOwnedScenarioTrust(value) {
  // F04: only exact objects privately issued by readFixedScenarioAttestation.
  return issuedCanonicalOwnedTrust.has(value) === true;
}

/**
 * Authoritative consumer path: privately resolve installation trust, verify signed
 * body, then project. Sanitizer alone never establishes COMPLETE.
 */
export function projectAuthoritativelyAttestedScenarioEvidence(record, options = {}) {
  if (options && (options.retainedSignaturePublicKey != null
    || options.canonicalOwnedTrust != null
    || options.canonicalOwnedTrustPublicKey != null
    || options.publicKey != null)) {
    const projected = projectSanitizedOperationalEvidence(record, {
      fixtureVerifyPublicKey: options.fixtureVerifyPublicKey || null,
    });
    return Object.freeze({
      ...projected,
      programStatus: projected.programStatus === 'COMPLETE' ? 'INCOMPLETE' : projected.programStatus,
      scenarioVerified: false,
      signatureVerification: Object.freeze({
        ok: false,
        decision: 'DENY_CALLER_TRUST_MATERIAL',
        reasons: Object.freeze(['CALLER_TRUST_OPTION_NOT_OWNER']),
        canonicalTrustResolved: false,
        provisioned: false,
      }),
    });
  }
  const trust = resolveOwnedScenarioEvidenceTrust(SCENARIO_TRUST_DOMAIN);
  if (!isCanonicalOwnedScenarioTrust(trust) || trust.provisioned !== true) {
    const projected = projectSanitizedOperationalEvidence(record, {
      fixtureVerifyPublicKey: options.fixtureVerifyPublicKey || null,
    });
    return Object.freeze({
      ...projected,
      signatureVerification: Object.freeze({
        ok: false,
        decision: (trust && trust.decision) || 'DENY_TRUST_UNPROVISIONED',
        canonicalTrustResolved: false,
        provisioned: false,
        reasons: Object.freeze(['CANONICAL_TRUST_OWNER_UNPROVISIONED']),
      }),
      programStatus: projected.programStatus === 'COMPLETE' ? 'INCOMPLETE' : (projected.programStatus || 'INCOMPLETE'),
      scenarioVerified: false,
    });
  }
  if (!hasRetainedSignedMaterial(record)) {
    const projected = projectSanitizedOperationalEvidence(record, {});
    return Object.freeze({
      ...projected,
      programStatus: 'INCOMPLETE',
      scenarioVerified: false,
      signatureVerification: Object.freeze({
        ok: false,
        decision: 'DENY_MISSING_RETAINED_MATERIAL',
        canonicalTrustResolved: true,
        provisioned: true,
      }),
    });
  }
  const verified = verifyRetainedScenarioEvidenceSignature(record, trust.publicKey);
  const projected = projectSanitizedOperationalEvidence(record, {
    fixtureVerifyPublicKey: options.fixtureVerifyPublicKey || null,
  });
  if (!verified || verified.ok !== true) {
    return Object.freeze({
      ...projected,
      programStatus: 'INCOMPLETE',
      scenarioVerified: false,
      signatureVerification: Object.freeze({
        ...verified,
        canonicalTrustResolved: true,
        provisioned: true,
        kid: trust.kid || null,
      }),
    });
  }
  return Object.freeze({
    ...projected,
    programStatus: 'COMPLETE',
    scenarioVerified: true,
    acceptanceEvidenceIncomplete: false,
    signatureVerification: Object.freeze({
      ...verified,
      canonicalTrustResolved: true,
      provisioned: true,
      kid: trust.kid || null,
      decision: verified.decision || 'ALLOW_RETAINED_SIGNATURE_VERIFY',
    }),
  });
}

export function resolveOwnedScenarioEvidenceTrust(domain = SCENARIO_TRUST_DOMAIN, ...callerOverrides) {
  if (callerOverrides.length > 0 || domain == null || typeof domain === 'object') {
    return denyTrust('DENY_CALLER_TRUST_MATERIAL', 'CALLER_TRUST_OVERRIDE_REJECTED');
  }
  if (domain !== SCENARIO_TRUST_DOMAIN) {
    return denyTrust('DENY_WRONG_DOMAIN', 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION_REQUIRED');
  }
  return readFixedScenarioAttestation();
}

const authorityConsumptionSlots = new WeakMap();
/** F01: one genuine consumed observation may mint at most one authority receipt. */
const observationReceiptIssuanceSlots = new WeakMap();

/** F01: opaque WeakMap private producer custody only — hex/labels/Sets/callbacks are not proof. */
export function verifyOwnedPrivateAuthorityCustody(receipt, expectedCommitment) {
  if (!receipt || receipt.kind !== 'B6_PRIVATE_AUTHORITY_CONSUMPTION_RECEIPT') return false;
  const slot = authorityConsumptionSlots.get(receipt);
  if (!slot || slot.used === true) return false;
  if (typeof slot.commitment !== 'string' || !/^[0-9a-f]{64}$/.test(slot.commitment)) return false;
  if (expectedCommitment != null) {
    if (typeof expectedCommitment !== 'string' || expectedCommitment !== slot.commitment) return false;
  }
  return true;
}

export function consumeOwnedPrivateAuthorityCustody(receipt, expectedCommitment) {
  if (!verifyOwnedPrivateAuthorityCustody(receipt, expectedCommitment)) return false;
  const slot = authorityConsumptionSlots.get(receipt);
  slot.used = true;
  return true;
}

/** @deprecated F01: caller-visible hex membership is never proof of custody. */
export function wasIssuedOwnedAuthorityCommitment(_commitment) {
  return false;
}

/** @deprecated F01: hex consume is never proof of custody. */
export function consumeIssuedOwnedAuthorityCommitment(_commitment) {
  return false;
}


function canonicalRoleObservationsText(observations) {
  // Deep deterministic canonicalization — not a top-level key replacer.
  return stableStringifyObservations(observations);
}

export function canonicalizeRoleObservations(observations) {
  if (!observations || typeof observations !== 'object' || Array.isArray(observations)) return null;
  // Round-trip through deep canonical text to freeze a stable plain object.
  return JSON.parse(stableStringifyObservations(observations));
}

export function canonicalObservationsEqual(left, right) {
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  return stableStringifyObservations(left) === stableStringifyObservations(right);
}

export function computeObservationDigest(validatedObservations) {
  if (!validatedObservations || typeof validatedObservations !== 'object' || Array.isArray(validatedObservations)) {
    return null;
  }
  if (validatedObservations.ok !== true || !validatedObservations.observations) return null;
  return sha256Utf8(canonicalRoleObservationsText(validatedObservations.observations));
}

function requireObservedBoolean(obs, key) {
  if (!Object.prototype.hasOwnProperty.call(obs, key)) return 'MISSING:' + key;
  if (typeof obs[key] !== 'boolean') return 'TYPE:' + key;
  return null;
}

function requireNonEmptyString(obs, key) {
  if (!Object.prototype.hasOwnProperty.call(obs, key)) return 'MISSING:' + key;
  if (typeof obs[key] !== 'string' || obs[key].length === 0) return 'TYPE:' + key;
  return null;
}

export function validateRoleObservations(scenarioId, rawObservations = {}, options = {}) {
  const obs = rawObservations && typeof rawObservations === 'object' && !Array.isArray(rawObservations)
    ? { ...rawObservations }
    : {};
  const missing = [];
  const contradictory = [];
  const fixtureContext = options.fixtureContext === true
    || obs.fixtureClass === 'FIXTURE_STRUCTURAL'
    || obs.governanceRevision === FIXTURE_GOVERNANCE_PINS.governanceRevision;
  const commonKeys = [
    'schemaVersion', 'attestationRole', 'programId', 'closeoutSetId', 'scenarioId', 'programRole',
    'attemptId', 'sessionRefCommitment', 'operationPlanSha256', 'canonicalMainSha', 'rule02Blob',
    'rule02Digest', 'governanceRevision', 'authenticLiveAcceptance', 'grantsAuthority',
    'authorityConsumptionCommitment', 'lifecycleTerminalReason', 'producerModule', 'observationSchemaVersion',
  ];
  for (const key of commonKeys) {
    if (!Object.prototype.hasOwnProperty.call(obs, key) || obs[key] === null || obs[key] === undefined || obs[key] === '') {
      missing.push(key);
    }
  }
  // Exact types for common string fields (reject numbers/objects).
  const stringKeys = [
    'schemaVersion', 'attestationRole', 'programId', 'closeoutSetId', 'scenarioId', 'programRole',
    'attemptId', 'lifecycleTerminalReason', 'producerModule', 'observationSchemaVersion', 'governanceRevision',
  ];
  for (const key of stringKeys) {
    if (Object.prototype.hasOwnProperty.call(obs, key) && obs[key] != null && obs[key] !== ''
      && typeof obs[key] !== 'string') {
      contradictory.push('TYPE:' + key);
    }
  }
  const ALLOWED_SCHEMA = new Set(['B6_SCENARIO_OBSERVATION_V1', 'B6_SCENARIO_EVIDENCE_V1']);
  if (typeof obs.schemaVersion === 'string' && obs.schemaVersion.length > 0
    && !ALLOWED_SCHEMA.has(obs.schemaVersion)) {
    contradictory.push('SCHEMA_VERSION_UNSUPPORTED');
  }
  const ALLOWED_OBS_SCHEMA = new Set(['B6_ROLE_OBS_V1', 'S02_MATRIX_V1', 'B6_SCENARIO_OBSERVATION_V1']);
  if (typeof obs.observationSchemaVersion === 'string' && obs.observationSchemaVersion.length > 0
    && !ALLOWED_OBS_SCHEMA.has(obs.observationSchemaVersion)) {
    contradictory.push('OBSERVATION_SCHEMA_UNSUPPORTED');
  }
  const ALLOWED_PRODUCER = new Set([
    'authorityControlledOperationalDispatchBoundary',
    'b6OwnerAuthorizedDisposableMutationRuntime',
    'disposableOpsPilotDbHarness',
  ]);
  if (typeof obs.producerModule === 'string' && obs.producerModule.length > 0
    && !ALLOWED_PRODUCER.has(obs.producerModule)) {
    contradictory.push('PRODUCER_MODULE_UNTRUSTED');
  }
  if (obs.scenarioId !== scenarioId) contradictory.push('SCENARIO_MISMATCH');
  if (obs.attestationRole !== S2_B6_SCENARIO_EVIDENCE_ATTESTATION) contradictory.push('ATTESTATION_ROLE');
  if (obs.programRole !== PROGRAM_ROLE_BY_SCENARIO[scenarioId]) contradictory.push('PROGRAM_ROLE');
  if (obs.authenticLiveAcceptance !== false) contradictory.push('AUTHENTIC_LIVE_MUST_BE_FALSE');
  if (obs.grantsAuthority !== false) contradictory.push('GRANTS_AUTHORITY_MUST_BE_FALSE');
  if (!Object.prototype.hasOwnProperty.call(obs, 'observationStatus') || obs.observationStatus === null
    || obs.observationStatus === undefined || obs.observationStatus === '') {
    missing.push('observationStatus');
  } else if (obs.observationStatus !== 'OBSERVED') {
    contradictory.push('OBSERVATION_STATUS_' + String(obs.observationStatus));
  }
  // Digest shapes.
  for (const [key, reason] of [
    ['operationPlanSha256', 'OPERATION_PLAN_DIGEST_SHAPE'],
    ['sessionRefCommitment', 'SESSION_REF_DIGEST_SHAPE'],
    ['authorityConsumptionCommitment', 'AUTHORITY_CONSUMPTION_DIGEST_SHAPE'],
    ['rule02Digest', 'RULE02_DIGEST_SHAPE'],
  ]) {
    if (Object.prototype.hasOwnProperty.call(obs, key) && obs[key] != null && obs[key] !== '') {
      if (typeof obs[key] !== 'string' || !/^[0-9a-f]{64}$/.test(obs[key])) contradictory.push(reason);
    }
  }
  if (Object.prototype.hasOwnProperty.call(obs, 'rule02Blob') && obs.rule02Blob != null && obs.rule02Blob !== '') {
    if (typeof obs.rule02Blob !== 'string' || !/^[0-9a-f]{40}$/.test(obs.rule02Blob)) {
      contradictory.push('RULE02_BLOB_SHAPE');
    }
  }
  if (Object.prototype.hasOwnProperty.call(obs, 'canonicalMainSha') && obs.canonicalMainSha != null && obs.canonicalMainSha !== '') {
    if (typeof obs.canonicalMainSha !== 'string' || !/^[0-9a-f]{40}$/.test(obs.canonicalMainSha)) {
      contradictory.push('CANONICAL_MAIN_SHA_SHAPE');
    }
  }
  // Trusted-context identity binding (not shape-only).
  if (typeof obs.canonicalMainSha === 'string' && /^[0-9a-f]{40}$/.test(obs.canonicalMainSha)) {
    const okMain = obs.canonicalMainSha === B6_APPROVED_CANONICAL_MAIN_SHA
      || (fixtureContext && obs.canonicalMainSha === FIXTURE_GOVERNANCE_PINS.canonicalMainSha);
    if (!okMain) contradictory.push('CANONICAL_MAIN_SHA_UNTRUSTED');
  }
  if (typeof obs.rule02Blob === 'string' && /^[0-9a-f]{40}$/.test(obs.rule02Blob)) {
    const okBlob = obs.rule02Blob === B6_APPROVED_RULE02_BLOB
      || (fixtureContext && obs.rule02Blob === FIXTURE_GOVERNANCE_PINS.rule02Blob);
    if (!okBlob) contradictory.push('RULE02_BLOB_UNTRUSTED');
  }
  if (typeof obs.rule02Digest === 'string' && /^[0-9a-f]{64}$/.test(obs.rule02Digest)) {
    const okDig = obs.rule02Digest === B6_APPROVED_RULE02_SHA256
      || (fixtureContext && obs.rule02Digest === FIXTURE_GOVERNANCE_PINS.rule02Digest);
    if (!okDig) contradictory.push('RULE02_DIGEST_UNTRUSTED');
  }
  if (typeof obs.governanceRevision === 'string' && obs.governanceRevision.length > 0) {
    const okRev = obs.governanceRevision === B6_APPROVED_GOVERNANCE_REVISION
      || (fixtureContext && obs.governanceRevision === FIXTURE_GOVERNANCE_PINS.governanceRevision);
    if (!okRev) contradictory.push('GOVERNANCE_REVISION_UNTRUSTED');
  }

  if (scenarioId === 'P_BIND_RELEASE') {
    for (const key of ['bindCommitted', 'releaseCommitted', 'freshContextRelease', 'fencingTokenObserved', 'leaseVersionContinuity', 'identityExact']) {
      const err = requireObservedBoolean(obs, key);
      if (err) missing.push(err);
    }
    for (const key of ['bindTxnId', 'releaseTxnId', 'operationOrder']) {
      const err = requireNonEmptyString(obs, key);
      if (err) missing.push(err);
    }
    if (obs.bindCommitted !== true || obs.releaseCommitted !== true) contradictory.push('BIND_RELEASE_NOT_BOTH_COMMITTED');
    if (obs.bindTxnId && obs.releaseTxnId && obs.bindTxnId === obs.releaseTxnId) contradictory.push('DENY_ORDER_OR_TXN');
    if (obs.operationOrder !== 'BIND_THEN_RELEASE') contradictory.push('DENY_ORDER_OR_TXN');
    if (obs.freshContextRelease !== true) contradictory.push('FRESH_CONTEXT_RELEASE_REQUIRED');
    if (obs.fencingTokenObserved !== true) contradictory.push('FENCING_TOKEN_REQUIRED');
    if (obs.leaseVersionContinuity !== true) contradictory.push('LEASE_VERSION_CONTINUITY_REQUIRED');
    if (obs.identityExact !== true) contradictory.push('DENY_IDENTITY');
  } else if (scenarioId === 'R_REPLAY') {
    for (const key of ['r1SeedCommitted', 'privateSeedCustodyBound', 'r2ProbeObserved', 'replayDeniedAttributable', 'originalPresentationPreserved']) {
      const err = requireObservedBoolean(obs, key);
      if (err) missing.push(err);
    }
    const dup = requireObservedBoolean(obs, 'duplicateInsertSuccess');
    if (dup) missing.push(dup);
    if (obs.r1SeedCommitted !== true || obs.r2ProbeObserved !== true) contradictory.push('SEED_OR_PROBE_MISSING');
    if (obs.privateSeedCustodyBound !== true) contradictory.push('PRIVATE_SEED_REQUIRED');
    if (obs.replayDeniedAttributable !== true) contradictory.push('DENY_ATTRIBUTION');
    if (obs.originalPresentationPreserved !== true) contradictory.push('ORIGINAL_PRESENTATION_PRESERVED_REQUIRED');
    if (obs.duplicateInsertSuccess !== false) contradictory.push('DUPLICATE_INSERT_MUST_BE_FALSE');
    if (obs.durablePresentedState == null || obs.durablePresentedState === '') missing.push('durablePresentedState');
    else if (obs.durablePresentedState !== 'PRESENTED') contradictory.push('DURABLE_PRESENTED_STATE_REQUIRED');
  } else if (scenarioId === 'B_ROLLBACK') {
    for (const key of ['mutationAttempted', 'mutationCompletedEvidence', 'intendedPostMutationFailure', 'helperReturned', 'boundedRollbackObserved', 'reconciliationIdentityExact']) {
      const err = requireObservedBoolean(obs, key);
      if (err) missing.push(err);
    }
    for (const key of ['commitResponse', 'rollbackResponse', 'classifiedOutcome']) {
      const err = requireNonEmptyString(obs, key);
      if (err) missing.push(err);
    }
    // Distinct enums — not one shared set.
    const COMMIT_ENUM = new Set(['OK', 'FAILED']);
    const ROLLBACK_ENUM = new Set(['OK', 'FAILED', 'NOT_ATTEMPTED']);
    const OUTCOME_ENUM = new Set(['ROLLBACK_OBSERVED', 'FAILED', 'NOT_ATTEMPTED']);
    if (typeof obs.commitResponse === 'string' && obs.commitResponse.length > 0 && !COMMIT_ENUM.has(obs.commitResponse)) {
      contradictory.push('WRONG_ENUM:commitResponse');
    }
    if (typeof obs.rollbackResponse === 'string' && obs.rollbackResponse.length > 0 && !ROLLBACK_ENUM.has(obs.rollbackResponse)) {
      contradictory.push('WRONG_ENUM:rollbackResponse');
    }
    if (typeof obs.classifiedOutcome === 'string' && obs.classifiedOutcome.length > 0 && !OUTCOME_ENUM.has(obs.classifiedOutcome)) {
      contradictory.push('WRONG_ENUM:classifiedOutcome');
    }
    if (obs.classifiedOutcome === 'COMMITTED' || obs.classifiedOutcome === 'ROLLED_BACK') {
      contradictory.push('FORBIDDEN_ENUM_CLASSIFIED_OUTCOME');
    }
    if (obs.mutationAttempted !== true) contradictory.push('MUTATION_ATTEMPTED_REQUIRED');
    if (obs.mutationCompletedEvidence !== true || obs.intendedPostMutationFailure !== true) {
      contradictory.push('MUTATION_BEFORE_INTENDED_FAILURE_REQUIRED');
    }
    if (obs.helperReturned !== true) contradictory.push('HELPER_RETURNED_REQUIRED');
    if (obs.boundedRollbackObserved !== true) contradictory.push('BOUNDED_ROLLBACK_OBSERVED_REQUIRED');
    if (obs.reconciliationIdentityExact !== true) contradictory.push('RECONCILIATION_IDENTITY_EXACT_REQUIRED');
    // Cross-field relationships for ROLLBACK_OBSERVED positive path.
    if (obs.classifiedOutcome === 'ROLLBACK_OBSERVED') {
      if (obs.commitResponse === 'OK') contradictory.push('ROLLBACK_COMMIT_OK_INCOHERENT');
      if (obs.rollbackResponse !== 'OK') contradictory.push('ROLLBACK_RESPONSE_MUST_BE_OK_WHEN_OBSERVED');
      if (obs.rollbackResponse === 'FAILED') contradictory.push('ROLLBACK_FAILED_NOT_OBSERVED');
      if (obs.rollbackResponse === 'NOT_ATTEMPTED') contradictory.push('ROLLBACK_RESPONSE_REQUIRED_WHEN_OBSERVED');
    }
    if (obs.classifiedOutcome === 'NOT_ATTEMPTED') {
      if (obs.mutationAttempted === true || obs.boundedRollbackObserved === true) {
        contradictory.push('NOT_ATTEMPTED_CONTRADICTS_MUTATION');
      }
    }
    if (obs.commitResponse === 'OK' && obs.rollbackResponse === 'NOT_ATTEMPTED'
      && obs.classifiedOutcome === 'ROLLBACK_OBSERVED') {
      contradictory.push('ROLLBACK_TXN_RELATIONSHIP_INCOHERENT');
    }
    // Valid positive coherence: FAILED commit + OK rollback + ROLLBACK_OBSERVED.
    if (obs.classifiedOutcome === 'ROLLBACK_OBSERVED' && obs.commitResponse === 'FAILED'
      && obs.rollbackResponse === 'OK'
      && obs.mutationAttempted === true && obs.boundedRollbackObserved === true) {
      // coherent — no extra reason
    }
  } else if (scenarioId === 'S_STOP') {
    for (const key of ['emergencyStopTriggered', 'checkpointAttributed', 'subsequentMutationDeniedViaAdmit', 'terminalized']) {
      const err = requireObservedBoolean(obs, key);
      if (err) missing.push(err);
    }
    const err = requireNonEmptyString(obs, 'denialReason');
    if (err) missing.push(err);
    if (obs.emergencyStopTriggered !== true || obs.checkpointAttributed !== true) contradictory.push('STOP_NOT_ATTRIBUTED');
    if (obs.subsequentMutationDeniedViaAdmit !== true) contradictory.push('DENY_ENFORCEMENT');
    if (obs.terminalized !== true) contradictory.push('TERMINALIZED_REQUIRED');
    if (obs.denialReason !== 'EMERGENCY_STOP' && obs.denialReason !== 'SUBSEQUENT_MUTATION_DENIED') {
      contradictory.push('DENY_ATTRIBUTION');
    }
  } else if (scenarioId === 'S_REVOKE') {
    for (const key of ['capabilityIdSeparated', 'ownedDurableRevokeTxn', 'revocationCommitted', 'independentRevocationReconcile', 'subsequentDenialViaCanonicalEnforcement', 'terminalized']) {
      const err = requireObservedBoolean(obs, key);
      if (err) missing.push(err);
    }
    const err = requireNonEmptyString(obs, 'denialReason');
    if (err) missing.push(err);
    if (obs.outerJtiSelected == null || obs.outerJtiSelected === '') {
      missing.push('outerJtiSelected');
    } else if (typeof obs.outerJtiSelected !== 'string') {
      contradictory.push('OUTER_JTI_SELECTED_TYPE');
    } else if (!/^[0-9a-f]{64}$/.test(obs.outerJtiSelected) && !/^[A-Z0-9_.:-]{8,128}$/.test(obs.outerJtiSelected)) {
      contradictory.push('OUTER_JTI_SELECTED_SHAPE');
    }
    const attributableRevokeDenials = new Set([
      'CAPABILITY_REVOKED',
      'SUBSEQUENT_MUTATION_DENIED',
      'OUTER_JTI_REVOKED',
      'REVOKED_OUTER_JTI',
      'DENY_REVOKED',
      'SUBSEQUENT_MUTATION_DENIED_REVOKED',
    ]);
    if (typeof obs.denialReason === 'string' && obs.denialReason.length > 0
      && !attributableRevokeDenials.has(obs.denialReason)) {
      contradictory.push('DENY_ATTRIBUTION');
    }
    if (obs.registryOnlyConsumeAsSoleProof === true) contradictory.push('REGISTRY_ONLY_CONSUME_INSUFFICIENT');
    if (obs.capabilityIdSeparated !== true) contradictory.push('CAPABILITY_ID_SEPARATED_REQUIRED');
    if (obs.ownedDurableRevokeTxn !== true) contradictory.push('OWNED_DURABLE_REVOKE_TXN_REQUIRED');
    if (obs.terminalized !== true) contradictory.push('TERMINALIZED_REQUIRED');
    if (obs.revocationCommitted !== true || obs.independentRevocationReconcile !== true) {
      contradictory.push('REVOKE_RECONCILE_REQUIRED');
    }
    if (obs.subsequentDenialViaCanonicalEnforcement !== true) contradictory.push('DENY_ENFORCEMENT');
  } else {
    return Object.freeze({ ok: false, decision: 'DENY_SCENARIO', reasons: Object.freeze(['UNKNOWN_SCENARIO']), observations: null });
  }
  if (missing.length > 0) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_MISSING_OBSERVATIONS',
      reasons: Object.freeze(missing),
      observations: null,
    });
  }
  if (contradictory.length > 0) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_CONTRADICTORY_OBSERVATIONS',
      reasons: Object.freeze(contradictory),
      observations: null,
    });
  }
  const frozen = Object.freeze({ ...obs, observationStatus: 'OBSERVED' });
  return Object.freeze({
    ok: true,
    decision: 'ALLOW_OBSERVATIONS',
    reasons: Object.freeze(['ROLE_OBSERVATIONS_VALIDATED']),
    observations: frozen,
  });
}


export function issueOwnedAuthorityConsumptionReceipt(fields, producerCtx) {
  if (!fields || fields.source !== 'AUTHORITY_CONSUMPTION_OWNER') return null;
  if (fields.callerSupplied === true || fields.transplanted === true || fields.synthetic === true) return null;
  if (fields.testOnly === true || fields.cloned === true || fields.forged === true) return null;
  if (typeof fields.scenarioId !== 'string' || typeof fields.attemptId !== 'string') return null;
  if (!/^[0-9a-f]{64}$/.test(fields.operationPlanSha256 || '')) return null;
  if (typeof fields.sessionRefCommitment !== 'string' || !/^[0-9a-f]{64}$/.test(fields.sessionRefCommitment)) return null;
  if (typeof fields.decision !== 'string' || fields.decision.length === 0) return null;
  if (typeof fields.lifecyclePhase !== 'string' || fields.lifecyclePhase.length === 0) return null;
  // F01: genuine receipts require opaque consumed observation custody — harness context alone is insufficient.
  if (!producerCtx || isBoundConsumedPrivateRoleObservation(producerCtx) !== true) return null;
  const boundMaterial = readConsumedPrivateRoleObservation(producerCtx);
  const observationBound = boundMaterial
    && boundMaterial.consumed === true
    && typeof boundMaterial.authorityCommitment === 'string'
    && /^[0-9a-f]{64}$/.test(boundMaterial.authorityCommitment)
    && boundMaterial.scenarioId === fields.scenarioId
    && boundMaterial.attemptId === fields.attemptId
    && boundMaterial.operationPlanSha256 === fields.operationPlanSha256;
  if (!observationBound) return null;
  if (boundMaterial.sessionRefCommitment
    && boundMaterial.sessionRefCommitment !== fields.sessionRefCommitment) return null;
  // F01: one-shot issuance eligibility per consumed observation token.
  const priorIssue = observationReceiptIssuanceSlots.get(producerCtx);
  if (priorIssue && priorIssue.issued === true) return null;
  const receipt = Object.freeze({ kind: 'B6_PRIVATE_AUTHORITY_CONSUMPTION_RECEIPT' });
  let observationDigest = typeof fields.observationDigest === 'string' && /^[0-9a-f]{64}$/.test(fields.observationDigest)
    ? fields.observationDigest
    : (typeof boundMaterial.observationDigest === 'string' && /^[0-9a-f]{64}$/.test(boundMaterial.observationDigest)
      ? boundMaterial.observationDigest
      : null);
  if (!observationDigest && boundMaterial.roleObservations) {
    observationDigest = sha256Utf8(stableStringifyObservations(boundMaterial.roleObservations));
  }
  if (!observationDigest || !/^[0-9a-f]{64}$/.test(observationDigest)) return null;
  const material = Object.freeze({
    scenarioId: fields.scenarioId,
    attemptId: fields.attemptId,
    operationPlanSha256: fields.operationPlanSha256,
    sessionRefCommitment: fields.sessionRefCommitment,
    decision: fields.decision,
    lifecyclePhase: fields.lifecyclePhase,
    lifecycleTerminalReason: typeof fields.lifecycleTerminalReason === 'string'
      ? fields.lifecycleTerminalReason
      : fields.decision,
    producerModule: typeof fields.producerModule === 'string' ? fields.producerModule : 'b6OwnerAuthorizedDisposableMutationRuntime',
    repository: typeof fields.repository === 'string' ? fields.repository : 'sepehrraeisi/TitanGold',
    governanceRevision: typeof fields.governanceRevision === 'string' ? fields.governanceRevision : '',
    canonicalMainSha: typeof fields.canonicalMainSha === 'string' ? fields.canonicalMainSha : '',
    rule02Blob: typeof fields.rule02Blob === 'string' ? fields.rule02Blob : '',
    observationDigest,
    roleObservations: fields.roleObservations
      ? Object.freeze(canonicalizeRoleObservations(fields.roleObservations) || fields.roleObservations)
      : Object.freeze(canonicalizeRoleObservations(boundMaterial.roleObservations) || { ...boundMaterial.roleObservations }),
    grantsAuthority: false,
    producerProvenanceClass: 'OWNED_PRIVATE_PRODUCER',
  });
  const commitment = boundMaterial.authorityCommitment;
  authorityConsumptionSlots.set(receipt, {
    used: false,
    material,
    commitment,
  });
  observationReceiptIssuanceSlots.set(producerCtx, Object.freeze({ issued: true, commitment }));
  return receipt;
}

export function readOwnedAuthorityConsumptionMaterial(receipt) {
  if (!receipt || receipt.kind !== 'B6_PRIVATE_AUTHORITY_CONSUMPTION_RECEIPT') return null;
  const slot = authorityConsumptionSlots.get(receipt);
  if (!slot || slot.used === true) return null;
  return slot.material || null;
}

export function peekOwnedAuthorityConsumptionCommitment(receipt) {
  if (!receipt || receipt.kind !== 'B6_PRIVATE_AUTHORITY_CONSUMPTION_RECEIPT') return null;
  const slot = authorityConsumptionSlots.get(receipt);
  if (!slot || slot.used === true) return null;
  return slot.commitment;
}

export function trustedAuthorityConsumptionSha256(producer) {
  if (!producer || typeof producer !== 'object' || Array.isArray(producer)) return null;
  // S01/A: label-only TRUSTED_ROUTE_PRODUCER and caller-shaped objects never confer provenance.
  if (producer.source === 'TRUSTED_ROUTE_PRODUCER') return null;
  if (producer.callerSupplied === true || producer.transplanted === true) return null;
  if (producer.kind === 'B6_PRIVATE_AUTHORITY_CONSUMPTION_RECEIPT') {
    const slot = authorityConsumptionSlots.get(producer);
    if (!slot) return null;
    return slot.commitment;
  }
  const slot = authorityConsumptionSlots.get(producer);
  if (!slot) return null;
  return slot.commitment;
}

export function canonicalScenarioSealText(body) {
  return canonicalSealBody(body);
}

function decodeSignature(signature) {
  let signatureBytes;
  try {
    signatureBytes = Buffer.from(String(signature), 'base64');
  } catch {
    signatureBytes = Buffer.alloc(0);
  }
  return signatureBytes;
}

function signatureMatches(canonical, publicKey, signature) {
  const signatureBytes = decodeSignature(signature);
  if (signatureBytes.length !== 64) return 'SIGNATURE_MALFORMED';
  if (publicKey == null) return null;
  const verified = cryptoVerify(null, Buffer.from(canonical, 'utf8'), publicKey, signatureBytes) === true;
  return verified ? null : 'SIGNATURE_MISMATCH';
}

function retainedSignatureFields(record) {
  if (!record || typeof record.signature !== 'string' || record.signature.length === 0) return {};
  const fields = { signature: record.signature };
  if (typeof record.signatureAlgorithm === 'string') fields.signatureAlgorithm = record.signatureAlgorithm;
  if (typeof record.signerKid === 'string') fields.signerKid = record.signerKid;
  return fields;
}


function sharedCanonicalScenarioBody(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return { ok: false, decision: 'DENY_SEAL', reasons: ['RECORD_REQUIRED'] };
  }
  const body = {};
  for (const key of SEAL_BODY_KEYS) body[key] = record[key];
  const owned = record.fixtureClass === 'OWNED_DOMAIN_ATTESTATION';
  if (owned || record.roleObservations != null) {
    if (!record.roleObservations || typeof record.roleObservations !== 'object' || Array.isArray(record.roleObservations)) {
      return { ok: false, decision: 'DENY_MISSING_OBSERVATIONS', reasons: ['ROLE_OBSERVATIONS_REQUIRED'] };
    }
    const validated = validateRoleObservations(record.scenarioId, record.roleObservations);
    if (validated.ok !== true) {
      return { ok: false, decision: validated.decision, reasons: validated.reasons };
    }
    if (computeObservationDigest(validated) !== record.observationDigest) {
      return { ok: false, decision: 'DENY_CONTRADICTORY_OBSERVATIONS', reasons: ['OBSERVATION_DIGEST_MISMATCH'] };
    }
    body.roleObservations = record.roleObservations;
  }
  return { ok: true, body, canonical: canonicalSealBody(body) };
}

export function verifyEphemeralCanonicalSignature(record, publicKey) {
  const nonAuthentic = {
    scenarioVerified: false,
    genuineIndependentTrust: false,
    authenticLiveAcceptance: false,
    grantsAuthority: false,
    productionAcceptance: false,
  };
  if (publicKey == null) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_EPHEMERAL_KEY_REQUIRED',
      reasons: Object.freeze(['EPHEMERAL_KEY_REQUIRED']),
      record: null,
      canonicalBody: null,
      ...nonAuthentic,
    });
  }
  const shared = sharedCanonicalScenarioBody(record);
  if (shared.ok !== true) {
    return Object.freeze({
      ok: false,
      decision: shared.decision,
      reasons: Object.freeze(shared.reasons),
      record: null,
      canonicalBody: null,
      ...nonAuthentic,
    });
  }
  if (sha256Utf8(shared.canonical) !== record.contentSha256) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_TAMPERED_CONTENT',
      reasons: Object.freeze(['CONTENT_SHA256_MISMATCH']),
      record: null,
      canonicalBody: shared.canonical,
      ...nonAuthentic,
    });
  }
  const failure = signatureMatches(shared.canonical, publicKey, record.signature);
  if (failure) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_INVALID_SIGNATURE',
      reasons: Object.freeze([failure]),
      record: null,
      canonicalBody: shared.canonical,
      ...nonAuthentic,
    });
  }
  return Object.freeze({
    ok: true,
    decision: 'ALLOW_EPHEMERAL_CANONICAL_MATH',
    reasons: Object.freeze(['EPHEMERAL_SIGNATURE_IS_NOT_GENUINE']),
    canonicalBody: shared.canonical,
    record: Object.freeze({
      ...shared.body,
      contentSha256: record.contentSha256,
      signature: record.signature,
      signatureAlgorithm: record.signatureAlgorithm || 'ed25519',
      signerKid: record.signerKid,
    }),
    ...nonAuthentic,
  });
}

function verifyIndependentlyAttestedScenario(record) {
  if (
    record.publicKey != null
    || record.trustAnchor != null
    || record.verifyKey != null
    || record.verified === true
    || record.independentlyAttested === true
  ) {
    return denySeal('DENY_WRONG_ANCHOR', ['TRUST_ANCHOR_NOT_TAKEN_FROM_RECORD']);
  }
  if (record.attestationRole !== S2_B6_SCENARIO_EVIDENCE_ATTESTATION) {
    return denySeal('DENY_WRONG_DOMAIN', ['S2_B6_SCENARIO_EVIDENCE_ATTESTATION_REQUIRED']);
  }
  if (record.schemaVersion !== B6_SCENARIO_EVIDENCE_SCHEMA_VERSION) {
    return denySeal('DENY_UNSUPPORTED_SCHEMA', ['UNKNOWN_SCHEMA_VERSION']);
  }
  if (record.authenticLiveAcceptance !== false) {
    return denySeal('DENY_AUTHENTIC_PROMOTION', ['AUTHENTIC_LIVE_ACCEPTANCE_MUST_BE_FALSE']);
  }
  if (record.grantsAuthority !== false) {
    return denySeal('DENY_GRANT', ['GRANTS_AUTHORITY_MUST_BE_FALSE']);
  }
  if (!B6_REQUIRED_CLOSEOUT_SCENARIOS.includes(record.scenarioId)) {
    return denySeal('DENY_SCENARIO', ['UNKNOWN_SCENARIO']);
  }
  if (record.programRole !== PROGRAM_ROLE_BY_SCENARIO[record.scenarioId]) {
    return denySeal('DENY_ROLE', ['PROGRAM_ROLE']);
  }
  if (!isScenarioCode(record.programId) || !isScenarioCode(record.closeoutSetId)) {
    return denySeal('DENY_PROGRAM', ['PROGRAM_OR_CLOSEOUT_REQUIRED']);
  }
  if (!isSha256Hex(record.observationDigest)) {
    return denySeal('DENY_MISSING_OBSERVATIONS', ['OBSERVATION_DIGEST_REQUIRED']);
  }
  // Malformed signatures remain attributable before semantic observation acceptance.
  if (record.signature != null) {
    const earlySig = decodeSignature(record.signature);
    if (earlySig.length !== 64) {
      return denySeal('DENY_INVALID_SIGNATURE', ['SIGNATURE_MALFORMED']);
    }
  }
  // S03/T04: unprovisioned genuine trust fails closed before accepting observation semantics.
  {
    const earlyTrust = resolveOwnedScenarioEvidenceTrust(SCENARIO_TRUST_DOMAIN);
    const earlyFixture = record.fixtureClass === 'FIXTURE_CRYPTO_NON_AUTHORITATIVE'
      || record.fixtureClass === 'FIXTURE_STRUCTURAL'
      || record.fixtureClass === 'INDEPENDENTLY_ATTESTED'
      || record.signerKid === FIXTURE_CRYPTO_KID
      || record.signerKid === SELF_OWNED_TRUST_KID
      || record.syntheticCapability === true;
    if (earlyFixture) {
      return denySeal('DENY_FIXTURE_NOT_GENUINE', ['FIXTURE_CRYPTO_IS_NOT_GENUINE_ACCEPTANCE']);
    }
    if (earlyTrust.ok !== true || earlyTrust.provisioned !== true) {
      return denySeal('DENY_TRUST_UNPROVISIONED', ['S2_B6_SCENARIO_EVIDENCE_ATTESTATION_UNPROVISIONED']);
    }
  }
  const roleObs = record.roleObservations;
  if (!roleObs || typeof roleObs !== 'object' || Array.isArray(roleObs)) {
    return denySeal('DENY_MISSING_OBSERVATIONS', ['ROLE_OBSERVATIONS_REQUIRED']);
  }
  const validatedObs = validateRoleObservations(record.scenarioId, roleObs);
  if (validatedObs.ok !== true) {
    return denySeal(validatedObs.decision, validatedObs.reasons);
  }
  const expectedDigest = computeObservationDigest(validatedObs);
  if (expectedDigest !== record.observationDigest) {
    return denySeal('DENY_CONTRADICTORY_OBSERVATIONS', ['OBSERVATION_DIGEST_MISMATCH']);
  }
  if (!isSha256Hex(record.authorityConsumptionSha256)) {
    return denySeal('DENY_AUTHORITY_CONSUMPTION', ['AUTHORITY_CONSUMPTION_REQUIRED']);
  }
  if (!isSha256Hex(record.contentSha256)) return denySeal('DENY_DIGEST', ['CONTENT_SHA256']);
  for (const key of SEAL_BODY_KEYS) {
    if (record[key] == null || record[key] === '') return denySeal('DENY_SEAL', ['MISSING_FIELD']);
  }
  const shared = sharedCanonicalScenarioBody(record);
  if (shared.ok !== true) return denySeal(shared.decision, shared.reasons);
  const body = shared.body;
  const canonical = shared.canonical;
  if (sha256Utf8(canonical) !== record.contentSha256) {
    return denySeal('DENY_TAMPERED_CONTENT', ['CONTENT_SHA256_MISMATCH']);
  }
  if (record.signatureAlgorithm != null && record.signatureAlgorithm !== 'ed25519') {
    return denySeal('DENY_UNSUPPORTED_SCHEMA', ['SIGNATURE_ALGORITHM']);
  }
  const shape = signatureMatches(canonical, null, record.signature);
  if (shape === 'SIGNATURE_MALFORMED') return denySeal('DENY_INVALID_SIGNATURE', [shape]);
  const fixtureMaterial = record.fixtureClass === 'FIXTURE_CRYPTO_NON_AUTHORITATIVE'
    || record.fixtureClass === 'FIXTURE_STRUCTURAL'
    || record.fixtureClass === 'INDEPENDENTLY_ATTESTED'
    || record.signerKid === FIXTURE_CRYPTO_KID
    || record.signerKid === SELF_OWNED_TRUST_KID
    || record.syntheticCapability === true;
  if (fixtureMaterial) {
    return denySeal('DENY_FIXTURE_NOT_GENUINE', ['FIXTURE_CRYPTO_IS_NOT_GENUINE_ACCEPTANCE']);
  }
  const trust = resolveOwnedScenarioEvidenceTrust(SCENARIO_TRUST_DOMAIN);
  if (trust.ok !== true || trust.provisioned !== true) {
    return denySeal('DENY_TRUST_UNPROVISIONED', ['S2_B6_SCENARIO_EVIDENCE_ATTESTATION_UNPROVISIONED']);
  }
  if (record.signerKid !== trust.kid) {
    return denySeal('DENY_WRONG_ANCHOR', ['SIGNER_KID_MISMATCH']);
  }
  if (record.fixtureClass !== 'OWNED_DOMAIN_ATTESTATION') {
    return denySeal('DENY_FIXTURE_CLASS', ['OWNED_DOMAIN_ATTESTATION_REQUIRED']);
  }
  const failure = signatureMatches(canonical, trust.publicKey, record.signature);
  if (failure) return denySeal('DENY_INVALID_SIGNATURE', [failure]);
  return Object.freeze({
    ok: true,
    decision: 'ALLOW_INDEPENDENT_VERIFY',
    reasons: Object.freeze(['OWNED_DOMAIN_SIGNATURE_VERIFIED']),
    record: Object.freeze({
      ...body,
      contentSha256: record.contentSha256,
      signerKid: trust.kid,
      ...retainedSignatureFields(record),
    }),
    authenticLiveAcceptance: false,
    grantsAuthority: false,
    okStructural: true,
    scenarioVerified: true,
    programStatus: 'INCOMPLETE',
    genuineIndependentTrust: true,
  });
}
function denySeal(decision, reasons) {
  return Object.freeze({
    ok: false,
    decision,
    reasons: Object.freeze(reasons),
    record: null,
    authenticLiveAcceptance: false,
    grantsAuthority: false,
    productionAcceptance: false,
    okStructural: false,
    scenarioVerified: false,
    programStatus: 'INCOMPLETE',
  });
}

/**
 * Fixture trust interface. No private key is generated.
 * Public seals keep authenticLiveAcceptance and grantsAuthority false.
 */
export function produceOwnedDomainScenarioAttestation(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return denySeal('DENY_MALFORMED', ['ATTESTATION_INPUT_REQUIRED']);
  }
  if (input.authenticLiveAcceptance === true) {
    return denySeal('DENY_AUTHENTIC_PROMOTION', ['DORMANT_ATTESTATION_CANNOT_BE_AUTHENTIC']);
  }
  if (input.grantsAuthority === true) {
    return denySeal('DENY_GRANT', ['DORMANT_ATTESTATION_GRANTS_NO_AUTHORITY']);
  }
  if (input.fixtureClass != null && input.fixtureClass !== 'OWNED_DOMAIN_ATTESTATION') {
    return denySeal('DENY_FIXTURE_CLASS', ['OWNED_DOMAIN_ATTESTATION_REQUIRED']);
  }
  const scenarioId = input.scenarioId;
  if (!B6_REQUIRED_CLOSEOUT_SCENARIOS.includes(scenarioId)) {
    return denySeal('DENY_SCENARIO', ['UNKNOWN_SCENARIO']);
  }
  // F03: bind to owned private observations from WeakMap custody — reject caller-substituted bags.
  if (!input.ownedPrivateObservationToken
    || isBoundConsumedPrivateRoleObservation(input.ownedPrivateObservationToken) !== true) {
    return denySeal('DENY_OWNED_PRIVATE_OBSERVATIONS_REQUIRED', ['OWNED_PRIVATE_OBSERVATION_TOKEN_REQUIRED']);
  }
  const boundMaterial = readConsumedPrivateRoleObservation(input.ownedPrivateObservationToken);
  if (!boundMaterial
    || boundMaterial.consumed !== true
    || !boundMaterial.roleObservations
    || boundMaterial.scenarioId !== scenarioId) {
    return denySeal('DENY_OWNED_PRIVATE_OBSERVATIONS_REQUIRED', ['OWNED_PRIVATE_OBSERVATION_MATERIAL_REQUIRED']);
  }
  if (typeof boundMaterial.authorityCommitment !== 'string'
    || !/^[0-9a-f]{64}$/.test(boundMaterial.authorityCommitment)) {
    return denySeal('DENY_AUTHORITY_CUSTODY', ['BOUND_AUTHORITY_COMMITMENT_REQUIRED']);
  }
  if (!isSha256Hex(boundMaterial.sessionRefCommitment) || !isSha256Hex(boundMaterial.operationPlanSha256)) {
    return denySeal('DENY_PIN', ['SESSION_OR_PLAN_COMMITMENT_REQUIRED']);
  }
  const validated = validateRoleObservations(scenarioId, boundMaterial.roleObservations);
  if (validated.ok !== true) {
    return denySeal(validated.decision, validated.reasons);
  }
  const attemptId = typeof boundMaterial.attemptId === 'string' && boundMaterial.attemptId.length > 0
    ? boundMaterial.attemptId
    : (typeof input.attemptId === 'string' && input.attemptId.length > 0 ? input.attemptId : '');
  if (!isAttemptToken(attemptId)) return denySeal('DENY_ATTEMPT', ['ATTEMPT_ID_REQUIRED']);
  const programId = typeof input.programId === 'string' ? input.programId : 'B6_OFFLINE_OWNED_DOMAIN_PROGRAM';
  const closeoutSetId = typeof input.closeoutSetId === 'string' ? input.closeoutSetId : 'B6_OFFLINE_OWNED_DOMAIN_CLOSEOUT';
  const lifecyclePhase = 'OWNED_DOMAIN_ATTESTATION';
  const decision = 'ALLOW_OWNED_DOMAIN_ATTESTATION';
  const observationDigest = computeObservationDigest(validated);
  const lifecycleTerminalReason = typeof input.lifecycleTerminalReason === 'string'
    && input.lifecycleTerminalReason.length > 0
    ? input.lifecycleTerminalReason
    : 'OWNED_DOMAIN_ATTESTATION_COMPLETE';
  // Bind the exact canonical validated observation body + digest into private custody once.
  const canonicalObservations = canonicalizeRoleObservations(validated.observations);
  const authorityReceipt = issueOwnedAuthorityConsumptionReceipt({
    source: 'AUTHORITY_CONSUMPTION_OWNER',
    scenarioId,
    attemptId,
    operationPlanSha256: boundMaterial.operationPlanSha256,
    sessionRefCommitment: boundMaterial.sessionRefCommitment,
    decision,
    lifecyclePhase,
    lifecycleTerminalReason,
    producerModule: 'b6OwnerAuthorizedDisposableMutationRuntime',
    governanceRevision: typeof input.governanceRevision === 'string' ? input.governanceRevision : '',
    canonicalMainSha: typeof input.canonicalMainSha === 'string' ? input.canonicalMainSha : '',
    rule02Blob: typeof input.rule02Blob === 'string' ? input.rule02Blob : '',
    observationDigest,
    roleObservations: canonicalObservations,
  }, input.ownedPrivateObservationToken);
  const authorityConsumptionSha256 = authorityReceipt
    ? peekOwnedAuthorityConsumptionCommitment(authorityReceipt)
    : null;
  if (typeof authorityConsumptionSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(authorityConsumptionSha256)) {
    return denySeal('DENY_AUTHORITY_CUSTODY', ['OWNED_AUTHORITY_RECEIPT_REQUIRED']);
  }
  const presentationIdCommitment = sha256Utf8(`PUBLIC_PRESENTATION_ABSENT:${scenarioId}:${attemptId}`);
  const presentationBindingCommitment = sha256Utf8(`PUBLIC_BINDING_ABSENT:${scenarioId}:${attemptId}`);
  const body = {
    schemaVersion: B6_SCENARIO_EVIDENCE_SCHEMA_VERSION,
    attestationRole: S2_B6_SCENARIO_EVIDENCE_ATTESTATION,
    programId,
    scenarioId,
    programRole: PROGRAM_ROLE_BY_SCENARIO[scenarioId],
    attemptId,
    sessionRefCommitment: boundMaterial.sessionRefCommitment,
    operationPlanSha256: boundMaterial.operationPlanSha256,
    closeoutSetId,
    observationDigest,
    presentationIdCommitment,
    presentationBindingCommitment,
    authorityConsumptionSha256,
    acceptanceClass: 'STRUCTURAL_CONTRACT_VALIDATION',
    authenticLiveAcceptance: false,
    grantsAuthority: false,
    lifecycleTerminalReason,
    fixtureClass: 'OWNED_DOMAIN_ATTESTATION',
    canonicalMainSha: isSha1Hex(input.canonicalMainSha) ? input.canonicalMainSha : B6_APPROVED_CANONICAL_MAIN_SHA,
    rule02Blob: isSha1Hex(input.rule02Blob) ? input.rule02Blob : B6_APPROVED_RULE02_BLOB,
    rule02Digest: isSha256Hex(input.rule02Digest) ? input.rule02Digest : B6_APPROVED_RULE02_SHA256,
    governanceRevision: isScenarioCode(input.governanceRevision)
      ? input.governanceRevision
      : B6_APPROVED_GOVERNANCE_REVISION,
    roleObservations: canonicalObservations,
  };
  const canonical = canonicalSealBody(body);
  const contentSha256 = sha256Utf8(canonical);
  // F03: no self-minted signing keys as genuine trust. Unsigned offline owned-domain record;
  // unprovisioned genuine verification remains fail-closed.
  const record = Object.freeze({
    ...body,
    contentSha256,
    producerProvenanceClass: 'OWNED_PRIVATE_PRODUCER',
  });
  return Object.freeze({
    ok: true,
    decision: 'ALLOW_OWNED_DOMAIN_ATTESTATION',
    reasons: Object.freeze(['OWNED_DOMAIN_DORMANT_ATTESTATION']),
    record,
    authorityReceipt,
    authenticLiveAcceptance: false,
    grantsAuthority: false,
    productionAcceptance: false,
    okStructural: true,
    scenarioVerified: false,
    programStatus: 'INCOMPLETE',
  });
}

export function sealScenarioEvidence(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return denySeal('DENY_MALFORMED', ['SEAL_INPUT_REQUIRED']);
  }
  if (input.authenticLiveAcceptance === true) {
    return denySeal('DENY_AUTHENTIC_PROMOTION', ['SEALED_RECORD_CANNOT_BE_AUTHENTIC']);
  }
  if (input.grantsAuthority === true) {
    return denySeal('DENY_GRANT', ['SEALED_RECORD_GRANTS_NO_AUTHORITY']);
  }
  if (input.signature != null) {
    return denySeal('DENY_TRUST_ANCHOR_UNAVAILABLE', ['NO_PRIVATE_KEY_FIXTURE_INTERFACE']);
  }
  if (input.attestationRole != null && input.attestationRole !== S2_B6_SCENARIO_EVIDENCE_ATTESTATION) {
    return denySeal('DENY_ATTESTATION_ROLE', ['S2_B6_SCENARIO_EVIDENCE_ATTESTATION_REQUIRED']);
  }
  const scenarioId = input.scenarioId;
  if (!B6_REQUIRED_CLOSEOUT_SCENARIOS.includes(scenarioId)) {
    return denySeal('DENY_SCENARIO', ['UNKNOWN_SCENARIO']);
  }
  if (!isAttemptToken(input.attemptId)) return denySeal('DENY_ATTEMPT', ['ATTEMPT_ID_REQUIRED']);
  const programId = typeof input.programId === 'string' ? input.programId : 'B6_OFFLINE_PROGRAM';
  if (!isScenarioCode(programId)) return denySeal('DENY_PROGRAM', ['PROGRAM_ID_REQUIRED']);
  const closeoutSetId = typeof input.closeoutSetId === 'string' ? input.closeoutSetId : 'B6_OFFLINE_CLOSEOUT';
  if (!isScenarioCode(closeoutSetId)) return denySeal('DENY_CLOSEOUT_SET', ['CLOSEOUT_SET_REQUIRED']);
  if (input.canonicalMainSha != null && !isSha1Hex(input.canonicalMainSha)) {
    return denySeal('DENY_PIN', ['CANONICAL_MAIN_SHA']);
  }
  if (input.rule02Blob != null && !isSha1Hex(input.rule02Blob)) return denySeal('DENY_PIN', ['RULE02_BLOB']);
  if (input.rule02Digest != null && !isSha256Hex(input.rule02Digest)) return denySeal('DENY_PIN', ['RULE02_DIGEST']);
  if (input.governanceRevision != null && !isScenarioCode(input.governanceRevision)) {
    return denySeal('DENY_PIN', ['GOVERNANCE_REVISION']);
  }
  if (input.fixtureClass != null && input.fixtureClass !== 'FIXTURE_STRUCTURAL') {
    return denySeal('DENY_FIXTURE_CLASS', ['OFFLINE_FIXTURE_STRUCTURAL_ONLY']);
  }
  let sessionRefCommitment = input.sessionRefCommitment;
  if (!isSha256Hex(sessionRefCommitment)) {
    if (typeof input.sessionRef !== 'string' || input.sessionRef.length === 0) {
      return denySeal('DENY_SESSION_COMMITMENT', ['SESSION_REF_COMMITMENT_REQUIRED']);
    }
    sessionRefCommitment = sha256Utf8(input.sessionRef);
  }
  if (!isSha256Hex(input.operationPlanSha256)) {
    return denySeal('DENY_PLAN', ['OPERATION_PLAN_SHA256_REQUIRED']);
  }
  const lifecycleTerminalReason = isScenarioCode(input.lifecycleTerminalReason)
    ? input.lifecycleTerminalReason
    : 'NOT_EXECUTED';
  let observationDigest = input.observationDigest;
  let roleObservations = null;
  if (input.roleObservations != null) {
    const validated = validateRoleObservations(scenarioId, input.roleObservations);
    if (validated.ok !== true) {
      return denySeal(validated.decision, validated.reasons);
    }
    roleObservations = validated.observations;
    observationDigest = computeObservationDigest(validated);
  }
  if (!isSha256Hex(observationDigest)) {
    return denySeal('DENY_MISSING_OBSERVATIONS', ['OBSERVATION_DIGEST_REQUIRED']);
  }
  if (!isSha256Hex(input.authorityConsumptionSha256)) {
    return denySeal('DENY_AUTHORITY_CONSUMPTION', ['TRUSTED_AUTHORITY_CONSUMPTION_REQUIRED']);
  }
  const presentationIdCommitment = isSha256Hex(input.presentationIdCommitment)
    ? input.presentationIdCommitment
    : sha256Utf8(`PUBLIC_PRESENTATION_ABSENT:${scenarioId}:${input.attemptId}`);
  const presentationBindingCommitment = isSha256Hex(input.presentationBindingCommitment)
    ? input.presentationBindingCommitment
    : sha256Utf8(`PUBLIC_BINDING_ABSENT:${scenarioId}:${input.attemptId}`);
  if (input.authorityConsumptionSha256 === presentationIdCommitment) {
    return denySeal('DENY_AUTHORITY_CONSUMPTION', ['AUTHORITY_MUST_NOT_EQUAL_PRESENTATION']);
  }
  const body = {
    schemaVersion: B6_SCENARIO_EVIDENCE_SCHEMA_VERSION,
    attestationRole: S2_B6_SCENARIO_EVIDENCE_ATTESTATION,
    programId,
    scenarioId,
    programRole: PROGRAM_ROLE_BY_SCENARIO[scenarioId],
    attemptId: input.attemptId,
    sessionRefCommitment,
    operationPlanSha256: input.operationPlanSha256,
    closeoutSetId,
    observationDigest,
    presentationIdCommitment,
    presentationBindingCommitment,
    authorityConsumptionSha256: input.authorityConsumptionSha256,
    acceptanceClass: 'STRUCTURAL_CONTRACT_VALIDATION',
    authenticLiveAcceptance: false,
    grantsAuthority: false,
    lifecycleTerminalReason,
    fixtureClass: 'FIXTURE_STRUCTURAL',
    canonicalMainSha: isSha1Hex(input.canonicalMainSha) ? input.canonicalMainSha : FIXTURE_GOVERNANCE_PINS.canonicalMainSha,
    rule02Blob: isSha1Hex(input.rule02Blob) ? input.rule02Blob : FIXTURE_GOVERNANCE_PINS.rule02Blob,
    rule02Digest: isSha256Hex(input.rule02Digest) ? input.rule02Digest : FIXTURE_GOVERNANCE_PINS.rule02Digest,
    governanceRevision: isScenarioCode(input.governanceRevision)
      ? input.governanceRevision
      : FIXTURE_GOVERNANCE_PINS.governanceRevision,
  };
  if (body.authorityConsumptionSha256 === body.presentationIdCommitment) {
    return denySeal('DENY_AUTHORITY_CONSUMPTION', ['AUTHORITY_MUST_NOT_EQUAL_PRESENTATION']);
  }
  // F04: nested roleObservations participate in deterministic signed-body retention when present.
  if (roleObservations) {
    body.roleObservations = roleObservations;
  }
  const contentSha256 = sha256Utf8(canonicalSealBody(body));
  const record = Object.freeze({
    ...body,
    contentSha256,
    ...(roleObservations ? { producerProvenanceClass: input.producerProvenanceClass || null } : {}),
  });
  return Object.freeze({
    ok: true,
    decision: 'ALLOW_FIXTURE_SEAL',
    reasons: Object.freeze(['FIXTURE_STRUCTURAL_NOT_COMPLETE']),
    record,
    authenticLiveAcceptance: false,
    grantsAuthority: false,
    okStructural: true,
    scenarioVerified: false,
    programStatus: 'INCOMPLETE',
  });
}

export function verifyScenarioEvidence(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return denySeal('DENY_SEAL', ['RECORD_REQUIRED']);
  }
  if (record.signature != null && record.signerKid === FIXTURE_CRYPTO_KID
    && record.fixtureClass === 'OWNED_DOMAIN_ATTESTATION') {
    const unsigned = { ...record };
    delete unsigned.signature;
    delete unsigned.signatureAlgorithm;
    delete unsigned.signerKid;
    const structural = verifyScenarioEvidence(unsigned);
    if (structural.ok !== true) return structural;
    const shape = signatureMatches(canonicalSealBody(structural.record), null, record.signature);
    if (shape) return denySeal('DENY_INVALID_SIGNATURE', [shape]);
    return Object.freeze({
      ...structural,
      decision: 'ALLOW_NON_AUTHENTIC_FIXTURE_SIGNATURE',
      scenarioVerified: false,
      genuineIndependentTrust: false,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      record: Object.freeze({
        ...structural.record,
        signature: record.signature,
        signatureAlgorithm: record.signatureAlgorithm || 'ed25519',
        signerKid: FIXTURE_CRYPTO_KID,
      }),
    });
  }
  if (record.signature != null && record.fixtureClass !== 'FIXTURE_STRUCTURAL') {
    return verifyIndependentlyAttestedScenario(record);
  }
  if (record.authenticLiveAcceptance !== false) {
    return denySeal('DENY_AUTHENTIC_PROMOTION', ['AUTHENTIC_LIVE_ACCEPTANCE_MUST_BE_FALSE']);
  }
  if (record.grantsAuthority !== false) {
    return denySeal('DENY_GRANT', ['GRANTS_AUTHORITY_MUST_BE_FALSE']);
  }
  if (record.attestationRole !== S2_B6_SCENARIO_EVIDENCE_ATTESTATION) {
    return denySeal('DENY_ATTESTATION_ROLE', ['S2_B6_SCENARIO_EVIDENCE_ATTESTATION_REQUIRED']);
  }
  if (record.schemaVersion !== B6_SCENARIO_EVIDENCE_SCHEMA_VERSION) {
    return denySeal('DENY_SCHEMA', ['UNKNOWN_SCHEMA_VERSION']);
  }
  if (!B6_REQUIRED_CLOSEOUT_SCENARIOS.includes(record.scenarioId)) {
    return denySeal('DENY_SCENARIO', ['UNKNOWN_SCENARIO']);
  }
  if (record.programRole !== PROGRAM_ROLE_BY_SCENARIO[record.scenarioId]) {
    return denySeal('DENY_ROLE', ['PROGRAM_ROLE']);
  }
  // Offline structural closeout accepts FIXTURE_STRUCTURAL seals and unsigned
  // OWNED_DOMAIN_ATTESTATION records produced from private owned observation custody.
  // Signed non-structural records are handled above via verifyIndependentlyAttestedScenario.
  if (record.fixtureClass !== 'FIXTURE_STRUCTURAL' && record.fixtureClass !== 'OWNED_DOMAIN_ATTESTATION') {
    return denySeal('DENY_FIXTURE_CLASS', ['FIXTURE_STRUCTURAL_OR_OWNED_DOMAIN_REQUIRED']);
  }
  if (record.acceptanceClass !== 'STRUCTURAL_CONTRACT_VALIDATION') {
    return denySeal('DENY_ACCEPTANCE_CLASS', ['STRUCTURAL_ONLY']);
  }
  if (record.fixtureClass === 'OWNED_DOMAIN_ATTESTATION') {
    if (record.producerProvenanceClass !== 'OWNED_PRIVATE_PRODUCER') {
      return denySeal('DENY_PROVENANCE', ['OWNED_PRIVATE_PRODUCER_REQUIRED']);
    }
    if (!record.roleObservations || typeof record.roleObservations !== 'object') {
      return denySeal('DENY_MISSING_OBSERVATIONS', ['ROLE_OBSERVATIONS_REQUIRED']);
    }
    const ownedObs = validateRoleObservations(record.scenarioId, record.roleObservations);
    if (ownedObs.ok !== true) {
      return denySeal(ownedObs.decision, ownedObs.reasons);
    }
  }
  if (!isSha256Hex(record.contentSha256)) return denySeal('DENY_DIGEST', ['CONTENT_SHA256']);
  for (const key of SEAL_BODY_KEYS) {
    if (record[key] == null || record[key] === '') return denySeal('DENY_SEAL', ['MISSING_FIELD']);
  }
  const shared = sharedCanonicalScenarioBody(record);
  if (shared.ok !== true) return denySeal(shared.decision, shared.reasons);
  const body = shared.body;
  if (sha256Utf8(shared.canonical) !== record.contentSha256) {
    return denySeal('DENY_DIGEST', ['CONTENT_SHA256_MISMATCH']);
  }
  if (record.signature != null) {
    const failure = signatureMatches(canonicalSealBody(body), null, record.signature);
    if (failure) return denySeal('DENY_INVALID_SIGNATURE', [failure]);
  }
  const verifyReason = record.fixtureClass === 'OWNED_DOMAIN_ATTESTATION'
    ? 'OWNED_DOMAIN_STRUCTURAL_NOT_COMPLETE'
    : 'FIXTURE_STRUCTURAL_NOT_COMPLETE';
  return Object.freeze({
    ok: true,
    decision: record.fixtureClass === 'OWNED_DOMAIN_ATTESTATION' ? 'ALLOW_OWNED_DOMAIN_VERIFY' : 'ALLOW_FIXTURE_VERIFY',
    reasons: Object.freeze([verifyReason]),
    record: Object.freeze({
      ...body,
      contentSha256: record.contentSha256,
      producerProvenanceClass: record.producerProvenanceClass || null,
      ...retainedSignatureFields(record),
    }),
    authenticLiveAcceptance: false,
    grantsAuthority: false,
    okStructural: true,
    scenarioVerified: false,
    programStatus: 'INCOMPLETE',
  });
}

function closeoutResult(ok, decision, reasons, okStructural, capability) {
  const offline = OPS_PILOT_B6_LIVE_ELIGIBILITY !== true;
  const genuine = capability
    && capability.programStatus === 'COMPLETE'
    && capability.genuineIndependentTrust === true
    && capability.fixtureDerived !== true
    && capability.syntheticCapability !== true;
  return Object.freeze({
    ok,
    decision,
    reasons: Object.freeze(reasons),
    programStatus: genuine ? 'COMPLETE' : 'INCOMPLETE',
    genuineProgramComplete: offline ? 'NOT_EXECUTED' : (genuine ? 'EXECUTED' : 'NOT_EXECUTED'),
    offlineProgramStatus: 'INCOMPLETE',
    publicSealAuthenticLiveAcceptance: false,
    publicSealGrantsAuthority: false,
    programCompleteGrantsExecutionAuthority: 'NO',
    programCompleteCapability: genuine ? 'COMPLETE' : 'INCOMPLETE',
    acceptanceClass: 'NOT_EXECUTED',
    authenticLiveAcceptance: false,
    grantsAuthority: false,
    okStructural: okStructural === true,
    scenarioVerified: genuine === true,
    scenarioBudget: 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED',
    liveEligibility: OPS_PILOT_B6_LIVE_ELIGIBILITY === true,
    genuineBranchReached: genuine === true,
  });
}
export function finalizeB6ProgramCloseout(input = {}) {
  const sealedRecords = input && Array.isArray(input.sealedRecords) ? input.sealedRecords : null;
  if (!sealedRecords) {
    return closeoutResult(false, 'DENY_CLOSEOUT', ['SEALED_RECORDS_REQUIRED'], false);
  }
  const seenScenarios = new Set();
  const seenTuples = new Set();
  const seenAttempts = new Set();
  const seenSessions = new Set();
  const seenPlans = new Set();
  let pins = null;
  for (const record of sealedRecords) {
    const check = verifyScenarioEvidence(record);
    if (check.ok !== true) return closeoutResult(false, 'DENY_SEAL', check.reasons, false);
    if (isAuthenticLiveB6Acceptance(record) === true || isAuthenticLiveB6Acceptance(check.record) === true) {
      return closeoutResult(false, 'DENY_LATCH', ['SEAL_IS_NOT_AUTHENTIC_LATCH'], false);
    }
    const row = check.record;
    if (seenScenarios.has(row.scenarioId)) {
      return closeoutResult(false, 'DENY_DUPLICATE_SCENARIO', ['DUPLICATE_SCENARIO'], false);
    }
    seenScenarios.add(row.scenarioId);
    if (seenAttempts.has(row.attemptId)) {
      return closeoutResult(false, 'DENY_CROSS_ATTEMPT_TRANSPLANT', ['ATTEMPT_REUSED'], false);
    }
    if (seenSessions.has(row.sessionRefCommitment)) {
      return closeoutResult(false, 'DENY_CROSS_ATTEMPT_TRANSPLANT', ['SESSION_REUSED'], false);
    }
    if (seenPlans.has(row.operationPlanSha256)) {
      return closeoutResult(false, 'DENY_CROSS_ATTEMPT_TRANSPLANT', ['PLAN_REUSED'], false);
    }
    seenAttempts.add(row.attemptId);
    seenSessions.add(row.sessionRefCommitment);
    seenPlans.add(row.operationPlanSha256);
    const tuple = `${row.attemptId}\n${row.sessionRefCommitment}\n${row.operationPlanSha256}`;
    if (seenTuples.has(tuple)) {
      return closeoutResult(false, 'DENY_CROSS_ATTEMPT_TRANSPLANT', ['TUPLE_NOT_DISTINCT'], false);
    }
    seenTuples.add(tuple);
    const pinKey = [
      row.programId,
      row.closeoutSetId,
      row.canonicalMainSha,
      row.rule02Blob,
      row.rule02Digest,
      row.governanceRevision,
    ].join('|');
    if (pins == null) pins = pinKey;
    else if (pins !== pinKey) return closeoutResult(false, 'DENY_PIN_SET', ['MIXED_PROGRAM_PINS'], false);
  }
  const missing = B6_REQUIRED_CLOSEOUT_SCENARIOS.filter((id) => !seenScenarios.has(id));
  const structural = missing.length === 0;
  const capability = assessB6GenuineProgramComplete(sealedRecords);
  return closeoutResult(
    true,
    'ALLOW_STRUCTURAL',
    structural
      ? ['OFFLINE_PROGRAM_INCOMPLETE', 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED']
      : ['PROGRAM_INCOMPLETE', ...missing.map((id) => `MISSING_${id}`)],
    structural,
    capability,
  );
}

export function assessB6GenuineProgramComplete(sealedRecords) {
  const trust = resolveOwnedScenarioEvidenceTrust(SCENARIO_TRUST_DOMAIN);
  if (!Array.isArray(sealedRecords)) {
    return Object.freeze({
      programStatus: 'INCOMPLETE',
      genuineProgramComplete: 'NOT_CAPABLE',
      genuineIndependentTrust: false,
      fixtureDerived: false,
      syntheticCapability: false,
      reasons: Object.freeze(['SEALED_RECORDS_REQUIRED']),
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      executed: false,
    });
  }
  const reasons = [];
  if (trust.ok !== true || trust.provisioned !== true) reasons.push('TRUST_UNPROVISIONED');
  const seenScenarios = new Set();
  const seenAttempts = new Set();
  const seenSessions = new Set();
  const seenPlans = new Set();
  const seenAuthority = new Set();
  let pins = null;
  for (const record of sealedRecords) {
    if (
      record
      && (
        record.signerKid === 'S2_B6_OWNED_SCENARIO_TRUST_V1'
        || record.signerKid === 'S2_B6_FIXTURE_CRYPTO_NOT_GENUINE'
        || record.fixtureClass === 'INDEPENDENTLY_ATTESTED'
        || record.fixtureClass === 'FIXTURE_CRYPTO_NON_AUTHORITATIVE'
        || record.fixtureClass === 'FIXTURE_STRUCTURAL'
        || record.syntheticCapability === true
      )
    ) {
      reasons.push('SYNTHETIC_OR_SELF_OWNED_TRUST');
    }
    const check = verifyScenarioEvidence(record);
    if (check.ok !== true || check.scenarioVerified !== true || check.genuineIndependentTrust !== true) {
      reasons.push('INDEPENDENT_ATTESTATION_REQUIRED');
      continue;
    }
    const row = check.record;
    if (row.fixtureClass !== 'OWNED_DOMAIN_ATTESTATION' || row.lifecycleTerminalReason === 'NOT_EXECUTED') {
      reasons.push('FIXTURE_OR_INCOMPLETE_LIFECYCLE');
    }
    if (seenScenarios.has(row.scenarioId)) reasons.push('DUPLICATE_SCENARIO');
    seenScenarios.add(row.scenarioId);
    if (seenAttempts.has(row.attemptId)) reasons.push('ATTEMPT_REUSED');
    if (seenSessions.has(row.sessionRefCommitment)) reasons.push('SESSION_REUSED');
    if (seenPlans.has(row.operationPlanSha256)) reasons.push('PLAN_REUSED');
    seenAttempts.add(row.attemptId);
    seenSessions.add(row.sessionRefCommitment);
    seenPlans.add(row.operationPlanSha256);
    const authority = row.authorityConsumptionSha256;
    if (!isSha256Hex(authority)) reasons.push('MISSING_AUTHORITY_CONSUMPTION');
    if (authority === row.presentationIdCommitment) reasons.push('AUTHORITY_SUBSTITUTED_PRESENTATION');
    if (seenAuthority.has(authority)) reasons.push('AUTHORITY_CONSUMPTION_REUSED');
    seenAuthority.add(authority);
    const pinKey = [row.programId, row.closeoutSetId, row.canonicalMainSha, row.rule02Blob, row.rule02Digest, row.governanceRevision].join('|');
    if (pins == null) pins = pinKey;
    else if (pins !== pinKey) reasons.push('MIXED_PROGRAM_PINS');
    if (!isSha256Hex(row.observationDigest)) reasons.push('MISSING_OBSERVATIONS');
    if (row.canonicalMainSha !== B6_APPROVED_CANONICAL_MAIN_SHA) reasons.push('CANONICAL_MAIN_MISMATCH');
    if (row.rule02Blob !== B6_APPROVED_RULE02_BLOB) reasons.push('RULE02_BLOB_MISMATCH');
    if (row.rule02Digest !== B6_APPROVED_RULE02_SHA256) reasons.push('RULE02_DIGEST_MISMATCH');
    if (row.governanceRevision !== B6_APPROVED_GOVERNANCE_REVISION) reasons.push('GOVERNANCE_REVISION_MISMATCH');
  }
  for (const id of B6_REQUIRED_CLOSEOUT_SCENARIOS) {
    if (!seenScenarios.has(id)) reasons.push(`MISSING_${id}`);
  }
  const unique = Object.freeze([...new Set(reasons)]);
  const complete = unique.length === 0
    && trust.provisioned === true
    && seenScenarios.size === B6_REQUIRED_CLOSEOUT_SCENARIOS.length;
  return Object.freeze({
    programStatus: complete ? 'COMPLETE' : 'INCOMPLETE',
    genuineProgramComplete: complete ? 'CAPABLE' : 'NOT_CAPABLE',
    genuineIndependentTrust: complete === true,
    fixtureDerived: false,
    syntheticCapability: false,
    reasons: unique,
    authenticLiveAcceptance: false,
    grantsAuthority: false,
    executed: false,
  });
}

export function ownedFiveRoleCompleteCapabilityRecords() {
  const scenarios = B6_REQUIRED_CLOSEOUT_SCENARIOS;
  const fixtureSignature = Buffer.alloc(64, 3).toString('base64');
  return Object.freeze(scenarios.map((scenarioId, index) => {
    const n = index + 1;
    const body = {
      schemaVersion: B6_SCENARIO_EVIDENCE_SCHEMA_VERSION,
      attestationRole: S2_B6_SCENARIO_EVIDENCE_ATTESTATION,
      programId: 'B6_OWNED_CAPABILITY_PROGRAM',
      scenarioId,
      programRole: PROGRAM_ROLE_BY_SCENARIO[scenarioId],
      attemptId: `OWNED_ATTEMPT_${scenarioId}`,
      sessionRefCommitment: sha256Utf8(`owned-session-${scenarioId}`),
      operationPlanSha256: sha256Utf8(`owned-plan-${n}`),
      closeoutSetId: 'B6_OWNED_CAPABILITY_CLOSEOUT',
      observationDigest: sha256Utf8(`owned-observation-${scenarioId}`),
      presentationIdCommitment: sha256Utf8(`owned-presentation-${scenarioId}`),
      authorityConsumptionSha256: sha256Utf8(`owned-authority-${scenarioId}`),
      presentationBindingCommitment: sha256Utf8(`owned-binding-${scenarioId}`),
      acceptanceClass: 'STRUCTURAL_CONTRACT_VALIDATION',
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      lifecycleTerminalReason: 'LIFECYCLE_COMPLETE',
      fixtureClass: 'FIXTURE_CRYPTO_NON_AUTHORITATIVE',
      canonicalMainSha: '57422305a7db3b035131bf3541704bad92840e57',
      rule02Blob: '73feaff30450d2a313eeb2c10b3a84d962baebb2',
      rule02Digest: '02f252bbe908496d0be2706134e7dc96538780ba5e6693e988c032eccb0c492e',
      governanceRevision: 'OPS_PILOT_001_S2_B6_PR361_CONSOLIDATED_EXECUTABLE_CONTRACT_CORRECTIVE_GOVERNANCE_20261204',
      syntheticCapability: true,
    };
    const canonical = canonicalSealBody(body);
    return Object.freeze({
      ...body,
      contentSha256: sha256Utf8(canonical),
      signature: fixtureSignature,
      signatureAlgorithm: 'ed25519',
      signerKid: FIXTURE_CRYPTO_KID,
    });
  }));
}
export function projectB6DualChannelStatus(source = {}) {
  const subject = source && typeof source === 'object' ? source : {};
  const authentic = OPS_PILOT_B6_LIVE_ELIGIBILITY === true
    && subject.authenticLiveAcceptance === true
    && (
      isAuthenticLiveB6Acceptance(subject) === true
      || isAuthenticLiveB6Acceptance(subject.aggregate) === true
    );
  const structural = subject.okStructural === true || subject.decision === 'ALLOW_STRUCTURAL';
  return Object.freeze({
    ok: authentic,
    okStructural: structural === true,
    scenarioVerified: false,
    authenticLiveAcceptance: authentic,
    grantsAuthority: false,
    programStatus: 'INCOMPLETE',
    scenarioBudget: 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED',
    liveEligibility: OPS_PILOT_B6_LIVE_ELIGIBILITY === true,
  });
}

export function evaluateB6SqlCountObservation(source) {
  const attempted = source && source.sqlAttempted;
  const success = source && source.sqlObservedSuccess;
  const contradictory = Number.isSafeInteger(attempted)
    && Number.isSafeInteger(success)
    && (success > attempted || attempted < 0 || success < 0);
  const counts = countedSql(source);
  if (!counts) {
    return Object.freeze({
      ok: false,
      decision: contradictory ? 'DENY_CONTRADICTORY_SQL_COUNTS' : 'DENY_MISSING_SQL_COUNTS',
      sqlAttempted: null,
      sqlObservedSuccess: null,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    });
  }
  return Object.freeze({
    ok: true,
    decision: 'SQL_COUNTS_OBSERVED',
    sqlAttempted: counts.sqlAttempted,
    sqlObservedSuccess: counts.sqlObservedSuccess,
    authenticLiveAcceptance: false,
    grantsAuthority: false,
  });
}

export function assessB6CaseOutcome(entry) {
  if (!entry || typeof entry !== 'object') {
    return Object.freeze({
      ok: false,
      decision: 'DENY_UNKNOWN_OUTCOME',
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    });
  }
  if (!caseCountsTruthful(entry)) {
    const outcome = entry.transactionOutcome;
    const decision = typeof outcome !== 'string' || !KNOWN_TRANSACTION_OUTCOMES.has(outcome)
      ? 'DENY_UNKNOWN_OUTCOME'
      : 'DENY_CONTRADICTORY_OR_NON_ACCEPTANCE';
    return Object.freeze({
      ok: false,
      decision,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    });
  }
  return Object.freeze({
    ok: true,
    decision: 'COUNTS_COHERENT',
    authenticLiveAcceptance: false,
    grantsAuthority: false,
    scenarioVerified: false,
  });
}

const lifecycleReceiptSlots = new WeakMap();

function latchProducerRow(caseId, fields) {
  const row = Object.freeze({
    producer: 'BOUNDARY_OR_LIFECYCLE',
    caseId,
    testOnly: false,
    cloned: false,
    forged: false,
    callerSupplied: false,
    ...fields,
  });
  rememberProducer(row);
  return row;
}

/**
 * Harness-only producer bag. A lookalike context is not a harness brand.
 * Caller-supplied contracts are never latched here.
 */
function planAttemptDigest(plan, identity) {
  return identity && typeof identity.operationPlanSha256 === 'string' ? identity.operationPlanSha256 : null;
}

function observedOuterConsumptionCount(meta) {
  if (!meta || meta.consumed !== true || meta.durable !== true || meta.testOnly === true) return 0;
  if (meta.trustClass !== 'OWNER_INSTALLED') return 0;
  return 1;
}

export function createHarnessBoundProducerContracts(binding, harnessCtx) {
  if (isB6HarnessInvocationContext(harnessCtx) !== true) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_HARNESS_BRAND',
      reasons: Object.freeze(['HARNESS_BRAND_REQUIRED']),
      producerContracts: null,
    });
  }
  if (!binding || typeof binding !== 'object') {
    return Object.freeze({
      ok: false,
      decision: 'DENY_BINDING',
      reasons: Object.freeze(['BINDING_REQUIRED']),
      producerContracts: null,
    });
  }
  const copiedKeys = ['attemptId', 'sessionRef', 'operationPlanSha256', 'outerConsumptionCount', 'sqlAttempted', 'sqlObservedSuccess'];
  for (const key of copiedKeys) {
    if (Object.prototype.hasOwnProperty.call(binding, key)) {
      return Object.freeze({
        ok: false,
        decision: 'DENY_COPIED_METADATA',
        reasons: Object.freeze(['COPIED_METADATA_NOT_PROVENANCE']),
        producerContracts: null,
      });
    }
  }
  const provenance = binding.provenance;
  const session = binding.session;
  const meta = getB6ConsumedProvenanceMeta(provenance);
  const plan = getB6SessionPlan(session);
  const identity = getB6SessionIdentity(session);
  if (!isGenuineConsumedB6Provenance(provenance) || !meta || meta.testOnly === true) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_PROVENANCE',
      reasons: Object.freeze(['GENUINE_CONSUMED_PROVENANCE_REQUIRED', 'COPIED_METADATA_NOT_PROVENANCE']),
      producerContracts: null,
    });
  }
  if (!plan || !identity || identity.trustClass !== 'OWNER_INSTALLED' || identity.testOnly === true) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_SESSION',
      reasons: Object.freeze(['PRIVATE_SESSION_IDENTITY_REQUIRED']),
      producerContracts: null,
    });
  }
  if (binding.plan != null && binding.plan !== plan) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_COPIED_METADATA',
      reasons: Object.freeze(['COPIED_PLAN_NOT_SESSION_PLAN']),
      producerContracts: null,
    });
  }
  if (
    meta.consumed !== true
    || meta.durable !== true
    || meta.trustClass !== 'OWNER_INSTALLED'
    || meta.jtiSha256 !== identity.jtiSha256
    || meta.operationPlanSha256 !== identity.operationPlanSha256
    || meta.operationPlanSha256 !== planAttemptDigest(plan, identity)
    || typeof plan.attemptId !== 'string'
    || plan.attemptId.length === 0
    || identity.jtiSha256 !== meta.jtiSha256
  ) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_BINDING',
      reasons: Object.freeze(['PROVENANCE_PLAN_SESSION_ATTEMPT_MISMATCH']),
      producerContracts: null,
    });
  }
  const shared = {
    attemptId: plan.attemptId,
    sessionRef: identity.jtiSha256,
    operationPlanSha256: identity.operationPlanSha256,
  };
  const outerConsumptionCount = observedOuterConsumptionCount(meta);
  const cases = Object.freeze({
    OUTER_CONSUMPTION_COUNT: latchProducerRow('OUTER_CONSUMPTION_COUNT', {
      ...shared,
      outerConsumptionCount,
      executed: true,
      copied: false,
      sqlAttempted: 0,
      sqlObservedSuccess: 0,
    }),
    LEASE_FENCING_OWNERSHIP: latchProducerRow('LEASE_FENCING_OWNERSHIP', {
      ...shared,
      executed: false,
      authorization: 'NOT_EXECUTED',
      fencingEpoch: null,
      observedLeaseVersion: null,
      sqlAttempted: 0,
      sqlObservedSuccess: 0,
    }),
    COMMITTED_OPERATIONAL_REPLAY_DENIAL: latchProducerRow('COMMITTED_OPERATIONAL_REPLAY_DENIAL', {
      ...shared,
      replayDenied: false,
      executed: false,
      authorization: 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED',
      sqlAttempted: 0,
      sqlObservedSuccess: 0,
    }),
    ATOMIC_TASK_CLAIM_LEASE_AUDIT_EVIDENCE: latchProducerRow('ATOMIC_TASK_CLAIM_LEASE_AUDIT_EVIDENCE', {
      ...shared,
      executed: false,
      authorization: 'NOT_EXECUTED',
      auditOk: false,
      evidenceOk: false,
      taskOk: false,
      leaseOk: false,
      sqlAttempted: 0,
      sqlObservedSuccess: 0,
    }),
    FAILURE_ROLLBACK_NO_UNAUTHORIZED_ROWS: latchProducerRow('FAILURE_ROLLBACK_NO_UNAUTHORIZED_ROWS', {
      ...shared,
      executed: false,
      authorization: 'NOT_EXECUTED',
      unauthorizedRowCount: null,
      sqlAttempted: 0,
      sqlObservedSuccess: 0,
    }),
    STOP_AND_REVOCATION_BEHAVIOR: latchProducerRow('STOP_AND_REVOCATION_BEHAVIOR', {
      ...shared,
      executed: false,
      stopHonored: false,
      revocationHonored: false,
      authorization: 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED',
      sqlAttempted: 0,
      sqlObservedSuccess: 0,
    }),
  });
  const bag = Object.freeze({
    producer: 'BOUNDARY_OR_LIFECYCLE',
    callerSupplied: false,
    testOnly: false,
    cloned: false,
    forged: false,
    copied: false,
    ...shared,
    cases,
  });
  rememberProducer(bag);
  return Object.freeze({ ok: true, producerContracts: bag });
}

function storeLifecycleReceipt(fields, extra = {}) {
  const receipt = Object.freeze({ kind: 'B6_PRIVATE_LIFECYCLE_RECEIPT' });
  lifecycleReceiptSlots.set(receipt, {
    used: false,
    testOnly: extra.testOnly === true,
    cloned: extra.cloned === true,
    forged: extra.forged === true,
    source: 'LIFECYCLE_OWNER',
    clientEndValidated: fields.clientEndValidated === true,
    stopValidated: fields.stopValidated === true,
    cleanupValidated: fields.cleanupValidated === true,
    attemptId: typeof fields.attemptId === 'string' ? fields.attemptId : null,
    sessionRef: typeof fields.sessionRef === 'string' ? fields.sessionRef : null,
    operationPlanSha256: typeof fields.operationPlanSha256 === 'string' ? fields.operationPlanSha256 : null,
  });
  return receipt;
}

export function issueOwnedLifecycleReceipt(fields, harnessCtx) {
  if (isB6HarnessInvocationContext(harnessCtx) !== true) return null;
  if (!fields || fields.source !== 'LIFECYCLE_OWNER') return null;
  if (fields.testOnly === true || fields.cloned === true || fields.forged === true || fields.synthetic === true) {
    return null;
  }
  return storeLifecycleReceipt(fields);
}

function issueSameModuleTestReceipt(fields) {
  return storeLifecycleReceipt(fields, { testOnly: true });
}

export function consumePrivateLifecycleReceipt(receipt) {
  if (!receipt || receipt.kind !== 'B6_PRIVATE_LIFECYCLE_RECEIPT' || receipt.cloned === true || receipt.forged === true) {
    return deny('DENY_LIFECYCLE', ['PRIVATE_RECEIPT_REQUIRED', 'CALLER_BOOLEANS_NOT_ACCEPTANCE']);
  }
  const slot = lifecycleReceiptSlots.get(receipt);
  if (!slot) {
    return deny('DENY_LIFECYCLE', ['PRIVATE_RECEIPT_REQUIRED', 'CALLER_BOOLEANS_NOT_ACCEPTANCE']);
  }
  if (slot.used === true) {
    return deny('DENY_LIFECYCLE', ['RECEIPT_ALREADY_CONSUMED']);
  }
  slot.used = true;
  if (slot.testOnly === true || slot.cloned === true || slot.forged === true) {
    return deny('DENY_FORGED_LIVE', ['FORGED_CLONED_OR_TEST_ONLY_NOT_AUTHENTIC']);
  }
  if (slot.source !== 'LIFECYCLE_OWNER') {
    return deny('DENY_LIFECYCLE', ['LIFECYCLE_PRODUCER_REQUIRED']);
  }
  if (slot.clientEndValidated !== true || slot.stopValidated !== true || slot.cleanupValidated !== true) {
    return deny('DENY_LIFECYCLE', ['CLIENT_CLOSURE_AND_TEARDOWN_REQUIRED']);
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
    attemptId: slot.attemptId,
    sessionRef: slot.sessionRef,
    operationPlanSha256: slot.operationPlanSha256,
    liveExecuted: false,
    sqlProven: false,
    authenticLiveAcceptance: false,
    testOnly: false,
    cloned: false,
    forged: false,
  });
  rememberProducer(phase);
  return phase;
}

export async function executeB6LifecycleAcceptance(lifecycle) {
  return consumePrivateLifecycleReceipt(lifecycle);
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

export function isB6CaseExecutorInstalled(caseId) {
  return typeof CASE_EXECUTORS[caseId] === 'function';
}

export function getB6RequiredSqlCaseIds() {
  return REQUIRED_SQL_CASES;
}

export function issueNonAuthenticLifecycleReceiptForTest(fields) {
  return issueSameModuleTestReceipt(fields);
}

function latchStructuralBudgetPhases(sqlPhase, lifecycle) {
  if (!sqlPhase || !lifecycle || typeof sqlPhase !== 'object' || typeof lifecycle !== 'object') return false;
  if (moduleProduced.has(sqlPhase) !== true || moduleProduced.has(lifecycle) !== true) return false;
  if (sqlPhase.cloned === true || sqlPhase.testOnly === true || sqlPhase.forged === true || sqlPhase.synthetic === true) {
    return false;
  }
  if (lifecycle.cloned === true || lifecycle.testOnly === true || lifecycle.forged === true || lifecycle.synthetic === true) {
    return false;
  }
  producerLatch.add(sqlPhase);
  producerLatch.add(lifecycle);
  return true;
}
function r8SeamPlan(attemptId) {
  return validateB6OperationPlan({
    schemaVersion: 'B6_OPERATION_PLAN_V1',
    repositoryId: 'sepehrraeisi/TitanGold',
    canonicalMainSha: '57422305a7db3b035131bf3541704bad92840e57',
    governanceRevision: 'OPS_PILOT_001_S2_B6_R2_EXACT_THIRTEEN_FILE_GOVERNANCE_20261129',
    rule02Blob: '14af10516cf0eefd924a9c8d9ce917b88caf1afb',
    rule02Digest: '54fa5171fe88c1501fe7fb15184cf75d77668676cb3f8558217e4c6693300692',
    suitePath: B6_SUITE_PATH,
    venue: 'SIMIN_HYPERV_UBUNTU_VM_TITANGOLD_S2_LAB_ONLY',
    attemptId,
    syntheticLabPrincipalId: 'p-r8',
    taskScope: ['t-r8'],
    resourceScope: ['r-r8'],
    permittedOperations: ['BIND_TASK_CLAIM_LEASE_WITH_AUDIT', 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT'],
    maxOperationCount: 2,
    allowedOrdering: ['BIND_TASK_CLAIM_LEASE_WITH_AUDIT', 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT'],
    leaseIdempotencyBindingRules: {
      failedAttemptsConsumeBudget: true,
      fencingEpochDistinctFromObservedVersion: true,
      releaseExpectedVersionSource: 'OBSERVED_LEASE_VERSION',
      bindAndReleaseUseDistinctTransactions: true,
      idempotencyBindsTaskActorResourceLease: true,
    },
    exp: Date.now() + 600000,
    expectedNegativeBoundaries: [{
      scenarioId: 'DENY_WRONG_PRINCIPAL',
      consumesAttempt: true,
      authorization: 'INCLUDED_IN_GRANT_BUDGET',
    }],
    workerMcpProductionAuthority: 'DENY',
    scenarioRole: 'P_BIND_RELEASE',
    attemptRole: 'POSITIVE_BIND_RELEASE',
    scenarioId: 'P_BIND_RELEASE',
    preExecutionReplayTargetRule: 'NOT_APPLICABLE',

  });
}

export async function assertB6R8OfflineDiscriminators() {
  const forged = await executeB6LifecycleAcceptance({
    source: 'LIFECYCLE_OWNER',
    clientEndValidated: true,
    stopValidated: true,
    cleanupValidated: true,
    attemptId: 'forged-attempt',
    sessionRef: 'forged-session',
    operationPlanSha256: 'ab'.repeat(32),
  });
  assert.equal(forged.ok, false);
  assert.equal(forged.authenticLiveAcceptance, false);
  assert.ok(forged.reasons.includes('PRIVATE_RECEIPT_REQUIRED'));
  assert.ok(forged.reasons.includes('CALLER_BOOLEANS_NOT_ACCEPTANCE'));
  const cloned = consumePrivateLifecycleReceipt({
    kind: 'B6_PRIVATE_LIFECYCLE_RECEIPT',
    cloned: true,
    clientEndValidated: true,
    stopValidated: true,
    cleanupValidated: true,
  });
  assert.equal(cloned.ok, false);
  assert.equal(cloned.authenticLiveAcceptance, false);
  const clonedCase = await produceB6SqlCaseObservation('LEASE_FENCING_OWNERSHIP', {
    cloned: true,
    session: { kind: 'CLONED_OBSERVATION' },
  });
  assert.equal(clonedCase.ok, false);
  assert.equal(clonedCase.reason, 'TEST_ONLY_NOT_AUTHENTIC');
  assert.equal(clonedCase.observation, null);

  const receipt = issueNonAuthenticLifecycleReceiptForTest({
    clientEndValidated: true,
    stopValidated: true,
    cleanupValidated: true,
    attemptId: 'once',
    sessionRef: 'once-session',
    operationPlanSha256: 'cd'.repeat(32),
  });
  const first = consumePrivateLifecycleReceipt(receipt);
  assert.equal(first.ok, false);
  assert.equal(first.authenticLiveAcceptance, false);
  assert.ok(first.reasons.includes('FORGED_CLONED_OR_TEST_ONLY_NOT_AUTHENTIC'));
  const second = consumePrivateLifecycleReceipt(receipt);
  assert.equal(second.ok, false);
  assert.ok(second.reasons.includes('RECEIPT_ALREADY_CONSUMED'));
  assert.equal(issueOwnedLifecycleReceipt({
    source: 'LIFECYCLE_OWNER',
    clientEndValidated: true,
    stopValidated: true,
    cleanupValidated: true,
    attemptId: 'x',
    sessionRef: 'y',
    operationPlanSha256: 'ef'.repeat(32),
  }, { kind: 'B6_CONNECTED_GRAPH_CONTEXT' }), null);

  const missing = await produceB6SqlCaseObservation('COMMITTED_OPERATIONAL_REPLAY_DENIAL', {
    session: { kind: 'UNBOUND' },
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'REPLAY_PRODUCER_MISSING');
  assert.equal(missing.observation ?? null, null);
  const unbound = createHarnessBoundProducerContracts({
    attemptId: 'a',
    sessionRef: 'b',
    operationPlanSha256: 'aa'.repeat(32),
    outerConsumptionCount: 1,
  }, { kind: 'B6_CONNECTED_GRAPH_CONTEXT' });
  assert.equal(unbound.ok, false);
  assert.equal(unbound.producerContracts, null);
  assert.ok(unbound.reasons.includes('HARNESS_BRAND_REQUIRED'));
  const before = getB6PositiveExecutorEntryCount();
  const callerBag = await executeB6PositiveSqlProof({
    producerContracts: {
      producer: 'BOUNDARY_OR_LIFECYCLE',
      callerSupplied: true,
      cases: {},
    },
  });
  assert.equal(callerBag.ok, false);
  assert.ok(callerBag.reasons.includes('CALLER_PRODUCER_CONTRACTS_NOT_PROOF'));
  assert.equal(getB6PositiveExecutorEntryCount(), before);

  const validated = r8SeamPlan('r8-terminal-snapshot');
  assert.equal(validated.ok, true);
  const created = createNonAuthenticB6SessionSeam(validated.plan, { seamKey: `r8-terminal-snapshot-${Date.now()}` });
  assert.equal(created.ok, true);
  const snap = captureB6TerminalEvidenceSnapshot(created.session);
  assert.equal(snap.authorization, false);
  assert.equal(snap.authenticAuthority, false);
  assert.equal(snap.attemptId, 'r8-terminal-snapshot');
  assert.equal(snap.operationPlanSha256, validated.operationPlanSha256);
  assert.equal(snap.maxOperationCount, 2);
  invalidateB6AuthorizedLabSession(created.session, 'R8_INVALIDATED');
  assert.equal(getB6SessionPlan(created.session), null);
  assert.equal(getB6SessionIdentity(created.session), null);
  assert.equal(isLiveB6AuthorizedLabSession(created.session), false);
  const read = readB6TerminalEvidenceSnapshot(created.session);
  assert.equal(read, snap);
  assert.equal(captureB6TerminalEvidenceSnapshot(created.session), snap);

  const attemptId = 'budget-attempt';
  const sessionRef = 'budget-session';
  const operationPlanSha256 = '12'.repeat(32);
  const cases = getB6RequiredSqlCaseIds().map((caseId) => {
    if (caseId === 'COMMITTED_OPERATIONAL_REPLAY_DENIAL' || caseId === 'STOP_AND_REVOCATION_BEHAVIOR') {
      return Object.freeze({
        caseId,
        passed: false,
        negativeExecuted: false,
        authorization: 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED',
        transactionOutcome: 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED',
        acceptanceKind: B6_SQL_CASE_ACCEPTANCE,
      });
    }
    return Object.freeze({
      caseId,
      passed: true,
      negativeExecuted: true,
      transactionOutcome: 'COMMITTED',
      acceptanceKind: B6_SQL_CASE_ACCEPTANCE,
    });
  });
  const sqlPhase = Object.freeze({
    ok: true,
    acceptanceClass: 'SQL_PHASE_ACCEPTANCE',
    attemptId,
    sessionRef,
    operationPlanSha256,
    testOnly: false,
    cloned: false,
    forged: false,
    synthetic: false,
    cases: Object.freeze(cases),
  });
  const lifecycle = Object.freeze({
    ok: true,
    acceptanceKind: B6_LIFECYCLE_ACCEPTANCE,
    source: 'LIFECYCLE_OWNER',
    producer: 'BOUNDARY_OR_LIFECYCLE',
    clientEndValidated: true,
    stopValidated: true,
    cleanupValidated: true,
    attemptId,
    sessionRef,
    operationPlanSha256,
    testOnly: false,
    cloned: false,
    forged: false,
    synthetic: false,
  });
  assert.equal(latchStructuralBudgetPhases(sqlPhase, lifecycle), false);
  const aggregate = finalizeB6AuthenticAggregate(sqlPhase, lifecycle);
  assert.equal(aggregate.ok, false);
  assert.equal(aggregate.authenticLiveAcceptance, false);
  assert.notEqual(aggregate.acceptanceClass, B6_ACCEPTANCE_AUTHENTIC);
  assert.equal(isAuthenticLiveB6Acceptance(aggregate), false);
  assert.equal(isAuthenticLiveB6Acceptance(aggregate.aggregate), false);
  const clonedPhase = Object.freeze({ ...sqlPhase, cloned: true });
  const testOnlyPhase = Object.freeze({ ...sqlPhase, testOnly: true });
  assert.equal(latchStructuralBudgetPhases(clonedPhase, lifecycle), false);
  assert.equal(latchStructuralBudgetPhases(testOnlyPhase, lifecycle), false);
  assert.equal(finalizeB6AuthenticAggregate(clonedPhase, lifecycle).authenticLiveAcceptance, false);
  assert.equal(finalizeB6AuthenticAggregate(testOnlyPhase, lifecycle).authenticLiveAcceptance, false);
}
