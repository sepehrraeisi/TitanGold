/**
 * TECP-OPS-PILOT-001 S2 B6 — authority-controlled BIND/RELEASE boundary (Option B).
 * Additive sibling to operationalDispatcher.js (which remains HARD_DENY / unchanged).
 * No generic external dispatch API. No caller SQL / callback / client authority.
 */

import {
  projectFromTrustedValidateWriteLease,
  invalidateContextsForTransaction,
  isDbProvenLeaseContext,
  rejectCallerLeaseObject,
} from './dbIssuedLeaseContext.js';
import {
  admitB6SessionAction,
  bindPersistedIdentifiersFromCanonicalDb,
  getB6SessionPersistedBindings,
  getB6SessionPlan,
  invalidateB6AuthorizedLabSession,
  isLiveB6AuthorizedLabSession,
  triggerB6SessionEmergencyStop,
} from './b6AuthorizedLabSession.js';
import { projectSanitizedOperationalEvidence } from './sanitizedOperationalEvidence.js';

export const B6_BOUNDARY_KIND = 'AUTHORITY_CONTROLLED_OPERATIONAL_DISPATCH_BOUNDARY_V1';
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
  COMMIT_OUTCOME_UNCERTAIN: 'COMMIT_OUTCOME_UNCERTAIN',
  DENY_DEFAULT_FAIL_CLOSED: 'DENY_DEFAULT_FAIL_CLOSED',
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deny(decision, reasons = [], extras = {}) {
  return Object.freeze({
    ok: false,
    decision,
    reasons: Object.freeze([...reasons]),
    evidence: projectSanitizedOperationalEvidence({
      ok: false,
      decision,
      reasons,
      ...extras,
    }),
    result: null,
  });
}

function rejectCallerAuthority(input) {
  if (!isPlainObject(input)) return 'INPUT_REQUIRED';
  if (input.sql != null || input.query != null || input.client != null || input.dbClient != null) {
    return 'CALLER_DB_OR_SQL';
  }
  if (typeof input.callback === 'function' || typeof input.execute === 'function') {
    return 'CALLER_CALLBACK';
  }
  if (input.trustedValidateWriteLease === true) return 'CALLER_FORGED_VALIDATION_MARKER';
  if (input.transactionHandle != null && input.ownedTransaction !== true) {
    return 'CALLER_TXN_HANDLE';
  }
  if (input.persistenceImplementation != null) return 'CALLER_PERSISTENCE';
  return null;
}

async function awaitRegistry(resultPromise) {
  // Durable SQL registry APIs return async structured results — never pass Promise to sync gates.
  const result = await resultPromise;
  if (!isPlainObject(result)) return { ok: false, reason: 'REGISTRY_MALFORMED' };
  if (result.ok !== true) return { ok: false, reason: result.decision || 'REGISTRY_DENY', result };
  return { ok: true, result };
}

/**
 * BIND — plan-scoped BOOTSTRAP in a canonical owned transaction.
 */
