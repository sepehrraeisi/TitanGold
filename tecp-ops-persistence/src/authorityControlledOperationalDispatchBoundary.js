/**
 * TECP-OPS-PILOT-001 S2 B6 — authority-controlled BIND/RELEASE boundary.
 * Caller deps, SQL, callbacks, and clients are not authority.
 * Genuine composition uses the canonical owners inside a harness-owned transaction.
 * TEST_ONLY doubles are a separate non-authentic seam.
 */

import { createHash } from 'node:crypto';
import {
  assertContextBoundToTransaction,
  invalidateContextsForTransaction,
  isDbProvenLeaseContext,
  projectFromTrustedValidateWriteLease,
  rejectCallerLeaseObject,
} from './dbIssuedLeaseContext.js';
import {
  admitB6SessionAction,
  assertB6SessionSecurityCheckpoint,
  getB6SessionIdentity,
  getB6SessionPlan,
  invalidateB6AuthorizedLabSession,
  isLiveB6AuthorizedLabSession,
  isNonAuthenticB6SessionSeam,
  releaseB6InFlightLease,
  triggerB6SessionEmergencyStop,
} from './b6AuthorizedLabSession.js';
import { encodeB6OperationId } from './b6OperationPlan.js';
import { projectSanitizedOperationalEvidence } from './sanitizedOperationalEvidence.js';
import {
  createDurableAuthorityRegistries,
  createOfflineTestOnlyDurableRegistryDoubles,
  interpretRegistryResult,
} from './durableAuthorityRegistries.js';
import { isPrivilegedOperationalCompositionGate } from './operationalTaskLeaseAuditRepository.js';
import {
  OPS_PILOT_B6_CAPABILITY_PURPOSE,
  OPS_PILOT_B6_LIVE_ELIGIBILITY,
  runB6HarnessOwnedRoute,
} from './disposableOpsPilotDbHarness.js';
import {
  validateWriteLease,
  withOwnedWriteLeaseTransaction,
} from '../../tecp-persistence/src/writeLeaseRepository.js';
import {
  bindTaskClaimLeaseInTransaction,
  releaseTaskClaimLeaseInTransaction,
} from '../../tecp-persistence/src/taskClaimLeaseRepository.js';
import { appendAuditEventInTransaction } from '../../tecp-persistence/src/auditEvidenceRepository.js';
import {
  DLP002_GOVERNANCE_REVISION,
  DLP003_GOVERNANCE_REVISION,
} from '../../tecp-persistence/src/taskClaimLeaseAuditRepository.js';
import { S2_OWNER_CAPABILITY_ISSUER_B6 } from '../scripts/s2Tier3OwnerCapabilityVerifier.js';

export const B6_BOUNDARY_KIND = 'AUTHORITY_CONTROLLED_OPERATIONAL_DISPATCH_BOUNDARY_V1';
export const B6_ACCEPTANCE_STRUCTURAL = 'STRUCTURAL_CONTRACT_VALIDATION';
export const B6_ACCEPTANCE_AUTHENTIC = 'AUTHENTIC_LIVE_ACCEPTANCE';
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
  COMMIT_OUTCOME_UNCERTAIN: 'COMMIT_OUTCOME_UNCERTAIN',
  DENY_DEFAULT_FAIL_CLOSED: 'DENY_DEFAULT_FAIL_CLOSED',
});

export const B6_GENUINE_COMPOSITION_STEPS = Object.freeze([
  'SESSION_ADMISSION',
  'IN_FLIGHT_LEASE',
  'HARNESS_OWNED_TRANSACTION',
  'EMERGENCY_STOP',
  'REVOCATION',
  'PRESENTATION',
  'BIND_OR_RELEASE_SQL',
  'AUDIT',
  'PRECOMMIT_STOP_AND_REVOCATION',
  'COMMIT_OR_UNCERTAIN',
]);

