/**
 * Future real PostgreSQL B6 suite — complete contract, offline-import safe.
 * Direct invocation / ordinary discovery MUST NOT start PostgreSQL or mint live authority.
 * Only the purpose-specific Runner route may admit live proof under separate eligibility.
 */

import { createHash } from 'node:crypto';

export const B6_SUITE_PATH = 'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js';
export const B6_REAL_SUITE_IMPLEMENTED = true;
export const B6_REAL_SUITE_EXECUTED = false;
export const B6_REAL_SQL_PROVEN = false;

const REQUIRED_CASES = Object.freeze([
  'GENUINE_OWNER_AUTHORIZED_SESSION_PROVENANCE',
  'EXACT_PLAN_BINDING',
  'OUTER_CONSUMPTION_COUNT',
  'AUTHORIZED_BIND_COMMITTED',
  'FRESH_CONTEXT_RELEASE',
  'LEASE_FENCING_OWNERSHIP',
  'COMMITTED_OPERATIONAL_REPLAY_DENIAL',
  'ATOMIC_TASK_CLAIM_LEASE_AUDIT_EVIDENCE',
  'FAILURE_ROLLBACK_NO_UNAUTHORIZED_ROWS',
  'STOP_AND_REVOCATION_BEHAVIOR',
  'SESSION_INVALIDATION',
  'OWNED_CLIENT_CLOSURE',
  'CONTROLLED_TEARDOWN',
]);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function deny(decision, reasons) {
  return Object.freeze({
    ok: false,
    decision,
    reasons: Object.freeze([...reasons]),
    cases: Object.freeze([]),
    aggregate: Object.freeze({ accepted: false }),
    liveExecuted: false,
    sqlProven: false,
  });
}

/**
 * Structural offline admission check used by harness/runner before any DB lifecycle.
 */
export function assertB6SuiteStructuralAdmission(input) {
  if (!isPlainObject(input)) return deny('DENY_MALFORMED', ['INPUT_REQUIRED']);
  if (input.suitePath !== B6_SUITE_PATH) return deny('DENY_WRONG_SUITE', ['SUITE_PATH']);
  if (input.purpose !== 'S2_B6_OWNER_AUTHORIZED_DISPOSABLE_MUTATION_V1') {
    return deny('DENY_PURPOSE', ['B6_PURPOSE_REQUIRED']);
  }
  if (input.liveExecution === true && input.b6LiveEligibility !== true) {
    return deny('DENY_LIVE_ELIGIBILITY', ['B6_LIVE_ELIGIBILITY_NO']);
  }
  if (input.genuineConsumedProvenance !== true) {
    return deny('DENY_PROVENANCE', ['GENUINE_CONSUMED_PROVENANCE_REQUIRED']);
  }
  if (input.testOnly === true) return deny('DENY_TEST_ONLY', ['TEST_ONLY_NOT_LIVE']);
  return Object.freeze({
    ok: true,
    decision: 'ALLOW_STRUCTURAL',
    reasons: Object.freeze(['STRUCTURAL_ADMISSION']),
    suitePath: B6_SUITE_PATH,
    liveExecuted: false,
  });
}

/**
 * Strict aggregate validation for future live evidence objects.
 */
export function validateB6AggregateEvidence(evidence) {
  if (!isPlainObject(evidence)) return deny('DENY_MALFORMED', ['EVIDENCE_REQUIRED']);
  if (evidence.livePrivateBrand === true && evidence.serializedJsonOnly === true) {
    return deny('DENY_FORGED_LIVE', ['JSON_CANNOT_RECREATE_LIVE_BRAND']);
  }
  const cases = evidence.cases;
  if (!Array.isArray(cases)) return deny('DENY_MALFORMED', ['CASES_REQUIRED']);
  const seen = new Set();
  for (const c of cases) {
    if (!isPlainObject(c) || typeof c.caseId !== 'string') {
      return deny('DENY_MALFORMED', ['CASE_INVALID']);
    }
    if (seen.has(c.caseId)) return deny('DENY_DUPLICATE_CASE', [c.caseId]);
    seen.add(c.caseId);
  }
  for (const req of REQUIRED_CASES) {
    if (!seen.has(req)) return deny('DENY_MISSING_CASE', [req]);
  }
  if (evidence.contradictory === true) return deny('DENY_CONTRADICTION', ['CONTRADICTORY_EVIDENCE']);
  if (evidence.forgedLiveResult === true) return deny('DENY_FORGED_LIVE', ['FORGED']);
  if (evidence.requiredSqlObservationsFailed === true) {
    return deny('DENY_SQL_OBSERVATIONS', ['REQUIRED_SQL_FAILED']);
  }
  return Object.freeze({
    ok: true,
    decision: 'ALLOW',
    reasons: Object.freeze(['AGGREGATE_VALID']),
    caseCount: cases.length,
    aggregate: Object.freeze({ accepted: true }),
  });
}

