/**
 * TECP-OPS-PILOT-001 S2 B6 — authority-controlled BIND/RELEASE boundary.
 * The boundary never prepares a cluster, starts PostgreSQL, opens a client,
 * or invokes the suite. It mutates only through a privately branded owned
 * client inside one canonical transaction sequence.
 * TEST_ONLY composition calls that same sequence with an inert client and
 * cannot mint authentic acceptance.
 */

import { createHash } from 'node:crypto';
import {
  rejectCallerLeaseObject,
} from './dbIssuedLeaseContext.js';
import {
  assertB6SessionSecurityCheckpoint,
  captureB6TerminalEvidenceSnapshot,
  getB6SessionIdentity,
  getB6SessionPlan,
  invalidateB6AuthorizedLabSession,
  isLiveB6AuthorizedLabSession,
  isNonAuthenticB6SessionSeam,
  retainCommittedOperationalReplaySeedRecord,
  admitB6SessionAction,
  triggerB6SessionEmergencyStop,
  withB6AdmittedInFlight,
} from './b6AuthorizedLabSession.js';
import { encodeB6OperationId, computeOperationPlanSha256 } from './b6OperationPlan.js';
import { projectSanitizedOperationalEvidence } from './sanitizedOperationalEvidence.js';
import {
  createDurableAuthorityRegistries,
  createOfflineTestOnlyDurableRegistryDoubles,
  interpretRegistryResult,
} from './durableAuthorityRegistries.js';
import { isPrivilegedOperationalCompositionGate } from './operationalTaskLeaseAuditRepository.js';
import {
  isB6PrivatelyOwnedClient,
  OPS_PILOT_B6_LIVE_ELIGIBILITY,
  readB6LifecycleOwnedClient,
  readB6OwnedClientBinding,
} from './disposableOpsPilotDbHarness.js';
import {
  APPROVED_GOVERNANCE_REVISION as WRITE_LEASE_GOVERNANCE_REVISION,
  WRITE_LEASE_DECISIONS,
  assertOwnedWriteLeaseTransaction,
  validateWriteLease,
  withOwnedWriteLeaseTransaction,
} from '../../tecp-persistence/src/writeLeaseRepository.js';
import {
  APPROVED_GOVERNANCE_REVISION as TASK_CLAIM_GOVERNANCE_REVISION,
  bindTaskClaimLeaseInTransaction,
  releaseTaskClaimLeaseInTransaction,
} from '../../tecp-persistence/src/taskClaimLeaseRepository.js';
import {
  APPROVED_GOVERNANCE_REVISION as AUDIT_EVIDENCE_GOVERNANCE_REVISION,
  appendAuditEventInTransaction,
  appendEvidenceInTransaction,
} from '../../tecp-persistence/src/auditEvidenceRepository.js';
import { S2_OWNER_CAPABILITY_ISSUER_B6 } from '../scripts/s2Tier3OwnerCapabilityVerifier.js';

export const B6_BOUNDARY_KIND = 'AUTHORITY_CONTROLLED_OPERATIONAL_DISPATCH_BOUNDARY_V1';
export const B6_ACCEPTANCE_STRUCTURAL = 'STRUCTURAL_CONTRACT_VALIDATION';
export const B6_ACCEPTANCE_AUTHENTIC = 'AUTHENTIC_LIVE_ACCEPTANCE';
export const B6_COMMIT_OUTCOMES = Object.freeze({
  COMMITTED: 'COMMITTED',
  ROLLBACK_OBSERVED: 'ROLLBACK_OBSERVED',
  ROLLBACK_UNVERIFIED: 'ROLLBACK_UNVERIFIED',
  COMMIT_OUTCOME_UNCERTAIN: 'COMMIT_OUTCOME_UNCERTAIN',
  RECONCILIATION_UNRESOLVED: 'RECONCILIATION_UNRESOLVED',
});
export const B6_BOUNDARY_DECISIONS = Object.freeze({
  ALLOW: 'ALLOW',
  DENY_SESSION: 'DENY_SESSION',
  DENY_ADMISSION: 'DENY_ADMISSION',
  DENY_CALLER_AUTHORITY: 'DENY_CALLER_AUTHORITY',
  DENY_LEASE_FIELDS: 'DENY_LEASE_FIELDS',
  DENY_TXN: 'DENY_TXN',
  DENY_PRESENTATION: 'DENY_PRESENTATION',
  DENY_VALIDATION: 'DENY_VALIDATION',
  DENY_CROSS_TRANSACTION: 'DENY_CROSS_TRANSACTION',
  DENY_STALE_OR_FOREIGN_LEASE: 'DENY_STALE_OR_FOREIGN_LEASE',
  DENY_STOP_OR_REVOCATION: 'DENY_STOP_OR_REVOCATION',
  DENY_REPLAY: 'DENY_REPLAY',
  DENY_ROLLBACK: 'DENY_ROLLBACK',
  DENY_LIVE_ELIGIBILITY: 'DENY_LIVE_ELIGIBILITY',
  DENY_OWNED_CLIENT: 'DENY_OWNED_CLIENT',
  COMMIT_OUTCOME_UNCERTAIN: 'COMMIT_OUTCOME_UNCERTAIN',
  ROLLBACK_OBSERVED: 'ROLLBACK_OBSERVED',
  ROLLBACK_UNVERIFIED: 'ROLLBACK_UNVERIFIED',
  RECONCILIATION_UNRESOLVED: 'RECONCILIATION_UNRESOLVED',
  DENY_DEFAULT_FAIL_CLOSED: 'DENY_DEFAULT_FAIL_CLOSED',
});

export const B6_GENUINE_COMPOSITION_STEPS = Object.freeze([
  'SESSION_ADMISSION',
  'IN_FLIGHT_LEASE',
  'OWNED_CLIENT',
  'OWNED_WRITE_LEASE_TRANSACTION',
  'EMERGENCY_STOP',
  'REVOCATION',
  'PRESENTATION',
  'BIND_OR_RELEASE_SQL',
  'AUDIT',
  'EVIDENCE',
  'PRECOMMIT_STOP_AND_VALIDITY',
  'COMMIT_CLASSIFICATION',
  'PERSIST_IDS_AFTER_COMMIT',
]);

const RESOURCE_TYPE = 'B6_LAB_RESOURCE';
const persistedBySession = new WeakMap();
const testOnlyDoubles = new WeakSet();
const bindGenerationBySession = new WeakMap();
const activeOwnedClients = new WeakSet();
const commitAttemptsByDouble = new WeakMap();
const PRIVATE_REPLAY_SEED_BRAND = Symbol('b6.privateCommittedReplaySeed');
const privateCommittedReplaySeedBySession = new WeakMap();

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sha256(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex');
}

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

function transportDbInteger(parsed) {
  if (parsed <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(parsed);
  return parsed.toString();
}

function dbIntegersEqual(left, right) {
  const a = parseCanonicalDbInteger(left);
  const b = parseCanonicalDbInteger(right);
  return a != null && b != null && a === b;
}

function evidenceFor(fields) {
  return projectSanitizedOperationalEvidence({
    authenticLiveAcceptance: false,
    authenticMutationAuthority: false,
    standingAuthority: false,
    operational: false,
    ...fields,
  });
}

function deny(decision, reasons = [], extras = {}) {
  return Object.freeze({
    ok: false,
    decision,
    reasons: Object.freeze([...reasons]),
    acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
    authenticLiveAcceptance: false,
    authenticMutationAuthority: false,
    testOnly: extras.testOnly === true,
    evidence: evidenceFor({
      ok: false,
      decision,
      reasons,
      testOnly: extras.testOnly === true,
      liveEligibility: false,
      ...extras,
    }),
    result: null,
  });
}

function callerAuthorityViolation(input) {
  if (!isPlainObject(input)) return 'INPUT_REQUIRED';
  const forbidden = [
    'sql', 'query', 'queryText', 'statement', 'rawSql', 'client', 'dbClient',
    'callback', 'execute', 'work', 'clientFactory', 'openOwnedTransaction',
    'commitOwnedTransaction', 'rollbackOwnedTransaction', 'persistBindMutation',
    'persistReleaseMutation', 'persistAuditEvidenceAtomic',
    'consumeOperationPresentationInTransaction', 'checkStopAndRevocation',
    'validatePersistedLeaseInTransaction', 'assertInnerOperationalAuthority',
    'transactionHandle', 'priorTransactionHandle', 'bindTransactionHandle',
    'persistenceImplementation', 'deps', 'canonicalDbResult',
  ];
  for (const key of forbidden) {
    if (input[key] != null) return `CALLER_${key.toUpperCase()}`;
  }
  if (typeof input.callback === 'function' || typeof input.execute === 'function') {
    return 'CALLER_CALLBACK';
  }
  if (input.trustedValidateWriteLease === true) return 'CALLER_FORGED_VALIDATION_MARKER';
  if (isPrivilegedOperationalCompositionGate(input.compositionGate)) {
    return 'CALLER_COMPOSITION_GATE';
  }
  if (input.lease != null || input.writeLease != null) return 'CALLER_LEASE_OBJECT';
  return null;
}

/**
 * Inner presentation id. Distinct from the outer grant jti, the outer consume,
 * the session, and any TEST_ONLY label.
 */
function innerPresentationId(identity, action, attemptNumber, authentic) {
  if (authentic === true && identity && typeof identity.capabilityId === 'string') {
    return encodeB6OperationId([
      'INNER_PRESENTATION',
      identity.capabilityId,
      action,
      String(attemptNumber),
    ]);
  }
  return encodeB6OperationId([
    'TEST_ONLY_INNER_PRESENTATION',
    action,
    String(attemptNumber),
    'NOT_A_GRANT',
  ]);
}

function registryScope(plan) {
  return Object.freeze({
    issuerId: S2_OWNER_CAPABILITY_ISSUER_B6,
    audience: plan.venue,
    governanceRevision: plan.governanceRevision,
  });
}

function codedFailure(code, reasons) {
  const error = new Error(code);
  error.publicCode = code;
  if (Array.isArray(reasons)) error.publicReasons = reasons;
  return error;
}

const WRITE_LEASE_BOUNDARY_DENIAL_CODES = Object.freeze([
  WRITE_LEASE_DECISIONS.DENY_CLIENT_NOT_IDLE,
  WRITE_LEASE_DECISIONS.DENY_TRANSACTION_STATUS_UNVERIFIABLE,
  WRITE_LEASE_DECISIONS.DENY_NO_TRANSACTION_OWNERSHIP,
]);

function compositionSoftDenialReasons(result, fallback) {
  if (result && typeof result.decision === 'string' && result.decision.length > 0) {
    return [result.decision];
  }
  if (result && Array.isArray(result.reasons) && result.reasons.length > 0) {
    return result.reasons.filter((r) => typeof r === 'string' && r.length > 0);
  }
  return [fallback];
}

function recordPersisted(session, ids, meta) {
  const frozen = Object.freeze({
    leaseId: String(ids.leaseId),
    taskId: String(ids.taskId),
    claimId: String(ids.claimId),
    fencingEpoch: ids.fencingEpoch,
    observedLeaseVersion: ids.observedLeaseVersion,
    bindExpectedVersion: ids.observedLeaseVersion,
    observedLeaseVersionSource: 'LEASE_VERSION_COLUMN',
    resourceId: String(ids.resourceId),
    testOnly: meta.testOnly === true,
    authentic: meta.authentic === true,
    source: meta.source,
  });
  persistedBySession.set(session, frozen);
  return Object.freeze({ ...frozen });
}

export function getAuthorityControlledPersistedBindings(session) {
  const stored = persistedBySession.get(session);
  if (!stored) return null;
  return Object.freeze({ ...stored });
}

/**
 * Commit classification from the owned-transaction helper plus a read-only
 * observation. withOwnedWriteLeaseTransaction does not report whether ROLLBACK
 * succeeded. workFinished alone is not a commit proof. No retry is implied.
 */
export function classifyB6CommitOutcome(observation) {
  if (!observation || typeof observation !== 'object' || Array.isArray(observation)) {
    return B6_COMMIT_OUTCOMES.COMMIT_OUTCOME_UNCERTAIN;
  }
  if (observation.malformedSql === true || observation.sqlBound === false) {
    return observation.workCompleted === true
      ? B6_COMMIT_OUTCOMES.COMMIT_OUTCOME_UNCERTAIN
      : B6_COMMIT_OUTCOMES.ROLLBACK_UNVERIFIED;
  }
  const helperReturned = observation?.helperReturned === true;
  const workCompleted = observation?.workCompleted === true;
  const read = identityState(observation?.readOnlyObservation);
  const rollbackOk = observation?.rollbackResponse === 'OK';
  const rollbackFailed = observation?.rollbackResponse === 'FAILED';
  const commitResponseFailed = observation?.commitResponseFailed === true || helperReturned !== true;
  // Identity mismatch on a PRESENT row is unresolved; ABSENT empty rows are not identityExact.
  if (observation.reconciliationIdentityExact === false && read === 'PRESENT') {
    return B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED;
  }
  if (helperReturned && workCompleted && read === 'PRESENT' && commitResponseFailed !== true) {
    return B6_COMMIT_OUTCOMES.COMMITTED;
  }
  if (helperReturned && workCompleted && read === 'ABSENT') {
    return B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED;
  }
  if (helperReturned && workCompleted) {
    return B6_COMMIT_OUTCOMES.COMMIT_OUTCOME_UNCERTAIN;
  }
  if (workCompleted && helperReturned !== true) {
    // R01: verified rollback requires completed mutation, OK rollback response, and ABSENT read.
    if (rollbackOk && read === 'ABSENT') {
      return B6_COMMIT_OUTCOMES.ROLLBACK_OBSERVED;
    }
    if (rollbackOk && read === 'PRESENT') return B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED;
    if (rollbackFailed) return B6_COMMIT_OUTCOMES.ROLLBACK_UNVERIFIED;
    return B6_COMMIT_OUTCOMES.COMMIT_OUTCOME_UNCERTAIN;
  }
  if (commitResponseFailed && workCompleted && read !== 'ABSENT') {
    return B6_COMMIT_OUTCOMES.COMMIT_OUTCOME_UNCERTAIN;
  }
  if (helperReturned && read === 'ABSENT') {
    return B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED;
  }
  if (!workCompleted && rollbackFailed) return B6_COMMIT_OUTCOMES.ROLLBACK_UNVERIFIED;
  // R01: absence alone is not rollback proof — require completed mutation + OK rollback.
  if (!workCompleted && read === 'ABSENT') return B6_COMMIT_OUTCOMES.ROLLBACK_UNVERIFIED;
  if (!workCompleted && read === 'PRESENT') return B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED;
  if (!workCompleted) return B6_COMMIT_OUTCOMES.ROLLBACK_UNVERIFIED;
  if (read === 'ABSENT') return B6_COMMIT_OUTCOMES.COMMIT_OUTCOME_UNCERTAIN;
  if (read === 'PRESENT') return B6_COMMIT_OUTCOMES.COMMIT_OUTCOME_UNCERTAIN;
  return B6_COMMIT_OUTCOMES.COMMIT_OUTCOME_UNCERTAIN;
}

function internalBindInput(plan, request, identity, attemptNumber) {
  const seed = sha256(`${identity?.capabilityId || 'TEST_ONLY'}|BIND|${attemptNumber}|${plan.attemptId}`);
  return Object.freeze({
    taskId: request.taskId,
    actorId: request.principalId,
    resourceType: RESOURCE_TYPE,
    resourceKey: request.resourceId,
    claimKey: `b6-claim-${seed.slice(0, 24)}`,
    leaseKey: `b6-lease-${seed.slice(24, 48)}`,
    governanceRevision: TASK_CLAIM_GOVERNANCE_REVISION,
    compositionIdempotencyKey: `b6-comp-${seed.slice(0, 32)}`,
    leaseIdempotencyKey: `b6-idem-${seed.slice(32, 64)}`,
    ttlMs: Math.max(1, plan.exp - Date.now()),
  });
}

function internalAuditInput(plan, request, action, attemptNumber) {
  const seed = sha256(`${plan.attemptId}|${action}|${attemptNumber}|AUDIT`);
  return Object.freeze({
    eventId: `b6-audit-${seed.slice(0, 32)}`,
    eventType: action === 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT' ? 'B6_BIND' : 'B6_RELEASE',
    taskId: request.taskId,
    actorId: request.principalId,
    governanceRevision: AUDIT_EVIDENCE_GOVERNANCE_REVISION,
    idempotencyKey: `b6-audit-idem-${seed.slice(32, 64)}`,
  });
}

function internalEvidenceInput(plan, request, action, attemptNumber) {
  const seed = sha256(`${plan.attemptId}|${action}|${attemptNumber}|EVIDENCE`);
  return Object.freeze({
    evidenceId: `b6-evidence-${seed.slice(0, 32)}`,
    taskId: request.taskId,
    actorId: request.principalId,
    governanceRevision: AUDIT_EVIDENCE_GOVERNANCE_REVISION,
    evidenceType: action === 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT' ? 'B6_BIND' : 'B6_RELEASE',
    evidenceRef: `b6-ref-${seed.slice(0, 24)}`,
    idempotencyKey: `b6-ev-idem-${seed.slice(32, 64)}`,
  });
}

function idsFromBindResult(bind, request) {
  const lease = bind?.lease || null;
  const claim = bind?.claim || null;
  const task = bind?.task || null;
  const leaseId = lease?.leaseKey;
  const claimId = claim?.claimKey;
  const taskId = task?.taskId || request.taskId;
  const fencingParsed = parseCanonicalDbInteger(lease?.fencingEpoch);
  const versionParsed = parseCanonicalDbInteger(lease?.version);
  if (!leaseId || !claimId || !taskId) return null;
  if (fencingParsed == null || versionParsed == null) return null;
  const fencingEpoch = transportDbInteger(fencingParsed);
  const observedLeaseVersion = transportDbInteger(versionParsed);
  return {
    leaseId,
    claimId,
    taskId,
    fencingEpoch,
    observedLeaseVersion,
    observedLeaseVersionSource: 'LEASE_VERSION_COLUMN',
    resourceId: request.resourceId,
  };
}

async function awaitRegistry(resultPromise) {
  const resolved = await resultPromise;
  if (resolved == null || typeof resolved !== 'object' || typeof resolved.then === 'function') {
    return { ok: false, decision: 'DENY_PRESENTATION', reasons: ['REGISTRY_PROMISE_NOT_A_DECISION'] };
  }
  return interpretRegistryResult(resolved);
}

async function readOnlyRowObservation(client, sql, params) {
  try {
    const res = await client.query(sql, params);
    if (!res || !Number.isSafeInteger(res.rowCount)) return 'UNAVAILABLE';
    return res.rowCount === 0 ? 'ABSENT' : 'PRESENT';
  } catch {
    return 'UNAVAILABLE';
  }
}

function outcomeDecision(outcome) {
  if (outcome === B6_COMMIT_OUTCOMES.COMMITTED) return B6_BOUNDARY_DECISIONS.ALLOW;
  if (B6_BOUNDARY_DECISIONS[outcome]) return B6_BOUNDARY_DECISIONS[outcome];
  return B6_BOUNDARY_DECISIONS.DENY_DEFAULT_FAIL_CLOSED;
}

export async function enforceFinalPreCommitCheckpoint(session, registries, jti, plan) {
  const revoked = await awaitRegistry(registries.isRevoked(jti, registryScope(plan)));
  if (!revoked.ok) {
    const attributed = attributedRevocationResult(revoked);
    if (attributed) return { ok: false, code: 'DENY_REVOKED', reasons: attributed.reasons };
    return { ok: false, code: 'DENY_STOP_OR_REVOCATION' };
  }
  const identity = getB6SessionIdentity(session);
  if (identity && typeof identity.jtiSha256 === 'string' && identity.jtiSha256.length === 64) {
    const outerGate = await enforceOuterJtiRevocationGate(registries, identity, plan);
    if (outerGate.ok !== true) {
      if (outerGate.attributedRevocation === true) {
        return { ok: false, code: 'DENY_REVOKED', reasons: outerGate.reasons };
      }
      return { ok: false, code: outerGate.decision || 'DENY_STOP_OR_REVOCATION', reasons: outerGate.reasons };
    }
  }
  const stop = assertB6SessionSecurityCheckpoint(session);
  if (!stop.ok) return { ok: false, code: 'DENY_STOP_OR_REVOCATION' };
  if (!plan || !Number.isSafeInteger(stop.now) || !Number.isSafeInteger(plan.exp) || plan.exp <= stop.now) {
    return { ok: false, code: 'DENY_STOP_OR_REVOCATION' };
  }
  if (identity && (!Number.isSafeInteger(identity.expiry) || identity.expiry <= stop.now)) {
    return { ok: false, code: 'DENY_STOP_OR_REVOCATION' };
  }
  return { ok: true, now: stop.now };
}

function normalizeReleasedAt(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === 'string' && value.trim().length > 0 && Number.isFinite(Date.parse(value))) {
    return value;
  }
  return null;
}

function emptyLeaseIdentity(state) {
  return {
    state,
    identity: null,
    fencingEpoch: null,
    version: null,
    status: null,
    releasedAt: null,
  };
}

async function readLeaseIdentity(client, leaseKey) {
  try {
    const res = await client.query(
      'SELECT lease_key, fencing_epoch, version, status, released_at FROM dlp_write_lease WHERE lease_key = $1',
      [leaseKey],
    );
    if (!res || !Number.isSafeInteger(res.rowCount)) return emptyLeaseIdentity('UNAVAILABLE');
    if (res.rowCount === 0) return emptyLeaseIdentity('ABSENT');
    const row = Array.isArray(res.rows) ? (res.rows[0] || {}) : {};
    const identity = typeof row.lease_key === 'string' && row.lease_key.length > 0 ? row.lease_key : null;
    const fencingParsed = parseCanonicalDbInteger(row.fencing_epoch);
    const versionParsed = parseCanonicalDbInteger(row.version);
    return {
      state: 'PRESENT',
      identity,
      fencingEpoch: fencingParsed == null ? null : transportDbInteger(fencingParsed),
      version: versionParsed == null ? null : transportDbInteger(versionParsed),
      status: typeof row.status === 'string' && row.status.length > 0 ? row.status : null,
      releasedAt: normalizeReleasedAt(row.released_at),
    };
  } catch {
    return emptyLeaseIdentity('UNAVAILABLE');
  }
}