export async function bindTaskClaimLeaseWithAudit(session, request, deps) {
  const callerReject = rejectCallerAuthority(request);
  if (callerReject) return deny(B6_BOUNDARY_DECISIONS.DENY_CALLER_AUTHORITY, [callerReject]);
  if (!isLiveB6AuthorizedLabSession(session)) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_SESSION, ['SESSION_NOT_LIVE']);
  }
  if (request && (request.leaseId != null || request.fencingEpoch != null || request.writeLease != null)) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_LEASE_FIELDS, ['UNAUTHORIZED_LEASE_FIELDS_ON_BIND']);
  }

  const admission = admitB6SessionAction(session, {
    action: 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT',
    principalId: request.principalId,
    taskId: request.taskId,
    resourceId: request.resourceId,
  });
  if (!admission.ok) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_ADMISSION, admission.reasons || ['ADMISSION']);
  }

  if (!deps || typeof deps.openOwnedTransaction !== 'function') {
    invalidateB6AuthorizedLabSession(session, 'TXN_DEPS_MISSING');
    return deny(B6_BOUNDARY_DECISIONS.DENY_TXN, ['OWNED_TXN_OPENER_REQUIRED']);
  }

  let txn = null;
  let committed = false;
  let commitUncertain = false;
  try {
    txn = await deps.openOwnedTransaction({ purpose: 'B6_BIND' });
    if (!txn || txn.owned !== true) {
      return deny(B6_BOUNDARY_DECISIONS.DENY_TXN, ['OWNED_TXN_REQUIRED']);
    }

    if (typeof deps.assertInnerOperationalAuthority === 'function') {
      const authz = deps.assertInnerOperationalAuthority({ session, admission: admission.admission, phase: 'BIND' });
      if (!authz || authz.ok !== true) {
        await safeRollback(txn, deps);
        invalidateContextsForTransaction(txn);
        return deny(B6_BOUNDARY_DECISIONS.DENY_VALIDATION, ['INNER_AUTHORITY', ...(authz?.reasons || [])]);
      }
    }

    if (typeof deps.consumeOperationPresentationInTransaction !== 'function') {
      await safeRollback(txn, deps);
      invalidateContextsForTransaction(txn);
      return deny(B6_BOUNDARY_DECISIONS.DENY_PRESENTATION, ['PRESENTATION_API_REQUIRED']);
    }
    const presented = await awaitRegistry(deps.consumeOperationPresentationInTransaction(txn, {
      operationId: admission.admission.action,
      attemptId: getB6SessionPlan(session)?.attemptId,
    }));
    if (!presented.ok) {
      await safeRollback(txn, deps);
      invalidateContextsForTransaction(txn);
      if (String(presented.reason).includes('REPLAY') || presented.result?.decision === 'DENY_REPLAY') {
        return deny(B6_BOUNDARY_DECISIONS.DENY_REPLAY, [presented.reason]);
      }
      return deny(B6_BOUNDARY_DECISIONS.DENY_PRESENTATION, [presented.reason]);
    }

    if (typeof deps.checkStopAndRevocation === 'function') {
      const chk = deps.checkStopAndRevocation({ session, phase: 'BIND_PRE_MUTATION' });
      if (!chk || chk.ok !== true) {
        await safeRollback(txn, deps);
        invalidateContextsForTransaction(txn);
        triggerB6SessionEmergencyStop(session);
        return deny(B6_BOUNDARY_DECISIONS.DENY_STOP_OR_REVOCATION, chk?.reasons || ['STOP_OR_REVOCATION']);
      }
    }

    if (typeof deps.persistBindMutation !== 'function') {
      await safeRollback(txn, deps);
      invalidateContextsForTransaction(txn);
      return deny(B6_BOUNDARY_DECISIONS.DENY_DEFAULT_FAIL_CLOSED, ['PERSIST_BIND_REQUIRED']);
    }
    const mutated = await deps.persistBindMutation(txn, {
      principalId: request.principalId,
      taskId: request.taskId,
      resourceId: request.resourceId,
      plan: getB6SessionPlan(session),
      admission: admission.admission,
    });
    if (!mutated || mutated.ok !== true || !isPlainObject(mutated.canonicalDbResult)) {
      await safeRollback(txn, deps);
      invalidateContextsForTransaction(txn);
      return deny(B6_BOUNDARY_DECISIONS.DENY_ROLLBACK, mutated?.reasons || ['BIND_MUTATION_FAILED']);
    }

    const bound = bindPersistedIdentifiersFromCanonicalDb(session, {
      canonicalDbResult: mutated.canonicalDbResult,
    });
    if (!bound.ok) {
      await safeRollback(txn, deps);
      invalidateContextsForTransaction(txn);
      return deny(B6_BOUNDARY_DECISIONS.DENY_VALIDATION, bound.reasons || ['PERSISTED_BIND']);
    }

    if (typeof deps.persistAuditEvidenceAtomic !== 'function') {
      await safeRollback(txn, deps);
      invalidateContextsForTransaction(txn);
      return deny(B6_BOUNDARY_DECISIONS.DENY_DEFAULT_FAIL_CLOSED, ['AUDIT_API_REQUIRED']);
    }
    const audited = await deps.persistAuditEvidenceAtomic(txn, {
      phase: 'BIND',
      binding: bound.binding,
      admission: admission.admission,
    });
    if (!audited || audited.ok !== true) {
      await safeRollback(txn, deps);
      invalidateContextsForTransaction(txn);
      return deny(B6_BOUNDARY_DECISIONS.DENY_ROLLBACK, audited?.reasons || ['AUDIT_FAILED']);
    }

    if (typeof deps.checkStopAndRevocation === 'function') {
      const finalChk = deps.checkStopAndRevocation({ session, phase: 'BIND_PRECOMMIT' });
      if (!finalChk || finalChk.ok !== true) {
        await safeRollback(txn, deps);
        invalidateContextsForTransaction(txn);
        triggerB6SessionEmergencyStop(session);
        return deny(B6_BOUNDARY_DECISIONS.DENY_STOP_OR_REVOCATION, finalChk?.reasons || ['PRECOMMIT_STOP']);
      }
    }

    try {
      if (typeof deps.commitOwnedTransaction !== 'function') throw new Error('COMMIT_API_REQUIRED');
      await deps.commitOwnedTransaction(txn);
      committed = true;
    } catch (err) {
      commitUncertain = true;
      invalidateContextsForTransaction(txn);
      invalidateB6AuthorizedLabSession(session, 'COMMIT_OUTCOME_UNCERTAIN');
      return Object.freeze({
        ok: false,
        decision: B6_BOUNDARY_DECISIONS.COMMIT_OUTCOME_UNCERTAIN,
        reasons: Object.freeze(['COMMIT_THREW_NO_PROVEN_ROLLBACK', String(err && err.message || err)]),
        evidence: projectSanitizedOperationalEvidence({
          ok: false,
          decision: 'COMMIT_OUTCOME_UNCERTAIN',
          commitOutcome: 'UNCERTAIN',
          bindOutcome: 'UNCERTAIN',
          sessionInvalidated: true,
          errorClass: err?.name || 'Error',
        }),
        result: null,
      });
    }

    invalidateContextsForTransaction(txn);
    return Object.freeze({
      ok: true,
      decision: B6_BOUNDARY_DECISIONS.ALLOW,
      reasons: Object.freeze(['BIND_COMMITTED']),
      evidence: projectSanitizedOperationalEvidence({
        ok: true,
        decision: 'ALLOW',
        bindOutcome: 'COMMITTED',
        committed: true,
        leaseIdPresent: true,
        fencingEpochPresent: true,
        freshContext: false,
        sessionInvalidated: false,
      }),
      result: Object.freeze({
        binding: bound.binding,
        committed: true,
      }),
    });
  } catch (err) {
    await safeRollback(txn, deps);
    if (txn) invalidateContextsForTransaction(txn);
    if (!committed && !commitUncertain) {
      // keep session unless fatal
    }
    return deny(B6_BOUNDARY_DECISIONS.DENY_DEFAULT_FAIL_CLOSED, [
      'BIND_EXCEPTION',
      String(err && err.message || err),
    ]);
  }
}

