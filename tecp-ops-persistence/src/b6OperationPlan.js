/**
 * TECP-OPS-PILOT-001 S2 B6 — canonical strict versioned operation-plan contract.
 * Offline schema/hash owner. Does not authorize live PostgreSQL or operational dispatch.
 * Comprehensive exact-sixteen-path offline implementation (PR360 contract).
 */

import { createHash } from 'node:crypto';

export const B6_OPERATION_PLAN_SCHEMA_VERSION = 'B6_OPERATION_PLAN_V1';
export const B6_OPERATION_PLAN_DIGEST_VERSION = 'B6_OPERATION_PLAN_DIGEST_V1';

export const B6_PERMITTED_ACTIONS = Object.freeze({
  BIND_TASK_CLAIM_LEASE_WITH_AUDIT: 'BIND_TASK_CLAIM_LEASE_WITH_AUDIT',
  RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT: 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT',
  COMMITTED_OPERATIONAL_REPLAY_SEED: 'COMMITTED_OPERATIONAL_REPLAY_SEED',
  COMMITTED_OPERATIONAL_REPLAY_PROBE: 'COMMITTED_OPERATIONAL_REPLAY_PROBE',
  FAILURE_ROLLBACK_BOUNDED_MUTATION: 'FAILURE_ROLLBACK_BOUNDED_MUTATION',
  TRIGGER_EMERGENCY_STOP: 'TRIGGER_EMERGENCY_STOP',
  DURABLE_REVOKE_OUTER_JTI: 'DURABLE_REVOKE_OUTER_JTI',
});

export const B6_SCENARIO_ROLES = Object.freeze({
  P_BIND_RELEASE: 'P_BIND_RELEASE',
  R_REPLAY: 'R_REPLAY',
  B_ROLLBACK: 'B_ROLLBACK',
  S_STOP: 'S_STOP',
  S_REVOKE: 'S_REVOKE',
});

export const B6_ATTEMPT_ROLES = Object.freeze({
  POSITIVE_BIND_RELEASE: 'POSITIVE_BIND_RELEASE',
  COMMITTED_OPERATIONAL_REPLAY: 'COMMITTED_OPERATIONAL_REPLAY',
  VERIFIED_BOUNDED_ROLLBACK: 'VERIFIED_BOUNDED_ROLLBACK',
  EMERGENCY_STOP: 'EMERGENCY_STOP',
  DURABLE_REVOCATION: 'DURABLE_REVOCATION',
});

