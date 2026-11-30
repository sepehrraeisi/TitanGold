/**
 * TECP-OPS-PILOT-001 S2 B6 — canonical strict versioned operation-plan contract.
 * Offline schema/hash owner. Does not authorize live PostgreSQL or operational dispatch.
 */

import { createHash } from 'node:crypto';

export const B6_OPERATION_PLAN_SCHEMA_VERSION = 'B6_OPERATION_PLAN_V1';
export const B6_OPERATION_PLAN_DIGEST_VERSION = 'B6_OPERATION_PLAN_DIGEST_V1';
export const B6_PERMITTED_ACTIONS = Object.freeze({
  BIND_TASK_CLAIM_LEASE_WITH_AUDIT: 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT',
  RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT: 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT',
});
export const B6_WORKER_MCP_PRODUCTION_AUTHORITY = Object.freeze({ DENY: 'DENY' });

/** Semantic lease-binding rules. Failed attempts consume the plan budget. */
export const B6_REQUIRED_LEASE_IDEMPOTENCY_BINDING_RULES = Object.freeze({
  failedAttemptsConsumeBudget: true,
  fencingEpochDistinctFromObservedVersion: true,
  releaseExpectedVersionSource: 'OBSERVED_LEASE_VERSION',
  bindAndReleaseUseDistinctTransactions: true,
  idempotencyBindsTaskActorResourceLease: true,
});

export const B6_NEGATIVE_AUTHORIZATION = Object.freeze({
  INCLUDED_IN_GRANT_BUDGET: 'INCLUDED_IN_GRANT_BUDGET',
  FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED: 'FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED',
});

const NEGATIVE_SCENARIO_IDS = new Set([
  'DENY_WRONG_PRINCIPAL',
  'DENY_WRONG_TASK',
  'DENY_WRONG_RESOURCE',
  'DENY_UNSUPPORTED_ACTION',
  'DENY_ORDER_VIOLATION',
  'DENY_REPLAY',
  'DENY_FOREIGN_LEASE',
  'DENY_STALE_FENCING',
  'DENY_EXPIRED_LEASE',
  'DENY_STOP',
  'DENY_REVOKED',
  'DENY_CROSS_TRANSACTION',
  'DENY_COMMIT_UNCERTAIN',
]);

const LEASE_RULE_KEYS = Object.freeze(Object.keys(B6_REQUIRED_LEASE_IDEMPOTENCY_BINDING_RULES));
const NEGATIVE_KEYS = new Set(['scenarioId', 'consumesAttempt', 'authorization']);

export const B6_OPERATION_PLAN_DECISIONS = Object.freeze({
  ALLOW: 'ALLOW',
  DENY_MALFORMED: 'DENY_MALFORMED',
  DENY_UNKNOWN_FIELD: 'DENY_UNKNOWN_FIELD',
  DENY_INVALID_TYPE: 'DENY_INVALID_TYPE',
  DENY_UNSUPPORTED_ACTION: 'DENY_UNSUPPORTED_ACTION',
  DENY_SCOPE_EXPANSION: 'DENY_SCOPE_EXPANSION',
  DENY_DUPLICATE_OR_AMBIGUOUS: 'DENY_DUPLICATE_OR_AMBIGUOUS',
  DENY_INVALID_ORDERING: 'DENY_INVALID_ORDERING',
  DENY_EXPIRED: 'DENY_EXPIRED',
  DENY_DEFAULT_FAIL_CLOSED: 'DENY_DEFAULT_FAIL_CLOSED',
});

const PLAN_FIELD_ORDER = Object.freeze([
  'schemaVersion',
  'repositoryId',
  'canonicalMainSha',
  'governanceRevision',
  'rule02Blob',
  'rule02Digest',
  'suitePath',
  'venue',
  'attemptId',
  'syntheticLabPrincipalId',
  'taskScope',
  'resourceScope',
  'permittedOperations',
  'maxOperationCount',
  'allowedOrdering',
  'leaseIdempotencyBindingRules',
  'exp',
  'expectedNegativeBoundaries',
  'workerMcpProductionAuthority',
]);

const REQUIRED_FIELDS = new Set(PLAN_FIELD_ORDER);
const validatedPlans = new WeakSet();
const planDigests = new WeakMap();

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

function isSha1Hex(value) {
  return typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
}

function isSha256Hex(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

function deny(decision, reasons = []) {
  return Object.freeze({
    ok: false,
    decision,
    reasons: Object.freeze([...reasons]),
    plan: null,
    operationPlanSha256: null,
  });
}

function canonicalize(value) {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Object.is(value, -0)) throw new TypeError('NONCANONICAL_NUMBER');
    return JSON.stringify(value);
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((e) => canonicalize(e)).join(',')}]`;
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    for (const key of keys) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        throw new TypeError('FORBIDDEN_KEY');
      }
    }
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(',')}}`;
  }
  throw new TypeError('UNSUPPORTED_JSON_TYPE');
}

