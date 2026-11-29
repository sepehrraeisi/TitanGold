import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  B6_OPERATION_PLAN_DECISIONS,
  B6_PERMITTED_ACTIONS,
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
  syntheticLabPrincipalId: 'synthetic-lab-principal-b6',
  taskScope: ['task-b6-1'],
  resourceScope: ['resource-b6-1'],
  permittedOperations: ['BIND_TASK_CLAIM_LEASE_WITH_AUDIT', 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT'],
  maxOperationCount: 2,
  allowedOrdering: ['BIND_TASK_CLAIM_LEASE_WITH_AUDIT', 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT'],
  leaseIdempotencyBindingRules: { bindKey: 'canonical' },
  exp: Date.now() + 600_000,
  expectedNegativeBoundaries: ['DENY_WRONG_PRINCIPAL'],
  workerMcpProductionAuthority: 'DENY',

});

describe('b6OperationPlan offline contract', () => {
  it('T23 validates canonical plan and digest binding', () => {
    const v = validateB6OperationPlan(basePlan());
    assert.equal(v.ok, true);
    const digest = v.operationPlanSha256;
    assert.match(digest, /^[0-9a-f]{64}$/);
    assert.equal(computeOperationPlanSha256(v.plan), digest);
    const bind = assertPlanDigestBinding(v.plan, digest);
    assert.equal(bind.ok, true);
    const bad = assertPlanDigestBinding(v.plan, '0'.repeat(64));
    assert.equal(bad.ok, false);
  });

  it('rejects unknown fields and unsupported actions', () => {
    const p = { ...basePlan(), extra: true };
    assert.equal(validateB6OperationPlan(p).decision, B6_OPERATION_PLAN_DECISIONS.DENY_UNKNOWN_FIELD);
    const p2 = { ...basePlan(), permittedOperations: ['EVIL'] };
    assert.equal(validateB6OperationPlan(p2).decision, B6_OPERATION_PLAN_DECISIONS.DENY_UNSUPPORTED_ACTION);
  });

  it('encodeB6OperationId is deterministic', () => {
    const a = encodeB6OperationId(['BIND', 'task-b6-1']);
    const b = encodeB6OperationId(['BIND', 'task-b6-1']);
    assert.equal(a, b);
    assert.match(a, /^b6op1_/);
  });
});
