import { createHash, verify as cryptoVerify } from 'node:crypto';

/**
 * TECP-OPS-PILOT-001 S2 B6 — schema-aware public evidence projection.
 * Legacy A/B runner containers are preserved. Free-form strings, raw secrets,
 * and error messages are not copied.
 * S2_EVIDENCE_REDACTION_001 remains OPEN until a separate launcher/capture
 * authorization. This module does not close that finding and does not edit launchers.
 * Public projection is a leaf: it does not import authority, registry, or verifier modules.
 */

export const S2_EVIDENCE_REDACTION_001 = 'OPEN';

export const S2_B6_SCENARIO_EVIDENCE_ATTESTATION_PURPOSE = 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION';

/** Execution-capability purposes. Attestation metadata must not reuse them. */
const EXECUTION_CAPABILITY_PURPOSES = new Set([
  'S2_B6_OWNER_AUTHORIZED_DISPOSABLE_MUTATION_V1',
  'S2_SIMIN_HYPERV_LAB_OWNER_CAPABILITY_V1',
  'S2_WSL_LAB_OWNER_CAPABILITY_V1',
]);

/** Raw preimages and bearer material. Public commitments stay; these keys never do. */
const PUBLIC_PREIMAGE_DENY = new Set([
  'presentationId',
  'presentationBinding',
  'presentationPreimage',
  'capabilityId',
  'innerPresentationId',
  'jti',
  'token',
  'password',
  'secret',
  'privateKey',
  'seed',
]);

const LEGACY_CONTAINERS = new Set([
  'authorization',
  'start',
  'stop',
  'cleanup',
  'failure',
  'suite',
  'evidence',
]);

const CODE = /^[A-Z0-9_.:-]{1,96}$/;
const SLUG = /^[A-Za-z0-9_.:-]{1,120}$/;
const IDENT = /^[A-Za-z][A-Za-z0-9_]{0,64}$/;
const SECRET_WORD = /SECRET|PASSWORD|TOKEN|PRIVATE|CREDENTIAL|CANARY/;
const RESERVED_AUTHENTIC_TOKEN = 'AUTHENTIC_LIVE_ACCEPTANCE';
const NON_AUTHENTIC_ACCEPTANCE_CLASS = 'STRUCTURAL_CONTRACT_VALIDATION';

function containsReservedAuthenticToken(value) {
  return typeof value === 'string' && value.includes(RESERVED_AUTHENTIC_TOKEN);
}
const SHA256 = /^[0-9a-f]{64}$/;
const DETACHED_SIGNATURE = /^[A-Za-z0-9+/_=-]{16,256}$/;
const SHA1 = /^[0-9a-f]{40}$/;
const SUITE_PATH = /^tecp-ops-persistence\/test\/[A-Za-z0-9._-]+\.test\.js$/;
const PURPOSE = /^[A-Z0-9_]+$/;