function freezeDeep(value) {
  if (Array.isArray(value)) {
    return Object.freeze(value.map((v) => freezeDeep(v)));
  }
  if (isPlainObject(value)) {
    const out = {};
    for (const k of Object.keys(value).sort()) out[k] = freezeDeep(value[k]);
    return Object.freeze(out);
  }
  return value;
}

function uniqueStrings(arr, label) {
  if (!Array.isArray(arr) || arr.length === 0) {
    return { ok: false, reason: `${label}_REQUIRED` };
  }
  const seen = new Set();
  for (const item of arr) {
    if (!isNonEmptyString(item)) return { ok: false, reason: `${label}_INVALID_ITEM` };
    if (seen.has(item)) return { ok: false, reason: `${label}_DUPLICATE` };
    seen.add(item);
  }
  return { ok: true, values: Object.freeze([...arr]) };
}

/**
 * Deterministic operation id encoding — length-prefixed segments, not delimiter concat.
 */
export function encodeB6OperationId(parts) {
  if (!Array.isArray(parts) || parts.length === 0) {
    throw new TypeError('OPERATION_ID_PARTS_REQUIRED');
  }
  const segments = parts.map((p) => {
    if (!isNonEmptyString(p)) throw new TypeError('OPERATION_ID_PART_INVALID');
    const buf = Buffer.from(p, 'utf8');
    return `${buf.length.toString(16).padStart(4, '0')}${buf.toString('hex')}`;
  });
  return `b6op1_${segments.join('')}`;
}

export function computeOperationPlanSha256(planLike) {
  const body = `${B6_OPERATION_PLAN_DIGEST_VERSION}\n${canonicalize(planLike)}`;
  return createHash('sha256').update(body, 'utf8').digest('hex');
}

export function isValidatedB6OperationPlan(value) {
  return validatedPlans.has(value);
}

export function getValidatedB6OperationPlanDigest(plan) {
  if (!validatedPlans.has(plan)) return null;
  return planDigests.get(plan) || null;
}

/**
 * Validate and freeze an immutable B6 operation plan. Rejects unknown security fields.
 */