const RESOURCE_TYPE = 'B6_LAB_RESOURCE';
const persistedBySession = new WeakMap();
const testOnlyDoubles = new WeakSet();
const bindTxnBySession = new WeakMap();

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sha256(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex');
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

function presentationJti(identity, action, attemptNumber) {
  return encodeB6OperationId([
    identity.capabilityId,
    action,
    String(attemptNumber),
  ]);
}

function registryScope(plan) {
  return Object.freeze({
    issuerId: S2_OWNER_CAPABILITY_ISSUER_B6,
    audience: plan.venue,
  });
}

async function mandatoryRevocation(registries, jti, plan) {
  const scope = registryScope(plan);
  const result = interpretRegistryResult(await registries.isRevoked(jti, scope));
  if (!result.ok) return { ok: false, decision: 'DENY_STOP_OR_REVOCATION' };
  return { ok: true };
}

async function mandatoryPresentation(registries, jti, plan, request, action) {
  const result = interpretRegistryResult(await registries.consumeJti(jti, {
    principalId: request.principalId,
    taskId: request.taskId,
    action,
    resourceType: RESOURCE_TYPE,
    resourceKey: request.resourceId,
    governanceRevision: plan.governanceRevision,
    issuerId: S2_OWNER_CAPABILITY_ISSUER_B6,
    audience: plan.venue,
  }));
  if (!result.ok) {
    const replay = result.decision === 'DENY_REPLAY'
      || (Array.isArray(result.reasons) && result.reasons.includes('JTI_REPLAY'));
    return { ok: false, decision: replay ? 'DENY_REPLAY' : 'DENY_PRESENTATION' };
  }
  return { ok: true };
}

function codedFailure(code) {
  const error = new Error(code);
  error.publicCode = code;
  return error;
}

function mapPublicError(error) {
  const code = error?.publicCode;
  if (code === 'COMMIT_OUTCOME_UNCERTAIN') return B6_BOUNDARY_DECISIONS.COMMIT_OUTCOME_UNCERTAIN;
  if (typeof code === 'string' && B6_BOUNDARY_DECISIONS[code]) return B6_BOUNDARY_DECISIONS[code];
  return B6_BOUNDARY_DECISIONS.DENY_DEFAULT_FAIL_CLOSED;
}

function recordPersisted(session, ids, meta) {
  const frozen = Object.freeze({
    leaseId: String(ids.leaseId),
    taskId: String(ids.taskId),
    claimId: String(ids.claimId),
    fencingEpoch: ids.fencingEpoch,
    resourceId: String(ids.resourceId),
    testOnly: meta.testOnly === true,
    authentic: meta.authentic === true,
    source: meta.source,
  });
  persistedBySession.set(session, frozen);
  return frozen;
}

export function getAuthorityControlledPersistedBindings(session) {
  return persistedBySession.get(session) || null;
}

function internalBindInput(plan, request, identity, attemptNumber) {
  const seed = sha256(`${identity.capabilityId}|BIND|${attemptNumber}|${plan.attemptId}`);
  return Object.freeze({
    taskId: request.taskId,
    actorId: request.principalId,
    resourceType: RESOURCE_TYPE,
    resourceKey: request.resourceId,
    claimKey: `b6-claim-${seed.slice(0, 24)}`,
    leaseKey: `b6-lease-${seed.slice(24, 48)}`,
    governanceRevision: DLP002_GOVERNANCE_REVISION,
    compositionIdempotencyKey: `b6-comp-${seed.slice(0, 32)}`,
    leaseIdempotencyKey: `b6-idem-${seed.slice(32, 64)}`,
    ttlMs: Math.max(1, plan.exp - Date.now()),
  });
}

function internalAuditInput(plan, request, action, attemptNumber) {
  const seed = sha256(`${plan.attemptId}|${action}|${attemptNumber}`);
  return Object.freeze({
    eventId: `b6-audit-${seed.slice(0, 32)}`,
    eventType: action === 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT' ? 'B6_BIND' : 'B6_RELEASE',
    taskId: request.taskId,
    actorId: request.principalId,
    governanceRevision: DLP003_GOVERNANCE_REVISION,
    idempotencyKey: `b6-audit-idem-${seed.slice(32, 64)}`,
  });
}

function idsFromBindResult(bind, request) {
  const lease = bind?.lease || bind?.bind?.lease || null;
  const claim = bind?.claim || bind?.bind?.claim || null;
  const task = bind?.task || bind?.bind?.task || null;
  const leaseId = lease?.leaseKey;
  const claimId = claim?.claimKey;
  const taskId = task?.taskId || request.taskId;
  const fencingEpoch = lease?.fencingEpoch;
  if (!leaseId || !claimId || !taskId || !Number.isSafeInteger(fencingEpoch)) return null;
  return {
    leaseId,
    claimId,
    taskId,
    fencingEpoch,
    resourceId: request.resourceId,
  };
}

async function composeGenuineBind(session, request, admission) {
  const plan = getB6SessionPlan(session);
  const identity = getB6SessionIdentity(session);
  const route = await runB6HarnessOwnedRoute({
    suitePath: plan.suitePath,
    purpose: OPS_PILOT_B6_CAPABILITY_PURPOSE,
  });
  if (!route.ok || route.client == null || OPS_PILOT_B6_LIVE_ELIGIBILITY !== true) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_LIVE_ELIGIBILITY, [
      'B6_LIVE_ELIGIBILITY_CLOSED',
      'HARNESS_OWNED_CLIENT_NOT_OPENED',
    ], {
      liveEligibility: false,
      prepareInvocationCount: route.prepareInvocationCount || 0,
      startInvocationCount: route.startInvocationCount || 0,
      clientInvocationCount: route.clientInvocationCount || 0,
    });
  }
  const client = route.client;
  const txnHandle = { purpose: 'B6_BIND', owned: true, client };
  let workFinished = false;
  try {
    const value = await withOwnedWriteLeaseTransaction(client, async () => {
      const stop = assertB6SessionSecurityCheckpoint(session);
      if (!stop.ok) throw codedFailure('DENY_STOP_OR_REVOCATION');
      const registries = createDurableAuthorityRegistries(client, {
        issuerId: S2_OWNER_CAPABILITY_ISSUER_B6,
        audience: plan.venue,
        requireOwnedTxn: true,
      });
      const jti = presentationJti(identity, admission.action, admission.attemptNumber);
      const revoked = await mandatoryRevocation(registries, jti, plan);
      if (!revoked.ok) throw codedFailure('DENY_STOP_OR_REVOCATION');
      const presented = await mandatoryPresentation(registries, jti, plan, request, admission.action);
      if (!presented.ok) throw codedFailure(presented.decision);
      const bind = await bindTaskClaimLeaseInTransaction(
        client,
        internalBindInput(plan, request, identity, admission.attemptNumber),
      );
      if (!bind || bind.ok !== true) throw codedFailure('DENY_ROLLBACK');
      const audit = await appendAuditEventInTransaction(
        client,
        internalAuditInput(plan, request, admission.action, admission.attemptNumber),
      );
      if (!audit || audit.ok !== true) throw codedFailure('DENY_ROLLBACK');
      const preStop = assertB6SessionSecurityCheckpoint(session);
      if (!preStop.ok) throw codedFailure('DENY_STOP_OR_REVOCATION');
      const preRevoked = await mandatoryRevocation(registries, jti, plan);
      if (!preRevoked.ok) throw codedFailure('DENY_STOP_OR_REVOCATION');
      const ids = idsFromBindResult(bind, request);
      if (!ids) throw codedFailure('DENY_VALIDATION');
      workFinished = true;
      return ids;
    });
    bindTxnBySession.set(session, txnHandle);
    const binding = recordPersisted(session, value, {
      testOnly: false,
      authentic: true,
      source: 'CANONICAL_DB',
    });
    invalidateContextsForTransaction(txnHandle);
    return Object.freeze({
      ok: true,
      decision: B6_BOUNDARY_DECISIONS.ALLOW,
      reasons: Object.freeze(['BIND_COMMITTED']),
      acceptanceClass: B6_ACCEPTANCE_AUTHENTIC,
      authenticLiveAcceptance: true,
      authenticMutationAuthority: true,
      testOnly: false,
      evidence: evidenceFor({
        ok: true,
        decision: 'ALLOW',
        bindOutcome: 'COMMITTED',
        committed: true,
        leaseIdPresent: true,
        fencingEpochPresent: true,
        freshContext: false,
        sessionInvalidated: false,
        liveEligibility: true,
        acceptanceClass: B6_ACCEPTANCE_AUTHENTIC,
      }),
      result: Object.freeze({ binding, committed: true }),
    });
  } catch (error) {
    invalidateContextsForTransaction(txnHandle);
    if (workFinished) {
      invalidateB6AuthorizedLabSession(session, 'COMMIT_OUTCOME_UNCERTAIN');
      return Object.freeze({
        ok: false,
        decision: B6_BOUNDARY_DECISIONS.COMMIT_OUTCOME_UNCERTAIN,
        reasons: Object.freeze(['COMMIT_OUTCOME_UNCERTAIN', 'NO_BLIND_RETRY']),
        acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
        authenticLiveAcceptance: false,
        testOnly: false,
        evidence: evidenceFor({
          ok: false,
          decision: 'COMMIT_OUTCOME_UNCERTAIN',
          commitOutcome: 'UNCERTAIN',
          bindOutcome: 'UNCERTAIN',
          sessionInvalidated: true,
          errorClass: 'Error',
        }),
        result: null,
      });
    }
    const decision = mapPublicError(error);
    if (decision === B6_BOUNDARY_DECISIONS.DENY_STOP_OR_REVOCATION) {
      triggerB6SessionEmergencyStop(session);
    }
    return deny(decision, [decision], { errorClass: 'Error' });
  }
}

