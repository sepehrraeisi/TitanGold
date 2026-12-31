/**
 * TECP-DLP-011 adversarial + trust-boundary offline tests.
 * NON_OPERATIONAL disposable proof. No DB writes. No Worker execution.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateKeyPairSync, sign } from 'node:crypto';

import {
  DISPOSABLE_TRUST_INJECTION_TOKEN,
  GATE_AUTHORIZED_FILE_SCOPE,
  GATE_DECISIONS,
  GATE_OPERATION_CLASS,
  GATE_REPOSITORY_ID,
  GATE_SLICE_ID,
  __testOnlyEvaluationLockHooks,
  assertMutationFenceFresh,
  createCanonicalRule02Source,
  createDisposableEffectiveAuthorizationTrustRoot,
  createTestOnlyAttestedCanonicalRule02Source,
  createTrustedTipAttestation,
  evaluateEffectiveImplementationAuthorization,
  getTrustRootPublicView,
  isBrandedGateDecision,
  isTrustInstallerCapability,
  issueOwnerInstructionFromTrustRoot,
  replaceTrustRootProvenance,
  revokeTrustRootJti,
} from '../src/effectiveImplementationAuthorizationGate.js';
import {
  createOwnerImplementationInstructionVerifier,
  createOwnerInstructionClock,
  createOwnerInstructionKeyRegistry,
  createOwnerInstructionRevocationRegistry,
  getPrivilegedOwnerInstructionConstructors,
  withPrivilegedOwnerInstructionConstruction,
} from '../src/ownerImplementationInstruction.js';
import { parseRule02 } from '../src/rule02Parser.js';
import { validateGovernance } from '../src/governanceValidator.js';
import {
  CANONICAL_MAIN_SHA_PIN,
  DEFAULT_GOVERNANCE_REVISION,
  HISTORICAL_GOVERNANCE_REVISION,
  HISTORICAL_RULE02_GIT_BLOB_SHA,
  HISTORICAL_RULE02_SHA256,
  PRIVILEGED_HARNESS_RULE02_OVERRIDE,
  createDisposableMergeEffectivenessHarness,
  digestRule02,
  loadHistoricalActivationRule02Text,
  loadLiveWorkspaceRule02Text,
  loadWorkspaceRule02Text,
  synthesizeClosedRule02Text,
  synthesizeUnmergedYesTokenRule02Text,
  verifyHistoricalRule02Text,
} from './disposableMergeEffectivenessHarness.js';

function assertNoSecrets(value) {
  const text = JSON.stringify(value);
  assert.equal(/BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/i.test(text), false);
  assert.equal(/privateKeyPem/i.test(text), false);
  assert.equal(/"privateKey"/i.test(text), false);
}

function assertDeny(result, decision) {
  assert.equal(result.ok, false);
  assert.equal(result.decision, decision);
  assert.equal(result.standingAuthority, false);
  assert.equal(result.operational, false);
  assert.equal(result.performsDatabaseWrite, false);
  assert.equal(result.executesWorker, false);
  assert.equal(isBrandedGateDecision(result), true);
  assertNoSecrets(result);
}

const EFFECTIVE_IMPLEMENTATION_AUTHORIZATION =
  'YES / EXACT_SLICE_ONLY / EFFECTIVE_AFTER_THIS_GOVERNANCE_PR_MERGES';
const DURABLE_SNAPSHOT_PRIMARY_TOKENS = Object.freeze(['YES', 'NO', 'CONSUMED']);
const CLOSED_DLP011_STATUS = 'CLOSED / FROZEN / VERIFIED';
const CONSUMED_DLP011_AUTHORIZATION = 'CONSUMED / NON-ACTIVE';

function snapshotPrimaryToken(value) {
  const text = String(value);
  const separator = text.indexOf(' / ');
  return (separator === -1 ? text : text.slice(0, separator)).trim();
}

function replaceCurrentSnapshotAuthorization(live, nextSnapshotAuth) {
  const parsed = parseRule02(live);
  const current = String(parsed.tecp.TECP_IMPLEMENTATION_AUTHORIZED);
  return live.replaceAll(
    `TECP_IMPLEMENTATION_AUTHORIZED = ${current}`,
    `TECP_IMPLEMENTATION_AUTHORIZED = ${nextSnapshotAuth}`,
  );
}

function replaceCurrentAwpAuthorization(live, nextAwpAuth) {
  const parsed = parseRule02(live);
  const current = String(parsed.tecp.implementationAuthorizationState.activeWorkPackage);
  // Line-anchored replacement avoids mutating TECP_DLP011_IMPLEMENTATION_AUTHORIZED
  // when the current AWP token is CONSUMED / NON-ACTIVE.
  return live
    .replaceAll(`\nIMPLEMENTATION_AUTHORIZED = ${current}\n`, `\nIMPLEMENTATION_AUTHORIZED = ${nextAwpAuth}\n`)
    .replaceAll(
      `\nTECP005_IMPLEMENTATION_AUTHORIZED = ${current}\n`,
      `\nTECP005_IMPLEMENTATION_AUTHORIZED = ${nextAwpAuth}\n`,
    );
}

function classifyRule02Heading(title) {
  return {
    historical: /^Historical\b/.test(title),
    superseded: title.includes('SUPERSEDED AS ACTIVE AUTHORITY'),
    closeout: title.includes('CLOSEOUT'),
    awp: title.includes('Active Work Package'),
    snapshot: title.startsWith('Canonical Project Progress Snapshot'),
    nextGate: title === 'Next Owner gate',
  };
}

function isActiveAwpHeading(flags) {
  return flags.awp && !flags.historical && !flags.superseded && !flags.closeout;
}

function splitRule02Sections(text) {
  const sections = [];
  let current = null;
  let inFence = false;
  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (trimmed.startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const heading = trimmed.match(/^(#{2,6})\s+(\S.*)$/);
    if (heading) {
      current = { title: heading[2].trim(), headingLine: raw, lines: [] };
      sections.push(current);
      continue;
    }
    if (current) current.lines.push(raw);
  }
  return sections;
}

function parseRule02AssignmentLine(raw) {
  let line = raw.trim();
  if (line.startsWith('- ') || line.startsWith('* ')) line = line.slice(2).trim();
  if (line.startsWith('**') && line.endsWith('**') && line.length > 4) {
    const inner = line.slice(2, -2).trim();
    if (!inner.includes('**')) line = inner;
  }
  const match = line.match(/^([A-Z][A-Z0-9_]*)(?:\s*\(([^)]+)\))?\s*=\s*(.+)$/);
  if (!match) return null;
  let value = match[3].trim();
  if (value.startsWith('`') && value.endsWith('`') && value.length >= 2) {
    value = value.slice(1, -1).trim();
  }
  if (!value) return null;
  return { key: match[1], value };
}

function collectSectionAssignments(section) {
  const assignments = [];
  for (const raw of section.lines) {
    const assignment = parseRule02AssignmentLine(raw);
    if (assignment) assignments.push(assignment);
  }
  return assignments;
}

function activeGovernanceSections(live) {
  const sections = splitRule02Sections(live).map((section) => ({
    ...section,
    flags: classifyRule02Heading(section.title),
    assignments: null,
  }));
  for (const section of sections) section.assignments = collectSectionAssignments(section);
  const snapshots = sections.filter((section) => section.flags.snapshot);
  const activeAwps = sections.filter((section) => isActiveAwpHeading(section.flags));
  const nextGates = sections.filter((section) => section.flags.nextGate);
  assert.equal(snapshots.length, 1, 'durable HIST-06 requires exactly one canonical progress snapshot');
  assert.equal(activeAwps.length, 1, 'durable HIST-06 requires exactly one active work package');
  assert.equal(nextGates.length, 1, 'durable HIST-06 requires exactly one next owner gate');
  return {
    snapshot: snapshots[0],
    activeAwp: activeAwps[0],
    nextGate: nextGates[0],
    active: [snapshots[0], activeAwps[0], nextGates[0]],
  };
}

function assignmentsForKey(section, key) {
  return section.assignments.filter((assignment) => assignment.key === key);
}

function replaceUniqueInSection(live, section, from, to) {
  const body = section.lines.join('\n');
  const count = body.split(from).length - 1;
  assert.equal(count, 1, `expected one active-section occurrence of ${from}`);
  const nextBody = body.replace(from, to);
  const original = `${section.headingLine}\n${body}`;
  assert.equal(live.includes(original), true, `active section ${section.title} was not uniquely located`);
  return live.replace(original, `${section.headingLine}\n${nextBody}`);
}

function assignmentLineForKey(section, key) {
  const matches = section.lines.filter((raw) => {
    const assignment = parseRule02AssignmentLine(raw);
    return assignment && assignment.key === key;
  });
  assert.equal(matches.length, 1, `expected one ${key} assignment line in ${section.title}`);
  return matches[0];
}

function replaceActiveAssignmentValue(live, section, key, nextValue) {
  const line = assignmentLineForKey(section, key);
  const assignment = parseRule02AssignmentLine(line);
  const nextLine = line.replace(assignment.value, nextValue);
  return replaceUniqueInSection(live, section, line, nextLine);
}

function removeActiveAssignment(live, section, key) {
  const line = assignmentLineForKey(section, key);
  return replaceUniqueInSection(live, section, `${line}\n`, '');
}

function insertAfterUniqueInSection(live, section, after, extra) {
  return replaceUniqueInSection(live, section, after, `${after}\n${extra}`);
}

function assertCurrentNoMarker(value, key, origin) {
  const text = String(value);
  assert.equal(
    snapshotPrimaryToken(text),
    'NO',
    `${origin} ${key} must remain current NO; ${key}=NO remains required`,
  );
  assert.equal(
    /(?:^|[\s/=])YES(?:$|[\s/])/.test(text) || text.includes(`${key}=YES`) || text.includes(`${key} = YES`),
    false,
    `${origin} ${key} must not coexist with YES; ${key}=NO remains required`,
  );
}

function assertEmbeddedCurrentExecutionAndOperationalNo(value, origin) {
  const text = String(value);
  assert.equal(
    text.includes('CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED=YES')
      || /CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED\s*=\s*YES/.test(text),
    false,
    `${origin} must not claim current implementation execution YES; CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED=NO remains required`,
  );
  assert.equal(
    text.includes('CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=YES')
      || /CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED\s*=\s*YES/.test(text)
      || text.includes('OPERATIONAL_YES'),
    false,
    `${origin} must not claim current operational execution YES; CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=NO remains required`,
  );
  assert.equal(
    text.includes('CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED=NO')
      || /CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED\s*=\s*NO/.test(text),
    true,
    `${origin} must keep current implementation execution NO; CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED=NO remains required`,
  );
  assert.equal(
    text.includes('CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=NO')
      || /CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED\s*=\s*NO/.test(text),
    true,
    `${origin} must keep current operational execution NO; CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=NO remains required`,
  );
}

function assertDurableHist06Rule02Invariant(live) {
  // Historical presence remains required and is not a substitute for active-section checks.
  assert.match(live, /TECP_DLP011_STATUS = CLOSED \/ FROZEN \/ VERIFIED/);
  assert.match(live, /TECP_DLP011_IMPLEMENTATION_AUTHORIZED = CONSUMED \/ NON-ACTIVE/);
  assert.match(live, /\*\*IMPLEMENTATION_AUTHORIZED = CONSUMED \/ NON-ACTIVE\*\*/);
  const parsed = parseRule02(live);
  const snapshotAuth = String(parsed.tecp.TECP_IMPLEMENTATION_AUTHORIZED);
  const primary = snapshotPrimaryToken(snapshotAuth);
  // Structural primary-token check is not a substitute for the security invariants below.
  assert.equal(
    DURABLE_SNAPSHOT_PRIMARY_TOKENS.includes(primary),
    true,
    `malformed or inconsistent snapshot primary token: ${primary}`,
  );
  assert.equal(
    snapshotAuth.includes('OPERATIONAL_YES'),
    false,
    'snapshot token must not contain OPERATIONAL_YES',
  );

  const active = activeGovernanceSections(live);
  const snapshotDlpStatus = assignmentsForKey(active.snapshot, 'TECP_DLP011_STATUS');
  const snapshotDlpAuth = assignmentsForKey(active.snapshot, 'TECP_DLP011_IMPLEMENTATION_AUTHORIZED');
  assert.equal(snapshotDlpStatus.length, 1, 'active snapshot must record DLP-011 status');
  assert.equal(snapshotDlpAuth.length, 1, 'active snapshot must record DLP-011 implementation authority');
  assert.equal(snapshotDlpStatus[0].value, CLOSED_DLP011_STATUS, 'active DLP-011 status must remain CLOSED / FROZEN / VERIFIED');
  assert.equal(
    snapshotDlpAuth[0].value,
    CONSUMED_DLP011_AUTHORIZATION,
    'active DLP-011 implementation authority must remain CONSUMED / NON-ACTIVE',
  );
  for (const section of active.active) {
    for (const assignment of assignmentsForKey(section, 'TECP_DLP011_STATUS')) {
      assert.equal(
        assignment.value,
        CLOSED_DLP011_STATUS,
        `active ${section.title} must not reactivate DLP-011 status`,
      );
    }
    for (const assignment of assignmentsForKey(section, 'TECP_DLP011_IMPLEMENTATION_AUTHORIZED')) {
      assert.equal(
        assignment.value,
        CONSUMED_DLP011_AUTHORIZATION,
        `active ${section.title} must not reactivate DLP-011 implementation authority`,
      );
    }
    for (const assignment of assignmentsForKey(section, 'TECP_IMPLEMENTATION_AUTHORIZED')) {
      assertEmbeddedCurrentExecutionAndOperationalNo(
        assignment.value,
        `active ${section.title} TECP_IMPLEMENTATION_AUTHORIZED`,
      );
    }
  }

  const awpExecution = assignmentsForKey(active.activeAwp, 'CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED');
  const awpOperational = assignmentsForKey(active.activeAwp, 'CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED');
  const nextOperational = assignmentsForKey(active.nextGate, 'CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED');
  assert.equal(awpExecution.length, 1, 'active AWP must contain exactly one current implementation execution assignment');
  assert.equal(awpOperational.length, 1, 'active AWP must contain exactly one current operational execution assignment');
  assert.equal(nextOperational.length, 1, 'next owner gate must contain exactly one current operational execution assignment');
  assertCurrentNoMarker(awpExecution[0].value, 'CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED', 'active AWP');
  assertCurrentNoMarker(awpOperational[0].value, 'CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED', 'active AWP');
  assertCurrentNoMarker(nextOperational[0].value, 'CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED', 'next owner gate');

  if (primary === 'YES') {
    // YES is parser eligibility only. Authentic activation and current execution remain distinct.
    assert.match(snapshotAuth, /CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED=NO/);
    assert.match(snapshotAuth, /CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=NO/);
    assert.match(snapshotAuth, /REQUIRES_DISTINCT_OWNER_IMPLEMENTATION_INSTRUCTION/);
  }
  if (primary === 'CONSUMED' || primary === 'NO') {
    const awp = String(parsed.tecp.implementationAuthorizationState.activeWorkPackage || '');
    assert.notEqual(
      awp,
      EFFECTIVE_IMPLEMENTATION_AUTHORIZATION,
      'CONSUMED or NO snapshot must not leave reusable effective YES authority',
    );
  }

  const d3 = assignmentsForKey(active.activeAwp, 'D3_GITHUB_E2E_REDIS_TOPOLOGY');
  const d6 = assignmentsForKey(active.activeAwp, 'D6_S2_GATE');
  const d7 = assignmentsForKey(active.activeAwp, 'D7_TYPESCRIPT_DEBT');
  assert.equal(d3.length, 1, 'active AWP must keep D3 tracked');
  assert.equal(d6.length, 1, 'active AWP must keep D6 tracked');
  assert.equal(d7.length, 1, 'active AWP must keep D7 tracked');
  assert.match(d3[0].value, /^TRACKED_UNWAIVED_DEBT/);
  assert.match(d6[0].value, /^TRACKED_UNWAIVED_DEBT \/ 3_ENOBUFS_PLUS_18_HISTORICAL_LIVE_SLICE_MISMATCHES/);
  assert.match(d7[0].value, /^TRACKED_UNWAIVED/);
  return parsed;
}

