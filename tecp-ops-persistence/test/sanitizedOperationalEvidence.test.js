import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  S2_EVIDENCE_REDACTION_001,
  assertNoRawSecretCanaries,
  digestProjectedSealBody,
  hasRetainedSignedMaterial,
  projectLegacyRunnerEvidenceEnvelope,
  projectSanitizedOperationalEvidence,
  sanitizeCliTransportBoundary,
  sanitizeRunnerFailureResult,
  sanitizeRunnerSuccessResult,
  verifyRetainedScenarioEvidenceSignature,
  SEALED_EVIDENCE_CANONICAL_KEY_ORDER,
} from '../src/sanitizedOperationalEvidence.js';

const CANARY = 'CANARY_SECRET_B6_QA008_DO_NOT_LEAK';
const RAW_JTI = 'raw-jti-canary-b6-qa008';
const TOKEN = 'header.payload.signature-canary';
const SHA = 'ab'.repeat(32);

describe('sanitizedOperationalEvidence', () => {
  it('T16_T32_schema_projection_drops_free_form_secrets_and_keeps_legacy_containers', () => {
    assert.equal(S2_EVIDENCE_REDACTION_001, 'OPEN');
    const projected = projectSanitizedOperationalEvidence({
      ok: true,
      decision: 'ALLOW',
      jti: RAW_JTI,
      capabilityToken: TOKEN,
      password: CANARY,
      message: CANARY,
      nested: { password: CANARY },
      jtiSha256: SHA,
      reasons: ['SIGNATURE_VALID', CANARY],
    });
    const envelope = projectLegacyRunnerEvidenceEnvelope({
      authorization: {
        decision: 'ALLOW',
        token: TOKEN,
        password: CANARY,
        jti: RAW_JTI,
        jtiSha256: SHA,
      },
      start: { ok: true, decision: 'ALLOW', message: CANARY },
      stop: { decision: 'ALLOW' },
      cleanup: { clientClosed: true },
      failure: { decision: 'DENY', stack: CANARY, errorClass: 'Error' },
      suite: {
        suitePath: 'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js',
        purpose: 'S2_B6_OWNER_AUTHORIZED_DISPOSABLE_MUTATION_V1',
        ownerInstruction: CANARY,
      },
    });
    const text = JSON.stringify({ projected, envelope });
    const canary = assertNoRawSecretCanaries(envelope, [CANARY, RAW_JTI, TOKEN]);
    assert.equal(canary.ok, true);
    assert.equal(text.includes(CANARY), false);
    assert.equal(text.includes(RAW_JTI), false);
    assert.equal(text.includes(TOKEN), false);
    assert.equal(projected.jtiSha256, SHA);
    assert.deepEqual([...projected.reasons], ['SIGNATURE_VALID']);
    assert.equal(envelope.authorization.decision, 'ALLOW');
    assert.equal(envelope.authorization.jtiSha256, SHA);
    assert.equal(envelope.start.ok, true);
    assert.equal(envelope.stop.decision, 'ALLOW');
    assert.equal(envelope.cleanup.clientClosed, true);
    assert.equal(envelope.failure.decision, 'DENY');
    assert.equal(envelope.failure.errorClass, 'Error');
    assert.equal(
      envelope.suite.suitePath,
      'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js',
    );
    assert.equal(envelope.redactionFinding, 'S2_EVIDENCE_REDACTION_001_OPEN');
  });

  it('T18_T32_runner_sanitizers_do_not_copy_error_messages_or_stdout', () => {
    const success = sanitizeRunnerSuccessResult({
      ok: true,
      decision: 'ALLOW',
      sqlSuccessCount: 2,
      message: CANARY,
      jtiSha256: SHA,
    });
    assert.equal(success.ok, true);
    assert.equal(success.sqlSuccessCount, 2);
    assert.equal(JSON.stringify(success).includes(CANARY), false);
    const failure = sanitizeRunnerFailureResult(
      { decision: 'DENY', reasons: ['RUNNER_FAILURE'] },
      new Error(CANARY),
    );
    assert.equal(failure.ok, false);
    assert.equal(failure.errorClass, 'Error');
    assert.equal(JSON.stringify(failure).includes(CANARY), false);
    const cli = sanitizeCliTransportBoundary({
      cliExitCode: 1,
      transportClassification: 'OFFLINE_CLI',
      stdoutSafe: CANARY,
      stderrSafe: CANARY,
      token: TOKEN,
    });
    assert.equal(cli.observedSqlExecution, false);
    assert.equal(cli.cliExitCode, 1);
    assert.equal(JSON.stringify(cli).includes(CANARY), false);
    assert.equal(JSON.stringify(cli).includes(TOKEN), false);
  });

  it('T16_preserves_A_B_nested_sql_and_B06_dual_denial_fields', () => {
    const projected = projectSanitizedOperationalEvidence({
      caseId: 'B06',
      proofName: 'forged_lease_context_DENY',
      sqlAttempted: 2,
      sqlObservedSuccess: 1,
      sqlBacked: true,
      passed: false,
      expectedOutcome: 'FORGED_LEASE_DUAL_DENY_PUBLIC_BRAND_AND_CALLER_OBJECT',
      actualOutcome: 'FORGED_LEASE_DUAL_DENY_PUBLIC_BRAND_AND_CALLER_OBJECT',
      transactionEvidence: {
        sqlObserved: true,
        queryCount: 2,
        provenance: 'COUNTED_EXPLICIT_SUITE_QUERIES',
        committed: false,
        rolledBack: true,
        fakeLive: false,
        offlineOnly: false,
        inert: false,
        message: CANARY,
      },
      assertionEvidence: {
        rejectDecision: 'DENY_PUBLIC_BRAND_NOT_DB_AUTHORITY',
        projectDecision: 'DENY_CALLER_OBJECT',
        rejectReason: 'CALLER_CLAIMED_DB_PROVEN_WITHOUT_MODULE_BRAND',
        projectReason: 'CALLER_FORGED_VALIDATION',
        forgedRowCount: 0,
        rejectOk: true,
        projectOk: true,
        stack: CANARY,
      },
      durabilityEvidence: { forgedLeaseAbsent: true },
      sideEffectEvidence: { rowsWritten: 0 },
      failureReason: null,
      catalogKey: 'valid_lease_current_fencing_ALLOW',
    });
    assert.equal(projected.sqlAttempted, 2);
    assert.equal(projected.sqlObservedSuccess, 1);
    assert.equal(projected.transactionEvidence.queryCount, 2);
    assert.equal(projected.transactionEvidence.provenance, 'COUNTED_EXPLICIT_SUITE_QUERIES');
    assert.equal(projected.transactionEvidence.rolledBack, true);
    assert.equal(projected.assertionEvidence.rejectDecision, 'DENY_PUBLIC_BRAND_NOT_DB_AUTHORITY');
    assert.equal(projected.assertionEvidence.projectReason, 'CALLER_FORGED_VALIDATION');
    assert.equal(projected.actualOutcome, 'FORGED_LEASE_DUAL_DENY_PUBLIC_BRAND_AND_CALLER_OBJECT');
    assert.equal(projected.failureReason, null);
    assert.equal(projected.durabilityEvidence.forgedLeaseAbsent, true);
    assert.equal(JSON.stringify(projected).includes(CANARY), false);
    assert.equal(projected.redactionFinding, 'S2_EVIDENCE_REDACTION_001_OPEN');
  });

  it('T16_T32_verifier_runner_harness_boundary_and_cli_producers_drop_canaries', () => {
    const producers = [
      sanitizeCliTransportBoundary({
        ok: false,
        decision: 'DENY_LIVE_SPAWN_INELIGIBLE',
        reasons: ['B6_LIVE_ELIGIBILITY=NO', 'RULE02_B6_NO'],
        jti: RAW_JTI,
        signature: TOKEN,
        stack: CANARY,
      }),
      sanitizeRunnerFailureResult({
        decision: 'DENY',
        reasons: ['B6_LIVE_ELIGIBILITY_CLOSED'],
        jti: RAW_JTI,
        ownerInstruction: CANARY,
      }, new Error(CANARY)),
      sanitizeRunnerSuccessResult({
        ok: false,
        decision: 'DENY',
        jti: RAW_JTI,
        signature: TOKEN,
        message: CANARY,
      }),
      projectSanitizedOperationalEvidence({
        decision: 'ROLLBACK_OBSERVED',
        reasons: ['ROLLBACK_OBSERVED', 'NO_BLIND_RETRY'],
        commitOutcome: 'ROLLBACK_OBSERVED',
        jti: RAW_JTI,
        token: TOKEN,
        stack: CANARY,
        testOnly: true,
      }),
    ];
    const text = JSON.stringify(producers);
    assert.equal(text.includes(CANARY), false);
    assert.equal(text.includes(RAW_JTI), false);
    assert.equal(text.includes(TOKEN), false);
    assert.equal(producers[0].redactionFinding, 'S2_EVIDENCE_REDACTION_001_OPEN');
    assert.equal(S2_EVIDENCE_REDACTION_001, 'OPEN');
  });
});