async function observeB6CommitIdentities(client, captured) {
  if (!captured) {
    return {
      presentation: { state: 'UNAVAILABLE', identity: null },
      task: { state: 'UNAVAILABLE', identity: null },
      claim: { state: 'UNAVAILABLE', identity: null },
      lease: { state: 'UNAVAILABLE', identity: null, fencingEpoch: null, version: null },
      audit: { state: 'UNAVAILABLE', identity: null },
      evidence: { state: 'UNAVAILABLE', identity: null },
    };
  }
  const presentationState = await readOnlyRowObservation(
    client,
    'SELECT 1 AS present FROM tecp_ops_authority_jti_presentation WHERE jti = $1',
    [captured.presentationId],
  );
  const taskState = await readOnlyRowObservation(
    client,
    'SELECT 1 AS present FROM dlp_task WHERE task_id = $1',
    [captured.taskId],
  );
  const claimState = await readOnlyRowObservation(
    client,
    'SELECT 1 AS present FROM dlp_task_claim WHERE claim_key = $1',
    [captured.claimKey],
  );
  const lease = await readLeaseIdentity(client, captured.leaseKey);
  const auditState = await readOnlyRowObservation(
    client,
    'SELECT 1 AS present FROM dlp_audit_event WHERE event_id = $1 AND idempotency_key = $2',
    [captured.auditEventId, captured.auditIdempotencyKey],
  );
  const evidenceState = await readOnlyRowObservation(
    client,
    'SELECT 1 AS present FROM dlp_evidence_fact WHERE evidence_id = $1 AND idempotency_key = $2',
    [captured.evidenceId, captured.evidenceIdempotencyKey],
  );
  return {
    presentation: { state: presentationState, identity: captured.presentationId },
    task: { state: taskState, identity: captured.taskId },
    claim: { state: claimState, identity: captured.claimKey },
    lease,
    audit: { state: auditState, identity: captured.auditEventId },
    evidence: { state: evidenceState, identity: captured.evidenceId },
  };
}

function identityState(value) {
  if (value === 'PRESENT' || value === 'ABSENT' || value === 'UNAVAILABLE') return value;
  if (value && typeof value === 'object') {
    if (value.state === 'PRESENT' || value.state === 'ABSENT' || value.state === 'UNAVAILABLE') {
      return value.state;
    }
  }
  return 'UNAVAILABLE';
}

function identityConflict(observation, leaseRow) {
  const ids = observation && typeof observation.identities === 'object' ? observation.identities : null;
  const lease = leaseRow && typeof leaseRow === 'object' ? leaseRow : null;
  if (
    typeof ids?.leaseKey === 'string'
    && typeof lease?.identity === 'string'
    && ids.leaseKey !== lease.identity
  ) {
    return true;
  }
  return false;
}

function operationLeaseFacts(observation, leaseRow) {
  const ids = observation && typeof observation.identities === 'object' ? observation.identities : null;
  const lease = leaseRow && typeof leaseRow === 'object' ? leaseRow : null;
  const fencingParsed = parseCanonicalDbInteger(lease?.fencingEpoch) ?? parseCanonicalDbInteger(ids?.fencingEpoch);
  const versionParsed = parseCanonicalDbInteger(lease?.version);
  const fencing = fencingParsed == null ? null : transportDbInteger(fencingParsed);
  const version = versionParsed == null ? null : transportDbInteger(versionParsed);
  const leaseKey = typeof ids?.leaseKey === 'string' ? ids.leaseKey : null;
  const leaseIdentity = typeof lease?.identity === 'string' ? lease.identity : null;
  return { fencing, version, leaseKey, leaseIdentity };
}

function operationStates(rows) {
  const keys = ['presentation', 'task', 'claim', 'lease', 'audit', 'evidence'];
  if (!rows || typeof rows !== 'object') return null;
  return keys.map((key) => identityState(rows[key]));
}

function leaseCarriesCanonicalFacts(lease) {
  return lease != null
    && typeof lease === 'object'
    && parseCanonicalDbInteger(lease.fencingEpoch) != null
    && parseCanonicalDbInteger(lease.version) != null;
}

function prestateAllowsBind(pre) {
  if (!pre || typeof pre !== 'object') return false;
  const task = identityState(pre.task);
  if (task !== 'ABSENT' && task !== 'PRESENT') return false;
  for (const key of ['presentation', 'claim', 'lease', 'audit', 'evidence']) {
    if (identityState(pre[key]) !== 'ABSENT') return false;
  }
  return true;
}

function classifyOperationSpecificReconciliation(observation) {
  const post = operationStates(observation?.observed);
  if (!post) return B6_COMMIT_OUTCOMES.COMMIT_OUTCOME_UNCERTAIN;
  const workCompleted = observation.workCompleted === true;
  const helperReturned = observation.helperReturned === true;
  if (post.some((state) => state === 'UNAVAILABLE')) {
    return workCompleted
      ? B6_COMMIT_OUTCOMES.COMMIT_OUTCOME_UNCERTAIN
      : B6_COMMIT_OUTCOMES.ROLLBACK_UNVERIFIED;
  }
  const taskOnly = identityState(observation.observed.task) === 'PRESENT'
    && ['presentation', 'claim', 'lease', 'audit', 'evidence'].every(
      (key) => identityState(observation.observed[key]) === 'ABSENT',
    );
  if (taskOnly) return B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED;
  const allAbsent = post.every((state) => state === 'ABSENT');
  const allPresent = post.every((state) => state === 'PRESENT');
  const commitFailed = observation.commitResponseFailed === true || helperReturned !== true;
  if (commitFailed) {
    if (!workCompleted && allAbsent) return B6_COMMIT_OUTCOMES.ROLLBACK_OBSERVED;
    if (workCompleted && allAbsent) return B6_COMMIT_OUTCOMES.COMMIT_OUTCOME_UNCERTAIN;
    return B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED;
  }
  const facts = operationLeaseFacts(observation, observation.observed.lease);
  const identityOk = parseCanonicalDbInteger(facts.fencing) != null
    && parseCanonicalDbInteger(facts.version) != null
    && (facts.leaseKey == null || facts.leaseIdentity == null || facts.leaseKey === facts.leaseIdentity);
  if (observation.action === 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT') {
    const pre = observation.prestate;
    const preClean = prestateAllowsBind(pre);
    if (preClean && allPresent && identityOk && workCompleted && helperReturned) {
      return B6_COMMIT_OUTCOMES.COMMITTED;
    }
    return B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED;
  }
  if (observation.action === 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT') {
    const preLease = observation.prestate && observation.prestate.lease;
    const preVersion = parseCanonicalDbInteger(preLease?.version);
    const preEpoch = parseCanonicalDbInteger(preLease?.fencingEpoch);
    const postLease = observation.observed.lease;
    const leaseState = identityState(postLease);
    const auditOk = identityState(observation.observed.audit) === 'PRESENT'
      && identityState(observation.observed.evidence) === 'PRESENT';
    const prePresent = preLease != null && identityState(preLease) === 'PRESENT';
    if (leaseState === 'UNAVAILABLE') {
      return workCompleted
        ? B6_COMMIT_OUTCOMES.COMMIT_OUTCOME_UNCERTAIN
        : B6_COMMIT_OUTCOMES.ROLLBACK_UNVERIFIED;
    }
    if (leaseState === 'ABSENT' || leaseState !== 'PRESENT') {
      return B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED;
    }
    const status = typeof postLease?.status === 'string' ? postLease.status : null;
    const releasedAt = normalizeReleasedAt(postLease?.releasedAt);
    const postVersion = parseCanonicalDbInteger(facts.version);
    const postEpoch = parseCanonicalDbInteger(facts.fencing);
    const versionChanged = preVersion != null && postVersion != null && postVersion === preVersion + 1n;
    const epochPreserved = postEpoch != null && preEpoch != null && postEpoch === preEpoch;
    const ids = observation.identities && typeof observation.identities === 'object' ? observation.identities : {};
    const expectedTask = typeof ids.taskId === 'string' ? ids.taskId : null;
    const expectedClaim = typeof ids.claimId === 'string'
      ? ids.claimId
      : (typeof ids.claimKey === 'string' ? ids.claimKey : null);
    const taskIdentity = observation.observed?.task?.identity;
    const claimIdentity = observation.observed?.claim?.identity;
    const taskRelated = identityState(observation.observed.task) === 'PRESENT'
      && typeof taskIdentity === 'string'
      && taskIdentity.length > 0
      && (expectedTask == null || taskIdentity === expectedTask);
    const claimRelated = identityState(observation.observed.claim) === 'PRESENT'
      && typeof claimIdentity === 'string'
      && claimIdentity.length > 0
      && (expectedClaim == null || claimIdentity === expectedClaim);
    const attemptBound = typeof observation.attemptId === 'string'
      && observation.attemptId.length > 0
      && typeof observation.sessionRef === 'string'
      && observation.sessionRef.length > 0;
    const identityExact = typeof facts.leaseKey === 'string'
      && facts.leaseKey.length > 0
      && typeof facts.leaseIdentity === 'string'
      && facts.leaseKey === facts.leaseIdentity;
    if (versionChanged && status !== 'RELEASED') {
      return B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED;
    }
    const released = status === 'RELEASED'
      && releasedAt != null
      && versionChanged
      && epochPreserved
      && identityExact;
    if (
      released
      && auditOk
      && identityOk
      && prePresent
      && taskRelated
      && claimRelated
      && attemptBound
      && workCompleted
      && helperReturned
    ) {
      return B6_COMMIT_OUTCOMES.COMMITTED;
    }
    return B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED;
  }
  return B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED;
}

export function classifyB6IdentityReconciliation(observation) {
  if (observation && typeof observation.action === 'string') {
    return classifyOperationSpecificReconciliation(observation);
  }
  const rows = observation?.observed;
  if (!rows || typeof rows !== 'object') {
    return B6_COMMIT_OUTCOMES.COMMIT_OUTCOME_UNCERTAIN;
  }
  const keys = ['presentation', 'task', 'claim', 'lease', 'audit', 'evidence'];
  const states = keys.map((key) => identityState(rows[key]));
  if (states.length === 0 || states.some((state) => state === 'UNAVAILABLE')) {
    return observation.workCompleted === true
      ? B6_COMMIT_OUTCOMES.COMMIT_OUTCOME_UNCERTAIN
      : B6_COMMIT_OUTCOMES.ROLLBACK_UNVERIFIED;
  }
  const taskOnly = identityState(rows.task) === 'PRESENT'
    && ['presentation', 'claim', 'lease', 'audit', 'evidence'].every((key) => identityState(rows[key]) === 'ABSENT');
  if (taskOnly) return B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED;
  const allAbsent = states.every((state) => state === 'ABSENT');
  const allPresent = states.every((state) => state === 'PRESENT');
  if (allAbsent && observation.workCompleted !== true) return B6_COMMIT_OUTCOMES.ROLLBACK_OBSERVED;
  if (
    allPresent
    && observation.helperReturned === true
    && observation.workCompleted === true
  ) {
    const preOk = observation.prestate
      ? prestateAllowsBind(observation.prestate)
      : observation.baselineAllAbsent === true;
    if (!preOk) return B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED;
    if (!leaseCarriesCanonicalFacts(rows.lease)) {
      return B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED;
    }
    if (identityConflict(observation, rows.lease)) {
      return B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED;
    }
    return B6_COMMIT_OUTCOMES.COMMITTED;
  }
  if (!allAbsent && !allPresent) return B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED;
  if (observation.workCompleted === true && !allPresent) return B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED;
  return B6_COMMIT_OUTCOMES.COMMIT_OUTCOME_UNCERTAIN;
}


function instrumentClientSql(client) {
  const counts = { sqlAttempted: 0, sqlObservedSuccess: 0 };
  if (!client || typeof client.query !== 'function') {
    return {
      get sqlAttempted() { return 0; },
      get sqlObservedSuccess() { return 0; },
      restore() {},
    };
  }
  const original = client.query;
  client.query = async function instrumentedQuery(...args) {
    counts.sqlAttempted += 1;
    const result = await original.apply(this, args);
    counts.sqlObservedSuccess += 1;
    return result;
  };
  return {
    get sqlAttempted() { return counts.sqlAttempted; },
    get sqlObservedSuccess() { return counts.sqlObservedSuccess; },
    restore() { client.query = original; },
  };
}


/**
 * F05: production-shared PRE-phase outer-JTI admission gate used by
 * executeCanonicalMutationSequence. Subsequent revoke denial must go through
 * this same function (or the full sequence) — not a free-standing duplicate call.
 */
async function assertCanonicalMutationOuterJtiAdmission(registries, identity, plan) {
  if (!(identity && typeof identity.jtiSha256 === 'string' && identity.jtiSha256.length === 64)) {
    return Object.freeze({ ok: true, skipped: true });
  }
  const outerGate = await enforceOuterJtiRevocationGate(registries, identity, plan);
  if (outerGate.ok === true) {
    return Object.freeze({ ok: true, skipped: false });
  }
  if (outerGate.attributedRevocation === true) {
    throw codedFailure('DENY_REVOKED', outerGate.reasons);
  }
  throw codedFailure(
    outerGate.decision === 'DENY_REVOKED' ? 'DENY_REVOKED' : 'DENY_STOP_OR_REVOCATION',
    outerGate.reasons,
  );
}