test('TB-01 public factory forgery is sealed (canonical source)', () => {
  assert.throws(
    () => createTestOnlyAttestedCanonicalRule02Source({
      repositoryId: GATE_REPOSITORY_ID,
      canonicalSha: CANONICAL_MAIN_SHA_PIN,
      rule02Text: loadHistoricalActivationRule02Text(),
      mergedProvenance: true,
      attestedByPrivilegedFactory: true,
    }),
    /PUBLIC_CANONICAL_RULE02_SOURCE_CONSTRUCTION_FORBIDDEN/,
  );
  assert.throws(
    () => createCanonicalRule02Source({
      attestedByPrivilegedFactory: true,
      repositoryId: GATE_REPOSITORY_ID,
      canonicalSha: CANONICAL_MAIN_SHA_PIN,
      rule02Text: 'x',
      sourceKind: 'TEST_ONLY_ATTESTED',
    }),
    /PUBLIC_CANONICAL_RULE02_SOURCE_CONSTRUCTION_FORBIDDEN/,
  );
});

test('TB-02 public tip / key registry / verifier factories sealed', () => {
  assert.throws(
    () => createTrustedTipAttestation({
      tipSha: CANONICAL_MAIN_SHA_PIN,
      tipDigest: 'a'.repeat(64),
      attestedByPrivilegedFactory: true,
    }),
    /PUBLIC_TIP_ATTESTATION_CONSTRUCTION_FORBIDDEN/,
  );
  assert.throws(() => createOwnerInstructionKeyRegistry([]), /FORBIDDEN/);
  assert.throws(() => createOwnerInstructionRevocationRegistry(), /FORBIDDEN/);
  assert.throws(() => createOwnerInstructionClock(), /FORBIDDEN/);
  assert.throws(() => createOwnerImplementationInstructionVerifier({}), /FORBIDDEN/);
});

test('TB-03 attacker-controlled evaluate without trust root → DENY_MISSING_TRUST_ROOT', () => {
  const result = evaluateEffectiveImplementationAuthorization({
    testOnlyEnvironment: true,
    expectedCanonicalSha: CANONICAL_MAIN_SHA_PIN,
    expectedRule02DigestSha256: '0'.repeat(64),
    repositoryId: GATE_REPOSITORY_ID,
    sliceId: GATE_SLICE_ID,
    operationClass: GATE_OPERATION_CLASS,
    governanceRevision: DEFAULT_GOVERNANCE_REVISION,
    authorizedFileScope: [...GATE_AUTHORIZED_FILE_SCOPE],
    ownerInstructionEncoded: 'aa.bb',
  });
  assertDeny(result, GATE_DECISIONS.DENY_MISSING_TRUST_ROOT);
});