describe('S2 B6 R6 evidence identity retention', () => {
  it('keeps fencing and version and does not treat public authentic labels as proof', async () => {
    const evidence = await import('../src/sanitizedOperationalEvidence.js');
    const plain = {
      authenticLiveAcceptance: true,
      acceptanceClass: 'AUTHENTIC_LIVE_ACCEPTANCE',
      fencingEpoch: 4,
      observedLeaseVersion: 2,
      fencingEpochPresent: true,
    };
        const projected = evidence.sanitizeRunnerSuccessResult(plain);
    assert.equal(projected.fencingEpoch, 4);
    assert.equal(projected.observedLeaseVersion, 2);
    assert.equal(projected.authenticLiveAcceptance, false);
    assert.equal(projected.acceptanceClass, 'STRUCTURAL_CONTRACT_VALIDATION');
  });
});

describe('T-F01 generic authenticity scrub', () => {
  it('forces authenticLiveAcceptance false at root and nested', async () => {
    const evidence = await import('../src/sanitizedOperationalEvidence.js');
    const projected = evidence.projectSanitizedOperationalEvidence({
      authenticLiveAcceptance: true,
      acceptanceClass: 'AUTHENTIC_LIVE_ACCEPTANCE',
      aggregate: { authenticLiveAcceptance: true, acceptanceClass: 'AUTHENTIC_LIVE_ACCEPTANCE', accepted: true },
      evidence: { authenticLiveAcceptance: true },
    });
    assert.equal(projected.authenticLiveAcceptance, false);
    assert.notEqual(projected.acceptanceClass, 'AUTHENTIC_LIVE_ACCEPTANCE');
    assert.equal(projected.aggregate?.authenticLiveAcceptance, false);
    assert.notEqual(projected.aggregate?.acceptanceClass, 'AUTHENTIC_LIVE_ACCEPTANCE');
  });

  it('public marker APIs are absent', async () => {
    const evidence = await import('../src/sanitizedOperationalEvidence.js');
    assert.equal(typeof evidence.notePrivateProducerEvidence, 'undefined');
    assert.equal(typeof evidence.hasPrivateProducerEvidence, 'undefined');
  });

  it('sanitizeCliTransportBoundary strips authentic injection', async () => {
    const evidence = await import('../src/sanitizedOperationalEvidence.js');
    const cli = evidence.sanitizeCliTransportBoundary({
      authenticLiveAcceptance: true,
      acceptanceClass: 'AUTHENTIC_LIVE_ACCEPTANCE',
      ok: true,
    });
    assert.equal(cli.authenticLiveAcceptance, false);
    assert.notEqual(cli.acceptanceClass, 'AUTHENTIC_LIVE_ACCEPTANCE');
  });

  it('sanitizeRunnerSuccessResult is generic-only', async () => {
    const evidence = await import('../src/sanitizedOperationalEvidence.js');
    const out = evidence.sanitizeRunnerSuccessResult({
      ok: true,
      authenticLiveAcceptance: true,
      acceptanceClass: 'AUTHENTIC_LIVE_ACCEPTANCE',
      testOnly: false,
    });
    assert.equal(out.authenticLiveAcceptance, false);
    assert.notEqual(out.acceptanceClass, 'AUTHENTIC_LIVE_ACCEPTANCE');
  });
});