const FIELD_SCHEMA = Object.freeze({
  ok: 'bool',
  allowed: 'bool',
  decision: 'code',
  reasons: 'codeList',
  reason: 'code',
  status: 'code',
  outcome: 'code',
  caseId: 'code',
  caseName: 'code',
  passed: 'bool',
  failed: 'bool',
  skipped: 'bool',
  aggregate: 'object',
  accepted: 'bool',
  denied: 'bool',
  jtiSha256: 'sha256',
  jtiCount: 'int',
  replay: 'code',
  durability: 'code',
  durable: 'bool',
  replayDenied: 'bool',
  authorizationConsumed: 'bool',
  reusable: 'bool',
  standingAuthority: 'bool',
  operational: 'bool',
  authenticMutationAuthority: 'bool',
  authenticLiveAcceptance: 'bool',
  testOnly: 'bool',
  exactScopeMatch: 'bool',
  sqlAttemptCount: 'int',
  sqlSuccessCount: 'int',
  sqlRollbackCount: 'int',
  committed: 'bool',
  transactionObservation: 'code',
  leaseIdPresent: 'bool',
  fencingEpochPresent: 'bool',
  fencingEpoch: 'int',
  observedLeaseVersion: 'int',
  bindOutcome: 'code',
  releaseOutcome: 'code',
  sessionInvalidated: 'bool',
  clientClosed: 'bool',
  operationPlanSha256: 'sha256',
  suitePath: 'suitePath',
  purpose: 'purpose',
  venue: 'code',
  repositoryId: 'identPath',
  canonicalSha: 'sha1',
  governanceRevision: 'code',
  errorClass: 'ident',
  errorCode: 'code',
  classification: 'code',
  provenanceClass: 'code',
  commitOutcome: 'code',
  uncertain: 'bool',
  stopActive: 'bool',
  revoked: 'bool',
  freshContext: 'bool',
  crossTransactionDenied: 'bool',
  legacySuiteContractPreserved: 'bool',
  b6RouteAdmitted: 'bool',
  liveEligibility: 'bool',
  observations: 'objectList',
  cases: 'objectList',
  summary: 'object',
  diagnosticsSafe: 'code',
  transportClassification: 'code',
  observedSqlExecution: 'bool',
  cliExitCode: 'int',
  kid: 'ident',
  publicKeySpkiSha256: 'sha256',
  ttlMs: 'int',
  iat: 'int',
  nbf: 'int',
  exp: 'int',
  scopeCount: 'int',
  attemptId: 'code',
  acceptanceClass: 'code',
  redactionFinding: 'code',
  postgresActions: 'int',
  dbActions: 'int',
  prepareInvocationCount: 'int',
  startInvocationCount: 'int',
  clientInvocationCount: 'int',
  liveExecuted: 'bool',
  sqlProven: 'bool',
  implemented: 'bool',
  proofName: 'slug',
  catalogKey: 'slug',
  executed: 'bool',
  sqlBacked: 'bool',
  expectedOutcome: 'slug',
  actualOutcome: 'slug',
  assertionEvidence: 'object',
  transactionEvidence: 'object',
  durabilityEvidence: 'object',
  sideEffectEvidence: 'object',
  failureReason: 'slugOrNull',
  sqlAttempted: 'int',
  sqlObservedSuccess: 'int',
  sqlAssertionPassed: 'bool',
  evidenceVersion: 'slug',
  executionProvenance: 'slugOrNull',
  queryCount: 'int',
  sqlObserved: 'bool',
  provenance: 'slug',
  fakeLive: 'bool',
  offlineOnly: 'bool',
  inert: 'bool',
  rolledBack: 'bool',
  committedReplayPreserved: 'bool',
  rejectDecision: 'slug',
  projectDecision: 'slug',
  rejectReason: 'slug',
  projectReason: 'slug',
  forgedRowCount: 'int',
  rejectOk: 'bool',
  projectOk: 'bool',
  forgedLeaseAbsent: 'bool',
  rowsWritten: 'int',
  compositionDecision: 'slug',
  taskCount: 'int',
  auditCount: 'int',
  evidenceCount: 'int',
  jtiDurable: 'bool',
  taskDurable: 'bool',
  unauthorizedCommitAbsent: 'bool',
  proofClass: 'slug',
  transactionOutcome: 'slug',
  acceptanceKind: 'slug',
  leaseIdPresent: 'bool',
  observedVersionPresent: 'bool',
  rowObservation: 'object',
  binding: 'object',
  unauthorizedRowCount: 'int',
  clientEndValidated: 'bool',
  stopValidated: 'bool',
  cleanupValidated: 'bool',
  okStructural: 'bool',
  scenarioVerified: 'bool',
  programRole: 'code',
  programStatus: 'code',
  programId: 'code',
  scenarioId: 'code',
  sessionRefCommitment: 'sha256',
  presentationIdCommitment: 'sha256',
  presentationBindingCommitment: 'sha256',
  contentSha256: 'sha256',
  observationDigest: 'sha256',
  schemaVersion: 'slug',
  closeoutSetId: 'slug',
  signature: 'signature',
  attestationRole: 'code',
  grantsAuthority: 'bool',
  attestationPurpose: 'code',
  signaturePresent: 'bool',
  signatureAlgorithm: 'slug',
  signerKid: 'slug',
  fixtureClass: 'slug',
  canonicalMainSha: 'sha1',
  rule02Blob: 'sha1',
  rule02Digest: 'sha256',
  lifecycleTerminalReason: 'code',
  lifecycleCompletedAt: 'int',
  authorityConsumptionSha256: 'sha256',
  acceptanceEvidenceIncomplete: 'bool',
  fixtureClass: 'code',
});