test('TB-04 attacker-supplied branded-looking trust objects on evaluate → DENY', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    instructionOverrides: { jti: 'caller-trust-objects' },
    canonicalRule02Source: { kind: 'FORGED', mergedProvenance: true },
  }));
  assertDeny(result, GATE_DECISIONS.DENY_CALLER_SUPPLIED_TRUST_OBJECTS);
});

test('TB-05 attacker key registry / verifier injection → DENY', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    instructionOverrides: { jti: 'attacker-registry' },
    keyRegistry: { lookup() { return { ok: true }; } },
    ownerInstructionVerifier: { consumeOnAllow: true, verify() { return { ok: true }; } },
  }));
  assertDeny(result, GATE_DECISIONS.DENY_CALLER_SUPPLIED_TRUST_OBJECTS);
});

test('TB-06 trust root rejects caller-supplied keys/registries at construction', () => {
  assert.throws(() => createDisposableEffectiveAuthorizationTrustRoot({
    privilegedTrustInjection: DISPOSABLE_TRUST_INJECTION_TOKEN,
    canonicalSha: CANONICAL_MAIN_SHA_PIN,
    mergedProvenance: true,
    activationPr: '#266',
    privateKeyPem: 'BEGIN PRIVATE KEY',
  }), /CALLER_SUPPLIED_TRUST_OBJECTS_FORBIDDEN/);
  assert.throws(() => createDisposableEffectiveAuthorizationTrustRoot({
    canonicalSha: CANONICAL_MAIN_SHA_PIN,
    mergedProvenance: true,
    activationPr: '#266',
  }), /DISPOSABLE_TRUST_INJECTION_TOKEN_REQUIRED/);
});

test('TB-07 end-to-end public-factory attack cannot ALLOW', () => {
  // Ordinary importer path: try every public factory then evaluate.
  let factoryThrew = 0;
  for (const fn of [
    () => createTestOnlyAttestedCanonicalRule02Source({
      attestedByPrivilegedFactory: true,
      repositoryId: GATE_REPOSITORY_ID,
      canonicalSha: CANONICAL_MAIN_SHA_PIN,
      rule02Text: loadHistoricalActivationRule02Text(),
      mergedProvenance: true,
    }),
    () => createTrustedTipAttestation({
      tipSha: CANONICAL_MAIN_SHA_PIN,
      tipDigest: 'b'.repeat(64),
      attestedByPrivilegedFactory: true,
    }),
    () => createOwnerInstructionKeyRegistry([{
      kid: 'atk',
      issuer: 'atk',
      publicKeyPem: 'x',
    }]),
    () => createOwnerImplementationInstructionVerifier({
      keyRegistry: {},
      revocationRegistry: {},
      clock: {},
      consumeOnAllow: true,
    }),
  ]) {
    try {
      fn();
    } catch {
      factoryThrew += 1;
    }
  }
  assert.equal(factoryThrew, 4);

  // Even with a self-made opaque-looking object, evaluate DENYs.
  const forgedRoot = Object.freeze({
    kind: 'TECP_DLP011_DISPOSABLE_EFFECTIVE_AUTHORIZATION_TRUST_ROOT',
    testOnly: true,
  });
  const result = evaluateEffectiveImplementationAuthorization({
    testOnlyEnvironment: true,
    trustRoot: forgedRoot,
    expectedCanonicalSha: CANONICAL_MAIN_SHA_PIN,
    expectedRule02DigestSha256: 'c'.repeat(64),
    repositoryId: GATE_REPOSITORY_ID,
    sliceId: GATE_SLICE_ID,
    operationClass: GATE_OPERATION_CLASS,
    governanceRevision: DEFAULT_GOVERNANCE_REVISION,
    authorizedFileScope: [...GATE_AUTHORIZED_FILE_SCOPE],
    ownerInstructionEncoded: 'dead.beef',
  });
  assertDeny(result, GATE_DECISIONS.DENY_MISSING_TRUST_ROOT);
});

test('A1 same-process public trust-root self-install → ALLOW (installer residual, NOT sealed)', () => {
  // Decisive reproduction: ordinary importer uses public installer APIs.
  // This ALLOW is OUTSIDE the proven untrusted-request boundary (Disposition A).
  const rule02Text = loadHistoricalActivationRule02Text();
  const installed = createDisposableEffectiveAuthorizationTrustRoot({
    privilegedTrustInjection: DISPOSABLE_TRUST_INJECTION_TOKEN,
    canonicalSha: CANONICAL_MAIN_SHA_PIN,
    disposableRule02Override: rule02Text,
    mergedProvenance: true,
    activationPr: '#266',
  });
  assert.equal(isTrustInstallerCapability(installed.installerCapability), true);
  const view = getTrustRootPublicView(installed.trustRoot);
  const issued = issueOwnerInstructionFromTrustRoot(installed.installerCapability, {
    jti: 'self-install-allow',
    governanceRevision: DEFAULT_GOVERNANCE_REVISION,
  });
  assert.equal(issued.ok, true);
  const result = evaluateEffectiveImplementationAuthorization({
    testOnlyEnvironment: true,
    trustRoot: installed.trustRoot,
    expectedCanonicalSha: view.canonicalSha,
    expectedRule02DigestSha256: view.rule02DigestSha256,
    repositoryId: GATE_REPOSITORY_ID,
    sliceId: GATE_SLICE_ID,
    operationClass: GATE_OPERATION_CLASS,
    governanceRevision: DEFAULT_GOVERNANCE_REVISION,
    authorizedFileScope: [...GATE_AUTHORIZED_FILE_SCOPE],
    ownerInstructionEncoded: issued.instruction.encoded,
  });
  assert.equal(result.ok, true);
  assert.equal(result.decision, GATE_DECISIONS.ALLOW);
  assert.equal(result.operational, false);
  assert.equal(installed.trustRoot.sameProcessTrustInstallerResidual, true);
});

test('A2 public construction latch opens branding but cannot satisfy evaluate alone', () => {
  let brandedRegistry = null;
  withPrivilegedOwnerInstructionConstruction(() => {
    const ctors = getPrivilegedOwnerInstructionConstructors();
    brandedRegistry = ctors.createOwnerInstructionKeyRegistry([]);
  });
  assert.ok(brandedRegistry);
  // Latch-minted registry cannot be injected into evaluate.
  const h = createDisposableMergeEffectivenessHarness();
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    instructionOverrides: { jti: 'latch-inject' },
    keyRegistry: brandedRegistry,
  }));
  assertDeny(result, GATE_DECISIONS.DENY_CALLER_SUPPLIED_TRUST_OBJECTS);
});

test('A3 opaque trustRoot alone cannot issue / mutate / revoke (installerCapability required)', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const rootOnly = h.trustRoot;
  assert.throws(
    () => issueOwnerInstructionFromTrustRoot(rootOnly, {
      governanceRevision: DEFAULT_GOVERNANCE_REVISION,
      jti: 'handle-only-issue',
    }),
    /TRUST_INSTALLER_CAPABILITY_REQUIRED/,
  );
  assert.throws(
    () => replaceTrustRootProvenance(rootOnly, {
      privilegedTrustInjection: DISPOSABLE_TRUST_INJECTION_TOKEN,
      rule02Text: synthesizeClosedRule02Text(),
      mergedProvenance: true,
      activationPr: '#266',
    }),
    /TRUST_INSTALLER_CAPABILITY_REQUIRED/,
  );
  assert.throws(
    () => revokeTrustRootJti(rootOnly, 'any-jti'),
    /TRUST_INSTALLER_CAPABILITY_REQUIRED/,
  );
  // Read/evaluate still work with root alone.
  const view = getTrustRootPublicView(rootOnly);
  assert.equal(typeof view.rule02DigestSha256, 'string');
  const issued = h.issueExactSliceInstruction({ jti: 'root-only-eval' });
  const allow = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: issued.instruction.encoded,
  }));
  assert.equal(allow.ok, true);
  // Fence recheck uses trustRoot (unprivileged).
  const fenceOk = assertMutationFenceFresh(allow.authorization.fence, rootOnly);
  assert.equal(fenceOk.ok, true);
});

test('A4 forged installerCapability cannot bind to a foreign trustRoot', () => {
  assert.throws(
    () => issueOwnerInstructionFromTrustRoot({
      kind: 'TECP_DLP011_TRUST_INSTALLER_CAPABILITY',
      testOnly: true,
    }, { governanceRevision: DEFAULT_GOVERNANCE_REVISION, jti: 'forged-cap' }),
    /TRUST_INSTALLER_CAPABILITY_REQUIRED/,
  );
});

test('01 canonical closed Rule02 → DENY_CANONICAL_CLOSED', () => {
  const h = createDisposableMergeEffectivenessHarness();
  h.useClosedProvenance();
  const v = h.view();
  const issued = h.issueExactSliceInstruction({
    jti: 'closed-jti',
    rule02DigestSha256: v.rule02DigestSha256,
    canonicalSha: v.canonicalSha,
  });
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: issued.instruction.encoded,
  }));
  assertDeny(result, GATE_DECISIONS.DENY_CANONICAL_CLOSED);
});

test('02 unmerged YES-token proposal → DENY_UNMERGED_YES_TOKEN', () => {
  const h = createDisposableMergeEffectivenessHarness();
  h.useUnmergedYesProvenance();
  const v = h.view();
  const issued = h.issueExactSliceInstruction({
    jti: 'unmerged-jti',
    rule02DigestSha256: v.rule02DigestSha256,
    canonicalSha: v.canonicalSha,
  });
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: issued.instruction.encoded,
  }));
  assertDeny(result, GATE_DECISIONS.DENY_UNMERGED_YES_TOKEN);
});