export function validateB6OperationPlan(input, options = {}) {
  if (!isPlainObject(input)) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_MALFORMED, ['PLAN_OBJECT_REQUIRED']);
  }

  const keys = Object.keys(input);
  for (const key of keys) {
    if (!REQUIRED_FIELDS.has(key)) {
      return deny(B6_OPERATION_PLAN_DECISIONS.DENY_UNKNOWN_FIELD, [`UNKNOWN_FIELD:${key}`]);
    }
  }
  for (const req of PLAN_FIELD_ORDER) {
    if (!Object.prototype.hasOwnProperty.call(input, req)) {
      return deny(B6_OPERATION_PLAN_DECISIONS.DENY_MALFORMED, [`MISSING_FIELD:${req}`]);
    }
  }

  if (input.schemaVersion !== B6_OPERATION_PLAN_SCHEMA_VERSION) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_TYPE, ['SCHEMA_VERSION']);
  }
  if (!isNonEmptyString(input.repositoryId)) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_TYPE, ['REPOSITORY_ID']);
  }
  if (!isSha1Hex(input.canonicalMainSha)) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_TYPE, ['CANONICAL_MAIN_SHA']);
  }
  if (!isNonEmptyString(input.governanceRevision)) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_TYPE, ['GOVERNANCE_REVISION']);
  }
  if (!isSha1Hex(input.rule02Blob)) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_TYPE, ['RULE02_BLOB']);
  }
  if (!isSha256Hex(input.rule02Digest)) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_TYPE, ['RULE02_DIGEST']);
  }
  if (input.suitePath !== 'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js') {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION, ['SUITE_PATH']);
  }
  if (!isNonEmptyString(input.venue)) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_TYPE, ['VENUE']);
  }
  if (!isNonEmptyString(input.attemptId)) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_TYPE, ['ATTEMPT_ID']);
  }
  if (!isNonEmptyString(input.syntheticLabPrincipalId)) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_TYPE, ['PRINCIPAL']);
  }

  const taskScope = uniqueStrings(input.taskScope, 'TASK_SCOPE');
  if (!taskScope.ok) return deny(B6_OPERATION_PLAN_DECISIONS.DENY_MALFORMED, [taskScope.reason]);
  const resourceScope = uniqueStrings(input.resourceScope, 'RESOURCE_SCOPE');
  if (!resourceScope.ok) return deny(B6_OPERATION_PLAN_DECISIONS.DENY_MALFORMED, [resourceScope.reason]);

  const ops = uniqueStrings(input.permittedOperations, 'PERMITTED_OPERATIONS');
  if (!ops.ok) return deny(B6_OPERATION_PLAN_DECISIONS.DENY_MALFORMED, [ops.reason]);
  for (const op of ops.values) {
    if (!Object.prototype.hasOwnProperty.call(B6_PERMITTED_ACTIONS, op)) {
      return deny(B6_OPERATION_PLAN_DECISIONS.DENY_UNSUPPORTED_ACTION, [`ACTION:${op}`]);
    }
  }

  if (!Number.isSafeInteger(input.maxOperationCount) || input.maxOperationCount < 1 || input.maxOperationCount > 32) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_TYPE, ['MAX_OPERATION_COUNT']);
  }

  const ordering = uniqueStrings(input.allowedOrdering, 'ALLOWED_ORDERING');
  if (!ordering.ok) return deny(B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_ORDERING, [ordering.reason]);
  for (const step of ordering.values) {
    if (!ops.values.includes(step)) {
      return deny(B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_ORDERING, [`ORDER_NOT_PERMITTED:${step}`]);
    }
  }
  if (ordering.values.length > input.maxOperationCount) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_ORDERING, ['ORDERING_EXCEEDS_MAX']);
  }

  const leaseRulesResult = validateLeaseIdempotencyBindingRules(input.leaseIdempotencyBindingRules);
  if (!leaseRulesResult.ok) {
    return deny(leaseRulesResult.decision, leaseRulesResult.reasons);
  }
  const leaseRules = leaseRulesResult.rules;

  if (!Number.isSafeInteger(input.exp) || input.exp <= 0) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_TYPE, ['EXP']);
  }
  const now = Number.isSafeInteger(options.nowMs) ? options.nowMs : Date.now();
  if (input.exp <= now) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_EXPIRED, ['PLAN_EXPIRED']);
  }

  const negativesResult = validateExpectedNegativeBoundaries(input.expectedNegativeBoundaries);
  if (!negativesResult.ok) {
    return deny(negativesResult.decision, negativesResult.reasons);
  }
  const negatives = negativesResult.scenarios;

  if (input.workerMcpProductionAuthority !== B6_WORKER_MCP_PRODUCTION_AUTHORITY.DENY) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION, ['WORKER_MCP_MUST_DENY']);
  }

  // Optional binding checks against expected live/offline pins (caller-supplied expectations only).
  if (isNonEmptyString(options.expectedRepositoryId) && options.expectedRepositoryId !== input.repositoryId) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION, ['REPOSITORY_MISMATCH']);
  }
  if (isNonEmptyString(options.expectedGovernanceRevision)
    && options.expectedGovernanceRevision !== input.governanceRevision) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION, ['GOVERNANCE_MISMATCH']);
  }

  const normalized = Object.freeze({
    schemaVersion: input.schemaVersion,
    repositoryId: input.repositoryId,
    canonicalMainSha: input.canonicalMainSha,
    governanceRevision: input.governanceRevision,
    rule02Blob: input.rule02Blob,
    rule02Digest: input.rule02Digest,
    suitePath: input.suitePath,
    venue: input.venue,
    attemptId: input.attemptId,
    syntheticLabPrincipalId: input.syntheticLabPrincipalId,
    taskScope: taskScope.values,
    resourceScope: resourceScope.values,
    permittedOperations: ops.values,
    maxOperationCount: input.maxOperationCount,
    allowedOrdering: ordering.values,
    leaseIdempotencyBindingRules: leaseRules,
    exp: input.exp,
    expectedNegativeBoundaries: negatives,
    workerMcpProductionAuthority: B6_WORKER_MCP_PRODUCTION_AUTHORITY.DENY,
  });

  const digest = computeOperationPlanSha256(normalized);
  validatedPlans.add(normalized);
  planDigests.set(normalized, digest);

  return Object.freeze({
    ok: true,
    decision: B6_OPERATION_PLAN_DECISIONS.ALLOW,
    reasons: Object.freeze(['PLAN_VALIDATED']),
    plan: normalized,
    operationPlanSha256: digest,
  });
}

