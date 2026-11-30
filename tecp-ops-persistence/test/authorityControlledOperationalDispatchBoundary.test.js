import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  B6_ACCEPTANCE_STRUCTURAL,
  B6_COMMIT_OUTCOMES,
  B6_GENUINE_COMPOSITION_STEPS,
  bindTaskClaimLeaseWithAudit,
  classifyB6CommitOutcome,
  classifyB6IdentityReconciliation,
  createTestOnlyB6DispatchDouble,
  enforceFinalPreCommitCheckpoint,
  getAuthorityControlledBoundaryContract,
  isTestOnlyB6DispatchDouble,
  releaseTaskClaimLeaseWithAudit,
} from '../src/authorityControlledOperationalDispatchBoundary.js';
import {
  createNonAuthenticB6SessionSeam,
  isB6SessionInFlight,
  isLiveB6AuthorizedLabSession,
  triggerB6SessionEmergencyStop,
} from '../src/b6AuthorizedLabSession.js';
import { validateB6OperationPlan } from '../src/b6OperationPlan.js';

function plan() {
  return validateB6OperationPlan({
    schemaVersion: 'B6_OPERATION_PLAN_V1',
    repositoryId: 'sepehrraeisi/TitanGold',
    canonicalMainSha: '57422305a7db3b035131bf3541704bad92840e57',
    governanceRevision: 'OPS_PILOT_001_S2_B6_R2_EXACT_THIRTEEN_FILE_GOVERNANCE_20261129',
    rule02Blob: '14af10516cf0eefd924a9c8d9ce917b88caf1afb',
    rule02Digest: '54fa5171fe88c1501fe7fb15184cf75d77668676cb3f8558217e4c6693300692',
    suitePath: 'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js',
    venue: 'SIMIN_HYPERV_UBUNTU_VM_TITANGOLD_S2_LAB_ONLY',
    attemptId: 'b6-boundary-001',
    syntheticLabPrincipalId: 'p1',
    taskScope: ['t1'],
    resourceScope: ['r1'],
    permittedOperations: ['BIND_TASK_CLAIM_LEASE_WITH_AUDIT', 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT'],
    maxOperationCount: 4,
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
  });
}

const request = { principalId: 'p1', taskId: 't1', resourceId: 'r1' };

describe('authorityControlledOperationalDispatchBoundary offline', () => {
  it('T08_T10_caller_deps_sql_and_callbacks_are_not_authority', async () => {
    const sql = await bindTaskClaimLeaseWithAudit(null, { sql: 'SELECT 1' });
    assert.equal(sql.ok, false);
    assert.equal(sql.decision, 'DENY_CALLER_AUTHORITY');
    const deps = await bindTaskClaimLeaseWithAudit(null, request, {
      async openOwnedTransaction() { return { owned: true }; },
      async persistBindMutation() { return { ok: true }; },
    });
    assert.equal(deps.decision, 'DENY_CALLER_AUTHORITY');
    assert.equal(deps.authenticLiveAcceptance, false);
    const contract = getAuthorityControlledBoundaryContract();
    assert.equal(contract.dispatcherUnchanged, true);
    assert.equal(contract.callerDepsAreAuthority, false);
    assert.ok(contract.genuineCompositionSteps.includes('PRESENTATION'));
    assert.ok(contract.genuineCompositionSteps.includes('AUDIT'));
    assert.deepEqual([...B6_GENUINE_COMPOSITION_STEPS], [...contract.genuineCompositionSteps]);
  });

  it('T04_T09_T12_test_only_double_is_structural_and_uses_a_fresh_release_transaction', async () => {
    const validated = plan();
    const seam = createNonAuthenticB6SessionSeam(validated.plan, { seamKey: 'boundary-seam' });
    assert.equal(isLiveB6AuthorizedLabSession(seam.session), false);
    const dbl = createTestOnlyB6DispatchDouble();
    assert.equal(isTestOnlyB6DispatchDouble(dbl), true);
    const bound = await dbl.bind(seam.session, request);
    assert.equal(bound.authenticLiveAcceptance, false);
    assert.equal(bound.authenticMutationAuthority, false);
    assert.equal(bound.testOnly, true);
    assert.equal(bound.acceptanceClass, B6_ACCEPTANCE_STRUCTURAL);
    assert.notEqual(bound.decision, 'ALLOW');
    const released = await dbl.release(seam.session, request);
    assert.equal(released.authenticLiveAcceptance, false);
    assert.notEqual(released.decision, 'ALLOW');
    const liveRelease = await releaseTaskClaimLeaseWithAudit(seam.session, request);
    assert.equal(liveRelease.decision, 'DENY_SESSION');
    const boundarySrc = readFileSync(
      fileURLToPath(new URL('../src/authorityControlledOperationalDispatchBoundary.js', import.meta.url)),
      'utf8',
    );
    assert.equal(boundarySrc.includes('runB6HarnessOwnedRoute'), false);
    assert.equal(boundarySrc.includes('appendEvidenceInTransaction'), true);
    assert.equal(boundarySrc.includes('expectedVersion: originalBindExpectedVersion'), true);
    assert.equal(boundarySrc.includes('expectedVersion: prior.observedLeaseVersion'), false);
    assert.equal(boundarySrc.includes('expectedVersion: prior.fencingEpoch'), false);
    assert.equal(boundarySrc.includes('expectedVersion: validated.lease.version'), false);
    assert.equal(classifyB6CommitOutcome({
      helperReturned: false,
      workCompleted: true,
      readOnlyObservation: 'UNAVAILABLE',
    }), B6_COMMIT_OUTCOMES.COMMIT_OUTCOME_UNCERTAIN);
    assert.equal(classifyB6CommitOutcome({
      helperReturned: false,
      workCompleted: false,
      readOnlyObservation: 'ABSENT',
    }), B6_COMMIT_OUTCOMES.ROLLBACK_OBSERVED);
    assert.equal(classifyB6CommitOutcome({
      helperReturned: false,
      workCompleted: false,
      readOnlyObservation: 'UNAVAILABLE',
    }), B6_COMMIT_OUTCOMES.ROLLBACK_UNVERIFIED);
    assert.equal(classifyB6CommitOutcome({
      helperReturned: true,
      workCompleted: true,
      readOnlyObservation: 'ABSENT',
    }), B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED);
  });

  it('T11_mandatory_presentation_audit_stop_and_revocation_cannot_be_skipped', async () => {
    const validated = plan();
    const seam = createNonAuthenticB6SessionSeam(validated.plan, { seamKey: 'mandatory' });
    const skipPresentation = createTestOnlyB6DispatchDouble({ skipPresentation: true });
    const skipped = await skipPresentation.bind(seam.session, request);
    assert.equal(skipped.decision, 'DENY_PRESENTATION');
    const skipAudit = createTestOnlyB6DispatchDouble({ skipAudit: true });
    assert.equal((await skipAudit.bind(seam.session, request)).decision, 'DENY_ROLLBACK');
    const stop = createTestOnlyB6DispatchDouble({ stopActive: true });
    assert.equal((await stop.bind(seam.session, request)).decision, 'DENY_STOP_OR_REVOCATION');
    const replaySeam = createNonAuthenticB6SessionSeam(validated.plan, { seamKey: 'replay' });
    const replay = createTestOnlyB6DispatchDouble({ replay: true });
    assert.equal((await replay.bind(replaySeam.session, request)).decision, 'DENY_REPLAY');
  });

  it('T12_commit_uncertainty_does_not_retry_or_publish_the_raw_exception', async () => {
    const validated = plan();
    const seam = createNonAuthenticB6SessionSeam(validated.plan, { seamKey: 'uncertain' });
    const dbl = createTestOnlyB6DispatchDouble();
    const observed = await dbl.bind(seam.session, request);
    assert.equal(observed.ok, false);
    assert.equal(observed.authenticLiveAcceptance, false);
    assert.equal(observed.decision, 'ROLLBACK_OBSERVED');
    assert.equal(observed.commitAttempts, 1);
    const text = JSON.stringify(observed);
    assert.equal(text.includes('COMMIT_THREW'), false);
    assert.equal(text.includes('Error:'), false);
    assert.equal(text.includes('INERT_SQL'), false);
    const again = await dbl.bind(seam.session, request);
    assert.equal(again.ok, false);
    assert.notEqual(again.authenticLiveAcceptance, true);
    assert.notEqual(again.decision, 'ALLOW');
  });

  it('T13_test_only_bind_holds_the_in_flight_lease_across_the_await', async () => {
    const validated = plan();
    const seam = createNonAuthenticB6SessionSeam(validated.plan, { seamKey: 'await-hold' });
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const dbl = createTestOnlyB6DispatchDouble({ deferBindGate: gate });
    const pending = dbl.bind(seam.session, request);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(isB6SessionInFlight(seam.session), true);
    release();
    const bound = await pending;
    assert.equal(bound.authenticLiveAcceptance, false);
    assert.equal(isB6SessionInFlight(seam.session), false);
  });

  it('T12_T30_stop_inside_the_last_revocation_await_denies_before_commit', async () => {
    const validated = plan();
    const seam = createNonAuthenticB6SessionSeam(validated.plan, { seamKey: 'await-then-stop' });
    let awaited = false;
    const gate = await enforceFinalPreCommitCheckpoint(seam.session, {
      async isRevoked() {
        awaited = true;
        triggerB6SessionEmergencyStop(seam.session);
        return { ok: true, revoked: false, reasons: ['NOT_REVOKED'] };
      },
    }, 'jti-await-then-stop', validated.plan);
    assert.equal(awaited, true);
    assert.equal(gate.ok, false);
    assert.equal(gate.code, 'DENY_STOP_OR_REVOCATION');
  });

  it('T15_T33_task_existence_is_not_commit_and_unavailable_observation_is_not_a_retry', async () => {
    const validated = plan();
    const taskOnly = createTestOnlyB6DispatchDouble({ taskExistenceOnly: true });
    const taskSeam = createNonAuthenticB6SessionSeam(validated.plan, { seamKey: 'task-only' });
    const taskObserved = await taskOnly.bind(taskSeam.session, request);
    assert.equal(taskObserved.decision, B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED);
    assert.notEqual(taskObserved.decision, B6_COMMIT_OUTCOMES.COMMITTED);
    assert.equal(taskObserved.commitAttempts, 1);
    assert.equal(JSON.stringify(taskObserved).includes('INERT_SQL'), false);
    const unavailable = createTestOnlyB6DispatchDouble({ observationUnavailable: true });
    const unavailableSeam = createNonAuthenticB6SessionSeam(validated.plan, { seamKey: 'unavailable' });
    const unavailableObserved = await unavailable.bind(unavailableSeam.session, request);
    assert.equal(unavailableObserved.decision, B6_COMMIT_OUTCOMES.ROLLBACK_UNVERIFIED);
    assert.equal(unavailableObserved.commitAttempts, 1);
    const again = await unavailable.bind(unavailableSeam.session, request);
    assert.notEqual(again.decision, 'ALLOW');
    assert.equal(classifyB6IdentityReconciliation({
      helperReturned: true,
      workCompleted: true,
      baselineAllAbsent: false,
      observed: {
        presentation: 'PRESENT',
        task: 'PRESENT',
        claim: 'ABSENT',
        lease: 'PRESENT',
        audit: 'PRESENT',
        evidence: 'PRESENT',
      },
    }), B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED);
  });
});

describe('S2 B6 R6 reconciliation identity retention', () => {
  it('RED06 fencing version and identities block a present-only commit', () => {
    const outcome = classifyB6IdentityReconciliation({
      helperReturned: true,
      workCompleted: true,
      baselineAllAbsent: true,
      identities: {
        fencingEpoch: 2,
        observedLeaseVersion: 2,
        leaseKey: 'lease-kept',
        presentationId: 'presentation-kept',
        taskId: 'task-kept',
        claimKey: 'claim-kept',
      },
      observed: {
        presentation: 'PRESENT',
        task: 'PRESENT',
        claim: 'PRESENT',
        lease: 'PRESENT',
        audit: 'PRESENT',
        evidence: 'PRESENT',
      },
    });
    assert.notEqual(outcome, B6_COMMIT_OUTCOMES.COMMITTED);
    assert.equal(outcome, B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED);
  });

  it('RED06 inert observation keeps fencing version and identities', async () => {
    const { validateB6OperationPlan } = await import('../src/b6OperationPlan.js');
    const { createNonAuthenticB6SessionSeam } = await import('../src/b6AuthorizedLabSession.js');
    const validated = validateB6OperationPlan({
      schemaVersion: 'B6_OPERATION_PLAN_V1',
      repositoryId: 'sepehrraeisi/TitanGold',
      canonicalMainSha: '57422305a7db3b035131bf3541704bad92840e57',
      governanceRevision: 'OPS_PILOT_001_S2_B6_R2_EXACT_THIRTEEN_FILE_GOVERNANCE_20261129',
      rule02Blob: '14af10516cf0eefd924a9c8d9ce917b88caf1afb',
      rule02Digest: '54fa5171fe88c1501fe7fb15184cf75d77668676cb3f8558217e4c6693300692',
      suitePath: 'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js',
      venue: 'SIMIN_HYPERV_UBUNTU_VM_TITANGOLD_S2_LAB_ONLY',
      attemptId: 'r6-identity-collision',
      syntheticLabPrincipalId: 'p-r6',
      taskScope: ['t-r6'],
      resourceScope: ['r-r6'],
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
    });
    assert.equal(validated.ok, true);
    const seam = createNonAuthenticB6SessionSeam(validated.plan, { seamKey: 'r6-identity-collision' });
    assert.equal(seam.ok, true);
    const dbl = createTestOnlyB6DispatchDouble({ identityCollision: true });
    const observed = await dbl.bind(seam.session, {
      principalId: 'p-r6',
      taskId: 't-r6',
      resourceId: 'r-r6',
    });
    assert.equal(observed.identityObservation.lease.fencingEpoch, 3);
    assert.equal(observed.identityObservation.lease.version, 3);
    assert.equal(observed.identityObservation.lease.identity, observed.identityObservation.lease.identity);
    assert.ok(observed.identityObservation.presentation.identity);
    assert.notEqual(observed.decision, 'ALLOW');
    assert.notEqual(observed.decision, B6_COMMIT_OUTCOMES.COMMITTED);
    assert.equal(observed.authenticLiveAcceptance, false);
    assert.equal(JSON.stringify(observed).includes('INERT_SQL'), false);
  });
});

describe('S2 B6 R7 operation reconciliation discriminators', () => {
  it('R7D object state is not treated as a committed string', () => {
    assert.equal(classifyB6CommitOutcome({
      helperReturned: true,
      workCompleted: true,
      readOnlyObservation: { state: 'UNAVAILABLE' },
    }), B6_COMMIT_OUTCOMES.COMMIT_OUTCOME_UNCERTAIN);
    assert.equal(classifyB6CommitOutcome({
      helperReturned: true,
      workCompleted: true,
      readOnlyObservation: { state: 'ABSENT' },
    }), B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED);
    assert.notEqual(classifyB6CommitOutcome({
      helperReturned: false,
      workCompleted: true,
      commitResponseFailed: true,
      readOnlyObservation: { state: 'UNAVAILABLE' },
    }), B6_COMMIT_OUTCOMES.ROLLBACK_OBSERVED);
    assert.equal(classifyB6CommitOutcome({
      helperReturned: false,
      workCompleted: true,
      commitResponseFailed: true,
      readOnlyObservation: { state: 'UNAVAILABLE' },
    }), B6_COMMIT_OUTCOMES.COMMIT_OUTCOME_UNCERTAIN);
  });

  it('R7D release poststate still present is not a bind-shaped commit', () => {
    const outcome = classifyB6IdentityReconciliation({
      action: 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT',
      helperReturned: true,
      workCompleted: true,
      commitResponseFailed: false,
      baselineAllAbsent: true,
      prestate: {
        lease: { state: 'PRESENT', fencingEpoch: 4, version: 2, identity: 'lease-1' },
      },
      observed: {
        presentation: { state: 'PRESENT', identity: 'presentation-1' },
        task: { state: 'PRESENT', identity: 'task-1' },
        claim: { state: 'PRESENT', identity: 'claim-1' },
        lease: { state: 'PRESENT', fencingEpoch: 4, version: 2, identity: 'lease-1' },
        audit: { state: 'PRESENT', identity: 'audit-1' },
        evidence: { state: 'PRESENT', identity: 'evidence-1' },
      },
      identities: {
        fencingEpoch: 4,
        observedLeaseVersion: 2,
        leaseKey: 'lease-1',
      },
    });
    assert.equal(outcome, B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED);
    assert.notEqual(outcome, B6_COMMIT_OUTCOMES.COMMITTED);
    assert.notEqual(outcome, B6_COMMIT_OUTCOMES.ROLLBACK_OBSERVED);
  });

  function releaseObservation(lease, identities) {
    return {
      action: 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT',
      helperReturned: true,
      workCompleted: true,
      commitResponseFailed: false,
      attemptId: 'attempt-1',
      sessionRef: 'session-1',
      prestate: {
        presentation: { state: 'PRESENT', identity: 'presentation-1' },
        task: { state: 'PRESENT', identity: 'task-1' },
        claim: { state: 'PRESENT', identity: 'claim-1' },
        lease: { state: 'PRESENT', fencingEpoch: 4, version: 2, identity: 'lease-1', status: 'HELD', releasedAt: null },
        audit: { state: 'ABSENT', identity: null },
        evidence: { state: 'ABSENT', identity: null },
      },
      observed: {
        presentation: { state: 'PRESENT', identity: 'presentation-1' },
        task: { state: 'PRESENT', identity: 'task-1' },
        claim: { state: 'PRESENT', identity: 'claim-1' },
        lease,
        audit: { state: 'PRESENT', identity: 'audit-1' },
        evidence: { state: 'PRESENT', identity: 'evidence-1' },
      },
      identities,
    };
  }

  it('REQA-005 version-only release is unresolved and absent is not success', () => {
    const versionOnly = classifyB6IdentityReconciliation(releaseObservation(
      { state: 'PRESENT', fencingEpoch: 4, version: 3, identity: 'lease-1', status: 'ACTIVE', releasedAt: null },
      { fencingEpoch: 4, observedLeaseVersion: 3, leaseKey: 'lease-1' },
    ));
    assert.equal(versionOnly, B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED);
    assert.notEqual(versionOnly, B6_COMMIT_OUTCOMES.COMMITTED);
    const absent = classifyB6IdentityReconciliation(releaseObservation(
      { state: 'ABSENT', fencingEpoch: null, version: null, identity: null, status: null, releasedAt: null },
      { fencingEpoch: 4, observedLeaseVersion: 3, leaseKey: 'lease-1' },
    ));
    assert.notEqual(absent, B6_COMMIT_OUTCOMES.COMMITTED);
    assert.equal(absent, B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED);
    const missingIdentity = classifyB6IdentityReconciliation(releaseObservation(
      { state: 'PRESENT', fencingEpoch: 4, version: 3, identity: null, status: 'RELEASED', releasedAt: '2026-11-30T00:00:00.000Z' },
      { fencingEpoch: 4, observedLeaseVersion: 3, leaseKey: 'lease-1' },
    ));
    assert.equal(missingIdentity, B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED);
    const unavailable = classifyB6IdentityReconciliation(releaseObservation(
      { state: 'UNAVAILABLE', fencingEpoch: null, version: null, identity: null, status: null, releasedAt: null },
      { fencingEpoch: 4, observedLeaseVersion: 3, leaseKey: 'lease-1' },
    ));
    assert.equal(unavailable, B6_COMMIT_OUTCOMES.COMMIT_OUTCOME_UNCERTAIN);
    assert.notEqual(unavailable, B6_COMMIT_OUTCOMES.COMMITTED);
  });

  it('REQA-005 released status with released_at version change and exact identity commits', () => {
    const released = classifyB6IdentityReconciliation(releaseObservation(
      {
        state: 'PRESENT',
        fencingEpoch: 4,
        version: 3,
        identity: 'lease-1',
        status: 'RELEASED',
        releasedAt: '2026-11-30T00:00:00.000Z',
      },
      { fencingEpoch: 4, observedLeaseVersion: 3, leaseKey: 'lease-1' },
    ));
    assert.equal(released, B6_COMMIT_OUTCOMES.COMMITTED);
  });
});