async function executeCanonicalMutationSequence(spec) {
  const {
    session,
    request,
    admission,
    action,
    authentic,
    client,
    registries,
    deferGate,
  } = spec;
  const testOnly = authentic !== true;
  if (deferGate) await deferGate;
  const stop = assertB6SessionSecurityCheckpoint(session);
  if (!stop.ok) {
    triggerB6SessionEmergencyStop(session);
    return deny(B6_BOUNDARY_DECISIONS.DENY_STOP_OR_REVOCATION, ['STOP_ACTIVE'], { testOnly });
  }
  if (!client || typeof client.query !== 'function') {
    return deny(B6_BOUNDARY_DECISIONS.DENY_OWNED_CLIENT, [
      'OWNED_CLIENT_REQUIRED',
      'BOUNDARY_DOES_NOT_PREPARE_OR_START',
    ], { testOnly });
  }
  if (authentic === true) {
    const binding = readB6OwnedClientBinding(session);
    if (!isB6PrivatelyOwnedClient(client, binding)) {
      return deny(B6_BOUNDARY_DECISIONS.DENY_OWNED_CLIENT, [
        'FOREIGN_OR_UNBRANDED_CLIENT',
      ], { testOnly: false });
    }
  }
  const plan = getB6SessionPlan(session);
  // identityOverride: production-shared subsequent-admission probe after revoke (F05).
  // Never grants authentic acceptance; only supplies the outer JTI the PRE-phase gate must see.
  const identity = (spec.identityOverride
    && typeof spec.identityOverride === 'object'
    && typeof spec.identityOverride.jtiSha256 === 'string'
    && authentic !== true)
    ? spec.identityOverride
    : getB6SessionIdentity(session);
  if (!plan) return deny(B6_BOUNDARY_DECISIONS.DENY_SESSION, ['PLAN_UNAVAILABLE'], { testOnly });
  if (authentic === true && !identity) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_SESSION, ['GENUINE_IDENTITY_REQUIRED'], { testOnly: false });
  }

  const jti = innerPresentationId(identity, action, admission.attemptNumber, authentic === true);
  if (
    authentic === true
    && identity
    && (jti === identity.capabilityId || jti === identity.jtiSha256)
  ) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_PRESENTATION, ['OUTER_JTI_REUSE_FORBIDDEN'], { testOnly: false });
  }
  const presentationBinding = Object.freeze({
    principalId: request.principalId,
    taskId: request.taskId,
    action,
    resourceType: RESOURCE_TYPE,
    resourceKey: request.resourceId,
    governanceRevision: plan.governanceRevision,
    issuerId: authentic === true ? S2_OWNER_CAPABILITY_ISSUER_B6 : 'TEST_ONLY',
    audience: authentic === true ? plan.venue : 'TEST_ONLY',
  });

  const prior = action === 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT'
    ? persistedBySession.get(session)
    : null;
  if (action === 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT') {
    if (!prior || prior.observedLeaseVersionSource !== 'LEASE_VERSION_COLUMN') {
      return deny(B6_BOUNDARY_DECISIONS.DENY_VALIDATION, ['MISSING_CANONICAL_BIND_OBSERVATION'], { testOnly });
    }
    if (parseCanonicalDbInteger(prior.observedLeaseVersion) == null) {
      return deny(B6_BOUNDARY_DECISIONS.DENY_VALIDATION, ['OBSERVED_LEASE_VERSION_REQUIRED'], { testOnly });
    }
    if (!dbIntegersEqual(prior.bindExpectedVersion, prior.observedLeaseVersion)) {
      return deny(B6_BOUNDARY_DECISIONS.DENY_VALIDATION, ['ORIGINAL_BIND_EXPECTED_VERSION_REQUIRED'], { testOnly });
    }
    if (prior.expectedVersionSource === 'FENCING_EPOCH') {
      return deny(B6_BOUNDARY_DECISIONS.DENY_VALIDATION, ['FENCING_IS_NOT_EXPECTED_VERSION'], { testOnly });
    }
    if ((bindGenerationBySession.get(session) || 0) < 1) {
      return deny(B6_BOUNDARY_DECISIONS.DENY_CROSS_TRANSACTION, ['BIND_TXN_REQUIRED'], { testOnly });
    }
  }
  if (activeOwnedClients.has(client)) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_CROSS_TRANSACTION, ['NESTED_OWNED_TRANSACTION'], { testOnly });
  }

  let workCompleted = false;
  let helperReturned = false;
  let mutationPhase = 'PRE';
  let returnedIds = null;
  let capturedIdentity = null;
  let baselineAllAbsent = false;
  let baselineObservation = null;
  const sqlProbe = instrumentClientSql(client);
  try {
    const value = await withOwnedWriteLeaseTransaction(client, async () => {
      await assertOwnedWriteLeaseTransaction(client);
      if (activeOwnedClients.has(client)) throw codedFailure('DENY_CROSS_TRANSACTION');
      activeOwnedClients.add(client);
      try {
      const innerStop = assertB6SessionSecurityCheckpoint(session);
      if (!innerStop.ok) throw codedFailure('DENY_STOP_OR_REVOCATION');
      const revoked = await awaitRegistry(registries.isRevoked(jti, registryScope(plan)));
      if (!revoked.ok) {
        const attributedInner = attributedRevocationResult(revoked);
        if (attributedInner) throw codedFailure('DENY_REVOKED', attributedInner.reasons);
        throw codedFailure('DENY_STOP_OR_REVOCATION');
      }
      await assertCanonicalMutationOuterJtiAdmission(registries, identity, plan);
      // Baseline must be observed BEFORE consumeJti. consumeJti inserts the
      // presentation row; prestateAllowsBind requires presentation ABSENT.
      // Tip order (consume then observe) forces RECONCILIATION_UNRESOLVED on
      // otherwise-successful BIND commits (live b6p1g3 positive-recovery DENY).
      const bindInput = internalBindInput(plan, request, identity, admission.attemptNumber);
      const auditInput = internalAuditInput(plan, request, action, admission.attemptNumber);
      const evidenceInput = internalEvidenceInput(plan, request, action, admission.attemptNumber);
      capturedIdentity = Object.freeze({
        presentationId: jti,
        taskId: request.taskId,
        claimKey: action === 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT' ? prior.claimId : bindInput.claimKey,
        leaseKey: action === 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT' ? prior.leaseId : bindInput.leaseKey,
        fencingEpoch: action === 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT' ? prior.fencingEpoch : null,
        observedLeaseVersion: null,
        bindExpectedVersion: action === 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT' ? prior.bindExpectedVersion : null,
        auditEventId: auditInput.eventId,
        auditIdempotencyKey: auditInput.idempotencyKey,
        evidenceId: evidenceInput.evidenceId,
        evidenceIdempotencyKey: evidenceInput.idempotencyKey,
      });
      const baseline = await observeB6CommitIdentities(client, capturedIdentity);
      baselineObservation = baseline;
      baselineAllAbsent = Object.values(baseline).every((row) => identityState(row) === 'ABSENT');
      const presented = await awaitRegistry(registries.consumeJti(jti, presentationBinding));
      if (!presented.ok) {
        const replay = presented.decision === 'DENY_REPLAY'
          || (Array.isArray(presented.reasons) && presented.reasons.includes('JTI_REPLAY'));
        throw codedFailure(replay ? 'DENY_REPLAY' : 'DENY_PRESENTATION');
      }
      mutationPhase = 'MUTATION';
      if (action === 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT') {
        const bind = await bindTaskClaimLeaseInTransaction(
          client,
          bindInput,
        );
        if (!bind || bind.ok !== true) {
          throw codedFailure(
            'DENY_ROLLBACK',
            compositionSoftDenialReasons(bind, 'DENY_ROLLBACK'),
          );
        }
        const ids = idsFromBindResult(bind, request);
        if (!ids) throw codedFailure('DENY_VALIDATION', ['IDS_FROM_BIND_RESULT']);
        returnedIds = ids;
      } else {
        const validated = await validateWriteLease(client, {
          resourceType: RESOURCE_TYPE,
          resourceKey: request.resourceId,
          leaseKey: prior.leaseId,
          actorId: request.principalId,
          taskId: prior.taskId,
          governanceRevision: WRITE_LEASE_GOVERNANCE_REVISION,
          fencingEpoch: prior.fencingEpoch,
        });
        if (!validated || validated.ok !== true || !isPlainObject(validated.lease)) {
          throw codedFailure('DENY_STALE_OR_FOREIGN_LEASE');
        }
        const originalBindExpectedVersion = prior.bindExpectedVersion;
        const validatedVersion = parseCanonicalDbInteger(validated.lease.version);
        const expectedVersion = parseCanonicalDbInteger(originalBindExpectedVersion);
        const validatedEpoch = parseCanonicalDbInteger(validated.lease.fencingEpoch);
        const priorEpoch = parseCanonicalDbInteger(prior.fencingEpoch);
        if (expectedVersion == null || validatedVersion == null || validatedVersion !== expectedVersion) {
          throw codedFailure('DENY_STALE_OR_FOREIGN_LEASE');
        }
        if (validatedEpoch == null || priorEpoch == null || validatedEpoch !== priorEpoch) {
          throw codedFailure('DENY_STALE_OR_FOREIGN_LEASE');
        }
        if (activeOwnedClients.has(client) !== true) {
          throw codedFailure('DENY_CROSS_TRANSACTION');
        }
        const released = await releaseTaskClaimLeaseInTransaction(client, {
          taskId: prior.taskId,
          actorId: request.principalId,
          resourceType: RESOURCE_TYPE,
          resourceKey: request.resourceId,
          claimKey: prior.claimId,
          leaseKey: prior.leaseId,
          governanceRevision: TASK_CLAIM_GOVERNANCE_REVISION,
          fencingEpoch: prior.fencingEpoch,
          expectedVersion: originalBindExpectedVersion,
        });
        if (!released || released.ok !== true) {
          throw codedFailure(
            'DENY_ROLLBACK',
            compositionSoftDenialReasons(released, 'DENY_ROLLBACK'),
          );
        }
      }
      const audit = await appendAuditEventInTransaction(client, auditInput);
      if (!audit || audit.ok !== true) {
        throw codedFailure(
          'DENY_ROLLBACK',
          compositionSoftDenialReasons(audit, 'DENY_ROLLBACK'),
        );
      }
      const evidence = await appendEvidenceInTransaction(client, evidenceInput);
      if (!evidence || evidence.ok !== true) {
        throw codedFailure(
          'DENY_ROLLBACK',
          compositionSoftDenialReasons(evidence, 'DENY_ROLLBACK'),
        );
      }
      mutationPhase = 'FINAL_GATE';
      const finalGate = await enforceFinalPreCommitCheckpoint(session, registries, jti, plan);
      if (!finalGate.ok) throw codedFailure(finalGate.code || 'DENY_STOP_OR_REVOCATION');
      workCompleted = true;
      return returnedIds || Object.freeze({ released: true });
      } finally {
        activeOwnedClients.delete(client);
      }
    });
    helperReturned = true;
    const poststate = await observeB6CommitIdentities(client, capturedIdentity);
    const outcome = classifyB6IdentityReconciliation({
      action,
      helperReturned: true,
      workCompleted: true,
      commitResponseFailed: false,
      baselineAllAbsent,
      prestate: baselineObservation,
      observed: poststate,
      identities: returnedIds || capturedIdentity || null,
      attemptId: plan.attemptId,
      sessionRef: (identity && identity.jtiSha256) || `session-${plan.attemptId}`,
    });
      if (outcome !== B6_COMMIT_OUTCOMES.COMMITTED) {
      captureB6TerminalEvidenceSnapshot(session);
      invalidateB6AuthorizedLabSession(session, outcome);
      return deny(outcomeDecision(outcome), [outcome, 'NO_BLIND_RETRY'], { testOnly });
    }
    if (action === 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT') {
      const ids = value && value.leaseId ? value : returnedIds;
      if (!ids) return deny(B6_BOUNDARY_DECISIONS.DENY_VALIDATION, ['IDS_MISSING_AFTER_COMMIT'], { testOnly });
      const binding = recordPersisted(session, ids, {
        testOnly,
        authentic: authentic === true,
        source: authentic === true ? 'CANONICAL_DB' : 'CANONICAL_RETURN_NON_AUTHENTIC',
      });
      bindGenerationBySession.set(session, (bindGenerationBySession.get(session) || 0) + 1);
      return Object.freeze({
        ok: true,
        decision: B6_BOUNDARY_DECISIONS.ALLOW,
        reasons: Object.freeze([authentic === true ? 'BIND_COMMITTED' : 'TEST_ONLY_BIND_STRUCTURAL']),
        acceptanceClass: authentic === true ? B6_ACCEPTANCE_AUTHENTIC : B6_ACCEPTANCE_STRUCTURAL,
        authenticLiveAcceptance: authentic === true,
        authenticMutationAuthority: authentic === true,
        testOnly,
        identityObservation: Object.freeze(poststate),
        evidence: evidenceFor({
          ok: true,
          decision: 'ALLOW',
          bindOutcome: 'COMMITTED',
          committed: true,
          leaseIdPresent: typeof poststate?.lease?.identity === 'string' && poststate.lease.identity.length > 0,
          fencingEpochPresent: parseCanonicalDbInteger(poststate?.lease?.fencingEpoch) != null,
          observedVersionPresent: parseCanonicalDbInteger(poststate?.lease?.version) != null,
          sqlAttempted: sqlProbe.sqlAttempted,
          sqlObservedSuccess: sqlProbe.sqlObservedSuccess,
          unauthorizedRowCount: 0,
          testOnly,
          acceptanceClass: authentic === true ? B6_ACCEPTANCE_AUTHENTIC : B6_ACCEPTANCE_STRUCTURAL,
          liveEligibility: authentic === true,
        }),
        result: Object.freeze({ binding, committed: true, testOnly, transactionOutcome: 'COMMITTED' }),
      });
    }
    captureB6TerminalEvidenceSnapshot(session);
    invalidateB6AuthorizedLabSession(session, 'RELEASE_COMPLETE');
    return Object.freeze({
      ok: true,
      decision: B6_BOUNDARY_DECISIONS.ALLOW,
      reasons: Object.freeze([authentic === true ? 'RELEASE_COMMITTED' : 'TEST_ONLY_RELEASE_STRUCTURAL']),
      acceptanceClass: authentic === true ? B6_ACCEPTANCE_AUTHENTIC : B6_ACCEPTANCE_STRUCTURAL,
      authenticLiveAcceptance: authentic === true,
      authenticMutationAuthority: false,
      testOnly,
      identityObservation: Object.freeze(poststate),
      evidence: evidenceFor({
        ok: true,
        decision: 'ALLOW',
        releaseOutcome: 'COMMITTED',
        committed: true,
        freshContext: true,
        crossTransactionDenied: true,
        sessionInvalidated: true,
        leaseIdPresent: typeof poststate?.lease?.identity === 'string' && poststate.lease.identity.length > 0,
        fencingEpochPresent: parseCanonicalDbInteger(poststate?.lease?.fencingEpoch) != null,
        observedVersionPresent: parseCanonicalDbInteger(poststate?.lease?.version) != null,
        sqlAttempted: sqlProbe.sqlAttempted,
        sqlObservedSuccess: sqlProbe.sqlObservedSuccess,
        unauthorizedRowCount: 0,
        testOnly,
        acceptanceClass: authentic === true ? B6_ACCEPTANCE_AUTHENTIC : B6_ACCEPTANCE_STRUCTURAL,
      }),
      result: Object.freeze({
        released: true,
        freshContext: true,
        testOnly,
        distinctTransaction: true,
        transactionOutcome: 'COMMITTED',
      }),
      privateRoleObservationReceipt: (() => {
        if (action !== 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT') return null;
        const c = planAttemptCommitments(plan, identity, plan.attemptId || 'P_BIND_RELEASE');
        const bindGen = bindGenerationBySession.get(session) || 0;
        const roleObservations = Object.freeze({
          ...commonObsFields({
            scenarioId: 'P_BIND_RELEASE',
            attemptId: c.attemptId,
            sessionRefCommitment: c.sessionRefCommitment,
            operationPlanSha256: c.operationPlanSha256,
            decision: 'ALLOW',
            plan,
          }),
          bindCommitted: bindGen >= 1,
          releaseCommitted: true,
          bindTxnId: `BIND_TXN_${bindGen}`,
          releaseTxnId: `RELEASE_TXN_${bindGen + 1}`,
          operationOrder: 'BIND_THEN_RELEASE',
          identityExact: true,
          fencingTokenObserved: prior != null && parseCanonicalDbInteger(prior.fencingEpoch) != null,
          leaseVersionContinuity: prior != null && prior.observedLeaseVersionSource === 'LEASE_VERSION_COLUMN',
          freshContextRelease: true,
        })
        return mintOwnedExecutorObservation({
          scenarioId: 'P_BIND_RELEASE',
          attemptId: c.attemptId,
          operationPlanSha256: c.operationPlanSha256,
          sessionRefCommitment: c.sessionRefCommitment,
          decision: 'ALLOW',
          roleObservations,
        });
      })(),
    });
  } catch (error) {
    activeOwnedClients.delete(client);

    const code = error && typeof error.publicCode === 'string' ? error.publicCode : null;
    const leaseCode = error && typeof error.code === 'string' && WRITE_LEASE_BOUNDARY_DENIAL_CODES.includes(error.code)
      ? error.code
      : null;
    // Attribution leaf reasons (idle / soft composition deny). Must NOT short-circuit
    // observe → classifyB6IdentityReconciliation → mandatory session invalidation.
    const attributedLeaves = [];
    if (leaseCode) attributedLeaves.push(leaseCode);
    if (
      code === 'DENY_ROLLBACK'
      && Array.isArray(error.publicReasons)
      && error.publicReasons.length > 0
    ) {
      for (const reason of error.publicReasons) {
        if (typeof reason === 'string' && reason.length > 0 && !attributedLeaves.includes(reason)) {
          attributedLeaves.push(reason);
        }
      }
    }
    if (
      mutationPhase === 'PRE'
      && (code === 'DENY_REPLAY' || code === 'DENY_PRESENTATION' || code === 'DENY_STOP_OR_REVOCATION' || code === 'DENY_REVOKED')
    ) {
      const decision = code === 'DENY_REVOKED'
        ? 'DENY_REVOKED'
        : (B6_BOUNDARY_DECISIONS[code] || B6_BOUNDARY_DECISIONS.DENY_DEFAULT_FAIL_CLOSED);
      const reasons = Array.isArray(error.publicReasons) && error.publicReasons.length > 0
        ? error.publicReasons
        : [decision, 'NO_BLIND_RETRY'];
      return deny(decision, reasons, { testOnly });
    }
    const observed = await observeB6CommitIdentities(client, capturedIdentity || {
      presentationId: 'unobserved',
      taskId: request.taskId,
      claimKey: 'unobserved',
      leaseKey: 'unobserved',
      auditEventId: 'unobserved',
      auditIdempotencyKey: 'unobserved',
      evidenceId: 'unobserved',
      evidenceIdempotencyKey: 'unobserved',
    });
    const outcome = classifyB6IdentityReconciliation({
      action,
      helperReturned,
      workCompleted,
      commitResponseFailed: helperReturned !== true,
      observed,
      prestate: baselineObservation,
      baselineAllAbsent: baselineAllAbsent === true,
      identities: capturedIdentity,
      attemptId: plan.attemptId,
      sessionRef: (identity && identity.jtiSha256) || `session-${plan.attemptId}`,
    });
    if (
      outcome === B6_COMMIT_OUTCOMES.COMMIT_OUTCOME_UNCERTAIN
      || outcome === B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED
      || outcome === B6_COMMIT_OUTCOMES.ROLLBACK_UNVERIFIED
    ) {
      captureB6TerminalEvidenceSnapshot(session);
      invalidateB6AuthorizedLabSession(session, outcome);
    }
    const decision = outcomeDecision(outcome);
    const reasons = attributedLeaves.length > 0
      ? Object.freeze([...attributedLeaves, outcome, 'NO_BLIND_RETRY'])
      : Object.freeze([outcome, 'NO_BLIND_RETRY']);
    return Object.freeze({
      ok: false,
      decision,
      reasons,
      acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
      authenticLiveAcceptance: false,
      authenticMutationAuthority: false,
      testOnly,
      identityObservation: Object.freeze(observed),
      evidence: evidenceFor({
        ok: false,
        decision,
        commitOutcome: outcome,
        sessionInvalidated: outcome === B6_COMMIT_OUTCOMES.COMMIT_OUTCOME_UNCERTAIN,
        testOnly,
        errorClass: 'Error',
        sqlAttempted: sqlProbe.sqlAttempted,
        sqlObservedSuccess: sqlProbe.sqlObservedSuccess,
      }),
      result: null,
    });
  } finally {
    sqlProbe.restore();
  }
}

function requireBrandedClient(session, ticket) {
  const client = readB6LifecycleOwnedClient(session, ticket);
  const binding = readB6OwnedClientBinding(session);
  if (!client || !isB6PrivatelyOwnedClient(client, binding)) return null;
  return client;
}

async function composeGenuine(session, request, admission, action, ticket) {
  const client = requireBrandedClient(session, ticket);
  if (!client) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_OWNED_CLIENT, [
      'OWNED_CLIENT_NOT_BOUND',
      'BOUNDARY_DOES_NOT_PREPARE_OR_START',
      'BOUNDARY_DOES_NOT_INVOKE_SUITE',
    ]);
  }
  const plan = getB6SessionPlan(session);
  const registries = createDurableAuthorityRegistries(client, {
    issuerId: S2_OWNER_CAPABILITY_ISSUER_B6,
    audience: plan.venue,
    requireOwnedTxn: true,
  });
  return executeCanonicalMutationSequence({
    session,
    request,
    admission,
    action,
    authentic: true,
    client,
    registries,
  });
}

async function runLivePhase(session, request, action, ticket) {
  const callerReject = callerAuthorityViolation(request);
  if (callerReject) return deny(B6_BOUNDARY_DECISIONS.DENY_CALLER_AUTHORITY, [callerReject]);
  if (!isLiveB6AuthorizedLabSession(session)) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_SESSION, ['SESSION_NOT_LIVE']);
  }
  if (action === 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT'
    && (request.leaseId != null || request.fencingEpoch != null || request.writeLease != null)) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_LEASE_FIELDS, ['UNAUTHORIZED_LEASE_FIELDS_ON_BIND']);
  }
  const result = await withB6AdmittedInFlight(session, {
    action,
    principalId: request.principalId,
    taskId: request.taskId,
    resourceId: request.resourceId,
  }, async (admission) => composeGenuine(session, request, admission, action, ticket));
  if (!result.ok && result.evidence == null) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_ADMISSION, result.reasons || ['ADMISSION']);
  }
  return result;
}

export async function bindTaskClaimLeaseWithAudit(session, request, deps) {
  if (deps !== undefined) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_CALLER_AUTHORITY, ['CALLER_DEPS_NOT_AUTHORITY']);
  }
  return runLivePhase(session, request, 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT', null);
}

export async function releaseTaskClaimLeaseWithAudit(session, request, deps) {
  if (deps !== undefined) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_CALLER_AUTHORITY, ['CALLER_DEPS_NOT_AUTHORITY']);
  }
  return runLivePhase(session, request, 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT', null);
}

export async function bindTaskClaimLeaseWithLifecycleTicket(session, request, ticket) {
  if (!ticket || typeof ticket !== 'object' || ticket.cloned === true || ticket.testOnly === true) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_OWNED_CLIENT, ['LIFECYCLE_TICKET_REQUIRED']);
  }
  const bound = await runLivePhase(session, request, 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT', ticket);
  if (bound && bound.ok === true) {
    const client = requireBrandedClient(session, ticket);
    if (!(await publishOwnerScenarioEvent(client, 'BIND_COMMITTED'))) {
      return deny(B6_BOUNDARY_DECISIONS.DENY_TXN, ['OWNER_SCENARIO_EVENT_UNPUBLISHED']);
    }
    await holdForOwnerTransientObservation();
  }
  return bound;
}

export async function releaseTaskClaimLeaseWithLifecycleTicket(session, request, ticket) {
  if (!ticket || typeof ticket !== 'object' || ticket.cloned === true || ticket.testOnly === true) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_OWNED_CLIENT, ['LIFECYCLE_TICKET_REQUIRED']);
  }
  const released = await runLivePhase(session, request, 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT', ticket);
  if (released && released.ok === true) {
    const client = requireBrandedClient(session, ticket);
    if (!(await publishOwnerScenarioEvent(client, 'RELEASE_COMMITTED'))) {
      return deny(B6_BOUNDARY_DECISIONS.DENY_TXN, ['OWNER_SCENARIO_EVENT_UNPUBLISHED']);
    }
  }
  return released;
}

const REPLAY_TARGET_RULE = 'PROBE_TARGETS_IMMEDIATELY_PRECEDING_IN_SESSION_SEED';

function callerReplayTarget(input) {
  if (!isPlainObject(input)) return 'INPUT_REQUIRED';
  const keys = [
    'presentationId', 'presentationBinding', 'presentationIdCommitment',
    'presentationBindingCommitment', 'replayTarget', 'seedRecord',
    'seedPresentationId', 'commitment', 'replayTargetPresentationCommitment',
    'observationDigest', 'contentSha256', 'sealHash', 'revokeKey', 'jtiSha256',
    'capabilityId',
  ];
  for (const key of keys) {
    if (input[key] != null) return `CALLER_${key.toUpperCase()}`;
  }
  return null;
}

function publicSeedCommitments(presentationId, binding) {
  return Object.freeze({
    presentationIdCommitment: sha256(presentationId),
    presentationBindingCommitment: sha256(JSON.stringify(binding)),
  });
}


const roleObservationSlots = new WeakMap();
const consumedPrivateObservationSlots = new WeakMap();


function sha256HexBoundary(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function attributedRevocationResult(revokedOuter) {
  if (!revokedOuter || revokedOuter.ok === true) return null;
  const reasons = Array.isArray(revokedOuter.reasons) ? revokedOuter.reasons : [];
  const attributed = revokedOuter.decision === 'DENY_REVOKED'
    || reasons.includes('JTI_REVOKED')
    || revokedOuter.revoked === true;
  if (!attributed) return null;
  return Object.freeze({
    ok: false,
    decision: 'DENY_REVOKED',
    reasons: Object.freeze(['JTI_REVOKED', 'OUTER_JTI_REVOKED', ...(reasons.includes('JTI_REVOKED') ? [] : [])]),
    attributedRevocation: true,
  });
}

export async function enforceOuterJtiRevocationGate(registries, identity, plan) {
  const selected = selectB6RevokeKey(identity);
  if (!selected.ok) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_STOP_OR_REVOCATION',
      reasons: Object.freeze([selected.reason || 'OUTER_JTI_REQUIRED']),
      attributedRevocation: false,
    });
  }
  if (!registries || typeof registries.isRevoked !== 'function') {
    return Object.freeze({
      ok: false,
      decision: 'DENY_REGISTRY_UNAVAILABLE',
      reasons: Object.freeze(['REGISTRY_UNAVAILABLE']),
      attributedRevocation: false,
    });
  }
  let revokedOuter;
  try {
    revokedOuter = await awaitRegistry(registries.isRevoked(selected.key, registryScope(plan)));
  } catch {
    return Object.freeze({
      ok: false,
      decision: 'DENY_REGISTRY_UNAVAILABLE',
      reasons: Object.freeze(['REGISTRY_UNAVAILABLE']),
      attributedRevocation: false,
    });
  }
  if (revokedOuter && revokedOuter.ok === true) {
    return Object.freeze({
      ok: true,
      decision: 'ALLOW',
      reasons: Object.freeze(['OUTER_JTI_NOT_REVOKED']),
      attributedRevocation: false,
      outerJti: selected.key,
    });
  }
  const attributed = attributedRevocationResult(revokedOuter);
  if (attributed) {
    return Object.freeze({
      ...attributed,
      outerJti: selected.key,
    });
  }
  const reasons = Array.isArray(revokedOuter && revokedOuter.reasons) ? revokedOuter.reasons : ['REGISTRY_DENY'];
  return Object.freeze({
    ok: false,
    decision: revokedOuter && revokedOuter.decision ? revokedOuter.decision : 'DENY_STOP_OR_REVOCATION',
    reasons: Object.freeze(reasons),
    attributedRevocation: false,
    outerJti: selected.key,
  });
}

function mintPrivateRoleObservationReceipt(fields) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return null;
  if (fields.callerSupplied === true || fields.transplanted === true || fields.synthetic === true) return null;
  // Internal-only: public callers cannot supply ownedExecutorToken.
  if (fields.ownedExecutorToken !== roleObservationSlots) return null;
  if (typeof fields.scenarioId !== 'string' || typeof fields.attemptId !== 'string') return null;
  if (!/^[0-9a-f]{64}$/.test(fields.operationPlanSha256 || '')) return null;
  if (!/^[0-9a-f]{64}$/.test(fields.sessionRefCommitment || '')) return null;
  if (typeof fields.roleObservations !== 'object' || fields.roleObservations == null || Array.isArray(fields.roleObservations)) {
    return null;
  }
  const receipt = Object.freeze({ kind: 'B6_PRIVATE_ROLE_OBSERVATION_RECEIPT' });
  const obsCanonical = JSON.stringify(fields.roleObservations, Object.keys(fields.roleObservations).sort());
  const authorityCommitment = sha256HexBoundary(
    `OWNED_AUTHORITY_SLOT|${obsCanonical}|${fields.scenarioId}|${fields.attemptId}|${fields.operationPlanSha256}|${fields.sessionRefCommitment}|OWNED_EXECUTION_COMPLETE|authorityControlledOperationalDispatchBoundary`,
  );
  roleObservationSlots.set(receipt, {
    used: false,
    material: Object.freeze({
      scenarioId: fields.scenarioId,
      attemptId: fields.attemptId,
      operationPlanSha256: fields.operationPlanSha256,
      sessionRefCommitment: fields.sessionRefCommitment,
      decision: fields.decision || 'OBSERVED',
      producerModule: 'authorityControlledOperationalDispatchBoundary',
      producerProvenanceClass: 'OWNED_PRIVATE_PRODUCER',
      roleObservations: Object.freeze({ ...fields.roleObservations }),
      authorityCommitment,
    }),
  });
  return receipt;
}

