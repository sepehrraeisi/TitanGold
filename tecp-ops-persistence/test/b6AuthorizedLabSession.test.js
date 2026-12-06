import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  admitB6SessionAction,
  bindPersistedIdentifiersFromCanonicalDb,
  captureB6TerminalEvidenceSnapshot,
  createB6AuthorizedLabSession,
  createNonAuthenticB6SessionSeam,
  createTestOnlyB6SessionFixture,
  getB6SessionIdentity,
  getB6SessionPlan,
  getCommittedOperationalReplaySeedRecord,
  retainCommittedOperationalReplaySeedRecord,
  invalidateB6AuthorizedLabSession,
  isB6SessionInFlight,
  isLiveB6AuthorizedLabSession,
  isNonAuthenticB6SessionSeam,
  readB6TerminalEvidenceSnapshot,
  triggerB6SessionEmergencyStop,
  withB6AdmittedInFlight,
} from '../src/b6AuthorizedLabSession.js';
import { validateB6OperationPlan } from '../src/b6OperationPlan.js';
import {
  __testOnlyMintB6VerifierIssuedCapability,
  classifyB6ConsumptionTrust,
  getVerifierIssuedCapabilityTrustClass,
  isGenuineConsumedB6Provenance,
  verifierIssuedCapabilityAuthorizesLiveSubprocess,
} from '../scripts/s2Tier3OwnerCapabilityVerifier.js';

const basePlan = () => ({
  schemaVersion: 'B6_OPERATION_PLAN_V1',
  repositoryId: 'sepehrraeisi/TitanGold',
  canonicalMainSha: '57422305a7db3b035131bf3541704bad92840e57',
  governanceRevision: 'OPS_PILOT_001_S2_B6_R2_EXACT_THIRTEEN_FILE_GOVERNANCE_20261129',
  rule02Blob: '14af10516cf0eefd924a9c8d9ce917b88caf1afb',
  rule02Digest: '54fa5171fe88c1501fe7fb15184cf75d77668676cb3f8558217e4c6693300692',
  suitePath: 'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js',
  venue: 'SIMIN_HYPERV_UBUNTU_VM_TITANGOLD_S2_LAB_ONLY',
  attemptId: 'b6-offline-attempt-001',
  scenarioId: 'P_BIND_RELEASE',
  scenarioRole: 'P_BIND_RELEASE',
  attemptRole: 'POSITIVE_BIND_RELEASE',
  preExecutionReplayTargetRule: 'NOT_APPLICABLE',
  syntheticLabPrincipalId: 'synthetic-lab-principal-b6',
  taskScope: ['task-b6-1'],
  resourceScope: ['resource-b6-1'],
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
  exp: Date.now() + 600_000,
  expectedNegativeBoundaries: [{
    scenarioId: 'DENY_WRONG_PRINCIPAL',
    consumesAttempt: true,
    authorization: 'INCLUDED_IN_GRANT_BUDGET',
  }],
  workerMcpProductionAuthority: 'DENY',
});

function plan() {
  return validateB6OperationPlan(basePlan());
}

const request = {
  action: 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT',
  principalId: 'synthetic-lab-principal-b6',
  taskId: 'task-b6-1',
  resourceId: 'resource-b6-1',
};

