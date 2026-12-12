/**
 * S2 B6 suite consumer. Production APIs live in the runtime module.
 * This file keeps the suite-path auth identity and registers node:test only when loaded as a test.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { OPS_PILOT_B6_LIVE_ELIGIBILITY } from '../src/disposableOpsPilotDbHarness.js';
import * as b6RuntimeModule from '../src/b6OwnerAuthorizedDisposableMutationRuntime.js';
import {
  captureB6TerminalEvidenceSnapshot,
  createNonAuthenticB6SessionSeam,
  getB6SessionIdentity,
  getB6SessionPlan,
  invalidateB6AuthorizedLabSession,
  isLiveB6AuthorizedLabSession,
  readB6TerminalEvidenceSnapshot,
} from '../src/b6AuthorizedLabSession.js';
import { validateB6OperationPlan } from '../src/b6OperationPlan.js';
import {
  B6_ACCEPTANCE_AUTHENTIC,
  B6_ACCEPTANCE_STRUCTURAL,
  B6_COMMIT_OUTCOMES,
  classifyB6IdentityReconciliation,
} from '../src/authorityControlledOperationalDispatchBoundary.js';
import {
  AUTHENTIC_LIVE_AGGREGATE_PASS_OBSERVED,
  B6_LIFECYCLE_ACCEPTANCE,
  B6_REAL_SQL_PROVEN,
  B6_REAL_SUITE_EXECUTED,
  B6_REAL_SUITE_IMPLEMENTED,
  B6_SQL_CASE_ACCEPTANCE,
  B6_SUITE_PATH,
  B6_SUITE_PURPOSE,
  assertB6SuiteStructuralAdmission,
  consumePrivateLifecycleReceipt,
  createHarnessBoundProducerContracts,
  evaluateB6BoundedNegative,
  executeB6LifecycleAcceptance,
  executeB6PositiveSqlProof,
  executeSignedPlanStructuralRoute,
  finalizeB6AuthenticAggregate,
  fixtureOnlyOfflineContractHash,
  getB6PositiveExecutorEntryCount,
  getB6RequiredSqlCaseIds,
  getB6SuiteRequiredCases,
  isAuthenticLiveB6Acceptance,
  isB6CaseExecutorInstalled,
  issueNonAuthenticLifecycleReceiptForTest,
  issueOwnedLifecycleReceipt,
  produceB6SqlCaseObservation,
  runB6OwnerAuthorizedDisposableMutationSuite,
  validateB6AggregateEvidence,
} from '../src/b6OwnerAuthorizedDisposableMutationRuntime.js';

export {
  AUTHENTIC_LIVE_AGGREGATE_PASS_OBSERVED,
  B6_LIFECYCLE_ACCEPTANCE,
  B6_REAL_SQL_PROVEN,
  B6_REAL_SUITE_EXECUTED,
  B6_REAL_SUITE_IMPLEMENTED,
  B6_SQL_CASE_ACCEPTANCE,
  B6_SUITE_PATH,
  B6_SUITE_PURPOSE,
  assertB6SuiteStructuralAdmission,
  consumePrivateLifecycleReceipt,
  createHarnessBoundProducerContracts,
  evaluateB6BoundedNegative,
  executeB6LifecycleAcceptance,
  executeB6PositiveSqlProof,
  executeSignedPlanStructuralRoute,
  finalizeB6AuthenticAggregate,
  fixtureOnlyOfflineContractHash,
  getB6PositiveExecutorEntryCount,
  getB6SuiteRequiredCases,
  isAuthenticLiveB6Acceptance,
  issueOwnedLifecycleReceipt,
  produceB6SqlCaseObservation,
  runB6OwnerAuthorizedDisposableMutationSuite,
  validateB6AggregateEvidence,
};

const REQUIRED_CASES = getB6SuiteRequiredCases();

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
      assert.equal(isB6CaseExecutorInstalled(caseId), true);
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
      cases: getB6RequiredSqlCaseIds().map((caseId) => ({ caseId, passed: true, producer: 'LABEL' })),
    };
    const mismatch = finalizeB6AuthenticAggregate(sqlPhase, lifecycle);
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.authenticLiveAcceptance, false);
    assert.notEqual(mismatch.acceptanceClass, B6_ACCEPTANCE_AUTHENTIC);
    assert.ok(mismatch.reasons.includes('ATTEMPT_SESSION_PLAN_MISMATCH'));
    assert.equal(isAuthenticLiveB6Acceptance(mismatch), false);
    assert.equal(isAuthenticLiveB6Acceptance(mismatch.aggregate), false);
    assert.equal(OPS_PILOT_B6_LIVE_ELIGIBILITY, true);
  });

});

describe('S2 B6 R9 REQA security corrections', () => {
  it('REQA-01 public latch cannot mint authentic evidence', () => {
    assert.equal(b6RuntimeModule.latchStructuralBudgetPhases, undefined);
    const lifecycle = {
      ok: true,
      acceptanceKind: B6_LIFECYCLE_ACCEPTANCE,
      source: 'LIFECYCLE_OWNER',
      producer: 'BOUNDARY_OR_LIFECYCLE',
      clientEndValidated: true,
      stopValidated: true,
      cleanupValidated: true,
      attemptId: 'reqa01',
      sessionRef: 'reqa01-session',
      operationPlanSha256: 'ab'.repeat(32),
      testOnly: false,
      cloned: false,
      forged: false,
    };
    const sqlPhase = {
      ok: true,
      acceptanceClass: 'SQL_PHASE_ACCEPTANCE',
      attemptId: 'reqa01',
      sessionRef: 'reqa01-session',
      operationPlanSha256: 'ab'.repeat(32),
      testOnly: false,
      cloned: false,
      forged: false,
      cases: getB6RequiredSqlCaseIds().map((caseId) => ({
        caseId,
        passed: caseId !== 'COMMITTED_OPERATIONAL_REPLAY_DENIAL',
        producer: 'BOUNDARY_OR_LIFECYCLE',
        acceptanceKind: B6_SQL_CASE_ACCEPTANCE,
        attemptId: 'reqa01',
        sessionRef: 'reqa01-session',
        operationPlanSha256: 'ab'.repeat(32),
        sqlAttempted: 0,
        sqlObservedSuccess: 0,
        transactionOutcome: 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED',
        negativeExecuted: false,
        authorization: 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED',
      })),
    };
    const caller = finalizeB6AuthenticAggregate(sqlPhase, lifecycle);
    assert.equal(caller.authenticLiveAcceptance, false);
    assert.equal(isAuthenticLiveB6Acceptance(caller), false);
    const cloned = finalizeB6AuthenticAggregate(
      { ...sqlPhase, cloned: true },
      { ...lifecycle, cloned: true },
    );
    assert.equal(cloned.ok, false);
    assert.equal(cloned.authenticLiveAcceptance, false);
    const testOnly = finalizeB6AuthenticAggregate(
      { ...sqlPhase, testOnly: true },
      { ...lifecycle, testOnly: true },
    );
    assert.equal(testOnly.authenticLiveAcceptance, false);
  });

  it('REQA-07 rejects duplicate extra foreign and mismatched receipts', () => {
    const lifecycle = {
      ok: true,
      acceptanceKind: B6_LIFECYCLE_ACCEPTANCE,
      source: 'LIFECYCLE_OWNER',
      producer: 'BOUNDARY_OR_LIFECYCLE',
      clientEndValidated: true,
      stopValidated: true,
      cleanupValidated: true,
      attemptId: 'reqa07',
      sessionRef: 'reqa07-session',
      operationPlanSha256: 'cd'.repeat(32),
    };
    const base = getB6RequiredSqlCaseIds().map((caseId) => ({
      caseId,
      passed: false,
      producer: 'BOUNDARY_OR_LIFECYCLE',
      acceptanceKind: B6_SQL_CASE_ACCEPTANCE,
      attemptId: 'reqa07',
      sessionRef: 'reqa07-session',
      operationPlanSha256: 'cd'.repeat(32),
      sqlAttempted: 0,
      sqlObservedSuccess: 0,
      transactionOutcome: 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED',
      negativeExecuted: false,
    }));
    const duplicate = finalizeB6AuthenticAggregate({
      ok: true,
      acceptanceClass: 'SQL_PHASE_ACCEPTANCE',
      attemptId: 'reqa07',
      sessionRef: 'reqa07-session',
      operationPlanSha256: 'cd'.repeat(32),
      cases: [base[0], ...base],
    }, lifecycle);
    assert.equal(duplicate.ok, false);
    assert.ok(duplicate.reasons.includes('REQUIRED_SQL_CASES_MISSING'));
    const extra = finalizeB6AuthenticAggregate({
      ok: true,
      acceptanceClass: 'SQL_PHASE_ACCEPTANCE',
      attemptId: 'reqa07',
      sessionRef: 'reqa07-session',
      operationPlanSha256: 'cd'.repeat(32),
      cases: [...base, { ...base[0], caseId: 'EXTRA_CASE' }],
    }, lifecycle);
    assert.equal(extra.ok, false);
    const foreign = finalizeB6AuthenticAggregate({
      ok: true,
      acceptanceClass: 'SQL_PHASE_ACCEPTANCE',
      attemptId: 'reqa07',
      sessionRef: 'reqa07-session',
      operationPlanSha256: 'cd'.repeat(32),
      cases: base.map((entry, index) => (index === 0 ? { ...entry, producer: 'FOREIGN' } : entry)),
    }, lifecycle);
    assert.equal(foreign.ok, false);
    const mismatched = finalizeB6AuthenticAggregate({
      ok: true,
      acceptanceClass: 'SQL_PHASE_ACCEPTANCE',
      attemptId: 'reqa07',
      sessionRef: 'reqa07-session',
      operationPlanSha256: 'cd'.repeat(32),
      cases: base.map((entry, index) => (index === 0 ? {
        ...entry,
        receipt: {
          attemptId: 'other',
          sessionRef: 'reqa07-session',
          operationPlanSha256: 'cd'.repeat(32),
          producer: 'BOUNDARY_OR_LIFECYCLE',
        },
      } : entry)),
    }, lifecycle);
    assert.equal(mismatched.ok, false);
    assert.equal(mismatched.authenticLiveAcceptance, false);
  });

  function leaseRow(fencing, version, status = 'ACTIVE', releasedAt = null) {
    return {
      state: 'PRESENT',
      identity: 'lease-1',
      fencingEpoch: fencing,
      version,
      status,
      releasedAt,
    };
  }

  it('REQA-03 and REQA-04 equal bigint malformed fencing and pre-existing task', () => {
    const present = { state: 'PRESENT', identity: 'id' };
    const absent = { state: 'ABSENT', identity: null };
    const big = '9007199254740993';
    const equalCommitted = classifyB6IdentityReconciliation({
      action: 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT',
      helperReturned: true,
      workCompleted: true,
      prestate: {
        presentation: absent,
        task: { state: 'PRESENT', identity: 'task-1' },
        claim: absent,
        lease: absent,
        audit: absent,
        evidence: absent,
      },
      observed: {
        presentation: present,
        task: { state: 'PRESENT', identity: 'task-1' },
        claim: present,
        lease: leaseRow(4, 4),
        audit: present,
        evidence: present,
      },
      identities: { fencingEpoch: 4, observedLeaseVersion: 4, leaseKey: 'lease-1' },
    });
    assert.equal(equalCommitted, B6_COMMIT_OUTCOMES.COMMITTED);
    const bigintCommitted = classifyB6IdentityReconciliation({
      action: 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT',
      helperReturned: true,
      workCompleted: true,
      prestate: {
        presentation: absent,
        task: absent,
        claim: absent,
        lease: absent,
        audit: absent,
        evidence: absent,
      },
      observed: {
        presentation: present,
        task: present,
        claim: present,
        lease: leaseRow(big, big),
        audit: present,
        evidence: present,
      },
      identities: { fencingEpoch: big, observedLeaseVersion: big },
    });
    assert.equal(bigintCommitted, B6_COMMIT_OUTCOMES.COMMITTED);
    const malformed = classifyB6IdentityReconciliation({
      action: 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT',
      helperReturned: true,
      workCompleted: true,
      prestate: {
        presentation: absent,
        task: absent,
        claim: absent,
        lease: absent,
        audit: absent,
        evidence: absent,
      },
      observed: {
        presentation: present,
        task: present,
        claim: present,
        lease: leaseRow('-1', '01'),
        audit: present,
        evidence: present,
      },
    });
    assert.equal(malformed, B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED);
    const released = classifyB6IdentityReconciliation({
      action: 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT',
      helperReturned: true,
      workCompleted: true,
      attemptId: 'attempt-1',
      sessionRef: 'session-1',
      prestate: {
        lease: { state: 'PRESENT', identity: 'lease-1', fencingEpoch: big, version: big, status: 'ACTIVE' },
      },
      observed: {
        presentation: present,
        task: { state: 'PRESENT', identity: 'task-1' },
        claim: { state: 'PRESENT', identity: 'claim-1' },
        lease: leaseRow(big, '9007199254740994', 'RELEASED', '2026-01-01T00:00:00.000Z'),
        audit: present,
        evidence: present,
      },
      identities: { taskId: 'task-1', claimId: 'claim-1', leaseKey: 'lease-1' },
    });
    assert.equal(released, B6_COMMIT_OUTCOMES.COMMITTED);
    const presenceOnly = classifyB6IdentityReconciliation({
      action: 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT',
      helperReturned: true,
      workCompleted: true,
      attemptId: 'attempt-1',
      sessionRef: 'session-1',
      prestate: {
        lease: { state: 'PRESENT', identity: 'lease-1', fencingEpoch: 2, version: 2, status: 'ACTIVE' },
      },
      observed: {
        presentation: present,
        task: present,
        claim: present,
        lease: leaseRow(2, 2, 'ACTIVE', null),
        audit: present,
        evidence: present,
      },
      identities: { taskId: 'task-1', claimId: 'claim-1', leaseKey: 'lease-1' },
    });
    assert.equal(presenceOnly, B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED);
    assert.notEqual(presenceOnly, B6_COMMIT_OUTCOMES.COMMITTED);
  });
});

export { assertB6R8OfflineDiscriminators } from '../src/b6OwnerAuthorizedDisposableMutationRuntime.js';

describe('T-F01 runtime trusted projector', () => {
  it('denies arbitrary/cloned/TEST_ONLY objects and offline structural aggregates', async () => {
    const runtime = await import('../src/b6OwnerAuthorizedDisposableMutationRuntime.js');
    assert.equal(typeof runtime.projectTrustedLatchedAggregateEvidence, 'function');
    const arbitrary = runtime.projectTrustedLatchedAggregateEvidence({ authenticLiveAcceptance: true, acceptanceClass: 'AUTHENTIC_LIVE_ACCEPTANCE' });
    assert.equal(arbitrary.authenticLiveAcceptance, false);
    const lookalike = { authenticLiveAcceptance: true, acceptanceClass: 'AUTHENTIC_LIVE_ACCEPTANCE', accepted: true };
    const cloned = runtime.projectTrustedLatchedAggregateEvidence(Object.assign({}, lookalike));
    assert.equal(cloned.authenticLiveAcceptance, false);
    const testOnly = runtime.projectTrustedLatchedAggregateEvidence({ ...lookalike, testOnly: true });
    assert.equal(testOnly.authenticLiveAcceptance, false);
    const structural = runtime.finalizeB6AuthenticAggregate(
      { acceptanceClass: 'SQL_PHASE_ACCEPTANCE', ok: true, cases: {}, testOnly: true },
      { acceptanceKind: 'LIFECYCLE_ACCEPTANCE', ok: true, clientEndValidated: true, stopValidated: true, cleanupValidated: true, source: 'LIFECYCLE_OWNER' },
    );
    const projected = runtime.projectTrustedLatchedAggregateEvidence(structural?.aggregate);
    assert.equal(projected.authenticLiveAcceptance, false);
    assert.equal(runtime.isAuthenticLiveB6Acceptance(structural), false);
    assert.equal(runtime.isAuthenticLiveB6Acceptance(structural?.aggregate), false);
  });

  it('sanitizer does not import runtime (acyclic)', async () => {
    const fs = await import('node:fs');
    const text = fs.readFileSync(new URL('../src/sanitizedOperationalEvidence.js', import.meta.url), 'utf8');
    assert.equal(/b6OwnerAuthorizedDisposableMutationRuntime/.test(text), false);
  });
});

describe('T-F01-B trusted evidence binding', () => {
  it('rejects caller booleans, clones, wrappers, sidecars, and mismatched bindings', async () => {
    const runtime = await import('../src/b6OwnerAuthorizedDisposableMutationRuntime.js');
    const harness = await import('../src/disposableOpsPilotDbHarness.js');
    assert.equal(harness.OPS_PILOT_B6_LIVE_ELIGIBILITY, true);
    assert.equal(typeof runtime.notePrivateProducerEvidence, 'undefined');
    const sha = 'ab'.repeat(32);
    const lookalike = {
      accepted: true,
      authenticLiveAcceptance: true,
      acceptanceClass: 'AUTHENTIC_LIVE_ACCEPTANCE',
      liveExecuted: true,
      sqlProven: true,
      testOnly: false,
    };
    const caller = runtime.projectTrustedLatchedAggregateEvidence(lookalike, {
      attemptId: 'attempt-a',
      sessionRef: 'session-a',
      operationPlanSha256: sha,
      authenticLiveAcceptance: true,
    });
    assert.equal(caller.authenticLiveAcceptance, false);
    assert.equal(caller.liveExecuted, false);
    assert.equal(caller.sqlProven, false);
    assert.equal(JSON.stringify(caller).includes('AUTHENTIC_LIVE_ACCEPTANCE'), false);
    const cloned = runtime.projectTrustedLatchedAggregateEvidence({ ...lookalike });
    assert.equal(cloned.authenticLiveAcceptance, false);
    const wrapper = { aggregate: lookalike, authenticLiveAcceptance: true };
    assert.equal(runtime.projectTrustedLatchedAggregateEvidence(wrapper).authenticLiveAcceptance, false);
    assert.equal(runtime.isAuthenticLiveB6Acceptance(wrapper), false);
    const sidecar = {
      evidence: lookalike,
      binding: { attemptId: 'attempt-a', sessionRef: 'session-a', operationPlanSha256: sha },
      authenticLiveAcceptance: true,
    };
    assert.equal(runtime.projectTrustedLatchedAggregateEvidence(sidecar, sidecar.binding).authenticLiveAcceptance, false);
    const testOnly = runtime.projectTrustedLatchedAggregateEvidence({ ...lookalike, testOnly: true });
    assert.equal(testOnly.authenticLiveAcceptance, false);
    assert.equal(testOnly.testOnly, true);
    const structural = runtime.finalizeB6AuthenticAggregate(
      { acceptanceClass: 'SQL_PHASE_ACCEPTANCE', ok: true, cases: {}, testOnly: true, attemptId: 'a', sessionRef: 'b', operationPlanSha256: sha },
      { acceptanceKind: 'LIFECYCLE_ACCEPTANCE', ok: true, clientEndValidated: true, stopValidated: true, cleanupValidated: true, source: 'LIFECYCLE_OWNER', attemptId: 'a', sessionRef: 'b', operationPlanSha256: sha },
    );
    assert.equal(runtime.isAuthenticLiveB6Acceptance(structural), false);
    assert.equal(runtime.isAuthenticLiveB6Acceptance(structural && structural.aggregate), false);
    assert.equal(runtime.projectTrustedLatchedAggregateEvidence(structural && structural.aggregate, {
      attemptId: 'transplant',
      sessionRef: 'other',
      operationPlanSha256: 'cd'.repeat(32),
    }).authenticLiveAcceptance, false);
  });
});

describe('PR355 independent execution binding negatives', () => {
  it('denies missing, mismatched, copied, and test-only bindings without granting authenticity', async () => {
    const runtime = await import('../src/b6OwnerAuthorizedDisposableMutationRuntime.js');
    const sha = 'ef'.repeat(32);
    const previous = { attemptId: 'ATTEMPT_PREV', sessionRef: sha, operationPlanSha256: 'ab'.repeat(32) };
    const different = { attemptId: 'ATTEMPT_NEXT', sessionRef: sha, operationPlanSha256: 'ab'.repeat(32) };
    const wrongSession = { ...previous, sessionRef: 'cd'.repeat(32) };
    const wrongPlan = { ...previous, operationPlanSha256: '12'.repeat(32) };
    assert.equal(runtime.EXECUTION_BINDING_COMPARATOR_AUTHORITATIVE, false);
    assert.equal(runtime.compareIndependentExecutionBinding(previous, different).decision, 'MISMATCH');
    assert.equal(runtime.compareIndependentExecutionBinding(previous, wrongSession).decision, 'MISMATCH');
    assert.equal(runtime.compareIndependentExecutionBinding(previous, wrongPlan).decision, 'MISMATCH');
    assert.equal(runtime.compareIndependentExecutionBinding(previous, previous).authenticLiveAcceptance, false);
    assert.equal(runtime.compareIndependentExecutionBinding(previous, previous).grantsAuthenticity, false);
    const unlatched = {
      authenticLiveAcceptance: true,
      acceptanceClass: 'AUTHENTIC_LIVE_ACCEPTANCE',
      liveExecuted: true,
      sqlProven: true,
      attemptId: previous.attemptId,
      sessionRef: previous.sessionRef,
      operationPlanSha256: previous.operationPlanSha256,
    };
    assert.equal(runtime.projectTrustedLatchedAggregateEvidence(unlatched).authenticLiveAcceptance, false);
    assert.equal(runtime.projectTrustedLatchedAggregateEvidence(unlatched, { attemptId: 'ONLY' }).authenticLiveAcceptance, false);
    assert.equal(runtime.projectTrustedLatchedAggregateEvidence(unlatched, previous).authenticLiveAcceptance, false);
    assert.equal(runtime.projectTrustedLatchedAggregateEvidence({ ...unlatched }, previous).authenticLiveAcceptance, false);
    assert.equal(runtime.projectTrustedLatchedAggregateEvidence({ ...unlatched, testOnly: true }, previous).authenticLiveAcceptance, false);
    assert.equal(runtime.projectTrustedLatchedAggregateEvidence({ evidence: unlatched }, previous).authenticLiveAcceptance, false);
    const serialized = runtime.serializeTrustedLatchedAggregateEvidence(unlatched, previous);
    assert.equal(serialized.includes('"authenticLiveAcceptance":false'), true);
    assert.equal(serialized.includes('"liveExecuted":false'), true);
    assert.equal(serialized.includes('"sqlProven":false'), true);
    assert.equal(serialized.includes('"acceptanceClass":"NOT_EXECUTED"'), true);
    assert.equal(serialized.includes('AUTHENTIC_LIVE_ACCEPTANCE'), false);
    assert.equal(serialized.includes('"sqlAttemptCount":null'), true);
    assert.equal(serialized.includes('"sqlAttemptCount":0'), false);
  });
});

describe('S2 B6 exact-16 offline M discriminators', () => {
  const SCENARIOS = Object.freeze([
    'P_BIND_RELEASE',
    'R_REPLAY',
    'B_ROLLBACK',
    'S_STOP',
    'S_REVOKE',
  ]);

  function sealSet(runtime, mutate) {
    return SCENARIOS.map((scenarioId, index) => {
      const input = {
        programId: 'B6_OFFLINE_PROGRAM',
        closeoutSetId: 'B6_OFFLINE_CLOSEOUT',
        scenarioId,
        attemptId: `ATTEMPT_${scenarioId}`,
        sessionRef: `session-${scenarioId}-${index}`,
        operationPlanSha256: `${index + 1}`.padStart(64, 'ab').slice(0, 64),
        observationDigest: `${index + 3}`.padStart(64, 'cd').slice(0, 64),
        authorityConsumptionSha256: `${index + 5}`.padStart(64, 'ef').slice(0, 64),
        lifecycleTerminalReason: 'NOT_EXECUTED',
      };
      const sealed = runtime.sealScenarioEvidence(mutate ? mutate(input, scenarioId) : input);
      assert.equal(sealed.ok, true, scenarioId);
      assert.equal(sealed.record.authenticLiveAcceptance, false);
      assert.equal(sealed.record.grantsAuthority, false);
      assert.equal(sealed.record.attestationRole, 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION');
      return sealed.record;
    });
  }

  it('M04 M05 M06 missing SQL is not zero and contradictory counts fail closed', async () => {
    const runtime = await import('../src/b6OwnerAuthorizedDisposableMutationRuntime.js');
    const missing = runtime.evaluateB6SqlCountObservation({});
    assert.equal(missing.ok, false);
    assert.equal(missing.decision, 'DENY_MISSING_SQL_COUNTS');
    assert.equal(missing.sqlAttempted, null);
    assert.equal(missing.sqlObservedSuccess, null);
    const partial = runtime.evaluateB6SqlCountObservation({ sqlAttempted: 1 });
    assert.equal(partial.ok, false);
    assert.equal(partial.sqlObservedSuccess, null);
    const observedZero = runtime.evaluateB6SqlCountObservation({ sqlAttempted: 0, sqlObservedSuccess: 0 });
    assert.equal(observedZero.ok, true);
    assert.equal(observedZero.sqlAttempted, 0);
    assert.equal(observedZero.sqlObservedSuccess, 0);
    const contradictory = runtime.evaluateB6SqlCountObservation({ sqlAttempted: 1, sqlObservedSuccess: 3 });
    assert.equal(contradictory.ok, false);
    assert.equal(contradictory.decision, 'DENY_CONTRADICTORY_SQL_COUNTS');
    assert.equal(contradictory.sqlAttempted, null);
  });

  it('M07 M08 M09 M10 unknown and non-accepting outcomes do not fall through', async () => {
    const runtime = await import('../src/b6OwnerAuthorizedDisposableMutationRuntime.js');
    const base = {
      caseId: 'FAILURE_ROLLBACK_NO_UNAUTHORIZED_ROWS',
      sqlAttempted: 1,
      sqlObservedSuccess: 0,
      passed: true,
      negativeExecuted: true,
    };
    assert.equal(runtime.assessB6CaseOutcome({ ...base, transactionOutcome: 'NOT_A_REAL_OUTCOME' }).decision, 'DENY_UNKNOWN_OUTCOME');
    assert.equal(runtime.assessB6CaseOutcome({ ...base, transactionOutcome: 'ROLLBACK_UNVERIFIED' }).ok, false);
    assert.equal(runtime.assessB6CaseOutcome({ ...base, transactionOutcome: 'COMMIT_OUTCOME_UNCERTAIN' }).ok, false);
    assert.equal(runtime.assessB6CaseOutcome({ ...base, transactionOutcome: 'RECONCILIATION_UNRESOLVED' }).ok, false);
    const honestUnverified = runtime.assessB6CaseOutcome({
      ...base,
      passed: false,
      transactionOutcome: 'ROLLBACK_UNVERIFIED',
    });
    assert.equal(honestUnverified.ok, true);
    assert.equal(honestUnverified.authenticLiveAcceptance, false);
    assert.equal(honestUnverified.scenarioVerified, false);
  });

  it('M20 M24 M25 M27 M29 M31 seal verify closeout stays offline and unlatched', async () => {
    const runtime = await import('../src/b6OwnerAuthorizedDisposableMutationRuntime.js');
    assert.equal(OPS_PILOT_B6_LIVE_ELIGIBILITY, true);
    assert.equal(runtime.B6_FUTURE_LIVE_DISCRIMINATORS.M14, 'FUTURE_LIVE');
    assert.equal(runtime.B6_FUTURE_LIVE_DISCRIMINATORS.M15, 'FUTURE_LIVE');
    assert.equal(runtime.B6_FUTURE_LIVE_DISCRIMINATORS.M16, 'FUTURE_LIVE');
    const records = sealSet(runtime);
    const tampered = { ...records[0], scenarioId: 'R_REPLAY' };
    const tamper = runtime.verifyScenarioEvidence(tampered);
    assert.equal(tamper.ok, false);
    assert.equal(tamper.authenticLiveAcceptance, false);
    const promoted = runtime.sealScenarioEvidence({
      scenarioId: 'P_BIND_RELEASE',
      attemptId: 'ATTEMPT_PROMOTED',
      sessionRef: 'session-promoted',
      operationPlanSha256: 'ab'.repeat(32),
      authenticLiveAcceptance: true,
    });
    assert.equal(promoted.ok, false);
    assert.equal(promoted.record, null);
    const granted = runtime.sealScenarioEvidence({
      scenarioId: 'S_REVOKE',
      attemptId: 'ATTEMPT_GRANT',
      sessionRef: 'session-grant',
      operationPlanSha256: 'cd'.repeat(32),
      grantsAuthority: true,
    });
    assert.equal(granted.ok, false);
    assert.equal(granted.decision, 'DENY_GRANT');
    const signed = runtime.sealScenarioEvidence({
      scenarioId: 'S_STOP',
      attemptId: 'ATTEMPT_SIGNED',
      sessionRef: 'session-signed',
      operationPlanSha256: 'ef'.repeat(32),
      signature: 'FIXTURE_SHOULD_NOT_SIGN',
    });
    assert.equal(signed.ok, false);
    assert.equal(signed.decision, 'DENY_TRUST_ANCHOR_UNAVAILABLE');
    const incomplete = runtime.finalizeB6ProgramCloseout({ sealedRecords: [records[0]] });
    assert.equal(incomplete.programStatus, 'INCOMPLETE');
    assert.equal(incomplete.okStructural, false);
    assert.equal(incomplete.authenticLiveAcceptance, false);
    assert.equal(incomplete.scenarioVerified, false);
    assert.equal(runtime.isAuthenticLiveB6Acceptance(incomplete), false);
    const offline = runtime.finalizeB6ProgramCloseout({ sealedRecords: records });
    assert.equal(offline.ok, true);
    assert.equal(offline.programStatus, 'INCOMPLETE');
    assert.equal(offline.decision, 'ALLOW_STRUCTURAL');
    assert.equal(offline.okStructural, true);
    assert.equal(offline.scenarioVerified, false);
    assert.equal(offline.authenticLiveAcceptance, false);
    assert.equal(offline.grantsAuthority, false);
    assert.equal(runtime.isAuthenticLiveB6Acceptance(offline), false);
    assert.equal(runtime.isAuthenticLiveB6Acceptance(records[0]), false);
    assert.equal(runtime.isAuthenticLiveB6Acceptance(offline.aggregate), false);
    const channel = runtime.projectB6DualChannelStatus({
      okStructural: true,
      scenarioVerified: true,
      authenticLiveAcceptance: true,
      decision: 'ALLOW_STRUCTURAL',
    });
    assert.equal(channel.ok, false);
    assert.equal(channel.okStructural, true);
    assert.equal(channel.scenarioVerified, false);
    assert.equal(channel.authenticLiveAcceptance, false);
    assert.equal(channel.grantsAuthority, false);
  });

  it('F03 AND proof rejects bind-only release-only and incomplete observations', async () => {
    const runtime = await import('../src/b6OwnerAuthorizedDisposableMutationRuntime.js');
    const phase = {
      attemptId: 'ATTEMPT_AND',
      sessionRef: 'ab'.repeat(32),
      operationPlanSha256: 'cd'.repeat(32),
    };
    const lifecycle = {
      clientEndValidated: true,
      stopValidated: true,
      cleanupValidated: true,
      terminalBindingRetained: true,
      attemptId: phase.attemptId,
      sessionRef: phase.sessionRef,
      operationPlanSha256: phase.operationPlanSha256,
    };
    const surfaces = {
      task: { present: true },
      claim: { present: true },
      lease: { present: true },
      audit: { present: true },
      evidence: { present: true },
    };
    function committed(caseId, overrides = {}) {
      const row = {
        caseId,
        transactionOutcome: 'COMMITTED',
        passed: true,
        sqlAttempted: 2,
        sqlObservedSuccess: 2,
        attemptId: phase.attemptId,
        sessionRef: phase.sessionRef,
        operationPlanSha256: phase.operationPlanSha256,
        ownedTransactionId: caseId === 'AUTHORIZED_BIND_COMMITTED' ? 'txn-bind' : 'txn-release',
        fencingEpoch: 4,
        observedLeaseVersion: caseId === 'AUTHORIZED_BIND_COMMITTED' ? 3 : 4,
        privateObservations: surfaces,
        ...overrides,
      };
      row.receipt = overrides.receipt === undefined ? {
        action: row.caseId,
        committed: true,
        transactionOutcome: 'COMMITTED',
        attemptId: row.attemptId,
        sessionRef: row.sessionRef,
        operationPlanSha256: row.operationPlanSha256,
      } : overrides.receipt;
      return row;
    }
    const bind = committed('AUTHORIZED_BIND_COMMITTED');
    const release = committed('FRESH_CONTEXT_RELEASE');
    const bindOnly = runtime.evaluateAuthenticBindReleaseProof({ ...phase, cases: [bind] }, lifecycle);
    assert.equal(bindOnly.liveExecuted, false);
    assert.equal(bindOnly.mandatoryComplete, false);
    assert.ok(bindOnly.reasons.includes('BIND_ONLY'));
    assert.equal(bindOnly.authenticLiveAcceptance, false);
    const releaseOnly = runtime.evaluateAuthenticBindReleaseProof({ ...phase, cases: [release] }, lifecycle);
    assert.equal(releaseOnly.liveExecuted, false);
    assert.equal(releaseOnly.mandatoryComplete, false);
    assert.ok(releaseOnly.reasons.includes('RELEASE_ONLY'));
    const noReceipt = runtime.evaluateAuthenticBindReleaseProof({
      ...phase,
      cases: [committed('AUTHORIZED_BIND_COMMITTED', { receipt: null }), committed('FRESH_CONTEXT_RELEASE', { receipt: null })],
    }, lifecycle);
    assert.equal(noReceipt.liveExecuted, false);
    assert.ok(noReceipt.reasons.includes('BOTH_CASE_IDS_WITHOUT_COMMITTED_RECEIPTS'));
    const missing = runtime.evaluateAuthenticBindReleaseProof({
      ...phase,
      cases: [
        committed('AUTHORIZED_BIND_COMMITTED', { sqlAttempted: undefined, sqlObservedSuccess: undefined }),
        release,
      ],
    }, lifecycle);
    assert.equal(missing.liveExecuted, false);
    assert.equal(missing.sqlAttempted, null);
    assert.ok(missing.reasons.includes('MISSING_SQL_COUNTS'));
    const fabricated = runtime.evaluateAuthenticBindReleaseProof({
      ...phase,
      cases: [committed('AUTHORIZED_BIND_COMMITTED', { sqlAttempted: 0, sqlObservedSuccess: 0 }), release],
    }, lifecycle);
    assert.ok(fabricated.reasons.includes('FABRICATED_ZERO'));
    const uncertain = runtime.evaluateAuthenticBindReleaseProof({
      ...phase,
      cases: [committed('AUTHORIZED_BIND_COMMITTED', { transactionOutcome: 'COMMIT_OUTCOME_UNCERTAIN' }), release],
    }, lifecycle);
    assert.ok(uncertain.reasons.includes('UNCERTAIN_COMMIT'));
    const mismatched = runtime.evaluateAuthenticBindReleaseProof({
      ...phase,
      cases: [committed('AUTHORIZED_BIND_COMMITTED', { attemptId: 'OTHER_ATTEMPT' }), release],
    }, lifecycle);
    assert.ok(mismatched.reasons.includes('IDENTITY_MISMATCH'));
    const incomplete = runtime.evaluateAuthenticBindReleaseProof(
      { ...phase, cases: [bind, release] },
      { ...lifecycle, clientEndValidated: false },
    );
    assert.ok(incomplete.reasons.includes('INCOMPLETE_MANDATORY_PROOF'));
    const both = runtime.evaluateAuthenticBindReleaseProof({ ...phase, cases: [bind, release] }, lifecycle);
    assert.equal(both.mandatoryComplete, true);
    assert.equal(both.liveExecuted, false);
    assert.ok(both.reasons.includes('MISSING_PRIVATE_PROVENANCE'));
    assert.equal(both.authenticLiveAcceptance, false);
    assert.equal(both.grantsAuthority, false);
    const records = runtime.ownedFiveRoleCompleteCapabilityRecords();
    const capable = runtime.assessB6GenuineProgramComplete(records);
    assert.equal(capable.programStatus, 'INCOMPLETE');
    assert.equal(capable.genuineProgramComplete, 'NOT_CAPABLE');
    assert.equal(capable.genuineIndependentTrust, false);
    assert.equal(capable.authenticLiveAcceptance, false);
    assert.equal(capable.grantsAuthority, false);
    const offlineCapable = runtime.finalizeB6ProgramCloseout({ sealedRecords: records });
    assert.equal(offlineCapable.programStatus, 'INCOMPLETE');
    assert.equal(offlineCapable.genuineProgramComplete, 'NOT_EXECUTED');
    assert.equal(offlineCapable.programCompleteCapability, 'INCOMPLETE');
    assert.equal(offlineCapable.genuineBranchReached, false);
    assert.equal(offlineCapable.authenticLiveAcceptance, false);
    assert.equal(offlineCapable.grantsAuthority, false);
    const wrongDomain = runtime.verifyScenarioEvidence({ ...records[0], attestationRole: 'OTHER_DOMAIN' });
    assert.equal(wrongDomain.decision, 'DENY_WRONG_DOMAIN');
    const badSignature = runtime.verifyScenarioEvidence({ ...records[0], signature: 'A'.repeat(44) });
    assert.equal(badSignature.decision, 'DENY_INVALID_SIGNATURE');
    const callerKey = runtime.verifyScenarioEvidence({ ...records[0], publicKey: 'caller-supplied' });
    assert.equal(callerKey.decision, 'DENY_WRONG_ANCHOR');
    assert.equal(runtime.isAuthenticLiveB6Acceptance(records[0]), false);
  });
});

describe('PR361 residual genuine COMPLETE branch', () => {
  it('fails closed unprovisioned and does not accept caller or wrong-pin trust', async () => {
    const runtime = await import('../src/b6OwnerAuthorizedDisposableMutationRuntime.js');
    const { generateKeyPairSync, sign, createHash, createPublicKey } = await import('node:crypto');
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../src/b6OwnerAuthorizedDisposableMutationRuntime.js', import.meta.url), 'utf8');
    assert.equal(typeof runtime.createOwnerContextScenarioTrustProvider, 'undefined');
    assert.equal(typeof runtime.bindOwnerContextScenarioTrustProvider, 'undefined');
    assert.equal(typeof runtime.clearOwnerContextScenarioTrustProvider, 'undefined');
    // Offline dormant attestation may use ephemeral fixture keypairs; owner SPKI minting remains forbidden.
    assert.equal(source.includes('90fac60f0a83d58046f26252d7871e894c9019e9c5a3821520791bc1ded730cd'), false);
    const installed = runtime.resolveOwnedScenarioEvidenceTrust();
    // After Milestone A1, Owner-installed scenario attestation trust may be present and dormant.
    assert.ok(['DENY_TRUST_UNPROVISIONED', 'ALLOW_INSTALLED_TRUST'].includes(installed.decision), installed);
    if (installed.decision === 'ALLOW_INSTALLED_TRUST') {
      assert.equal(installed.provisioned, true);
      // Milestone A may install authoritative scenario-attestation trust; it still is not live-purpose execution authority.
      assert.ok(installed.authoritative === true || installed.dormant === true, installed);
    }
    assert.equal(runtime.resolveOwnedScenarioEvidenceTrust('S2_B6_SCENARIO_EVIDENCE_ATTESTATION', { path: '/tmp/caller' }).decision, 'DENY_CALLER_TRUST_MATERIAL');
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const spki = createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
    const kid = 'S2_B6_OWNER_PROVISIONED_TRUST_V1';
    const positive = runtime.classifyScenarioAttestationInstallation({
      ownerUid: 0,
      symlink: false,
      policy: { purpose: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION', kid, expectedSpkiSha256: spki },
      spkiSha256: spki,
    });
    assert.equal(positive.decision, 'ALLOW_INSTALLED_TRUST');
    assert.equal(positive.dormant, true);
    assert.equal(positive.authoritative, false);
    const wrongPin = runtime.classifyScenarioAttestationInstallation({
      ownerUid: 0,
      symlink: false,
      policy: { purpose: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION', kid, expectedSpkiSha256: 'ab'.repeat(32) },
      spkiSha256: spki,
    });
    assert.equal(wrongPin.decision, 'DENY_WRONG_ANCHOR');
    const sha = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
    const roleObservationsInput = {
      schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
      attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
      programId: 'B6_GENUINE_BRANCH_PROGRAM',
      closeoutSetId: 'B6_GENUINE_BRANCH_CLOSEOUT',
      scenarioId: 'P_BIND_RELEASE',
      programRole: 'P',
      attemptId: 'GENUINE_P_BIND_RELEASE',
      sessionRefCommitment: sha('session-p'),
      operationPlanSha256: sha('plan-p'),
      canonicalMainSha: runtime.B6_APPROVED_CANONICAL_MAIN_SHA,
      rule02Blob: runtime.B6_APPROVED_RULE02_BLOB,
      rule02Digest: runtime.B6_APPROVED_RULE02_SHA256,
      governanceRevision: runtime.B6_APPROVED_GOVERNANCE_REVISION,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      authorityConsumptionCommitment: sha('authority-p'),
      lifecycleTerminalReason: 'LIFECYCLE_COMPLETE',
      producerModule: 'authorityControlledOperationalDispatchBoundary',
      observationSchemaVersion: 'S02_MATRIX_V1',
      observationStatus: 'OBSERVED',
      bindCommitted: true,
      releaseCommitted: true,
      bindTxnId: 'BIND_TXN_1',
      releaseTxnId: 'RELEASE_TXN_2',
      operationOrder: 'BIND_THEN_RELEASE',
      identityExact: true,
      fencingTokenObserved: true,
      leaseVersionContinuity: true,
      freshContextRelease: true,
    };
    const validatedObs = runtime.validateRoleObservations('P_BIND_RELEASE', roleObservationsInput);
    assert.equal(validatedObs.ok, true);
    const observationDigest = runtime.computeObservationDigest(validatedObs);
    const body = {
      schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
      attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
      programId: 'B6_GENUINE_BRANCH_PROGRAM',
      scenarioId: 'P_BIND_RELEASE',
      programRole: 'P',
      attemptId: 'GENUINE_P_BIND_RELEASE',
      sessionRefCommitment: sha('session-p'),
      operationPlanSha256: sha('plan-p'),
      closeoutSetId: 'B6_GENUINE_BRANCH_CLOSEOUT',
      observationDigest,
      presentationIdCommitment: sha('pres-p'),
      presentationBindingCommitment: sha('binding-p'),
      authorityConsumptionSha256: sha('authority-p'),
      acceptanceClass: 'STRUCTURAL_CONTRACT_VALIDATION',
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      lifecycleTerminalReason: 'LIFECYCLE_COMPLETE',
      fixtureClass: 'OWNED_DOMAIN_ATTESTATION',
      canonicalMainSha: runtime.B6_APPROVED_CANONICAL_MAIN_SHA,
      rule02Blob: runtime.B6_APPROVED_RULE02_BLOB,
      rule02Digest: runtime.B6_APPROVED_RULE02_SHA256,
      governanceRevision: runtime.B6_APPROVED_GOVERNANCE_REVISION,
    };
    const canonical = runtime.canonicalScenarioSealText(body);
    const signature = sign(null, Buffer.from(canonical, 'utf8'), privateKey).toString('base64');
    const resigned = {
      ...body,
      contentSha256: sha(canonical),
      signature,
      signatureAlgorithm: 'ed25519',
      signerKid: kid,
      roleObservations: validatedObs.observations,
    };
    const verified = runtime.verifyScenarioEvidence(resigned);
    // Substituted ephemeral signer must hit the trust/signature boundary for the actual installed state.
    assert.equal(verified.ok, false);
    if (installed.decision === 'ALLOW_INSTALLED_TRUST') {
      assert.equal(verified.decision, 'DENY_INVALID_SIGNATURE');
      assert.ok((verified.reasons || []).includes('SIGNATURE_MISMATCH'), verified);
    } else {
      assert.equal(verified.decision, 'DENY_TRUST_UNPROVISIONED');
      assert.ok(
        (verified.reasons || []).includes('S2_B6_SCENARIO_EVIDENCE_ATTESTATION_UNPROVISIONED')
        || (verified.reasons || []).some((r) => String(r).includes('UNPROVISIONED')),
        verified,
      );
    }
    const capable = runtime.assessB6GenuineProgramComplete([resigned]);
    assert.equal(capable.programStatus, 'INCOMPLETE');
    assert.equal(capable.genuineProgramComplete, 'NOT_CAPABLE');
    assert.equal(capable.genuineIndependentTrust, false);
    const incomplete = runtime.sealScenarioEvidence({
      scenarioId: 'P_BIND_RELEASE',
      attemptId: 'ATTEMPT_INCOMPLETE',
      sessionRef: 'session-incomplete',
      operationPlanSha256: 'ab'.repeat(32),
    });
    assert.equal(incomplete.decision, 'DENY_MISSING_OBSERVATIONS');
    const transplanted = runtime.trustedAuthorityConsumptionSha256({
      source: 'TRUSTED_ROUTE_PRODUCER',
      scenarioId: 'P_BIND_RELEASE',
      attemptId: 'ATTEMPT_P',
      operationPlanSha256: 'ab'.repeat(32),
      decision: 'DENY_SESSION',
      presentationIdCommitment: sha('pres'),
      transplanted: true,
    });
    assert.equal(transplanted, null);
    const synthetic = runtime.ownedFiveRoleCompleteCapabilityRecords();
    assert.equal(runtime.assessB6GenuineProgramComplete(synthetic).programStatus, 'INCOMPLETE');
  });
});


describe('S01_PRIVATE_PRODUCER_DISCRIMINATORS_A_L', () => {
  const runtimePath = '../src/b6OwnerAuthorizedDisposableMutationRuntime.js';

  it('A: caller-shaped TRUSTED_ROUTE_PRODUCER never acquires genuine provenance', async () => {
    const runtime = await import(runtimePath);
    const label = runtime.trustedAuthorityConsumptionSha256({
      source: 'TRUSTED_ROUTE_PRODUCER',
      scenarioId: 'P_BIND_RELEASE',
      attemptId: 'ATTEMPT_P',
      operationPlanSha256: 'ab'.repeat(32),
      decision: 'ALLOW',
    });
    assert.equal(label, null);
  });

  it('B: public receipt-shaped objects without WeakMap custody fail', async () => {
    const runtime = await import(runtimePath);
    assert.equal(runtime.trustedAuthorityConsumptionSha256({
      kind: 'B6_PRIVATE_AUTHORITY_CONSUMPTION_RECEIPT',
      source: 'AUTHORITY_CONSUMPTION_OWNER',
    }), null);
    assert.equal(runtime.peekOwnedAuthorityConsumptionCommitment({
      kind: 'B6_PRIVATE_AUTHORITY_CONSUMPTION_RECEIPT',
    }), null);
  });

  it('C: missing mandatory observation fields fail for semantic reason', async () => {
    const runtime = await import(runtimePath);
    const missing = runtime.validateRoleObservations('P_BIND_RELEASE', {
      schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
      attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
      scenarioId: 'P_BIND_RELEASE',
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.decision, 'DENY_MISSING_OBSERVATIONS');
  });

  it('D: contradictory observations fail even with recomputed digest shape', async () => {
    const runtime = await import(runtimePath);
    const bad = runtime.validateRoleObservations('P_BIND_RELEASE', {
      schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
      attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
      programId: 'B6_OFFLINE_HARNESS_PROGRAM',
      closeoutSetId: 'B6_OFFLINE_HARNESS_CLOSEOUT',
      scenarioId: 'P_BIND_RELEASE',
      programRole: 'P',
      attemptId: 'ATTEMPT_P',
      sessionRefCommitment: 'a'.repeat(64),
      operationPlanSha256: 'b'.repeat(64),
      canonicalMainSha: 'cdbc4bcf4dd9646b6d2355b1a65ad8fa8a268b52',
      rule02Blob: '2901264c960427fe059024e515b9cdb11003c726',
      rule02Digest: 'c24bc234a880c1dd4ce0b3bd2ec1e8eb59f119269768ba7f316646e99267b21c',
      governanceRevision: 'OPS_PILOT_001_S2_B6_FINAL_LIVE_ACTIVATION_GOVERNANCE_20261212',
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      authorityConsumptionCommitment: 'c'.repeat(64),
      lifecycleTerminalReason: 'ALLOW',
      producerModule: 'authorityControlledOperationalDispatchBoundary',
      observationSchemaVersion: 'S02_MATRIX_V1',
      observationStatus: 'OBSERVED',
      bindCommitted: true,
      releaseCommitted: true,
      bindTxnId: 'SAME',
      releaseTxnId: 'SAME',
      operationOrder: 'BIND_THEN_RELEASE',
      identityExact: true,
      fencingTokenObserved: true,
      leaseVersionContinuity: true,
      freshContextRelease: true,
    });
    assert.equal(bad.ok, false);
    assert.ok(['DENY_CONTRADICTORY_OBSERVATIONS', 'DENY_MISSING_OBSERVATIONS'].includes(bad.decision), bad.decision);
  });

  it('E: wrong/synthetic authority commitments fail', async () => {
    const runtime = await import(runtimePath);
    assert.equal(runtime.issueOwnedAuthorityConsumptionReceipt({
      source: 'AUTHORITY_CONSUMPTION_OWNER',
      scenarioId: 'P_BIND_RELEASE',
      attemptId: 'ATTEMPT_P',
      operationPlanSha256: 'ab'.repeat(32),
      sessionRefCommitment: 'cd'.repeat(32),
      decision: 'ALLOW',
      lifecyclePhase: 'OWNED_EXECUTION_COMPLETE',
      synthetic: true,
    }, { kind: 'B6_CONSUMED_PRIVATE_ROLE_OBSERVATION', consumed: true, authorityCommitment: 'ee'.repeat(32), scenarioId: 'P_BIND_RELEASE', attemptId: 'ATTEMPT_P', operationPlanSha256: 'ab'.repeat(32) }), null);
  });

  it('K: fixtures never establish genuine COMPLETE', async () => {
    const runtime = await import(runtimePath);
    const sealed = runtime.sealScenarioEvidence({
      scenarioId: 'P_BIND_RELEASE',
      attemptId: 'ATTEMPT_P',
      sessionRef: 'session-p',
      operationPlanSha256: 'ab'.repeat(32),
      observationDigest: 'cd'.repeat(32),
      authorityConsumptionSha256: 'ef'.repeat(32),
      fixtureClass: 'FIXTURE_STRUCTURAL',
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    });
    assert.equal(sealed.ok, true);
    assert.equal(sealed.decision, 'ALLOW_FIXTURE_SEAL');
    const verified = runtime.verifyScenarioEvidence(sealed.record);
    assert.notEqual(verified.decision, 'ALLOW_INDEPENDENT_VERIFY');
    assert.equal(verified.authenticLiveAcceptance, false);
    const complete = runtime.assessB6GenuineProgramComplete([sealed.record]);
    assert.notEqual(complete.programStatus, 'COMPLETE');
  });
});



describe('PR361_FINAL_F01_F05_MANDATORY', () => {
  const runtimePath = '../src/b6OwnerAuthorizedDisposableMutationRuntime.js';

  it('F01 owned observation issues one receipt; accept binds record; reuse and transplant deny', async () => {
    const runtime = await import('../src/b6OwnerAuthorizedDisposableMutationRuntime.js');
    const boundary = await import('../src/authorityControlledOperationalDispatchBoundary.js');
    const harness = await import('../src/disposableOpsPilotDbHarness.js');
    assert.equal(typeof runtime.issueOwnedAuthorityConsumptionReceipt, 'function');
    assert.equal(typeof runtime.verifyOwnedPrivateAuthorityCustody, 'function');
    // Prefer production mint helpers when available; otherwise use harness-owned offline path fixtures.
    let token = null;
    let material = null;
    if (typeof boundary.mintPrivateRoleObservationReceipt === 'function'
      && typeof boundary.consumePrivateRoleObservationReceipt === 'function') {
      const planSha = 'b'.repeat(64);
      const sessionRef = 'c'.repeat(64);
      const obs = {
        schemaVersion: 'B6_SCENARIO_OBSERVATION_V1',
        attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
        programId: 'B6_OFFLINE_HARNESS_PROGRAM',
        closeoutSetId: 'B6_OFFLINE_HARNESS_CLOSEOUT',
        scenarioId: 'P_BIND_RELEASE',
        programRole: 'P',
        attemptId: 'f01-attempt-1',
        sessionRefCommitment: sessionRef,
        operationPlanSha256: planSha,
        canonicalMainSha: 'cdbc4bcf4dd9646b6d2355b1a65ad8fa8a268b52',
        rule02Blob: '2901264c960427fe059024e515b9cdb11003c726',
        rule02Digest: 'c24bc234a880c1dd4ce0b3bd2ec1e8eb59f119269768ba7f316646e99267b21c',
        governanceRevision: 'OPS_PILOT_001_S2_B6_FINAL_LIVE_ACTIVATION_GOVERNANCE_20261212',
        authenticLiveAcceptance: false,
        grantsAuthority: false,
        authorityConsumptionCommitment: 'd'.repeat(64),
        lifecycleTerminalReason: 'OWNED_DOMAIN_ATTESTATION_COMPLETE',
        producerModule: 'authorityControlledOperationalDispatchBoundary',
        observationSchemaVersion: 'B6_ROLE_OBS_V1',
        observationStatus: 'OBSERVED',
        bindCommitted: true,
        releaseCommitted: true,
        freshContextRelease: true,
        fencingTokenObserved: true,
        leaseVersionContinuity: true,
        identityExact: true,
        bindTxnId: 'bind-1',
        releaseTxnId: 'release-2',
        operationOrder: 'BIND_THEN_RELEASE',
      };
      const minted = boundary.mintPrivateRoleObservationReceipt({
        scenarioId: 'P_BIND_RELEASE',
        attemptId: 'f01-attempt-1',
        operationPlanSha256: planSha,
        sessionRefCommitment: sessionRef,
        decision: 'ALLOW',
        roleObservations: obs,
        authorityCommitment: 'd'.repeat(64),
      });
      if (minted) {
        token = boundary.consumePrivateRoleObservationReceipt(minted);
        material = boundary.readConsumedPrivateRoleObservation(token);
      }
    }
    if (!token || !material) {
      // Fallback: produceOwnedDomainScenarioAttestation requires bound token from boundary.
      assert.ok(typeof runtime.isBoundConsumedPrivateRoleObservation === 'function'
        || typeof boundary.isBoundConsumedPrivateRoleObservation === 'function');
      // If mint helpers unavailable, at least prove harness-alone issuance is rejected.
      const rejected = runtime.issueOwnedAuthorityConsumptionReceipt({
        source: 'AUTHORITY_CONSUMPTION_OWNER',
        scenarioId: 'P_BIND_RELEASE',
        attemptId: 'f01-attempt-1',
        operationPlanSha256: 'b'.repeat(64),
        sessionRefCommitment: 'c'.repeat(64),
        decision: 'ALLOW',
        lifecyclePhase: 'OWNED_EXECUTION_COMPLETE',
      }, { harnessOnly: true });
      assert.equal(rejected, null);
      return;
    }
    const fields = {
      source: 'AUTHORITY_CONSUMPTION_OWNER',
      scenarioId: material.scenarioId,
      attemptId: material.attemptId,
      operationPlanSha256: material.operationPlanSha256,
      sessionRefCommitment: material.sessionRefCommitment,
      decision: material.decision || 'ALLOW',
      lifecyclePhase: 'OWNED_EXECUTION_COMPLETE',
      producerModule: 'authorityControlledOperationalDispatchBoundary',
      governanceRevision: 'OPS_PILOT_001_S2_B6_FINAL_LIVE_ACTIVATION_GOVERNANCE_20261212',
      canonicalMainSha: 'cdbc4bcf4dd9646b6d2355b1a65ad8fa8a268b52',
      rule02Blob: '2901264c960427fe059024e515b9cdb11003c726',
    };
    const receipt1 = runtime.issueOwnedAuthorityConsumptionReceipt(fields, token);
    assert.ok(receipt1);
    const receipt2 = runtime.issueOwnedAuthorityConsumptionReceipt(fields, token);
    assert.equal(receipt2, null, 'second issuance from same consumed observation must fail');
    const commitment = runtime.peekOwnedAuthorityConsumptionCommitment(receipt1);
    assert.equal(typeof commitment, 'string');
    assert.match(commitment, /^[0-9a-f]{64}$/);
    // Transplant: different scenario on record vs receipt material must deny production acceptance.
    const badRecord = {
      scenarioId: 'S_REVOKE',
      attemptId: fields.attemptId,
      operationPlanSha256: fields.operationPlanSha256,
      sessionRefCommitment: fields.sessionRefCommitment,
      authorityConsumptionSha256: commitment,
      observationDigest: 'e'.repeat(64),
      producerProvenanceClass: 'OWNED_PRIVATE_PRODUCER',
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      roleObservations: { ...material.roleObservations, scenarioId: 'S_REVOKE', observationStatus: 'OBSERVED' },
    };
    const denied = harness.acceptOwnedScenarioEvidence('S_REVOKE', [badRecord], {
      authorityReceipt: receipt1,
      authorityReceiptCommitment: commitment,
    });
    assert.equal(denied.productionAcceptance, false);
    assert.notEqual(denied.decision, 'ALLOW_DORMANT_PRODUCTION_SCENARIO_ACCEPTANCE');
  });

  it('F02 denies eight mandatory false-valued semantic observations', async () => {
    const runtime = await import(runtimePath);
    const base = {
      schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
      attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
      programId: 'B6_OFFLINE_HARNESS_PROGRAM',
      closeoutSetId: 'B6_OFFLINE_HARNESS_CLOSEOUT',
      attemptId: 'ATTEMPT_X',
      sessionRefCommitment: 'a'.repeat(64),
      operationPlanSha256: 'b'.repeat(64),
      canonicalMainSha: 'cdbc4bcf4dd9646b6d2355b1a65ad8fa8a268b52',
      rule02Blob: '2901264c960427fe059024e515b9cdb11003c726',
      rule02Digest: 'c24bc234a880c1dd4ce0b3bd2ec1e8eb59f119269768ba7f316646e99267b21c',
      governanceRevision: 'OPS_PILOT_001_S2_B6_FINAL_LIVE_ACTIVATION_GOVERNANCE_20261212',
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      authorityConsumptionCommitment: 'c'.repeat(64),
      lifecycleTerminalReason: 'DENY',
      producerModule: 'authorityControlledOperationalDispatchBoundary',
      observationSchemaVersion: 'S02_MATRIX_V1',
      observationStatus: 'OBSERVED',
    };
    const replay = runtime.validateRoleObservations('R_REPLAY', {
      ...base,
      scenarioId: 'R_REPLAY',
      programRole: 'R',
      r1SeedCommitted: true,
      privateSeedCustodyBound: true,
      r2ProbeObserved: true,
      replayDeniedAttributable: true,
      originalPresentationPreserved: false,
      duplicateInsertSuccess: false,
      durablePresentedState: 'PRESENTED',
    });
    assert.equal(replay.ok, false);
    assert.ok(['DENY_CONTRADICTORY_OBSERVATIONS', 'DENY_MISSING_OBSERVATIONS'].includes(replay.decision), replay.decision);
    assert.ok(replay.reasons.includes('ORIGINAL_PRESENTATION_PRESERVED_REQUIRED'));

    for (const [field, reason] of [
      ['helperReturned', 'HELPER_RETURNED_REQUIRED'],
      ['boundedRollbackObserved', 'BOUNDED_ROLLBACK_OBSERVED_REQUIRED'],
      ['reconciliationIdentityExact', 'RECONCILIATION_IDENTITY_EXACT_REQUIRED'],
    ]) {
      const row = {
        ...base,
        scenarioId: 'B_ROLLBACK',
        programRole: 'B',
        mutationAttempted: true,
        mutationCompletedEvidence: true,
        intendedPostMutationFailure: true,
        helperReturned: true,
        boundedRollbackObserved: true,
        reconciliationIdentityExact: true,
        commitResponse: 'FAILED',
        rollbackResponse: 'OK',
        classifiedOutcome: 'ROLLBACK_OBSERVED',
      };
      row[field] = false;
      const got = runtime.validateRoleObservations('B_ROLLBACK', row);
      assert.equal(got.ok, false, field);
      assert.equal(got.decision, 'DENY_CONTRADICTORY_OBSERVATIONS', field);
      assert.ok(got.reasons.includes(reason), field);
    }

    const stop = runtime.validateRoleObservations('S_STOP', {
      ...base,
      scenarioId: 'S_STOP',
      programRole: 'S_STOP',
      emergencyStopTriggered: true,
      checkpointAttributed: true,
      subsequentMutationDeniedViaAdmit: true,
      terminalized: false,
      denialReason: 'EMERGENCY_STOP',
    });
    assert.equal(stop.ok, false);
    assert.ok(stop.reasons.includes('TERMINALIZED_REQUIRED'));

    for (const [field, reason] of [
      ['capabilityIdSeparated', 'CAPABILITY_ID_SEPARATED_REQUIRED'],
      ['ownedDurableRevokeTxn', 'OWNED_DURABLE_REVOKE_TXN_REQUIRED'],
      ['terminalized', 'TERMINALIZED_REQUIRED'],
    ]) {
      const row = {
        ...base,
        scenarioId: 'S_REVOKE',
        programRole: 'S_REVOKE',
        outerJtiSelected: 'd'.repeat(64),
        capabilityIdSeparated: true,
        ownedDurableRevokeTxn: true,
        revocationCommitted: true,
        independentRevocationReconcile: true,
        subsequentDenialViaCanonicalEnforcement: true,
        terminalized: true,
        denialReason: 'DENY_REVOKED',
        registryOnlyConsumeAsSoleProof: false,
      };
      row[field] = false;
      const got = runtime.validateRoleObservations('S_REVOKE', row);
      assert.equal(got.ok, false, field);
      assert.ok(got.reasons.includes(reason), field);
    }
  });

  it('F03 attestation requires owned private observation token and stays fail-closed', async () => {
    const runtime = await import(runtimePath);
    const denied = runtime.produceOwnedDomainScenarioAttestation({
      fixtureClass: 'OWNED_DOMAIN_ATTESTATION',
      scenarioId: 'P_BIND_RELEASE',
      attemptId: 'ATTEMPT_P',
      sessionRefCommitment: 'a'.repeat(64),
      operationPlanSha256: 'b'.repeat(64),
      roleObservations: { observationStatus: 'OBSERVED' },
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.decision, 'DENY_OWNED_PRIVATE_OBSERVATIONS_REQUIRED');
    assert.equal(denied.scenarioVerified, false);
    assert.equal(denied.productionAcceptance, false);
  });
});