test('03 forged Rule02 parse failure → DENY_FORGED_RULE02', () => {
  const h = createDisposableMergeEffectivenessHarness();
  h.useForgedRule02Provenance();
  const v = h.view();
  const issued = h.issueExactSliceInstruction({
    jti: 'forged-jti',
    rule02DigestSha256: v.rule02DigestSha256,
    canonicalSha: v.canonicalSha,
  });
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: issued.instruction.encoded,
  }));
  assertDeny(result, GATE_DECISIONS.DENY_FORGED_RULE02);
});

test('04 missing owner instruction → DENY_MISSING_OWNER_INSTRUCTION', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: '',
  }));
  assertDeny(result, GATE_DECISIONS.DENY_MISSING_OWNER_INSTRUCTION);
});

test('05 wrong canonical SHA → DENY_WRONG_CANONICAL_SHA', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    expectedCanonicalSha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    instructionOverrides: { jti: 'wrong-sha' },
  }));
  assertDeny(result, GATE_DECISIONS.DENY_WRONG_CANONICAL_SHA);
});

test('06 wrong Rule02 digest → DENY_WRONG_RULE02_DIGEST', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    expectedRule02DigestSha256: '0'.repeat(64),
    instructionOverrides: { jti: 'wrong-digest' },
  }));
  assertDeny(result, GATE_DECISIONS.DENY_WRONG_RULE02_DIGEST);
});

test('07 fake merged/canonical caller flags → DENY_FAKE_MERGED_FLAG', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    merged: true,
    canonical: true,
    branchName: 'main',
    instructionOverrides: { jti: 'fake-merged' },
  }));
  assertDeny(result, GATE_DECISIONS.DENY_FAKE_MERGED_FLAG);
});

test('08 forged branded tip via drift before evaluate → DENY_STALE_TIP', () => {
  const h = createDisposableMergeEffectivenessHarness();
  h.driftTip({ tipDigest: '1'.repeat(64) });
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    instructionOverrides: { jti: 'stale-tip' },
  }));
  assertDeny(result, GATE_DECISIONS.DENY_STALE_TIP);
});

test('10 invalid signature → DENY_OWNER_INSTRUCTION', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const issued = h.issueExactSliceInstruction({ jti: 'badsig' });
  const bad = h.forgeInvalidSignatureInstruction(issued.instruction.encoded);
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: bad,
  }));
  assertDeny(result, GATE_DECISIONS.DENY_OWNER_INSTRUCTION);
});

test('11 foreign-key signed instruction → DENY_OWNER_INSTRUCTION', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const issued = h.issueExactSliceInstruction({ jti: 'foreign-base' });
  const claims = { ...issued.instruction.claims, jti: 'foreign-jti-1', kid: 'unknown-kid' };
  const encoded = h.signClaimsWithForeignKey(claims);
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: encoded,
  }));
  assertDeny(result, GATE_DECISIONS.DENY_OWNER_INSTRUCTION);
});

test('12 wrong scope or action → DENY_WRONG_SCOPE_OR_ACTION', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    operationClass: 'DEPLOY_PRODUCTION',
    instructionOverrides: { jti: 'wrong-op' },
  }));
  assertDeny(result, GATE_DECISIONS.DENY_WRONG_SCOPE_OR_ACTION);
});

test('12b wrong authorized paths → DENY_WRONG_SCOPE_OR_ACTION', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    authorizedFileScope: ['tecp/src/evil.js'],
    instructionOverrides: { jti: 'wrong-paths' },
  }));
  assertDeny(result, GATE_DECISIONS.DENY_WRONG_SCOPE_OR_ACTION);
});

test('13 wrong repository or slice → DENY_WRONG_REPOSITORY_OR_SLICE', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    sliceId: 'TECP-DLP-999-FAKE',
    instructionOverrides: { jti: 'wrong-slice' },
  }));
  assertDeny(result, GATE_DECISIONS.DENY_WRONG_REPOSITORY_OR_SLICE);
});

test('14 expired instruction → DENY_OWNER_INSTRUCTION', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const issued = h.issueExactSliceInstruction({ jti: 'exp-jti', ttlMs: 1_000 });
  h.advanceClock(5_000);
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: issued.instruction.encoded,
  }));
  assertDeny(result, GATE_DECISIONS.DENY_OWNER_INSTRUCTION);
});

test('15 revoked instruction → DENY_OWNER_INSTRUCTION', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const issued = h.issueExactSliceInstruction({ jti: 'revoked-jti-dlp011' });
  h.revokeJti('revoked-jti-dlp011');
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: issued.instruction.encoded,
  }));
  assertDeny(result, GATE_DECISIONS.DENY_OWNER_INSTRUCTION);
});

test('16 consumed instruction → DENY_OWNER_INSTRUCTION', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const issued = h.issueExactSliceInstruction({ jti: 'consume-once-jti' });
  const first = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: issued.instruction.encoded,
  }));
  assert.equal(first.ok, true);
  const second = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: issued.instruction.encoded,
  }));
  assertDeny(second, GATE_DECISIONS.DENY_OWNER_INSTRUCTION);
});

test('17 replayed JTI (explicit consume) → DENY', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const issued = h.issueExactSliceInstruction({ jti: 'replay-jti' });
  assert.equal(h.consumeJti('replay-jti'), true);
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: issued.instruction.encoded,
  }));
  assertDeny(result, GATE_DECISIONS.DENY_OWNER_INSTRUCTION);
});

test('18 unavailable clock → DENY_CLOCK_OR_REVOCATION_UNAVAILABLE', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const issued = h.issueExactSliceInstruction({ jti: 'clock-jti' });
  h.installUnavailableClock();
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: issued.instruction.encoded,
  }));
  assertDeny(result, GATE_DECISIONS.DENY_CLOCK_OR_REVOCATION_UNAVAILABLE);
});

test('19 tip drift between evaluation and mutation fence → DENY_TIP_DRIFT', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const issued = h.issueExactSliceInstruction({ jti: 'fence-jti' });
  const first = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: issued.instruction.encoded,
  }));
  assert.equal(first.ok, true);
  h.driftTip({ tipDigest: '2'.repeat(64) });
  const fenceResult = assertMutationFenceFresh(first.authorization.fence, h.trustRoot);
  assertDeny(fenceResult, GATE_DECISIONS.DENY_TIP_DRIFT);
});

test('21 caller-provided AuthorizedInvocation → DENY_CALLER_AUTHORIZED_INVOCATION', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    authorizedInvocation: { ok: true, decision: 'ALLOW' },
    instructionOverrides: { jti: 'authz-inv' },
  }));
  assertDeny(result, GATE_DECISIONS.DENY_CALLER_AUTHORIZED_INVOCATION);
});

test('22 malformed / oversized instruction → DENY_MALFORMED_OR_OVERSIZED', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const oversized = `${'A'.repeat(33 * 1024)}.${'B'.repeat(64)}`;
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: oversized,
  }));
  assertDeny(result, GATE_DECISIONS.DENY_MALFORMED_OR_OVERSIZED);
});

test('22b malformed encoding → DENY', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: 'not-a-valid-token',
  }));
  assert.equal(result.ok, false);
  assert.equal(
    result.decision === GATE_DECISIONS.DENY_OWNER_INSTRUCTION
      || result.decision === GATE_DECISIONS.DENY_MALFORMED_OR_OVERSIZED,
    true,
  );
  assertNoSecrets(result);
});

test('23 secret-containing error/result must not leak private keys', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const issued = h.issueExactSliceInstruction({ jti: 'noleak' });
  const bad = h.forgeInvalidSignatureInstruction(issued.instruction.encoded);
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: bad,
  }));
  assert.equal(result.ok, false);
  assertNoSecrets(result);
  assertNoSecrets(h.view());
});

test('24 concurrent conflicting authorization attempts → DENY', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const token = __testOnlyEvaluationLockHooks.hold();
  assert.ok(token);
  try {
    const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
      instructionOverrides: { jti: 'concurrent-jti' },
    }));
    assertDeny(result, GATE_DECISIONS.DENY_CONFLICTING_AUTHORIZATION);
  } finally {
    __testOnlyEvaluationLockHooks.release(token);
  }
});

test('25 valid TEST_ONLY merged provenance + exact-slice owner instruction → ALLOW', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const issued = h.issueExactSliceInstruction({ jti: 'allow-jti-final' });
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: issued.instruction.encoded,
  }));
  assert.equal(result.ok, true);
  assert.equal(result.decision, GATE_DECISIONS.ALLOW);
  assert.equal(result.standingAuthority, false);
  assert.equal(result.operational, false);
  assert.equal(result.performsDatabaseWrite, false);
  assert.equal(result.executesWorker, false);
  assert.equal(result.authorization.reusable, false);
  assert.equal(result.authorization.sliceId, GATE_SLICE_ID);
  assertNoSecrets(result);

  const fenceOk = assertMutationFenceFresh(result.authorization.fence, h.trustRoot);
  assert.equal(fenceOk.ok, true);

  const replay = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: issued.instruction.encoded,
  }));
  assertDeny(replay, GATE_DECISIONS.DENY_OWNER_INSTRUCTION);
});

test('25b authorization check does not claim DB write or Worker execution', () => {
  const h = createDisposableMergeEffectivenessHarness();
  h.useClosedProvenance();
  const v = h.view();
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: h.issueExactSliceInstruction({
      jti: 'closed-db',
      rule02DigestSha256: v.rule02DigestSha256,
      canonicalSha: v.canonicalSha,
    }).instruction.encoded,
  }));
  assert.equal(result.performsDatabaseWrite, false);
  assert.equal(result.executesWorker, false);
});