/** Pre-execution rule only — must NOT embed a post-execution observation/digest. */
export const B6_PRE_EXECUTION_REPLAY_TARGET_RULES = Object.freeze({
  PROBE_TARGETS_IMMEDIATELY_PRECEDING_IN_SESSION_SEED:
    'PROBE_TARGETS_IMMEDIATELY_PRECEDING_IN_SESSION_SEED',
  NOT_APPLICABLE: 'NOT_APPLICABLE',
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

const SCENARIO_ACTION_MATRIX = Object.freeze({
  [B6_SCENARIO_ROLES.P_BIND_RELEASE]: Object.freeze([
    B6_PERMITTED_ACTIONS.BIND_TASK_CLAIM_LEASE_WITH_AUDIT,
    B6_PERMITTED_ACTIONS.RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT,
  ]),
  [B6_SCENARIO_ROLES.R_REPLAY]: Object.freeze([
    B6_PERMITTED_ACTIONS.COMMITTED_OPERATIONAL_REPLAY_SEED,
    B6_PERMITTED_ACTIONS.COMMITTED_OPERATIONAL_REPLAY_PROBE,
  ]),
  [B6_SCENARIO_ROLES.B_ROLLBACK]: Object.freeze([
    B6_PERMITTED_ACTIONS.FAILURE_ROLLBACK_BOUNDED_MUTATION,
  ]),
  [B6_SCENARIO_ROLES.S_STOP]: Object.freeze([
    B6_PERMITTED_ACTIONS.TRIGGER_EMERGENCY_STOP,
  ]),
  [B6_SCENARIO_ROLES.S_REVOKE]: Object.freeze([
    B6_PERMITTED_ACTIONS.DURABLE_REVOKE_OUTER_JTI,
  ]),
});

const SCENARIO_ATTEMPT_MATRIX = Object.freeze({
  [B6_SCENARIO_ROLES.P_BIND_RELEASE]: B6_ATTEMPT_ROLES.POSITIVE_BIND_RELEASE,
  [B6_SCENARIO_ROLES.R_REPLAY]: B6_ATTEMPT_ROLES.COMMITTED_OPERATIONAL_REPLAY,
  [B6_SCENARIO_ROLES.B_ROLLBACK]: B6_ATTEMPT_ROLES.VERIFIED_BOUNDED_ROLLBACK,
  [B6_SCENARIO_ROLES.S_STOP]: B6_ATTEMPT_ROLES.EMERGENCY_STOP,
  [B6_SCENARIO_ROLES.S_REVOKE]: B6_ATTEMPT_ROLES.DURABLE_REVOCATION,
});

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
  DENY_CALLER_AUTHORITY: 'DENY_CALLER_AUTHORITY',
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
  'scenarioId',
  'scenarioRole',
  'attemptRole',
  'preExecutionReplayTargetRule',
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

function uniqueStrings(value, label) {
  if (!Array.isArray(value) || value.length === 0) {
    return { ok: false, reason: `${label}_REQUIRED` };
  }
  const out = [];
  const seen = new Set();
  for (const item of value) {
    if (!isNonEmptyString(item)) return { ok: false, reason: `${label}_TYPE` };
    if (seen.has(item)) return { ok: false, reason: `${label}_DUPLICATE:${item}` };
    seen.add(item);
    out.push(item);
  }
  return { ok: true, values: Object.freeze(out) };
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
  const body = {};
  for (const key of PLAN_FIELD_ORDER) {
    if (Object.prototype.hasOwnProperty.call(planLike, key)) body[key] = planLike[key];
  }
  return createHash('sha256')
    .update(`${B6_OPERATION_PLAN_DIGEST_VERSION}\n${canonicalize(body)}`, 'utf8')
    .digest('hex');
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
  if (isPlainObject(options)) {
    for (const key of ['callerAuthority', 'authority', 'sql', 'client', 'grant', 'jti', 'presentationId']) {
      if (options[key] != null) {
        return deny(B6_OPERATION_PLAN_DECISIONS.DENY_CALLER_AUTHORITY, [`CALLER_${key.toUpperCase()}`]);
      }
    }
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

  if (!Object.prototype.hasOwnProperty.call(B6_SCENARIO_ROLES, input.scenarioRole)) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION, [`UNKNOWN_SCENARIO_ROLE:${String(input.scenarioRole)}`]);
  }
  if (!Object.prototype.hasOwnProperty.call(B6_ATTEMPT_ROLES, input.attemptRole)) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION, [`UNKNOWN_ATTEMPT_ROLE:${String(input.attemptRole)}`]);
  }
  if (SCENARIO_ATTEMPT_MATRIX[input.scenarioRole] !== input.attemptRole) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION, ['SCENARIO_ATTEMPT_ROLE_MISMATCH']);
  }
  if (!isNonEmptyString(input.scenarioId) || input.scenarioId !== input.scenarioRole) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION, ['SCENARIO_ID_MUST_MATCH_ROLE']);
  }
  if (typeof input.preExecutionReplayTargetRule === 'string'
    && /^[0-9a-f]{64}$/.test(input.preExecutionReplayTargetRule)) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_CALLER_AUTHORITY, ['CALLER_REPLAY_TARGET_FORBIDDEN']);
  }
  if (!Object.prototype.hasOwnProperty.call(B6_PRE_EXECUTION_REPLAY_TARGET_RULES, input.preExecutionReplayTargetRule)) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION, ['UNKNOWN_REPLAY_TARGET_RULE']);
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

  const allowedForScenario = SCENARIO_ACTION_MATRIX[input.scenarioRole];
  for (const op of ops.values) {
    if (!allowedForScenario.includes(op)) {
      return deny(B6_OPERATION_PLAN_DECISIONS.DENY_UNSUPPORTED_ACTION, [`SCENARIO_ACTION_MISMATCH:${op}`]);
    }
  }
  for (const required of allowedForScenario) {
    if (!ops.values.includes(required)) {
      return deny(B6_OPERATION_PLAN_DECISIONS.DENY_MALFORMED, [`MISSING_SCENARIO_ACTION:${required}`]);
    }
  }

  if (input.scenarioRole === B6_SCENARIO_ROLES.R_REPLAY) {
    if (input.preExecutionReplayTargetRule
      !== B6_PRE_EXECUTION_REPLAY_TARGET_RULES.PROBE_TARGETS_IMMEDIATELY_PRECEDING_IN_SESSION_SEED) {
      return deny(B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION, ['R_REPLAY_REQUIRES_PRE_EXEC_SEED_TARGET_RULE']);
    }
  } else if (input.preExecutionReplayTargetRule !== B6_PRE_EXECUTION_REPLAY_TARGET_RULES.NOT_APPLICABLE) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION, ['NON_R_REPLAY_MUST_NOT_SET_SEED_TARGET_RULE']);
  }

  if (!Number.isSafeInteger(input.maxOperationCount) || input.maxOperationCount < 1 || input.maxOperationCount > 32) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_TYPE, ['MAX_OPERATION_COUNT']);
  }
  if (ops.values.length > input.maxOperationCount) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_ORDERING, ['OPS_EXCEED_MAX']);
  }
  if (input.scenarioRole === B6_SCENARIO_ROLES.R_REPLAY && input.maxOperationCount < 2) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_ORDERING, ['R_REPLAY_BUDGET_LT_2']);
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
  // Ordering must be exactly the scenario-required sequence (no reordering / subset).
  if (ordering.values.length !== allowedForScenario.length) {
    return deny(B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_ORDERING, ['ORDERING_LENGTH_MISMATCH']);
  }
  for (let i = 0; i < allowedForScenario.length; i += 1) {
    if (ordering.values[i] !== allowedForScenario[i]) {
      return deny(B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_ORDERING, [`ORDERING_STEP_MISMATCH:${i}`]);
    }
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
    scenarioRole: input.scenarioRole,
    attemptRole: input.attemptRole,
    scenarioId: input.scenarioId,
    preExecutionReplayTargetRule: input.preExecutionReplayTargetRule,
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
      decision: B6_OPERATION_PLAN_DECISIONS.DENY_MALFORMED,
      reasons: ['LEASE_RULES_OBJECT'],
    };
  }
  for (const key of Object.keys(rules)) {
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
      reasons: ['FAILED_ATTEMPTS_MUST_CONSUME'],
    };
  }
  if (rules.fencingEpochDistinctFromObservedVersion !== true) {
    return {
      ok: false,
      decision: B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION,
      reasons: ['FENCING_EPOCH_RULE'],
    };
  }
  if (rules.releaseExpectedVersionSource !== 'OBSERVED_LEASE_VERSION') {
    return {
      ok: false,
      decision: B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION,
      reasons: ['RELEASE_VERSION_SOURCE'],
    };
  }
  if (rules.bindAndReleaseUseDistinctTransactions !== true) {
    return {
      ok: false,
      decision: B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION,
      reasons: ['DISTINCT_TXN_RULE'],
    };
  }
  if (rules.idempotencyBindsTaskActorResourceLease !== true) {
    return {
      ok: false,
      decision: B6_OPERATION_PLAN_DECISIONS.DENY_SCOPE_EXPANSION,
      reasons: ['IDEMPOTENCY_BINDING_RULE'],
    };
  }
  return {
    ok: true,
    rules: Object.freeze({ ...B6_REQUIRED_LEASE_IDEMPOTENCY_BINDING_RULES }),
  };
}

function validateExpectedNegativeBoundaries(value) {
  if (!Array.isArray(value) || value.length === 0) {
    return {
      ok: false,
      decision: B6_OPERATION_PLAN_DECISIONS.DENY_INVALID_TYPE,
      reasons: ['EXPECTED_NEGATIVE_BOUNDARIES'],
    };
  }
  const scenarios = [];
  const seen = new Set();
  for (const item of value) {
    if (!isPlainObject(item)) {
      return {
        ok: false,
        decision: B6_OPERATION_PLAN_DECISIONS.DENY_MALFORMED,
        reasons: ['NEGATIVE_ITEM_OBJECT'],
      };
    }
    for (const key of Object.keys(item)) {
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

export function getScenarioActionMatrix() {
  return SCENARIO_ACTION_MATRIX;
}