/**
 * RELEASE — requires distinct admitted LEASE_BOUND op and a FRESH DB_PROVEN context.
 * Never transfers BIND transaction authority.
 */
export async function releaseTaskClaimLeaseWithAudit(session, request, deps) {
  const callerReject = rejectCallerAuthority(request);
  if (callerReject) return deny(B6_BOUNDARY_DECISIONS.DENY_CALLER_AUTHORITY, [callerReject]);
  if (!isLiveB6AuthorizedLabSession(session)) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_SESSION, ['SESSION_NOT_LIVE']);
  }
  if (request?.priorTransactionHandle != null || request?.bindTransactionHandle != null) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_CROSS_TRANSACTION, ['CROSS_TXN_HANDLE_REJECTED']);
  }
  if (request?.trustedValidateWriteLease === true) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_CALLER_AUTHORITY, ['CALLER_FORGED_VALIDATION_MARKER']);
  }
  if (request?.lease != null || request?.writeLease != null) {
    const forged = rejectCallerLeaseObject(request.lease ?? request.writeLease);
    if (forged && forged.ok === false) {
      return deny(B6_BOUNDARY_DECISIONS.DENY_CALLER_AUTHORITY, forged.reasons || ['CALLER_LEASE_OBJECT']);
    }
  }

  const admission = admitB6SessionAction(session, {
    action: 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT',
    principalId: request.principalId,
    taskId: request.taskId,
    resourceId: request.resourceId,
  });
  if (!admission.ok) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_ADMISSION, admission.reasons || ['ADMISSION']);
  }

  const prior = getB6SessionPersistedBindings(session);
  if (!prior || !prior.leaseId) {
    return deny(B6_BOUNDARY_DECISIONS.DENY_VALIDATION, ['MISSING_PRIOR_BIND_PERSISTED_IDS']);
  }

  if (!deps || typeof deps.openOwnedTransaction !== 'function') {
    return deny(B6_BOUNDARY_DECISIONS.DENY_TXN, ['OWNED_TXN_OPENER_REQUIRED']);
  }

  let txn = null;
  try {
    txn = await deps.openOwnedTransaction({ purpose: 'B6_RELEASE' });
    if (!txn || txn.owned !== true) {
      return deny(B6_BOUNDARY_DECISIONS.DENY_TXN, ['OWNED_TXN_REQUIRED']);
    }

    if (typeof deps.validatePersistedLeaseInTransaction !== 'function') {
      await safeRollback(txn, deps);
      invalidateContextsForTransaction(txn);
      return deny(B6_BOUNDARY_DECISIONS.DENY_VALIDATION, ['VALIDATE_LEASE_API_REQUIRED']);
    }
    const validated = await deps.validatePersistedLeaseInTransaction(txn, {
      leaseId: prior.leaseId,
      taskId: prior.taskId,
      claimId: prior.claimId,
      fencingEpoch: prior.fencingEpoch,
      principalId: request.principalId,
      resourceId: request.resourceId,
    });
    if (!validated || validated.ok !== true) {
      await safeRollback(txn, deps);
      invalidateContextsForTransaction(txn);
      return deny(
        B6_BOUNDARY_DECISIONS.DENY_STALE_OR_FOREIGN_LEASE,
        validated?.reasons || ['LEASE_VALIDATION_FAILED'],
      );
    }

    // Fresh internally owned DB_PROVEN context — never reuse BIND txn context.
    // Canonical signature: projectFromTrustedValidateWriteLease(validation, txnHandle, expectation)
    const projected = projectFromTrustedValidateWriteLease(
      validated.validateWriteLeaseResult || validated,
      txn,
      {
        leaseKey: prior.leaseId,
        fencingEpoch: prior.fencingEpoch,
        taskId: prior.taskId,
        principalId: request.principalId,
        resourceKey: request.resourceId,
      },
    );
    if (!projected || projected.ok !== true || !isDbProvenLeaseContext(projected.context)) {
      await safeRollback(txn, deps);
      invalidateContextsForTransaction(txn);
      return deny(B6_BOUNDARY_DECISIONS.DENY_VALIDATION, projected?.reasons || ['FRESH_DB_PROVEN_REQUIRED']);
    }

    if (typeof deps.consumeOperationPresentationInTransaction === 'function') {
      const presented = await awaitRegistry(deps.consumeOperationPresentationInTransaction(txn, {
        operationId: admission.admission.action,
        attemptId: getB6SessionPlan(session)?.attemptId,
        phase: 'RELEASE',
      }));
      if (!presented.ok) {
        await safeRollback(txn, deps);
        invalidateContextsForTransaction(txn);
        if (String(presented.reason).includes('REPLAY')) {
          return deny(B6_BOUNDARY_DECISIONS.DENY_REPLAY, [presented.reason]);
        }
        return deny(B6_BOUNDARY_DECISIONS.DENY_PRESENTATION, [presented.reason]);
      }
    }

    if (typeof deps.checkStopAndRevocation === 'function') {
      const chk = deps.checkStopAndRevocation({ session, phase: 'RELEASE_PRE_MUTATION' });
      if (!chk || chk.ok !== true) {
        await safeRollback(txn, deps);
        invalidateContextsForTransaction(txn);
        triggerB6SessionEmergencyStop(session);
        return deny(B6_BOUNDARY_DECISIONS.DENY_STOP_OR_REVOCATION, chk?.reasons || ['STOP_OR_REVOCATION']);
      }
    }

    if (typeof deps.persistReleaseMutation !== 'function') {
      await safeRollback(txn, deps);
      invalidateContextsForTransaction(txn);
      return deny(B6_BOUNDARY_DECISIONS.DENY_DEFAULT_FAIL_CLOSED, ['PERSIST_RELEASE_REQUIRED']);
    }
    const released = await deps.persistReleaseMutation(txn, {
      context: projected.context,
      binding: prior,
      admission: admission.admission,
    });
    if (!released || released.ok !== true) {
      await safeRollback(txn, deps);
      invalidateContextsForTransaction(txn);
      return deny(B6_BOUNDARY_DECISIONS.DENY_ROLLBACK, released?.reasons || ['RELEASE_MUTATION_FAILED']);
    }

    if (typeof deps.persistAuditEvidenceAtomic === 'function') {
      const audited = await deps.persistAuditEvidenceAtomic(txn, {
        phase: 'RELEASE',
        binding: prior,
        admission: admission.admission,
      });
      if (!audited || audited.ok !== true) {
        await safeRollback(txn, deps);
        invalidateContextsForTransaction(txn);
        return deny(B6_BOUNDARY_DECISIONS.DENY_ROLLBACK, audited?.reasons || ['AUDIT_FAILED']);
      }
    }

    if (typeof deps.checkStopAndRevocation === 'function') {
      const finalChk = deps.checkStopAndRevocation({ session, phase: 'RELEASE_PRECOMMIT' });
      if (!finalChk || finalChk.ok !== true) {
        await safeRollback(txn, deps);
        invalidateContextsForTransaction(txn);
        triggerB6SessionEmergencyStop(session);
        return deny(B6_BOUNDARY_DECISIONS.DENY_STOP_OR_REVOCATION, finalChk?.reasons || ['PRECOMMIT_STOP']);
      }
    }

    try {
      await deps.commitOwnedTransaction(txn);
    } catch (err) {
      invalidateContextsForTransaction(txn);
      invalidateB6AuthorizedLabSession(session, 'COMMIT_OUTCOME_UNCERTAIN');
      return Object.freeze({
        ok: false,
        decision: B6_BOUNDARY_DECISIONS.COMMIT_OUTCOME_UNCERTAIN,
        reasons: Object.freeze(['COMMIT_THREW_NO_PROVEN_ROLLBACK', String(err && err.message || err)]),
        evidence: projectSanitizedOperationalEvidence({
          ok: false,
          decision: 'COMMIT_OUTCOME_UNCERTAIN',
          commitOutcome: 'UNCERTAIN',
          releaseOutcome: 'UNCERTAIN',
          sessionInvalidated: true,
          freshContext: true,
        }),
        result: null,
      });
    }

    invalidateContextsForTransaction(txn);
    invalidateB6AuthorizedLabSession(session, 'RELEASE_COMPLETE');
    return Object.freeze({
      ok: true,
      decision: B6_BOUNDARY_DECISIONS.ALLOW,
      reasons: Object.freeze(['RELEASE_COMMITTED']),
      evidence: projectSanitizedOperationalEvidence({
        ok: true,
        decision: 'ALLOW',
        releaseOutcome: 'COMMITTED',
        committed: true,
        freshContext: true,
        sessionInvalidated: true,
        crossTransactionDenied: true,
      }),
      result: Object.freeze({ released: true, freshContext: true }),
    });
  } catch (err) {
    await safeRollback(txn, deps);
    if (txn) invalidateContextsForTransaction(txn);
    return deny(B6_BOUNDARY_DECISIONS.DENY_DEFAULT_FAIL_CLOSED, [
      'RELEASE_EXCEPTION',
      String(err && err.message || err),
    ]);
  }
}

async function safeRollback(txn, deps) {
  if (!txn || !deps || typeof deps.rollbackOwnedTransaction !== 'function') return;
  try {
    await deps.rollbackOwnedTransaction(txn);
  } catch {
    // do not claim proven rollback if rollback threw
  }
}

/** Offline structural export surface for discovery/import safety. */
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
  });
}