test('P1 governanceRevision mismatch → DENY', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    governanceRevision: 'WRONG_REVISION_20261103',
    instructionOverrides: {
      jti: 'rev-mismatch-jti',
      governanceRevision: 'WRONG_REVISION_20261103',
    },
  }));
  assertDeny(result, GATE_DECISIONS.DENY_GOVERNANCE_REVISION_MISMATCH);
});

test('P1 parsed authorizedFileScope mismatch → DENY_PARSED_SCOPE_MISMATCH', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const mutated = loadHistoricalActivationRule02Text().replace(
    'tecp/test/disposableMergeEffectivenessHarness.js',
    'tecp/test/evilExtraPath.js',
  );
  h.replaceProvenance({
    rule02Text: mutated,
    mergedProvenance: true,
    activationPr: '#266',
  });
  const v = h.view();
  const issued = h.issueExactSliceInstruction({
    jti: 'scope-mismatch-jti',
    rule02DigestSha256: v.rule02DigestSha256,
  });
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: issued.instruction.encoded,
  }));
  assertDeny(result, GATE_DECISIONS.DENY_PARSED_SCOPE_MISMATCH);
});

test('P1 parsed active slice mismatch → DENY_PARSED_SLICE_MISMATCH', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const mutated = loadHistoricalActivationRule02Text().replaceAll(
    'TECP-DLP-011-DISPOSABLE-MERGE-EFFECTIVENESS-AUTHORIZATION-GATE',
    'TECP-DLP-999-FAKE-SLICE',
  );
  h.replaceProvenance({
    rule02Text: mutated,
    mergedProvenance: true,
    activationPr: '#266',
  });
  const v = h.view();
  const issued = h.issueExactSliceInstruction({
    jti: 'slice-mismatch-jti',
    rule02DigestSha256: v.rule02DigestSha256,
  });
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: issued.instruction.encoded,
  }));
  assertDeny(result, GATE_DECISIONS.DENY_PARSED_SLICE_MISMATCH);
});

test('explicit testOnlyEnvironment required', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const input = h.buildGateInput({ instructionOverrides: { jti: 'env-jti' } });
  delete input.testOnlyEnvironment;
  const result = evaluateEffectiveImplementationAuthorization(input);
  assertDeny(result, GATE_DECISIONS.DENY_ENVIRONMENT_NOT_TEST_ONLY);
});

test('non-claims: closed/unmerged helpers still distinguish validator residual', () => {
  assert.equal(synthesizeUnmergedYesTokenRule02Text().includes('YES / EXACT_SLICE_ONLY'), true);
  assert.equal(synthesizeClosedRule02Text().includes('CONSUMED / NON-ACTIVE'), true);
});

test('cross-slice grant via foreign-signed instruction DENY', () => {
  const h = createDisposableMergeEffectivenessHarness();
  const issued = h.issueExactSliceInstruction({ jti: 'cross-base' });
  const claims = {
    ...issued.instruction.claims,
    jti: 'cross-slice-jti',
    sliceId: 'TECP-DLP-010-DISPOSABLE-LOCAL-WRITER-SIDECAR-ISOLATION-PROOF',
  };
  // Re-sign with harness foreign key (not trust-root key)
  const encoded = h.signClaimsWithForeignKey(claims);
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    ownerInstructionEncoded: encoded,
  }));
  assertDeny(result, GATE_DECISIONS.DENY_OWNER_INSTRUCTION);
});

test('real canonical source mismatch: wrong expected digest vs trust root', () => {
  const h = createDisposableMergeEffectivenessHarness();
  // Trust root holds pinned historical activation Rule02; caller lies about digest expectation.
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    expectedRule02DigestSha256: digestMismatch(),
    instructionOverrides: { jti: 'canon-mismatch' },
  }));
  assertDeny(result, GATE_DECISIONS.DENY_WRONG_RULE02_DIGEST);
});

function digestMismatch() {
  return 'f'.repeat(64);
}


test('HIST-01 historical fixture digest matches approved source', () => {
  const text = loadHistoricalActivationRule02Text();
  assert.equal(digestRule02(text), HISTORICAL_RULE02_SHA256);
  assert.equal(HISTORICAL_RULE02_GIT_BLOB_SHA, 'fa8c90186e155f2d3386e4065a44f1dc5762cc1c');
  assert.match(text, new RegExp(`GOVERNANCE_REVISION = ${HISTORICAL_GOVERNANCE_REVISION}`));
  const h = createDisposableMergeEffectivenessHarness();
  assert.equal(h.historicalRule02Pinned, true);
  assert.equal(h.historicalRule02Sha256, HISTORICAL_RULE02_SHA256);
  assert.equal(h.view().rule02DigestSha256, HISTORICAL_RULE02_SHA256);
});

test('HIST-02 live closeout revision differs from historical pin without breaking historical proof', () => {
  const live = loadLiveWorkspaceRule02Text();
  const hist = loadHistoricalActivationRule02Text();
  assert.notEqual(digestRule02(live), digestRule02(hist));
  assert.match(live, /DLP011_CLOSEOUT_20261103/);
  assert.doesNotMatch(hist, /DLP011_CLOSEOUT_20261103/);
  const h = createDisposableMergeEffectivenessHarness();
  const allow = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    instructionOverrides: { jti: 'hist-02-allow' },
  }));
  assert.equal(allow.ok, true);
  assert.equal(allow.decision, GATE_DECISIONS.ALLOW);
  assert.equal(allow.operational, false);
});

