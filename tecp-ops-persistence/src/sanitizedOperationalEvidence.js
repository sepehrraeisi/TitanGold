/**
 * TECP-OPS-PILOT-001 S2 B6 — schema-aware public evidence projection.
 * Legacy A/B runner containers are preserved. Free-form strings, raw secrets,
 * and error messages are not copied.
 * S2_EVIDENCE_REDACTION_001 remains OPEN until a separate launcher/capture
 * authorization. This module does not close that finding and does not edit launchers.
 */

export const S2_EVIDENCE_REDACTION_001 = 'OPEN';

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
});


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
  if (!isPlainObject(value) || depth > MAX_DEPTH) return Object.freeze({});
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (LEGACY_CONTAINERS.has(key)) {
      if (isPlainObject(child)) out[key] = projectSchemaObject(child, depth + 1);
      continue;
    }
    const kind = FIELD_SCHEMA[key];
    if (!kind) continue;
    if (key === 'authenticLiveAcceptance') {
      out[key] = false;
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
    if (projected !== undefined) out[key] = projected;
  }
  if (Object.prototype.hasOwnProperty.call(out, 'authenticLiveAcceptance')) {
    out.authenticLiveAcceptance = false;
  }
  if (containsReservedAuthenticToken(out.acceptanceClass)) {
    out.acceptanceClass = NON_AUTHENTIC_ACCEPTANCE_CLASS;
  }
  return Object.freeze(out);
}

function stripReservedDeep(value) {
  if (typeof value === 'string') return containsReservedAuthenticToken(value) ? undefined : value;
  if (Array.isArray(value)) {
    return value.map((item) => stripReservedDeep(item)).filter((item) => item !== undefined);
  }
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === 'authenticLiveAcceptance') {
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
  return withRedactionStatus(projectSchemaObject(input, 0));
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
  return projectSanitizedOperationalEvidence({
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
  });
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