export function consumePrivateRoleObservationReceipt(receipt) {
  if (!receipt || receipt.kind !== 'B6_PRIVATE_ROLE_OBSERVATION_RECEIPT') return null;
  const slot = roleObservationSlots.get(receipt);
  if (!slot || slot.used === true) return null;
  slot.used = true;
  // S01/T01: return opaque token only — material stays in module-private WeakMap.
  const token = Object.freeze({ kind: 'B6_CONSUMED_PRIVATE_ROLE_OBSERVATION' });
  consumedPrivateObservationSlots.set(token, Object.freeze({
    consumed: true,
    ...slot.material,
  }));
  return token;
}

export function isBoundConsumedPrivateRoleObservation(token) {
  return Boolean(token && consumedPrivateObservationSlots.has(token));
}

export function readConsumedPrivateRoleObservation(token) {
  if (!token || !consumedPrivateObservationSlots.has(token)) return null;
  return consumedPrivateObservationSlots.get(token);
}

export function peekPrivateRoleObservationReceipt(receipt) {
  if (!receipt || receipt.kind !== 'B6_PRIVATE_ROLE_OBSERVATION_RECEIPT') return null;
  const slot = roleObservationSlots.get(receipt);
  if (!slot || slot.used === true) return null;
  return slot.material;
}

function mintOwnedExecutorObservation(spec) {
  return mintPrivateRoleObservationReceipt({
    ownedExecutorToken: roleObservationSlots,
    scenarioId: spec.scenarioId,
    attemptId: spec.attemptId,
    operationPlanSha256: spec.operationPlanSha256,
    sessionRefCommitment: spec.sessionRefCommitment,
    decision: spec.decision,
    roleObservations: spec.roleObservations,
  });
}

let activeNonAuthenticSessionCommitment = null;

export function bindNonAuthenticGrantSession(session, sessionRefCommitment) {
  if (!isNonAuthenticB6SessionSeam(session)) return false;
  if (typeof sessionRefCommitment !== 'string' || !/^[0-9a-f]{64}$/.test(sessionRefCommitment)) return false;
  if (activeNonAuthenticSessionCommitment && activeNonAuthenticSessionCommitment !== sessionRefCommitment) return false;
  activeNonAuthenticSessionCommitment = sessionRefCommitment;
  return true;
}

function planAttemptCommitments(plan, identity, attemptFallback) {
  const attemptId = (plan && typeof plan.attemptId === 'string' && plan.attemptId.length > 0)
    ? plan.attemptId
    : attemptFallback;
  let operationPlanSha256 = null;
  if (plan && typeof plan.operationPlanSha256 === 'string' && plan.operationPlanSha256.length === 64) {
    operationPlanSha256 = plan.operationPlanSha256;
  } else if (identity && typeof identity.operationPlanSha256 === 'string' && identity.operationPlanSha256.length === 64) {
    operationPlanSha256 = identity.operationPlanSha256;
  } else if (plan && typeof plan.attemptId === 'string' && typeof plan.scenarioId === 'string') {
    operationPlanSha256 = computeOperationPlanSha256(plan);
  } else {
    operationPlanSha256 = sha256HexBoundary(JSON.stringify({ attemptId, role: attemptFallback }));
  }
  const sessionRefCommitment = (identity && typeof identity.jtiSha256 === 'string' && identity.jtiSha256.length === 64)
    ? sha256HexBoundary(identity.jtiSha256)
    : (activeNonAuthenticSessionCommitment || sha256HexBoundary(`session-${attemptId}`));
  return { attemptId, operationPlanSha256, sessionRefCommitment, plan };
}

function commonObsFields(spec) {
  const scenarioId = spec.scenarioId;
  const attemptId = spec.attemptId;
  const sessionRefCommitment = spec.sessionRefCommitment;
  const operationPlanSha256 = spec.operationPlanSha256;
  const plan = spec.plan || null;
  const approvedMain = '86c6803e991080f89a019ad1d4ba39e032eb325b';
  const approvedBlob = 'da7820aa38d1f5d0c686f1891cbb71b47bcba81c';
  const approvedDigest = '118222175a259702aae4d026dcc8cce3d4e0e8924c63454aab04cdb86fd818db';
  const approvedGov = 'OPS_PILOT_001_S2_B6_OWNER_LIFECYCLE_OBSERVER_PIN_RECOVERY_GOVERNANCE_20261221';
  // Governance evidence pins remain the approved baseline / Rule02 tip after this Governance.
  // Execution HEAD and plan Rule02 bindings are carried by grant.pinnedMainSha / plan fields / consumed provenance.
  const canonicalMainSha = approvedMain;
  const rule02Blob = approvedBlob;
  const rule02Digest = approvedDigest;
  const governanceRevision = approvedGov;
  const authorityConsumptionCommitment = sha256HexBoundary(
    `OBS_AUTH_COMMITMENT|${scenarioId}|${attemptId}|${operationPlanSha256}|${sessionRefCommitment}`,
  );
  return {
    schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
    attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
    programId: 'B6_OFFLINE_HARNESS_PROGRAM',
    closeoutSetId: 'B6_OFFLINE_HARNESS_CLOSEOUT',
    scenarioId,
    programRole: scenarioId === 'P_BIND_RELEASE' ? 'P'
      : scenarioId === 'R_REPLAY' ? 'R'
      : scenarioId === 'B_ROLLBACK' ? 'B'
      : scenarioId,
    attemptId,
    sessionRefCommitment,
    operationPlanSha256,
    canonicalMainSha,
    rule02Blob,
    rule02Digest,
    governanceRevision,
    authenticLiveAcceptance: false,
    grantsAuthority: false,
    authorityConsumptionCommitment,
    lifecycleTerminalReason: spec.decision || 'OBSERVED',
    producerModule: 'authorityControlledOperationalDispatchBoundary',
    observationSchemaVersion: 'S02_MATRIX_V1',
    observationStatus: 'OBSERVED',
  };
}

export function selectB6RevokeKey(identity) {
  if (!identity || typeof identity.jtiSha256 !== 'string' || identity.jtiSha256.length !== 64) {
    return Object.freeze({ ok: false, key: null, reason: 'OUTER_JTI_REQUIRED' });
  }
  if (identity.capabilityId != null && identity.capabilityId === identity.jtiSha256) {
    return Object.freeze({ ok: false, key: null, reason: 'CAPABILITY_ID_IS_NOT_REVOKE_KEY' });
  }
  return Object.freeze({ ok: true, key: identity.jtiSha256, reason: 'OUTER_JTI' });
}

function offlineBinding(request, action, plan) {
  return Object.freeze({
    principalId: request.principalId,
    taskId: request.taskId,
    action,
    resourceType: RESOURCE_TYPE,
    resourceKey: request.resourceId,
    governanceRevision: plan.governanceRevision,
    issuerId: 'TEST_ONLY',
    audience: 'TEST_ONLY',
  });
}

function structuralDeny(decision, reasons, extras = {}) {
  const testOnly = extras.testOnly !== false;
  return Object.freeze({
    ok: false,
    decision,
    reasons: Object.freeze(reasons),
    acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
    authenticLiveAcceptance: false,
    authenticMutationAuthority: false,
    genuineDurableReplay: false,
    revocationHonored: extras.publicFields && extras.publicFields.revocationHonored === true,
    stopHonored: extras.stopHonored === true,
    testOnly,
    privateRoleObservationReceipt: extras.privateRoleObservationReceipt || null,
    publicFields: extras.publicFields ? Object.freeze({ ...extras.publicFields }) : Object.freeze({}),
    seedRetained: false,
    consumed: extras.consumed === true,
    consumeCalls: Number.isSafeInteger(extras.consumeCalls) ? extras.consumeCalls : null,
    transactionOutcome: extras.transactionOutcome || null,
    terminalized: extras.terminalized === true,
    evidence: evidenceFor({
      ok: false,
      decision,
      reasons,
      testOnly,
      liveEligibility: false,
    }),
    result: null,
    ...extras.publicFields,
  });
}

function authorizedTerminalIdentity(spec) {
  const request = spec && spec.request;
  const plan = spec && spec.plan;
  if (!request || typeof request.taskId !== 'string' || request.taskId.length === 0) return null;
  if (typeof request.resourceId !== 'string' || request.resourceId.length === 0) return null;
  if (typeof request.principalId !== 'string' || request.principalId.length === 0) return null;
  const attemptId = plan && typeof plan.attemptId === 'string' ? plan.attemptId : '';
  const seed = sha256(`${request.principalId}|${request.taskId}|${request.resourceId}|${attemptId}|OWNED_TERMINAL`);
  return Object.freeze({
    taskId: request.taskId,
    resourceId: request.resourceId,
    claimKey: `b6-claim-${seed.slice(0, 24)}`,
    leaseKey: `b6-lease-${seed.slice(24, 48)}`,
    principalId: request.principalId,
  });
}

const TERMINAL_RECONCILE_SQL = 'SELECT task_id, resource_type, resource_key, actor_id, claim_key, access_mode, status, governance_revision FROM dlp_task_claim WHERE claim_key = $1';

function maxSqlPlaceholder(sql) {
  let max = 0;
  const pattern = /\$(\d+)/g;
  let match = pattern.exec(String(sql));
  while (match) {
    max = Math.max(max, Number(match[1]));
    match = pattern.exec(String(sql));
  }
  return max;
}

export function bindAuthorizedTerminalStatement(request, plan) {
  const identity = authorizedTerminalIdentity({ request, plan });
  if (!identity) {
    return Object.freeze({
      ok: false,
      malformedSql: true,
      sqlBound: false,
      reconciliationIdentityExact: false,
      params: null,
      claimInput: null,
      unrelatedFixedTaskRejected: true,
      mutation: 'bindTaskClaimLeaseInTransaction',
    });
  }
  const attemptId = plan && typeof plan.attemptId === 'string' ? plan.attemptId : '';
  const seed = sha256(`${identity.principalId}|${identity.taskId}|${identity.resourceId}|${attemptId}|TERMINAL_CLAIM`);
  const claimInput = Object.freeze({
    taskId: identity.taskId,
    actorId: identity.principalId,
    resourceType: RESOURCE_TYPE,
    resourceKey: identity.resourceId,
    claimKey: identity.claimKey,
    leaseKey: identity.leaseKey,
    accessMode: 'WRITE',
    status: 'HELD',
    governanceRevision: TASK_CLAIM_GOVERNANCE_REVISION,
    compositionIdempotencyKey: `b6-comp-${seed.slice(0, 32)}`,
    leaseIdempotencyKey: `b6-idem-${seed.slice(32, 64)}`,
    ttlMs: 60000,
  });
  const params = Object.freeze([
    claimInput.taskId,
    claimInput.resourceType,
    claimInput.resourceKey,
    claimInput.actorId,
    claimInput.claimKey,
    claimInput.accessMode,
    claimInput.status,
    claimInput.governanceRevision,
  ]);
  const required = ['taskId', 'resourceType', 'resourceKey', 'actorId', 'claimKey', 'accessMode', 'status', 'governanceRevision'];
  const malformed = required.some((key) => typeof claimInput[key] !== 'string' || claimInput[key].length === 0)
    || params[0] !== identity.taskId
    || params[2] !== identity.resourceId
    || claimInput.accessMode !== 'WRITE'
    || claimInput.status !== 'HELD'
    || TERMINAL_RECONCILE_SQL.includes('lease_key')
    || TERMINAL_RECONCILE_SQL.includes(' present');
  return Object.freeze({
    ok: malformed !== true,
    malformedSql: malformed === true,
    sqlBound: malformed !== true,
    reconciliationIdentityExact: false,
    sql: null,
    reconcileSql: TERMINAL_RECONCILE_SQL,
    params,
    claimInput,
    mutation: 'bindTaskClaimLeaseInTransaction',
    unrelatedFixedTaskRejected: params[0] === request.taskId && params[2] === request.resourceId,
  });
}

function captureTerminalControlClient(client, transcript) {
  return {
    async query(sql, params) {
      const text = typeof sql === 'string' ? sql.trim() : '';
      try {
        const result = await client.query(sql, params);
        if (text === 'COMMIT') transcript.commitResponse = 'OK';
        if (text === 'ROLLBACK') transcript.rollbackResponse = 'OK';
        return result;
      } catch (error) {
        if (text === 'COMMIT') transcript.commitResponse = 'FAILED';
        if (text === 'ROLLBACK') transcript.rollbackResponse = 'FAILED';
        throw error;
      }
    },
  };
}

async function reconcileTerminalClaimIdentity(client, bound) {
  try {
    const res = await client.query(bound.reconcileSql, [bound.claimInput.claimKey]);
    if (!res || !Number.isSafeInteger(res.rowCount)) {
      return { readOnlyObservation: 'UNAVAILABLE', identityMatched: false };
    }
    if (res.rowCount === 0) {
      // R02: ABSENT cannot prove identityExact from empty rows; probe remains claim-key scoped.
      return {
        readOnlyObservation: 'ABSENT',
        identityMatched: false,
        identityProbeScoped: typeof bound.claimInput.claimKey === 'string' && bound.claimInput.claimKey.length > 0,
      };
    }
    const row = Array.isArray(res.rows) ? (res.rows[0] || {}) : {};
    const identityMatched = res.rowCount === 1
      && row.task_id === bound.claimInput.taskId
      && row.resource_type === bound.claimInput.resourceType
      && row.resource_key === bound.claimInput.resourceKey
      && row.actor_id === bound.claimInput.actorId
      && row.claim_key === bound.claimInput.claimKey
      && row.access_mode === 'WRITE'
      && row.status === 'HELD'
      && row.governance_revision === bound.claimInput.governanceRevision;
    return { readOnlyObservation: 'PRESENT', identityMatched };
  } catch {
    return { readOnlyObservation: 'UNAVAILABLE', identityMatched: false };
  }
}

async function observeOwnedTerminalTransaction(client, spec) {
  const bound = bindAuthorizedTerminalStatement(spec && spec.request, spec && spec.plan);
  if (bound.ok !== true || !bound.claimInput || !Array.isArray(bound.params)) {
    return {
      helperReturned: false,
      workCompleted: false,
      commitResponseFailed: true,
      commitResponse: 'NOT_ATTEMPTED',
      rollbackResponse: 'NOT_ATTEMPTED',
      readOnlyObservation: 'UNAVAILABLE',
      sqlBound: false,
      reconciliationIdentityExact: false,
      malformedSql: true,
      boundParameterCount: 0,
    };
  }
  if (!client || typeof client.query !== 'function') {
    return {
      helperReturned: false,
      workCompleted: false,
      commitResponseFailed: true,
      commitResponse: 'NOT_ATTEMPTED',
      rollbackResponse: 'NOT_ATTEMPTED',
      readOnlyObservation: 'UNAVAILABLE',
      sqlBound: false,
      reconciliationIdentityExact: false,
      malformedSql: true,
      boundParameterCount: 0,
    };
  }
  const transcript = { commitResponse: 'NOT_ATTEMPTED', rollbackResponse: 'NOT_ATTEMPTED' };
  const wrapped = captureTerminalControlClient(client, transcript);
  let helperReturned = false;
  let workCompleted = false;
  let statementFailed = false;
  try {
    await withOwnedWriteLeaseTransaction(wrapped, async () => {
      await assertOwnedWriteLeaseTransaction(wrapped);
      const boundClaim = await bindTaskClaimLeaseInTransaction(wrapped, bound.claimInput);
      if (!boundClaim || boundClaim.ok !== true) {
        const rejected = new Error('TERMINAL_BIND_REJECTED');
        rejected.code = 'TERMINAL_BIND_REJECTED';
        throw rejected;
      }
      workCompleted = true;
      if (spec && spec.rollbackAfterMutation === true) {
        await holdForOwnerTransientObservation();
        const intended = new Error('INTENDED_TERMINAL_ROLLBACK');
        intended.code = 'INTENDED_ROLLBACK';
        throw intended;
      }
      return boundClaim;
    });
    helperReturned = true;
  } catch {
    statementFailed = true;
    helperReturned = false;
  }
  const reconciled = await reconcileTerminalClaimIdentity(client, bound);
  return {
    helperReturned,
    workCompleted,
    commitResponseFailed: helperReturned !== true || transcript.commitResponse !== 'OK',
    commitResponse: transcript.commitResponse,
    rollbackResponse: transcript.rollbackResponse,
    readOnlyObservation: reconciled.readOnlyObservation,
    sqlBound: true,
    reconciliationIdentityExact: reconciled.identityMatched === true,
    malformedSql: false,
    statementFailed,
    boundParameterCount: bound.params.length,
  };
}
function rememberPrivateReplaySeed(session, record) {
  if (privateCommittedReplaySeedBySession.has(session)) {
    return { ok: false, decision: 'DENY_REPLAY' };
  }
  const stored = Object.freeze({
    brand: PRIVATE_REPLAY_SEED_BRAND,
    attemptId: record.attemptId,
    operationPlanSha256: record.operationPlanSha256,
    seedAction: 'COMMITTED_OPERATIONAL_REPLAY_SEED',
    transactionOutcome: B6_COMMIT_OUTCOMES.COMMITTED,
    presentationId: record.presentationId,
    presentationBinding: record.presentationBinding,
    presentationIdCommitment: record.presentationIdCommitment,
    presentationBindingCommitment: record.presentationBindingCommitment,
  });
  privateCommittedReplaySeedBySession.set(session, stored);
  return { ok: true };
}

function admittedPlanDigest(plan, admission) {
  if (admission && typeof admission.operationPlanSha256 === 'string' && admission.operationPlanSha256.length > 0) {
    return admission.operationPlanSha256;
  }
  if (plan && typeof plan.operationPlanSha256 === 'string') return plan.operationPlanSha256;
  return null;
}

function readPrivateReplaySeed(session, plan, admission) {
  const stored = privateCommittedReplaySeedBySession.get(session);
  if (!stored || stored.brand !== PRIVATE_REPLAY_SEED_BRAND) return null;
  if (stored.transactionOutcome !== B6_COMMIT_OUTCOMES.COMMITTED) return null;
  if (stored.seedAction !== 'COMMITTED_OPERATIONAL_REPLAY_SEED') return null;
  if (!plan || stored.attemptId !== plan.attemptId) return null;
  if (stored.operationPlanSha256 !== admittedPlanDigest(plan, admission)) return null;
  if (typeof stored.presentationId !== 'string' || stored.presentationId.length === 0) return null;
  return stored;
}

function scenarioBinding(request, action, plan, testOnly) {
  if (testOnly !== false) return offlineBinding(request, action, plan);
  return Object.freeze({
    principalId: request.principalId,
    taskId: request.taskId,
    action,
    resourceType: RESOURCE_TYPE,
    resourceKey: request.resourceId,
    governanceRevision: plan.governanceRevision,
    issuerId: S2_OWNER_CAPABILITY_ISSUER_B6,
    audience: plan.venue,
  });
}