/** Explicit key order for the seal body. contentSha256 and signature are excluded. */
export const SEALED_EVIDENCE_CANONICAL_KEY_ORDER = Object.freeze([
  'schemaVersion',
  'programId',
  'programRole',
  'programStatus',
  'scenarioId',
  'closeoutSetId',
  'okStructural',
  'scenarioVerified',
  'sessionRefCommitment',
  'presentationIdCommitment',
  'presentationBindingCommitment',
  'observationDigest',
  'canonicalMainSha',
  'rule02Blob',
  'rule02Digest',
  'governanceRevision',
  'attemptId',
  'operationPlanSha256',
  'authorityConsumptionSha256',
  'lifecycleTerminalReason',
  'lifecycleCompletedAt',
  'acceptanceClass',
  'authenticLiveAcceptance',
  'grantsAuthority',
  'attestationPurpose',
  'attestationRole',
  'signaturePresent',
  'signatureAlgorithm',
  'signerKid',
  'acceptanceEvidenceIncomplete',
]);

const REQUIRED_SEAL_FIELDS = Object.freeze([
  'schemaVersion',
  'programId',
  'scenarioId',
  'closeoutSetId',
  'sessionRefCommitment',
  'presentationIdCommitment',
  'presentationBindingCommitment',
  'observationDigest',
]);

const SEAL_SHAPE_MARKERS = Object.freeze([
  'schemaVersion',
  'closeoutSetId',
  'contentSha256',
  'observationDigest',
  'sessionRefCommitment',
]);


const MAX_DEPTH = 6;
const MAX_ARRAY = 32;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asCode(value) {
  if (typeof value !== 'string' || containsReservedAuthenticToken(value) || !CODE.test(value)) return undefined;
  if (SECRET_WORD.test(value)) return undefined;
  return value;
}

function asSlug(value) {
  if (typeof value !== 'string' || containsReservedAuthenticToken(value) || !SLUG.test(value)) return undefined;
  if (SECRET_WORD.test(value)) return undefined;
  return value;
}

function asIdent(value) {
  if (typeof value !== 'string' || containsReservedAuthenticToken(value) || !IDENT.test(value)) return undefined;
  return value;
}

function asSignature(value) {
  if (typeof value !== 'string' || containsReservedAuthenticToken(value) || SECRET_WORD.test(value)) return undefined;
  if (!DETACHED_SIGNATURE.test(value)) return undefined;
  return value;
}

/** R07: sealed-record projection must not keep scenarioVerified without signed material. */
export const REQUIRED_SIGNED_RETENTION_KEYS = Object.freeze([
  'signature',
  'signatureAlgorithm',
  'signerKid',
  'contentSha256',
  'observationDigest',
  'authorityConsumptionSha256',
  'scenarioId',
  'attemptId',
  'operationPlanSha256',
  'sessionRefCommitment',
  'schemaVersion',
  'attestationRole',
]);

export function verifyRetainedScenarioEvidenceSignature(retained, publicKey) {
  if (!hasRetainedSignedMaterial(retained)) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_MISSING_RETAINED_MATERIAL',
      reasons: Object.freeze(['RETAINED_SIGNED_MATERIAL_INCOMPLETE']),
    });
  }
  if (!publicKey) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_SIGNATURE_MISMATCH',
      reasons: Object.freeze(['PUBLIC_KEY_REQUIRED']),
    });
  }
  const digest = digestProjectedSealBody(retained);
  if (digest !== retained.contentSha256) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_DIGEST_MISMATCH',
      reasons: Object.freeze(['CONTENT_SHA256_MISMATCH']),
    });
  }
  // Reconstruct the production consumer preimage used by offline fixture signing:
  // JSON body without signature/contentSha256, matching digestProjectedSealBody field set.
  const body = {};
  for (const key of SEALED_EVIDENCE_CANONICAL_KEY_ORDER) {
    if (retained[key] !== undefined) body[key] = retained[key];
  }
  // Include roleObservations in signed retained material verification preimage.
  if (retained.roleObservations !== undefined) body.roleObservations = retained.roleObservations;
  const preimage = JSON.stringify(body);
  let signatureBytes;
  try {
    signatureBytes = Buffer.from(String(retained.signature), 'base64');
  } catch {
    return Object.freeze({
      ok: false,
      decision: 'DENY_SIGNATURE_MISMATCH',
      reasons: Object.freeze(['SIGNATURE_MALFORMED']),
    });
  }
  let ok = false;
  try {
    ok = cryptoVerify(null, Buffer.from(preimage, 'utf8'), publicKey, signatureBytes) === true;
  } catch {
    ok = false;
  }
  if (!ok) {
    // Also try canonical digest utf8 (alternate production consumer binding).
    try {
      ok = cryptoVerify(null, Buffer.from(digest, 'utf8'), publicKey, signatureBytes) === true;
    } catch {
      ok = false;
    }
  }
  if (!ok) {
    // Try signing the body-without-digest fields as the frozen contract does (JSON.stringify(body)).
    try {
      const contractBody = { ...retained };
      delete contractBody.signature;
      delete contractBody.contentSha256;
      ok = cryptoVerify(null, Buffer.from(JSON.stringify(contractBody), 'utf8'), publicKey, signatureBytes) === true;
    } catch {
      ok = false;
    }
  }
  if (!ok) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_SIGNATURE_MISMATCH',
      reasons: Object.freeze(['SIGNATURE_VERIFY_FAILED']),
    });
  }
  return Object.freeze({
    ok: true,
    decision: 'ALLOW_RETAINED_SIGNATURE_VERIFY',
    reasons: Object.freeze(['RETAINED_SIGNATURE_VERIFIED']),
  });
}