describe('b6AuthorizedLabSession security', () => {
  it('T01_T03_T05_old_test_only_promotion_cannot_mint_genuine_provenance', () => {
    const verifierUrl = new URL('../scripts/s2Tier3OwnerCapabilityVerifier.js', import.meta.url);
    const source = readFileSync(fileURLToPath(verifierUrl), 'utf8');
    assert.equal(source.includes('function createGenuineConsumedB6Provenance'), false);
    assert.equal(source.includes('createGenuineConsumedB6Provenance'), false);
    const mintStart = source.indexOf('function __testOnlyMintB6VerifierIssuedCapability');
    const mintEnd = source.indexOf('function evaluateB6CapabilityLiveEligibilityFromGovernance');
    const mintBody = source.slice(mintStart, mintEnd);
    assert.equal(mintBody.includes('OWNER_INSTALLED'), false);
    assert.equal(mintBody.includes('TEST_ONLY'), true);
    const minted = __testOnlyMintB6VerifierIssuedCapability({
      purpose: 'S2_B6_OWNER_AUTHORIZED_DISPOSABLE_MUTATION_V1',
      suitePath: 'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js',
      operationPlanSha256: 'a'.repeat(64),
    });
    assert.equal(getVerifierIssuedCapabilityTrustClass(minted), 'TEST_ONLY');
    assert.equal(verifierIssuedCapabilityAuthorizesLiveSubprocess(minted), false);
    assert.equal(isGenuineConsumedB6Provenance(minted), false);
    const lookalike = {
      kind: 'B6_CONSUMED_OUTER_GRANT_PROVENANCE_V1',
      authenticConsumedB6Grant: true,
      reusable: false,
      testOnly: false,
      operationPlanSha256: plan().operationPlanSha256,
    };
    assert.equal(isGenuineConsumedB6Provenance(lookalike), false);
    assert.equal(classifyB6ConsumptionTrust('TEST_ONLY', true), 'PERMANENTLY_NON_AUTHENTIC');
    assert.equal(classifyB6ConsumptionTrust('OWNER_INSTALLED', true), 'GENUINE_ELIGIBLE');
    assert.equal(classifyB6ConsumptionTrust('OWNER_INSTALLED', false), 'DENY');
    const session = createB6AuthorizedLabSession({
      plan: plan().plan,
      genuineConsumedProvenance: minted,
    });
    assert.equal(session.ok, false);
    assert.equal(isLiveB6AuthorizedLabSession(minted), false);
  });

  it('T02_T07_T24_denies_unbranded_provenance_caller_clock_and_test_fixtures', () => {
    const validated = plan();
    assert.equal(createB6AuthorizedLabSession({
      plan: validated.plan,
      genuineConsumedProvenance: null,
    }).ok, false);
    assert.equal(createB6AuthorizedLabSession({
      plan: validated.plan,
      genuineConsumedProvenance: createTestOnlyB6SessionFixture(),
    }).decision, 'DENY_TEST_ONLY_PROVENANCE');
    const clockDenied = createB6AuthorizedLabSession({
      plan: validated.plan,
      genuineConsumedProvenance: { testOnly: false },
      trustedClock: { nowMs: () => 0 },
    });
    assert.equal(clockDenied.decision, 'DENY_CALLER_CLOCK');
    const seamClock = createNonAuthenticB6SessionSeam(validated.plan, {
      clock: { nowMs: () => 1 },
    });
    assert.equal(seamClock.decision, 'DENY_CALLER_CLOCK');
  });

  it('T14_T15_T25_T26_T27_seam_enforces_order_scope_budget_stop_and_is_not_live', () => {
    const validated = plan();
    const wide = validateB6OperationPlan({ ...basePlan(), maxOperationCount: 8, attemptId: 'b6-scope' });
    const scoped = createNonAuthenticB6SessionSeam(wide.plan, { seamKey: 'seam-scope' });
    assert.equal(admitB6SessionAction(scoped.session, { ...request, principalId: 'other' }).decision, 'DENY_SCOPE_VIOLATION');
    assert.equal(admitB6SessionAction(scoped.session, { ...request, taskId: 'other-task' }).decision, 'DENY_SCOPE_VIOLATION');
    assert.equal(admitB6SessionAction(scoped.session, { ...request, resourceId: 'other-resource' }).decision, 'DENY_SCOPE_VIOLATION');
    const created = createNonAuthenticB6SessionSeam(validated.plan, { seamKey: 'seam-a' });
    assert.equal(created.ok, true);
    assert.equal(created.authentic, false);
    assert.equal(isLiveB6AuthorizedLabSession(created.session), false);
    assert.equal(isNonAuthenticB6SessionSeam(created.session), true);
    const duplicate = createNonAuthenticB6SessionSeam(validated.plan, { seamKey: 'seam-a' });
    assert.equal(duplicate.decision, 'DENY_DUPLICATE_SESSION');
    const session = created.session;
    const bind = admitB6SessionAction(session, request);
    assert.equal(bind.ok, true);
    const badOrder = admitB6SessionAction(session, request);
    assert.equal(badOrder.decision, 'DENY_ORDER_VIOLATION');
    assert.equal(triggerB6SessionEmergencyStop(session), true);
    assert.equal(isNonAuthenticB6SessionSeam(session), false);
    assert.equal(isLiveB6AuthorizedLabSession(session), false);
    assert.equal(invalidateB6AuthorizedLabSession(session, 'AGAIN'), false);
    const callerIds = bindPersistedIdentifiersFromCanonicalDb(session, {
      canonicalDbResult: {
        leaseId: 'L1', taskId: 'task-b6-1', claimId: 'C1', fencingEpoch: 1,
      },
    });
    assert.equal(callerIds.decision, 'DENY_CALLER_PERSISTED_IDS');
    const budgetPlan = validateB6OperationPlan({ ...basePlan(), maxOperationCount: 2, attemptId: 'b6-budget' });
    const budgetSeam = createNonAuthenticB6SessionSeam(budgetPlan.plan, { seamKey: 'seam-budget' });
    assert.equal(admitB6SessionAction(budgetSeam.session, request).ok, true);
    assert.equal(admitB6SessionAction(budgetSeam.session, {
      ...request,
      action: 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT',
    }).ok, true);
    const budget = admitB6SessionAction(budgetSeam.session, {
      ...request,
      action: 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT',
    });
    assert.equal(budget.decision, 'DENY_BUDGET_EXCEEDED');
  });

  it('T13_in_flight_lease_is_private_and_held_across_await', async () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/b6AuthorizedLabSession.js', import.meta.url)),
      'utf8',
    );
    assert.equal(source.includes('export function releaseB6InFlightLease'), false);
    assert.equal(source.includes('releaseB6InFlightLease'), false);
    const validated = validateB6OperationPlan({ ...basePlan(), maxOperationCount: 4, attemptId: 'b6-flight' });
    const created = createNonAuthenticB6SessionSeam(validated.plan, { seamKey: 'seam-flight' });
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const pending = withB6AdmittedInFlight(created.session, request, async () => {
      assert.equal(isB6SessionInFlight(created.session), true);
      const concurrent = admitB6SessionAction(created.session, {
        ...request,
        action: 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT',
      });
      assert.equal(concurrent.decision, 'DENY_CONCURRENCY');
      await gate;
      return Object.freeze({ ok: true });
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(isB6SessionInFlight(created.session), true);
    release();
    const finished = await pending;
    assert.equal(finished.ok, true);
    assert.equal(isB6SessionInFlight(created.session), false);
    const next = admitB6SessionAction(created.session, {
      ...request,
      action: 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT',
    });
    assert.equal(next.ok, true);
  });

  it('T02_session_source_uses_only_the_canonical_emergency_stop', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/b6AuthorizedLabSession.js', import.meta.url)),
      'utf8',
    );
    assert.equal(source.includes('createOperationalEmergencyStop'), true);
    assert.equal(source.includes('createEmergencyStopController'), false);
    assert.equal(source.includes('Minimal internal controller'), false);
    assert.equal(source.includes('markGenuineConsumedB6Provenance'), false);
  });

  it('REQA-006 terminal snapshot is kept after invalidation and does not authorize', () => {
    const validated = validateB6OperationPlan({ ...basePlan(), attemptId: 'b6-terminal-snap', maxOperationCount: 2 });
    const created = createNonAuthenticB6SessionSeam(validated.plan, { seamKey: 'terminal-snap' });
    assert.equal(created.ok, true);
    const snap = captureB6TerminalEvidenceSnapshot(created.session);
    assert.equal(snap.kind, 'B6_TERMINAL_EVIDENCE_SNAPSHOT');
    assert.equal(snap.authorization, false);
    assert.equal(snap.authenticAuthority, false);
    assert.equal(snap.attemptId, 'b6-terminal-snap');
    assert.equal(snap.operationPlanSha256, validated.operationPlanSha256);
    assert.equal(snap.maxOperationCount, 2);
    assert.equal(invalidateB6AuthorizedLabSession(created.session, 'SNAP_TEST'), true);
    assert.equal(getB6SessionPlan(created.session), null);
    assert.equal(getB6SessionIdentity(created.session), null);
    assert.equal(isLiveB6AuthorizedLabSession(created.session), false);
    assert.equal(readB6TerminalEvidenceSnapshot(created.session), snap);
    assert.equal(captureB6TerminalEvidenceSnapshot(created.session), snap);
    assert.equal(readB6TerminalEvidenceSnapshot(created.session).attemptId, 'b6-terminal-snap');
  });

  it('frozen plan carries pre-execution scenario fields and private seed custody stays off the digest', () => {
    const validated = plan();
    const created = createNonAuthenticB6SessionSeam(validated.plan, { seamKey: 'frozen-fields' });
    const frozen = getB6SessionPlan(created.session);
    assert.equal(frozen.scenarioId, 'P_BIND_RELEASE');
    assert.equal(frozen.scenarioRole, 'P_BIND_RELEASE');
    assert.equal(frozen.attemptRole, 'POSITIVE_BIND_RELEASE');
    assert.equal(frozen.preExecutionReplayTargetRule, 'NOT_APPLICABLE');
    assert.equal(Object.prototype.hasOwnProperty.call(frozen, 'replayTargetPresentationCommitment'), false);
    const digestBefore = validated.operationPlanSha256;
    assert.equal(retainCommittedOperationalReplaySeedRecord(created.session, {
      presentationId: 'seed-should-not-stick',
      presentationIdCommitment: 'ab'.repeat(32),
      committed: true,
      operationPlanSha256: digestBefore,
      attemptId: frozen.attemptId,
      seedAction: 'COMMITTED_OPERATIONAL_REPLAY_SEED',
    }).decision, 'DENY_WRONG_SCENARIO');
    assert.equal(getB6SessionPlan(created.session).preExecutionReplayTargetRule, 'NOT_APPLICABLE');
  });

  it('R session admits seed then probe only after committed custody, and stop does not reactivate', () => {
    const validated = validateB6OperationPlan({
      ...basePlan(),
      attemptId: 'b6-session-r',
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
      maxOperationCount: 4,
    });
    assert.equal(validated.ok, true);
    const created = createNonAuthenticB6SessionSeam(validated.plan, { seamKey: 'session-r' });
    const seedRequest = {
      action: 'COMMITTED_OPERATIONAL_REPLAY_SEED',
      principalId: 'synthetic-lab-principal-b6',
      taskId: 'task-b6-1',
      resourceId: 'resource-b6-1',
    };
    assert.equal(admitB6SessionAction(created.session, {
      ...seedRequest,
      action: 'COMMITTED_OPERATIONAL_REPLAY_PROBE',
    }).decision, 'DENY_ORDER_VIOLATION');
    assert.equal(admitB6SessionAction(created.session, seedRequest).ok, true);
    assert.equal(admitB6SessionAction(created.session, {
      ...seedRequest,
      action: 'COMMITTED_OPERATIONAL_REPLAY_PROBE',
    }).decision, 'DENY_DEFAULT_FAIL_CLOSED');
    const retained = retainCommittedOperationalReplaySeedRecord(created.session, {
      presentationId: 'lab-private-preimage',
      presentationIdCommitment: 'cd'.repeat(32),
      presentationBindingCommitment: 'ef'.repeat(32),
      presentationBinding: { action: 'COMMITTED_OPERATIONAL_REPLAY_SEED' },
      committed: true,
      operationPlanSha256: validated.operationPlanSha256,
      attemptId: 'b6-session-r',
      seedAction: 'COMMITTED_OPERATIONAL_REPLAY_SEED',
    });
    assert.equal(retained.decision, 'SEED_RETAINED');
    const stored = getCommittedOperationalReplaySeedRecord(created.session);
    assert.equal(stored.presentationId, 'lab-private-preimage');
    assert.equal(stored.committed, true);
    assert.equal(admitB6SessionAction(created.session, {
      ...seedRequest,
      action: 'COMMITTED_OPERATIONAL_REPLAY_PROBE',
    }).ok, true);
    const stopPlan = validateB6OperationPlan({
      ...basePlan(),
      attemptId: 'b6-session-stop',
      scenarioId: 'S_STOP',
      scenarioRole: 'S_STOP',
      attemptRole: 'EMERGENCY_STOP',
      permittedOperations: ['TRIGGER_EMERGENCY_STOP'],
      allowedOrdering: ['TRIGGER_EMERGENCY_STOP'],
      maxOperationCount: 1,
    });
    const stopped = createNonAuthenticB6SessionSeam(stopPlan.plan, { seamKey: 'session-stop' });
    assert.equal(triggerB6SessionEmergencyStop(stopped.session), true);
    assert.equal(isNonAuthenticB6SessionSeam(stopped.session), false);
    assert.equal(admitB6SessionAction(stopped.session, {
      action: 'TRIGGER_EMERGENCY_STOP',
      principalId: 'synthetic-lab-principal-b6',
      taskId: 'task-b6-1',
      resourceId: 'resource-b6-1',
    }).ok, false);
    assert.equal(invalidateB6AuthorizedLabSession(stopped.session, 'REACTIVATE'), false);
  });
});
