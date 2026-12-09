import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  B6_OPERATION_PLAN_DECISIONS,
  assertPlanDigestBinding,
  computeOperationPlanSha256,
  encodeB6OperationId,
  validateB6OperationPlan,
} from '../src/b6OperationPlan.js';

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
  expectedNegativeBoundaries: [
    {
      scenarioId: 'DENY_WRONG_PRINCIPAL',
      consumesAttempt: true,
      authorization: 'INCLUDED_IN_GRANT_BUDGET',
    },
    {
      scenarioId: 'DENY_REPLAY',
      consumesAttempt: true,
      authorization: 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED',
    },
  ],
  workerMcpProductionAuthority: 'DENY',
});

describe('b6OperationPlan offline contract', () => {
  it('T23 validates canonical plan and digest binding', () => {
    const validated = validateB6OperationPlan(basePlan());
    assert.equal(validated.ok, true);
    const digest = validated.operationPlanSha256;
    assert.match(digest, /^[0-9a-f]{64}$/);
    assert.equal(computeOperationPlanSha256(validated.plan), digest);
    assert.equal(assertPlanDigestBinding(validated.plan, digest).ok, true);
    assert.equal(assertPlanDigestBinding(validated.plan, '0'.repeat(64)).ok, false);
    assert.throws(() => { validated.plan.taskScope.push('extra-task'); });
    assert.throws(() => { validated.plan.exp = 1; });
  });

  it('T23 rejects unknown fields, suffix suite paths, and unsupported actions', () => {
    assert.equal(
      validateB6OperationPlan({ ...basePlan(), extra: true }).decision,
      B6_OPERATION_PLAN_DECISIONS.DENY_UNKNOWN_FIELD,
    );
    assert.equal(
      validateB6OperationPlan({ ...basePlan(), permittedOperations: ['EVIL'] }).decision,
      B6_OPERATION_PLAN_DECISIONS.DENY_UNSUPPORTED_ACTION,
    );
    assert.equal(
      validateB6OperationPlan({
        ...basePlan(),
        suitePath: 'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js.suffix',
      }).decision,
      B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION,
    );
  });

  it('encodeB6OperationId is deterministic and length-prefixed', () => {
    const left = encodeB6OperationId(['BIND', 'task-b6-1']);
    const right = encodeB6OperationId(['BIND', 'task-b6-1']);
    assert.equal(left, right);
    assert.match(left, /^b6op1_/);
    assert.notEqual(encodeB6OperationId(['AB', 'C']), encodeB6OperationId(['A', 'BC']));
  });

  it('T23_semantic_lease_rules_and_negative_scenarios_fail_closed', () => {
    assert.equal(
      validateB6OperationPlan({ ...basePlan(), leaseIdempotencyBindingRules: { bindKey: 'canonical' } }).ok,
      false,
    );
    assert.equal(
      validateB6OperationPlan({
        ...basePlan(),
        leaseIdempotencyBindingRules: {
          ...basePlan().leaseIdempotencyBindingRules,
          failedAttemptsConsumeBudget: false,
        },
      }).decision,
      B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION,
    );
    assert.equal(
      validateB6OperationPlan({ ...basePlan(), expectedNegativeBoundaries: ['DENY_WRONG_PRINCIPAL'] }).ok,
      false,
    );
    assert.equal(
      validateB6OperationPlan({
        ...basePlan(),
        expectedNegativeBoundaries: [{
          scenarioId: 'DENY_WRONG_PRINCIPAL',
          consumesAttempt: false,
          authorization: 'INCLUDED_IN_GRANT_BUDGET',
        }],
      }).reasons.includes('FAILED_ATTEMPTS_MUST_COUNT'),
      true,
    );
    assert.equal(
      validateB6OperationPlan({ ...basePlan(), workerMcpProductionAuthority: 'ALLOW' }).reasons.includes('WORKER_MCP_MUST_DENY'),
      true,
    );
  });

  it('RBS schema rejects unknown, duplicate, wrong combo, expired, caller authority, and post-execution hashes', () => {
    const validated = validateB6OperationPlan(basePlan());
    assert.equal(validated.ok, true);
    assert.equal(validated.plan.scenarioId, 'P_BIND_RELEASE');
    assert.equal(validated.plan.preExecutionReplayTargetRule, 'NOT_APPLICABLE');
    assert.equal(Object.prototype.hasOwnProperty.call(validated.plan, 'replayTargetPresentationCommitment'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(validated.plan, 'observationDigest'), false);
    assert.equal(
      validateB6OperationPlan({ ...basePlan(), replayTargetPresentationCommitment: 'ab'.repeat(32) }).decision,
      B6_OPERATION_PLAN_DECISIONS.DENY_UNKNOWN_FIELD,
    );
    assert.equal(
      validateB6OperationPlan({ ...basePlan(), observationDigest: 'cd'.repeat(32) }).decision,
      B6_OPERATION_PLAN_DECISIONS.DENY_UNKNOWN_FIELD,
    );
    assert.equal(
      validateB6OperationPlan(basePlan(), { callerAuthority: true }).decision,
      B6_OPERATION_PLAN_DECISIONS.DENY_CALLER_AUTHORITY,
    );
    assert.equal(
      validateB6OperationPlan({
        ...basePlan(),
        preExecutionReplayTargetRule: 'ab'.repeat(32),
      }).decision,
      B6_OPERATION_PLAN_DECISIONS.DENY_CALLER_AUTHORITY,
    );
    assert.equal(
      validateB6OperationPlan({ ...basePlan(), exp: 5 }, { nowMs: 10 }).decision,
      B6_OPERATION_PLAN_DECISIONS.DENY_EXPIRED,
    );
    assert.equal(
      validateB6OperationPlan({
        ...basePlan(),
        permittedOperations: ['BIND_TASK_CLAIM_LEASE_WITH_AUDIT', 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT'],
      }).ok,
      false,
    );
    assert.equal(
      validateB6OperationPlan({
        ...basePlan(),
        scenarioId: 'R_REPLAY',
        scenarioRole: 'R_REPLAY',
        attemptRole: 'COMMITTED_OPERATIONAL_REPLAY',
        preExecutionReplayTargetRule: 'NOT_APPLICABLE',
        permittedOperations: [
          'COMMITTED_OPERATIONAL_REPLAY_SEED',
          'COMMITTED_OPERATIONAL_REPLAY_PROBE',
        ],
        allowedOrdering: [
          'COMMITTED_OPERATIONAL_REPLAY_SEED',
          'COMMITTED_OPERATIONAL_REPLAY_PROBE',
        ],
      }).reasons.includes('R_REPLAY_REQUIRES_PRE_EXEC_SEED_TARGET_RULE'),
      true,
    );
    const replay = validateB6OperationPlan({
      ...basePlan(),
      attemptId: 'b6-plan-r',
      scenarioId: 'R_REPLAY',
      scenarioRole: 'R_REPLAY',
      attemptRole: 'COMMITTED_OPERATIONAL_REPLAY',
      preExecutionReplayTargetRule: 'PROBE_TARGETS_IMMEDIATELY_PRECEDING_IN_SESSION_SEED',
      permittedOperations: [
        'COMMITTED_OPERATIONAL_REPLAY_SEED',
        'COMMITTED_OPERATIONAL_REPLAY_PROBE',
      ],
      allowedOrdering: [
        'COMMITTED_OPERATIONAL_REPLAY_PROBE',
        'COMMITTED_OPERATIONAL_REPLAY_SEED',
      ],
      maxOperationCount: 2,
    });
    assert.equal(replay.decision, B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_ORDERING);
    const replayOk = validateB6OperationPlan({
      ...basePlan(),
      attemptId: 'b6-plan-r-ok',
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
    assert.equal(replayOk.ok, true);
    assert.equal(replayOk.plan.scenarioRole, 'R_REPLAY');
    const rollback = validateB6OperationPlan({
      ...basePlan(),
      attemptId: 'b6-plan-b',
      scenarioId: 'B_ROLLBACK',
      scenarioRole: 'B_ROLLBACK',
      attemptRole: 'VERIFIED_BOUNDED_ROLLBACK',
      preExecutionReplayTargetRule: 'NOT_APPLICABLE',
      permittedOperations: ['FAILURE_ROLLBACK_BOUNDED_MUTATION'],
      allowedOrdering: ['FAILURE_ROLLBACK_BOUNDED_MUTATION'],
      maxOperationCount: 1,
    });
    assert.equal(rollback.ok, true);
    const stop = validateB6OperationPlan({
      ...basePlan(),
      attemptId: 'b6-plan-s-stop',
      scenarioId: 'S_STOP',
      scenarioRole: 'S_STOP',
      attemptRole: 'EMERGENCY_STOP',
      permittedOperations: ['TRIGGER_EMERGENCY_STOP'],
      allowedOrdering: ['TRIGGER_EMERGENCY_STOP'],
      maxOperationCount: 1,
    });
    assert.equal(stop.ok, true);
    const revoke = validateB6OperationPlan({
      ...basePlan(),
      attemptId: 'b6-plan-s-revoke',
      scenarioId: 'S_REVOKE',
      scenarioRole: 'S_REVOKE',
      attemptRole: 'DURABLE_REVOCATION',
      permittedOperations: ['DURABLE_REVOKE_OUTER_JTI'],
      allowedOrdering: ['DURABLE_REVOKE_OUTER_JTI'],
      maxOperationCount: 1,
    });
    assert.equal(revoke.ok, true);
    assert.notEqual(stop.operationPlanSha256, revoke.operationPlanSha256);
  });
});