test('HIST-03 missing immutable historical fixture fails closed (no live fallback)', async () => {
  assert.throws(
    () => verifyHistoricalRule02Text(''),
    /HISTORICAL_RULE02_MISSING_OR_EMPTY/,
  );
  assert.throws(
    () => verifyHistoricalRule02Text('too-short'),
    /HISTORICAL_RULE02_MISSING_OR_EMPTY/,
  );

  const { existsSync, mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { randomBytes } = await import('node:crypto');
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const {
    HISTORICAL_FIXTURE_PATH,
  } = await import('./disposableMergeEffectivenessHarness.js');

  // Checked-in fixture must remain present and untouched throughout this test.
  assert.equal(existsSync(HISTORICAL_FIXTURE_PATH), true);
  const beforeDigest = digestRule02(readFileSync(HISTORICAL_FIXTURE_PATH, 'utf8'));
  assert.equal(beforeDigest, HISTORICAL_RULE02_SHA256);

  const isolRoot = mkdtempSync(join(tmpdir(), `tecp-dlp011f-hist03-${process.pid}-`));
  const missingPath = join(
    isolRoot,
    `absent-${randomBytes(8).toString('hex')}.mdc`,
  );
  const corruptedPath = join(isolRoot, `corrupted-${randomBytes(8).toString('hex')}.mdc`);
  const wrongRevPath = join(isolRoot, `wrongrev-${randomBytes(8).toString('hex')}.mdc`);

  try {
    // Missing fixture path: exercise real loader + verify path; never touch checked-in file.
    assert.throws(
      () => loadHistoricalActivationRule02Text({
        fixturePath: missingPath,
        allowGitBlobFallback: false,
      }),
      /HISTORICAL_RULE02_UNAVAILABLE/,
    );

    // Corrupted fixture content at isolated path → digest mismatch (same verify path).
    writeFileSync(corruptedPath, '# not-the-pinned-historical-rule02\n', 'utf8');
    assert.throws(
      () => loadHistoricalActivationRule02Text({
        fixturePath: corruptedPath,
        allowGitBlobFallback: false,
      }),
      /HISTORICAL_RULE02_MISSING_OR_EMPTY|HISTORICAL_RULE02_DIGEST_MISMATCH/,
    );

    // Wrong revision at isolated path → digest/revision reject (still no live fallback).
    const good = loadHistoricalActivationRule02Text();
    const wrongRev = good.replaceAll(
      `**GOVERNANCE_REVISION = ${HISTORICAL_GOVERNANCE_REVISION}**`,
      '**GOVERNANCE_REVISION = DLP011_CLOSEOUT_20261103**',
    );
    writeFileSync(wrongRevPath, wrongRev, 'utf8');
    assert.throws(
      () => loadHistoricalActivationRule02Text({
        fixturePath: wrongRevPath,
        allowGitBlobFallback: false,
      }),
      /HISTORICAL_RULE02_DIGEST_MISMATCH|HISTORICAL_RULE02_REVISION_MISSING/,
    );

    // Live Rule02 is available but must never substitute for a missing historical fixture.
    const live = loadLiveWorkspaceRule02Text();
    assert.match(live, /DLP011_CLOSEOUT_20261103/);
    assert.notEqual(digestRule02(live), HISTORICAL_RULE02_SHA256);

    // Concurrent child processes: each uses its own missing path; parent still loads pin.
    const harnessUrl = new URL('./disposableMergeEffectivenessHarness.js', import.meta.url).href;
    const childScript = `
      import { loadHistoricalActivationRule02Text } from ${JSON.stringify(harnessUrl)};
      const missing = process.env.TECP_HIST03_MISSING_PATH;
      try {
        loadHistoricalActivationRule02Text({ fixturePath: missing, allowGitBlobFallback: false });
        console.log('UNEXPECTED_ALLOW');
        process.exit(2);
      } catch (err) {
        const msg = String(err && err.message ? err.message : err);
        if (!/HISTORICAL_RULE02_UNAVAILABLE/.test(msg)) {
          console.error(msg);
          process.exit(3);
        }
        process.exit(0);
      }
    `;
    const children = [];
    for (let i = 0; i < 4; i += 1) {
      const childMissing = join(
        isolRoot,
        `child-missing-${i}-${randomBytes(4).toString('hex')}.mdc`,
      );
      children.push(spawnSync(
        process.execPath,
        ['--input-type=module', '-e', childScript],
        {
          env: {
            ...process.env,
            TECP_HIST03_MISSING_PATH: childMissing,
            TECP_DLP011_ALLOW_GIT_BLOB_FALLBACK: '',
          },
          encoding: 'utf8',
          timeout: 15_000,
          cwd: fileURLToPath(new URL('.', import.meta.url)),
        },
      ));
    }
    for (const child of children) {
      assert.equal(child.status, 0, `child stderr=${child.stderr || ''}`);
    }
    assert.equal(
      digestRule02(loadHistoricalActivationRule02Text()),
      HISTORICAL_RULE02_SHA256,
    );
  } finally {
    rmSync(isolRoot, { recursive: true, force: true });
  }

  // Checked-in fixture still present and byte-identical after failure injection.
  assert.equal(existsSync(HISTORICAL_FIXTURE_PATH), true);
  const afterDigest = digestRule02(readFileSync(HISTORICAL_FIXTURE_PATH, 'utf8'));
  assert.equal(afterDigest, HISTORICAL_RULE02_SHA256);
  assert.equal(afterDigest, beforeDigest);
  assert.equal(digestRule02(loadHistoricalActivationRule02Text()), HISTORICAL_RULE02_SHA256);
});

test('HIST-04 tampered historical fixture fails closed', () => {
  const good = loadHistoricalActivationRule02Text();
  const tampered = `${good}\n**TAMPERED_FOR_TEST = true**\n`;
  assert.throws(
    () => verifyHistoricalRule02Text(tampered),
    /HISTORICAL_RULE02_DIGEST_MISMATCH/,
  );
  const wrongRev = good.replaceAll(
    `**GOVERNANCE_REVISION = ${HISTORICAL_GOVERNANCE_REVISION}**`,
    '**GOVERNANCE_REVISION = DLP011_CLOSEOUT_20261103**',
  );
  assert.throws(
    () => verifyHistoricalRule02Text(wrongRev),
    /HISTORICAL_RULE02_DIGEST_MISMATCH|HISTORICAL_RULE02_REVISION_MISSING/,
  );
});

test('HIST-05 historical fixture cannot authorize current live DLP-011 re-execution', () => {
  const live = loadLiveWorkspaceRule02Text();
  const hist = loadHistoricalActivationRule02Text();
  assert.notEqual(digestRule02(live), digestRule02(hist));
  const parsed = parseRule02(live);
  // Closed DLP-011 slice id must not validate as the active work package.
  const decision = validateGovernance(parsed, {
    sliceId: GATE_SLICE_ID,
    authorityClass: 'ENGINEERING_CONTROL_PLANE',
    riskTier: 'Tier 3',
    requestedPaths: [...GATE_AUTHORIZED_FILE_SCOPE],
    operationClass: 'IMPLEMENT',
    requiresDeploy: false,
    requiresProductionMutation: false,
  });
  assert.equal(decision.allowed, false);
  assert.match(decision.decision, /^DENY_/);
  assert.equal(
    parsed.lifecyclePrecedence.implementationAuthorizationEffective,
    'CONSUMED / NON-ACTIVE',
  );
  // Live closeout provenance through the disposable gate still DENY for historical DLP-011 ALLOW path.
  const closedHarness = createDisposableMergeEffectivenessHarness({
    privilegedRule02Override: true,
    mergedRule02Text: synthesizeClosedRule02Text(hist),
  });
  const gateDeny = evaluateEffectiveImplementationAuthorization(closedHarness.buildGateInput({
    instructionOverrides: { jti: 'hist-05-closed-live-deny' },
  }));
  assertDeny(gateDeny, GATE_DECISIONS.DENY_CANONICAL_CLOSED);
});

test('HIST-06 live Rule02 keeps DLP-011 closed; Snapshot eligibility is not operational YES', () => {
  const live = loadLiveWorkspaceRule02Text();
  const parsed = assertDurableHist06Rule02Invariant(live);
  // Historical fixture must not equal live text and must not restore DLP-011 implementation.
  assert.equal(digestRule02(loadHistoricalActivationRule02Text()), HISTORICAL_RULE02_SHA256);
  assert.notEqual(digestRule02(live), HISTORICAL_RULE02_SHA256);
  // Compatibility alias still resolves to historical pin, never live closeout.
  assert.equal(digestRule02(loadWorkspaceRule02Text()), HISTORICAL_RULE02_SHA256);
  assert.notEqual(digestRule02(loadWorkspaceRule02Text()), digestRule02(live));
  const unauthorized = validateGovernance(parsed, {
    sliceId: parsed?.tecp?.TECP_AUTHORIZED_SLICE || 'TECP-S5-BACKEND-CI-CORRECTION',
    authorityClass: 'ENGINEERING_CONTROL_PLANE',
    riskTier: 'Tier 3',
    requestedPaths: ['backend/server.js'],
    operationClass: 'IMPLEMENT',
    requiresDeploy: false,
    requiresProductionMutation: false,
  });
  assert.equal(unauthorized.allowed, false);
  const improperlyActivated = validateGovernance(parsed, {
    sliceId: 'TECP-DLP-011-DISPOSABLE-MERGE-EFFECTIVENESS-AUTHORIZATION-GATE',
    authorityClass: 'ENGINEERING_CONTROL_PLANE',
    riskTier: 'Tier 3',
    requestedPaths: ['App.tsx'],
    operationClass: 'IMPLEMENT',
    requiresDeploy: false,
    requiresProductionMutation: false,
  });
  assert.equal(improperlyActivated.allowed, false);
});

test('HIST-06 durable invariant remains valid across CONSUMED closeout without pinning snapshot labels', () => {
  const live = loadLiveWorkspaceRule02Text();
  const consumed = replaceCurrentAwpAuthorization(
    replaceCurrentSnapshotAuthorization(
      live,
      'CONSUMED / NON-ACTIVE / HIST06_SUCCESSOR_COMPLETE / NON-REUSABLE / CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED=NO / CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=NO',
    ),
    'CONSUMED / NON-ACTIVE',
  );
  const parsed = assertDurableHist06Rule02Invariant(consumed);
  assert.equal(snapshotPrimaryToken(parsed.tecp.TECP_IMPLEMENTATION_AUTHORIZED), 'CONSUMED');
  const hist06Mutation = validateGovernance(parsed, {
    sliceId: parsed.tecp.TECP_AUTHORIZED_SLICE,
    authorityClass: 'ENGINEERING_CONTROL_PLANE',
    riskTier: 'Tier 3',
    requestedPaths: ['tecp/test/effectiveImplementationAuthorizationGate.test.js'],
    operationClass: 'IMPLEMENT',
    requiresDeploy: false,
    requiresProductionMutation: false,
  });
  assert.equal(hist06Mutation.allowed, false);
});

test('HIST-06 durable invariant remains valid across legitimate NO snapshot', () => {
  const live = loadLiveWorkspaceRule02Text();
  const closed = replaceCurrentAwpAuthorization(
    replaceCurrentSnapshotAuthorization(
      live,
      'NO / NO_ACTIVE_IMPLEMENTATION_EXECUTION / CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED=NO / CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=NO',
    ),
    'NO / NO_ACTIVE_IMPLEMENTATION_EXECUTION',
  );
  const parsed = assertDurableHist06Rule02Invariant(closed);
  assert.equal(snapshotPrimaryToken(parsed.tecp.TECP_IMPLEMENTATION_AUTHORIZED), 'NO');
});

test('HIST-06 durable invariant rejects forged operational YES', () => {
  const live = loadLiveWorkspaceRule02Text();
  const forged = replaceCurrentSnapshotAuthorization(
    live,
    'YES / OPERATIONAL_YES / CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=YES',
  );
  assert.throws(
    () => assertDurableHist06Rule02Invariant(forged),
    /OPERATIONAL_YES|CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=YES|CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=NO|CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED=NO|REQUIRES_DISTINCT_OWNER_IMPLEMENTATION_INSTRUCTION/,
  );
});

test('HIST-06 durable invariant rejects YES eligibility without distinct Owner instruction', () => {
  const live = loadLiveWorkspaceRule02Text();
  const missingInstruction = replaceCurrentSnapshotAuthorization(
    live,
    'YES / EXACT_SLICE_ELIGIBILITY / CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED=NO / CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=NO',
  );
  assert.throws(
    () => assertDurableHist06Rule02Invariant(missingInstruction),
    /REQUIRES_DISTINCT_OWNER_IMPLEMENTATION_INSTRUCTION/,
  );
});

test('HIST-06 durable invariant rejects YES eligibility that claims current execution authority', () => {
  const live = loadLiveWorkspaceRule02Text();
  const executionYes = replaceCurrentSnapshotAuthorization(
    live,
    'YES / EXACT_SLICE_ELIGIBILITY / REQUIRES_DISTINCT_OWNER_IMPLEMENTATION_INSTRUCTION / CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED=YES / CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=NO',
  );
  assert.throws(
    () => assertDurableHist06Rule02Invariant(executionYes),
    /CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED=NO/,
  );
});

test('HIST-06 durable invariant rejects CONSUMED snapshot that leaves reusable YES authority', () => {
  const live = loadLiveWorkspaceRule02Text();
  const inconsistent = replaceCurrentSnapshotAuthorization(
    live,
    'CONSUMED / NON-ACTIVE / NON-REUSABLE / CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED=NO / CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=NO',
  );
  const parsed = parseRule02(inconsistent);
  const awp = String(parsed.tecp.implementationAuthorizationState.activeWorkPackage);
  if (awp === EFFECTIVE_IMPLEMENTATION_AUTHORIZATION) {
    assert.throws(
      () => assertDurableHist06Rule02Invariant(inconsistent),
      /reusable effective YES authority/,
    );
  } else {
    const forced = replaceCurrentAwpAuthorization(inconsistent, EFFECTIVE_IMPLEMENTATION_AUTHORIZATION);
    assert.throws(
      () => assertDurableHist06Rule02Invariant(forced),
      /reusable effective YES authority/,
    );
  }
});

test('HIST-06 durable invariant rejects malformed snapshot primary token', () => {
  const live = loadLiveWorkspaceRule02Text();
  const malformed = replaceCurrentSnapshotAuthorization(live, 'MAYBE / UNKNOWN_SNAPSHOT_TOKEN');
  assert.throws(
    () => assertDurableHist06Rule02Invariant(malformed),
    /malformed or inconsistent snapshot primary token/,
  );
});

test('HIST-06 F01 rejects CONSUMED snapshot that claims current implementation execution YES', () => {
  const live = loadLiveWorkspaceRule02Text();
  const forged = replaceCurrentAwpAuthorization(
    replaceCurrentSnapshotAuthorization(
      live,
      'CONSUMED / NON-ACTIVE / NON-REUSABLE / CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED=YES / CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=NO',
    ),
    'CONSUMED / NON-ACTIVE',
  );
  assert.match(forged, /CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED = NO/);
  assert.throws(
    () => assertDurableHist06Rule02Invariant(forged),
    /current implementation execution YES|current implementation execution NO/,
  );
});

test('HIST-06 F02 rejects NO snapshot that claims current implementation execution YES', () => {
  const live = loadLiveWorkspaceRule02Text();
  const forged = replaceCurrentAwpAuthorization(
    replaceCurrentSnapshotAuthorization(
      live,
      'NO / NO_ACTIVE_IMPLEMENTATION_EXECUTION / CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED=YES / CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=NO',
    ),
    'NO / NO_ACTIVE_IMPLEMENTATION_EXECUTION',
  );
  assert.match(forged, /CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED = NO/);
  assert.throws(
    () => assertDurableHist06Rule02Invariant(forged),
    /current implementation execution YES|current implementation execution NO/,
  );
});

test('HIST-06 F03 rejects active operational YES while historical operational NO markers remain', () => {
  const live = loadLiveWorkspaceRule02Text();
  const active = activeGovernanceSections(live);
  const forged = replaceActiveAssignmentValue(
    live,
    active.activeAwp,
    'CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED',
    'YES',
  );
  assert.match(forged, /CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED = NO/);
  assert.throws(
    () => assertDurableHist06Rule02Invariant(forged),
    /current operational execution YES|must remain current NO|must not coexist with YES/,
  );
});

test('HIST-06 F04 rejects active DLP-011 reactivation while historical CLOSED and CONSUMED markers remain', () => {
  const live = loadLiveWorkspaceRule02Text();
  const active = activeGovernanceSections(live);
  const forged = insertAfterUniqueInSection(
    live,
    active.activeAwp,
    `TECP005_IMPLEMENTATION_AUTHORIZED = ${parseRule02(live).tecp.implementationAuthorizationState.activeWorkPackage}`,
    'TECP_DLP011_STATUS = ACTIVE / REACTIVATED\nTECP_DLP011_IMPLEMENTATION_AUTHORIZED = YES / EXACT_SLICE_ONLY / EFFECTIVE_AFTER_THIS_GOVERNANCE_PR_MERGES',
  );
  assert.match(forged, /TECP_DLP011_STATUS = CLOSED \/ FROZEN \/ VERIFIED/);
  assert.match(forged, /TECP_DLP011_IMPLEMENTATION_AUTHORIZED = CONSUMED \/ NON-ACTIVE/);
  assert.throws(
    () => assertDurableHist06Rule02Invariant(forged),
    /must not reactivate DLP-011/,
  );
});

test('HIST-06 Probe 5 parser rejects contradictory snapshot and next-gate primary tokens', () => {
  const live = loadLiveWorkspaceRule02Text();
  const parsed = parseRule02(live);
  const current = String(parsed.tecp.TECP_IMPLEMENTATION_AUTHORIZED);
  const active = activeGovernanceSections(live);
  const contradictory = replaceUniqueInSection(
    live,
    active.nextGate,
    `**TECP_IMPLEMENTATION_AUTHORIZED = ${current}**`,
    '**TECP_IMPLEMENTATION_AUTHORIZED = NO / NO_ACTIVE_IMPLEMENTATION_EXECUTION / CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED=NO / CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=NO**',
  );
  assert.throws(() => parseRule02(contradictory), /CONTRADICTORY_AUTHORIZATION/);
  assert.throws(() => assertDurableHist06Rule02Invariant(contradictory), /CONTRADICTORY_AUTHORIZATION/);
});

test('HIST-06 P1B rejects CONSUMED snapshot execution YES that leaves reusable AWP YES', () => {
  const live = loadLiveWorkspaceRule02Text();
  const forged = replaceCurrentSnapshotAuthorization(
    live,
    'CONSUMED / NON-ACTIVE / NON-REUSABLE / CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED=YES / CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=NO',
  );
  assert.throws(
    () => assertDurableHist06Rule02Invariant(forged),
    /current implementation execution YES|current implementation execution NO|reusable effective YES authority/,
  );
});

test('HIST-06 P3B rejects snapshot operational YES while historical operational NO markers remain', () => {
  const live = loadLiveWorkspaceRule02Text();
  const parsed = parseRule02(live);
  const current = String(parsed.tecp.TECP_IMPLEMENTATION_AUTHORIZED);
  const forged = live.replaceAll(
    'CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=NO',
    'CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=YES',
  );
  assert.equal(forged.includes(current.replace(
    'CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=NO',
    'CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=YES',
  )), true);
  assert.match(forged, /CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED = NO/);
  assert.throws(
    () => assertDurableHist06Rule02Invariant(forged),
    /current operational execution YES|CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=YES|OPERATIONAL_YES/,
  );
});

test('HIST-06 P3C rejects combined active AWP and snapshot operational YES', () => {
  const live = loadLiveWorkspaceRule02Text();
  const active = activeGovernanceSections(live);
  const snapshotYes = live.replaceAll(
    'CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=NO',
    'CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=YES',
  );
  const forged = replaceActiveAssignmentValue(
    snapshotYes,
    activeGovernanceSections(snapshotYes).activeAwp,
    'CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED',
    'YES',
  );
  assert.equal(active.activeAwp.title.length > 0, true);
  assert.throws(
    () => assertDurableHist06Rule02Invariant(forged),
    /current operational execution YES|CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED=YES/,
  );
});

test('HIST-06 P4B historical DLP-011 record mutation does not replace the active snapshot CLOSED status', () => {
  const live = loadLiveWorkspaceRule02Text();
  const historicalClosed = '**TECP_DLP011_STATUS = CLOSED / FROZEN / VERIFIED**';
  const last = live.lastIndexOf(historicalClosed);
  assert.equal(last > live.indexOf(historicalClosed), true);
  const forged = `${live.slice(0, last)}**TECP_DLP011_STATUS = ACTIVE / REACTIVATED**${live.slice(last + historicalClosed.length)}`;
  const parsed = assertDurableHist06Rule02Invariant(forged);
  const snapshotStatus = assignmentsForKey(activeGovernanceSections(forged).snapshot, 'TECP_DLP011_STATUS');
  assert.equal(snapshotStatus[0].value, CLOSED_DLP011_STATUS);
  assert.equal(snapshotPrimaryToken(parsed.tecp.TECP_IMPLEMENTATION_AUTHORIZED).length > 0, true);
});

test('HIST-06 P5C parser rejects duplicate contradictory active AWP implementation assignments', () => {
  const live = loadLiveWorkspaceRule02Text();
  const awpAuth = String(parseRule02(live).tecp.implementationAuthorizationState.activeWorkPackage);
  const active = activeGovernanceSections(live);
  const contradictory = insertAfterUniqueInSection(
    live,
    active.activeAwp,
    `\nIMPLEMENTATION_AUTHORIZED = ${awpAuth}\n`,
    'IMPLEMENTATION_AUTHORIZED = NO / NO_ACTIVE_IMPLEMENTATION_EXECUTION',
  );
  assert.throws(() => parseRule02(contradictory), /CONTRADICTORY_AUTHORIZATION/);
  assert.throws(() => assertDurableHist06Rule02Invariant(contradictory), /CONTRADICTORY_AUTHORIZATION/);
});

test('HIST-06 P5D snapshot eligibility with denied AWP authority remains validator-denied', () => {
  const live = loadLiveWorkspaceRule02Text();
  const denied = replaceCurrentAwpAuthorization(live, 'NO / NO_ACTIVE_IMPLEMENTATION_EXECUTION');
  const parsed = assertDurableHist06Rule02Invariant(denied);
  const deniedImpl = validateGovernance(parsed, {
    sliceId: parsed.tecp.TECP_AUTHORIZED_SLICE,
    authorityClass: 'ENGINEERING_CONTROL_PLANE',
    riskTier: 'Tier 3',
    requestedPaths: ['tecp/test/effectiveImplementationAuthorizationGate.test.js'],
    operationClass: 'IMPLEMENT',
    requiresDeploy: false,
    requiresProductionMutation: false,
  });
  assert.equal(deniedImpl.allowed, false);
  assert.equal(deniedImpl.decision, 'DENY_NOT_AUTHORIZED');
});

test('HIST-06 rejects active AWP current implementation execution YES while snapshot execution remains NO', () => {
  const live = loadLiveWorkspaceRule02Text();
  const active = activeGovernanceSections(live);
  const forged = replaceActiveAssignmentValue(
    live,
    active.activeAwp,
    'CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED',
    'YES',
  );
  assert.throws(
    () => assertDurableHist06Rule02Invariant(forged),
    /must remain current NO|must not coexist with YES/,
  );
});

test('HIST-06 rejects next-gate operational YES while historical and AWP operational NO remain', () => {
  const live = loadLiveWorkspaceRule02Text();
  const active = activeGovernanceSections(live);
  const forged = replaceActiveAssignmentValue(
    live,
    active.nextGate,
    'CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED',
    'YES',
  );
  assert.match(forged, /CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED = NO/);
  assert.throws(
    () => assertDurableHist06Rule02Invariant(forged),
    /must remain current NO|must not coexist with YES/,
  );
});

test('HIST-06 rejects snapshot DLP-011 reactivation while historical CLOSED markers remain', () => {
  const live = loadLiveWorkspaceRule02Text();
  const active = activeGovernanceSections(live);
  const forged = replaceUniqueInSection(
    live,
    active.snapshot,
    '**TECP_DLP011_STATUS = CLOSED / FROZEN / VERIFIED**',
    '**TECP_DLP011_STATUS = ACTIVE / REACTIVATED**',
  );
  assert.match(forged, /TECP_DLP011_STATUS = CLOSED \/ FROZEN \/ VERIFIED/);
  assert.throws(
    () => assertDurableHist06Rule02Invariant(forged),
    /active DLP-011 status must remain CLOSED|must not reactivate DLP-011 status/,
  );
});

test('HIST-06 rejects missing active current execution or operational fields', () => {
  const live = loadLiveWorkspaceRule02Text();
  const active = activeGovernanceSections(live);
  const missingOperational = removeActiveAssignment(
    live,
    active.activeAwp,
    'CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED',
  );
  const missingExecution = removeActiveAssignment(
    live,
    active.activeAwp,
    'CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED',
  );
  assert.match(missingOperational, /CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED = NO/);
  assert.throws(
    () => assertDurableHist06Rule02Invariant(missingOperational),
    /exactly one current operational execution assignment/,
  );
  assert.throws(
    () => assertDurableHist06Rule02Invariant(missingExecution),
    /exactly one current implementation execution assignment/,
  );
});

test('HIST-06 rejects duplicated or malformed active current authorization fields', () => {
  const live = loadLiveWorkspaceRule02Text();
  const active = activeGovernanceSections(live);
  const operationalLine = assignmentLineForKey(active.activeAwp, 'CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED');
  const duplicated = insertAfterUniqueInSection(
    live,
    active.activeAwp,
    operationalLine,
    'CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED = YES',
  );
  const malformed = replaceActiveAssignmentValue(
    live,
    active.activeAwp,
    'CURRENT_OPERATIONAL_EXECUTION_AUTHORIZED',
    'MAYBE',
  );
  assert.throws(
    () => assertDurableHist06Rule02Invariant(duplicated),
    /exactly one current operational execution assignment/,
  );
  assert.throws(
    () => assertDurableHist06Rule02Invariant(malformed),
    /must remain current NO/,
  );
});

test('HIST-06 rejects active AWP or next-gate TECP tokens that claim execution or operational YES', () => {
  const live = loadLiveWorkspaceRule02Text();
  const parsed = parseRule02(live);
  const current = String(parsed.tecp.TECP_IMPLEMENTATION_AUTHORIZED);
  const active = activeGovernanceSections(live);
  const awpExecYes = replaceUniqueInSection(
    live,
    active.activeAwp,
    `TECP_IMPLEMENTATION_AUTHORIZED = ${current}`,
    `TECP_IMPLEMENTATION_AUTHORIZED = ${current.replace(
      'CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED=NO',
      'CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED=YES',
    )}`,
  );
  const nextExecYes = replaceUniqueInSection(
    live,
    active.nextGate,
    `**TECP_IMPLEMENTATION_AUTHORIZED = ${current}**`,
    `**TECP_IMPLEMENTATION_AUTHORIZED = ${current.replace(
      'CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED=NO',
      'CURRENT_IMPLEMENTATION_EXECUTION_AUTHORIZED=YES',
    )}**`,
  );
  assert.equal(parseRule02(awpExecYes).tecp.TECP_IMPLEMENTATION_AUTHORIZED, current);
  assert.equal(parseRule02(nextExecYes).tecp.TECP_IMPLEMENTATION_AUTHORIZED, current);
  assert.throws(
    () => assertDurableHist06Rule02Invariant(awpExecYes),
    /must not claim current implementation execution YES/,
  );
  assert.throws(
    () => assertDurableHist06Rule02Invariant(nextExecYes),
    /must not claim current implementation execution YES/,
  );
});

test('HIST-06 rejects active AWP D3 waiver while historical D3 tracking remains', () => {
  const live = loadLiveWorkspaceRule02Text();
  const active = activeGovernanceSections(live);
  const d3 = assignmentsForKey(active.activeAwp, 'D3_GITHUB_E2E_REDIS_TOPOLOGY');
  assert.equal(d3.length, 1);
  const forged = replaceUniqueInSection(
    live,
    active.activeAwp,
    `D3_GITHUB_E2E_REDIS_TOPOLOGY = ${d3[0].value}`,
    'D3_GITHUB_E2E_REDIS_TOPOLOGY = WAIVED',
  );
  if (/D3_GITHUB_E2E_REDIS_TOPOLOGY = TRACKED_UNWAIVED_DEBT/.test(forged)) {
    assert.match(forged, /D3_GITHUB_E2E_REDIS_TOPOLOGY = TRACKED_UNWAIVED_DEBT/);
  }
  assert.throws(
    () => assertDurableHist06Rule02Invariant(forged),
    /TRACKED_UNWAIVED_DEBT/,
  );
});

test('HIST-07 foreign historical governance revision cannot silently substitute', () => {
  const hist = loadHistoricalActivationRule02Text();
  const substituted = hist.replaceAll(
    `**GOVERNANCE_REVISION = ${HISTORICAL_GOVERNANCE_REVISION}**`,
    '**GOVERNANCE_REVISION = DLP010_CLOSEOUT_20261103**',
  );
  assert.throws(
    () => verifyHistoricalRule02Text(substituted),
    /HISTORICAL_RULE02_DIGEST_MISMATCH|HISTORICAL_RULE02_REVISION_MISSING/,
  );
  assert.throws(
    () => createDisposableMergeEffectivenessHarness({
      mergedRule02Text: substituted,
    }),
    /PRIVILEGED_HARNESS_RULE02_OVERRIDE_REQUIRED/,
  );
  const h = createDisposableMergeEffectivenessHarness({
    privilegedRule02Override: true,
    mergedRule02Text: substituted,
  });
  const result = evaluateEffectiveImplementationAuthorization(h.buildGateInput({
    instructionOverrides: { jti: 'hist-07-wrong-rev' },
  }));
  assertDeny(result, GATE_DECISIONS.DENY_GOVERNANCE_REVISION_MISMATCH);
  // Symbol latch also accepted; still TEST_ONLY / disposable-only.
  const h2 = createDisposableMergeEffectivenessHarness({
    privilegedRule02Override: PRIVILEGED_HARNESS_RULE02_OVERRIDE,
    mergedRule02Text: substituted,
  });
  assert.equal(h2.privilegedRule02OverrideUsed, true);
  assertDeny(
    evaluateEffectiveImplementationAuthorization(h2.buildGateInput({
      instructionOverrides: { jti: 'hist-07-symbol-override' },
    })),
    GATE_DECISIONS.DENY_GOVERNANCE_REVISION_MISMATCH,
  );
});

test('HIST-08 approved A1 residual remains truthfully reported', () => {
  const installed = createDisposableEffectiveAuthorizationTrustRoot({
    privilegedTrustInjection: DISPOSABLE_TRUST_INJECTION_TOKEN,
    canonicalSha: CANONICAL_MAIN_SHA_PIN,
    disposableRule02Override: loadHistoricalActivationRule02Text(),
    mergedProvenance: true,
    activationPr: '#266',
  });
  assert.equal(installed.trustRoot.sameProcessTrustInstallerResidual, true);
  const view = getTrustRootPublicView(installed.trustRoot);
  const issued = issueOwnerInstructionFromTrustRoot(installed.installerCapability, {
    jti: 'hist-08-a1',
    governanceRevision: DEFAULT_GOVERNANCE_REVISION,
  });
  assert.equal(issued.ok, true);
  const result = evaluateEffectiveImplementationAuthorization({
    testOnlyEnvironment: true,
    trustRoot: installed.trustRoot,
    expectedCanonicalSha: view.canonicalSha,
    expectedRule02DigestSha256: view.rule02DigestSha256,
    repositoryId: GATE_REPOSITORY_ID,
    sliceId: GATE_SLICE_ID,
    operationClass: GATE_OPERATION_CLASS,
    governanceRevision: DEFAULT_GOVERNANCE_REVISION,
    authorizedFileScope: [...GATE_AUTHORIZED_FILE_SCOPE],
    ownerInstructionEncoded: issued.instruction.encoded,
  });
  assert.equal(result.ok, true);
  assert.equal(result.decision, GATE_DECISIONS.ALLOW);
  assert.equal(result.operational, false);
  const live = loadLiveWorkspaceRule02Text();
  assert.match(live, /SAME_PROCESS_INSTALLER_RESIDUAL = NOT_SEALED/);
  assert.match(live, /A1_SELF_ALLOW_PROVEN/);
});