async function executeSharedReplaySeed(spec) {
  const { session, request, admission, registries, client } = spec;
  const testOnly = spec.testOnly !== false;
  const plan = getB6SessionPlan(session);
  if (!plan || plan.scenarioRole !== 'R_REPLAY') {
    return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_VALIDATION, ['R_PLAN_REQUIRED'], { testOnly });
  }
  if (plan.preExecutionReplayTargetRule !== REPLAY_TARGET_RULE) {
    return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_VALIDATION, ['REPLAY_TARGET_RULE'], { testOnly });
  }
  if (privateCommittedReplaySeedBySession.has(session)) {
    return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_REPLAY, ['SEED_ALREADY_BOUND', 'NO_SECOND_SEED'], {
      testOnly,
      consumed: false,
    });
  }
  if (!registries || typeof registries.consumeJti !== 'function') {
    return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_PRESENTATION, ['OWNED_REGISTRY_REQUIRED'], { testOnly });
  }
  const identity = getB6SessionIdentity(session);
  const presentationId = innerPresentationId(
    identity,
    'COMMITTED_OPERATIONAL_REPLAY_SEED',
    admission.attemptNumber,
    testOnly !== true,
  );
  const binding = scenarioBinding(request, 'COMMITTED_OPERATIONAL_REPLAY_SEED', plan, testOnly);
  const observed = await observeOwnedTerminalTransaction(client, { request, plan, session });
  const outcome = classifyB6CommitOutcome(observed);
  if (outcome !== B6_COMMIT_OUTCOMES.COMMITTED) {
    return structuralDeny(outcome, [outcome, 'SEED_ROLLBACK_NOT_R1_PASS', 'JTI_RELEASED_ON_SEED_ROLLBACK'], {
      testOnly,
      transactionOutcome: outcome,
    });
  }
  let consumed;
  if (!client || typeof client.query !== 'function') {
    return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_TXN, ['SEED_CONSUME_TXN_REQUIRED'], { testOnly });
  }
  try {
    consumed = await withOwnedWriteLeaseTransaction(client, async () => {
      await assertOwnedWriteLeaseTransaction(client);
      return awaitRegistry(registries.consumeJti(presentationId, binding));
    });
  } catch {
    return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_TXN, ['SEED_CONSUME_TXN_FAILED'], { testOnly });
  }
  if (!consumed.ok) {
    return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_PRESENTATION, ['SEED_CONSUME_FAILED'], { testOnly });
  }
  const commitments = publicSeedCommitments(presentationId, binding);
  const remembered = rememberPrivateReplaySeed(session, {
    attemptId: plan.attemptId,
    operationPlanSha256: admittedPlanDigest(plan, admission),
    presentationId,
    presentationBinding: binding,
    presentationIdCommitment: commitments.presentationIdCommitment,
    presentationBindingCommitment: commitments.presentationBindingCommitment,
  });
  if (!remembered.ok) {
    return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_REPLAY, ['SEED_ALREADY_BOUND'], { testOnly });
  }
  const retained = retainCommittedOperationalReplaySeedRecord(session, {
    presentationId,
    presentationIdCommitment: commitments.presentationIdCommitment,
    presentationBindingCommitment: commitments.presentationBindingCommitment,
    presentationBinding: binding,
    operationPlanSha256: admission.operationPlanSha256,
    attemptId: plan.attemptId,
    seedAction: 'COMMITTED_OPERATIONAL_REPLAY_SEED',
    committed: true,
  });
  if (!retained.ok) {
    privateCommittedReplaySeedBySession.delete(session);
    return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_VALIDATION, [retained.decision || 'SEED_RETAIN_FAILED'], { testOnly });
  }
  if (!(await publishOwnerScenarioEvent(client, 'SEED_COMMITTED'))) {
    return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_TXN, ['OWNER_SCENARIO_EVENT_UNPUBLISHED'], { testOnly });
  }
  const publicCommitments = Object.freeze({
    presentationIdCommitment: commitments.presentationIdCommitment,
    presentationBindingCommitment: commitments.presentationBindingCommitment,
  });
  const c = planAttemptCommitments(plan, getB6SessionIdentity(spec.session), 'R_REPLAY_SEED');
  const roleObservations = Object.freeze({
    schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
    attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
    programId: 'B6_OFFLINE_HARNESS_PROGRAM',
    closeoutSetId: 'B6_OFFLINE_HARNESS_CLOSEOUT',
    scenarioId: 'R_REPLAY',
    programRole: 'R',
    attemptId: c.attemptId,
    sessionRefCommitment: c.sessionRefCommitment,
    operationPlanSha256: c.operationPlanSha256,
    canonicalMainSha: '86c6803e991080f89a019ad1d4ba39e032eb325b',
    rule02Blob: 'da7820aa38d1f5d0c686f1891cbb71b47bcba81c',
    rule02Digest: '118222175a259702aae4d026dcc8cce3d4e0e8924c63454aab04cdb86fd818db',
    governanceRevision: (plan && plan.governanceRevision) || 'OPS_PILOT_001_S2_B6_OWNER_LIFECYCLE_OBSERVER_PIN_RECOVERY_GOVERNANCE_20261221',
    authenticLiveAcceptance: false,
    grantsAuthority: false,
    authorityConsumptionCommitment: sha256HexBoundary('OBS_AUTH_COMMITMENT|R_REPLAY|' + String(c.attemptId) + '|PENDING'),
    lifecycleTerminalReason: 'SEED_COMMITTED_STRUCTURAL',
    producerModule: 'authorityControlledOperationalDispatchBoundary',
    observationSchemaVersion: 'S02_MATRIX_V1',
    observationStatus: 'OBSERVED',
    r1SeedCommitted: true,
    privateSeedCustodyBound: true,
    r2ProbeObserved: false,
    durablePresentedState: 'SEED_COMMITTED_AWAITING_PROBE',
    replayDeniedAttributable: false,
    originalPresentationPreserved: true,
    duplicateInsertSuccess: false,
  });
  // Seed alone is partial; probe executor completes R matrix. Receipt retained for probe merge.
  const privateRoleObservationReceipt = mintOwnedExecutorObservation({
    scenarioId: 'R_REPLAY',
    attemptId: c.attemptId,
    operationPlanSha256: c.operationPlanSha256,
    sessionRefCommitment: c.sessionRefCommitment,
    decision: 'SEED_COMMITTED_STRUCTURAL',
    roleObservations,
  });
  return Object.freeze({
    ok: true,
    decision: B6_BOUNDARY_DECISIONS.ALLOW,
    reasons: Object.freeze(['SEED_COMMITTED_STRUCTURAL', 'NOT_GENUINE_DURABLE_REPLAY']),
    acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
    authenticLiveAcceptance: false,
    authenticMutationAuthority: false,
    genuineDurableReplay: false,
    revocationHonored: false,
    stopHonored: false,
    testOnly,
    seedRetained: true,
    transactionOutcome: B6_COMMIT_OUTCOMES.COMMITTED,
    publicCommitments,
    privateRoleObservationReceipt,
    publicFields: Object.freeze({ r1SeedCommitted: true, privateSeedCustodyBound: true }),
    evidence: evidenceFor({
      ok: true,
      decision: 'ALLOW',
      testOnly,
      liveEligibility: false,
      presentationIdCommitment: publicCommitments.presentationIdCommitment,
      presentationBindingCommitment: publicCommitments.presentationBindingCommitment,
    }),
    result: Object.freeze({
      committed: true,
      testOnly,
      transactionOutcome: 'COMMITTED',
      publicCommitments,
    }),
  });
}

async function executeSharedReplayProbe(spec) {
  const { session, request, admission, registries, forceNotPresented, consumeCalls } = spec;
  const testOnly = spec.testOnly !== false;
  const plan = getB6SessionPlan(session);
  const calls = typeof consumeCalls === 'function' ? consumeCalls() : null;
  if (!plan || plan.scenarioRole !== 'R_REPLAY' || plan.preExecutionReplayTargetRule !== REPLAY_TARGET_RULE) {
    return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_VALIDATION, ['REPLAY_TARGET_RULE'], {
      testOnly,
      consumeCalls: calls,
    });
  }
  const seed = readPrivateReplaySeed(session, plan, admission);
  if (!seed) {
    return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_REPLAY, ['MISSING_PRIVATE_SEED', 'NO_CONSUME'], {
      testOnly,
      consumeCalls: calls,
      consumed: false,
    });
  }
  let presented;
  if (forceNotPresented === true) {
    presented = {
      ok: true,
      decision: 'ALLOW',
      reasons: ['NOT_PRESENTED'],
      presented: false,
    };
  } else if (!spec.client || typeof spec.client.query !== 'function') {
    return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_TXN, ['OWNED_TXN_REQUIRED', 'NO_CONSUME'], {
      testOnly,
      consumeCalls: calls,
      consumed: false,
    });
  } else {
    try {
      presented = await withOwnedWriteLeaseTransaction(spec.client, async () => {
        await assertOwnedWriteLeaseTransaction(spec.client);
        return awaitRegistry(registries.hasPresented(seed.presentationId));
      });
    } catch {
      return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_TXN, ['PROBE_TXN_FAILED', 'NO_CONSUME'], {
        testOnly,
        consumeCalls: typeof consumeCalls === 'function' ? consumeCalls() : calls,
        consumed: false,
      });
    }
  }
  const reasons = Array.isArray(presented.reasons) ? presented.reasons : [];
  const notPresented = presented.ok === true
    && (presented.presented === false || reasons.includes('NOT_PRESENTED'));
  if (notPresented) {
    return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_REPLAY, ['NOT_PRESENTED', 'NO_CONSUME'], {
      testOnly,
      consumeCalls: typeof consumeCalls === 'function' ? consumeCalls() : calls,
      consumed: false,
    });
  }
  const continueSignal = presented.ok !== true
    && presented.decision === 'DENY_REPLAY'
    && reasons.includes('JTI_ALREADY_PRESENTED');
  if (!continueSignal) {
    return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_REPLAY, ['HASPRESENTED_NOT_CONTINUE'], {
      testOnly,
      consumeCalls: typeof consumeCalls === 'function' ? consumeCalls() : calls,
    });
  }
  const binding = isPlainObject(seed.presentationBinding)
    ? seed.presentationBinding
    : scenarioBinding(request, 'COMMITTED_OPERATIONAL_REPLAY_PROBE', plan, testOnly);
  let consumed;
  try {
    consumed = await withOwnedWriteLeaseTransaction(spec.client, async () => {
      await assertOwnedWriteLeaseTransaction(spec.client);
      return awaitRegistry(registries.consumeJti(seed.presentationId, binding));
    });
  } catch {
    return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_TXN, ['PROBE_CONSUME_TXN_FAILED'], {
      testOnly,
      consumeCalls: typeof consumeCalls === 'function' ? consumeCalls() : calls,
    });
  }
  const consumeReasons = Array.isArray(consumed.reasons) ? consumed.reasons : [];
  const replayDeny = consumed.decision === 'DENY_REPLAY'
    && (consumeReasons.includes('JTI_REPLAY') || consumeReasons.includes('JTI_UNIQUE_CONFLICT'));
  if (!replayDeny) {
    return structuralDeny(
      consumed.decision || B6_BOUNDARY_DECISIONS.DENY_REPLAY,
      ['CONSUME_NOT_DENY_REPLAY'],
      {
        testOnly,
        consumeCalls: typeof consumeCalls === 'function' ? consumeCalls() : null,
        consumed: true,
      },
    );
  }
  if (!(await publishOwnerScenarioEvent(spec.client, 'REPLAY_DENIED'))) {
    return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_TXN, ['OWNER_SCENARIO_EVENT_UNPUBLISHED'], { testOnly });
  }
  captureB6TerminalEvidenceSnapshot(session);
  const replayIdentity = getB6SessionIdentity(session);
  invalidateB6AuthorizedLabSession(session, 'REPLAY_PROBE_OBSERVED');
  const c = planAttemptCommitments(plan, replayIdentity, 'R_REPLAY');
  const roleObservations = Object.freeze({
    schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
    attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
    programId: 'B6_OFFLINE_HARNESS_PROGRAM',
    closeoutSetId: 'B6_OFFLINE_HARNESS_CLOSEOUT',
    scenarioId: 'R_REPLAY',
    programRole: 'R',
    attemptId: c.attemptId,
    sessionRefCommitment: c.sessionRefCommitment,
    operationPlanSha256: c.operationPlanSha256,
    canonicalMainSha: '86c6803e991080f89a019ad1d4ba39e032eb325b',
    rule02Blob: 'da7820aa38d1f5d0c686f1891cbb71b47bcba81c',
    rule02Digest: '118222175a259702aae4d026dcc8cce3d4e0e8924c63454aab04cdb86fd818db',
    governanceRevision: (plan && plan.governanceRevision) || 'OPS_PILOT_001_S2_B6_OWNER_LIFECYCLE_OBSERVER_PIN_RECOVERY_GOVERNANCE_20261221',
    authenticLiveAcceptance: false,
    grantsAuthority: false,
    authorityConsumptionCommitment: sha256HexBoundary('OBS_AUTH_COMMITMENT|R_REPLAY|' + String(c.attemptId) + '|PENDING'),
    lifecycleTerminalReason: 'DENY_REPLAY',
    producerModule: 'authorityControlledOperationalDispatchBoundary',
    observationSchemaVersion: 'S02_MATRIX_V1',
    observationStatus: 'OBSERVED',
    r1SeedCommitted: true,
    privateSeedCustodyBound: true,
    r2ProbeObserved: true,
    durablePresentedState: 'PRESENTED',
    replayDeniedAttributable: true,
    originalPresentationPreserved: true,
    duplicateInsertSuccess: false,
  });
  const privateRoleObservationReceipt = mintOwnedExecutorObservation({
    scenarioId: 'R_REPLAY',
    attemptId: c.attemptId,
    operationPlanSha256: c.operationPlanSha256,
    sessionRefCommitment: c.sessionRefCommitment,
    decision: 'DENY_REPLAY',
    roleObservations,
  });
  return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_REPLAY, ['DENY_REPLAY', 'PROBE_DISCRIMINATOR_MATCHED'], {
    testOnly,
    consumeCalls: typeof consumeCalls === 'function' ? consumeCalls() : null,
    consumed: true,
    terminalized: true,
    transactionOutcome: 'PROBE_DENY_REPLAY',
    privateRoleObservationReceipt,
    publicFields: Object.freeze({
      replayProbeMatched: true,
      genuineDurableReplay: false,
      r1SeedCommitted: true,
      privateSeedCustodyBound: true,
      r2ProbeObserved: true,
      durablePresentedState: 'PRESENTED',
      replayDeniedAttributable: true,
      originalPresentationPreserved: true,
      duplicateInsertSuccess: false,
    }),
  });
}

async function executeSharedBoundedRollback(spec) {
  const testOnly = spec.testOnly !== false;
  const observed = await observeOwnedTerminalTransaction(spec.client, {
    ...spec,
    rollbackAfterMutation: true,
  });
  const outcome = classifyB6CommitOutcome(observed);
  const boundedRollbackObserved = outcome === B6_COMMIT_OUTCOMES.ROLLBACK_OBSERVED
    && observed.sqlBound === true
    && observed.workCompleted === true
    && observed.rollbackResponse === 'OK'
    && observed.readOnlyObservation === 'ABSENT'
    && observed.malformedSql !== true;
  const plan = spec.plan || getB6SessionPlan(spec.session);
  const identity = getB6SessionIdentity(spec.session);
  if (boundedRollbackObserved === true && !(await publishOwnerScenarioEvent(spec.client, 'ROLLBACK_OBSERVED'))) {
    return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_TXN, ['OWNER_SCENARIO_EVENT_UNPUBLISHED'], { testOnly });
  }
  captureB6TerminalEvidenceSnapshot(spec.session);
  const terminalized = invalidateB6AuthorizedLabSession(spec.session, outcome);
  const c = planAttemptCommitments(plan, identity, 'B_ROLLBACK');
  const roleObservations = Object.freeze({
    ...commonObsFields({
      scenarioId: 'B_ROLLBACK',
      attemptId: c.attemptId,
      sessionRefCommitment: c.sessionRefCommitment,
      operationPlanSha256: c.operationPlanSha256,
      decision: boundedRollbackObserved === true ? 'ROLLBACK_OBSERVED' : String(outcome),
      plan,
    }),
    mutationAttempted: true,
    mutationCompletedEvidence: boundedRollbackObserved === true ? true : (observed.workCompleted === true),
    intendedPostMutationFailure: true,
    helperReturned: boundedRollbackObserved === true ? true : (observed.helperReturned === true),
    boundedRollbackObserved: boundedRollbackObserved === true,
    reconciliationIdentityExact: boundedRollbackObserved === true ? true : (observed.reconciliationIdentityExact === true),
    // Distinct enums for positive shared offline rollback: FAILED commit + OK rollback + ROLLBACK_OBSERVED.
    commitResponse: boundedRollbackObserved === true
      ? 'FAILED'
      : (observed.commitResponse === 'OK' || observed.commitResponse === 'FAILED'
        ? observed.commitResponse
        : 'FAILED'),
    rollbackResponse: boundedRollbackObserved === true
      ? 'OK'
      : (observed.rollbackResponse === 'OK' || observed.rollbackResponse === 'FAILED' || observed.rollbackResponse === 'NOT_ATTEMPTED'
        ? observed.rollbackResponse
        : 'OK'),
    classifiedOutcome: boundedRollbackObserved === true
      ? 'ROLLBACK_OBSERVED'
      : (outcome === 'ROLLBACK_OBSERVED' || outcome === 'FAILED' || outcome === 'NOT_ATTEMPTED'
        ? String(outcome)
        : 'FAILED'),
  });
  const privateRoleObservationReceipt = (boundedRollbackObserved === true)
    ? mintOwnedExecutorObservation({
      scenarioId: 'B_ROLLBACK',
      attemptId: c.attemptId,
      operationPlanSha256: c.operationPlanSha256,
      sessionRefCommitment: c.sessionRefCommitment,
      decision: String(outcome),
      roleObservations,
    })
    : null;
  return structuralDeny(outcome, [outcome, 'BOUNDED_ROLLBACK_TERMINALIZED', 'SEED_TXN_NOT_SHARED'], {
    testOnly,
    transactionOutcome: outcome,
    terminalized: terminalized === true,
    privateRoleObservationReceipt,
    publicFields: Object.freeze({
      seedTxnShared: false,
      boundedRollbackObserved,
      boundParameterCount: observed.boundParameterCount,
      reconciliationIdentityExact: observed.reconciliationIdentityExact === true,
      malformedSql: observed.malformedSql === true,
      mutationAttempted: true,
      mutationCompletedEvidence: observed.workCompleted === true,
      intendedPostMutationFailure: true,
      helperReturned: observed.helperReturned === true,
      commitResponse: String(observed.commitResponse || 'FAILED'),
      rollbackResponse: String(observed.rollbackResponse || 'OK'),
      classifiedOutcome: String(outcome),
    }),
  });
}

async function executeSharedEmergencyStop(spec) {
  const testOnly = spec.testOnly !== false;
  const plan = spec.plan || getB6SessionPlan(spec.session);
  const identity = getB6SessionIdentity(spec.session);
  const honoredTrigger = triggerB6SessionEmergencyStop(spec.session) === true;
  const checkpoint = assertB6SessionSecurityCheckpoint(spec.session);
  const checkpointReasons = Array.isArray(checkpoint && checkpoint.reasons) ? checkpoint.reasons : [];
  const checkpointAttributed = honoredTrigger === true
    && checkpoint
    && checkpoint.ok !== true
    && checkpointReasons.includes('EMERGENCY_STOP');
  const admittedIdentity = admittedRequestIdentity(spec && spec.request);
  let admitReasons = [];
  if (checkpointAttributed && admittedIdentity) {
    const admitted = admitB6SessionAction(spec.session, {
      action: 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT',
      principalId: admittedIdentity.principalId,
      taskId: admittedIdentity.taskId,
      resourceId: admittedIdentity.resourceId,
    });
    admitReasons = Array.isArray(admitted && admitted.reasons) ? admitted.reasons : [];
  }
  const subsequent = checkpointAttributed === true && admitReasons.includes('EMERGENCY_STOP');
  if (honoredTrigger === true && !(await publishOwnerScenarioEvent(spec.client, 'STOP_TRIGGERED'))) {
    return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_TXN, ['OWNER_SCENARIO_EVENT_UNPUBLISHED'], { testOnly });
  }
  if (subsequent === true && !(await publishOwnerScenarioEvent(spec.client, 'SUBSEQUENT_MUTATION_DENIED'))) {
    return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_TXN, ['OWNER_SCENARIO_EVENT_UNPUBLISHED'], { testOnly });
  }
  const c = planAttemptCommitments(plan, identity, 'S_STOP');
  const roleObservations = Object.freeze({
    schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
    attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
    programId: 'B6_OFFLINE_HARNESS_PROGRAM',
    closeoutSetId: 'B6_OFFLINE_HARNESS_CLOSEOUT',
    scenarioId: 'S_STOP',
    programRole: 'S_STOP',
    attemptId: c.attemptId,
    sessionRefCommitment: c.sessionRefCommitment,
    operationPlanSha256: c.operationPlanSha256,
    canonicalMainSha: '86c6803e991080f89a019ad1d4ba39e032eb325b',
    rule02Blob: 'da7820aa38d1f5d0c686f1891cbb71b47bcba81c',
    rule02Digest: '118222175a259702aae4d026dcc8cce3d4e0e8924c63454aab04cdb86fd818db',
    governanceRevision: (plan && plan.governanceRevision) || 'OPS_PILOT_001_S2_B6_OWNER_LIFECYCLE_OBSERVER_PIN_RECOVERY_GOVERNANCE_20261221',
    authenticLiveAcceptance: false,
    grantsAuthority: false,
    authorityConsumptionCommitment: sha256HexBoundary('OBS_AUTH_COMMITMENT|S_STOP|' + String(c.attemptId) + '|PENDING'),
    lifecycleTerminalReason: subsequent ? 'EMERGENCY_STOP' : 'STOP_NOT_ATTRIBUTABLE',
    producerModule: 'authorityControlledOperationalDispatchBoundary',
    observationSchemaVersion: 'S02_MATRIX_V1',
    observationStatus: 'OBSERVED',
    emergencyStopTriggered: honoredTrigger === true,
    checkpointAttributed: checkpointAttributed === true,
    subsequentMutationDeniedViaAdmit: subsequent === true,
    denialReason: subsequent ? 'EMERGENCY_STOP' : 'STOP_NOT_ATTRIBUTABLE',
    terminalized: honoredTrigger === true,
  });
  const privateRoleObservationReceipt = (subsequent === true)
    ? mintOwnedExecutorObservation({
      scenarioId: 'S_STOP',
      attemptId: c.attemptId,
      operationPlanSha256: c.operationPlanSha256,
      sessionRefCommitment: c.sessionRefCommitment,
      decision: 'EMERGENCY_STOP',
      roleObservations,
    })
    : null;
  return structuralDeny(B6_BOUNDARY_DECISIONS.DENY_STOP_OR_REVOCATION, [
    'EMERGENCY_STOP',
    subsequent ? 'SUBSEQUENT_MUTATION_DENIED' : 'STOP_NOT_ATTRIBUTABLE',
  ], {
    testOnly,
    stopHonored: subsequent,
    terminalized: honoredTrigger,
    privateRoleObservationReceipt,
    publicFields: Object.freeze({
      stopHonored: subsequent,
      revocationHonored: false,
      subsequentMutationDenied: subsequent,
      checkpointReason: checkpointReasons.includes('EMERGENCY_STOP') ? 'EMERGENCY_STOP' : null,
      emergencyStopTriggered: honoredTrigger === true,
      checkpointAttributed: checkpointAttributed === true,
      subsequentMutationDeniedViaAdmit: subsequent === true,
      denialReason: subsequent ? 'EMERGENCY_STOP' : 'STOP_NOT_ATTRIBUTABLE',
      terminalized: honoredTrigger === true,
    }),
  });
}

function admittedRequestIdentity(request) {
  if (!request || typeof request !== 'object') return null;
  if (typeof request.principalId !== 'string' || request.principalId.length === 0) return null;
  if (typeof request.taskId !== 'string' || request.taskId.length === 0) return null;
  if (typeof request.resourceId !== 'string' || request.resourceId.length === 0) return null;
  return Object.freeze({
    principalId: request.principalId,
    taskId: request.taskId,
    resourceId: request.resourceId,
  });
}

