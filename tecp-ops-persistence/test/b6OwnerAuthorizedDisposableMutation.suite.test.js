/**
 * S2 B6 suite consumer. Production APIs live in the runtime module.
 * This file keeps the suite-path auth identity and registers node:test only when loaded as a test.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { OPS_PILOT_B6_LIVE_ELIGIBILITY } from '../src/disposableOpsPilotDbHarness.js';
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
  latchStructuralBudgetPhases,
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
    assert.equal(OPS_PILOT_B6_LIVE_ELIGIBILITY, false);
  });

});

export { assertB6R8OfflineDiscriminators } from '../src/b6OwnerAuthorizedDisposableMutationRuntime.js';