async function composeGenuineRelease(session, request, admission) {
  const plan = getB6SessionPlan(session);
  const identity = getB6SessionIdentity(session);
  const prior = persistedBySession.get(session);
  const bindTxn = bindTxnBySession.get(session);
  if (!prior || prior.authentic !== true || !bindTxn) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_VALIDATION, ['MISSING_CANONICAL_BIND_OBSERVATION']);
  }
  const route = await runB6HarnessOwnedRoute({
    suitePath: plan.suitePath,
    purpose: OPS_PILOT_B6_CAPABILITY_PURPOSE,
  });
  if (!route.ok || route.client == null || OPS_PILOT_B6_LIVE_ELIGIBILITY !== true) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_LIVE_ELIGIBILITY, [
      'B6_LIVE_ELIGIBILITY_CLOSED',
      'HARNESS_OWNED_CLIENT_NOT_OPENED',
    ]);
  }
  const client = route.client;
  const txnHandle = { purpose: 'B6_RELEASE', owned: true, client };
  if (txnHandle === bindTxn) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_CROSS_TRANSACTION, ['BIND_TXN_REUSE']);
  }
  let workFinished = false;
  try {
    await withOwnedWriteLeaseTransaction(client, async () => {
      const stop = assertB6SessionSecurityCheckpoint(session);
      if (!stop.ok) throw codedFailure('DENY_STOP_OR_REVOCATION');
      const registries = createDurableAuthorityRegistries(client, {
        issuerId: S2_OWNER_CAPABILITY_ISSUER_B6,
        audience: plan.venue,
        requireOwnedTxn: true,
      });
      const validated = await validateWriteLease(client, {
        leaseKey: prior.leaseId,
        fencingEpoch: prior.fencingEpoch,
        taskId: prior.taskId,
        actorId: request.principalId,
        resourceType: RESOURCE_TYPE,
        resourceKey: request.resourceId,
      });
      if (!validated || validated.ok !== true) throw codedFailure('DENY_STALE_OR_FOREIGN_LEASE');
      const projected = projectFromTrustedValidateWriteLease(
        { ...validated, trustedValidateWriteLease: true, ok: true },
        txnHandle,
        {
          leaseKey: prior.leaseId,
          fencingEpoch: prior.fencingEpoch,
          taskId: prior.taskId,
          principalId: request.principalId,
          resourceKey: request.resourceId,
        },
      );
      if (!projected?.ok || !isDbProvenLeaseContext(projected.context)) {
        throw codedFailure('DENY_VALIDATION');
      }
      const rebound = assertContextBoundToTransaction(projected.context, bindTxn);
      if (rebound.ok) throw codedFailure('DENY_CROSS_TRANSACTION');
      const fresh = assertContextBoundToTransaction(projected.context, txnHandle);
      if (!fresh.ok) throw codedFailure('DENY_VALIDATION');
      const jti = presentationJti(identity, admission.action, admission.attemptNumber);
      const revoked = await mandatoryRevocation(registries, jti, plan);
      if (!revoked.ok) throw codedFailure('DENY_STOP_OR_REVOCATION');
      const presented = await mandatoryPresentation(registries, jti, plan, request, admission.action);
      if (!presented.ok) throw codedFailure(presented.decision);
      const released = await releaseTaskClaimLeaseInTransaction(client, {
        taskId: prior.taskId,
        actorId: request.principalId,
        resourceType: RESOURCE_TYPE,
        resourceKey: request.resourceId,
        claimKey: prior.claimId,
        leaseKey: prior.leaseId,
        governanceRevision: DLP002_GOVERNANCE_REVISION,
        fencingEpoch: prior.fencingEpoch,
        expectedVersion: prior.fencingEpoch,
      });
      if (!released || released.ok !== true) throw codedFailure('DENY_ROLLBACK');
      const audit = await appendAuditEventInTransaction(
        client,
        internalAuditInput(plan, request, admission.action, admission.attemptNumber),
      );
      if (!audit || audit.ok !== true) throw codedFailure('DENY_ROLLBACK');
      const preStop = assertB6SessionSecurityCheckpoint(session);
      if (!preStop.ok) throw codedFailure('DENY_STOP_OR_REVOCATION');
      const preRevoked = await mandatoryRevocation(registries, jti, plan);
      if (!preRevoked.ok) throw codedFailure('DENY_STOP_OR_REVOCATION');
      workFinished = true;
      return true;
    });
    invalidateContextsForTransaction(txnHandle);
    invalidateB6AuthorizedLabSession(session, 'RELEASE_COMPLETE');
    return Object.freeze({
      ok: true,
      decision: B6_BOUNDARY_DECISIONS.ALLOW,
      reasons: Object.freeze(['RELEASE_COMMITTED']),
      acceptanceClass: B6_ACCEPTANCE_AUTHENTIC,
      authenticLiveAcceptance: true,
      testOnly: false,
      evidence: evidenceFor({
        ok: true,
        decision: 'ALLOW',
        releaseOutcome: 'COMMITTED',
        committed: true,
        freshContext: true,
        crossTransactionDenied: true,
        sessionInvalidated: true,
        acceptanceClass: B6_ACCEPTANCE_AUTHENTIC,
      }),
      result: Object.freeze({ released: true, freshContext: true }),
    });
  } catch (error) {
    invalidateContextsForTransaction(txnHandle);
    if (workFinished) {
      invalidateB6AuthorizedLabSession(session, 'COMMIT_OUTCOME_UNCERTAIN');
      return Object.freeze({
        ok: false,
        decision: B6_BOUNDARY_DECISIONS.COMMIT_OUTCOME_UNCERTAIN,
        reasons: Object.freeze(['COMMIT_OUTCOME_UNCERTAIN', 'NO_BLIND_RETRY']),
        acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
        authenticLiveAcceptance: false,
        testOnly: false,
        evidence: evidenceFor({
          ok: false,
          decision: 'COMMIT_OUTCOME_UNCERTAIN',
          commitOutcome: 'UNCERTAIN',
          releaseOutcome: 'UNCERTAIN',
          sessionInvalidated: true,
          errorClass: 'Error',
          freshContext: true,
        }),
        result: null,
      });
    }
    return deny(mapPublicError(error), [mapPublicError(error)], { errorClass: 'Error' });
  }
}