const RESERVED = 'AUTHENTIC_LIVE_ACCEPTANCE';

function reservedInjection() {
  return {
    ok: true,
    authenticLiveAcceptance: true,
    decision: RESERVED,
    reason: RESERVED,
    reasons: [RESERVED, 'DENY_CLOSED'],
    classification: RESERVED,
    provenanceClass: RESERVED,
    acceptanceClass: RESERVED,
    transportClassification: RESERVED,
    purpose: RESERVED,
    errorClass: RESERVED,
    errorCode: RESERVED,
    proofName: RESERVED,
    catalogKey: RESERVED,
    provenance: RESERVED,
    kid: RESERVED,
    attemptId: RESERVED,
    governanceRevision: RESERVED,
    diagnosticsSafe: RESERVED,
    status: RESERVED,
    outcome: RESERVED,
    caseId: RESERVED,
    rejectDecision: RESERVED,
    projectDecision: RESERVED,
    aggregate: {
      authenticLiveAcceptance: true,
      acceptanceClass: RESERVED,
      decision: RESERVED,
      reasons: [RESERVED],
      nested: {
        provenanceClass: RESERVED,
        authenticLiveAcceptance: true,
      },
    },
    cases: [{ acceptanceClass: RESERVED, caseId: RESERVED, proofName: RESERVED, authenticLiveAcceptance: true }],
    observations: [{ classification: RESERVED, reasons: [RESERVED, 'OBSERVED'] }],
    evidence: { decision: RESERVED, authenticLiveAcceptance: true, acceptanceClass: RESERVED },
    summary: { transportClassification: RESERVED, decision: 'ALLOW' },
  };
}

function assertReservedAbsent(value, label) {
  const encoded = JSON.stringify(value);
  assert.equal(encoded.includes(RESERVED), false, label);
  assert.notEqual(value && value.authenticLiveAcceptance, true, label);
}

describe('T-F01-A reserved token scrub across generic boundaries', () => {
  it('removes the reserved token from every permitted string field and nested container', () => {
    const injected = reservedInjection();
    const projected = projectSanitizedOperationalEvidence(injected);
    assertReservedAbsent(projected, 'project');
    assert.equal(projected.authenticLiveAcceptance, false);
    assert.equal(projected.acceptanceClass, 'STRUCTURAL_CONTRACT_VALIDATION');
    assert.equal(projected.aggregate.acceptanceClass, 'STRUCTURAL_CONTRACT_VALIDATION');
    assert.equal(projected.aggregate.authenticLiveAcceptance, false);
    assert.equal(projected.decision, undefined);
    assert.ok(projected.reasons.includes('DENY_CLOSED'));
    assert.equal(projected.reasons.includes(RESERVED), false);
    assert.equal(projected.summary.decision, 'ALLOW');
    assert.equal(projected.cases[0].authenticLiveAcceptance, false);
    assert.equal(projected.observations[0].reasons.includes('OBSERVED'), true);
  });

  it('scrubs all five generic entry points including transport reconstruction', () => {
    const injected = reservedInjection();
    const outputs = [
      projectSanitizedOperationalEvidence(injected),
      projectLegacyRunnerEvidenceEnvelope({
        authorization: injected,
        start: { decision: 'ALLOW', ok: true },
        stop: injected.aggregate,
        cleanup: { reasons: [RESERVED, 'CLEAN'] },
        failure: { decision: RESERVED, acceptanceClass: RESERVED, authenticLiveAcceptance: true },
        suite: { purpose: RESERVED, suitePath: 'tecp-ops-persistence/test/example.test.js' },
      }),
      sanitizeRunnerSuccessResult(injected),
      sanitizeRunnerFailureResult(injected, new Error(RESERVED)),
      sanitizeCliTransportBoundary({
        ...injected,
        transportClassification: RESERVED,
        observedSqlExecution: false,
        cliExitCode: 1,
      }),
    ];
    for (const output of outputs) assertReservedAbsent(output, 'boundary');
    const legacy = outputs[1];
    assert.equal(legacy.authorization.authenticLiveAcceptance, false);
    assert.equal(legacy.start.decision, 'ALLOW');
    assert.equal(legacy.start.ok, true);
    assert.equal(legacy.cleanup.reasons.includes('CLEAN'), true);
    assert.equal(Object.prototype.hasOwnProperty.call(legacy, 'suite'), true);
    const cli = outputs[4];
    assert.equal(cli.transportClassification, 'OFFLINE_CLI');
    assert.equal(cli.cliExitCode, 1);
    assert.equal(cli.authenticLiveAcceptance, false);
  });
});

const SHA_B = 'cd'.repeat(32);
const DETACHED_SIG = 'A'.repeat(32);

