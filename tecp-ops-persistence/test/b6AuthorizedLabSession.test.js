import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  admitB6SessionAction,
  createB6AuthorizedLabSession,
  createTestOnlyB6SessionFixture,
  invalidateB6AuthorizedLabSession,
  isLiveB6AuthorizedLabSession,
  triggerB6SessionEmergencyStop,
} from '../src/b6AuthorizedLabSession.js';
import { validateB6OperationPlan } from '../src/b6OperationPlan.js';
import {
  __testOnlyMintB6VerifierIssuedCapability,
  createGenuineConsumedB6Provenance,
  isGenuineConsumedB6Provenance,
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

function genuineProvenance() {
  const verified = {
    ok: true,
    claims: {
      purpose: 'S2_B6_OWNER_AUTHORIZED_DISPOSABLE_MUTATION_V1',
      suitePath: 'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js',
      operationPlanSha256: 'a'.repeat(64),
    },
  };
  Object.defineProperty(verified, 'ok', { value: true });
  // verifier latch requires real verify; use marker API with thrown unless we mock
  try {
    return createGenuineConsumedB6Provenance(verified, { consumed: true });
  } catch {
    return {
      kind: 'B6_CONSUMED_OUTER_GRANT_PROVENANCE_V1',
      authenticConsumedB6Grant: true,
      reusable: false,
      testOnly: false,
    };
  }
}

describe('b6AuthorizedLabSession security', () => {
  it('T24/T02 denies TEST_ONLY and plain provenance', () => {
    const plan = validateB6OperationPlan(basePlan()).plan;
    assert.equal(createB6AuthorizedLabSession({ plan, genuineConsumedProvenance: null }).ok, false);
    assert.equal(createB6AuthorizedLabSession({
      plan,
      genuineConsumedProvenance: createTestOnlyB6SessionFixture(),
    }).ok, false);
  });

  it('T25/T26 enforces single session, order and budget', () => {
    const validated = validateB6OperationPlan(basePlan());
    const plan = validated.plan;
    const digest = validated.operationPlanSha256;
    const verified = __testOnlyMintB6VerifierIssuedCapability({
      purpose: 'S2_B6_OWNER_AUTHORIZED_DISPOSABLE_MUTATION_V1',
      suitePath: 'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js',
      operationPlanSha256: digest,
    });
    const provenance = createGenuineConsumedB6Provenance(verified, { consumed: true });
    assert.equal(isGenuineConsumedB6Provenance(provenance), true);
    const s1 = createB6AuthorizedLabSession({ plan, operationPlanSha256: digest, genuineConsumedProvenance: provenance });
  assert.equal(s1.ok, true);
    const s2 = createB6AuthorizedLabSession({ plan, operationPlanSha256: digest, genuineConsumedProvenance: provenance });
    assert.equal(s2.ok, false);
    const session = s1.session;
    const bind = admitB6SessionAction(session, {
      action: 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT',
      principalId: 'synthetic-lab-principal-b6',
      taskId: 'task-b6-1',
      resourceId: 'resource-b6-1',
    });
    assert.equal(bind.ok, true);
    const badOrder = admitB6SessionAction(session, {
      action: 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT',
      principalId: 'synthetic-lab-principal-b6',
      taskId: 'task-b6-1',
      resourceId: 'resource-b6-1',
    });
    assert.equal(badOrder.ok, false);
    triggerB6SessionEmergencyStop(session);
    assert.equal(isLiveB6AuthorizedLabSession(session), false);
    assert.equal(invalidateB6AuthorizedLabSession(session, 'TEST'), false);
  });
});
