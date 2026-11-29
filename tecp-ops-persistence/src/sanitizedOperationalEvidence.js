/**
 * TECP-OPS-PILOT-001 S2 B6 — allowlisted public evidence projection.
 * Does not claim historical R6 artifacts were repaired. S2_EVIDENCE_REDACTION_001 remains OPEN
 * until external launcher/capture QA under separate authorization.
 */

const ALLOWLIST_KEYS = new Set([
  'ok', 'decision', 'reasons', 'reason', 'status', 'outcome', 'caseId', 'caseName',
  'passed', 'failed', 'skipped', 'aggregate', 'accepted', 'denied',
  'jtiSha256', 'jtiCount', 'replay', 'durability', 'durable', 'replayDenied',
  'authorizationConsumed', 'reusable', 'standingAuthority', 'operational',
  'authenticMutationAuthority', 'testOnly', 'exactScopeMatch',
  'sqlAttemptCount', 'sqlSuccessCount', 'sqlRollbackCount', 'committed',
  'transactionObservation', 'leaseIdPresent', 'fencingEpochPresent',
  'bindOutcome', 'releaseOutcome', 'sessionInvalidated', 'clientClosed',
  'operationPlanSha256', 'suitePath', 'purpose', 'venue', 'repositoryId',
  'canonicalSha', 'governanceRevision', 'errorClass', 'errorCode',
  'classification', 'provenanceClass', 'commitOutcome', 'uncertain',
  'stopActive', 'revoked', 'freshContext', 'crossTransactionDenied',
  'legacySuiteContractPreserved', 'b6RouteAdmitted', 'liveEligibility',
  'observations', 'cases', 'summary', 'diagnosticsSafe',
  'stdoutSafe', 'stderrSafe', 'cliExitCode', 'transportClassification',
  'observedSqlExecution', 'kid', 'publicKeySpkiSha256', 'ttlMs',
  'iat', 'nbf', 'exp', 'scopeCount', 'attemptId',
]);

const FORBIDDEN_KEY_PATTERNS = [
  /^jti$/i,
  /capabilityJti/i,
  /rawJti/i,
  /privateKey/i,
  /password/i,
  /secret/i,
  /token$/i,
  /signature$/i,
  /encoded$/i,
  /connectionString/i,
  /databaseUrl/i,
  /ownerInstruction/i,
  /capabilityToken/i,
  /presentationId/i,
  /operationPresentation/i,
];

const MAX_STRING = 512;
const MAX_DEPTH = 8;
const MAX_ARRAY = 64;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isForbiddenKey(key) {
  const k = String(key);
  if (ALLOWLIST_KEYS.has(k)) {
    // still block raw jti even if somehow allowlisted incorrectly
    if (k === 'jti') return true;
    return false;
  }
  for (const re of FORBIDDEN_KEY_PATTERNS) {
    if (re.test(k)) return true;
  }
  // non-allowlisted keys are excluded (allowlist projection)
  return true;
}

function sanitizeString(value) {
  const s = String(value);
  if (s.length <= MAX_STRING) return s;
  return `${s.slice(0, MAX_STRING)}…[truncated]`;
}

function projectValue(value, depth) {
  if (depth > MAX_DEPTH) return '[MAX_DEPTH]';
  if (value == null) return value;
  if (typeof value === 'boolean' || typeof value === 'number') {
    if (typeof value === 'number' && !Number.isFinite(value)) return null;
    return value;
  }
  if (typeof value === 'string') return sanitizeString(value);
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'function') return undefined;
  if (value instanceof Error) {
    return Object.freeze({
      errorClass: value.name || 'Error',
      errorCode: value.code || null,
      message: sanitizeString(value.message || 'error'),
    });
  }
  if (Array.isArray(value)) {
    const out = [];
    for (let i = 0; i < Math.min(value.length, MAX_ARRAY); i += 1) {
      const v = projectValue(value[i], depth + 1);
      if (v !== undefined) out.push(v);
    }
    return out;
  }
  if (isPlainObject(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (isForbiddenKey(k)) continue;
      // allow nested objects under allowlisted container keys only
      if (!ALLOWLIST_KEYS.has(k) && !isPlainObject(v) && !Array.isArray(v)) continue;
      if (!ALLOWLIST_KEYS.has(k)) continue;
      const pv = projectValue(v, depth + 1);
      if (pv !== undefined) out[k] = pv;
    }
    return out;
  }
  return undefined;
}