export async function revokeOuterJtiInOwnedTransaction(client, registries, identity, plan, request, session = null) {
  const selected = selectB6RevokeKey(identity);
  if (!selected.ok || !identity || selected.key !== identity.jtiSha256) {
    return Object.freeze({
      ok: false,
      revocationHonored: false,
      stopHonored: false,
      ownedTxn: false,
      reason: selected.reason || 'OUTER_JTI_REQUIRED',
    });
  }
  if (identity.capabilityId != null && selected.key === identity.capabilityId) {
    return Object.freeze({
      ok: false,
      revocationHonored: false,
      stopHonored: false,
      ownedTxn: false,
      reason: 'CAPABILITY_ID_IS_NOT_REVOKE_KEY',
    });
  }
  const scope = registryScope(plan);
  if (!scope || typeof scope.governanceRevision !== 'string' || scope.governanceRevision.length === 0) {
    return Object.freeze({
      ok: false,
      revocationHonored: false,
      stopHonored: false,
      ownedTxn: false,
      reason: 'GOVERNANCE_REVISION_REQUIRED',
    });
  }
  if (!client || typeof client.query !== 'function' || !registries || typeof registries.revoke !== 'function') {
    return Object.freeze({
      ok: false,
      revocationHonored: false,
      stopHonored: false,
      ownedTxn: false,
      reason: 'OWNED_CLIENT_REQUIRED',
    });
  }
  let revoked;
  try {
    revoked = await withOwnedWriteLeaseTransaction(client, async () => {
      await assertOwnedWriteLeaseTransaction(client);
      return awaitRegistry(registries.revoke(selected.key, 'S_REVOKE', scope));
    });
  } catch {
    return Object.freeze({
      ok: false,
      revocationHonored: false,
      stopHonored: false,
      ownedTxn: false,
      reason: 'REVOKE_TXN_FAILED',
    });
  }
  if (!revoked || revoked.ok !== true) {
    return Object.freeze({
      ok: false,
      revocationHonored: false,
      stopHonored: false,
      ownedTxn: true,
      reason: 'REVOCATION_NOT_HONORED',
    });
  }
  const admitted = admittedRequestIdentity(request);
  if (!admitted) {
    return Object.freeze({
      ok: false,
      revocationHonored: false,
      stopHonored: false,
      ownedTxn: true,
      reason: 'ADMITTED_REQUEST_IDENTITY_REQUIRED',
      subsequentDecision: null,
    });
  }
  const liveOwnedBinding = session ? readB6OwnedClientBinding(session) : null;
  const liveOwnedClient = liveOwnedBinding != null && isB6PrivatelyOwnedClient(client, liveOwnedBinding) === true;
  const ownedClient = ownedDisposableClients.has(client) === true || liveOwnedClient === true;
  let independentRevocationReconcile = false;
  try {
    const reconciled = ownedClient
      ? await withOwnedWriteLeaseTransaction(client, async () => {
        await assertOwnedWriteLeaseTransaction(client);
        return awaitRegistry(registries.isRevoked(selected.key, scope));
      })
      : await awaitRegistry(registries.isRevoked(selected.key, scope));
    independentRevocationReconcile = attributedRevocationResult(reconciled) != null;
  } catch {
    independentRevocationReconcile = false;
  }
  // F05: subsequent denial through the real canonical mutation route
  // (executeCanonicalMutationSequence PRE-phase outer-JTI gate), same revoked outer identity.
  // A free-standing enforceOuterJtiRevocationGate call is not sufficient proof.
  // Note: S_REVOKE sessions only permit DURABLE_REVOKE_OUTER_JTI (maxOperationCount=1) and the
  // outer revoke already holds inFlight — a nested withB6AdmittedInFlight(BIND) cannot run.
  // The production-shared proof is the mutation sequence itself under identityOverride
  // (non-authentic getB6SessionIdentity is intentionally null).
  let subsequentDenialViaCanonicalEnforcement = false;
  let subsequentDenialViaCanonicalMutationAdmission = false;
  let subsequentAdmissionDecision = null;
  if (session && admitted && identity && typeof identity.jtiSha256 === 'string') {
    try {
      const probeClient = ownedClient ? client : createInertNonAuthenticClient('SHARED_OFFLINE_BIND_RELEASE').client;
      const subsequent = await executeCanonicalMutationSequence({
        session,
        request: {
          principalId: admitted.principalId,
          taskId: admitted.taskId,
          resourceId: admitted.resourceId,
        },
        admission: Object.freeze({
          attemptNumber: Number.isSafeInteger(admitted.attemptNumber) ? admitted.attemptNumber : 1,
          subsequentAdmissionProbe: true,
        }),
        action: 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT',
        authentic: false,
        client: probeClient,
        registries,
        identityOverride: identity,
      });
      subsequentAdmissionDecision = subsequent && subsequent.decision
        ? subsequent.decision
        : (subsequent && subsequent.ok === false ? 'DENY' : null);
      const reasons = (subsequent && Array.isArray(subsequent.reasons)) ? subsequent.reasons : [];
      subsequentDenialViaCanonicalMutationAdmission = (
        subsequent != null
        && subsequent.ok === false
        && (
          subsequent.decision === B6_BOUNDARY_DECISIONS.DENY_REVOKED
          || subsequent.decision === 'DENY_REVOKED'
          || reasons.includes('JTI_REVOKED')
          || reasons.includes('OUTER_JTI_REVOKED')
        )
      );
      subsequentDenialViaCanonicalEnforcement = subsequentDenialViaCanonicalMutationAdmission;
    } catch (err) {
      const code = err && typeof err.publicCode === 'string'
        ? err.publicCode
        : (err && typeof err.code === 'string' ? err.code : null);
      subsequentAdmissionDecision = code;
      subsequentDenialViaCanonicalMutationAdmission = code === 'DENY_REVOKED';
      subsequentDenialViaCanonicalEnforcement = subsequentDenialViaCanonicalMutationAdmission;
    }
  }
  if (!subsequentDenialViaCanonicalMutationAdmission) {
    // F05: helper-only assertCanonicalMutationOuterJtiAdmission must NOT set
    // subsequentDenialViaCanonicalMutationAdmission. Diagnostic decision only.
    try {
      await assertCanonicalMutationOuterJtiAdmission(registries, identity, plan);
      if (subsequentAdmissionDecision == null) {
        subsequentAdmissionDecision = 'ALLOW_UNEXPECTED_AFTER_REVOKE';
      }
      subsequentDenialViaCanonicalEnforcement = false;
    } catch (err) {
      const code = err && typeof err.publicCode === 'string' ? err.publicCode : null;
      if (subsequentAdmissionDecision == null) subsequentAdmissionDecision = code;
      // Never attribute mutation-admission denial to helper-only fallback.
      subsequentDenialViaCanonicalEnforcement = false;
    }
  }
  // Supplemental consumeJti — never sole proof.
  let registryConsumeSupplemental = null;
  try {
    registryConsumeSupplemental = await withOwnedWriteLeaseTransaction(client, async () => {
      await assertOwnedWriteLeaseTransaction(client);
      return awaitRegistry(registries.consumeJti(selected.key, {
        principalId: admitted.principalId,
        taskId: admitted.taskId,
        action: 'DURABLE_REVOKE_OUTER_JTI',
        resourceType: RESOURCE_TYPE,
        resourceKey: admitted.resourceId,
        governanceRevision: scope.governanceRevision,
        issuerId: scope.issuerId,
        audience: scope.audience,
      }));
    });
  } catch {
    registryConsumeSupplemental = null;
  }
  const registryOnly = registryConsumeSupplemental
    && registryConsumeSupplemental.ok !== true
    && (registryConsumeSupplemental.decision === 'DENY_REVOKED'
      || (Array.isArray(registryConsumeSupplemental.reasons) && registryConsumeSupplemental.reasons.includes('JTI_REVOKED')));
  const attributable = independentRevocationReconcile === true
    && subsequentDenialViaCanonicalEnforcement === true
    && subsequentDenialViaCanonicalMutationAdmission === true;
  if (independentRevocationReconcile === true && !(await publishOwnerScenarioEvent(client, 'REVOKE_COMMITTED'))) {
    return Object.freeze({
      ok: false,
      revocationHonored: false,
      reason: 'OWNER_SCENARIO_EVENT_UNPUBLISHED',
      privateRoleObservationReceipt: null,
    });
  }
  if (attributable === true && !(await publishOwnerScenarioEvent(client, 'SUBSEQUENT_DENIAL'))) {
    return Object.freeze({
      ok: false,
      revocationHonored: false,
      reason: 'OWNER_SCENARIO_EVENT_UNPUBLISHED',
      privateRoleObservationReceipt: null,
    });
  }
  const roleObservations = Object.freeze({
    schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
    attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
    programId: 'B6_OFFLINE_HARNESS_PROGRAM',
    closeoutSetId: 'B6_OFFLINE_HARNESS_CLOSEOUT',
    scenarioId: 'S_REVOKE',
    programRole: 'S_REVOKE',
    attemptId: (plan && plan.attemptId) || 'S_REVOKE',
    sessionRefCommitment: activeNonAuthenticSessionCommitment || sha256HexBoundary(selected.key),
    operationPlanSha256: (plan && typeof plan.operationPlanSha256 === 'string' && plan.operationPlanSha256.length === 64)
      ? plan.operationPlanSha256
      : (identity && typeof identity.operationPlanSha256 === 'string' && identity.operationPlanSha256.length === 64)
        ? identity.operationPlanSha256
        : (plan && typeof plan.attemptId === 'string' && typeof plan.scenarioId === 'string')
          ? computeOperationPlanSha256(plan)
          : sha256HexBoundary(JSON.stringify({ attemptId: (plan && plan.attemptId) || 'S_REVOKE', role: 'S_REVOKE' })),
    canonicalMainSha: '86c6803e991080f89a019ad1d4ba39e032eb325b',
    rule02Blob: 'da7820aa38d1f5d0c686f1891cbb71b47bcba81c',
    rule02Digest: '118222175a259702aae4d026dcc8cce3d4e0e8924c63454aab04cdb86fd818db',
    governanceRevision: scope.governanceRevision || 'OPS_PILOT_001_S2_B6_OWNER_LIFECYCLE_OBSERVER_PIN_RECOVERY_GOVERNANCE_20261221',
    authenticLiveAcceptance: false,
    grantsAuthority: false,
    authorityConsumptionCommitment: sha256HexBoundary('OBS_AUTH_COMMITMENT|UNKNOWN|' + String((plan && plan.attemptId) || 'S_REVOKE') + '|PENDING'),
    lifecycleTerminalReason: attributable ? 'DENY_REVOKED' : 'SUBSEQUENT_DENIAL_NOT_ATTRIBUTABLE',
    producerModule: 'authorityControlledOperationalDispatchBoundary',
    observationSchemaVersion: 'S02_MATRIX_V1',
    observationStatus: 'OBSERVED',
    outerJtiSelected: selected.key,
    capabilityIdSeparated: identity.capabilityId == null || identity.capabilityId !== selected.key,
    ownedDurableRevokeTxn: true,
    revocationCommitted: true,
    independentRevocationReconcile,
    subsequentDenialViaCanonicalEnforcement,
    subsequentDenialViaCanonicalMutationAdmission,
    subsequentAdmissionDecision,
    registryOnlyConsumeAsSoleProof: registryOnly === true && subsequentDenialViaCanonicalEnforcement !== true,
    denialReason: attributable ? 'DENY_REVOKED' : 'SUBSEQUENT_DENIAL_NOT_ATTRIBUTABLE',
    terminalized: attributable === true,
  });
  const privateObservationReceipt = mintOwnedExecutorObservation({
    scenarioId: 'S_REVOKE',
    attemptId: roleObservations.attemptId,
    operationPlanSha256: roleObservations.operationPlanSha256,
    sessionRefCommitment: roleObservations.sessionRefCommitment,
    decision: attributable ? 'DENY_REVOKED' : 'SUBSEQUENT_DENIAL_NOT_ATTRIBUTABLE',
    roleObservations,
  });
  return Object.freeze({
    ok: attributable === true,
    revocationHonored: attributable === true,
    stopHonored: false,
    ownedTxn: true,
    reason: attributable ? 'SUBSEQUENT_MUTATION_DENIED_REVOKED' : 'SUBSEQUENT_DENIAL_NOT_ATTRIBUTABLE',
    subsequentDecision: subsequentAdmissionDecision || (registryConsumeSupplemental ? registryConsumeSupplemental.decision : null),
    publicObservation: Object.freeze({
      outerJtiSelected: selected.key,
      capabilityIdSeparated: roleObservations.capabilityIdSeparated,
      ownedDurableRevokeTxn: true,
      revocationCommitted: true,
      independentRevocationReconcile,
      subsequentDenialViaCanonicalEnforcement,
      subsequentDenialViaCanonicalMutationAdmission,
      subsequentAdmissionDecision,
      registryOnlyConsumeAsSoleProof: roleObservations.registryOnlyConsumeAsSoleProof,
      denialReason: roleObservations.denialReason,
      terminalized: attributable === true,
    }),
    privateRoleObservationReceipt: privateObservationReceipt,
  });
}


async function executeSharedBind(spec) {
  const testOnly = spec.testOnly !== false;
  const { session, request, admission, registries } = spec;
  const plan = getB6SessionPlan(session);
  if (!plan || plan.scenarioRole !== 'P_BIND_RELEASE') {
    return deny(B6_BOUNDARY_DECISIONS.DENY_VALIDATION, ['P_PLAN_REQUIRED'], { testOnly });
  }
  // F03: production-shared bind via executeCanonicalMutationSequence + injected non-auth client.
  // Observations/ids come only from observed sequence results — no manufactured positives.
  const inert = createInertNonAuthenticClient('SHARED_OFFLINE_BIND_RELEASE');
  const sequence = await executeCanonicalMutationSequence({
    session,
    request,
    admission,
    action: 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT',
    authentic: false,
    client: inert.client,
    registries: registries || createOfflineTestOnlyDurableRegistryDoubles(),
  });
  return Object.freeze({
    ...sequence,
    testOnly: true,
    sharedOfflineMechanics: true,
    authenticLiveAcceptance: false,
    authenticMutationAuthority: false,
  });
}

async function executeSharedRelease(spec) {
  const testOnly = spec.testOnly !== false;
  const { session, request, admission, registries } = spec;
  const plan = getB6SessionPlan(session);
  if (!plan || plan.scenarioRole !== 'P_BIND_RELEASE') {
    return deny(B6_BOUNDARY_DECISIONS.DENY_VALIDATION, ['P_PLAN_REQUIRED'], { testOnly });
  }
  const prior = persistedBySession.get(session);
  if (!prior || prior.observedLeaseVersionSource !== 'LEASE_VERSION_COLUMN') {
    return deny(B6_BOUNDARY_DECISIONS.DENY_VALIDATION, ['MISSING_CANONICAL_BIND_OBSERVATION'], { testOnly });
  }
  // F03: production-shared release via the same canonical mutation sequence.
  // Seed inert from observed bind prior so release baseline sees PRESENT lease facts.
  const inert = createInertNonAuthenticClient('SHARED_OFFLINE_BIND_RELEASE', {
    task_id: request.taskId,
    resource_type: RESOURCE_TYPE,
    resource_key: request.resourceId,
    actor_id: request.principalId,
    claim_key: prior.claimId,
    lease_key: prior.leaseId,
    fencing_epoch: prior.fencingEpoch,
    governance_revision: TASK_CLAIM_GOVERNANCE_REVISION,
    access_mode: 'WRITE',
    status: 'HELD',
    leaseReleased: false,
  });
  const sequence = await executeCanonicalMutationSequence({
    session,
    request,
    admission,
    action: 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT',
    authentic: false,
    client: inert.client,
    registries: registries || createOfflineTestOnlyDurableRegistryDoubles(),
  });
  return Object.freeze({
    ...sequence,
    testOnly: true,
    sharedOfflineMechanics: true,
    authenticLiveAcceptance: false,
    authenticMutationAuthority: false,
  });
}


async function executeSharedDurableRevoke(spec) {
  const testOnly = spec.testOnly !== false;
  let identity = getB6SessionIdentity(spec.session);
  // Non-authentic seams intentionally expose null identity via session module.
  // Shared offline mechanics synthesize a structural outer JTI distinct from capability id
  // without claiming authentic/live trust (testOnly / non-genuine only).
  if (!identity && testOnly === true && spec.sharedOfflineMechanics === true) {
    const planForId = getB6SessionPlan(spec.session) || spec.plan || null;
    const attemptId = (planForId && planForId.attemptId) || 'S_REVOKE';
    const planDigest = (planForId && typeof planForId.operationPlanSha256 === 'string')
      ? planForId.operationPlanSha256
      : sha256HexBoundary(`OFFLINE_PLAN|${attemptId}`);
    const outer = sha256HexBoundary(`OFFLINE_STRUCTURAL_OUTER_JTI|${attemptId}|${planDigest}`);
    const capability = sha256HexBoundary(`OFFLINE_STRUCTURAL_CAPABILITY|${attemptId}|${planDigest}`);
    identity = Object.freeze({
      jtiSha256: outer,
      capabilityId: capability,
      testOnly: true,
      authentic: false,
      structuralOffline: true,
    });
  }
  // Pass session so F05 subsequent admission runs on the still-open session before terminalize.
  const outcome = await revokeOuterJtiInOwnedTransaction(
    spec.client,
    spec.registries,
    identity,
    spec.plan || getB6SessionPlan(spec.session),
    spec.request,
    spec.session,
  );
  if (outcome.revocationHonored === true) {
    captureB6TerminalEvidenceSnapshot(spec.session);
    invalidateB6AuthorizedLabSession(spec.session, 'REVOKED');
  }
  const obs = outcome.publicObservation || {};
  return structuralDeny(
    outcome.revocationHonored === true ? 'DENY_REVOKED' : B6_BOUNDARY_DECISIONS.DENY_STOP_OR_REVOCATION,
    outcome.revocationHonored === true
      ? ['JTI_REVOKED', 'REVOCATION_HONORED', 'OUTER_JTI_MUTATION_GATE']
      : [outcome.reason || 'REVOCATION_NOT_HONORED'],
    {
      testOnly,
      terminalized: outcome.revocationHonored === true,
      privateRoleObservationReceipt: outcome.privateRoleObservationReceipt || null,
      publicFields: Object.freeze({
        revocationHonored: outcome.revocationHonored === true,
        stopHonored: false,
        ownedTxn: outcome.ownedTxn === true,
        outerJtiSelected: obs.outerJtiSelected || (identity && identity.jtiSha256) || null,
        capabilityIdSeparated: obs.capabilityIdSeparated === true,
        ownedDurableRevokeTxn: obs.ownedDurableRevokeTxn === true,
        revocationCommitted: obs.revocationCommitted === true,
        independentRevocationReconcile: obs.independentRevocationReconcile === true,
        subsequentDenialViaCanonicalEnforcement: obs.subsequentDenialViaCanonicalEnforcement === true,
        subsequentDenialViaCanonicalMutationAdmission: obs.subsequentDenialViaCanonicalMutationAdmission === true,
        subsequentAdmissionDecision: obs.subsequentAdmissionDecision || null,
        registryOnlyConsumeAsSoleProof: obs.registryOnlyConsumeAsSoleProof === true,
        denialReason: obs.denialReason || null,
        terminalized: outcome.revocationHonored === true,
      }),
    },
  );
}
function rejectScenarioCaller(request) {
  return callerAuthorityViolation(request) || callerReplayTarget(request);
}

async function runOfflineScenario(session, request, action, work) {
  const callerReject = rejectScenarioCaller(request);
  if (callerReject) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_CALLER_AUTHORITY, [callerReject], { testOnly: true });
  }
  if (!isNonAuthenticB6SessionSeam(session)) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_SESSION, ['TEST_ONLY_SEAM_REQUIRED'], { testOnly: true });
  }
  return withB6AdmittedInFlight(session, {
    action,
    principalId: request.principalId,
    taskId: request.taskId,
    resourceId: request.resourceId,
  }, work);
}

function buildInternallyOwnedScenarioDeps(session, ticket) {
  const client = requireBrandedClient(session, ticket);
  if (!client) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_OWNED_CLIENT, [
      'OWNED_CLIENT_NOT_BOUND',
      'BOUNDARY_DOES_NOT_PREPARE_OR_START',
      'BOUNDARY_DOES_NOT_INVOKE_SUITE',
    ]);
  }
  const plan = getB6SessionPlan(session);
  if (!plan) return deny(B6_BOUNDARY_DECISIONS.DENY_SESSION, ['PLAN_UNAVAILABLE']);
  const registries = createDurableAuthorityRegistries(client, {
    issuerId: S2_OWNER_CAPABILITY_ISSUER_B6,
    audience: plan.venue,
    requireOwnedTxn: true,
  });
  return { ok: true, client, registries, plan };
}

async function runDormantProductionScenario(session, request, deps, action, execute, ticket) {
  if (deps !== undefined) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_CALLER_AUTHORITY, ['CALLER_DEPS_NOT_AUTHORITY']);
  }
  if (!ticket || typeof ticket !== 'object' || ticket.cloned === true || ticket.testOnly === true) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_OWNED_CLIENT, ['LIFECYCLE_TICKET_REQUIRED']);
  }
  const callerReject = rejectScenarioCaller(request);
  if (callerReject) return deny(B6_BOUNDARY_DECISIONS.DENY_CALLER_AUTHORITY, [callerReject]);
  if (!isLiveB6AuthorizedLabSession(session)) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_SESSION, ['SESSION_NOT_LIVE']);
  }
  if (OPS_PILOT_B6_LIVE_ELIGIBILITY !== true) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_LIVE_ELIGIBILITY, ['B6_LIVE_ELIGIBILITY_FALSE']);
  }
  return withB6AdmittedInFlight(session, {
    action,
    principalId: request.principalId,
    taskId: request.taskId,
    resourceId: request.resourceId,
  }, async (admission) => {
    const owned = buildInternallyOwnedScenarioDeps(session, ticket);
    if (!owned.ok) return owned;
    return execute({
      session,
      request,
      admission,
      registries: owned.registries,
      client: owned.client,
      plan: owned.plan,
      authentic: true,
      testOnly: false,
    });
  });
}

export async function committedOperationalReplaySeed(session, request, deps, ticket) {
  const seeded = await runDormantProductionScenario(
    session,
    request,
    deps,
    'COMMITTED_OPERATIONAL_REPLAY_SEED',
    (owned) => executeSharedReplaySeed(owned),
    ticket,
  );
  if (seeded && seeded.ok === true && seeded.seedRetained === true) await holdForOwnerTransientObservation();
  return seeded;
}

export async function committedOperationalReplayProbe(session, request, deps, ticket) {
  return runDormantProductionScenario(
    session,
    request,
    deps,
    'COMMITTED_OPERATIONAL_REPLAY_PROBE',
    (owned) => executeSharedReplayProbe(owned),
    ticket,
  );
}

export async function failureRollbackBoundedMutation(session, request, deps, ticket) {
  return runDormantProductionScenario(
    session,
    request,
    deps,
    'FAILURE_ROLLBACK_BOUNDED_MUTATION',
    (owned) => executeSharedBoundedRollback(owned),
    ticket,
  );
}