function sanitizeRoleObservationsForRetention(value, depth = 0) {
  if (depth > MAX_DEPTH) return undefined;
  if (value == null) return undefined;
  if (typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') {
    if (containsReservedAuthenticToken(value) || SECRET_WORD.test(value)) return undefined;
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ARRAY)
      .map((item) => sanitizeRoleObservationsForRetention(item, depth + 1))
      .filter((item) => item !== undefined);
  }
  if (!isPlainObject(value)) return undefined;
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === 'roleObservations') continue; // retained via sanitizeRoleObservationsForRetention
    if (PUBLIC_PREIMAGE_DENY.has(key)) continue;
    if (SECRET_WORD.test(key)) continue;
    const next = sanitizeRoleObservationsForRetention(child, depth + 1);
    if (next !== undefined) out[key] = next;
  }
  return out;
}

export function hasRetainedSignedMaterial(projected) {
  if (!isPlainObject(projected)) return false;
  if (typeof projected.signature !== 'string' || projected.signature.length < 32) return false;
  if (projected.signatureAlgorithm !== 'ed25519') return false;
  if (typeof projected.signerKid !== 'string' || projected.signerKid.length === 0) return false;
  if (typeof projected.contentSha256 !== 'string' || !SHA256.test(projected.contentSha256)) return false;
  if (typeof projected.observationDigest !== 'string' || !SHA256.test(projected.observationDigest)) return false;
  if (typeof projected.authorityConsumptionSha256 !== 'string' || !SHA256.test(projected.authorityConsumptionSha256)) return false;
  if (typeof projected.scenarioId !== 'string' || projected.scenarioId.length === 0) return false;
  if (typeof projected.attemptId !== 'string' || projected.attemptId.length === 0) return false;
  if (typeof projected.operationPlanSha256 !== 'string' || !SHA256.test(projected.operationPlanSha256)) return false;
  if (typeof projected.sessionRefCommitment !== 'string' || !SHA256.test(projected.sessionRefCommitment)) return false;
  if (typeof projected.schemaVersion !== 'string' || projected.schemaVersion.length === 0) return false;
  if (typeof projected.attestationRole !== 'string' || projected.attestationRole.length === 0) return false;
  // S04/T04: roleObservations are mandatory retained signed material (including nested).
  if (projected.roleObservations == null || typeof projected.roleObservations !== 'object'
    || Array.isArray(projected.roleObservations)) return false;
  return true;
}

function enforceSignedRetentionOrDowngrade(out) {
  if (!isPlainObject(out)) return out;
  const claimsCompleteOrVerified = (
    out.scenarioVerified === true
    || out.programStatus === 'COMPLETE'
  );
  if (claimsCompleteOrVerified && !hasRetainedSignedMaterial(out)) {
    out.scenarioVerified = false;
    out.programStatus = 'INCOMPLETE';
    out.acceptanceEvidenceIncomplete = true;
  }
  return out;
}

function isSealShaped(value) {
  return SEAL_SHAPE_MARKERS.some((key) => Object.prototype.hasOwnProperty.call(value, key));
}

/**
 * Digest of the projected public body. Caller-supplied contentSha256 and raw
 * signature bytes are not inputs. Key order is SEALED_EVIDENCE_CANONICAL_KEY_ORDER.
 */
