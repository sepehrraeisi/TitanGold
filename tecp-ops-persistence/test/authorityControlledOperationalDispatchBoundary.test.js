import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  B6_ACCEPTANCE_STRUCTURAL,
  B6_GENUINE_COMPOSITION_STEPS,
  bindTaskClaimLeaseWithAudit,
  createTestOnlyB6DispatchDouble,
  getAuthorityControlledBoundaryContract,
  getAuthorityControlledPersistedBindings,
  isTestOnlyB6DispatchDouble,
  releaseTaskClaimLeaseWithAudit,
} from '../src/authorityControlledOperationalDispatchBoundary.js';
import {
  createNonAuthenticB6SessionSeam,
  isB6SessionInFlight,
  isLiveB6AuthorizedLabSession,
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
    leaseIdempotencyBindingRules: {},
    exp: Date.now() + 600000,
    expectedNegativeBoundaries: [],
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
    assert.equal(bound.ok, true, JSON.stringify(bound.reasons));
    assert.equal(bound.testOnly, true);
    assert.equal(bound.authenticLiveAcceptance, false);
    assert.equal(bound.acceptanceClass, B6_ACCEPTANCE_STRUCTURAL);
    const stored = getAuthorityControlledPersistedBindings(seam.session);
    assert.equal(stored.testOnly, true);
    assert.equal(stored.authentic, false);
    assert.match(stored.leaseId, /^b6-internal-lease-/);
    const released = await dbl.release(seam.session, request);
    assert.equal(released.ok, true, JSON.stringify(released.reasons));
    assert.equal(released.result.distinctTransaction, true);
    assert.equal(released.result.freshContext, true);
    assert.equal(released.authenticMutationAuthority, false);
    const liveRelease = await releaseTaskClaimLeaseWithAudit(seam.session, request);
    assert.equal(liveRelease.decision, 'DENY_SESSION');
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
    const dbl = createTestOnlyB6DispatchDouble({ commitThrows: true });
    const uncertain = await dbl.bind(seam.session, request);
    assert.equal(uncertain.decision, 'COMMIT_OUTCOME_UNCERTAIN');
    assert.equal(uncertain.commitAttempts, 1);
    const text = JSON.stringify(uncertain);
    assert.equal(text.includes('COMMIT_THREW'), false);
    assert.equal(text.includes('Error:'), false);
    assert.equal(dbl.commitAttempts(), 1);
    const again = await dbl.bind(seam.session, request);
    assert.equal(again.ok, false);
    assert.equal(dbl.commitAttempts(), 1);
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
    assert.equal(bound.ok, true);
    assert.equal(isB6SessionInFlight(seam.session), false);
  });
});