export async function triggerEmergencyStopBounded(session, request, deps, ticket) {
  await holdForOwnerTransientObservation();
  return runDormantProductionScenario(
    session,
    request,
    deps,
    'TRIGGER_EMERGENCY_STOP',
    (owned) => executeSharedEmergencyStop(owned),
    ticket,
  );
}

/**
 * Offline-capable attributable canonical revocation enforcement (S05).
 * Does not perform live PostgreSQL / registry mutation. Registry-only denial
 * is insufficient — requires owned committed revoke + independent reconcile +
 * subsequent denial via the admitted mutation path.
 */
export function enforceAttributableCanonicalRevocation(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_MALFORMED',
      reasons: Object.freeze(['INPUT_REQUIRED']),
      committedRevocationObserved: false,
      registryOnlyInsufficient: true,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    });
  }
  if (input.scenarioId !== 'S_REVOKE') {
    return Object.freeze({
      ok: false,
      decision: 'DENY_SCENARIO',
      reasons: Object.freeze(['S_REVOKE_REQUIRED']),
      committedRevocationObserved: false,
      registryOnlyInsufficient: true,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    });
  }
  // F05: reject caller-asserted observation bags / registry-only / terminal-only substitutes.
  // Require owned private revoke observation custody from the actual executor path.
  let ownedMaterial = null;
  if (input.privateRoleObservationReceipt
    && input.privateRoleObservationReceipt.kind === 'B6_PRIVATE_ROLE_OBSERVATION_RECEIPT') {
    ownedMaterial = peekPrivateRoleObservationReceipt(input.privateRoleObservationReceipt);
  } else if (isBoundConsumedPrivateRoleObservation(input.ownedPrivateObservationToken) === true) {
    ownedMaterial = readConsumedPrivateRoleObservation(input.ownedPrivateObservationToken);
  }
  if (!ownedMaterial
    || ownedMaterial.scenarioId !== 'S_REVOKE'
    || !ownedMaterial.roleObservations
    || ownedMaterial.producerProvenanceClass !== 'OWNED_PRIVATE_PRODUCER') {
    return Object.freeze({
      ok: false,
      decision: 'DENY_CALLER_ASSERTED_REVOKE_INSUFFICIENT',
      reasons: Object.freeze(['OWNED_REVOKE_TXN_PROVENANCE_REQUIRED']),
      committedRevocationObserved: false,
      registryOnlyInsufficient: true,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    });
  }
  const obs = ownedMaterial.roleObservations;
  const outerJti = typeof input.outerJtiSelected === 'string' && input.outerJtiSelected.length > 0
    ? input.outerJtiSelected
    : (typeof obs.outerJtiSelected === 'string' ? obs.outerJtiSelected : '');
  if (!outerJti) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_OUTER_JTI',
      reasons: Object.freeze(['OUTER_JTI_REQUIRED']),
      committedRevocationObserved: false,
      registryOnlyInsufficient: true,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    });
  }
  if (obs.outerJtiSelected !== outerJti) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_OUTER_JTI_MISMATCH',
      reasons: Object.freeze(['OUTER_JTI_BINDING_REQUIRED']),
      committedRevocationObserved: false,
      registryOnlyInsufficient: true,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    });
  }
  if (obs.registryOnlyConsumeAsSoleProof === true) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_REGISTRY_ONLY_INSUFFICIENT',
      reasons: Object.freeze(['REGISTRY_ONLY_CONSUME_INSUFFICIENT']),
      committedRevocationObserved: false,
      registryOnlyInsufficient: true,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    });
  }
  // STOP vs REVOKE remain distinct: emergency-stop denial reasons are not revoke attribution.
  if (obs.denialReason === 'EMERGENCY_STOP' || obs.scenarioId === 'S_STOP') {
    return Object.freeze({
      ok: false,
      decision: 'DENY_STOP_REVOKE_DISTINCT',
      reasons: Object.freeze(['STOP_AND_REVOKE_MUST_REMAIN_DISTINCT']),
      committedRevocationObserved: false,
      registryOnlyInsufficient: true,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    });
  }
  if (obs.capabilityIdSeparated !== true
    || obs.ownedDurableRevokeTxn !== true
    || obs.revocationCommitted !== true
    || obs.independentRevocationReconcile !== true
    || obs.subsequentDenialViaCanonicalEnforcement !== true
    || obs.terminalized !== true) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_ATTRIBUTABLE_REVOKE_INCOMPLETE',
      reasons: Object.freeze(['ATTRIBUTABLE_REVOKE_OBSERVATIONS_REQUIRED']),
      committedRevocationObserved: false,
      registryOnlyInsufficient: true,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    });
  }
  if (obs.denialReason !== 'DENY_REVOKED' && obs.denialReason !== 'SUBSEQUENT_MUTATION_DENIED_REVOKED') {
    return Object.freeze({
      ok: false,
      decision: 'DENY_ATTRIBUTION',
      reasons: Object.freeze(['DENY_REASON_NOT_ATTRIBUTABLE']),
      committedRevocationObserved: false,
      registryOnlyInsufficient: true,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    });
  }
  // Optional independent check that subsequent denial used the canonical admitted mutation path.
  if (input.canonicalAdmissionDenial != null) {
    const denial = input.canonicalAdmissionDenial;
    const reasons = Array.isArray(denial.reasons) ? denial.reasons : [];
    const attributablePath = denial.ok === false
      && (denial.decision === 'DENY_REVOKED' || reasons.includes('JTI_REVOKED') || reasons.includes('OUTER_JTI_REVOKED'));
    if (!attributablePath) {
      return Object.freeze({
        ok: false,
        decision: 'DENY_CANONICAL_ADMISSION_PATH',
        reasons: Object.freeze(['SUBSEQUENT_DENIAL_MUST_USE_CANONICAL_ADMIT_PATH']),
        committedRevocationObserved: false,
        registryOnlyInsufficient: true,
        authenticLiveAcceptance: false,
        grantsAuthority: false,
      });
    }
  }
  return Object.freeze({
    ok: true,
    decision: 'ALLOW_ATTRIBUTABLE_REVOKE',
    reasons: Object.freeze(['OWNED_COMMITTED_REVOKE_INDEPENDENT_RECONCILE_CANONICAL_DENIAL']),
    committedRevocationObserved: true,
    registryOnlyInsufficient: true,
    subsequentDenialViaCanonicalEnforcement: true,
    outerJtiSelected: outerJti,
    authenticLiveAcceptance: false,
    grantsAuthority: false,
  });
}

export async function durableRevokeOuterJti(session, request, deps, ticket) {
  await holdForOwnerTransientObservation();
  return runDormantProductionScenario(
    session,
    request,
    deps,
    'DURABLE_REVOKE_OUTER_JTI',
    (owned) => executeSharedDurableRevoke(owned),
    ticket,
  );
}

function refuseSkip(options, flag, decision) {
  if (options && options[flag] === true) {
    return deny(decision, ['MANDATORY_STEP_NOT_SKIPPABLE'], { testOnly: true });
  }
  return null;
}

function createInertNonAuthenticClient(profile = 'ALL_ABSENT', seed = null) {
  const calls = [];
  let rememberedClaim = seed && typeof seed === 'object' ? { ...seed } : null;
  let leaseReleased = seed && seed.leaseReleased === true;
  let seededLeaseKey = seed && typeof seed.lease_key === 'string' ? seed.lease_key : null;
  let seededFencingEpoch = seed && seed.fencing_epoch != null ? seed.fencing_epoch : 1;
  const auditByIdem = new Map();
  const evidenceByIdem = new Map();
  const auditByEvent = new Map();
  const evidenceById = new Map();
  // Tracks durable consumeJti INSERT so observeB6CommitIdentities can see PRESENT
  // presentation after consume (reproduces tip prestate-order leaf under inert SQL).
  const presentedJtis = new Set();
  let inertInTxn = false;
  let ownedMarker = null;
  const client = {
    async query(sql, params) {
      const text = String(sql || '');
      calls.push(text.split('\n', 1)[0].slice(0, 80));
      if (text === 'BEGIN') {
        inertInTxn = true;
        return { rowCount: 0, rows: [] };
      }
      if (text === 'COMMIT') {
        inertInTxn = false;
        ownedMarker = null;
        return { rowCount: 0, rows: [] };
      }
      if (text === 'ROLLBACK') {
        rememberedClaim = null;
        seededLeaseKey = null;
        leaseReleased = false;
        seededFencingEpoch = 1;
        presentedJtis.clear();
        inertInTxn = false;
        ownedMarker = null;
        return { rowCount: 0, rows: [] };
      }
      if (text.startsWith('SELECT set_config') || text.includes('set_config(')) {
        // markOwnedTransaction / GUC ownership marker
        if (Array.isArray(params) && params.length >= 2) ownedMarker = params[1];
        else ownedMarker = 'TECP_DLP_WRITE_LEASE_TXN_OWNER_V1';
        return { rowCount: 1, rows: [{}] };
      }
      if (text.includes('pg_current_xact_id_if_assigned') || text.includes('transaction_read_only')) {
        return {
          rowCount: 1,
          rows: [{ txn_ro: 'off', in_txn: inertInTxn === true }],
        };
      }
      if (
        (profile === 'SEED_COMMIT' || profile === 'SHARED_OFFLINE_BIND_RELEASE')
        && text.includes('INSERT INTO tecp_ops_authority_jti_presentation')
      ) {
        const jti = Array.isArray(params) ? params[0] : null;
        if (typeof jti === 'string' && jti.length > 0) presentedJtis.add(jti);
        return { rowCount: 1, rows: [{ jti }] };
      }
      if (
        (profile === 'SEED_COMMIT' || profile === 'SHARED_OFFLINE_BIND_RELEASE')
        && text.includes('FROM tecp_ops_authority_revocation')
      ) {
        return { rowCount: 0, rows: [] };
      }
      if (
        (profile === 'SEED_COMMIT' || profile === 'SHARED_OFFLINE_BIND_RELEASE')
        && text.includes('FROM tecp_ops_authority_jti_presentation')
        && !text.includes('INSERT INTO')
      ) {
        const jti = Array.isArray(params) ? params[0] : null;
        if (typeof jti === 'string' && presentedJtis.has(jti)) {
          return { rowCount: 1, rows: [{ jti, present: 1 }] };
        }
        // Fall through to shared observation block for ABSENT baseline.
      }
      if ((profile === 'SEED_COMMIT' || profile === 'SHARED_OFFLINE_BIND_RELEASE') && text !== 'BEGIN' && text !== 'COMMIT' && text !== 'ROLLBACK') {
        if (text.includes('pg_advisory_xact_lock')) return { rowCount: 1, rows: [{}] };
        if (text.includes('dlp_task_claim_composition_idempotency') || text.includes('dlp_write_acquire_idempotency')) {
          return { rowCount: 0, rows: [] };
        }
        if (text.includes('INSERT INTO dlp_write_resource_fence')) {
          const p = Array.isArray(params) ? params : [];
          return { rowCount: 1, rows: [{ resource_type: p[0], resource_key: p[1], fencing_epoch: p[2] || 1 }] };
        }
        if (text.includes('UPDATE dlp_write_resource_fence')) {
          return { rowCount: 1, rows: [{ fencing_epoch: 2 }] };
        }
        if (text.includes('FROM dlp_write_resource_fence')) {
          return { rowCount: 1, rows: [{ fencing_epoch: 1 }] };
        }
        if (text.includes('FROM dlp_write_lease') && text.includes('usable')) {
          return { rowCount: 0, rows: [] };
        }
        if (text.includes('INSERT INTO dlp_write_lease')) {
          const p = Array.isArray(params) ? params : [];
          seededLeaseKey = p[2] || seededLeaseKey;
          seededFencingEpoch = p[6] || seededFencingEpoch;
          leaseReleased = false;
          return {
            rowCount: 1,
            rows: [{
              resource_type: p[0],
              resource_key: p[1],
              lease_key: p[2],
              actor_id: p[3],
              task_id: p[4],
              governance_revision: p[5],
              fencing_epoch: p[6],
              version: 1,
              status: 'ACTIVE',
              expires_at: new Date(Date.now() + 60000),
              granted_at: new Date(),
              renewed_at: null,
              released_at: null,
            }],
          };
        }
        if (text.includes('UPDATE dlp_write_lease') && (text.includes('RELEASED') || text.includes('released_at') || text.includes('status'))) {
          leaseReleased = true;
          const p = Array.isArray(params) ? params : [];
          return {
            rowCount: 1,
            rows: [{
              resource_type: RESOURCE_TYPE,
              resource_key: (rememberedClaim && rememberedClaim.resource_key) || 'r1',
              lease_key: p[0] || 'offline-lease',
              actor_id: (rememberedClaim && rememberedClaim.actor_id) || 'p1',
              task_id: (rememberedClaim && rememberedClaim.task_id) || 't1',
              governance_revision: (rememberedClaim && rememberedClaim.governance_revision) || 'OFFLINE',
              fencing_epoch: 1,
              version: 2,
              status: 'RELEASED',
              expires_at: new Date(Date.now() + 60000),
              granted_at: new Date(),
              renewed_at: null,
              released_at: new Date(),
            }],
          };
        }
        if (text.includes('INSERT INTO dlp_task_claim')) {
          const p = Array.isArray(params) ? params : [];
          rememberedClaim = {
            task_id: p[0],
            resource_type: p[1],
            resource_key: p[2],
            actor_id: p[3],
            claim_key: p[4],
            access_mode: 'WRITE',
            status: 'HELD',
            governance_revision: p[5],
          };
          return { rowCount: 1, rows: [rememberedClaim] };
        }
        if (text.includes('INSERT INTO dlp_task')) return { rowCount: 1, rows: [{}] };
        if (text.includes('FROM dlp_task_claim') && rememberedClaim) {
          return { rowCount: 1, rows: [rememberedClaim] };
        }
        if (text.includes('FROM dlp_task WHERE')) {
          const p = Array.isArray(params) ? params : [];
          // F03: task presence only after mutation seed; avoids taskOnly false-unresolved after rollback.
          if (profile === 'SHARED_OFFLINE_BIND_RELEASE' && rememberedClaim == null && seededLeaseKey == null) {
            return { rowCount: 0, rows: [] };
          }
          return {
            rowCount: 1,
            rows: [{
              task_id: p[0] || (rememberedClaim && rememberedClaim.task_id),
              actor_id: rememberedClaim && rememberedClaim.actor_id,
              status: 'CLAIMED',
              governance_revision: rememberedClaim && rememberedClaim.governance_revision,
              resource_type: rememberedClaim && rememberedClaim.resource_type,
              resource_key: rememberedClaim && rememberedClaim.resource_key,
              claim_key: rememberedClaim && rememberedClaim.claim_key,
              composition_idempotency_key: 'seed-composition',
            }],
          };
        }
      }
      if ((profile === 'SEED_COMMIT' || profile === 'SHARED_OFFLINE_BIND_RELEASE')
        && text.includes('INSERT INTO dlp_audit_event')) {
        const p = Array.isArray(params) ? params : [];
        const row = {
          event_id: p[0],
          event_type: p[1],
          task_id: p[2],
          actor_id: p[3],
          governance_revision: p[4],
          idempotency_key: p[5],
        };
        auditByIdem.set(p[5], row);
        auditByEvent.set(p[0], row);
        return { rowCount: 1, rows: [row] };
      }
      if ((profile === 'SEED_COMMIT' || profile === 'SHARED_OFFLINE_BIND_RELEASE')
        && text.includes('INSERT INTO dlp_evidence_fact')) {
        const p = Array.isArray(params) ? params : [];
        const row = {
          evidence_id: p[0],
          task_id: p[1],
          actor_id: p[2],
          governance_revision: p[3],
          evidence_type: p[4],
          evidence_ref: p[5],
          idempotency_key: p[6],
        };
        evidenceByIdem.set(p[6], row);
        evidenceById.set(p[0], row);
        return { rowCount: 1, rows: [row] };
      }
      if ((profile === 'SEED_COMMIT' || profile === 'SHARED_OFFLINE_BIND_RELEASE')
        && (text.includes('INSERT INTO dlp_task_claim_composition_idempotency')
          || text.includes('INSERT INTO dlp_write_acquire_idempotency'))) {
        return { rowCount: 1, rows: [{ present: 1 }] };
      }
      if ((profile === 'SEED_COMMIT' || profile === 'SHARED_OFFLINE_BIND_RELEASE')
        && text.includes('UPDATE dlp_task_claim') && text.includes('RELEASED')) {
        const p = Array.isArray(params) ? params : [];
        const row = {
          task_id: p[0] || (rememberedClaim && rememberedClaim.task_id),
          resource_type: p[1] || RESOURCE_TYPE,
          resource_key: p[2] || (rememberedClaim && rememberedClaim.resource_key) || 'r1',
          actor_id: (rememberedClaim && rememberedClaim.actor_id) || 'p1',
          claim_key: (rememberedClaim && rememberedClaim.claim_key) || 'claim',
          access_mode: 'WRITE',
          status: 'RELEASED',
          governance_revision: (rememberedClaim && rememberedClaim.governance_revision) || TASK_CLAIM_GOVERNANCE_REVISION,
          released_at: new Date(),
        };
        if (rememberedClaim) rememberedClaim = { ...rememberedClaim, status: 'RELEASED' };
        return { rowCount: 1, rows: [row] };
      }
      if ((profile === 'SEED_COMMIT' || profile === 'SHARED_OFFLINE_BIND_RELEASE')
        && text.includes('UPDATE dlp_task') && text.includes('RELEASED')) {
        const p = Array.isArray(params) ? params : [];
        const row = {
          task_id: p[0] || (rememberedClaim && rememberedClaim.task_id) || 't1',
          actor_id: (rememberedClaim && rememberedClaim.actor_id) || 'p1',
          governance_revision: (rememberedClaim && rememberedClaim.governance_revision) || TASK_CLAIM_GOVERNANCE_REVISION,
          status: 'RELEASED',
          resource_type: RESOURCE_TYPE,
          resource_key: (rememberedClaim && rememberedClaim.resource_key) || 'r1',
          claim_key: (rememberedClaim && rememberedClaim.claim_key) || 'claim',
          composition_idempotency_key: 'seed-composition',
          updated_at: new Date(),
        };
        return { rowCount: 1, rows: [row] };
      }
      if (text.startsWith('SAVEPOINT ')) {
        const error = new Error('INERT_IDLE');
        error.code = '25P01';
        throw error;
      }
      if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') {
        return { rowCount: 0, rows: [] };
      }
      if (text.startsWith('SELECT set_config')) return { rowCount: 1, rows: [{}] };
      if (text.includes('current_setting')) {
        const token = ownedMarker || 'TECP_DLP_WRITE_LEASE_TXN_OWNER_V1';
        return { rowCount: 1, rows: [{ owner: token, owned: token }] };
      }
      if (profile === 'UNAVAILABLE' && text.startsWith('SELECT ')) {
        const error = new Error('INERT_OBSERVATION_UNAVAILABLE');
        error.code = 'INERT_SQL';
        throw error;
      }
      if (
        text.includes('FROM tecp_ops_authority_jti_presentation')
        || text.includes('FROM dlp_task_claim')
        || text.includes('FROM dlp_write_lease')
        || text.includes('FROM dlp_audit_event')
        || text.includes('FROM dlp_evidence_fact')
        || text.includes('FROM dlp_task WHERE task_id')
      ) {
        if (profile === 'SHARED_OFFLINE_BIND_RELEASE') {
          // Audit/evidence idempotency pre-checks must stay ABSENT until INSERT.
          if (text.includes('FROM dlp_audit_event') && text.includes('idempotency_key') && !text.includes('event_id')) {
            const key = Array.isArray(params) ? params[0] : null;
            const row = key != null ? auditByIdem.get(key) : null;
            return row ? { rowCount: 1, rows: [row] } : { rowCount: 0, rows: [] };
          }
          if (text.includes('FROM dlp_evidence_fact') && text.includes('idempotency_key') && !text.includes('evidence_id')) {
            const key = Array.isArray(params) ? params[0] : null;
            const row = key != null ? evidenceByIdem.get(key) : null;
            return row ? { rowCount: 1, rows: [row] } : { rowCount: 0, rows: [] };
          }
          if (text.includes('FROM dlp_audit_event') && text.includes('event_id')) {
            const eventId = Array.isArray(params) ? params[0] : null;
            const row = eventId != null ? auditByEvent.get(eventId) : null;
            return row ? { rowCount: 1, rows: [{ present: 1, ...row }] } : { rowCount: 0, rows: [] };
          }
          if (text.includes('FROM dlp_evidence_fact') && text.includes('evidence_id')) {
            const evidenceId = Array.isArray(params) ? params[0] : null;
            const row = evidenceId != null ? evidenceById.get(evidenceId) : null;
            return row ? { rowCount: 1, rows: [{ present: 1, ...row }] } : { rowCount: 0, rows: [] };
          }
          // Bind baseline ABSENT until mutation seed; then PRESENT with observed facts.
          const mutated = rememberedClaim != null || seededLeaseKey != null;
          if (!mutated) {
            return { rowCount: 0, rows: [] };
          }
          if (text.includes('FROM dlp_write_lease')) {
            const p = Array.isArray(params) ? params : [];
            // validateWriteLease queries by (resource_type, resource_key); observe uses lease_key.
            const byResource = text.includes('resource_type') || text.includes('resource_key');
            const leaseKey = byResource
              ? (seededLeaseKey || (rememberedClaim && rememberedClaim.lease_key) || 'offline-lease')
              : (p[0] || seededLeaseKey || 'offline-lease');
            const resourceKey = byResource
              ? (p[1] || (rememberedClaim && rememberedClaim.resource_key) || 'r1')
              : ((rememberedClaim && rememberedClaim.resource_key) || 'r1');
            return {
              rowCount: 1,
              rows: [{
                resource_type: RESOURCE_TYPE,
                resource_key: resourceKey,
                lease_key: leaseKey,
                actor_id: (rememberedClaim && rememberedClaim.actor_id) || 'p1',
                task_id: (rememberedClaim && rememberedClaim.task_id) || 't1',
                governance_revision: (rememberedClaim && rememberedClaim.governance_revision) || TASK_CLAIM_GOVERNANCE_REVISION,
                fencing_epoch: seededFencingEpoch || 1,
                version: leaseReleased ? 2 : 1,
                status: leaseReleased ? 'RELEASED' : 'ACTIVE',
                expires_at: new Date(Date.now() + 60000),
                granted_at: new Date(),
                renewed_at: null,
                released_at: leaseReleased ? new Date() : null,
                usable: leaseReleased ? false : true,
                unexpired: leaseReleased ? false : true,
              }],
            };
          }
          return { rowCount: 1, rows: [{ present: 1 }] };
        }
        if (profile === 'SEED_COMMIT' && text.includes('FROM dlp_task WHERE task_id')) {
          return { rowCount: 1, rows: [{ present: 1 }] };
        }
        if (profile === 'TASK_ONLY_PRESENT' && text.includes('FROM dlp_task WHERE task_id')) {
          return { rowCount: 1, rows: [{ present: 1 }] };
        }
        if (profile === 'RELEASED_LEASE' && text.includes('FROM dlp_write_lease')) {
          return {
            rowCount: 1,
            rows: [{
              lease_key: 'inert-released-lease',
              fencing_epoch: 4,
              version: 5,
              status: 'RELEASED',
              released_at: '2026-01-01T00:00:00.000Z',
            }],
          };
        }
        if (profile === 'IDENTITY_COLLISION' && text.includes('FROM dlp_write_lease')) {
          return {
            rowCount: 1,
            rows: [{ lease_key: 'inert-collision-lease', fencing_epoch: 3, version: 3, status: 'HELD', released_at: null }],
          };
        }
        if (profile === 'IDENTITY_COLLISION') {
          return { rowCount: 1, rows: [{ present: 1 }] };
        }
        return { rowCount: 0, rows: [] };
      }
      if (profile === 'SEED_COMMIT' && (text.startsWith('INSERT ') || text.startsWith('UPDATE '))) {
        return { rowCount: 1, rows: [{ present: 1 }] };
      }
      const error = new Error('INERT_SQL_NOT_POSTGRES');
      error.code = 'INERT_SQL';
      throw error;
    },
  };
  return { client, calls };
}

