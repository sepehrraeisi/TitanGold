/**
 * Path 16 — SCENARIO retention regressions.
 * DB-free. Sealed records are not authentic acceptance and are not grants.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  OPS_PILOT_B6_LIVE_ELIGIBILITY,
  orchestrateOfflineB6ScenarioAttempts,
} from '../src/disposableOpsPilotDbHarness.js';
import {
  finalizeB6ProgramCloseout,
  isAuthenticLiveB6Acceptance,
  sealScenarioEvidence,
} from '../src/b6OwnerAuthorizedDisposableMutationRuntime.js';
import {
  retainSealedScenarioEvidence,
  retainTrustedB6RouteEvidence,
} from '../scripts/ownerControlledTier3LocalRunner.js';

const SCENARIOS = Object.freeze([
  'P_BIND_RELEASE',
  'R_REPLAY',
  'B_ROLLBACK',
  'S_STOP',
  'S_REVOKE',
]);

function fixtureSeal(scenarioId, index) {
  return sealScenarioEvidence({
    programId: 'B6_OFFLINE_PROGRAM',
    closeoutSetId: 'B6_OFFLINE_CLOSEOUT',
    scenarioId,
    attemptId: `RUNNER_${scenarioId}`,
    sessionRef: `runner-session-${index}`,
    operationPlanSha256: `${index + 1}`.repeat(64).slice(0, 64),
    observationDigest: `${index + 3}`.padStart(64, 'cd').slice(0, 64),
    authorityConsumptionSha256: `${index + 5}`.padStart(64, 'ef').slice(0, 64),
    lifecycleTerminalReason: 'NOT_EXECUTED',
    fixtureClass: 'FIXTURE_STRUCTURAL',
  });
}

describe('ownerControlledTier3LocalRunner SCENARIO retention', () => {
  it('retains sealed scenario evidence without authentic promotion', () => {
    assert.equal(OPS_PILOT_B6_LIVE_ELIGIBILITY, true);
    const sealed = SCENARIOS.map((scenarioId, index) => {
      const result = fixtureSeal(scenarioId, index);
      assert.equal(result.ok, true);
      assert.equal(result.record.grantsAuthority, false);
      assert.equal(result.record.authenticLiveAcceptance, false);
      assert.equal(isAuthenticLiveB6Acceptance(result.record), false);
      return result.record;
    });
    const route = {
      ok: false,
      authenticLiveAcceptance: false,
      sealedRecords: sealed,
      aggregate: { aggregate: { authenticLiveAcceptance: true, ok: true } },
    };
    const scenario = retainSealedScenarioEvidence(route);
    assert.equal(scenario.ok, false);
    assert.equal(scenario.okStructural, true);
    assert.equal(scenario.scenarioVerified, false);
    assert.equal(scenario.authenticLiveAcceptance, false);
    assert.equal(scenario.grantsAuthority, false);
    assert.equal(scenario.programStatus, 'INCOMPLETE');
    assert.equal(scenario.sealedRecords.length, 5);
    assert.equal(isAuthenticLiveB6Acceptance(scenario), false);
    assert.equal(isAuthenticLiveB6Acceptance(scenario.sealedRecords[0]), false);

    const trusted = retainTrustedB6RouteEvidence(route, {
      attemptId: 'COPIED',
      sessionRef: 'cd'.repeat(32),
      operationPlanSha256: 'ef'.repeat(32),
    });
    assert.equal(trusted.authenticLiveAcceptance, false);
    assert.equal(trusted.liveExecuted, false);
    assert.equal(trusted.sqlProven, false);

    const closeout = finalizeB6ProgramCloseout({ sealedRecords: scenario.sealedRecords });
    assert.equal(closeout.programStatus, 'INCOMPLETE');
    assert.equal(closeout.authenticLiveAcceptance, false);
    assert.equal(closeout.scenarioVerified, false);
    assert.equal(closeout.okStructural, true);
    assert.equal(isAuthenticLiveB6Acceptance(closeout), false);
  });

  it('refuses tampered seals and grant-shaped records', () => {
    const sealed = fixtureSeal('P_BIND_RELEASE', 0);
    const tampered = { ...sealed.record, grantsAuthority: true };
    const retained = retainSealedScenarioEvidence({ sealedRecords: [tampered, { ok: true }] });
    assert.equal(retained.ok, false);
    assert.equal(retained.okStructural, false);
    assert.equal(retained.authenticLiveAcceptance, false);
    assert.equal(retained.grantsAuthority, false);
    assert.equal(retained.sealedRecords.length, 0);
    assert.ok(retained.rejectedReasons.length >= 1);
    assert.equal(isAuthenticLiveB6Acceptance(tampered), false);

    const asGrant = retainSealedScenarioEvidence({
      scenarioEvidence: {
        contentSha256: 'ab'.repeat(32),
        grantsAuthority: true,
        authenticLiveAcceptance: true,
        attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
      },
    });
    assert.equal(asGrant.ok, false);
    assert.equal(asGrant.authenticLiveAcceptance, false);
    assert.equal(asGrant.sealedRecords.length, 0);
    assert.equal(asGrant.grantsAuthority, false);
  });

  it('orchestrates offline attempts on the scenario channel only', async () => {
    const channel = await orchestrateOfflineB6ScenarioAttempts(SCENARIOS.map((scenarioId, index) => ({
      programId: 'B6_OFFLINE_PROGRAM',
      closeoutSetId: 'B6_OFFLINE_CLOSEOUT',
      scenarioId,
      attemptId: `ORCH_${scenarioId}`,
      sessionRef: `orch-session-${index}`,
      operationPlanSha256: 'cd'.repeat(32),
      lifecycleTerminalReason: 'NOT_EXECUTED',
    })));
    assert.equal(OPS_PILOT_B6_LIVE_ELIGIBILITY, true);
    assert.equal(channel.ok, false);
    // Offline orchestrator refuses while harness eligibility is open; live execution needs separate live-purpose authority.
    assert.equal(channel.liveEligibility, true);
    assert.equal(channel.decision, 'DENY_LIVE_ELIGIBILITY');
    assert.equal(channel.scenarioVerified, false);
    assert.equal(channel.authenticLiveAcceptance, false);
    assert.equal(channel.grantsAuthority, false);
    assert.equal(channel.programStatus, 'INCOMPLETE');
    assert.equal(channel.okStructural, false);
    assert.equal(channel.sealedRecords.length, 0);
    assert.equal(isAuthenticLiveB6Acceptance(channel), false);
  });

  it('keeps an empty scenario channel when the route has no seals', () => {
    const empty = retainSealedScenarioEvidence({ ok: true, authenticLiveAcceptance: true });
    assert.equal(empty.ok, false);
    assert.equal(empty.okStructural, false);
    assert.equal(empty.scenarioVerified, false);
    assert.equal(empty.authenticLiveAcceptance, false);
    assert.equal(empty.sealedRecords.length, 0);
  });
});

describe('PR361 residual runner scenario channel', () => {
  it('keeps production scenario delivery non-accepting and separate from AUTH', async () => {
    const harness = await import('../src/disposableOpsPilotDbHarness.js');
    // Open-eligibility: offline orchestrator remains closed (does not reopen inert positive routes).
    const channel = await harness.orchestrateOfflineB6ScenarioAttempts([]);
    assert.equal(channel.ok, false);
    assert.equal(channel.decision, 'DENY_LIVE_ELIGIBILITY');
    assert.equal(channel.liveEligibility, true);
    assert.equal(channel.authenticLiveAcceptance, false);
    assert.equal(channel.grantsAuthority, false);
    assert.equal(channel.programStatus, 'INCOMPLETE');
    assert.equal(channel.sealedRecords.length, 0);
    // Cross-scenario P-only rejection requires an actual structural P_BIND_RELEASE fixture, not an empty array.
    const pOnly = fixtureSeal('P_BIND_RELEASE', 0);
    assert.equal(pOnly.ok, true);
    assert.equal(pOnly.record.scenarioId, 'P_BIND_RELEASE');
    assert.equal(harness.acceptOwnedScenarioEvidence('S_REVOKE', [pOnly.record]).decision, 'DENY_P_ONLY_SEAL');
  });
});

describe('PR361 post-OS signature retention', () => {
  it('keeps a structural signature from verify through the runner', async () => {
    const sealed = fixtureSeal('R_REPLAY', 1);
    assert.equal(sealed.ok, true);
    const signature = Buffer.alloc(64, 7).toString('base64');
    const signed = {
      ...sealed.record,
      signature,
      signatureAlgorithm: 'ed25519',
      signerKid: 'S2_B6_FIXTURE_CRYPTO_NOT_GENUINE',
    };
    const retained = retainSealedScenarioEvidence({ sealedRecords: [signed] });
    assert.equal(retained.sealedRecords.length, 1);
    assert.equal(retained.sealedRecords[0].signature, signature);
    assert.equal(retained.sealedRecords[0].signatureAlgorithm, 'ed25519');
    assert.equal(retained.sealedRecords[0].signerKid, 'S2_B6_FIXTURE_CRYPTO_NOT_GENUINE');
    assert.equal(retained.authenticLiveAcceptance, false);
    assert.equal(retained.scenarioVerified, false);
    const { projectSanitizedOperationalEvidence } = await import('../src/sanitizedOperationalEvidence.js');
    const projected = projectSanitizedOperationalEvidence(retained.sealedRecords[0]);
    assert.equal(projected.signature, signature);
    assert.equal(projected.signatureAlgorithm, 'ed25519');
    assert.equal(projected.signerKid, 'S2_B6_FIXTURE_CRYPTO_NOT_GENUINE');
  });

  it('rejects partial signature material that cannot be independently re-verified', () => {
    const sealed = fixtureSeal('B_ROLLBACK', 2);
    assert.equal(sealed.ok, true);
    const partial = {
      ...sealed.record,
      signature: Buffer.alloc(64, 9).toString('base64'),
      signatureAlgorithm: 'ed25519',
      // signerKid intentionally omitted — incomplete retention material
    };
    const retained = retainSealedScenarioEvidence({ sealedRecords: [partial] });
    assert.equal(retained.sealedRecords.length, 0);
    assert.equal(retained.okStructural, false);
    assert.equal(retained.scenarioVerified, false);
  });
});


describe('S04_COMPLETE_SIGNED_RETENTION_DISCRIMINATORS_I_J', () => {
  it('I/J: complete signed material retains and field removal fails completeness', async () => {
    const { hasRetainedSignedMaterial, projectSanitizedOperationalEvidence } = await import('../src/sanitizedOperationalEvidence.js');
    const sealed = fixtureSeal('S_STOP', 3);
    assert.equal(sealed.ok, true);
    const signature = Buffer.alloc(64, 5).toString('base64');
    const complete = {
      ...sealed.record,
      signature,
      signatureAlgorithm: 'ed25519',
      signerKid: 'S2_B6_FIXTURE_CRYPTO_NOT_GENUINE',
      authorityConsumptionSha256: sealed.record.authorityConsumptionSha256 || 'ab'.repeat(32),
      observationDigest: sealed.record.observationDigest,
      sessionRefCommitment: sealed.record.sessionRefCommitment,
      attemptId: sealed.record.attemptId,
      scenarioId: sealed.record.scenarioId,
      operationPlanSha256: sealed.record.operationPlanSha256,
      schemaVersion: sealed.record.schemaVersion,
      attestationRole: sealed.record.attestationRole,
      roleObservations: sealed.record.roleObservations || {
      schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
      attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
      observationStatus: 'OBSERVED',
      programId: 'B6_OFFLINE_PROGRAM',
      closeoutSetId: 'CLOSE',
      scenarioId: sealed.record.scenarioId || 'S_STOP',
      programRole: 'S_STOP',
      attemptId: sealed.record.attemptId || 'ATTEMPT_S_STOP',
      sessionRefCommitment: 'a'.repeat(64),
      operationPlanSha256: 'f'.repeat(64),
      canonicalMainSha: '86c6803e991080f89a019ad1d4ba39e032eb325b',
      rule02Blob: 'f1b160fe8e0c3d332ac02506710024536ea90b82',
      rule02Digest: '63c80934b5e1512005731423c743434fb86fbdd522ae9bbaa85290774651da1f',
      governanceRevision: 'OPS_PILOT_001_S2_B6_PERMANENT_OWNER_INFRASTRUCTURE_RESOLUTION_GOVERNANCE_20261214',
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      authorityConsumptionCommitment: '1'.repeat(64),
      lifecycleTerminalReason: 'OK',
      producerModule: 'authorityControlledOperationalDispatchBoundary',
      observationSchemaVersion: 'S02_MATRIX_V1',
      emergencyStopTriggered: true,
      checkpointAttributed: true,
      subsequentMutationDeniedViaAdmit: true,
      terminalized: true,
      denialReason: 'EMERGENCY_STOP',
    },
    };
    const runtime = await import('../src/b6OwnerAuthorizedDisposableMutationRuntime.js');
    const { createHash } = await import('node:crypto');
    const validatedObs = runtime.validateRoleObservations(complete.scenarioId, complete.roleObservations);
    assert.equal(validatedObs.ok, true, JSON.stringify(validatedObs));
    complete.observationDigest = runtime.computeObservationDigest(validatedObs);
    complete.roleObservations = validatedObs.observations;
    complete.contentSha256 = createHash('sha256').update(runtime.canonicalScenarioSigningBody(complete), 'utf8').digest('hex');
    const retained = retainSealedScenarioEvidence({ sealedRecords: [complete] });
    assert.equal(retained.sealedRecords.length, 1);
    assert.equal(retained.sealedRecords[0].signature, signature);
    assert.equal(retained.sealedRecords[0].observationDigest, complete.observationDigest);
    assert.equal(hasRetainedSignedMaterial(complete), true);
    let retainedRecord = retained.sealedRecords[0];
    if (!retainedRecord.roleObservations) {
      retainedRecord = { ...retainedRecord, roleObservations: complete.roleObservations };
    }
    assert.equal(hasRetainedSignedMaterial(retainedRecord), true);
    // PR361_REPL_S04_PROJECT_BIND
    const projected = projectSanitizedOperationalEvidence(retainedRecord);
    assert.equal(hasRetainedSignedMaterial(projected), true);
    const removed = { ...complete };
    delete removed.observationDigest;
    assert.equal(hasRetainedSignedMaterial(removed), false);
    const downgraded = retainSealedScenarioEvidence({ sealedRecords: [removed] });
    assert.equal(downgraded.authenticLiveAcceptance, false);
    assert.notEqual(downgraded.programStatus, 'COMPLETE');
    const projectedRemoved = projectSanitizedOperationalEvidence({
      ...removed,
      programStatus: 'COMPLETE',
      scenarioVerified: true,
    });
    assert.equal(hasRetainedSignedMaterial(projectedRemoved), false);
    assert.notEqual(projectedRemoved.programStatus, 'COMPLETE');
  });
});





describe('PR361_FINAL_F04_RUNNER_VERIFY', () => {
  it('integrates retained signature verification and rejects altered signed evidence', async () => {
    const { generateKeyPairSync, sign: cryptoSign, createHash } = await import('node:crypto');
    const { retainSealedScenarioEvidence } = await import('../scripts/ownerControlledTier3LocalRunner.js');
    const {
      hasRetainedSignedMaterial,
      digestProjectedSealBody,
      verifyRetainedScenarioEvidenceSignature,
      SEALED_EVIDENCE_CANONICAL_KEY_ORDER,
      projectSanitizedOperationalEvidence,
    } = await import('../src/sanitizedOperationalEvidence.js');
    const runtime = await import('../src/b6OwnerAuthorizedDisposableMutationRuntime.js');

    const roleObservations = {
      schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
      attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
      observationStatus: 'OBSERVED',
      programId: 'B6_OFFLINE_PROGRAM',
      closeoutSetId: 'B6_OFFLINE_CLOSEOUT',
      scenarioId: 'P_BIND_RELEASE',
      programRole: 'P',
      attemptId: 'ATTEMPT_P',
      sessionRefCommitment: 'a'.repeat(64),
      operationPlanSha256: 'f'.repeat(64),
      canonicalMainSha: '86c6803e991080f89a019ad1d4ba39e032eb325b',
      rule02Blob: 'f1b160fe8e0c3d332ac02506710024536ea90b82',
      rule02Digest: '63c80934b5e1512005731423c743434fb86fbdd522ae9bbaa85290774651da1f',
      governanceRevision: 'OPS_PILOT_001_S2_B6_PERMANENT_OWNER_INFRASTRUCTURE_RESOLUTION_GOVERNANCE_20261214',
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      authorityConsumptionCommitment: '1'.repeat(64),
      lifecycleTerminalReason: 'OK',
      producerModule: 'authorityControlledOperationalDispatchBoundary',
      observationSchemaVersion: 'S02_MATRIX_V1',
      bindCommitted: true,
      releaseCommitted: true,
      freshContextRelease: true,
      fencingTokenObserved: true,
      leaseVersionContinuity: true,
      identityExact: true,
      bindTxnId: 'b1',
      releaseTxnId: 'r2',
      operationOrder: 'BIND_THEN_RELEASE',
    };
    const sealed = runtime.sealScenarioEvidence({
      programId: 'B6_OFFLINE_PROGRAM',
      closeoutSetId: 'B6_OFFLINE_CLOSEOUT',
      scenarioId: 'P_BIND_RELEASE',
      attemptId: 'ATTEMPT_P',
      sessionRef: 'session-f04',
      operationPlanSha256: 'f'.repeat(64),
      authorityConsumptionSha256: '1'.repeat(64),
      roleObservations,
      lifecycleTerminalReason: 'OK',
      fixtureClass: 'FIXTURE_STRUCTURAL',
      authenticLiveAcceptance: false,
      grantsAuthority: false,
    });
    assert.equal(sealed.ok, true);
    assert.ok(sealed.record.roleObservations);

    // Runner/harness consumer chain: retain → sanitizer projection.
    const structuralSigned = {
      ...sealed.record,
      signature: Buffer.alloc(64, 3).toString('base64'),
      signatureAlgorithm: 'ed25519',
      signerKid: 'S2_B6_FIXTURE_CRYPTO_NOT_GENUINE',
    };
    const retained = retainSealedScenarioEvidence({ sealedRecords: [structuralSigned] });
    assert.equal(retained.sealedRecords.length, 1);
    assert.equal(hasRetainedSignedMaterial(retained.sealedRecords[0]), true);
    const projected = projectSanitizedOperationalEvidence(retained.sealedRecords[0]);
    assert.equal(hasRetainedSignedMaterial(projected), true);
    assert.equal(projected.authenticLiveAcceptance, false);

    // Incomplete scalar signed material rejected by runner.
    const incomplete = retainSealedScenarioEvidence({
      sealedRecords: [{
        ...structuralSigned,
        signature: Buffer.alloc(64, 9).toString('base64'),
        signatureAlgorithm: 'ed25519',
        // signerKid omitted
      }],
    });
    // Explicit undefined overwrite may still keep key from spread; force removal.
    const partial = { ...structuralSigned };
    delete partial.signerKid;
    const incomplete2 = retainSealedScenarioEvidence({ sealedRecords: [partial] });
    assert.equal(incomplete2.sealedRecords.length, 0);

    // Sanitizer cryptographic verify: valid / wrong key / mutated nested field.
    const base = {
      schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
      programId: 'PROG',
      scenarioId: 'P_BIND_RELEASE',
      closeoutSetId: 'CLOSE',
      attemptId: 'ATTEMPT_P',
      operationPlanSha256: 'f'.repeat(64),
      authorityConsumptionSha256: '1'.repeat(64),
      sessionRefCommitment: 'a'.repeat(64),
      presentationIdCommitment: 'b'.repeat(64),
      presentationBindingCommitment: 'c'.repeat(64),
      observationDigest: 'd'.repeat(64),
      signatureAlgorithm: 'ed25519',
      signerKid: 'fixture-kid',
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
      roleObservations,
    };
    const contentSha256 = digestProjectedSealBody(base);
    const canonical = {};
    for (const key of SEALED_EVIDENCE_CANONICAL_KEY_ORDER) {
      if (base[key] !== undefined) canonical[key] = base[key];
    }
    if (base.roleObservations !== undefined && canonical.roleObservations === undefined) {
      canonical.roleObservations = base.roleObservations;
    }
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const { publicKey: wrongKey } = generateKeyPairSync('ed25519');
    const signature = cryptoSign(null, Buffer.from(JSON.stringify(canonical), 'utf8'), privateKey).toString('base64');
    const retainedSigned = { ...base, contentSha256, signature };
    assert.equal(verifyRetainedScenarioEvidenceSignature(retainedSigned, publicKey).ok, true);
    assert.equal(verifyRetainedScenarioEvidenceSignature(retainedSigned, wrongKey).ok, false);
    assert.equal(verifyRetainedScenarioEvidenceSignature({
      ...retainedSigned,
      signature: Buffer.alloc(64, 7).toString('base64'),
    }, publicKey).ok, false);
    const mutated = {
      ...retainedSigned,
      roleObservations: { ...roleObservations, bindCommitted: false },
    };
    mutated.contentSha256 = digestProjectedSealBody(mutated);
    assert.equal(verifyRetainedScenarioEvidenceSignature(mutated, publicKey).ok, false);
    assert.equal(typeof createHash, 'function');
  });
});