/**
 * Project a safe public evidence copy. Original object is not mutated.
 */
export function projectSanitizedOperationalEvidence(input) {
  if (input == null) {
    return Object.freeze({ ok: false, decision: 'DENY', reasons: Object.freeze(['EVIDENCE_INPUT_REQUIRED']) });
  }
  const projected = projectValue(input, 0);
  if (!isPlainObject(projected)) {
    return Object.freeze({
      ok: false,
      decision: 'DENY',
      reasons: Object.freeze(['EVIDENCE_PROJECTION_FAILED']),
      classification: 'SANITIZED_OPERATIONAL_EVIDENCE_V1',
    });
  }
  return Object.freeze({
    ...projected,
    classification: 'SANITIZED_OPERATIONAL_EVIDENCE_V1',
  });
}

export function sanitizeRunnerSuccessResult(result) {
  return projectSanitizedOperationalEvidence({
    ok: result?.ok === true,
    decision: result?.decision || (result?.ok ? 'ALLOW' : 'DENY'),
    suitePath: result?.suitePath,
    purpose: result?.purpose,
    aggregate: result?.aggregate,
    cases: result?.cases,
    observations: result?.observations,
    jtiSha256: result?.jtiSha256 || result?.authorization?.jtiSha256,
    jtiCount: result?.jtiCount,
    replay: result?.replay,
    durability: result?.durability,
    sqlAttemptCount: result?.sqlAttemptCount,
    sqlSuccessCount: result?.sqlSuccessCount,
    bindOutcome: result?.bindOutcome,
    releaseOutcome: result?.releaseOutcome,
    sessionInvalidated: result?.sessionInvalidated,
    clientClosed: result?.clientClosed,
    operationPlanSha256: result?.operationPlanSha256,
    liveEligibility: result?.liveEligibility === true,
    authenticMutationAuthority: result?.authenticMutationAuthority === true,
    testOnly: result?.testOnly === true,
    standingAuthority: result?.standingAuthority === true,
    operational: result?.operational === true,
  });
}

export function sanitizeRunnerFailureResult(result, err) {
  const base = isPlainObject(result) ? result : {};
  const errProj = err instanceof Error
    ? { errorClass: err.name, errorCode: err.code || null, message: sanitizeString(err.message || '') }
    : (typeof err === 'string' ? { errorClass: 'Error', message: sanitizeString(err) } : null);
  return projectSanitizedOperationalEvidence({
    ok: false,
    decision: base.decision || 'DENY',
    reasons: base.reasons || ['RUNNER_FAILURE'],
    suitePath: base.suitePath,
    purpose: base.purpose,
    errorClass: errProj?.errorClass || base.errorClass,
    errorCode: errProj?.errorCode || base.errorCode,
    diagnosticsSafe: errProj?.message || base.diagnosticsSafe,
    jtiSha256: base.jtiSha256,
    jtiCount: base.jtiCount,
    sessionInvalidated: base.sessionInvalidated === true,
    clientClosed: base.clientClosed === true,
    liveEligibility: false,
    operational: false,
    standingAuthority: false,
  });
}

export function sanitizeCliTransportBoundary(payload) {
  const projected = projectSanitizedOperationalEvidence(payload);
  return Object.freeze({
    ...projected,
    transportClassification: payload?.transportClassification || 'OFFLINE_CLI',
    observedSqlExecution: payload?.observedSqlExecution === true,
    cliExitCode: Number.isSafeInteger(payload?.cliExitCode) ? payload.cliExitCode : null,
    stdoutSafe: typeof payload?.stdoutSafe === 'string' ? sanitizeString(payload.stdoutSafe) : undefined,
    stderrSafe: typeof payload?.stderrSafe === 'string' ? sanitizeString(payload.stderrSafe) : undefined,
  });
}

export function assertNoRawSecretCanaries(evidence, canaries) {
  const text = JSON.stringify(evidence);
  const hits = [];
  for (const c of canaries || []) {
    if (typeof c === 'string' && c.length > 0 && text.includes(c)) hits.push('CANARY_LEAK');
  }
  return Object.freeze({
    ok: hits.length === 0,
    hits: Object.freeze(hits),
  });
}