async function runLivePhase(session, request, action, composer) {
  const callerReject = callerAuthorityViolation(request);
  if (callerReject) return deny(B6_BOUNDARY_DECISIONS.DENY_CALLER_AUTHORITY, [callerReject]);
  if (!isLiveB6AuthorizedLabSession(session)) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_SESSION, ['SESSION_NOT_LIVE']);
  }
  if (action === 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT'
    && (request.leaseId != null || request.fencingEpoch != null || request.writeLease != null)) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_LEASE_FIELDS, ['UNAUTHORIZED_LEASE_FIELDS_ON_BIND']);
  }
  const admission = admitB6SessionAction(session, {
    action,
    principalId: request.principalId,
    taskId: request.taskId,
    resourceId: request.resourceId,
  }, { holdInFlight: true });
  if (!admission.ok) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_ADMISSION, admission.reasons || ['ADMISSION']);
  }
  try {
    return await composer(session, request, admission.admission);
  } finally {
    releaseB6InFlightLease(session);
  }
}

export async function bindTaskClaimLeaseWithAudit(session, request, deps) {
  if (deps !== undefined) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_CALLER_AUTHORITY, ['CALLER_DEPS_NOT_AUTHORITY']);
  }
  return runLivePhase(session, request, 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT', composeGenuineBind);
}

