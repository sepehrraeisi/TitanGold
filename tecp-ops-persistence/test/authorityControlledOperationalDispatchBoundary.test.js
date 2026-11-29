import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  bindTaskClaimLeaseWithAudit,
  getAuthorityControlledBoundaryContract,
  releaseTaskClaimLeaseWithAudit,
} from '../src/authorityControlledOperationalDispatchBoundary.js';
import {
  admitB6SessionAction,
  createB6AuthorizedLabSession,
} from '../src/b6AuthorizedLabSession.js';
import { validateB6OperationPlan } from '../src/b6OperationPlan.js';

describe('authorityControlledOperationalDispatchBoundary offline', () => {
  it('T10 denies caller SQL/callback authority', async () => {
    const res = await bindTaskClaimLeaseWithAudit(null, { sql: 'SELECT 1' }, {});
    assert.equal(res.ok, false);
    const contract = getAuthorityControlledBoundaryContract();
    assert.equal(contract.dispatcherUnchanged, true);
  });

  it('T08/T09 offline bind+release with owned txn doubles', async () => {
    const plan = validateB6OperationPlan({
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
      maxOperationCount: 2,
      allowedOrdering: ['BIND_TASK_CLAIM_LEASE_WITH_AUDIT', 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT'],
      leaseIdempotencyBindingRules: {},
      exp: Date.now() + 600000,
      expectedNegativeBoundaries: [],
      workerMcpProductionAuthority: 'DENY',
    }).plan;
    const { __testOnlyMintB6VerifierIssuedCapability, createGenuineConsumedB6Provenance } =
      await import('../scripts/s2Tier3OwnerCapabilityVerifier.js');
    const digest = (await import('../src/b6OperationPlan.js')).getValidatedB6OperationPlanDigest(plan);
    const verified = __testOnlyMintB6VerifierIssuedCapability({
      purpose: 'S2_B6_OWNER_AUTHORIZED_DISPOSABLE_MUTATION_V1',
      suitePath: 'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js',
      operationPlanSha256: digest,
    });
    const prov = createGenuineConsumedB6Provenance(verified, { consumed: true });
    const session = createB6AuthorizedLabSession({
      plan,
      operationPlanSha256: digest,
      genuineConsumedProvenance: prov,
    });
    assert.equal(session.ok, true, String(session.reasons));
    const txns = [];
    const deps = {
      async openOwnedTransaction() {
        const txn = { owned: true, id: txns.length + 1 };
        txns.push(txn);
        return txn;
      },
      async rollbackOwnedTransaction() {},
      async commitOwnedTransaction() {},
      async consumeOperationPresentationInTransaction() {
        return { ok: true, outcome: 'CONSUMED' };
      },
      checkStopAndRevocation: () => ({ ok: true }),
      async persistBindMutation() {
        return {
          ok: true,
          canonicalDbResult: { leaseId: 'L1', taskId: 't1', claimId: 'C1', fencingEpoch: 1, resourceId: 'r1' },
        };
      },
      async persistAuditEvidenceAtomic() { return { ok: true }; },
      async validatePersistedLeaseInTransaction() {
        const validateWriteLeaseResult = {
          ok: true,
          trustedValidateWriteLease: true,
          lease: {
            leaseKey: 'L1',
            fencingEpoch: 1,
            taskId: 't1',
            actorId: 'p1',
            principalId: 'p1',
            resourceKey: 'r1',
            unexpired: true,
          },
        };
        return { ok: true, validateWriteLeaseResult, ...validateWriteLeaseResult };
      },
      async persistReleaseMutation() { return { ok: true }; },
    };
    const bind = await bindTaskClaimLeaseWithAudit(session.session, {
      principalId: 'p1', taskId: 't1', resourceId: 'r1',
    }, deps);
    assert.equal(bind.ok, true, JSON.stringify({decision:bind.decision,reasons:bind.reasons}));
    assert.equal(txns.length, 1);
    const rel = await releaseTaskClaimLeaseWithAudit(session.session, {
      principalId: 'p1', taskId: 't1', resourceId: 'r1',
    }, deps);
    assert.equal(rel.ok, true, JSON.stringify({decision:rel.decision,reasons:rel.reasons}));
    assert.equal(txns.length, 2);
    assert.notEqual(txns[0], txns[1]);
  });
});