describe('S2 B6 public seal schema and redaction', () => {
  it('keeps distinct seal keys and forces authentic and grantsAuthority false', () => {
    const callerDigest = 'ff'.repeat(32);
    const projected = projectSanitizedOperationalEvidence({
      ok: false,
      okStructural: true,
      scenarioVerified: true,
      programRole: 'R_REPLAY',
      programStatus: 'COMPLETE',
      programId: 'TECP-OPS-PILOT-001-CONTROLLED-ONE-TO-FIVE-CURSOR',
      scenarioId: 'R_REPLAY',
      sessionRefCommitment: SHA,
      presentationIdCommitment: SHA_B,
      presentationBindingCommitment: SHA,
      observationDigest: SHA_B,
      schemaVersion: 'S2_B6_SEALED_SCENARIO_EVIDENCE_V1',
      closeoutSetId: 'closeout-set-1',
      signature: DETACHED_SIG,
      attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
      grantsAuthority: true,
      authenticLiveAcceptance: true,
      contentSha256: callerDigest,
      presentationId: 'raw-presentation-preimage',
      presentationBinding: 'raw-binding-preimage',
      capabilityId: 'raw-capability-preimage',
      password: CANARY,
      token: TOKEN,
      aggregate: { password: CANARY, okStructural: false, scenarioVerified: true },
    });
    assert.equal(S2_EVIDENCE_REDACTION_001, 'OPEN');
    assert.equal(projected.redactionFinding, 'S2_EVIDENCE_REDACTION_001_OPEN');
    assert.equal(projected.ok, false);
    assert.equal(projected.okStructural, true);
    // Canonical body changed (incomplete + digest rewrite) clears verified status.
    assert.equal(projected.scenarioVerified, false);
    assert.equal(projected.aggregate.okStructural, false);
    assert.equal(projected.aggregate.scenarioVerified, true);
    assert.equal(projected.programRole, 'R_REPLAY');
    assert.equal(projected.programStatus, 'FIXTURE_STRUCTURAL');
    assert.equal(projected.programId, 'TECP-OPS-PILOT-001-CONTROLLED-ONE-TO-FIVE-CURSOR');
    assert.equal(projected.scenarioId, 'R_REPLAY');
    assert.equal(projected.sessionRefCommitment, SHA);
    assert.equal(projected.presentationIdCommitment, SHA_B);
    assert.equal(projected.presentationBindingCommitment, SHA);
    assert.equal(projected.observationDigest, SHA_B);
    assert.equal(projected.schemaVersion, 'S2_B6_SEALED_SCENARIO_EVIDENCE_V1');
    assert.equal(projected.closeoutSetId, 'closeout-set-1');
    assert.equal(projected.signature, DETACHED_SIG);
    assert.equal(projected.attestationRole, 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION');
    assert.equal(projected.authenticLiveAcceptance, false);
    assert.equal(projected.grantsAuthority, false);
    assert.equal(projected.acceptanceEvidenceIncomplete, true);
    assert.notEqual(projected.contentSha256, callerDigest);
    assert.equal(projected.contentSha256, digestProjectedSealBody(projected));
    const text = JSON.stringify(projected);
    assert.equal(text.includes(CANARY), false);
    assert.equal(text.includes(TOKEN), false);
    assert.equal(text.includes('raw-presentation-preimage'), false);
    assert.equal(text.includes('raw-binding-preimage'), false);
    assert.equal(text.includes('raw-capability-preimage'), false);
    assert.equal(text.includes('AUTHENTIC_LIVE_ACCEPTANCE'), false);
  });

  it('drops unknown nested secrets, reserved tokens, and execution attestation roles', () => {
    const projected = projectSanitizedOperationalEvidence({
      okStructural: true,
      scenarioVerified: false,
      programStatus: 'AUTHENTIC_LIVE_ACCEPTANCE',
      authenticLiveAcceptance: true,
      grantsAuthority: true,
      attestationRole: 'S2_B6_OWNER_AUTHORIZED_DISPOSABLE_MUTATION_V1',
      signature: TOKEN,
      unknownFreeForm: CANARY,
      aggregate: { nestedSecret: CANARY, password: CANARY, scenarioId: 'B_ROLLBACK' },
    });
    assert.equal(projected.okStructural, true);
    assert.equal(projected.scenarioVerified, false);
    assert.equal(projected.ok, undefined);
    assert.equal(projected.programStatus, undefined);
    assert.equal(projected.attestationRole, undefined);
    assert.equal(projected.signature, undefined);
    assert.equal(projected.aggregate.scenarioId, 'B_ROLLBACK');
    assert.equal(projected.authenticLiveAcceptance, false);
    assert.equal(projected.grantsAuthority, false);
    const text = JSON.stringify(projected);
    assert.equal(text.includes(CANARY), false);
    assert.equal(text.includes(TOKEN), false);
    assert.equal(text.includes('AUTHENTIC_LIVE_ACCEPTANCE'), false);
    assert.equal(S2_EVIDENCE_REDACTION_001, 'OPEN');
  });

  it('does not coerce missing counters to zero and flags contradiction, depth, and truncation', () => {
    const missing = projectSanitizedOperationalEvidence({ decision: 'DENY' });
    assert.equal(Object.prototype.hasOwnProperty.call(missing, 'sqlAttemptCount'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(missing, 'sqlSuccessCount'), false);
    assert.equal(missing.sqlAttemptCount, undefined);
    const zero = projectSanitizedOperationalEvidence({
      sqlAttemptCount: 0,
      sqlSuccessCount: 0,
      sqlObservedSuccess: 0,
    });
    assert.equal(zero.sqlAttemptCount, 0);
    assert.equal(zero.sqlSuccessCount, 0);
    assert.equal(zero.sqlObservedSuccess, 0);
    const coerced = projectSanitizedOperationalEvidence({
      sqlAttemptCount: null,
      sqlSuccessCount: '0',
    });
    assert.equal(Object.prototype.hasOwnProperty.call(coerced, 'sqlAttemptCount'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(coerced, 'sqlSuccessCount'), false);
    const contradictory = projectSanitizedOperationalEvidence({
      ok: false,
      sqlAttemptCount: 1,
      sqlSuccessCount: 4,
      passed: true,
      failed: true,
    });
    assert.equal(contradictory.sqlAttemptCount, 1);
    assert.equal(contradictory.sqlSuccessCount, 4);
    assert.equal(contradictory.acceptanceEvidenceIncomplete, true);
    assert.equal(contradictory.ok, false);
    const reasons = Array.from({ length: 40 }, (_, index) => `REASON_${index}`);
    const truncated = projectSanitizedOperationalEvidence({ reasons });
    assert.equal(truncated.reasons.length, 32);
    assert.equal(truncated.reasons.includes('REASON_0'), true);
    assert.equal(truncated.reasons.includes('REASON_39'), false);
    assert.equal(truncated.acceptanceEvidenceIncomplete, true);
    let deep = { password: CANARY, ok: true };
    for (let level = 0; level < 8; level += 1) deep = { aggregate: deep };
    const limited = projectSanitizedOperationalEvidence(deep);
    assert.equal(JSON.stringify(limited).includes(CANARY), false);
    assert.equal(limited.acceptanceEvidenceIncomplete, true);
  });

  it('keeps COMPLETE only when an attested digest survives unchanged projection', () => {
    const attested = {
      programStatus: 'COMPLETE',
      scenarioVerified: true,
      signatureAlgorithm: 'ed25519',
      signerKid: 'S2_B6_OWNED_SCENARIO_TRUST_V1',
      signature: 'A'.repeat(88),
      attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
      programId: 'B6_OFFLINE_PROGRAM',
      scenarioId: 'R_REPLAY',
      attemptId: 'ATTEMPT_R',
      closeoutSetId: 'closeout-set-1',
      sessionRefCommitment: SHA,
      operationPlanSha256: SHA,
      authorityConsumptionSha256: SHA_B,
      presentationIdCommitment: SHA_B,
      presentationBindingCommitment: SHA,
      observationDigest: SHA_B,
      roleObservations: {
        schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
        attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
        observationStatus: 'OBSERVED',
        programId: 'B6_OFFLINE_PROGRAM',
        closeoutSetId: 'closeout-set-1',
        scenarioId: 'R_REPLAY',
        programRole: 'R',
        attemptId: 'ATTEMPT_R',
        sessionRefCommitment: SHA,
        operationPlanSha256: SHA,
        canonicalMainSha: '86c6803e991080f89a019ad1d4ba39e032eb325b',
        rule02Blob: 'c09d8377515c402625f8cd58491a385f5b5efb2c',
        rule02Digest: '8d99d6ab21ee0e24f5929473d8257776bfd3c730cd4c14b213f062a7adfb4649',
        governanceRevision: 'OPS_PILOT_001_S2_B6_CANONICAL_RETENTION_RECOVERY_GOVERNANCE_20261221',
        authenticLiveAcceptance: false,
        grantsAuthority: false,
        authorityConsumptionCommitment: SHA_B,
        lifecycleTerminalReason: 'OK',
        producerModule: 'TEST',
        observationSchemaVersion: 'S02_MATRIX_V1',
        r1SeedCommitted: true,
        privateSeedCustodyBound: true,
        r2ProbeObserved: true,
        replayDeniedAttributable: true,
        originalPresentationPreserved: true,
        duplicateInsertSuccess: false,
        durablePresentedState: 'PRESENTED',
      },
    };
    attested.contentSha256 = digestProjectedSealBody(attested);
    const kept = projectSanitizedOperationalEvidence(attested);
    assert.equal(kept.programStatus, 'FIXTURE_STRUCTURAL');
    assert.equal(kept.authenticLiveAcceptance, false);
    assert.equal(kept.grantsAuthority, false);
    assert.equal(kept.scenarioVerified, false);
    assert.equal(kept.acceptanceEvidenceIncomplete, true);
    const ownerAttested = {
      ...attested,
      programRole: 'R',
      signerKid: 'S2_B6_OWNER_PROVISIONED_TRUST_V1',
      fixtureClass: 'OWNED_DOMAIN_ATTESTATION',
    };
    delete ownerAttested.contentSha256;
    ownerAttested.contentSha256 = digestProjectedSealBody(ownerAttested);
    const ownerKept = projectSanitizedOperationalEvidence(ownerAttested);
    // F04: synthetic/invalid signatures must not retain COMPLETE/verified.
    assert.notEqual(ownerKept.programStatus, 'COMPLETE');
    assert.equal(ownerKept.scenarioVerified, false);
    assert.equal(ownerKept.authenticLiveAcceptance, false);
    assert.equal(ownerKept.grantsAuthority, false);
    assert.equal(ownerKept.acceptanceEvidenceIncomplete, true);
    const ownerForged = projectSanitizedOperationalEvidence({
      ...ownerAttested,
      contentSha256: 'ab'.repeat(32),
    });
    assert.equal(ownerForged.programStatus, 'FIXTURE_STRUCTURAL');
    assert.equal(ownerForged.scenarioVerified, false);

    const forged = projectSanitizedOperationalEvidence({
      ...attested,
      contentSha256: 'ab'.repeat(32),
    });
    assert.equal(forged.programStatus, 'FIXTURE_STRUCTURAL');
    assert.equal(forged.scenarioVerified, false);
    assert.equal(forged.acceptanceEvidenceIncomplete, true);
    assert.equal(forged.authenticLiveAcceptance, false);

    const incompleteBody = {
      programStatus: 'COMPLETE',
      scenarioVerified: true,
      signatureAlgorithm: 'ed25519',
      signerKid: 'S2_B6_OWNED_SCENARIO_TRUST_V1',
      signature: 'A'.repeat(88),
      attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
      programId: 'B6_OFFLINE_PROGRAM',
      scenarioId: 'R_REPLAY',
      closeoutSetId: 'closeout-set-1',
      // Missing required seal commitments — projection must not keep COMPLETE.
    };
    incompleteBody.contentSha256 = digestProjectedSealBody(incompleteBody);
    const changed = projectSanitizedOperationalEvidence(incompleteBody);
    assert.equal(changed.programStatus, 'FIXTURE_STRUCTURAL');
    assert.equal(changed.scenarioVerified, false);
    assert.equal(changed.acceptanceEvidenceIncomplete, true);
    assert.equal(changed.authenticLiveAcceptance, false);
    assert.equal(changed.grantsAuthority, false);
  });
});

describe('R07_signature_retention_and_downgrade', () => {
  it('keeps detached signature material on seal-shaped projection', () => {
    const projected = projectSanitizedOperationalEvidence({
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
      contentSha256: 'e'.repeat(64),
      signature: Buffer.alloc(64, 7).toString('base64'),
      signatureAlgorithm: 'ed25519',
      signerKid: 'S2_B6_FIXTURE_CRYPTO_NOT_GENUINE',
      scenarioVerified: false,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
      attestationPurpose: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
      roleObservations: {
      schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
      attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
      observationStatus: 'OBSERVED',
      programId: 'B6_OFFLINE_PROGRAM',
      closeoutSetId: 'CLOSE',
      scenarioId: 'P_BIND_RELEASE',
      programRole: 'P',
      attemptId: 'ATTEMPT_P',
      sessionRefCommitment: 'a'.repeat(64),
      operationPlanSha256: 'f'.repeat(64),
      canonicalMainSha: '86c6803e991080f89a019ad1d4ba39e032eb325b',
      rule02Blob: 'c09d8377515c402625f8cd58491a385f5b5efb2c',
      rule02Digest: '8d99d6ab21ee0e24f5929473d8257776bfd3c730cd4c14b213f062a7adfb4649',
      governanceRevision: 'OPS_PILOT_001_S2_B6_CANONICAL_RETENTION_RECOVERY_GOVERNANCE_20261221',
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      authorityConsumptionCommitment: '1'.repeat(64),
      lifecycleTerminalReason: 'OK',
      producerModule: 'TEST',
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
    },
    });
    assert.equal(typeof projected.signature, 'string');
    assert.equal(projected.signatureAlgorithm, 'ed25519');
    assert.equal(projected.signerKid, 'S2_B6_FIXTURE_CRYPTO_NOT_GENUINE');
    assert.equal(hasRetainedSignedMaterial(projected), true);
  });

  it('downgrades scenarioVerified when signature material is missing', () => {
    const projected = projectSanitizedOperationalEvidence({
      schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
      programId: 'PROG',
      scenarioId: 'P_BIND_RELEASE',
      closeoutSetId: 'CLOSE',
      sessionRefCommitment: 'a'.repeat(64),
      presentationIdCommitment: 'b'.repeat(64),
      presentationBindingCommitment: 'c'.repeat(64),
      observationDigest: 'd'.repeat(64),
      contentSha256: 'e'.repeat(64),
      scenarioVerified: true,
      programStatus: 'COMPLETE',
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
      attestationPurpose: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
    });
    assert.equal(projected.scenarioVerified, false);
    assert.notEqual(projected.programStatus, 'COMPLETE');
    assert.ok(
      projected.programStatus === 'INCOMPLETE'
      || projected.programStatus === 'FIXTURE_STRUCTURAL',
    );
    assert.equal(projected.acceptanceEvidenceIncomplete, true);
    assert.equal(hasRetainedSignedMaterial(projected), false);
  });
});


describe('PR361_REPL_T04_ROLE_OBSERVATIONS_MANDATORY', () => {
  it('rejects retained material without roleObservations and verifies retained signatures', async () => {
    const { generateKeyPairSync, sign: cryptoSign } = await import('node:crypto');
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
      roleObservations: {
      schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
      attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
      observationStatus: 'OBSERVED',
      programId: 'B6_OFFLINE_PROGRAM',
      closeoutSetId: 'CLOSE',
      scenarioId: 'P_BIND_RELEASE',
      programRole: 'P',
      attemptId: 'ATTEMPT_P',
      sessionRefCommitment: 'a'.repeat(64),
      operationPlanSha256: 'f'.repeat(64),
      canonicalMainSha: '86c6803e991080f89a019ad1d4ba39e032eb325b',
      rule02Blob: 'c09d8377515c402625f8cd58491a385f5b5efb2c',
      rule02Digest: '8d99d6ab21ee0e24f5929473d8257776bfd3c730cd4c14b213f062a7adfb4649',
      governanceRevision: 'OPS_PILOT_001_S2_B6_CANONICAL_RETENTION_RECOVERY_GOVERNANCE_20261221',
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      authorityConsumptionCommitment: '1'.repeat(64),
      lifecycleTerminalReason: 'OK',
      producerModule: 'TEST',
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
    },
    };
    const contentSha256 = digestProjectedSealBody(base);
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    // F04: signature preimage is the deterministic canonical nested body (same as digest).
    const body = {};
    for (const key of Object.keys(base)) body[key] = base[key];
    // Reconstruct via digest helper contract: sign the same canonical serialization.
    const canonical = {};
    for (const key of SEALED_EVIDENCE_CANONICAL_KEY_ORDER) {
      if (base[key] !== undefined) canonical[key] = base[key];
    }
    if (base.roleObservations !== undefined && canonical.roleObservations === undefined) {
      canonical.roleObservations = base.roleObservations;
    }
    const preimage = JSON.stringify(canonical);
    assert.equal(createHash('sha256').update(preimage, 'utf8').digest('hex'), contentSha256);
    const signature = cryptoSign(null, Buffer.from(preimage, 'utf8'), privateKey).toString('base64');
    const retained = { ...base, contentSha256, signature };
    assert.equal(hasRetainedSignedMaterial(retained), true);
    const stripped = { ...retained };
    delete stripped.roleObservations;
    assert.equal(hasRetainedSignedMaterial(stripped), false);
    assert.equal(verifyRetainedScenarioEvidenceSignature(retained, publicKey).ok, true);
    assert.equal(verifyRetainedScenarioEvidenceSignature({
      ...retained,
      signature: Buffer.alloc(64, 9).toString('base64'),
    }, publicKey).ok, false);
    // Wrong key / mandatory field mutation rejects.
    const { publicKey: otherPub } = generateKeyPairSync('ed25519');
    assert.equal(verifyRetainedScenarioEvidenceSignature(retained, otherPub).ok, false);
    const mutated = { ...retained, roleObservations: { ...base.roleObservations, bindCommitted: false } };
    mutated.contentSha256 = digestProjectedSealBody(mutated);
    assert.equal(verifyRetainedScenarioEvidenceSignature(mutated, publicKey).ok, false);
  });
});

describe('complete signed role record transport', () => {
  it('keeps a complete signed role observation without granting authority', () => {
    const roleObservations = {
      schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
      attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
      observationStatus: 'OBSERVED',
      programId: 'B6_OFFLINE_PROGRAM',
      closeoutSetId: 'CLOSE',
      scenarioId: 'R_REPLAY',
      programRole: 'R',
      attemptId: 'ATTEMPT_R',
      sessionRefCommitment: 'a'.repeat(64),
      operationPlanSha256: 'f'.repeat(64),
      canonicalMainSha: '86c6803e991080f89a019ad1d4ba39e032eb325b',
      rule02Blob: 'c09d8377515c402625f8cd58491a385f5b5efb2c',
      rule02Digest: '8d99d6ab21ee0e24f5929473d8257776bfd3c730cd4c14b213f062a7adfb4649',
      governanceRevision: 'OPS_PILOT_001_S2_B6_CANONICAL_RETENTION_RECOVERY_GOVERNANCE_20261221',
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      authorityConsumptionCommitment: '1'.repeat(64),
      lifecycleTerminalReason: 'DENY_REPLAY',
      producerModule: 'authorityControlledOperationalDispatchBoundary',
      observationSchemaVersion: 'S02_MATRIX_V1',
      r1SeedCommitted: true,
      privateSeedCustodyBound: true,
      r2ProbeObserved: true,
      durablePresentedState: 'PRESENTED',
      replayDeniedAttributable: true,
      originalPresentationPreserved: true,
      duplicateInsertSuccess: false,
    };
    const body = {
      schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
      programId: 'B6_OFFLINE_PROGRAM',
      scenarioId: 'R_REPLAY',
      closeoutSetId: 'CLOSE',
      attemptId: 'ATTEMPT_R',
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
    const contentSha256 = digestProjectedSealBody(body);
    const canonical = {};
    for (const key of SEALED_EVIDENCE_CANONICAL_KEY_ORDER) {
      if (body[key] !== undefined) canonical[key] = body[key];
    }
    if (body.roleObservations !== undefined && canonical.roleObservations === undefined) {
      canonical.roleObservations = body.roleObservations;
    }
    const preimage = JSON.stringify(canonical);
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const signature = cryptoSign(null, Buffer.from(preimage, 'utf8'), privateKey).toString('base64');
    const retained = { ...body, contentSha256, signature, signatureAlgorithm: 'ed25519' };
    assert.equal(verifyRetainedScenarioEvidenceSignature(retained, publicKey).ok, true);
    const projected = sanitizeRunnerSuccessResult(retained);
    assert.equal(verifyRetainedScenarioEvidenceSignature(projected, publicKey).ok, true);
    assert.equal(projected.signature, retained.signature);
    const secretShaped = sanitizeRunnerSuccessResult({
      ...retained,
      roleObservations: { ...roleObservations, privateSeedCustodyBound: 'PRIVATE_SEED_MATERIAL' },
    });
    assert.equal(secretShaped.roleObservations.privateSeedCustodyBound, undefined);
    assert.equal(projected.roleObservations.privateSeedCustodyBound, true);
    assert.equal(projected.signerKid, 'fixture-kid');
    assert.equal(projected.contentSha256, contentSha256);
    assert.equal(projected.roleObservations.replayDeniedAttributable, true);
    assert.equal(projected.roleObservations.r1SeedCommitted, true);
    assert.equal(projected.authenticLiveAcceptance, false);
    assert.equal(projected.grantsAuthority, false);
    assert.notEqual(projected.programStatus, 'COMPLETE');
    const altered = sanitizeRunnerSuccessResult({
      ...retained,
      roleObservations: { ...roleObservations, r1SeedCommitted: false },
      scenarioVerified: true,
      programStatus: 'COMPLETE',
      grantsAuthority: true,
    });
    assert.equal(altered.grantsAuthority, false);
    assert.equal(altered.authenticLiveAcceptance, false);
    assert.notEqual(altered.programStatus, 'COMPLETE');
    assert.equal(altered.scenarioVerified, false);
  });
});


describe('TECP owned V1 canonical retention regression (fixture only)', () => {
  // Synthetic commitments, not the failed live record. Object insertion order
  // is the producer's SEAL_BODY_KEYS order, with roleObservations appended.
  const body = {
    "acceptanceClass": "STRUCTURAL_CONTRACT_VALIDATION",
    "attestationRole": "S2_B6_SCENARIO_EVIDENCE_ATTESTATION",
    "attemptId": "fixture-p-001",
    "authenticLiveAcceptance": false,
    "authorityConsumptionSha256": "a2fd36793c67ff7ac937e5ce714245856628d8adba852fe8d5fc4dbc8e7497e2",
    "canonicalMainSha": "39b7d87ace4c81e0a1ae3018cba5e2f6a6f0ab72",
    "closeoutSetId": "B6_OFFLINE_OWNED_DOMAIN_CLOSEOUT",
    "fixtureClass": "OWNED_DOMAIN_ATTESTATION",
    "governanceRevision": "OPS_PILOT_001_S2_B6_CANONICAL_RETENTION_RECOVERY_GOVERNANCE_20261221",
    "grantsAuthority": false,
    "lifecycleTerminalReason": "ALLOW",
    "observationDigest": "afcb3c0a796e1bfeb6a8e26146a1b290c3bd74affe74baa19538e3e1e3a8f266",
    "operationPlanSha256": "841de1ba4af4dd777e9f0dcf47db808aca3a552c88858ab2d8460f5fd94bc198",
    "presentationBindingCommitment": "76a6e513f2a5f5c6ba6c999b6491adda43823408b032f03f02716db0a22160f8",
    "presentationIdCommitment": "00848ff7cf3500b64ae94cc3b65b94e1a4fe27365777311c9c468c5f8450ebdb",
    "programId": "B6_OFFLINE_OWNED_DOMAIN_PROGRAM",
    "programRole": "P",
    "rule02Blob": "8e07920850fb31fd84807fc0ebde3dd27c2368c7",
    "rule02Digest": "2f8bcfd186ae38475a71f37968e3e861133f15285a966a0877dc83fd9abe01a3",
    "scenarioId": "P_BIND_RELEASE",
    "schemaVersion": "B6_SCENARIO_EVIDENCE_V1",
    "sessionRefCommitment": "028c8759dbf6506c7bd4550e2e211d7ede0d3394832ebd0aa844d5798fd76245",
    "roleObservations": {
      "attemptId": "fixture-p-001",
      "attestationRole": "S2_B6_SCENARIO_EVIDENCE_ATTESTATION",
      "authenticLiveAcceptance": false,
      "authorityConsumptionCommitment": "de9109e8d6e372dd73e4b80ff9f308c03eeeec3612bc8bd2533ea0c8f2e7517a",
      "bindCommitted": true,
      "bindTxnId": "BIND_TXN_1",
      "canonicalMainSha": "39b7d87ace4c81e0a1ae3018cba5e2f6a6f0ab72",
      "closeoutSetId": "B6_OFFLINE_HARNESS_CLOSEOUT",
      "fencingTokenObserved": true,
      "freshContextRelease": true,
      "governanceRevision": "OPS_PILOT_001_S2_B6_CANONICAL_RETENTION_RECOVERY_GOVERNANCE_20261221",
      "grantsAuthority": false,
      "identityExact": true,
      "leaseVersionContinuity": true,
      "lifecycleTerminalReason": "ALLOW",
      "observationSchemaVersion": "S02_MATRIX_V1",
      "observationStatus": "OBSERVED",
      "operationOrder": "BIND_THEN_RELEASE",
      "operationPlanSha256": "841de1ba4af4dd777e9f0dcf47db808aca3a552c88858ab2d8460f5fd94bc198",
      "producerModule": "authorityControlledOperationalDispatchBoundary",
      "programId": "B6_OFFLINE_HARNESS_PROGRAM",
      "programRole": "P",
      "releaseCommitted": true,
      "releaseTxnId": "RELEASE_TXN_2",
      "rule02Blob": "8e07920850fb31fd84807fc0ebde3dd27c2368c7",
      "rule02Digest": "2f8bcfd186ae38475a71f37968e3e861133f15285a966a0877dc83fd9abe01a3",
      "scenarioId": "P_BIND_RELEASE",
      "schemaVersion": "B6_SCENARIO_EVIDENCE_V1",
      "sessionRefCommitment": "028c8759dbf6506c7bd4550e2e211d7ede0d3394832ebd0aa844d5798fd76245"
    }
  };
  const bytes = Buffer.from(JSON.stringify(body), 'utf8');
  const contentSha256 = createHash('sha256').update(bytes).digest('hex');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const wrongKey = generateKeyPairSync('ed25519').publicKey;
  function signed() {
    return {
      ...structuredClone(body), contentSha256,
      signature: cryptoSign(null, bytes, privateKey).toString('base64'),
      signatureAlgorithm: 'ed25519',
      signerKid: 'S2_B6_OWNER_PROVISIONED_FIXTURE',
      signaturePresent: true, scenarioVerified: true, programStatus: 'COMPLETE',
    };
  }
  it('verifies exact producer bytes', () => {
    assert.equal(digestProjectedSealBody(signed()), contentSha256);
    assert.equal(verifyRetainedScenarioEvidenceSignature(signed(), publicKey).ok, true);
  });
  it('keeps lowercase attempt and the signed body across both projections without authority', () => {
    const first = projectSanitizedOperationalEvidence(signed());
    const second = projectSanitizedOperationalEvidence(first);
    for (const projected of [first, second]) {
      assert.equal(projected.attemptId, body.attemptId);
      assert.equal(projected.contentSha256, contentSha256);
      assert.deepEqual(projected.roleObservations, body.roleObservations);
      assert.equal(digestProjectedSealBody(projected), contentSha256);
      assert.equal(verifyRetainedScenarioEvidenceSignature(projected, publicKey).ok, true);
      assert.notEqual(projected.scenarioVerified, true);
      assert.notEqual(projected.programStatus, 'COMPLETE');
      assert.equal(projected.grantsAuthority, false);
    }
  });
  it('refuses a different public key', () => {
    assert.equal(verifyRetainedScenarioEvidenceSignature(signed(), wrongKey).ok, false);
  });
  it('refuses digest-only signature for owned V1', () => {
    const record = signed();
    record.signature = cryptoSign(null, Buffer.from(contentSha256), privateKey).toString('base64');
    assert.equal(verifyRetainedScenarioEvidenceSignature(record, publicKey).ok, false);
  });
  for (const [label, mutate] of [
    ['attempt', record => { record.attemptId = 'fixture-p-substituted'; }],
    ['plan', record => { record.operationPlanSha256 = 'ff'.repeat(32); }],
    ['fixture class', record => { record.fixtureClass = 'FIXTURE_STRUCTURAL'; }],
    ['nested role evidence', record => { record.roleObservations.bindCommitted = false; }],
  ]) {
    it('refuses tampered ' + label, () => {
      const record = signed();
      mutate(record);
      assert.equal(verifyRetainedScenarioEvidenceSignature(record, publicKey).ok, false);
    });
  }
  it('retains attempt-token redaction and rejects invalid grammar', () => {
    for (const attemptId of ['bad/attempt', 'private-key-canary', 'x'.repeat(97)]) {
      assert.equal(projectSanitizedOperationalEvidence({attemptId}).attemptId, undefined);
    }
  });
});