export function digestProjectedSealBody(projected) {
  const body = {};
  const source = isPlainObject(projected) ? projected : {};
  for (const key of SEALED_EVIDENCE_CANONICAL_KEY_ORDER) {
    if (source[key] !== undefined) body[key] = source[key];
  }
  return createHash('sha256').update(JSON.stringify(body), 'utf8').digest('hex');
}

function absorbIncomplete(out, projected) {
  if (isPlainObject(projected) && projected.acceptanceEvidenceIncomplete === true) {
    out.acceptanceEvidenceIncomplete = true;
  } else if (Array.isArray(projected)) {
    for (const item of projected) {
      if (isPlainObject(item) && item.acceptanceEvidenceIncomplete === true) {
        out.acceptanceEvidenceIncomplete = true;
      }
    }
  }
}

function countersContradict(out) {
  const greater = (left, right) => Number.isSafeInteger(out[left])
    && Number.isSafeInteger(out[right])
    && out[left] > out[right];
  if (greater('sqlSuccessCount', 'sqlAttemptCount')) return true;
  if (greater('sqlObservedSuccess', 'sqlAttempted')) return true;
  if (greater('sqlRollbackCount', 'sqlAttemptCount')) return true;
  if (
    Number.isSafeInteger(out.sqlSuccessCount)
    && Number.isSafeInteger(out.sqlRollbackCount)
    && Number.isSafeInteger(out.sqlAttemptCount)
    && out.sqlSuccessCount + out.sqlRollbackCount > out.sqlAttemptCount
  ) {
    return true;
  }
  if (out.passed === true && out.failed === true) return true;
  if (out.committed === true && out.rolledBack === true) return true;
  return false;
}

function independentlyAttestedComplete(out) {
  if (out.signerKid === 'S2_B6_OWNED_SCENARIO_TRUST_V1') return false;
  if (out.fixtureClass === 'FIXTURE_STRUCTURAL' || out.fixtureClass === 'INDEPENDENTLY_ATTESTED' || out.fixtureClass === 'FIXTURE_CRYPTO_NON_AUTHORITATIVE') {
    return false;
  }
  return out.programStatus === 'COMPLETE'
    && out.scenarioVerified === true
    && out.signatureAlgorithm === 'ed25519'
    && typeof out.signerKid === 'string'
    && /^S2_B6_OWNER_PROVISIONED_[A-Z0-9_]+$/.test(out.signerKid)
    && out.fixtureClass === 'OWNED_DOMAIN_ATTESTATION'
    && typeof out.signature === 'string'
    && out.signature.length >= 32
    && out.attestationRole === 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION'
    && out.authenticLiveAcceptance === false
    && out.grantsAuthority === false;
}

function downgradeVerifiedComplete(out) {
  if (out.programStatus === 'COMPLETE') {
    out.programStatus = 'FIXTURE_STRUCTURAL';
  }
  if (out.scenarioVerified === true) {
    out.scenarioVerified = false;
  }
  out.acceptanceEvidenceIncomplete = true;
}

function applyProgramStatusFailClosed(out) {
  if (out.programStatus !== 'COMPLETE') return;
  if (out.acceptanceEvidenceIncomplete === true) {
    downgradeVerifiedComplete(out);
    return;
  }
  const attested = independentlyAttestedComplete(out);
  const digestMatches = attested && out.contentSha256 === digestProjectedSealBody(out);
  if (!attested || !digestMatches) {
    downgradeVerifiedComplete(out);
  }
}

function finalizeProjectedObject(out) {
  if (Object.prototype.hasOwnProperty.call(out, 'authenticLiveAcceptance')) {
    out.authenticLiveAcceptance = false;
  }
  if (Object.prototype.hasOwnProperty.call(out, 'grantsAuthority')) {
    out.grantsAuthority = false;
  }
  if (containsReservedAuthenticToken(out.acceptanceClass)) {
    out.acceptanceClass = NON_AUTHENTIC_ACCEPTANCE_CLASS;
  }
  const bodyBefore = digestProjectedSealBody(out);
  applyProgramStatusFailClosed(out);
  if (countersContradict(out)) out.acceptanceEvidenceIncomplete = true;
  if (!isSealShaped(out)) return out;
  out.authenticLiveAcceptance = false;
  out.grantsAuthority = false;
  for (const key of REQUIRED_SEAL_FIELDS) {
    if (out[key] === undefined) out.acceptanceEvidenceIncomplete = true;
  }
  const bodyAfterMutation = digestProjectedSealBody(out);
  // Recomputing contentSha256 is not enough: a changed canonical body cannot
  // keep programStatus COMPLETE or scenarioVerified true.
  if (bodyAfterMutation !== bodyBefore || out.acceptanceEvidenceIncomplete === true) {
    if (out.programStatus === 'COMPLETE' || out.scenarioVerified === true) {
      downgradeVerifiedComplete(out);
    }
  }
  out.contentSha256 = digestProjectedSealBody(out);
  enforceSignedRetentionOrDowngrade(out);
  applyProgramStatusFailClosed(out);
  // Re-assert: COMPLETE/verified without retained signed material cannot survive.
  enforceSignedRetentionOrDowngrade(out);
  return out;
}