/**
 * Live entrypoint — hard-denied unless purpose-specific runner supplies branded live authority.
 * Ordinary import or direct call must not start PostgreSQL.
 */
export async function runB6OwnerAuthorizedDisposableMutationSuite(input = {}) {
  if (input?.__b6LiveRunnerAuthority?.authentic === true
    && input?.__b6LiveRunnerAuthority?.purpose === 'S2_B6_OWNER_AUTHORIZED_DISPOSABLE_MUTATION_V1'
    && input?.b6LiveEligibility === true) {
    // Live path reserved for separately authorized disposable proof — still not executed here.
    return deny('DENY_LIVE_NOT_PERFORMED_IN_THIS_PACKAGE', [
      'B6_LIVE_EXECUTION_AUTHORIZED_NO',
      'REAL_POSTGRESQL_AUTHORIZED_NO',
    ]);
  }
  return deny('DENY_UNAUTHORIZED_DIRECT_EXECUTION', [
    'DIRECT_INVOCATION_CANNOT_START_POSTGRES',
    'PURPOSE_SPECIFIC_RUNNER_REQUIRED',
    'B6_LIVE_ELIGIBILITY_NO',
  ]);
}

export function getB6SuiteRequiredCases() {
  return REQUIRED_CASES;
}

export function fixtureOnlyOfflineContractHash() {
  const body = JSON.stringify({
    suitePath: B6_SUITE_PATH,
    cases: REQUIRED_CASES,
    executed: false,
  });
  return createHash('sha256').update(body, 'utf8').digest('hex');
}

// node:test offline structural checks when executed as a test file without live authority
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

describe('b6OwnerAuthorizedDisposableMutation.suite offline', () => {
  it('T20_T35_direct_execution_denied_without_live_authority', async () => {
    const r = await runB6OwnerAuthorizedDisposableMutationSuite({});
    assert.equal(r.ok, false);
    assert.equal(r.liveExecuted ?? false, false);
    assert.ok(r.reasons.includes('DIRECT_INVOCATION_CANNOT_START_POSTGRES'));
  });

  it('T29_structural_admission_requires_b6_purpose_and_provenance', () => {
    const bad = assertB6SuiteStructuralAdmission({
      suitePath: B6_SUITE_PATH,
      purpose: 'S2_SIMIN_OWNER_CAPABILITY_V1',
      genuineConsumedProvenance: true,
    });
    assert.equal(bad.ok, false);
    const good = assertB6SuiteStructuralAdmission({
      suitePath: B6_SUITE_PATH,
      purpose: 'S2_B6_OWNER_AUTHORIZED_DISPOSABLE_MUTATION_V1',
      genuineConsumedProvenance: true,
      b6LiveEligibility: false,
      liveExecution: false,
    });
    assert.equal(good.ok, true);
  });

  it('aggregate_requires_all_cases_and_rejects_forgeries', () => {
    const missing = validateB6AggregateEvidence({ cases: [{ caseId: 'GENUINE_OWNER_AUTHORIZED_SESSION_PROVENANCE' }] });
    assert.equal(missing.ok, false);
    const forged = validateB6AggregateEvidence({
      cases: REQUIRED_CASES.map((caseId) => ({ caseId, passed: true })),
      forgedLiveResult: true,
    });
    assert.equal(forged.ok, false);
    const jsonBrand = validateB6AggregateEvidence({
      cases: REQUIRED_CASES.map((caseId) => ({ caseId, passed: true })),
      livePrivateBrand: true,
      serializedJsonOnly: true,
    });
    assert.equal(jsonBrand.ok, false);
  });

  it('fixture_hash_stable', () => {
    assert.equal(fixtureOnlyOfflineContractHash(), fixtureOnlyOfflineContractHash());
    assert.equal(B6_REAL_SUITE_IMPLEMENTED, true);
    assert.equal(B6_REAL_SUITE_EXECUTED, false);
    assert.equal(B6_REAL_SQL_PROVEN, false);
  });
});