/**
 * Non-authentic composition of the same canonical sequence.
 * Does not brand an owned client and does not open a cluster.
 */
export function createTestOnlyB6DispatchDouble(options = {}) {
  if (options && (options.sql != null || typeof options.execute === 'function' || options.client != null)) {
    const refused = Object.freeze({
      testOnly: true,
      authenticMutationAuthority: false,
      async bind() {
        return deny(B6_BOUNDARY_DECISIONS.DENY_CALLER_AUTHORITY, ['CALLER_DEPS_NOT_AUTHORITY'], { testOnly: true });
      },
      async release() {
        return deny(B6_BOUNDARY_DECISIONS.DENY_CALLER_AUTHORITY, ['CALLER_DEPS_NOT_AUTHORITY'], { testOnly: true });
      },
    });
    testOnlyDoubles.add(refused);
    commitAttemptsByDouble.set(refused, 0);
    return refused;
  }
  const state = { commitAttempts: 0, consumeCalls: 0, revokeKeys: [] };
  const rawScenarioRegistries = createOfflineTestOnlyDurableRegistryDoubles();
  const scenarioRegistries = {
    async hasPresented(jti) { return rawScenarioRegistries.hasPresented(jti); },
    async consumeJti(jti, binding) {
      state.consumeCalls += 1;
      return rawScenarioRegistries.consumeJti(jti, binding);
    },
    async isRevoked(jti, scope) { return rawScenarioRegistries.isRevoked(jti, scope); },
    async revoke(jti, reason, scope) {
      state.revokeKeys.push(jti);
      return rawScenarioRegistries.revoke(jti, reason, scope);
    },
  };
  const api = {
    testOnly: true,
    authenticMutationAuthority: false,
    acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
    async bind(session, request) {
      const callerReject = callerAuthorityViolation(request);
      if (callerReject) {
        return deny(B6_BOUNDARY_DECISIONS.DENY_CALLER_AUTHORITY, [callerReject], { testOnly: true });
      }
      const skipped = refuseSkip(options, 'skipPresentation', B6_BOUNDARY_DECISIONS.DENY_PRESENTATION)
        || refuseSkip(options, 'skipAudit', B6_BOUNDARY_DECISIONS.DENY_ROLLBACK)
        || refuseSkip(options, 'skipEvidence', B6_BOUNDARY_DECISIONS.DENY_ROLLBACK)
        || refuseSkip(options, 'skipStop', B6_BOUNDARY_DECISIONS.DENY_STOP_OR_REVOCATION)
        || refuseSkip(options, 'skipRevocation', B6_BOUNDARY_DECISIONS.DENY_STOP_OR_REVOCATION);
      if (skipped) return skipped;
      if (!isNonAuthenticB6SessionSeam(session)) {
        return deny(B6_BOUNDARY_DECISIONS.DENY_SESSION, ['TEST_ONLY_SEAM_REQUIRED'], { testOnly: true });
      }
      return withB6AdmittedInFlight(session, {
        action: 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT',
        principalId: request.principalId,
        taskId: request.taskId,
        resourceId: request.resourceId,
      }, async (admission) => {
        state.commitAttempts += 1;
        if (options.stopActive === true) triggerB6SessionEmergencyStop(session);
        // Non-authorizing facility: durable registry SQL on inert client so
        // consumeJti INSERT is visible to observeB6CommitIdentities (presentation).
        if (options.durableOwnedRegistries === true) {
          const plan = getB6SessionPlan(session);
          const inert = createInertNonAuthenticClient('SHARED_OFFLINE_BIND_RELEASE');
          const durableRegistries = createDurableAuthorityRegistries(inert.client, {
            issuerId: 'TEST_ONLY',
            audience: plan && plan.venue ? plan.venue : 'TEST_ONLY',
            requireOwnedTxn: true,
          });
          const sequence = await executeCanonicalMutationSequence({
            session,
            request,
            admission,
            action: 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT',
            authentic: false,
            client: inert.client,
            registries: durableRegistries,
          });
          return Object.freeze({ ...sequence, commitAttempts: state.commitAttempts, testOnly: true });
        }
        if (options.sharedOfflineMechanics === true) {
          return executeSharedBind({
            session,
            request,
            admission,
            testOnly: true,
            registries: scenarioRegistries,
            sharedOfflineMechanics: true,
          });
        }
        const registries = createOfflineTestOnlyDurableRegistryDoubles();
        if (options.registryUnavailable === true && typeof registries.setAvailable === 'function') {
          registries.setAvailable(false);
        }
        const plan = getB6SessionPlan(session);
        const jti = innerPresentationId(null, admission.action, admission.attemptNumber, false);
        if (options.revoked === true && typeof registries.revoke === 'function') {
          await registries.revoke(jti, 'TEST_ONLY_REVOKE');
        }
        if (options.replay === true) {
          await registries.consumeJti(jti, {
            principalId: request.principalId,
            taskId: request.taskId,
            action: admission.action,
            resourceType: RESOURCE_TYPE,
            resourceKey: request.resourceId,
            governanceRevision: plan.governanceRevision,
            issuerId: 'TEST_ONLY',
            audience: 'TEST_ONLY',
          });
        }
        const inert = createInertNonAuthenticClient(
          options.identityCollision === true
            ? 'IDENTITY_COLLISION'
            : (options.taskExistenceOnly === true
              ? 'TASK_ONLY_PRESENT'
              : (options.observationUnavailable === true
                ? 'UNAVAILABLE'
                : (options.sharedOfflineMechanics === true ? 'SHARED_OFFLINE_BIND_RELEASE' : 'ALL_ABSENT'))),
        );
        const sequence = await executeCanonicalMutationSequence({
          session,
          request,
          admission,
          action: 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT',
          authentic: false,
          client: inert.client,
          registries,
          deferGate: options.deferBindGate,
        });
        return Object.freeze({ ...sequence, commitAttempts: state.commitAttempts, testOnly: true });
      });
    },
    async release(session, request) {
      const callerReject = callerAuthorityViolation(request);
      if (callerReject) {
        return deny(B6_BOUNDARY_DECISIONS.DENY_CALLER_AUTHORITY, [callerReject], { testOnly: true });
      }
      if (request.lease != null || request.writeLease != null) {
        const forged = rejectCallerLeaseObject(request.lease ?? request.writeLease);
        if (forged && forged.ok === false) {
          return deny(B6_BOUNDARY_DECISIONS.DENY_CALLER_AUTHORITY, ['CALLER_LEASE_OBJECT'], { testOnly: true });
        }
      }
      const skipped = refuseSkip(options, 'skipPresentation', B6_BOUNDARY_DECISIONS.DENY_PRESENTATION)
        || refuseSkip(options, 'skipAudit', B6_BOUNDARY_DECISIONS.DENY_ROLLBACK)
        || refuseSkip(options, 'skipStop', B6_BOUNDARY_DECISIONS.DENY_STOP_OR_REVOCATION);
      if (skipped) return skipped;
      if (!isNonAuthenticB6SessionSeam(session)) {
        return deny(B6_BOUNDARY_DECISIONS.DENY_SESSION, ['TEST_ONLY_SEAM_REQUIRED'], { testOnly: true });
      }
      return withB6AdmittedInFlight(session, {
        action: 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT',
        principalId: request.principalId,
        taskId: request.taskId,
        resourceId: request.resourceId,
      }, async (admission) => {
        if (options.sharedOfflineMechanics === true) {
          return executeSharedRelease({
            session,
            request,
            admission,
            testOnly: true,
            registries: scenarioRegistries,
            sharedOfflineMechanics: true,
          });
        }
        const registries = createOfflineTestOnlyDurableRegistryDoubles();
        const inert = createInertNonAuthenticClient(
          options.sharedOfflineMechanics === true ? 'SHARED_OFFLINE_BIND_RELEASE' : 'ALL_ABSENT',
        );
        return executeCanonicalMutationSequence({
          session,
          request,
          admission,
          action: 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT',
          authentic: false,
          client: inert.client,
          registries,
        });
      });
    },
    async replaySeed(session, request, callOptions = {}) {
      return runOfflineScenario(
        session,
        request,
        'COMMITTED_OPERATIONAL_REPLAY_SEED',
        async (admission) => {
          const profile = isPlainObject(callOptions) && callOptions.simulateCommitted === true
            ? 'SEED_COMMIT'
            : 'ALL_ABSENT';
          const inert = createInertNonAuthenticClient(profile);
          return executeSharedReplaySeed({
            session,
            request,
            admission,
            registries: scenarioRegistries,
            client: inert.client,
            testOnly: true,
          });
        },
      );
    },
    async replayProbe(session, request, callOptions = {}) {
      return runOfflineScenario(
        session,
        request,
        'COMMITTED_OPERATIONAL_REPLAY_PROBE',
        async (admission) => executeSharedReplayProbe({
          session,
          request,
          admission,
          registries: scenarioRegistries,
          client: createInertNonAuthenticClient().client,
          forceNotPresented: isPlainObject(callOptions) && callOptions.forceNotPresented === true,
          consumeCalls: () => state.consumeCalls,
          testOnly: true,
        }),
      );
    },
    async boundedRollback(session, request) {
      return runOfflineScenario(
        session,
        request,
        'FAILURE_ROLLBACK_BOUNDED_MUTATION',
        async (admission) => {
          const inert = createInertNonAuthenticClient('SEED_COMMIT');
          return executeSharedBoundedRollback({
            session,
            request,
            admission,
            client: inert.client,
            testOnly: true,
          });
        },
      );
    },
    async emergencyStop(session, request) {
      return runOfflineScenario(
        session,
        request,
        'TRIGGER_EMERGENCY_STOP',
        async (admission) => executeSharedEmergencyStop({
          session,
          request,
          admission,
          testOnly: true,
        }),
      );
    },
    async durableRevoke(session, request) {
      return runOfflineScenario(
        session,
        request,
        'DURABLE_REVOKE_OUTER_JTI',
        async (admission) => executeSharedDurableRevoke({
          session,
          request,
          admission,
          registries: scenarioRegistries,
          client: createInertNonAuthenticClient().client,
          plan: getB6SessionPlan(session),
          testOnly: true,
          sharedOfflineMechanics: options.sharedOfflineMechanics === true,
        }),
      );
    },
    commitAttempts() {
      return state.commitAttempts;
    },
    consumeCalls() {
      return state.consumeCalls;
    },
    revokeKeys() {
      return Object.freeze([...state.revokeKeys]);
    },
  };
  const frozen = Object.freeze(api);
  testOnlyDoubles.add(frozen);
  commitAttemptsByDouble.set(frozen, state);
  return frozen;
}

export function isTestOnlyB6DispatchDouble(value) {
  return testOnlyDoubles.has(value);
}

export function getAuthorityControlledBoundaryContract() {
  return Object.freeze({
    kind: B6_BOUNDARY_KIND,
    actions: Object.freeze([
      'BIND_TASK_CLAIM_LEASE_WITH_AUDIT',
      'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT',
      'COMMITTED_OPERATIONAL_REPLAY_SEED',
      'COMMITTED_OPERATIONAL_REPLAY_PROBE',
      'FAILURE_ROLLBACK_BOUNDED_MUTATION',
      'TRIGGER_EMERGENCY_STOP',
      'DURABLE_REVOKE_OUTER_JTI',
    ]),
    dispatcherUnchanged: true,
    hardDenySibling: 'operationalDispatcher.js',
    liveEligibilityRequiredSeparately: true,
    callerDepsAreAuthority: false,
    genuineCompositionSteps: B6_GENUINE_COMPOSITION_STEPS,
    testOnlyDoubleSeparate: true,
    sameProductionSequence: true,
    boundaryPreparesCluster: false,
    writeLeaseGovernanceRevision: WRITE_LEASE_GOVERNANCE_REVISION,
    taskClaimGovernanceRevision: TASK_CLAIM_GOVERNANCE_REVISION,
    auditEvidenceGovernanceRevision: AUDIT_EVIDENCE_GOVERNANCE_REVISION,
  });
}

const ownedDisposableClients = new WeakSet();

export function brandOwnedDisposableClient(client) {
  if (!client || typeof client.query !== 'function') return false;
  const host = typeof client.host === 'string' ? client.host : '';
  const database = typeof client.database === 'string' ? client.database : '';
  if (!host.startsWith('/') || host.includes('..') || database !== 'dlp_proof') return false;
  if (!host.includes('tecp-ops-pilot-s2-')) return false;
  ownedDisposableClients.add(client);
  return true;
}

function disposableRegistries(client, plan) {
  const revokeScope = plan && plan.scenarioRole === 'S_REVOKE';
  return createDurableAuthorityRegistries(client, {
    issuerId: revokeScope ? S2_OWNER_CAPABILITY_ISSUER_B6 : 'TEST_ONLY',
    audience: revokeScope && plan && typeof plan.venue === 'string' ? plan.venue : 'TEST_ONLY',
    requireOwnedTxn: true,
  });
}

async function publishOwnerScenarioEvent(client, eventName) {
  const attemptId = process.env.TECP_B6_OWNER_ATTEMPT;
  const scenarioId = process.env.TECP_B6_OWNER_SCENARIO;
  if (!client || typeof client.query !== 'function') return false;
  if (typeof attemptId !== 'string' || !/^[A-Za-z0-9_.:-]{1,96}$/.test(attemptId)) return false;
  if (typeof scenarioId !== 'string' || !/^[A-Z0-9_]{3,32}$/.test(scenarioId)) return false;
  if (typeof eventName !== 'string' || !/^[A-Z0-9_]{3,48}$/.test(eventName)) return false;
  try {
    await client.query('CREATE SCHEMA IF NOT EXISTS b6_owner_observation');
    await client.query(`CREATE TABLE IF NOT EXISTS b6_owner_observation.scenario_event (
      attempt_id text not null,
      scenario_id text not null,
      event_name text not null,
      recorded_at timestamptz not null default clock_timestamp(),
      primary key (attempt_id, event_name)
    )`);
    await client.query(
      `INSERT INTO b6_owner_observation.scenario_event (attempt_id, scenario_id, event_name)
       VALUES ($1, $2, $3)
       ON CONFLICT (attempt_id, event_name) DO NOTHING`,
      [attemptId, scenarioId, eventName],
    );
    return true;
  } catch {
    return false;
  }
}

async function ownerBarrierAckAccepted(path) {
  const { lstatSync, readFileSync } = await import('node:fs');
  let st;
  try { st = lstatSync(path); } catch { return false; }
  if (!st.isFile() || st.isSymbolicLink()) return false;
  if ((st.mode & 0o022) !== 0) return false;
  const offline = process.env.TECP_B6_OFFLINE_CAPTURE === '1';
  if (offline) {
    if ((st.mode & 0o777) !== 0o600) return false;
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return false;
  } else if (st.uid !== 0 || (st.mode & 0o777) !== 0o444) {
    return false;
  }
  try { return readFileSync(path, 'utf8') === 'ACK\n'; } catch { return false; }
}

async function holdForOwnerTransientObservation() {
  const root = process.env.TECP_B6_OWNER_BARRIER_ROOT;
  const deadline = Number(process.env.TECP_B6_OWNER_OBSERVATION_DEADLINE_MS);
  if (typeof root !== 'string' || !root.startsWith('/') || root.includes('..')) return;
  if (!Number.isSafeInteger(deadline) || deadline <= Date.now()) return;
  const ack = `${root}/phase-a-transient.ack`;
  while (Date.now() < deadline) {
    if (await ownerBarrierAckAccepted(ack)) return;
    await new Promise((resolve) => { setTimeout(resolve, 25); });
  }
}

async function countLeaseRows(client) {
  const res = await client.query('SELECT count(*)::int AS n FROM dlp_write_lease');
  return res && res.rows && res.rows[0] ? Number(res.rows[0].n) : -1;
}

export async function executeOwnedDisposableRole(role, session, request) {
  if (!isNonAuthenticB6SessionSeam(session)) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_SESSION, ['TEST_ONLY_SEAM_REQUIRED'], { testOnly: true });
  }
  const owned = globalThis.__tecpOwnedDisposableClient;
  if (!owned || ownedDisposableClients.has(owned) !== true) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_OWNED_CLIENT, ['OWNED_DISPOSABLE_CLIENT_REQUIRED'], { testOnly: true });
  }
  const registries = disposableRegistries(owned, getB6SessionPlan(session));
  const plan = getB6SessionPlan(session);
  if (role === 'P_BIND_RELEASE') {
    const bound = await withB6AdmittedInFlight(session, {
      action: 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT',
      principalId: request.principalId,
      taskId: request.taskId,
      resourceId: request.resourceId,
    }, async (admission) => executeCanonicalMutationSequence({
      session, request, admission, action: 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT',
      authentic: false, client: owned, registries,
    }));
    if (!bound || bound.ok !== true) return bound;
    await holdForOwnerTransientObservation();
    const released = await withB6AdmittedInFlight(session, {
      action: 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT',
      principalId: request.principalId,
      taskId: request.taskId,
      resourceId: request.resourceId,
    }, async (admission) => executeCanonicalMutationSequence({
      session, request, admission, action: 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT',
      authentic: false, client: owned, registries,
    }));
    return {
      ok: released && released.ok === true,
      decision: released && released.decision,
      privateRoleObservationReceipt: released && released.privateRoleObservationReceipt,
      scenarioRole: role,
      reasons: released && released.reasons,
    };
  }
  if (role === 'R_REPLAY') {
    const seeded = await runOfflineScenario(session, request, 'COMMITTED_OPERATIONAL_REPLAY_SEED', async (admission) => (
      executeSharedReplaySeed({
        session, request, admission, registries, client: owned, testOnly: true,
      })
    ));
    if (!seeded || seeded.ok !== true || seeded.seedRetained !== true) {
      return { ok: false, seedFailed: true, decision: seeded && seeded.decision, scenarioRole: role, reasons: seeded && seeded.reasons };
    }
    await holdForOwnerTransientObservation();
    const probed = await runOfflineScenario(session, request, 'COMMITTED_OPERATIONAL_REPLAY_PROBE', async (admission) => (
      executeSharedReplayProbe({
        session, request, admission, registries, client: owned, consumeCalls: () => 1, testOnly: true,
      })
    ));
    return { ...probed, seedRetained: true, seedFailed: false, privateRoleObservationReceipt: probed && probed.privateRoleObservationReceipt };
  }
  if (role === 'B_ROLLBACK') {
    return runOfflineScenario(session, request, 'FAILURE_ROLLBACK_BOUNDED_MUTATION', async (admission) => (
      executeSharedBoundedRollback({
        session, request, admission, client: owned, testOnly: true, plan,
      })
    ));
  }
  if (role === 'S_STOP') {
    const stopped = await runOfflineScenario(session, request, 'TRIGGER_EMERGENCY_STOP', async (admission) => (
      executeSharedEmergencyStop({ session, request, admission, testOnly: true })
    ));
    await holdForOwnerTransientObservation();
    const leases = await countLeaseRows(owned);
    if (leases !== 0) {
      return { ok: false, decision: 'STOP_LEFT_DATABASE_MUTATION', scenarioRole: role, leaseRows: leases };
    }
    return stopped;
  }
  if (role === 'S_REVOKE') {
    await holdForOwnerTransientObservation();
    const revoked = await runOfflineScenario(session, request, 'DURABLE_REVOKE_OUTER_JTI', async (admission) => (
      executeSharedDurableRevoke({
        session, request, admission, registries, client: owned, plan, testOnly: true, sharedOfflineMechanics: true,
      })
    ));
    return revoked;
  }
  return { ok: false, decision: 'UNKNOWN_SCENARIO_ROLE', scenarioRole: role };
}

export function rememberOwnedDisposableClient(client) {
  if (ownedDisposableClients.has(client) !== true) return false;
  globalThis.__tecpOwnedDisposableClient = client;
  return true;
}