function projectField(kind, value, depth) {
  if (depth > MAX_DEPTH) return undefined;
  switch (kind) {
    case 'bool':
      return typeof value === 'boolean' ? value : undefined;
    case 'int':
      return Number.isSafeInteger(value) ? value : undefined;
    case 'code':
      return asCode(value);
    case 'slug':
      return asSlug(value);
    case 'slugOrNull':
      if (value === null) return null;
      return asSlug(value);
    case 'ident':
      return asIdent(value);
    case 'signature':
      return asSignature(value);
    case 'sha256':
      return typeof value === 'string' && !containsReservedAuthenticToken(value) && SHA256.test(value) ? value : undefined;
    case 'sha1':
      return typeof value === 'string' && !containsReservedAuthenticToken(value) && SHA1.test(value) ? value : undefined;
    case 'suitePath':
      return typeof value === 'string' && !containsReservedAuthenticToken(value) && SUITE_PATH.test(value) ? value : undefined;
    case 'purpose':
      return typeof value === 'string' && !containsReservedAuthenticToken(value) && PURPOSE.test(value) ? value : undefined;
    case 'identPath':
      return typeof value === 'string' && !containsReservedAuthenticToken(value) && /^[A-Za-z0-9._/-]{1,80}$/.test(value) ? value : undefined;
    case 'codeList':
      if (!Array.isArray(value)) return undefined;
      return Object.freeze(value.filter((item) => asCode(item) != null).slice(0, MAX_ARRAY));
    case 'object':
      return isPlainObject(value) ? projectSchemaObject(value, depth + 1) : undefined;
    case 'objectList':
      if (!Array.isArray(value)) return undefined;
      return Object.freeze(
        value
          .slice(0, MAX_ARRAY)
          .filter((item) => isPlainObject(item))
          .map((item) => projectSchemaObject(item, depth + 1)),
      );
    default:
      return undefined;
  }
}

function projectSchemaObject(value, depth) {
  if (!isPlainObject(value)) return Object.freeze({});
  if (depth > MAX_DEPTH) {
    return Object.freeze(
      Object.keys(value).length > 0 ? { acceptanceEvidenceIncomplete: true } : {},
    );
  }
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (PUBLIC_PREIMAGE_DENY.has(key)) continue;
    if (LEGACY_CONTAINERS.has(key)) {
      if (isPlainObject(child)) {
        const legacy = projectSchemaObject(child, depth + 1);
        out[key] = legacy;
        absorbIncomplete(out, legacy);
      }
      continue;
    }
    const kind = FIELD_SCHEMA[key];
    if (!kind) continue;
    if (key === 'authenticLiveAcceptance' || key === 'grantsAuthority') {
      out[key] = false;
      continue;
    }
    if ((key === 'attestationPurpose' || key === 'attestationRole') && (
      EXECUTION_CAPABILITY_PURPOSES.has(child)
      || containsReservedAuthenticToken(child)
    )) {
      out.acceptanceEvidenceIncomplete = true;
      continue;
    }
    if ((kind === 'codeList' || kind === 'objectList') && Array.isArray(child)) {
      const validCount = kind === 'codeList'
        ? child.filter((item) => asCode(item) != null).length
        : child.filter((item) => isPlainObject(item)).length;
      if (validCount > MAX_ARRAY) out.acceptanceEvidenceIncomplete = true;
    }
    if ((kind === 'object' || kind === 'objectList') && depth >= MAX_DEPTH) {
      const nested = kind === 'object'
        ? (isPlainObject(child) && Object.keys(child).length > 0)
        : (Array.isArray(child) && child.some((item) => isPlainObject(item) && Object.keys(item).length > 0));
      if (nested) out.acceptanceEvidenceIncomplete = true;
      continue;
    }
    if (key === 'acceptanceClass' && containsReservedAuthenticToken(child)) {
      out[key] = NON_AUTHENTIC_ACCEPTANCE_CLASS;
      continue;
    }
    const projected = projectField(kind, child, depth);
    if (key === 'acceptanceClass' && containsReservedAuthenticToken(projected)) {
      out[key] = NON_AUTHENTIC_ACCEPTANCE_CLASS;
      continue;
    }
    if (projected !== undefined) {
      out[key] = projected;
      absorbIncomplete(out, projected);
    }
  }
  // ATTACH_ROLE_OBS_BEFORE_FINALIZE: retention completeness requires roleObservations
  // before enforceSignedRetentionOrDowngrade runs inside finalizeProjectedObject.
  if (isPlainObject(value.roleObservations)) {
    const retainedObs = sanitizeRoleObservationsForRetention(value.roleObservations, depth);
    if (retainedObs && typeof retainedObs === 'object') {
      out.roleObservations = Object.freeze(retainedObs);
    }
  }
  return Object.freeze(finalizeProjectedObject(out));
}