export async function releaseTaskClaimLeaseWithAudit(session, request, deps) {
  if (deps !== undefined) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_CALLER_AUTHORITY, ['CALLER_DEPS_NOT_AUTHORITY']);
  }
  return runLivePhase(session, request, 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT', composeGenuineRelease);
}

function refuseSkip(options, flag, decision) {
  if (options && options[flag] === true) {
    return deny(decision, ['MANDATORY_STEP_NOT_SKIPPABLE'], { testOnly: true });
  }
  return null;
}

async function runTestOnlyBind(state, options, session, request) {
  const callerReject = callerAuthorityViolation(request);
  if (callerReject) return deny(B6_BOUNDARY_DECISIONS.DENY_CALLER_AUTHORITY, [callerReject], { testOnly: true });
  const skipped = refuseSkip(options, 'skipPresentation', B6_BOUNDARY_DECISIONS.DENY_PRESENTATION)
    || refuseSkip(options, 'skipAudit', B6_BOUNDARY_DECISIONS.DENY_ROLLBACK)
    || refuseSkip(options, 'skipStop', B6_BOUNDARY_DECISIONS.DENY_STOP_OR_REVOCATION)
    || refuseSkip(options, 'skipRevocation', B6_BOUNDARY_DECISIONS.DENY_STOP_OR_REVOCATION);
  if (skipped) return skipped;
  if (!isNonAuthenticB6SessionSeam(session)) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_SESSION, ['TEST_ONLY_SEAM_REQUIRED'], { testOnly: true });
  }
  const admission = admitB6SessionAction(session, {
    action: 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT',
    principalId: request.principalId,
    taskId: request.taskId,
    resourceId: request.resourceId,
  }, { holdInFlight: true });
  if (!admission.ok) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_ADMISSION, admission.reasons || ['ADMISSION'], { testOnly: true });
  }
  const txn = { purpose: 'B6_BIND_TEST_ONLY', owned: true, id: state.seq };
  state.bindTxn = txn;
  try {
    if (options.deferBindGate) await options.deferBindGate;
    const stop = assertB6SessionSecurityCheckpoint(session);
    if (!stop.ok || options.stopActive === true) {
      triggerB6SessionEmergencyStop(session);
      return deny(B6_BOUNDARY_DECISIONS.DENY_STOP_OR_REVOCATION, ['STOP_ACTIVE'], { testOnly: true });
    }
    const registries = createOfflineTestOnlyDurableRegistryDoubles();
    if (options.registryUnavailable === true) registries.setAvailable(false);
    const plan = getB6SessionPlan(session);
    const jti = `test-only-bind-${state.seq}`;
    if (options.revoked === true) await registries.revoke(jti, 'TEST_ONLY_REVOKE');
    const revoked = interpretRegistryResult(await registries.isRevoked(jti));
    if (!revoked.ok) {
      return deny(B6_BOUNDARY_DECISIONS.DENY_STOP_OR_REVOCATION, ['REVOCATION'], { testOnly: true });
    }
    if (options.replay === true) await registries.consumeJti(jti, {
      principalId: request.principalId,
      taskId: request.taskId,
      action: 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT',
      resourceType: RESOURCE_TYPE,
      resourceKey: request.resourceId,
      governanceRevision: plan.governanceRevision,
      issuerId: 'TEST_ONLY',
      audience: 'TEST_ONLY',
    });
    const presented = interpretRegistryResult(await registries.consumeJti(jti, {
      principalId: request.principalId,
      taskId: request.taskId,
      action: 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT',
      resourceType: RESOURCE_TYPE,
      resourceKey: request.resourceId,
      governanceRevision: plan.governanceRevision,
      issuerId: 'TEST_ONLY',
      audience: 'TEST_ONLY',
    }));
    if (!presented.ok) {
      const decision = presented.decision === 'DENY_REPLAY'
        ? B6_BOUNDARY_DECISIONS.DENY_REPLAY
        : B6_BOUNDARY_DECISIONS.DENY_PRESENTATION;
      return deny(decision, [decision], { testOnly: true });
    }
    if (options.auditFail === true) {
      return deny(B6_BOUNDARY_DECISIONS.DENY_ROLLBACK, ['AUDIT_FAILED'], { testOnly: true });
    }
    state.seq += 1;
    const ids = {
      leaseId: `b6-internal-lease-${state.seq}`,
      taskId: request.taskId,
      claimId: `b6-internal-claim-${state.seq}`,
      fencingEpoch: 1,
      resourceId: request.resourceId,
    };
    state.commitAttempts += 1;
    if (options.commitThrows === true) {
      invalidateB6AuthorizedLabSession(session, 'COMMIT_OUTCOME_UNCERTAIN');
      invalidateContextsForTransaction(txn);
      return Object.freeze({
        ok: false,
        decision: B6_BOUNDARY_DECISIONS.COMMIT_OUTCOME_UNCERTAIN,
        reasons: Object.freeze(['COMMIT_OUTCOME_UNCERTAIN', 'NO_BLIND_RETRY']),
        acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
        authenticLiveAcceptance: false,
        authenticMutationAuthority: false,
        testOnly: true,
        commitAttempts: state.commitAttempts,
        evidence: evidenceFor({
          ok: false,
          decision: 'COMMIT_OUTCOME_UNCERTAIN',
          commitOutcome: 'UNCERTAIN',
          testOnly: true,
          errorClass: 'Error',
          sessionInvalidated: true,
        }),
        result: null,
      });
    }
    const binding = recordPersisted(session, ids, {
      testOnly: true,
      authentic: false,
      source: 'TEST_ONLY_INTERNAL_OBSERVATION',
    });
    invalidateContextsForTransaction(txn);
    return Object.freeze({
      ok: true,
      decision: B6_BOUNDARY_DECISIONS.ALLOW,
      reasons: Object.freeze(['TEST_ONLY_BIND_STRUCTURAL']),
      acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
      authenticLiveAcceptance: false,
      authenticMutationAuthority: false,
      testOnly: true,
      evidence: evidenceFor({
        ok: true,
        decision: 'ALLOW',
        bindOutcome: 'COMMITTED',
        testOnly: true,
        acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
        freshContext: false,
        leaseIdPresent: true,
      }),
      result: Object.freeze({ binding, committed: true, testOnly: true }),
    });
  } finally {
    releaseB6InFlightLease(session);
  }
}