function validateLeaseIdempotencyBindingRules(rules) {
  if (!isPlainObject(rules)) {
    return {
      ok: false,
      decision: B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_TYPE,
      reasons: ['LEASE_IDEMPOTENCY_RULES'],
    };
  }
  const keys = Object.keys(rules);
  for (const key of keys) {
    if (!LEASE_RULE_KEYS.includes(key)) {
      return {
        ok: false,
        decision: B6_OPERATION_PLAN_DECISIONS.DENY_UNKNOWN_FIELD,
        reasons: [`UNKNOWN_LEASE_RULE:${key}`],
      };
    }
  }
  for (const key of LEASE_RULE_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(rules, key)) {
      return {
        ok: false,
        decision: B6_OPERATION_PLAN_DECISIONS.DENY_MALFORMED,
        reasons: [`MISSING_LEASE_RULE:${key}`],
      };
    }
  }
  if (rules.failedAttemptsConsumeBudget !== true) {
    return {
      ok: false,
      decision: B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION,
      reasons: ['FAILED_ATTEMPTS_MUST_CONSUME_BUDGET'],
    };
  }
  if (rules.fencingEpochDistinctFromObservedVersion !== true) {
    return {
      ok: false,
      decision: B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION,
      reasons: ['FENCING_EPOCH_IS_NOT_TASK_VERSION'],
    };
  }
  // The flag requires distinct semantic fields (epoch versus observed version).
  // Equal numeric values are legal and are not a plan-validation failure.
  if (rules.releaseExpectedVersionSource !== 'OBSERVED_LEASE_VERSION') {
    return {
      ok: false,
      decision: B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION,
      reasons: ['EXPECTED_VERSION_SOURCE'],
    };
  }
  if (rules.bindAndReleaseUseDistinctTransactions !== true) {
    return {
      ok: false,
      decision: B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION,
      reasons: ['DISTINCT_TRANSACTIONS_REQUIRED'],
    };
  }
  if (rules.idempotencyBindsTaskActorResourceLease !== true) {
    return {
      ok: false,
      decision: B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION,
      reasons: ['IDEMPOTENCY_BINDING_REQUIRED'],
    };
  }
  return { ok: true, rules: freezeDeep(rules) };
}

function validateExpectedNegativeBoundaries(value) {
  if (!Array.isArray(value) || value.length === 0) {
    return {
      ok: false,
      decision: B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_TYPE,
      reasons: ['EXPECTED_NEGATIVE_BOUNDARIES'],
    };
  }
  const seen = new Set();
  const scenarios = [];
  for (const item of value) {
    if (!isPlainObject(item)) {
      return {
        ok: false,
        decision: B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_TYPE,
        reasons: ['NEGATIVE_BOUNDARY_OBJECT_REQUIRED'],
      };
    }
    const keys = Object.keys(item);
    for (const key of keys) {
      if (!NEGATIVE_KEYS.has(key)) {
        return {
          ok: false,
          decision: B6_OPERATION_PLAN_DECISIONS.DENY_UNKNOWN_FIELD,
          reasons: [`UNKNOWN_NEGATIVE_FIELD:${key}`],
        };
      }
    }
    for (const key of NEGATIVE_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(item, key)) {
        return {
          ok: false,
          decision: B6_OPERATION_PLAN_DECISIONS.DENY_MALFORMED,
          reasons: [`MISSING_NEGATIVE_FIELD:${key}`],
        };
      }
    }
    if (!NEGATIVE_SCENARIO_IDS.has(item.scenarioId)) {
      return {
        ok: false,
        decision: B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION,
        reasons: [`UNKNOWN_SCENARIO:${String(item.scenarioId)}`],
      };
    }
    if (seen.has(item.scenarioId)) {
      return {
        ok: false,
        decision: B6_OPERATION_PLAN_DECISIONS.DENY_DUPLICATE_OR_AMBIGUOUS,
        reasons: [`DUPLICATE_SCENARIO:${item.scenarioId}`],
      };
    }
    seen.add(item.scenarioId);
    if (item.consumesAttempt !== true) {
      return {
        ok: false,
        decision: B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION,
        reasons: ['FAILED_ATTEMPTS_MUST_COUNT'],
      };
    }
    if (
      item.authorization !== B6_NEGATIVE_AUTHORIZATION.INCLUDED_IN_GRANT_BUDGET
      && item.authorization !== B6_NEGATIVE_AUTHORIZATION.FUTURE_SEPARATE_OWNER_AUTHORIZATION_REQUIRED
    ) {
      return {
        ok: false,
        decision: B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION,
        reasons: ['NEGATIVE_AUTHORIZATION'],
      };
    }
    scenarios.push(Object.freeze({
      scenarioId: item.scenarioId,
      consumesAttempt: true,
      authorization: item.authorization,
    }));
  }
  return { ok: true, scenarios: Object.freeze(scenarios) };
}

export function assertPlanDigestBinding(plan, operationPlanSha256) {
  if (!validatedPlans.has(plan)) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_DEFAULT_FAIL_CLOSED, ['PLAN_NOT_VALIDATED']);
  }
  const expected = planDigests.get(plan);
  if (!isSha256Hex(operationPlanSha256) || operationPlanSha256 !== expected) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION, ['OPERATION_PLAN_DIGEST_MISMATCH']);
  }
  return Object.freeze({
    ok: true,
    decision: B6_OPERATION_PLAN_DECISIONS.ALLOW,
    reasons: Object.freeze(['DIGEST_BOUND']),
    plan,
    operationPlanSha256: expected,
  });
}