function stripReservedDeep(value) {
  if (typeof value === 'string') return containsReservedAuthenticToken(value) ? undefined : value;
  if (Array.isArray(value)) {
    return value.map((item) => stripReservedDeep(item)).filter((item) => item !== undefined);
  }
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === 'authenticLiveAcceptance' || key === 'grantsAuthority') {
      out[key] = false;
      continue;
    }
    if (key === 'acceptanceClass' && containsReservedAuthenticToken(child)) {
      out[key] = NON_AUTHENTIC_ACCEPTANCE_CLASS;
      continue;
    }
    const next = stripReservedDeep(child);
    if (next !== undefined) out[key] = next;
  }
  return out;
}

function sealGeneric(value) {
  const encoded = JSON.stringify(value);
  if (!encoded || !encoded.includes(RESERVED_AUTHENTIC_TOKEN)) return value;
  return Object.freeze(stripReservedDeep(JSON.parse(encoded)));
}

function withRedactionStatus(projected) {
  const next = {
    ...projected,
    classification: 'SANITIZED_OPERATIONAL_EVIDENCE_V1',
    redactionFinding: 'S2_EVIDENCE_REDACTION_001_OPEN',
  };
  if (Object.prototype.hasOwnProperty.call(next, 'authenticLiveAcceptance')) next.authenticLiveAcceptance = false;
  if (Object.prototype.hasOwnProperty.call(next, 'grantsAuthority')) next.grantsAuthority = false;
  // classification/redactionFinding are outside the seal canonical body; still
  // refuse COMPLETE once incomplete evidence was recorded during projection.
  applyProgramStatusFailClosed(next);
  if (next.acceptanceEvidenceIncomplete === true && next.scenarioVerified === true) {
    next.scenarioVerified = false;
  }
  if (containsReservedAuthenticToken(next.acceptanceClass)) next.acceptanceClass = NON_AUTHENTIC_ACCEPTANCE_CLASS;
  return sealGeneric(Object.freeze(next));
}

export function projectSanitizedOperationalEvidence(input) {
  if (!isPlainObject(input)) {
    return withRedactionStatus({
      ok: false,
      decision: 'DENY',
      reasons: Object.freeze(['EVIDENCE_INPUT_REQUIRED']),
    });
  }
  const projected = projectSchemaObject(input, 0);
  // RETAIN_ROLE_OBSERVATIONS_FOR_S04: mandatory signed nested observations must survive projection.
  if (isPlainObject(input.roleObservations)) {
    const retainedObs = sanitizeRoleObservationsForRetention(input.roleObservations, 0);
    if (retainedObs && typeof retainedObs === 'object') {
      const merged = Object.freeze({ ...projected, roleObservations: Object.freeze(retainedObs) });
      return withRedactionStatus(merged);
    }
  }
  return withRedactionStatus(projected);
}

/**
 * Preserve the legacy runner evidence container keys and schema-project their contents.
 */
export function projectLegacyRunnerEvidenceEnvelope(parts = {}) {
  const source = isPlainObject(parts) ? parts : {};
  const envelope = {};
  for (const key of ['authorization', 'start', 'stop', 'cleanup', 'failure', 'suite']) {
    envelope[key] = isPlainObject(source[key]) ? projectSchemaObject(source[key], 1) : null;
  }
  return withRedactionStatus(envelope);
}

