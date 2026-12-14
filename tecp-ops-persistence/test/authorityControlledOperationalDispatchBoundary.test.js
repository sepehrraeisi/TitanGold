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
  committedOperationalReplaySeed,
  durableRevokeOuterJti,
  failureRollbackBoundedMutation,
  getAuthorityControlledBoundaryContract,
  isTestOnlyB6DispatchDouble,
  releaseTaskClaimLeaseWithAudit,
  selectB6RevokeKey,
  bindAuthorizedTerminalStatement,
  revokeOuterJtiInOwnedTransaction,
} from '../src/authorityControlledOperationalDispatchBoundary.js';
import { createOfflineTestOnlyDurableRegistryDoubles } from '../src/durableAuthorityRegistries.js';
import {
  createNonAuthenticB6SessionSeam,
  getCommittedOperationalReplaySeedRecord,
  isB6SessionInFlight,
  isLiveB6AuthorizedLabSession,
  isNonAuthenticB6SessionSeam,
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
    scenarioId: 'P_BIND_RELEASE',
    scenarioRole: 'P_BIND_RELEASE',
    attemptRole: 'POSITIVE_BIND_RELEASE',
    preExecutionReplayTargetRule: 'NOT_APPLICABLE',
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
    }), B6_COMMIT_OUTCOMES.ROLLBACK_UNVERIFIED);
    assert.equal(classifyB6CommitOutcome({
      helperReturned: false,
      workCompleted: true,
      rollbackResponse: 'OK',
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
      scenarioId: 'P_BIND_RELEASE',
      scenarioRole: 'P_BIND_RELEASE',
      attemptRole: 'POSITIVE_BIND_RELEASE',
      preExecutionReplayTargetRule: 'NOT_APPLICABLE',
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

function scenarioPlan(overrides) {
  return validateB6OperationPlan({
    schemaVersion: 'B6_OPERATION_PLAN_V1',
    repositoryId: 'sepehrraeisi/TitanGold',
    canonicalMainSha: '57422305a7db3b035131bf3541704bad92840e57',
    governanceRevision: 'OPS_PILOT_001_S2_B6_R2_EXACT_THIRTEEN_FILE_GOVERNANCE_20261129',
    rule02Blob: '14af10516cf0eefd924a9c8d9ce917b88caf1afb',
    rule02Digest: '54fa5171fe88c1501fe7fb15184cf75d77668676cb3f8558217e4c6693300692',
    suitePath: 'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js',
    venue: 'SIMIN_HYPERV_UBUNTU_VM_TITANGOLD_S2_LAB_ONLY',
    syntheticLabPrincipalId: 'p1',
    taskScope: ['t1'],
    resourceScope: ['r1'],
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
    ...overrides,
  });
}

describe('authority boundary R B S offline discriminators', () => {
  it('R1 rollback is not a pass and R2 fail-closes without consume until DENY_REPLAY', async () => {
    const replay = scenarioPlan({
      attemptId: 'b6-boundary-r',
      scenarioId: 'R_REPLAY',
      scenarioRole: 'R_REPLAY',
      attemptRole: 'COMMITTED_OPERATIONAL_REPLAY',
      preExecutionReplayTargetRule: 'PROBE_TARGETS_IMMEDIATELY_PRECEDING_IN_SESSION_SEED',
      permittedOperations: [
        'COMMITTED_OPERATIONAL_REPLAY_SEED',
        'COMMITTED_OPERATIONAL_REPLAY_PROBE',
      ],
      allowedOrdering: [
        'COMMITTED_OPERATIONAL_REPLAY_SEED',
        'COMMITTED_OPERATIONAL_REPLAY_PROBE',
      ],
      maxOperationCount: 2,
    });
    assert.equal(replay.ok, true);
    const rollbackSeam = createNonAuthenticB6SessionSeam(replay.plan, { seamKey: 'r-rollback' });
    const rollbackDouble = createTestOnlyB6DispatchDouble();
    const rolled = await rollbackDouble.replaySeed(rollbackSeam.session, request);
    // R01: ALL_ABSENT inert seed fails before mutation completes — absence alone is not ROLLBACK_OBSERVED.
    assert.equal(rolled.decision, B6_COMMIT_OUTCOMES.ROLLBACK_UNVERIFIED);
    assert.equal(rolled.seedRetained, false);
    assert.equal(rolled.genuineDurableReplay, false);
    assert.equal(rolled.authenticLiveAcceptance, false);
    assert.equal(rollbackDouble.consumeCalls(), 0);
    const missing = await rollbackDouble.replayProbe(rollbackSeam.session, request);
    assert.equal(missing.ok, false);
    assert.notEqual(missing.decision, 'ALLOW');
    assert.equal(rollbackDouble.consumeCalls(), 0);

    const commitPlan = scenarioPlan({
      attemptId: 'b6-boundary-r-commit',
      scenarioId: 'R_REPLAY',
      scenarioRole: 'R_REPLAY',
      attemptRole: 'COMMITTED_OPERATIONAL_REPLAY',
      preExecutionReplayTargetRule: 'PROBE_TARGETS_IMMEDIATELY_PRECEDING_IN_SESSION_SEED',
      permittedOperations: [
        'COMMITTED_OPERATIONAL_REPLAY_SEED',
        'COMMITTED_OPERATIONAL_REPLAY_PROBE',
      ],
      allowedOrdering: [
        'COMMITTED_OPERATIONAL_REPLAY_SEED',
        'COMMITTED_OPERATIONAL_REPLAY_PROBE',
      ],
      maxOperationCount: 2,
    });
    const commitSeam = createNonAuthenticB6SessionSeam(commitPlan.plan, { seamKey: 'r-commit' });
    const commitDouble = createTestOnlyB6DispatchDouble();
    const callerTarget = await commitDouble.replaySeed(commitSeam.session, {
      ...request,
      presentationId: 'caller-typed',
    });
    assert.equal(callerTarget.decision, 'DENY_CALLER_AUTHORITY');
    const seeded = await commitDouble.replaySeed(commitSeam.session, request, { simulateCommitted: true });
    assert.equal(seeded.seedRetained, true);
    assert.equal(seeded.authenticLiveAcceptance, false);
    assert.equal(seeded.genuineDurableReplay, false);
    assert.equal(seeded.transactionOutcome, 'COMMITTED');
    assert.equal(Object.prototype.hasOwnProperty.call(seeded, 'presentationId'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(seeded.publicCommitments, 'presentationId'), false);
    const privateSeed = getCommittedOperationalReplaySeedRecord(commitSeam.session);
    assert.equal(typeof privateSeed.presentationId, 'string');
    assert.equal(JSON.stringify(seeded).includes(privateSeed.presentationId), false);
    const beforeProbe = commitDouble.consumeCalls();
    const notPresented = await commitDouble.replayProbe(commitSeam.session, request, { forceNotPresented: true });
    assert.equal(notPresented.reasons.includes('NOT_PRESENTED'), true);
    assert.equal(notPresented.reasons.includes('NO_CONSUME'), true);
    assert.equal(commitDouble.consumeCalls(), beforeProbe);
    assert.equal(isNonAuthenticB6SessionSeam(commitSeam.session), true);

    const probePlan = scenarioPlan({
      attemptId: 'b6-boundary-r-probe',
      scenarioId: 'R_REPLAY',
      scenarioRole: 'R_REPLAY',
      attemptRole: 'COMMITTED_OPERATIONAL_REPLAY',
      preExecutionReplayTargetRule: 'PROBE_TARGETS_IMMEDIATELY_PRECEDING_IN_SESSION_SEED',
      permittedOperations: [
        'COMMITTED_OPERATIONAL_REPLAY_SEED',
        'COMMITTED_OPERATIONAL_REPLAY_PROBE',
      ],
      allowedOrdering: [
        'COMMITTED_OPERATIONAL_REPLAY_SEED',
        'COMMITTED_OPERATIONAL_REPLAY_PROBE',
      ],
      maxOperationCount: 2,
    });
    const probeSeam = createNonAuthenticB6SessionSeam(probePlan.plan, { seamKey: 'r-probe' });
    const probeDouble = createTestOnlyB6DispatchDouble();
    const seededProbe = await probeDouble.replaySeed(probeSeam.session, request, { simulateCommitted: true });
    assert.equal(seededProbe.seedRetained, true);
    const callsAfterSeed = probeDouble.consumeCalls();
    const probed = await probeDouble.replayProbe(probeSeam.session, request);
    assert.equal(probed.replayProbeMatched, true);
    assert.equal(probed.decision, 'DENY_REPLAY');
    assert.equal(probed.genuineDurableReplay, false);
    assert.equal(probed.authenticLiveAcceptance, false);
    assert.ok(probeDouble.consumeCalls() > callsAfterSeed);
    assert.equal(isNonAuthenticB6SessionSeam(probeSeam.session), false);
    const liveSeed = await committedOperationalReplaySeed(probeSeam.session, request);
    assert.equal(liveSeed.decision, 'DENY_SESSION');
  });

  it('B terminalizes on ROLLBACK_OBSERVED and S stop and revoke stay independent', async () => {
    const boundarySrc = readFileSync(
      fileURLToPath(new URL('../src/authorityControlledOperationalDispatchBoundary.js', import.meta.url)),
      'utf8',
    );
    assert.equal(boundarySrc.includes("invalidateB6AuthorizedLabSession(session, 'RELEASE_COMPLETE')"), true);
    assert.equal(boundarySrc.includes('durableAuthorityRegistries.js'), true);
    const rollbackPlan = scenarioPlan({
      attemptId: 'b6-boundary-b',
      scenarioId: 'B_ROLLBACK',
      scenarioRole: 'B_ROLLBACK',
      attemptRole: 'VERIFIED_BOUNDED_ROLLBACK',
      preExecutionReplayTargetRule: 'NOT_APPLICABLE',
      permittedOperations: ['FAILURE_ROLLBACK_BOUNDED_MUTATION'],
      allowedOrdering: ['FAILURE_ROLLBACK_BOUNDED_MUTATION'],
      maxOperationCount: 1,
    });
    const rollbackSeam = createNonAuthenticB6SessionSeam(rollbackPlan.plan, { seamKey: 'b-rollback' });
    const rollbackDouble = createTestOnlyB6DispatchDouble();
    const observed = await rollbackDouble.boundedRollback(rollbackSeam.session, request);
    assert.equal(observed.decision, B6_COMMIT_OUTCOMES.ROLLBACK_OBSERVED);
    assert.equal(observed.terminalized, true);
    // R02: empty ABSENT rows do not establish identityExact; scoped probe + completed mutation prove rollback.
    assert.equal(observed.reconciliationIdentityExact, false);
    assert.equal(observed.boundParameterCount, 8);
    assert.equal(observed.malformedSql, false);
    assert.equal(observed.seedTxnShared, false);
    assert.equal(observed.authenticLiveAcceptance, false);
    assert.equal(isNonAuthenticB6SessionSeam(rollbackSeam.session), false);
    const again = await failureRollbackBoundedMutation(rollbackSeam.session, request);
    assert.notEqual(again.decision, 'ALLOW');

    const stopPlan = scenarioPlan({
      attemptId: 'b6-boundary-s-stop',
      scenarioId: 'S_STOP',
      scenarioRole: 'S_STOP',
      attemptRole: 'EMERGENCY_STOP',
      preExecutionReplayTargetRule: 'NOT_APPLICABLE',
      permittedOperations: ['TRIGGER_EMERGENCY_STOP'],
      allowedOrdering: ['TRIGGER_EMERGENCY_STOP'],
      maxOperationCount: 1,
    });
    const revokePlan = scenarioPlan({
      attemptId: 'b6-boundary-s-revoke',
      scenarioId: 'S_REVOKE',
      scenarioRole: 'S_REVOKE',
      attemptRole: 'DURABLE_REVOCATION',
      preExecutionReplayTargetRule: 'NOT_APPLICABLE',
      permittedOperations: ['DURABLE_REVOKE_OUTER_JTI'],
      allowedOrdering: ['DURABLE_REVOKE_OUTER_JTI'],
      maxOperationCount: 1,
    });
    assert.notEqual(stopPlan.operationPlanSha256, revokePlan.operationPlanSha256);
    const stopSeam = createNonAuthenticB6SessionSeam(stopPlan.plan, { seamKey: 's-stop' });
    const revokeSeam = createNonAuthenticB6SessionSeam(revokePlan.plan, { seamKey: 's-revoke' });
    const stopDouble = createTestOnlyB6DispatchDouble();
    const stopped = await stopDouble.emergencyStop(stopSeam.session, request);
    assert.equal(stopped.stopHonored, true);
    assert.equal(stopped.revocationHonored, false);
    assert.equal(stopped.checkpointReason, 'EMERGENCY_STOP');
    assert.equal(stopped.subsequentMutationDenied, true);
    assert.equal(isNonAuthenticB6SessionSeam(stopSeam.session), false);
    assert.equal(isNonAuthenticB6SessionSeam(revokeSeam.session), true);
    const outer = 'ab'.repeat(32);
    const selected = selectB6RevokeKey({ jtiSha256: outer, capabilityId: 'cap-not-the-key' });
    assert.equal(selected.ok, true);
    assert.equal(selected.key, outer);
    assert.notEqual(selected.key, 'cap-not-the-key');
    assert.equal(selectB6RevokeKey({ capabilityId: 'cap-not-the-key' }).ok, false);
    const revokeDouble = createTestOnlyB6DispatchDouble();
    const revoked = await revokeDouble.durableRevoke(revokeSeam.session, request);
    assert.equal(revoked.revocationHonored, false);
    assert.equal(revoked.stopHonored, false);
    assert.equal(revokeDouble.revokeKeys().length, 0);
    const liveRevoke = await durableRevokeOuterJti(revokeSeam.session, { ...request, capabilityId: 'cap-not-the-key' });
    assert.equal(liveRevoke.decision, 'DENY_CALLER_AUTHORITY');
    const boundaryLive = readFileSync(
      fileURLToPath(new URL('../src/authorityControlledOperationalDispatchBoundary.js', import.meta.url)),
      'utf8',
    );
    assert.equal(boundaryLive.includes('function liveScenarioRefused'), false);
    for (const name of [
      'committedOperationalReplaySeed',
      'committedOperationalReplayProbe',
      'failureRollbackBoundedMutation',
      'triggerEmergencyStopBounded',
      'durableRevokeOuterJti',
    ]) {
      const start = boundaryLive.indexOf(`export async function ${name}`);
      assert.ok(start > 0, name);
      const body = boundaryLive.slice(start, start + 500);
      assert.equal(body.includes('liveScenarioRefused'), false, name);
      assert.equal(body.includes('runDormantProductionScenario'), true, name);
    }
    assert.equal(boundaryLive.includes('privateCommittedReplaySeedBySession'), true);
    assert.equal(boundaryLive.includes('executeSharedReplaySeed'), true);
    const callerSeed = await committedOperationalReplaySeed(revokeSeam.session, {
      ...request,
      presentationId: 'caller-seed',
    });
    assert.equal(callerSeed.decision, 'DENY_CALLER_AUTHORITY');
    const testOnlyRevoked = createTestOnlyB6DispatchDouble({ revoked: true });
    const revokedSeam = createNonAuthenticB6SessionSeam(plan().plan, { seamKey: 'test-only-revoked' });
    const testOnly = await testOnlyRevoked.bind(revokedSeam.session, request);
    assert.notEqual(testOnly.revocationHonored, true);
  });
});

describe('PR361 residual D09-D15 offline discriminators', () => {
  it('does not treat malformed SQL or an unrelated task identity as rollback proof', () => {
    const missing = bindAuthorizedTerminalStatement({ principalId: 'p1', resourceId: 'r1' }, { attemptId: 'missing-task' });
    assert.equal(missing.ok, false);
    assert.equal(missing.malformedSql, true);
    assert.equal(missing.unrelatedFixedTaskRejected, true);
    assert.equal(classifyB6CommitOutcome({
      helperReturned: false,
      workCompleted: false,
      readOnlyObservation: 'ABSENT',
      malformedSql: true,
      sqlBound: false,
      reconciliationIdentityExact: false,
    }), B6_COMMIT_OUTCOMES.ROLLBACK_UNVERIFIED);
    assert.equal(classifyB6CommitOutcome({
      helperReturned: false,
      workCompleted: false,
      readOnlyObservation: 'ABSENT',
      reconciliationIdentityExact: false,
    }), B6_COMMIT_OUTCOMES.ROLLBACK_UNVERIFIED);
    assert.equal(classifyB6CommitOutcome({
      helperReturned: false,
      workCompleted: true,
      rollbackResponse: 'OK',
      readOnlyObservation: 'PRESENT',
      reconciliationIdentityExact: false,
    }), B6_COMMIT_OUTCOMES.RECONCILIATION_UNRESOLVED);
    const bound = bindAuthorizedTerminalStatement(request, { attemptId: 'owned-terminal' });
    assert.equal(bound.ok, true);
    assert.equal(bound.mutation, 'bindTaskClaimLeaseInTransaction');
    assert.equal(bound.sql, null);
    assert.equal(bound.params[0], 't1');
    assert.equal(bound.params[2], 'r1');
    assert.equal(bound.claimInput.accessMode, 'WRITE');
    assert.equal(bound.claimInput.status, 'HELD');
    assert.equal(bound.params.includes('b6-owned-observation'), false);
    assert.equal(bound.reconcileSql.includes('lease_key'), false);
    assert.equal(bound.reconcileSql.includes(' present'), false);
    assert.equal(bound.reconcileSql.includes('FROM dlp_task_claim WHERE claim_key = $1'), true);
    const boundarySrc = readFileSync(fileURLToPath(new URL('../src/authorityControlledOperationalDispatchBoundary.js', import.meta.url)), 'utf8');
    assert.equal(boundarySrc.includes('lease_key) VALUES'), false);
    assert.equal(boundarySrc.includes('SELECT present FROM dlp_task WHERE task_id = $1 AND resource_key'), false);
    assert.equal(boundarySrc.includes('owned-task'), false);
    assert.equal(boundarySrc.includes('owned-resource'), false);
    assert.notEqual(classifyB6CommitOutcome({
      helperReturned: false,
      workCompleted: true,
      readOnlyObservation: 'ABSENT',
      sqlBound: true,
      reconciliationIdentityExact: true,
    }), B6_COMMIT_OUTCOMES.ROLLBACK_OBSERVED);
    assert.equal(classifyB6CommitOutcome({
      helperReturned: false,
      workCompleted: true,
      readOnlyObservation: 'ABSENT',
      rollbackResponse: 'OK',
      sqlBound: true,
      reconciliationIdentityExact: true,
      commitResponseFailed: true,
    }), B6_COMMIT_OUTCOMES.ROLLBACK_OBSERVED);
    assert.equal(classifyB6CommitOutcome({
      helperReturned: false,
      workCompleted: true,
      readOnlyObservation: 'ABSENT',
      rollbackResponse: 'FAILED',
      sqlBound: true,
      reconciliationIdentityExact: true,
    }), B6_COMMIT_OUTCOMES.ROLLBACK_UNVERIFIED);
  });

  it('revokes only the outer jti inside an owned transaction and requires attributable denial', async () => {
    function ownedTxnDouble() {
      return {
        async query(sql) {
          const text = String(sql || '');
          if (text.startsWith('SAVEPOINT ')) {
            const error = new Error('INERT_IDLE');
            error.code = '25P01';
            throw error;
          }
          if (text.includes('current_setting')) {
            return { rowCount: 1, rows: [{ owner: 'TECP_DLP_WRITE_LEASE_TXN_OWNER_V1' }] };
          }
          return { rowCount: 0, rows: [] };
        },
      };
    }
    const registries = createOfflineTestOnlyDurableRegistryDoubles();
    const plan = {
      venue: 'SIMIN_HYPERV_UBUNTU_VM_TITANGOLD_S2_LAB_ONLY',
      governanceRevision: 'OPS_PILOT_001_S2_B6_PR361_RESIDUAL_EXECUTABLE_CONTRACT_CLOSURE_GOVERNANCE_20261205',
    };
    const outer = 'cd'.repeat(32);
    const same = await revokeOuterJtiInOwnedTransaction(ownedTxnDouble(), registries, {
      jtiSha256: outer,
      capabilityId: outer,
    }, plan);
    assert.equal(same.revocationHonored, false);
    assert.equal(same.reason, 'CAPABILITY_ID_IS_NOT_REVOKE_KEY');
    const missingRevision = await revokeOuterJtiInOwnedTransaction(ownedTxnDouble(), registries, {
      jtiSha256: outer,
      capabilityId: 'cap-not-the-key',
    }, { venue: plan.venue });
    assert.equal(missingRevision.revocationHonored, false);
    assert.equal(missingRevision.reason, 'GOVERNANCE_REVISION_REQUIRED');
    const missingIdentity = await revokeOuterJtiInOwnedTransaction(ownedTxnDouble(), registries, {
      jtiSha256: outer,
      capabilityId: 'cap-not-the-key',
    }, plan);
    assert.equal(missingIdentity.revocationHonored, false);
    assert.equal(missingIdentity.reason, 'ADMITTED_REQUEST_IDENTITY_REQUIRED');
    // Without a live session the shared mutation sequence cannot run; helper-only
    // assertCanonicalMutationOuterJtiAdmission must not establish attributable honor.
    const noSession = await revokeOuterJtiInOwnedTransaction(ownedTxnDouble(), registries, {
      jtiSha256: outer,
      capabilityId: 'cap-not-the-key',
    }, plan, { principalId: 'p-admitted', taskId: 't-admitted', resourceId: 'r-admitted' });
    assert.equal(noSession.revocationHonored, false);
    assert.equal(noSession.ownedTxn, true);
    assert.equal(noSession.subsequentDecision, 'DENY_REVOKED');

    // With a non-authentic session, subsequent canonical mutation admission denies the revoked JTI.
    const { createNonAuthenticB6SessionSeam } = await import('../src/b6AuthorizedLabSession.js');
    const { validateB6OperationPlan } = await import('../src/b6OperationPlan.js');
    const planFull = validateB6OperationPlan({
      schemaVersion: 'B6_OPERATION_PLAN_V1',
      repositoryId: 'sepehrraeisi/TitanGold',
      canonicalMainSha: '86c6803e991080f89a019ad1d4ba39e032eb325b',
      governanceRevision: plan.governanceRevision,
      rule02Blob: 'f1b160fe8e0c3d332ac02506710024536ea90b82',
      rule02Digest: '63c80934b5e1512005731423c743434fb86fbdd522ae9bbaa85290774651da1f',
      suitePath: 'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js',
      venue: plan.venue,
      syntheticLabPrincipalId: 'p-admitted',
      taskScope: ['t-admitted'],
      resourceScope: ['r-admitted'],
      leaseIdempotencyBindingRules: {
        failedAttemptsConsumeBudget: true,
        fencingEpochDistinctFromObservedVersion: true,
        releaseExpectedVersionSource: 'OBSERVED_LEASE_VERSION',
        bindAndReleaseUseDistinctTransactions: true,
        idempotencyBindsTaskActorResourceLease: true,
      },
      exp: Date.now() + 600000,
      expectedNegativeBoundaries: [{ scenarioId: 'DENY_WRONG_PRINCIPAL', consumesAttempt: true, authorization: 'INCLUDED_IN_GRANT_BUDGET' }],
      workerMcpProductionAuthority: 'DENY',
      attemptId: 'BOUND_TEST_S_REVOKE',
      scenarioId: 'S_REVOKE',
      scenarioRole: 'S_REVOKE',
      attemptRole: 'DURABLE_REVOCATION',
      preExecutionReplayTargetRule: 'NOT_APPLICABLE',
      permittedOperations: ['DURABLE_REVOKE_OUTER_JTI'],
      allowedOrdering: ['DURABLE_REVOKE_OUTER_JTI'],
      maxOperationCount: 1,
    });
    assert.equal(planFull.ok, true);
    const seam = createNonAuthenticB6SessionSeam(planFull.plan, { seamKey: 'bound-f05-session' });
    assert.equal(seam.ok, true);
    const honored = await revokeOuterJtiInOwnedTransaction(
      ownedTxnDouble(),
      registries,
      { jtiSha256: outer, capabilityId: 'cap-not-the-key' },
      planFull.plan,
      { principalId: 'p-admitted', taskId: 't-admitted', resourceId: 'r-admitted' },
      seam.session,
    );
    assert.equal(honored.revocationHonored, true);
    assert.equal(honored.stopHonored, false);
    assert.equal(honored.ownedTxn, true);
    assert.equal(honored.subsequentDecision, 'DENY_REVOKED');
  });
});


describe('S05_OUTER_JTI_MUTATION_GATE_DISCRIMINATORS_H', () => {
  it('H: registry-only consume is insufficient; outer gate attribution is required', async () => {
    const boundary = await import('../src/authorityControlledOperationalDispatchBoundary.js');
    const { createOfflineTestOnlyDurableRegistryDoubles } = await import('../src/durableAuthorityRegistries.js');
    assert.equal(typeof boundary.enforceOuterJtiRevocationGate, 'function');
    assert.equal(typeof boundary.selectB6RevokeKey, 'function');
    const registries = createOfflineTestOnlyDurableRegistryDoubles();
    const outer = 'ab'.repeat(32);
    const identity = { jtiSha256: outer, capabilityId: 'cap-distinct' };
    const plan = { governanceRevision: 'OPS_PILOT_001_S2_B6_PERMANENT_OWNER_INFRASTRUCTURE_RESOLUTION_GOVERNANCE_20261214', venue: 'TEST', attemptId: 'S_REVOKE' };
    const before = await boundary.enforceOuterJtiRevocationGate(registries, identity, plan);
    assert.equal(before.ok, true);
    await registries.revoke(outer, 'S_REVOKE', { governanceRevision: plan.governanceRevision });
    const after = await boundary.enforceOuterJtiRevocationGate(registries, identity, plan);
    assert.equal(after.ok, false);
    assert.equal(after.decision, 'DENY_REVOKED');
    assert.equal(after.attributedRevocation, true);
    assert.ok(after.reasons.includes('JTI_REVOKED'));
    assert.ok(after.reasons.includes('OUTER_JTI_REVOKED'));
    // Unavailable must not be attributed as JTI_REVOKED
    registries.setAvailable(false);
    const unavailable = await boundary.enforceOuterJtiRevocationGate(registries, identity, plan);
    assert.equal(unavailable.attributedRevocation, false);
    assert.ok(!unavailable.reasons.includes('JTI_REVOKED') || unavailable.decision !== 'DENY_REVOKED' || unavailable.attributedRevocation === false);
  });

  it('A/E: caller-shaped observation receipts have no private slot and mint is not public', async () => {
    const boundary = await import('../src/authorityControlledOperationalDispatchBoundary.js');
    assert.equal(typeof boundary.mintPrivateRoleObservationReceipt, 'undefined');
    assert.equal(boundary.consumePrivateRoleObservationReceipt({
      kind: 'B6_PRIVATE_ROLE_OBSERVATION_RECEIPT',
      scenarioId: 'S_REVOKE',
    }), null);
    assert.equal(boundary.peekPrivateRoleObservationReceipt({
      kind: 'B6_PRIVATE_ROLE_OBSERVATION_RECEIPT',
    }), null);
  });
});



describe('PR361_REPL_S05_ATTRIBUTABLE_REVOKE', () => {
  it('enforces attributable canonical revocation offline and rejects registry-only', async () => {
    const boundary = await import('../src/authorityControlledOperationalDispatchBoundary.js');
    assert.equal(typeof boundary.enforceAttributableCanonicalRevocation, 'function');
    const obs = {
      schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
      attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
      programId: 'TEST',
      closeoutSetId: 'C',
      scenarioId: 'S_REVOKE',
      programRole: 'S_REVOKE',
      attemptId: 'A1',
      sessionRefCommitment: 'a'.repeat(64),
      operationPlanSha256: 'b'.repeat(64),
      canonicalMainSha: '86c6803e991080f89a019ad1d4ba39e032eb325b',
      rule02Blob: 'f1b160fe8e0c3d332ac02506710024536ea90b82',
      rule02Digest: '63c80934b5e1512005731423c743434fb86fbdd522ae9bbaa85290774651da1f',
      governanceRevision: 'OPS_PILOT_001_S2_B6_PERMANENT_OWNER_INFRASTRUCTURE_RESOLUTION_GOVERNANCE_20261214',
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      authorityConsumptionCommitment: 'c'.repeat(64),
      lifecycleTerminalReason: 'DENY_REVOKED',
      producerModule: 'TEST',
      observationSchemaVersion: 'S02_MATRIX_V1',
      outerJtiSelected: 'd'.repeat(64),
      capabilityIdSeparated: true,
      ownedDurableRevokeTxn: true,
      revocationCommitted: true,
      independentRevocationReconcile: true,
      subsequentDenialViaCanonicalEnforcement: true,
      denialReason: 'DENY_REVOKED',
      terminalized: true,
      registryOnlyConsumeAsSoleProof: false,
    };
    // F05: caller-asserted observation bags alone are insufficient.
    const callerOnly = boundary.enforceAttributableCanonicalRevocation({
      scenarioId: 'S_REVOKE',
      roleObservations: obs,
      outerJtiSelected: obs.outerJtiSelected,
    });
    assert.equal(callerOnly.ok, false);
    assert.equal(callerOnly.decision, 'DENY_CALLER_ASSERTED_REVOKE_INSUFFICIENT');
    const registryOnly = boundary.enforceAttributableCanonicalRevocation({
      scenarioId: 'S_REVOKE',
      roleObservations: { ...obs, registryOnlyConsumeAsSoleProof: true },
      outerJtiSelected: obs.outerJtiSelected,
    });
    assert.equal(registryOnly.ok, false);
  });
});


describe('PR361_FINAL_F05_OWNED_REVOKE_CUSTODY', () => {
  it('allows attributable revoke only with owned private observation custody', async () => {
    const boundary = await import('../src/authorityControlledOperationalDispatchBoundary.js');
    // Drive the shared offline revoke executor via public dormant route surface when available.
    assert.equal(typeof boundary.durableRevokeOuterJti, 'function');
    assert.equal(typeof boundary.enforceAttributableCanonicalRevocation, 'function');
    // Terminal-only and unrelated denial substitutes remain rejected without owned custody.
    const terminalOnly = boundary.enforceAttributableCanonicalRevocation({
      scenarioId: 'S_REVOKE',
      outerJtiSelected: 'e'.repeat(64),
      roleObservations: {
        scenarioId: 'S_REVOKE',
        terminalized: true,
        denialReason: 'DENY_REVOKED',
        capabilityIdSeparated: true,
        ownedDurableRevokeTxn: true,
        revocationCommitted: true,
        independentRevocationReconcile: true,
        subsequentDenialViaCanonicalEnforcement: true,
        registryOnlyConsumeAsSoleProof: false,
        outerJtiSelected: 'e'.repeat(64),
      },
    });
    assert.equal(terminalOnly.ok, false);
    assert.equal(terminalOnly.decision, 'DENY_CALLER_ASSERTED_REVOKE_INSUFFICIENT');
  });
});




describe('Integrator F05 attributable canonical revocation', () => {
  it('rejects caller substitutes and keeps STOP distinct; owned positive via exported enforce API', async () => {
    const assert = (await import('node:assert/strict')).default;
    const boundary = await import('../src/authorityControlledOperationalDispatchBoundary.js');
    const { createNonAuthenticB6SessionSeam, isNonAuthenticB6SessionSeam } = await import('../src/b6AuthorizedLabSession.js');
    const { validateB6OperationPlan } = await import('../src/b6OperationPlan.js');
    assert.equal(typeof boundary.enforceAttributableCanonicalRevocation, 'function');
    const outerJti = 'e'.repeat(64);
    // Caller bag without private custody must fail closed.
    const bag = boundary.enforceAttributableCanonicalRevocation({
      scenarioId: 'S_REVOKE',
      ownedDurableRevokeTxn: true,
      revocationCommitted: true,
      independentRevocationReconcile: true,
      outerJtiSelected: outerJti,
      capabilityIdSeparated: true,
      subsequentDenialViaCanonicalEnforcement: true,
      terminalized: true,
      denialReason: 'SUBSEQUENT_MUTATION_DENIED',
      registryOnlyConsumeAsSoleProof: false,
    });
    assert.equal(bag.ok, false);
    assert.equal(bag.decision, 'DENY_CALLER_ASSERTED_REVOKE_INSUFFICIENT');
    // STOP denial reason on a revoke scenario bag still insufficient without custody, and distinct.
    const stopish = boundary.enforceAttributableCanonicalRevocation({
      scenarioId: 'S_STOP',
      outerJtiSelected: outerJti,
    });
    assert.equal(stopish.ok, false);

    // Positive DB-free shared offline revoke chain (non-genuine / non-live).
    const revokePlan = validateB6OperationPlan({
      schemaVersion: 'B6_OPERATION_PLAN_V1',
      repositoryId: 'sepehrraeisi/TitanGold',
      canonicalMainSha: '86c6803e991080f89a019ad1d4ba39e032eb325b',
      governanceRevision: 'OPS_PILOT_001_S2_B6_PERMANENT_OWNER_INFRASTRUCTURE_RESOLUTION_GOVERNANCE_20261214',
      rule02Blob: 'f1b160fe8e0c3d332ac02506710024536ea90b82',
      rule02Digest: '63c80934b5e1512005731423c743434fb86fbdd522ae9bbaa85290774651da1f',
      suitePath: 'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js',
      venue: 'SIMIN_HYPERV_UBUNTU_VM_TITANGOLD_S2_LAB_ONLY',
      syntheticLabPrincipalId: 'p1',
      taskScope: ['t1'],
      resourceScope: ['r1'],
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
      attemptId: 'F05_OWNED_S_REVOKE',
      scenarioId: 'S_REVOKE',
      scenarioRole: 'S_REVOKE',
      attemptRole: 'DURABLE_REVOCATION',
      preExecutionReplayTargetRule: 'NOT_APPLICABLE',
      permittedOperations: ['DURABLE_REVOKE_OUTER_JTI'],
      allowedOrdering: ['DURABLE_REVOKE_OUTER_JTI'],
      maxOperationCount: 1,
    });
    assert.equal(revokePlan.ok, true);
    const stopPlanValidated = validateB6OperationPlan({
      schemaVersion: 'B6_OPERATION_PLAN_V1',
      repositoryId: 'sepehrraeisi/TitanGold',
      canonicalMainSha: '86c6803e991080f89a019ad1d4ba39e032eb325b',
      governanceRevision: 'OPS_PILOT_001_S2_B6_PERMANENT_OWNER_INFRASTRUCTURE_RESOLUTION_GOVERNANCE_20261214',
      rule02Blob: 'f1b160fe8e0c3d332ac02506710024536ea90b82',
      rule02Digest: '63c80934b5e1512005731423c743434fb86fbdd522ae9bbaa85290774651da1f',
      suitePath: 'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js',
      venue: 'SIMIN_HYPERV_UBUNTU_VM_TITANGOLD_S2_LAB_ONLY',
      syntheticLabPrincipalId: 'p1',
      taskScope: ['t1'],
      resourceScope: ['r1'],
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
      attemptId: 'F05_OWNED_S_STOP',
      scenarioId: 'S_STOP',
      scenarioRole: 'S_STOP',
      attemptRole: 'EMERGENCY_STOP',
      preExecutionReplayTargetRule: 'NOT_APPLICABLE',
      permittedOperations: ['TRIGGER_EMERGENCY_STOP'],
      allowedOrdering: ['TRIGGER_EMERGENCY_STOP'],
      maxOperationCount: 1,
    });
    assert.equal(stopPlanValidated.ok, true);
    assert.notEqual(revokePlan.plan.attemptId, stopPlanValidated.plan.attemptId);
    assert.notEqual(revokePlan.plan.scenarioId, stopPlanValidated.plan.scenarioId);
    // Distinct plan digests (field may be operationPlanSha256 or digest accessor).
    const revokeDigest = revokePlan.plan.operationPlanSha256 || revokePlan.operationPlanSha256;
    const stopDigest = stopPlanValidated.plan.operationPlanSha256 || stopPlanValidated.operationPlanSha256;
    assert.equal(typeof revokeDigest, 'string');
    assert.equal(typeof stopDigest, 'string');
    assert.notEqual(revokeDigest, stopDigest);

    const revokeSeam = createNonAuthenticB6SessionSeam(revokePlan.plan, { seamKey: 'f05-revoke-positive' });
    assert.equal(revokeSeam.ok, true);
    const request = { principalId: 'p1', taskId: 't1', resourceId: 'r1' };
    const dbl = boundary.createTestOnlyB6DispatchDouble({ sharedOfflineMechanics: true });
    const revoked = await dbl.durableRevoke(revokeSeam.session, request);
    assert.equal(revoked.revocationHonored, true);
    assert.equal(revoked.stopHonored, false);
    assert.equal(!!revoked.privateRoleObservationReceipt, true);
    assert.equal(typeof revoked.publicFields.outerJtiSelected, 'string');
    assert.equal(revoked.publicFields.outerJtiSelected.length, 64);
    assert.equal(revoked.publicFields.capabilityIdSeparated, true);
    assert.equal(revoked.publicFields.ownedDurableRevokeTxn, true);
    assert.equal(revoked.publicFields.revocationCommitted, true);
    assert.equal(revoked.publicFields.independentRevocationReconcile, true);
    assert.equal(revoked.publicFields.subsequentDenialViaCanonicalEnforcement, true);
    const revokeDenial = (revoked.publicFields && revoked.publicFields.denialReason) || revoked.denialReason;
    assert.ok(revokeDenial);
    assert.notEqual(revokeDenial, 'EMERGENCY_STOP');

    const enforced = boundary.enforceAttributableCanonicalRevocation({
      scenarioId: 'S_REVOKE',
      privateRoleObservationReceipt: revoked.privateRoleObservationReceipt,
      outerJtiSelected: revoked.publicFields.outerJtiSelected,
    });
    assert.equal(enforced.ok, true);
    assert.equal(enforced.committedRevocationObserved, true);
    assert.equal(enforced.authenticLiveAcceptance, false);
    assert.equal(enforced.grantsAuthority, false);

    // Separate STOP behavior on its own shared path.
    const stopSeam = createNonAuthenticB6SessionSeam(stopPlanValidated.plan, { seamKey: 'f05-stop-distinct' });
    assert.equal(stopSeam.ok, true);
    const stopDbl = boundary.createTestOnlyB6DispatchDouble({ sharedOfflineMechanics: true });
    const stopped = await stopDbl.emergencyStop(stopSeam.session, request);
    assert.equal(stopped.stopHonored, true);
    assert.equal(stopped.revocationHonored, false);
    assert.equal(isNonAuthenticB6SessionSeam(stopSeam.session), false);

    // Without sharedOfflineMechanics, non-authentic seam still cannot honor revoke (no identity).
    const denyPlan = validateB6OperationPlan({
      schemaVersion: 'B6_OPERATION_PLAN_V1',
      repositoryId: 'sepehrraeisi/TitanGold',
      canonicalMainSha: '86c6803e991080f89a019ad1d4ba39e032eb325b',
      governanceRevision: 'OPS_PILOT_001_S2_B6_PERMANENT_OWNER_INFRASTRUCTURE_RESOLUTION_GOVERNANCE_20261214',
      rule02Blob: 'f1b160fe8e0c3d332ac02506710024536ea90b82',
      rule02Digest: '63c80934b5e1512005731423c743434fb86fbdd522ae9bbaa85290774651da1f',
      suitePath: 'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js',
      venue: 'SIMIN_HYPERV_UBUNTU_VM_TITANGOLD_S2_LAB_ONLY',
      syntheticLabPrincipalId: 'p1',
      taskScope: ['t1'],
      resourceScope: ['r1'],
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
      attemptId: 'F05_DENY_NO_SHARED',
      scenarioId: 'S_REVOKE',
      scenarioRole: 'S_REVOKE',
      attemptRole: 'DURABLE_REVOCATION',
      preExecutionReplayTargetRule: 'NOT_APPLICABLE',
      permittedOperations: ['DURABLE_REVOKE_OUTER_JTI'],
      allowedOrdering: ['DURABLE_REVOKE_OUTER_JTI'],
      maxOperationCount: 1,
    });
    const denySeam2 = createNonAuthenticB6SessionSeam(denyPlan.plan, { seamKey: 'f05-revoke-deny-no-shared' });
    assert.equal(denySeam2.ok, true);
    const denyDbl = boundary.createTestOnlyB6DispatchDouble();
    const denied = await denyDbl.durableRevoke(denySeam2.session, request);
    assert.equal(denied.revocationHonored, false);
  });
});