async function runTestOnlyRelease(state, options, session, request) {
  const callerReject = callerAuthorityViolation(request);
  if (callerReject) return deny(B6_BOUNDARY_DECISIONS.DENY_CALLER_AUTHORITY, [callerReject], { testOnly: true });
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
  const prior = persistedBySession.get(session);
  if (!prior || prior.testOnly !== true) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_VALIDATION, ['MISSING_TEST_ONLY_BIND_OBSERVATION'], { testOnly: true });
  }
  const admission = admitB6SessionAction(session, {
    action: 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT',
    principalId: request.principalId,
    taskId: request.taskId,
    resourceId: request.resourceId,
  }, { holdInFlight: true });
  if (!admission.ok) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_ADMISSION, admission.reasons || ['ADMISSION'], { testOnly: true });
  }
  const txn = { purpose: 'B6_RELEASE_TEST_ONLY', owned: true, id: `rel-${state.seq}` };
  if (txn === state.bindTxn || options.reuseBindTransaction === true) {
    releaseB6InFlightLease(session);
    return deny(B6_BOUNDARY_DECISIONS.DENY_CROSS_TRANSACTION, ['BIND_TXN_REUSE'], { testOnly: true });
  }
  try {
    const stop = assertB6SessionSecurityCheckpoint(session);
    if (!stop.ok || options.stopActive === true) {
      triggerB6SessionEmergencyStop(session);
      return deny(B6_BOUNDARY_DECISIONS.DENY_STOP_OR_REVOCATION, ['STOP_ACTIVE'], { testOnly: true });
    }
    const projected = projectFromTrustedValidateWriteLease({
      ok: true,
      trustedValidateWriteLease: true,
      lease: {
        leaseKey: prior.leaseId,
        fencingEpoch: prior.fencingEpoch,
        taskId: prior.taskId,
        actorId: request.principalId,
        principalId: request.principalId,
        resourceKey: request.resourceId,
        unexpired: true,
      },
    }, txn, {
      leaseKey: prior.leaseId,
      fencingEpoch: prior.fencingEpoch,
      taskId: prior.taskId,
      principalId: request.principalId,
      resourceKey: request.resourceId,
    });
    if (!projected?.ok || !isDbProvenLeaseContext(projected.context)) {
      return deny(B6_BOUNDARY_DECISIONS.DENY_VALIDATION, ['FRESH_DB_PROVEN_REQUIRED'], { testOnly: true });
    }
    if (assertContextBoundToTransaction(projected.context, state.bindTxn).ok) {
      return deny(B6_BOUNDARY_DECISIONS.DENY_CROSS_TRANSACTION, ['BIND_CONTEXT_REUSED'], { testOnly: true });
    }
    if (!assertContextBoundToTransaction(projected.context, txn).ok) {
      return deny(B6_BOUNDARY_DECISIONS.DENY_VALIDATION, ['RELEASE_TXN_BINDING'], { testOnly: true });
    }
    const registries = createOfflineTestOnlyDurableRegistryDoubles();
    const jti = `test-only-release-${state.seq}`;
    const plan = getB6SessionPlan(session);
    const revoked = interpretRegistryResult(await registries.isRevoked(jti));
    if (!revoked.ok) {
      return deny(B6_BOUNDARY_DECISIONS.DENY_STOP_OR_REVOCATION, ['REVOCATION'], { testOnly: true });
    }
    const presented = interpretRegistryResult(await registries.consumeJti(jti, {
      principalId: request.principalId,
      taskId: request.taskId,
      action: 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT',
      resourceType: RESOURCE_TYPE,
      resourceKey: request.resourceId,
      governanceRevision: plan.governanceRevision,
      issuerId: 'TEST_ONLY',
      audience: 'TEST_ONLY',
    }));
    if (!presented.ok) {
      return deny(B6_BOUNDARY_DECISIONS.DENY_PRESENTATION, ['PRESENTATION'], { testOnly: true });
    }
    if (options.auditFail === true) {
      return deny(B6_BOUNDARY_DECISIONS.DENY_ROLLBACK, ['AUDIT_FAILED'], { testOnly: true });
    }
    invalidateContextsForTransaction(txn);
    invalidateB6AuthorizedLabSession(session, 'RELEASE_COMPLETE');
    state.releaseTxn = txn;
    return Object.freeze({
      ok: true,
      decision: B6_BOUNDARY_DECISIONS.ALLOW,
      reasons: Object.freeze(['TEST_ONLY_RELEASE_STRUCTURAL']),
      acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
      authenticLiveAcceptance: false,
      authenticMutationAuthority: false,
      testOnly: true,
      evidence: evidenceFor({
        ok: true,
        decision: 'ALLOW',
        releaseOutcome: 'COMMITTED',
        freshContext: true,
        crossTransactionDenied: true,
        testOnly: true,
        acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
        sessionInvalidated: true,
      }),
      result: Object.freeze({
        released: true,
        freshContext: true,
        testOnly: true,
        distinctTransaction: state.bindTxn !== txn,
      }),
    });
  } finally {
    releaseB6InFlightLease(session);
  }
}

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
    return refused;
  }
  const state = { seq: 1, bindTxn: null, releaseTxn: null, commitAttempts: 0 };
  const api = Object.freeze({
    testOnly: true,
    authenticMutationAuthority: false,
    acceptanceClass: B6_ACCEPTANCE_STRUCTURAL,
    async bind(session, request) {
      return runTestOnlyBind(state, options, session, request);
    },
    async release(session, request) {
      return runTestOnlyRelease(state, options, session, request);
    },
    commitAttempts() {
      return state.commitAttempts;
    },
  });
  testOnlyDoubles.add(api);
  return api;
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
    ]),
    dispatcherUnchanged: true,
    hardDenySibling: 'operationalDispatcher.js',
    liveEligibilityRequiredSeparately: true,
    callerDepsAreAuthority: false,
    genuineCompositionSteps: B6_GENUINE_COMPOSITION_STEPS,
    testOnlyDoubleSeparate: true,
  });
}