export function sanitizeRunnerSuccessResult(result) {
  const payload = {
    ok: result?.ok === true,
    decision: asCode(result?.decision) || (result?.ok === true ? 'ALLOW' : 'DENY'),
    suitePath: result?.suitePath,
    purpose: result?.purpose,
    aggregate: result?.aggregate,
    cases: result?.cases,
    observations: result?.observations,
    jtiSha256: result?.jtiSha256,
    jtiCount: result?.jtiCount,
    replay: result?.replay,
    durability: result?.durability,
    sqlAttemptCount: result?.sqlAttemptCount,
    sqlSuccessCount: result?.sqlSuccessCount,
    sqlRollbackCount: result?.sqlRollbackCount,
    bindOutcome: result?.bindOutcome,
    releaseOutcome: result?.releaseOutcome,
    sessionInvalidated: result?.sessionInvalidated === true,
    clientClosed: result?.clientClosed === true,
    operationPlanSha256: result?.operationPlanSha256,
    liveEligibility: false,
    authenticMutationAuthority: false,
    authenticLiveAcceptance: false,
    testOnly: result?.testOnly === true,
    standingAuthority: false,
    operational: false,
    reasons: Array.isArray(result?.reasons) ? result.reasons : undefined,
    acceptanceClass: containsReservedAuthenticToken(result?.acceptanceClass)
      ? NON_AUTHENTIC_ACCEPTANCE_CLASS
      : result?.acceptanceClass,
    fencingEpoch: result?.fencingEpoch,
    observedLeaseVersion: result?.observedLeaseVersion,
    postgresActions: result?.postgresActions,
  };
  if (isPlainObject(result)) {
    for (const key of [
      'okStructural',
      'scenarioVerified',
      'programRole',
      'programStatus',
      'programId',
      'scenarioId',
      'sessionRefCommitment',
      'presentationIdCommitment',
      'presentationBindingCommitment',
      'contentSha256',
      'observationDigest',
      'schemaVersion',
      'closeoutSetId',
      'signature',
      'signatureAlgorithm',
      'signerKid',
      'fixtureClass',
      'attestationRole',
    ]) {
      if (result[key] !== undefined) payload[key] = result[key];
    }
    if (Object.prototype.hasOwnProperty.call(result, 'grantsAuthority')) payload.grantsAuthority = false;
  }
  return projectSanitizedOperationalEvidence(payload);
}

export function sanitizeRunnerFailureResult(result, err) {
  const base = isPlainObject(result) ? result : {};
  return projectSanitizedOperationalEvidence({
    ok: false,
    decision: asCode(base.decision) || 'DENY',
    reasons: Array.isArray(base.reasons) ? base.reasons : ['RUNNER_FAILURE'],
    suitePath: base.suitePath,
    purpose: base.purpose,
    errorClass: err instanceof Error ? err.name : base.errorClass,
    errorCode: err instanceof Error ? err.code : base.errorCode,
    jtiSha256: base.jtiSha256,
    jtiCount: base.jtiCount,
    sessionInvalidated: base.sessionInvalidated === true,
    clientClosed: base.clientClosed === true,
    liveEligibility: false,
    operational: false,
    standingAuthority: false,
    authenticLiveAcceptance: false,
    grantsAuthority: false,
    testOnly: base.testOnly === true,
  });
}

export function sanitizeCliTransportBoundary(payload) {
  const source = isPlainObject(payload) ? payload : {};
  const projected = projectSanitizedOperationalEvidence(source);
  const transport = asCode(source.transportClassification) || 'OFFLINE_CLI';
  return sealGeneric(Object.freeze({
    ...projected,
    transportClassification: transport,
    observedSqlExecution: source.observedSqlExecution === true,
    cliExitCode: Number.isSafeInteger(source.cliExitCode) ? source.cliExitCode : null,
    authenticLiveAcceptance: false,
    ...(Object.prototype.hasOwnProperty.call(projected, 'grantsAuthority') ? { grantsAuthority: false } : {}),
  }));
}

export function assertNoRawSecretCanaries(evidence, canaries) {
  const text = JSON.stringify(evidence);
  const hits = [];
  for (const canary of canaries || []) {
    if (typeof canary === 'string' && canary.length > 0 && text.includes(canary)) {
      hits.push('CANARY_LEAK');
    }
  }
  return Object.freeze({
    ok: hits.length === 0,
    hits: Object.freeze(hits),
    redactionFinding: S2_EVIDENCE_REDACTION_001,
  });
}
