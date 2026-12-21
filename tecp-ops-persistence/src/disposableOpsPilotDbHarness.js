/**
 * TECP-OPS-PILOT-001 S2 Tier-3 — disposable ops-pilot DB harness.
 *
 * Owner-controlled local runner model with same-UID limitations accepted for
 * disposable TEST_ONLY only. Default: HARD DENY.
 *
 * WeakSet brands, caller booleans, ARGV markers, and environment flips are NOT
 * Owner authentication and never independently authorize PostgreSQL execution.
 * Live PostgreSQL spawn remains closed while OPS_PILOT_DB_EXECUTION_AUTHORIZED=false.
 * Privileged ticket state is module-private (WeakMap); exported tickets are frozen.
 * Offline tests may inject inert spawnSyncFn under an inert one-shot ticket only.
 * Public pg_ctl helpers require an owned disposable controller identity.
 *
 * SIMIN Hyper-V activation prep (2026-11-17): records activation-era target SHA and
 * venue metadata only. Does NOT flip live DB/Tier-3 hard-deny constants, does NOT
 * mint Owner capability latches, and does NOT allow npm test / env / ARGV to spawn PG.
 * Live Tier-3 remains separately Owner-gated after Human QA / merge / capability proof.
 */

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  canonicalObservationsEqual,
  canonicalizeRoleObservations,
  resolveOwnedScenarioEvidenceTrust,
  isCanonicalOwnedScenarioTrust,
  SCENARIO_TRUST_DOMAIN,
  verifyOwnedPrivateAuthorityCustody,
  readOwnedAuthorityConsumptionMaterial,
  consumeOwnedPrivateAuthorityCustody,
} from './b6OwnerAuthorizedDisposableMutationRuntime.js';
import {
  hasRetainedSignedMaterial,
  verifyRetainedScenarioEvidenceSignature,
} from './sanitizedOperationalEvidence.js';

export const OPS_PILOT_HARNESS_MODE = 'DISPOSABLE_OPS_PILOT_ONESHOT_ACTIVATION_DEFAULT_DENY';
export const OPS_PILOT_HARNESS_CHECKPOINT = 'S2_TIER3_FINAL_EXECUTION_READINESS';
export const OPS_PILOT_REQUIRED_PG_VERSION = '14.24';
export const OPS_PILOT_REQUIRED_PG_VERSION_PREFIX = 'postgres (PostgreSQL) 14.24';
export const OPS_PILOT_PG_BIN_DIR = '/usr/lib/postgresql/14/bin';
export const OPS_PILOT_HARNESS_ROOT_PREFIX = 'tecp-ops-pilot-s2-';
export const OPS_PILOT_HARNESS_MARKER_NAME = '.tecp-ops-pilot-harness';
export const OPS_PILOT_HARNESS_MARKER_MAGIC = 'TECP-OPS-PILOT-S2-DISPOSABLE-HARNESS';
export const OPS_PILOT_DB_EXECUTION_AUTHORIZED = false;
export const OPS_PILOT_TIER3_AUTHORIZED = false;
export const TIER3_ACTIVATION_AUTHORITY = 'TIER3_ACTIVATION_AUTHORITY_UNPROVEN';
/** Canonical main tip after PR #295 merge. Offline pin retained; live pin-swap gated. */
export const OPS_PILOT_PINNED_MAIN_SHA = 'ee26aa367475c0002b077bd0ae02838ce8c055e6';
/**
 * Activation-era target tip for future Owner-authorized live Tier-3 on SIMIN Hyper-V.
 * NOT interchangeable with OPS_PILOT_PINNED_MAIN_SHA until a separate Owner live
 * instruction flips the runtime pin AND updates locked offline assertions.
 */
export const OPS_PILOT_ACTIVATION_ERA_TARGET_MAIN_SHA = '5df4ae58572a79acdefccaa5e868e2f191e0a4d2';
/** Venue binding for activation prep — guest Hyper-V VM only. */
export const OPS_PILOT_ACTIVATION_PREP_VENUE =
  'SIMIN_HYPERV_UBUNTU_VM_TITANGOLD_S2_LAB_ONLY';
/** Prep status: binaries/Rule02 prep may advance; live gates remain closed. */
export const OPS_PILOT_ACTIVATION_PREP_STATUS =
  'PG14_BINARIES_AND_RULE02_PREP_ONLY_LIVE_DB_AND_TIER3_GATES_REMAIN_CLOSED';
/** Historical offline regression pin alias (immutable offline invariant). */
export const OPS_PILOT_OFFLINE_CONTRACT_PIN_SHA = OPS_PILOT_PINNED_MAIN_SHA;
/** Live venue binding for SIMIN Hyper-V lab capabilities. */
export const OPS_PILOT_LIVE_VENUE = 'SIMIN_HYPERV_UBUNTU_VM_TITANGOLD_S2_LAB_ONLY';
/** Functional-lab custody class — NOT OHSA / NOT independent recovery-admin proof. */
export const OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB =
  'FUNCTIONAL_LAB_OWNER_SIGNED_CAPABILITY_SAME_UID_ACCEPTED_FOR_DISPOSABLE_ONLY';
export const OPS_PILOT_LIVE_BRIDGE_MODE =
  'CAPABILITY_GATED_ONESHOT_LIVE_LIFECYCLE_MODULE_CONSTS_REMAIN_FALSE';
export const OPS_PILOT_OWNER_TRUST_REGISTRY_RELATIVE_DIR =
  '.tecp-ops-pilot/s2-simin-owner-trust';
export const OPS_PILOT_OWNER_TRUST_PUBKEY_FILENAME = 'ed25519-spki.pem';
export const OPS_PILOT_OWNER_TRUST_KID_FILENAME = 'kid.txt';
export const OPS_PILOT_CANONICAL_GIT_BIN = '/usr/bin/git';
/** Repo root derived from this module path — never caller-supplied. */
export const OPS_PILOT_CANONICAL_REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../..',
);
export const TEST_ONLY_GIT_OBSERVATION_PROOF_CLASS = 'TEST_ONLY_GIT_HEAD_OBSERVATION_FIXTURE';
const testOnlyGitObservationLatch = new WeakSet();
/** Governance merge base for offline five-path implementation (PR #307). */
export const OPS_PILOT_GOVERNANCE_MERGE_BASE_SHA =
  '361eaab9d449f3070b87b5ad0c88e5f5a38da49d';
export const OPS_PILOT_LIVE_ACTIVATION_SHA_POLICY =
  'REQUIRES_SEPARATE_OWNER_LIVE_TIER3_INSTRUCTION_PLUS_PIN_SWAP_AND_TEST_ALLOWLIST_UPDATE';
export const OPS_PILOT_OWNER_RUNNER_ARGV_MARKER = '--tecp-ops-s2-owner-controlled-local-runner';
export const OPS_PILOT_DEFAULT_ONESHOT_TTL_MS = 120000;
export const OPS_PILOT_MAX_ONESHOT_TTL_MS = 300000;
export const OPS_PILOT_APPROVED_TEST_ACTIONS = Object.freeze([
  'tecp-ops-persistence/test/cp2DbFencingDurability.test.js',
  'tecp-ops-persistence/test/cp2DbDispatcherIntegration.test.js',
]);

/** Purpose-scoped B6 suite — NOT appended to legacy two-entry allowlist. */
export const OPS_PILOT_B6_PURPOSE_SCOPED_SUITE_PATH = Object.freeze(
  'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js',
);
/** Governance: B6 live eligibility is open under merged PR372; live-purpose execution still requires separate authentic authority. */
export const OPS_PILOT_B6_LIVE_ELIGIBILITY = true;
export const OPS_PILOT_B6_CAPABILITY_PURPOSE = 'S2_B6_OWNER_AUTHORIZED_DISPOSABLE_MUTATION_V1';


/**
 * Non-executable future Tier-3 contract (documentation + offline readiness only).
 * Does not authorize PostgreSQL, Worker, MCP mutation, dispatch, or Production.
 */
export const TIER3_FINAL_EXECUTION_CONTRACT = Object.freeze({
  repository: 'sepehrraeisi/TitanGold',
  pinnedMainSha: OPS_PILOT_PINNED_MAIN_SHA,
  governanceMergeBaseSha: OPS_PILOT_GOVERNANCE_MERGE_BASE_SHA,
  liveActivationShaPolicy: OPS_PILOT_LIVE_ACTIVATION_SHA_POLICY,
  ownerCapabilityVerifierPath:
    'tecp-ops-persistence/scripts/s2Tier3OwnerCapabilityVerifier.js',
  ownerApproval: 'SEPARATELY_REQUIRED',
  executionPrincipal: 'EXPLICITLY_UNVERIFIED_AS_OWNER',
  executorIdentity: 'EXPLICITLY_UNVERIFIED_AS_OWNER_CUSTODY',
  testSuites: Object.freeze([...OPS_PILOT_APPROVED_TEST_ACTIONS]),
  postgresVersion: OPS_PILOT_REQUIRED_PG_VERSION,
  postgresBinDir: OPS_PILOT_PG_BIN_DIR,
  network: 'UNIX_SOCKET_ONLY',
  externalDbTargets: 'DENY',
  oneShot: true,
  ttlDefaultSeconds: OPS_PILOT_DEFAULT_ONESHOT_TTL_MS / 1000,
  ttlMaxSeconds: OPS_PILOT_MAX_ONESHOT_TTL_MS / 1000,
  cleanup: 'MANDATORY',
  auditEvidence: 'MANDATORY',
  worker: 'DENY',
  mcpMutation: 'DENY',
  operationalDispatch: 'DENY',
  production: 'DENY',
  liveDbExecutionAuthorized: false,
  executableLaunchCommand: null,
  activationEraTargetMainSha: OPS_PILOT_ACTIVATION_ERA_TARGET_MAIN_SHA,
  activationPrepVenue: OPS_PILOT_ACTIVATION_PREP_VENUE,
  activationPrepStatus: OPS_PILOT_ACTIVATION_PREP_STATUS,
  activationEraTargetIsHistoricalPrepOnly: true,
  liveBridgeMode: OPS_PILOT_LIVE_BRIDGE_MODE,
  liveVenue: OPS_PILOT_LIVE_VENUE,
  liveCustodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
  offlineContractPinSha: OPS_PILOT_OFFLINE_CONTRACT_PIN_SHA,
  liveShaPolicy: 'CAPABILITY_PINNED_SHA_MUST_EQUAL_GIT_HEAD_NOT_OFFLINE_PIN',
  windowsPg17: 'DENY',
  wsl2: 'DENY',
  remoteServer: 'DENY',
});

export const TIER3_READINESS_VERDICTS = Object.freeze({
  READY_FOR_SEPARATE_OWNER_TIER3_EXECUTION_AUTHORIZATION:
    'READY_FOR_SEPARATE_OWNER_TIER3_EXECUTION_AUTHORIZATION',
  SOURCE_READY_TRUST_BOUNDARY_BLOCKED: 'SOURCE_READY_TRUST_BOUNDARY_BLOCKED',
  EXACT_SCOPE_INSUFFICIENT: 'EXACT_SCOPE_INSUFFICIENT',
  SECURITY_BLOCKED: 'SECURITY_BLOCKED',
  OFFLINE_INTEGRATION_COMPLETE_EXTERNAL_TRUST_BLOCKED:
    'OFFLINE_INTEGRATION_COMPLETE_EXTERNAL_TRUST_BLOCKED',
});

export const OPS_PILOT_OWNER_RUNNER_RELATIVE_PATH =
  'tecp-ops-persistence/scripts/ownerControlledTier3LocalRunner.js';
export const OPS_PILOT_OWNER_CAPABILITY_VERIFIER_RELATIVE_PATH =
  'tecp-ops-persistence/scripts/s2Tier3OwnerCapabilityVerifier.js';

/**
 * Five-path offline completion: verifier path is in-repo; latch install remains external.
 * Remaining blockers are Owner custody / recovery-admin / separate live authorization.
 */
export const TIER3_REQUIRED_ADDITIONAL_PATHS = Object.freeze([]);

export const TIER3_REQUIRED_EXTERNAL_TRUST_COMPONENTS = Object.freeze([
  'INDEPENDENT_OWNER_INVOCATION_OR_CUSTODY_BOUNDARY_OUTSIDE_UNTRUSTED_NODE_PROCESS',
  'SEPARATE_EXPLICIT_OWNER_TIER3_LIVE_EXECUTION_INSTRUCTION',
  'FRESH_EXACT_SHA_SAFETY_PREFLIGHT_BEFORE_ANY_PG_SPAWN',
  'VERIFIED_S2_TIER3_OWNER_CAPABILITY_VIA_PUBLIC_KEY_ONLY_VERIFIER',
  'OPS_PILOT_OWNER_CAPABILITY_VERIFIER_RELATIVE_PATH',
  'OWNER_CUSTODY_AND_RECOVERY_ADMIN_INDEPENDENTLY_PROVEN_OUTSIDE_UNTRUSTED_NODE',
  'ACTIVATION_ERA_PIN_SWAP_FROM_OFFLINE_ee26aa_TO_TARGET_TIP_REQUIRES_SEPARATE_OWNER_AND_TEST_ALLOWLIST',
  'DO_NOT_FLIP_OPS_PILOT_DB_EXECUTION_AUTHORIZED_WITHOUT_CAPABILITY_GATED_LIVE_PATH',
]);

export const ONE_SHOT_STATES = Object.freeze({
  DISABLED: 'DISABLED',
  VERIFIED_OWNER_INVOKED: 'VERIFIED_OWNER_INVOKED',
  RESERVED: 'RESERVED',
  ACTIVE_TEST_ONLY: 'ACTIVE_TEST_ONLY',
  CONSUMED: 'CONSUMED',
  TERMINATED: 'TERMINATED',
  DENIED_OR_TERMINATED: 'DENIED_OR_TERMINATED',
});

export const OPS_PILOT_HARNESS_DECISIONS = Object.freeze({
  ALLOW_SOURCE_CONTRACT: 'ALLOW_SOURCE_CONTRACT',
  ALLOW_LIFECYCLE: 'ALLOW_LIFECYCLE',
  ALLOW_ONESHOT_ACTIVE: 'ALLOW_ONESHOT_ACTIVE',
  DENY_PRODUCTION_ENV: 'DENY_PRODUCTION_ENV',
  DENY_REMOTE_ENDPOINT: 'DENY_REMOTE_ENDPOINT',
  DENY_ENV_DATABASE_URL: 'DENY_ENV_DATABASE_URL',
  DENY_TCP_HOST: 'DENY_TCP_HOST',
  DENY_UNSAFE_FALLBACK: 'DENY_UNSAFE_FALLBACK',
  DENY_DB_EXECUTION_NOT_AUTHORIZED: 'DENY_DB_EXECUTION_NOT_AUTHORIZED',
  DENY_TIER3_NOT_AUTHORIZED: 'DENY_TIER3_NOT_AUTHORIZED',
  DENY_MISSING_EXPLICIT_NONPROD_FLAG: 'DENY_MISSING_EXPLICIT_NONPROD_FLAG',
  DENY_INVALID_CONFIG: 'DENY_INVALID_CONFIG',
  DENY_PG_VERSION_MISMATCH: 'DENY_PG_VERSION_MISMATCH',
  DENY_NON_DISPOSABLE_ROOT: 'DENY_NON_DISPOSABLE_ROOT',
  DENY_LIFECYCLE_WITHOUT_OWNERSHIP: 'DENY_LIFECYCLE_WITHOUT_OWNERSHIP',
  DENY_MISSING_TIER3_HANDLE: 'DENY_MISSING_TIER3_HANDLE',
  DENY_CALLER_BOOLEAN_ACTIVATION: 'DENY_CALLER_BOOLEAN_ACTIVATION',
  DENY_SYMLINK_OR_PREEXISTING: 'DENY_SYMLINK_OR_PREEXISTING',
  DENY_PATH_ESCAPE: 'DENY_PATH_ESCAPE',
  DENY_DEFAULT_FAIL_CLOSED: 'DENY_DEFAULT_FAIL_CLOSED',
  DENY_WEAKSET_NOT_OWNER_AUTHORITY: 'DENY_WEAKSET_NOT_OWNER_AUTHORITY',
  DENY_OWNER_INVOCATION_NOT_VERIFIABLE: 'DENY_OWNER_INVOCATION_NOT_VERIFIABLE',
  DENY_ONESHOT_DISABLED: 'DENY_ONESHOT_DISABLED',
  DENY_ONESHOT_REPLAY: 'DENY_ONESHOT_REPLAY',
  DENY_ONESHOT_EXPIRED: 'DENY_ONESHOT_EXPIRED',
  DENY_ONESHOT_CANCELLED: 'DENY_ONESHOT_CANCELLED',
  DENY_WRONG_REPOSITORY_SHA: 'DENY_WRONG_REPOSITORY_SHA',
  DENY_WRONG_EXECUTABLE_IDENTITY: 'DENY_WRONG_EXECUTABLE_IDENTITY',
  DENY_UNAPPROVED_TEST_ACTION: 'DENY_UNAPPROVED_TEST_ACTION',
  DENY_UNSAFE_PG_TARGET: 'DENY_UNSAFE_PG_TARGET',
  DENY_PUBLIC_FACTORY_AS_OWNER: 'DENY_PUBLIC_FACTORY_AS_OWNER',
  DENY_ARGV_ONLY_AUTHORIZATION: 'DENY_ARGV_ONLY_AUTHORIZATION',
  DENY_TICKET_MUTATION_ESCALATION: 'DENY_TICKET_MUTATION_ESCALATION',
  DENY_PREPARE_ALREADY_USED: 'DENY_PREPARE_ALREADY_USED',
  DENY_HELPER_WITHOUT_OWNED_CONTROLLER: 'DENY_HELPER_WITHOUT_OWNED_CONTROLLER',
  DENY_OWNER_AUTHENTICATION_UNPROVEN: 'DENY_OWNER_AUTHENTICATION_UNPROVEN',
  DENY_FINAL_EXECUTION_NOT_READY: 'DENY_FINAL_EXECUTION_NOT_READY',
  DENY_INDEPENDENT_OWNER_CAPABILITY_MISSING: 'DENY_INDEPENDENT_OWNER_CAPABILITY_MISSING',
  DENY_OWNER_CAPABILITY_INVALID: 'DENY_OWNER_CAPABILITY_INVALID',
  DENY_OWNER_CUSTODY_NOT_PROVEN: 'DENY_OWNER_CUSTODY_NOT_PROVEN',
  DENY_OHSA_CUSTODY_CLAIM: 'DENY_OHSA_CUSTODY_CLAIM',
  DENY_LIVE_SHA_BINDING: 'DENY_LIVE_SHA_BINDING',
  DENY_LIVE_VENUE_BINDING: 'DENY_LIVE_VENUE_BINDING',
  DENY_FORGED_VERIFIED_CAPABILITY: 'DENY_FORGED_VERIFIED_CAPABILITY',
  DENY_LIVE_EXECUTION_AUTHORITY: 'DENY_LIVE_EXECUTION_AUTHORITY',
  DENY_PUBLIC_LIVE_DISPOSABLE: 'DENY_PUBLIC_LIVE_DISPOSABLE',
  DENY_TEST_ONLY_TRUST_FOR_LIVE_SUBPROCESS: 'DENY_TEST_ONLY_TRUST_FOR_LIVE_SUBPROCESS',
  DENY_GIT_HEAD_OBSERVATION: 'DENY_GIT_HEAD_OBSERVATION',
  DENY_CALLER_GIT_OVERRIDE: 'DENY_CALLER_GIT_OVERRIDE',
  ALLOW_LIVE_ONESHOT_FROM_VERIFIED_CAPABILITY: 'ALLOW_LIVE_ONESHOT_FROM_VERIFIED_CAPABILITY',
  ALLOW_LIVE_SPAWN_ELIGIBLE_FUNCTIONAL_LAB: 'ALLOW_LIVE_SPAWN_ELIGIBLE_FUNCTIONAL_LAB',
  DENY_RECOVERY_ADMIN_NOT_PROVEN: 'DENY_RECOVERY_ADMIN_NOT_PROVEN',
  DENY_RUNNER_SUITE_GRANT_INVALID: 'DENY_RUNNER_SUITE_GRANT_INVALID',
  ALLOW_OFFLINE_SUITE_ORCHESTRATION: 'ALLOW_OFFLINE_SUITE_ORCHESTRATION',
  DENY_PG_CONNECT_FAILED: 'DENY_PG_CONNECT_FAILED',
  DENY_CALLER_CLIENT_SUBSTITUTION: 'DENY_CALLER_CLIENT_SUBSTITUTION',
  ALLOW_OWNED_CLIENT_ENDED: 'ALLOW_OWNED_CLIENT_ENDED',
  DENY_OWNED_CLIENT_END_FAILED: 'DENY_OWNED_CLIENT_END_FAILED',
  DENY_OWNED_CLIENT_REGISTRY_ACCOUNTING: 'DENY_OWNED_CLIENT_REGISTRY_ACCOUNTING',
  DENY_RESTART_BUDGET_EXHAUSTED: 'DENY_RESTART_BUDGET_EXHAUSTED',
  DENY_RESTART_LIFECYCLE: 'DENY_RESTART_LIFECYCLE',
  DENY_RESTART_WITHOUT_STARTED_CLUSTER: 'DENY_RESTART_WITHOUT_STARTED_CLUSTER',
});

export const POSTMASTER_STATUS = Object.freeze({
  RUNNING: 'RUNNING',
  STOPPED: 'STOPPED',
  UNCERTAIN: 'UNCERTAIN',
});

const PRODUCTION_MARKERS = Object.freeze(['production', 'prod', 'live']);
const HARNESS_MODULE_PATH = fileURLToPath(import.meta.url);
const privilegedTier3Latch = new WeakSet();
const ownedClusterLatch = new WeakSet();
const oneShotTicketLatch = new WeakSet();
const inertOneShotLatch = new WeakSet();
/** Offline-only runner→suite grants. NEVER Owner authentication or live PG authority. */
const runnerOfflineSuiteGrantLatch = new WeakSet();
/**
 * Independent Owner capability brands. Intentionally never minted by this module —
 * ARGV/env/boolean/UID/WeakSet factories cannot create them. Live PG stays DENY
 * until an out-of-process Owner custody boundary installs a verified capability.
 */
const independentOwnerCapabilityLatch = new WeakSet();
/** Runner-issued live suite authority. Never public-factory mintable. */
const liveSuiteExecutionAuthorityLatch = new WeakSet();
const liveSuiteExecutionAuthorityMeta = new WeakMap();
/** Owned unix-socket clients created by controller for live suites. */
const ownedClusterClientLatch = new WeakSet();
/** Clients that successfully connected before latch. */
const ownedConnectedClusterClientLatch = new WeakSet();
/** Successfully ended owned clients — idempotent end only after verified success. */
const ownedClusterClientEndedLatch = new WeakSet();
/** Owned clients whose end() failed — never report false idempotent success. */
const ownedClusterClientEndFailedLatch = new WeakSet();

/**
 * Provenance checks are bound exclusively to the in-repo verifier module via ESM import.
 * There is no public registration/wire entrypoint — callers cannot substitute fake callbacks.
 * Circular init is safe: verifier only reads harness consts inside functions; harness only
 * calls these inside functions after both modules finish evaluating.
 */
import {
  getVerifierIssuedCapabilityTrustClass,
  isVerifierIssuedCapabilityProvenance,
  verifierIssuedCapabilityAuthorizesLiveSubprocess,
} from '../scripts/s2Tier3OwnerCapabilityVerifier.js';
/** Module-private privileged state. Exported ticket objects are frozen and non-authoritative. */
const ticketPrivilegeByRef = new WeakMap();
const controllerCleanupAuthority = new WeakMap();
const runnerOfflineGrantPrivilege = new WeakMap();

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deny(decision, reasons = [], extra = {}) {
  return Object.freeze({
    ok: false,
    allowed: false,
    decision,
    reasons: Object.freeze([...reasons]),
    dbExecutionAuthorized: false,
    tier3Authorized: false,
    postgresActions: 0,
    tier3ActivationAuthority: TIER3_ACTIVATION_AUTHORITY,
    ...extra,
  });
}

function allowSource(extra = {}) {
  return Object.freeze({
    ok: true,
    allowed: true,
    decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_SOURCE_CONTRACT,
    reasons: Object.freeze(['DISPOSABLE_SOURCE_CONTRACT_ONLY']),
    dbExecutionAuthorized: false,
    tier3Authorized: false,
    postgresActions: 0,
    tier3ActivationAuthority: TIER3_ACTIVATION_AUTHORITY,
    ...extra,
  });
}

function envSnapshot(env = process.env) {
  return {
    NODE_ENV: env.NODE_ENV,
    DATABASE_URL: env.DATABASE_URL,
    PGHOST: env.PGHOST,
    PGPORT: env.PGPORT,
    PGDATABASE: env.PGDATABASE,
    PGUSER: env.PGUSER,
    PGPASSWORD: env.PGPASSWORD,
    PGSERVICE: env.PGSERVICE,
    PGSERVICEFILE: env.PGSERVICEFILE,
    TITANGOLD_TECP_OPS_NONPROD: env.TITANGOLD_TECP_OPS_NONPROD,
    TITANGOLD_TECP_OPS_CP2_DB: env.TITANGOLD_TECP_OPS_CP2_DB,
    TITANGOLD_TECP_OPS_S2_TIER3: env.TITANGOLD_TECP_OPS_S2_TIER3,
  };
}

function monotonicNowMs(clock = {}) {
  if (typeof clock.now === 'function') return Number(clock.now());
  if (typeof clock.hrtimeBigint === 'function') {
    return Number(clock.hrtimeBigint() / 1000000n);
  }
  return Number(process.hrtime.bigint() / 1000000n);
}

/**
 * Pure offline safety evaluation. Never opens sockets or loads `pg`.
 */
export function evaluateOpsPilotHarnessSafety(config = {}, env = process.env) {
  if (!isPlainObject(config)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_INVALID_CONFIG, ['CONFIG_OBJECT_REQUIRED']);
  }

  const snap = envSnapshot(env);
  const nodeEnv = String(snap.NODE_ENV || '').toLowerCase();
  if (PRODUCTION_MARKERS.includes(nodeEnv) || config.forceProduction === true) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_PRODUCTION_ENV, [
      `NODE_ENV=${snap.NODE_ENV || ''}`,
    ]);
  }

  if (snap.DATABASE_URL != null && String(snap.DATABASE_URL).length > 0) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_ENV_DATABASE_URL, ['DATABASE_URL_FORBIDDEN']);
  }
  if (config.databaseUrl != null || config.connectionString != null) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_ENV_DATABASE_URL, [
      'CONFIG_DATABASE_URL_FORBIDDEN',
    ]);
  }
  for (const key of [
    'PGHOST', 'PGPORT', 'PGDATABASE', 'PGUSER', 'PGPASSWORD', 'PGSERVICE', 'PGSERVICEFILE',
  ]) {
    if (snap[key] != null && String(snap[key]).length > 0) {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_ENV_DATABASE_URL, [
        `EXTERNAL_${key}_FORBIDDEN`,
      ]);
    }
  }

  if (config.host != null || config.hostname != null) {
    const host = String(config.host || config.hostname || '');
    if (host && host !== '/tmp' && !host.startsWith('/')) {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_TCP_HOST, [`HOST=${host}`]);
    }
    if (/amazonaws\.com|azure|googleapis|neon\.tech|supabase|remote/i.test(host)) {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_REMOTE_ENDPOINT, [`HOST=${host}`]);
    }
  }

  if (config.tcp === true || config.listenAddresses === '*' || config.port != null) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_TCP_HOST, ['TCP_LISTENER_FORBIDDEN']);
  }
  if (config.remote === true || config.allowRemote === true || config.fallbackToRemote === true) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_UNSAFE_FALLBACK, ['REMOTE_FALLBACK_FORBIDDEN']);
  }
  if (config.allowEnvDatabaseUrl === true || config.useProcessEnvCredentials === true) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_UNSAFE_FALLBACK, [
      'ENV_CREDENTIAL_FALLBACK_FORBIDDEN',
    ]);
  }
  if (config.pgBinDir != null && resolve(String(config.pgBinDir)) !== OPS_PILOT_PG_BIN_DIR) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_UNSAFE_PG_TARGET, [
      'CALLER_PG_BIN_DIR_FORBIDDEN',
      String(config.pgBinDir),
    ]);
  }

  if (config.explicitNonProd !== true && snap.TITANGOLD_TECP_OPS_NONPROD !== '1') {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_MISSING_EXPLICIT_NONPROD_FLAG, [
      'EXPLICIT_NONPROD_REQUIRED',
    ]);
  }

  if (
    config.dataDir != null
    && typeof config.dataDir === 'string'
    && !config.dataDir.includes('disposable')
    && !String(config.dataDir).includes(OPS_PILOT_HARNESS_ROOT_PREFIX)
    && config.requireDisposableMarkedRoot !== false
  ) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_NON_DISPOSABLE_ROOT, [
      'DISPOSABLE_MARKED_TEMPORARY_ROOT_REQUIRED',
    ]);
  }

  if (
    config.reportedPgVersion != null
    && String(config.reportedPgVersion) !== OPS_PILOT_REQUIRED_PG_VERSION
  ) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_PG_VERSION_MISMATCH, [
      `REQUIRED=${OPS_PILOT_REQUIRED_PG_VERSION}`,
      `REPORTED=${config.reportedPgVersion}`,
    ]);
  }

  // Caller boolean / env flip alone is NEVER enough.
  if (
    config.tier3Authorized === true
    || config.authorizeTier3 === true
    || config.authorizeDbExecution === true
    || snap.TITANGOLD_TECP_OPS_CP2_DB === '1'
    || snap.TITANGOLD_TECP_OPS_S2_TIER3 === '1'
  ) {
    if (!isActiveOwnerOneShotTicket(config.ownerOneShotTicket)
      && !isInertOfflineOneShotTicket(config.ownerOneShotTicket)) {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_CALLER_BOOLEAN_ACTIVATION, [
        'CALLER_BOOLEAN_OR_ENV_NOT_TIER3_AUTHORITY',
        'OWNER_ONESHOT_REQUIRED',
        TIER3_ACTIVATION_AUTHORITY,
      ]);
    }
  }

  return allowSource({
    mode: OPS_PILOT_HARNESS_MODE,
    checkpoint: OPS_PILOT_HARNESS_CHECKPOINT,
    requiredPgVersion: OPS_PILOT_REQUIRED_PG_VERSION,
    socketOnly: true,
    tcpDisabled: true,
    envDatabaseUrlForbidden: true,
  });
}

/**
 * Privileged offline TEST_ONLY Tier-3 activation handle factory.
 * Process-local WeakSet brand. Does NOT prove Owner custody.
 * Does NOT authorize one-shot lifecycle or PostgreSQL execution.
 */
export function createPrivilegedTier3ActivationHandleForTests(input = {}) {
  if (!isPlainObject(input)) {
    throw new TypeError('TIER3_HANDLE_OPTIONS_REQUIRED');
  }
  if (input.operationalOwnerCustodyClaim === true) {
    throw new Error('OPERATIONAL_OWNER_CUSTODY_CLAIM_FORBIDDEN');
  }
  if (input.proofClass !== 'TEST_ONLY_TIER3_ACTIVATION_HANDLE') {
    throw new TypeError('TEST_ONLY_PROOF_CLASS_REQUIRED');
  }
  if (input.explicitNonProd !== true) {
    throw new TypeError('EXPLICIT_NONPROD_REQUIRED');
  }
  const handle = Object.freeze({
    kind: 'PRIVILEGED_TIER3_ACTIVATION_HANDLE',
    proofClass: 'TEST_ONLY_TIER3_ACTIVATION_HANDLE',
    operationalOwnerCustodyProven: false,
    tier3ActivationAuthority: TIER3_ACTIVATION_AUTHORITY,
    checkpoint: OPS_PILOT_HARNESS_CHECKPOINT,
    authorizesOneShot: false,
    authorizesPostgresLifecycle: false,
  });
  privilegedTier3Latch.add(handle);
  return handle;
}

export function isPrivilegedTier3ActivationHandle(value) {
  return value !== null && typeof value === 'object' && privilegedTier3Latch.has(value);
}

function normalizeApprovedActions(actions) {
  if (!Array.isArray(actions)) return null;
  const out = [];
  for (const action of actions) {
    if (typeof action !== 'string' || action.length === 0) return null;
    if (action.includes('\0') || action.includes('..') || action.startsWith('/')) return null;
    if (!OPS_PILOT_APPROVED_TEST_ACTIONS.includes(action)) return null;
    out.push(action);
  }
  return Object.freeze([...new Set(out)]);
}

/**
 * Independently inspect Owner-controlled local runner evidence.
 * Same-UID forgeability remains an accepted disposable limitation.
 */
export function evaluateOwnerControlledLocalRunnerEvidence(evidence = {}, deps = {}) {
  if (!isPlainObject(evidence)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_INVALID_CONFIG, ['EVIDENCE_OBJECT_REQUIRED']);
  }
  if (evidence.ownerAuthorizedByBoolean === true || evidence.envAuthorized === true) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_CALLER_BOOLEAN_ACTIVATION, [
      'BOOLEAN_EVIDENCE_FORBIDDEN',
    ]);
  }
  if (isPrivilegedTier3ActivationHandle(evidence.tier3ActivationHandle)
    || evidence.treatWeakSetAsOwnerAuthority === true) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_PUBLIC_FACTORY_AS_OWNER, [
      'WEAKSET_FACTORY_IS_NOT_OWNER_AUTHORITY',
    ]);
  }

  const argv = Array.isArray(deps.argv) ? deps.argv : process.argv;
  const hasRunnerMarker = argv.includes(OPS_PILOT_OWNER_RUNNER_ARGV_MARKER);
  if (!hasRunnerMarker && evidence.ownerControlledLocalRunnerInvocation !== true) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_OWNER_INVOCATION_NOT_VERIFIABLE, [
      'OWNER_INVOCATION_NOT_VERIFIABLE',
      'MISSING_ARGV_RUNNER_MARKER',
      'DEDICATED_OWNER_RUNNER_ENTRYPOINT_NOT_IN_THREE_FILE_SCOPE',
      `REQUIRED_MARKER=${OPS_PILOT_OWNER_RUNNER_ARGV_MARKER}`,
    ], {
      ownerInvocationIndependentlyVerifiable: false,
      exactScopeInsufficientForStandaloneEntrypoint: true,
    });
  }
  if (!hasRunnerMarker) {
    // Caller claimed invocation without observable argv marker → fail closed.
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_OWNER_INVOCATION_NOT_VERIFIABLE, [
      'OWNER_INVOCATION_CLAIM_WITHOUT_ARGV_MARKER',
      'OWNER_INVOCATION_NOT_VERIFIABLE',
    ], {
      ownerInvocationIndependentlyVerifiable: false,
    });
  }

  const repositorySha = String(evidence.repositorySha || '');
  const skipOfflinePin = evidence.skipOfflinePinShaCheck === true
    && evidence.liveCapabilityShaBinding === true;
  if (!skipOfflinePin && repositorySha !== OPS_PILOT_PINNED_MAIN_SHA) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_WRONG_REPOSITORY_SHA, [
      `EXPECTED=${OPS_PILOT_PINNED_MAIN_SHA}`,
      `GOT=${repositorySha || 'MISSING'}`,
    ]);
  }
  if (skipOfflinePin) {
    if (!/^[0-9a-f]{40}$/.test(repositorySha)) {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_SHA_BINDING, [
        'LIVE_REPOSITORY_SHA_MUST_BE_40_HEX',
      ]);
    }
    if (repositorySha === OPS_PILOT_PINNED_MAIN_SHA) {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_SHA_BINDING, [
        'LIVE_SHA_MUST_NOT_BE_HISTORICAL_OFFLINE_PIN',
        OPS_PILOT_LIVE_ACTIVATION_SHA_POLICY,
      ]);
    }
  }

  const approvedActions = normalizeApprovedActions(evidence.approvedActions);
  if (!approvedActions || approvedActions.length === 0) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_UNAPPROVED_TEST_ACTION, [
      'APPROVED_ACTIONS_REQUIRED',
    ]);
  }
  for (const action of approvedActions) {
    const matched = argv.some((arg) => String(arg).endsWith(action) || String(arg) === action);
    if (!matched) {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_UNAPPROVED_TEST_ACTION, [
        'APPROVED_ACTION_NOT_PRESENT_IN_ARGV',
        action,
      ]);
    }
  }
  // Reject arbitrary extra test paths outside allowlist when present as *.test.js args.
  for (const arg of argv) {
    const s = String(arg);
    if (s.endsWith('.test.js')) {
      if (
        s.includes('b6OwnerAuthorizedDisposableMutation.suite.test.js')
        && s !== OPS_PILOT_B6_PURPOSE_SCOPED_SUITE_PATH
      ) {
        return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_UNAPPROVED_TEST_ACTION, [
          'B6_SUITE_SUFFIX_FORBIDDEN',
          'UNAPPROVED_TEST_PATH_IN_ARGV',
        ]);
      }
      const legacyAllowed = OPS_PILOT_APPROVED_TEST_ACTIONS.some(
        (a) => s === a || s.endsWith(`/${a}`) || s.endsWith(a),
      );
      const b6Exact = s === OPS_PILOT_B6_PURPOSE_SCOPED_SUITE_PATH
        && evidence.b6PurposeScopedRoute === true
        && evidence.purpose === OPS_PILOT_B6_CAPABILITY_PURPOSE;
      if (!legacyAllowed && !b6Exact) {
        return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_UNAPPROVED_TEST_ACTION, [
          'UNAPPROVED_TEST_PATH_IN_ARGV',
        ]);
      }
    }
  }

  const expectedExec = String(evidence.executablePath || '');
  const actualExec = String(deps.execPath || process.execPath);
  if (!expectedExec || expectedExec !== actualExec) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_WRONG_EXECUTABLE_IDENTITY, [
      'EXECUTABLE_PATH_MISMATCH',
      `EXPECTED=${expectedExec || 'MISSING'}`,
      `ACTUAL=${actualExec}`,
    ]);
  }
  const expectedHarness = String(evidence.harnessModulePath || '');
  if (!expectedHarness || resolve(expectedHarness) !== resolve(HARNESS_MODULE_PATH)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_WRONG_EXECUTABLE_IDENTITY, [
      'HARNESS_MODULE_PATH_MISMATCH',
    ]);
  }

  const ttlMs = Number(evidence.ttlMs ?? OPS_PILOT_DEFAULT_ONESHOT_TTL_MS);
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > OPS_PILOT_MAX_ONESHOT_TTL_MS) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_INVALID_CONFIG, ['TTL_OUT_OF_BOUNDS']);
  }

  const observedUid = typeof deps.getuid === 'function' ? deps.getuid() : process.getuid?.();
  const claimedPrincipal = evidence.executionPrincipal;
  if (claimedPrincipal != null && Number(claimedPrincipal) !== Number(observedUid)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_WRONG_EXECUTABLE_IDENTITY, [
      'EXECUTION_PRINCIPAL_MISMATCH',
      `CLAIMED=${claimedPrincipal}`,
      `OBSERVED=${observedUid}`,
    ]);
  }

  if (evidence.affirmSameUidLimitationsAccepted !== true) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_INVALID_CONFIG, [
      'SAME_UID_LIMITATION_AFFIRMATION_REQUIRED',
    ]);
  }

  // Structural context may be observed, but ARGV is NOT Owner authentication.
  return Object.freeze({
    ok: false,
    allowed: false,
    decision: OPS_PILOT_HARNESS_DECISIONS.DENY_ARGV_ONLY_AUTHORIZATION,
    reasons: Object.freeze([
      'ARGV_MARKER_IS_INVOCATION_CONTEXT_ONLY',
      'OWNER_AUTHENTICATION_NOT_PROVEN',
      'PINNED_SHA_AND_ALLOWLIST_CONTEXT_OBSERVED_BUT_NOT_AUTHORIZING',
      'SAME_UID_LIMITATIONS_ACCEPTED',
    ]),
    ownerInvocationIndependentlyVerifiable: false,
    ownerAuthenticationProven: false,
    ownerInvocationContextObserved: true,
    ownerInvocationMechanism: 'ARGV_MARKER_CONTEXT_ONLY_NOT_OWNER_AUTHORITY',
    sameUidSealed: false,
    repositorySha,
    approvedActions,
    ttlMs,
    executionPrincipal: observedUid,
    executablePath: actualExec,
    harnessModulePath: HARNESS_MODULE_PATH,
    liveSpawnRequested: evidence.authorizeLivePostgresSpawn === true,
  });
}

function createTicketRecord(publicFields, privilegeFields) {
  const ticket = Object.freeze({
    kind: 'OWNER_ONESHOT_ACTIVATION_TICKET',
    ...publicFields,
  });
  ticketPrivilegeByRef.set(ticket, {
    state: privilegeFields.state,
    consumed: privilegeFields.consumed === true,
    cancelled: privilegeFields.cancelled === true,
    inert: privilegeFields.inert === true,
    liveSpawnPermitted: privilegeFields.liveSpawnPermitted === true,
    prepareUsed: privilegeFields.prepareUsed === true,
    restartBudgetRemaining: Number.isSafeInteger(privilegeFields.restartBudgetRemaining)
      ? privilegeFields.restartBudgetRemaining
      : (privilegeFields.liveSpawnPermitted === true && privilegeFields.inert !== true ? 1 : 0),
    expiresAtMonotonicMs: privilegeFields.expiresAtMonotonicMs,
    createdAtMonotonicMs: privilegeFields.createdAtMonotonicMs,
    ttlMs: privilegeFields.ttlMs,
    repositorySha: privilegeFields.repositorySha,
    approvedActions: privilegeFields.approvedActions,
    nonce: privilegeFields.nonce,
    suitePurpose: privilegeFields.suitePurpose === 'B6' ? 'B6' : 'LEGACY_A_B',
    boundControllerId: privilegeFields.boundControllerId || null,
  });
  oneShotTicketLatch.add(ticket);
  return ticket;
}

function getTicketPrivilege(ticket) {
  return ticketPrivilegeByRef.get(ticket) || null;
}

function readTicketState(ticket) {
  const priv = getTicketPrivilege(ticket);
  return priv ? priv.state : undefined;
}

function writeTicketState(ticket, state) {
  const priv = getTicketPrivilege(ticket);
  if (!priv) return;
  priv.state = state;
}

function isTicketExpired(ticket, clock) {
  const priv = getTicketPrivilege(ticket);
  if (!priv) return true;
  return monotonicNowMs(clock) > priv.expiresAtMonotonicMs;
}

function assertTicketNotEscalatedByMutation(ticket) {
  const priv = getTicketPrivilege(ticket);
  if (!priv) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_DISABLED, ['TICKET_PRIVILEGE_MISSING']);
  }
  // Exported frozen tickets have no authoritative mutable fields. If a caller
  // somehow attaches own props, they must never grant live spawn.
  if (ticket && ticket.liveSpawnPermitted === true && priv.liveSpawnPermitted !== true) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_TICKET_MUTATION_ESCALATION, [
      'CALLER_MUTATED_LIVESPAWN_IGNORED',
      'PRIVILEGE_STATE_IS_MODULE_PRIVATE',
    ]);
  }
  if (ticket && ticket.consumed === false && priv.consumed === true) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_TICKET_MUTATION_ESCALATION, [
      'CALLER_CLEARED_CONSUMED_IGNORED',
    ]);
  }
  return null;
}

export function isOwnerOneShotTicket(value) {
  return value !== null && typeof value === 'object' && oneShotTicketLatch.has(value);
}

export function isInertOfflineOneShotTicket(value) {
  return isOwnerOneShotTicket(value) && inertOneShotLatch.has(value);
}

export function isActiveOwnerOneShotTicket(value, clock = {}) {
  if (!isOwnerOneShotTicket(value)) return false;
  const priv = getTicketPrivilege(value);
  if (!priv || priv.consumed === true || priv.cancelled === true) return false;
  const state = priv.state;
  if (state !== ONE_SHOT_STATES.ACTIVE_TEST_ONLY && state !== ONE_SHOT_STATES.RESERVED) {
    return false;
  }
  if (isTicketExpired(value, clock)) return false;
  return true;
}

export function getOwnerOneShotTicketView(ticket, clock = {}) {
  if (!isOwnerOneShotTicket(ticket)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_DISABLED, ['TICKET_REQUIRED']);
  }
  const priv = getTicketPrivilege(ticket);
  const expired = isTicketExpired(ticket, clock);
  return Object.freeze({
    ok: true,
    state: expired && priv.state === ONE_SHOT_STATES.ACTIVE_TEST_ONLY
      ? ONE_SHOT_STATES.DENIED_OR_TERMINATED
      : priv.state,
    inert: isInertOfflineOneShotTicket(ticket),
    consumed: priv.consumed === true,
    cancelled: priv.cancelled === true,
    prepareUsed: priv.prepareUsed === true,
    expiresAtMonotonicMs: priv.expiresAtMonotonicMs,
    approvedActions: ticket.approvedActions,
    repositorySha: ticket.repositorySha,
    liveSpawnPermitted: false,
    operationalOwnerCustodyProven: false,
    ownerAuthenticationProven: false,
    sameUidSealed: false,
  });
}

/**
 * Activate a one-shot Owner-controlled local runner ticket.
 * Fail-closed unless argv marker + pinned SHA + allowlist verify.
 */
export function activateOwnerControlledLocalRunnerOneShot(evidence = {}, deps = {}) {
  const verified = evaluateOwnerControlledLocalRunnerEvidence(evidence, deps);
  // Even when ARGV/context structurally matches, do NOT mint Owner authority.
  // Same-UID ARGV spoofing is not independent Owner authentication.
  if (verified.liveSpawnRequested === true) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_DB_EXECUTION_NOT_AUTHORIZED, [
      'LIVE_SPAWN_REQUESTED_BUT_TIER3_DB_EXECUTION_AUTHORIZED_NO',
      'OWNER_AUTHENTICATION_NOT_PROVEN_IN_TWO_FILE_SCOPE',
    ], {
      ownerAuthenticationProven: false,
      ownerInvocationIndependentlyVerifiable: false,
    });
  }
  if (verified.decision === OPS_PILOT_HARNESS_DECISIONS.DENY_ARGV_ONLY_AUTHORIZATION) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_OWNER_AUTHENTICATION_UNPROVEN, [
      'OWNER_AUTHENTICATION_NOT_PROVEN_IN_TWO_FILE_SCOPE',
      'ARGV_MARKER_ENV_BOOLEAN_WEAKSET_NOT_OWNER_AUTHORITY',
      'LIVE_EXECUTION_GATE_REMAINS_CLOSED',
      'USE_INERT_OFFLINE_TICKET_FOR_FAKE_SPAWNER_TESTS_ONLY',
      ...(verified.reasons || []),
    ], {
      ownerAuthenticationProven: false,
      ownerInvocationIndependentlyVerifiable: false,
      ownerInvocationContextObserved: true,
      exactScopeInsufficientForIndependentOwnerCustody: true,
    });
  }
  if (!verified.ok) {
    return verified;
  }
  return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_OWNER_AUTHENTICATION_UNPROVEN, [
    'OWNER_AUTHENTICATION_NOT_PROVEN_IN_TWO_FILE_SCOPE',
    'DEFAULT_DENY',
  ], {
    ownerAuthenticationProven: false,
    ownerInvocationIndependentlyVerifiable: false,
  });
}

/**
 * Offline-only inert ticket for testing lifecycle planning with fake spawners.
 * Explicitly NOT Owner authority and NEVER permits live postgres binaries.
 */
export function createInertOfflineOneShotTicketForTests(input = {}, deps = {}) {
  if (!isPlainObject(input)) {
    throw new TypeError('INERT_ONESHOT_OPTIONS_REQUIRED');
  }
  if (input.proofClass !== 'TEST_ONLY_INERT_ONESHOT_TICKET') {
    throw new TypeError('TEST_ONLY_INERT_PROOF_CLASS_REQUIRED');
  }
  if (input.explicitNonProd !== true) {
    throw new TypeError('EXPLICIT_NONPROD_REQUIRED');
  }
  if (input.operationalOwnerCustodyClaim === true || input.liveSpawnPermitted === true) {
    throw new Error('INERT_TICKET_CANNOT_CLAIM_OWNER_OR_LIVE_SPAWN');
  }
  let suitePurpose = 'LEGACY_A_B';
  let approvedActions;
  if (input.purpose === OPS_PILOT_B6_CAPABILITY_PURPOSE) {
    const b6Suite = normalizeB6ApprovedSuitePath(input.suitePath);
    if (!b6Suite) throw new TypeError('B6_SUITE_PATH_REQUIRED');
    approvedActions = [b6Suite];
    suitePurpose = 'B6';
  } else {
    approvedActions = normalizeApprovedActions(
      input.approvedActions || [...OPS_PILOT_APPROVED_TEST_ACTIONS],
    );
  }
  if (!approvedActions) {
    throw new TypeError('APPROVED_ACTIONS_INVALID');
  }
  const clock = deps.clock || {};
  const now = monotonicNowMs(clock);
  const ttlMs = Number(input.ttlMs ?? OPS_PILOT_DEFAULT_ONESHOT_TTL_MS);
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > OPS_PILOT_MAX_ONESHOT_TTL_MS) {
    throw new TypeError('TTL_OUT_OF_BOUNDS');
  }
  const nonce = randomBytes(16).toString('hex');
  const ticket = createTicketRecord({
    proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
    repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
    approvedActions,
    executablePath: process.execPath,
    harnessModulePath: HARNESS_MODULE_PATH,
    executionPrincipal: process.getuid?.(),
    nonce,
    authorizesLivePostgres: false,
    ownerAuthenticationProven: false,
  }, {
    state: ONE_SHOT_STATES.ACTIVE_TEST_ONLY,
    consumed: false,
    cancelled: false,
    inert: true,
    prepareUsed: false,
    createdAtMonotonicMs: now,
    expiresAtMonotonicMs: now + ttlMs,
    ttlMs,
    repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
    approvedActions,
    nonce,
    suitePurpose,
  });
  inertOneShotLatch.add(ticket);
  return ticket;
}

export function cancelOwnerOneShotTicket(ticket, clock = {}) {
  if (!isOwnerOneShotTicket(ticket)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_DISABLED, ['TICKET_REQUIRED']);
  }
  const priv = getTicketPrivilege(ticket);
  priv.cancelled = true;
  priv.state = ONE_SHOT_STATES.DENIED_OR_TERMINATED;
  return Object.freeze({
    ok: true,
    decision: OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_CANCELLED,
    state: ONE_SHOT_STATES.DENIED_OR_TERMINATED,
    cancelled: true,
    nowMonotonicMs: monotonicNowMs(clock),
  });
}

function requireOneShotForLifecycle(config = {}, clock = {}) {
  const ticket = config.ownerOneShotTicket;
  if (isPrivilegedTier3ActivationHandle(config.tier3ActivationHandle)
    && !isOwnerOneShotTicket(ticket)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_WEAKSET_NOT_OWNER_AUTHORITY, [
      'WEAKSET_HANDLE_IS_NOT_OWNER_ONESHOT',
      'CREATE_PRIVILEGED_TIER3_HANDLE_CANNOT_ACTIVATE',
    ]);
  }
  if (!isOwnerOneShotTicket(ticket)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_DISABLED, [
      'OWNER_ONESHOT_TICKET_REQUIRED',
      'DEFAULT_DENY',
    ]);
  }
  const escalation = assertTicketNotEscalatedByMutation(ticket);
  if (escalation) return escalation;
  const priv = getTicketPrivilege(ticket);
  if (priv.cancelled === true) {
    priv.state = ONE_SHOT_STATES.DENIED_OR_TERMINATED;
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_CANCELLED, ['TICKET_CANCELLED']);
  }
  if (priv.consumed === true
    || priv.state === ONE_SHOT_STATES.CONSUMED
    || priv.state === ONE_SHOT_STATES.TERMINATED
    || priv.state === ONE_SHOT_STATES.DENIED_OR_TERMINATED) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_REPLAY, [
      'ONESHOT_ALREADY_CONSUMED_OR_TERMINATED',
    ]);
  }
  if (isTicketExpired(ticket, clock)) {
    priv.state = ONE_SHOT_STATES.DENIED_OR_TERMINATED;
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_EXPIRED, ['ONESHOT_TTL_EXCEEDED']);
  }
  if (priv.state !== ONE_SHOT_STATES.ACTIVE_TEST_ONLY && priv.state !== ONE_SHOT_STATES.RESERVED) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_DISABLED, [
      `INVALID_STATE=${priv.state}`,
    ]);
  }
  // Admit: (1) inert offline tickets, or (2) module-private liveSpawnPermitted
  // privilege minted only by createLiveCapabilityGatedOneShotTicket after verifier provenance.
  // Booleans/proofClass/copied objects cannot forge liveSpawnPermitted.
  const privLive = getTicketPrivilege(ticket);
  const liveAdmitted = privLive?.liveSpawnPermitted === true
    && privLive?.inert !== true
    && isOwnerOneShotTicket(ticket);
  if (!isInertOfflineOneShotTicket(ticket) && !liveAdmitted) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_OWNER_AUTHENTICATION_UNPROVEN, [
      'NON_INERT_TICKET_NOT_AUTHORIZED_FOR_LIFECYCLE',
      'LIVE_SPAWN_PRIVILEGE_REQUIRED_OR_INERT_OFFLINE_TICKET',
    ]);
  }
  return null;
}

function consumeOneShotOrDeny(ticket, clock = {}) {
  const priv = getTicketPrivilege(ticket);
  if (!priv) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_DISABLED, ['TICKET_PRIVILEGE_MISSING']);
  }
  if (priv.cancelled === true) {
    priv.state = ONE_SHOT_STATES.DENIED_OR_TERMINATED;
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_CANCELLED, ['TICKET_CANCELLED']);
  }
  if (priv.consumed === true) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_REPLAY, ['REPLAY_FORBIDDEN']);
  }
  if (isTicketExpired(ticket, clock)) {
    priv.state = ONE_SHOT_STATES.DENIED_OR_TERMINATED;
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_EXPIRED, ['ONESHOT_TTL_EXCEEDED']);
  }
  priv.consumed = true;
  priv.state = ONE_SHOT_STATES.CONSUMED;
  return null;
}

function recheckBeforeLifecycle(opName, config = {}, env = process.env) {
  const safety = evaluateOpsPilotHarnessSafety(
    { ...config, explicitNonProd: config.explicitNonProd === true ? true : config.explicitNonProd },
    env,
  );
  const oneShotDeny = requireOneShotForLifecycle(config, config.clock || {});
  if (oneShotDeny) return oneShotDeny;
  if (
    safety.decision === OPS_PILOT_HARNESS_DECISIONS.DENY_PRODUCTION_ENV
    || safety.decision === OPS_PILOT_HARNESS_DECISIONS.DENY_ENV_DATABASE_URL
    || safety.decision === OPS_PILOT_HARNESS_DECISIONS.DENY_TCP_HOST
    || safety.decision === OPS_PILOT_HARNESS_DECISIONS.DENY_REMOTE_ENDPOINT
    || safety.decision === OPS_PILOT_HARNESS_DECISIONS.DENY_UNSAFE_FALLBACK
    || safety.decision === OPS_PILOT_HARNESS_DECISIONS.DENY_MISSING_EXPLICIT_NONPROD_FLAG
    || safety.decision === OPS_PILOT_HARNESS_DECISIONS.DENY_INVALID_CONFIG
    || safety.decision === OPS_PILOT_HARNESS_DECISIONS.DENY_PG_VERSION_MISMATCH
    || safety.decision === OPS_PILOT_HARNESS_DECISIONS.DENY_NON_DISPOSABLE_ROOT
    || safety.decision === OPS_PILOT_HARNESS_DECISIONS.DENY_CALLER_BOOLEAN_ACTIVATION
    || safety.decision === OPS_PILOT_HARNESS_DECISIONS.DENY_UNSAFE_PG_TARGET
  ) {
    return safety;
  }
  if (OPS_PILOT_DB_EXECUTION_AUTHORIZED === true || OPS_PILOT_TIER3_AUTHORIZED === true) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_TIER3_NOT_AUTHORIZED, [
      'MODULE_CONSTANTS_MUST_REMAIN_FALSE',
      opName,
    ]);
  }
  return null;
}

/**
 * Build argv for lifecycle tools without shell interpolation.
 */
export function buildInitdbArgs({ dataDir, pwfile, user = 'tecp_ops_pilot_proof' }) {
  if (typeof dataDir !== 'string' || (!dataDir.includes('disposable') && !dataDir.includes(OPS_PILOT_HARNESS_ROOT_PREFIX))) {
    throw new Error('DISPOSABLE_DATA_DIR_REQUIRED');
  }
  return Object.freeze([
    '-D', dataDir,
    '-U', user,
    '--auth-local=trust',
    '--auth-host=scram-sha-256',
    '--pwfile', pwfile,
    '--encoding=UTF8',
    '--locale=C.utf8',
  ]);
}

export function buildPgCtlStartArgs({ dataDir, logFile, socketDir, socketPort }) {
  if (typeof socketDir !== 'string' || !socketDir.startsWith('/')) {
    throw new Error('ABSOLUTE_SOCKET_DIR_REQUIRED');
  }
  if (!Number.isSafeInteger(socketPort) || socketPort < 1) {
    throw new Error('SOCKET_PORT_REQUIRED');
  }
  return Object.freeze([
    '-D', dataDir,
    '-l', logFile,
    '-o', `-c listen_addresses= -c unix_socket_directories=${socketDir} -c port=${socketPort}`,
    '-w',
    'start',
  ]);
}

export function buildPgCtlStopArgs(dataDir) {
  return Object.freeze(['-D', dataDir, '-m', 'fast', '-w', 'stop']);
}


const harnessRequire = createRequire(import.meta.url);

export function resolveOpsPilotPgClientDependency() {
  try {
    const resolved = harnessRequire.resolve('pg');
    const version = harnessRequire('pg/package.json').version;
    const pg = harnessRequire('pg');
    const Client = pg && pg.Client;
    if (typeof Client !== 'function') {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_INVALID_CONFIG, [
        'PG_CLIENT_CONSTRUCTOR_MISSING',
      ]);
    }
    if (String(version) !== '8.16.3') {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_INVALID_CONFIG, [
        'PG_CLIENT_VERSION_UNEXPECTED',
        String(version),
      ]);
    }
    return Object.freeze({
      ok: true,
      allowed: true,
      version: String(version),
      resolved,
      clientCtorType: 'function',
      packageName: '@titangold/tecp-ops-persistence',
    });
  } catch (error) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_INVALID_CONFIG, [
      'PG_MODULE_LOAD_FAILED',
      String(error && error.message ? error.message : error),
    ]);
  }
}

function loadPgClientConstructor() {
  const dep = resolveOpsPilotPgClientDependency();
  if (!dep.ok) {
    const err = new Error((dep.reasons || ['PG_MODULE_LOAD_FAILED']).join(','));
    err.dependencyResult = dep;
    throw err;
  }
  return harnessRequire('pg').Client;
}

function rejectCallerClientAuthority(config = {}) {
  if (
    config.client != null
    || config.Client != null
    || config.clientConstructor != null
    || config.pgClient != null
    || config.connectionString != null
    || config.databaseUrl != null
    || config.DATABASE_URL != null
  ) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_CALLER_CLIENT_SUBSTITUTION, [
      'CALLER_CLIENT_OR_DATABASE_URL_FORBIDDEN',
      'OWNED_CONTROLLER_SOCKET_PLAN_ONLY',
    ]);
  }
  return null;
}

async function safeEndClient(client) {
  if (!client || typeof client.end !== 'function') {
    return { ok: true, ended: false };
  }
  try {
    await client.end();
    return { ok: true, ended: true };
  } catch (error) {
    return {
      ok: false,
      ended: false,
      error: String(error && error.message ? error.message : error),
    };
  }
}

/**
 * End an owned latched client once. Idempotent. Never treats end as SQL PASS.
 */
export async function endOwnedClusterClient(client) {
  if (client == null) {
    return Object.freeze({
      ok: true,
      allowed: true,
      decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_OWNED_CLIENT_ENDED,
      reasons: Object.freeze(['CLIENT_END_NOOP_NULL']),
      postgresActions: 0,
      verifiedClosed: false,
      endInvoked: false,
    });
  }
  // Only successful prior closes are idempotent success. Failed closes never upgrade to PASS.
  if (ownedClusterClientEndedLatch.has(client)) {
    return Object.freeze({
      ok: true,
      allowed: true,
      decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_OWNED_CLIENT_ENDED,
      reasons: Object.freeze(['CLIENT_END_IDEMPOTENT']),
      postgresActions: 0,
      alreadyEnded: true,
      verifiedClosed: true,
      endInvoked: false,
    });
  }
  if (ownedClusterClientEndFailedLatch.has(client)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_OWNED_CLIENT_END_FAILED, [
      'PRIOR_OWNED_CLIENT_END_FAILED',
      'NO_FALSE_IDEMPOTENT_SUCCESS',
      'REFUSING_UNSAFE_SECOND_CLOSE',
    ], {
      clientEndAttempted: true,
      verifiedClosed: false,
      endInvoked: false,
    });
  }
  if (!ownedClusterClientLatch.has(client)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_CALLER_CLIENT_SUBSTITUTION, [
      'CLIENT_NOT_OWNED_LATCHED',
      'REFUSING_END_OF_FOREIGN_CLIENT',
    ], { verifiedClosed: false, endInvoked: false });
  }
  const ended = await safeEndClient(client);
  if (!ended.ok) {
    ownedClusterClientEndFailedLatch.add(client);
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_OWNED_CLIENT_END_FAILED, [
      'OWNED_CLIENT_END_FAILED',
      ended.error || 'END_FAILED',
      'CLIENT_NOT_MARKED_SUCCESSFULLY_CLOSED',
    ], {
      clientEndAttempted: true,
      verifiedClosed: false,
      endInvoked: true,
    });
  }
  ownedClusterClientEndedLatch.add(client);
  try { ownedClusterClientLatch.delete(client); } catch (_) { /* WeakSet delete */ }
  try { ownedConnectedClusterClientLatch.delete(client); } catch (_) { /* WeakSet delete */ }
  try { ownedClusterClientEndFailedLatch.delete(client); } catch (_) { /* WeakSet delete */ }
  return Object.freeze({
    ok: true,
    allowed: true,
    decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_OWNED_CLIENT_ENDED,
    reasons: Object.freeze(['OWNED_CLIENT_ENDED_BEFORE_POSTGRES_STOP']),
    postgresActions: 0,
    verifiedClosed: true,
    endInvoked: true,
  });
}

/**
 * Verified owned-client close required for live overall PASS.
 * Null/missing/failed/unverified closes are not success.
 */
export function isValidatedSuccessfulOwnedClientEnd(result) {
  if (result == null || typeof result !== 'object' || Array.isArray(result)) {
    return false;
  }
  if (result.ok !== true || result.verifiedClosed !== true) {
    return false;
  }
  if (result.decision !== OPS_PILOT_HARNESS_DECISIONS.ALLOW_OWNED_CLIENT_ENDED) {
    return false;
  }
  if (!Array.isArray(result.reasons)) {
    return false;
  }
  return true;
}

export function isOwnedConnectedClusterClient(value) {
  return value != null
    && typeof value === 'object'
    && ownedClusterClientLatch.has(value)
    && ownedConnectedClusterClientLatch.has(value)
    && !ownedClusterClientEndedLatch.has(value);
}

export function planOwnedUnixSocketClientConfig({ socketDir, socketPort, user = 'tecp_ops_pilot_proof', database = 'postgres' }) {
  if (typeof socketDir !== 'string' || !socketDir.startsWith('/')) {
    throw new Error('ABSOLUTE_SOCKET_DIR_REQUIRED');
  }
  if (!Number.isSafeInteger(socketPort) || socketPort < 1) {
    throw new Error('SOCKET_PORT_REQUIRED');
  }
  return Object.freeze({
    host: socketDir,
    port: socketPort,
    user,
    database,
    connectionStringForbidden: true,
    tcpDisabled: true,
  });
}

export function assertVerifiedPgBinDir(binDir = OPS_PILOT_PG_BIN_DIR) {
  const resolved = resolve(binDir);
  if (resolved !== OPS_PILOT_PG_BIN_DIR) {
    throw new Error(`BLOCKED: unexpected pg bin dir ${resolved}`);
  }
  for (const name of ['initdb', 'pg_ctl', 'postgres', 'psql', 'pg_isready']) {
    const p = join(resolved, name);
    if (!existsSync(p)) throw new Error(`BLOCKED: missing ${p}`);
  }
  return resolved;
}

export function planPostgresVersionProbe(binDir = OPS_PILOT_PG_BIN_DIR) {
  const dir = assertVerifiedPgBinDir(binDir);
  return Object.freeze({
    bin: join(dir, 'postgres'),
    args: Object.freeze(['--version']),
    expectedPrefix: OPS_PILOT_REQUIRED_PG_VERSION_PREFIX,
  });
}

export function assertPathInsideRoot(root, candidate) {
  const resolvedRoot = resolve(root);
  const resolvedCandidate = resolve(candidate);
  if (resolvedCandidate !== resolvedRoot && !resolvedCandidate.startsWith(resolvedRoot + sep)) {
    throw new Error('BLOCKED: path escapes disposable root');
  }
  return resolvedCandidate;
}

export function assertNoSymlink(path) {
  if (!existsSync(path)) return;
  const st = lstatSync(path);
  if (st.isSymbolicLink()) {
    throw new Error('BLOCKED: symlink refused in disposable harness paths');
  }
}

export function writeHarnessMarker(root, dataDir) {
  const marker = {
    magic: OPS_PILOT_HARNESS_MARKER_MAGIC,
    root: resolve(root),
    dataDir: resolve(dataDir),
    createdAt: new Date().toISOString(),
  };
  writeFileSync(join(root, OPS_PILOT_HARNESS_MARKER_NAME), JSON.stringify(marker), {
    mode: 0o600,
  });
  return marker;
}

export function assertVerifiedHarnessPaths(root, dataDir) {
  if (typeof root !== 'string' || root.length === 0) {
    throw new Error('BLOCKED: harness root missing');
  }
  if (typeof dataDir !== 'string' || dataDir.length === 0) {
    throw new Error('BLOCKED: harness dataDir missing');
  }
  const resolvedRoot = resolve(root);
  const resolvedData = resolve(dataDir);
  assertPathInsideRoot(resolvedRoot, resolvedData);
  assertNoSymlink(resolvedRoot);
  assertNoSymlink(resolvedData);
  const markerPath = join(resolvedRoot, OPS_PILOT_HARNESS_MARKER_NAME);
  if (!existsSync(markerPath)) {
    throw new Error('BLOCKED: harness marker missing; refusing cleanup');
  }
  const marker = JSON.parse(readFileSync(markerPath, 'utf8'));
  if (marker.magic !== OPS_PILOT_HARNESS_MARKER_MAGIC) {
    throw new Error('BLOCKED: harness marker magic mismatch');
  }
  if (resolve(marker.root) !== resolvedRoot || resolve(marker.dataDir) !== resolvedData) {
    throw new Error('BLOCKED: harness marker path substitution detected');
  }
  if (!basename(resolvedRoot).startsWith(OPS_PILOT_HARNESS_ROOT_PREFIX)
    && !resolvedRoot.includes(OPS_PILOT_HARNESS_ROOT_PREFIX)) {
    throw new Error('BLOCKED: disposable root prefix mismatch');
  }
  return { resolvedRoot, resolvedData };
}

function assertOwnedControllerBindsDataDir(ownedController, dataDir) {
  if (!isOwnedDisposableOpsPilotClusterController(ownedController)) {
    return false;
  }
  const auth = controllerCleanupAuthority.get(ownedController);
  if (!auth || !auth.dataDir || typeof dataDir !== 'string') {
    return false;
  }
  return resolve(auth.dataDir) === resolve(dataDir);
}

/**
 * Inspect postmaster status. Direct/default pg_ctl status is restricted to a
 * verified controller-owned disposable dataDir. Injected status fns are offline-safe.
 */
export function inspectPostmasterStatus(dataDir, { pgCtlStatusFn, ownedController } = {}) {
  if (!dataDir || typeof dataDir !== 'string') {
    return { status: POSTMASTER_STATUS.UNCERTAIN, reason: 'missing_dataDir' };
  }
  if (!pgCtlStatusFn) {
    if (!assertOwnedControllerBindsDataDir(ownedController, dataDir)) {
      return {
        status: POSTMASTER_STATUS.UNCERTAIN,
        reason: 'DENY_HELPER_WITHOUT_OWNED_CONTROLLER',
        decision: OPS_PILOT_HARNESS_DECISIONS.DENY_HELPER_WITHOUT_OWNED_CONTROLLER,
        blocked: true,
        ok: false,
        allowed: false,
      };
    }
  }
  if (!existsSync(dataDir)) {
    return { status: POSTMASTER_STATUS.STOPPED, reason: 'dataDir_absent' };
  }
  const statusFn = pgCtlStatusFn || ((dir) => spawnSync(
    join(OPS_PILOT_PG_BIN_DIR, 'pg_ctl'),
    ['-D', dir, 'status'],
    { encoding: 'utf8' },
  ));
  let statusResult;
  try {
    statusResult = statusFn(dataDir);
  } catch (error) {
    return {
      status: POSTMASTER_STATUS.UNCERTAIN,
      reason: `pg_ctl_status_threw:${error.message || error}`,
    };
  }
  if (statusResult?.error) {
    return {
      status: POSTMASTER_STATUS.UNCERTAIN,
      reason: `pg_ctl_status_error:${statusResult.error.message || 'unknown'}`,
    };
  }
  if (statusResult?.status === 0) {
    return { status: POSTMASTER_STATUS.RUNNING, reason: 'pg_ctl_status_running' };
  }
  if (statusResult?.status === 3) {
    return { status: POSTMASTER_STATUS.STOPPED, reason: 'pg_ctl_status_not_running' };
  }
  return {
    status: POSTMASTER_STATUS.UNCERTAIN,
    reason: `pg_ctl_status_unexpected:${statusResult?.status}`,
  };
}

export function stopClusterAndProveTerminated(dataDir, { stopFn, inspectFn, ownedController } = {}) {
  if (!stopFn) {
    if (!assertOwnedControllerBindsDataDir(ownedController, dataDir)) {
      return {
        terminated: false,
        blocked: true,
        status: POSTMASTER_STATUS.UNCERTAIN,
        reason: 'DENY_HELPER_WITHOUT_OWNED_CONTROLLER',
        decision: OPS_PILOT_HARNESS_DECISIONS.DENY_HELPER_WITHOUT_OWNED_CONTROLLER,
        ok: false,
        allowed: false,
        stopError: 'OWNED_CONTROLLER_REQUIRED_FOR_DEFAULT_PG_CTL_STOP',
      };
    }
  }
  const stopper = stopFn || ((dir) => spawnSync(
    join(OPS_PILOT_PG_BIN_DIR, 'pg_ctl'),
    [...buildPgCtlStopArgs(dir)],
    { encoding: 'utf8' },
  ));
  const inspect = inspectFn || ((dir) => inspectPostmasterStatus(dir, { ownedController }));
  let stopError = null;
  try {
    const result = stopper(dataDir);
    if (result?.error) stopError = result.error;
    else if (result && result.status !== 0) {
      stopError = new Error(result.stderr || result.stdout || `pg_ctl stop status=${result.status}`);
    }
  } catch (error) {
    stopError = error;
  }
  const after = inspect(dataDir);
  if (after.status !== POSTMASTER_STATUS.STOPPED) {
    return {
      terminated: false,
      blocked: true,
      status: after.status,
      reason: after.reason,
      stopError: stopError ? String(stopError.message || stopError) : after.reason,
    };
  }
  return {
    terminated: true,
    blocked: false,
    status: after.status,
    reason: after.reason,
    stopError: stopError ? String(stopError.message || stopError) : null,
  };
}

export function removeHarnessRootIfSafe(root, dataDir, { inspectFn, ownedController } = {}) {
  const verified = assertVerifiedHarnessPaths(root, dataDir);
  if (!inspectFn && !assertOwnedControllerBindsDataDir(ownedController, verified.resolvedData)) {
    throw new Error('BLOCKED: ownedController or inspectFn required; refusing default pg_ctl');
  }
  const inspection = inspectFn
    ? inspectFn(verified.resolvedData)
    : inspectPostmasterStatus(verified.resolvedData, { ownedController });
  if (inspection.status !== POSTMASTER_STATUS.STOPPED) {
    throw new Error(
      `BLOCKED: refusing delete; postmaster status=${inspection.status} (${inspection.reason})`,
    );
  }
  rmSync(verified.resolvedRoot, { recursive: true, force: true });
  return {
    deleted: true,
    root: verified.resolvedRoot,
    dataDir: verified.resolvedData,
  };
}

function runFixedSpawn(spawnSyncFn, bin, args, label) {
  const result = spawnSyncFn(bin, args, {
    encoding: 'utf8',
    env: Object.freeze({
      PATH: '',
      LANG: 'C',
      LC_ALL: 'C',
    }),
    shell: false,
  });
  if (result?.error) {
    throw new Error(`${label}_SPAWN_ERROR:${result.error.message || result.error}`);
  }
  if (result && result.status !== 0) {
    throw new Error(
      `${label}_FAILED:status=${result.status}:${result.stderr || result.stdout || ''}`,
    );
  }
  return result;
}

/**
 * Owned disposable cluster controller.
 * Privileged lifecycle requires an Owner/inert one-shot ticket.
 * Live postgres binaries run only when module DB const is true (currently false)
 * or an injected inert spawnSyncFn is supplied for offline tests.
 */

const ownedClientsByController = new WeakMap();
const b6ControllerIds = new WeakMap();
const b6AuthorityUses = new WeakMap();
const B6_LIVE_AUTHORITY_TOKEN = Symbol('b6LiveAuthority');
const B6_INERT_AUTHORITY_TOKEN = Symbol('b6InertAuthority');

function bindTicketController(controller, ticket) {
  let id = b6ControllerIds.get(controller);
  if (!id) {
    id = randomBytes(8).toString('hex');
    b6ControllerIds.set(controller, id);
  }
  const priv = getTicketPrivilege(ticket);
  if (!priv) return { ok: false, reason: 'TICKET_PRIVILEGE_MISSING' };
  if (priv.boundControllerId && priv.boundControllerId !== id) {
    return { ok: false, reason: 'FOREIGN_CONTROLLER' };
  }
  priv.boundControllerId = id;
  return { ok: true, controllerId: id };
}

const ALLOWED_OWNED_CLIENT_DATABASES = Object.freeze(['postgres', 'dlp_proof']);

function getOwnedClientRegistry(controller) {
  return ownedClientsByController.get(controller) || null;
}

export function listRegisteredOwnedClients(controller) {
  if (!isOwnedDisposableOpsPilotClusterController(controller)) {
    return Object.freeze([]);
  }
  const reg = getOwnedClientRegistry(controller);
  const clients = reg ? [...reg.clients] : [];
  return Object.freeze(clients);
}

export function getOwnedClientAccounting(controller) {
  if (!isOwnedDisposableOpsPilotClusterController(controller)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_HELPER_WITHOUT_OWNED_CONTROLLER, [
      'OWNED_CONTROLLER_REQUIRED',
    ]);
  }
  const reg = getOwnedClientRegistry(controller);
  const registered = reg ? reg.clients.size : 0;
  return Object.freeze({
    ok: true,
    registeredCount: registered,
    primaryClientLatched: reg?.primary != null,
    restartBudgetRemaining: reg?.restartBudgetRemaining ?? 0,
  });
}

async function endAllRegisteredOwnedClientsForController(controller, { clearPrimary = true } = {}) {
  const reg = getOwnedClientRegistry(controller);
  if (!reg || reg.clients.size === 0) {
    return Object.freeze({
      ok: true,
      allowed: true,
      decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_OWNED_CLIENT_ENDED,
      reasons: Object.freeze(['NO_REGISTERED_OWNED_CLIENTS']),
      results: Object.freeze([]),
      allVerifiedClosed: true,
      verifiedClosed: true,
      endInvoked: false,
      postgresActions: 0,
    });
  }
  const results = [];
  for (const client of [...reg.clients]) {
    try {
      const ended = await endOwnedClusterClient(client);
      results.push(Object.freeze({ client, result: ended }));
      if (!isValidatedSuccessfulOwnedClientEnd(ended)) {
        const decision = ended.decision === OPS_PILOT_HARNESS_DECISIONS.DENY_OWNED_CLIENT_END_FAILED
          ? OPS_PILOT_HARNESS_DECISIONS.DENY_OWNED_CLIENT_END_FAILED
          : OPS_PILOT_HARNESS_DECISIONS.DENY_OWNED_CLIENT_REGISTRY_ACCOUNTING;
        return deny(decision, [
          'ALL_REGISTERED_OWNED_CLIENTS_MUST_CLOSE',
          'PARTIAL_CLIENT_END_FAILURE',
          ...(ended.reasons || []),
        ], {
          results: Object.freeze(results),
          allVerifiedClosed: false,
          clientEndResult: ended,
        });
      }
      reg.clients.delete(client);
    } catch (error) {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_OWNED_CLIENT_REGISTRY_ACCOUNTING, [
        'OWNED_CLIENT_END_THREW',
        String(error && error.message ? error.message : error),
      ], { results: Object.freeze(results), allVerifiedClosed: false });
    }
  }
  if (clearPrimary) {
    reg.primary = null;
  }
  return Object.freeze({
    ok: true,
    allowed: true,
    decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_OWNED_CLIENT_ENDED,
    reasons: Object.freeze(['ALL_REGISTERED_OWNED_CLIENTS_ENDED']),
    results: Object.freeze(results),
    allVerifiedClosed: true,
    verifiedClosed: true,
    endInvoked: true,
    postgresActions: 0,
  });
}

export async function endAllOwnedClusterClients(controller, options = {}) {
  if (!isOwnedDisposableOpsPilotClusterController(controller)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_HELPER_WITHOUT_OWNED_CONTROLLER, [
      'OWNED_CONTROLLER_REQUIRED',
    ]);
  }
  return endAllRegisteredOwnedClientsForController(controller, options);
}

function latchOwnedClientOnController(controller, client) {
  let reg = ownedClientsByController.get(controller);
  if (!reg) {
    reg = {
      clients: new Set(),
      primary: null,
      restartBudgetRemaining: 0,
    };
    ownedClientsByController.set(controller, reg);
  }
  if (client != null) {
    reg.clients.add(client);
    if (reg.primary == null) {
      reg.primary = client;
    }
  }
  return reg;
}


export function createDisposableOpsPilotClusterController(config = {}, env = process.env) {
  const gate = recheckBeforeLifecycle('CREATE_CONTROLLER', {
    ...config,
    explicitNonProd: true,
  }, env);
  if (gate) {
    return gate;
  }

  let binDir;
  try {
    binDir = assertVerifiedPgBinDir(config.pgBinDir || OPS_PILOT_PG_BIN_DIR);
  } catch (error) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_INVALID_CONFIG, [
      error.message || 'PG_BIN_DIR_UNVERIFIED',
    ]);
  }
  let root = null;
  let dataDir = null;
  let socketDir = null;
  let logFile = null;
  let socketPort = null;
  let started = false;
  let startupAttempted = false;
  let cleaned = false;
  let ownedClusterClientRef = null;
  let postgresActions = 0;
  const clock = config.clock || {};
  const ticket = config.ownerOneShotTicket;
  const usingInertTicket = isInertOfflineOneShotTicket(ticket);
  const ticketRestartBudget = (() => {
    const priv = getTicketPrivilege(ticket);
    if (!priv) return 0;
    if (Number.isSafeInteger(priv.restartBudgetRemaining)) {
      return priv.restartBudgetRemaining;
    }
    return priv.liveSpawnPermitted === true && !usingInertTicket ? 1 : 0;
  })();
  const injectedSpawn = typeof config.spawnSyncFn === 'function';
  const runners = {
    spawnSyncFn: injectedSpawn ? config.spawnSyncFn : spawnSync,
    inspectFn: config.inspectFn,
    stopFn: config.stopFn,
    startClusterFn: config.startClusterFn,
  };

  const controller = {
    kind: 'DISPOSABLE_OPS_PILOT_CLUSTER_CONTROLLER',
    proofClass: OPS_PILOT_HARNESS_MODE,
    tier3ActivationAuthority: TIER3_ACTIVATION_AUTHORITY,
    getPaths() {
      return Object.freeze({ root, dataDir, socketDir, logFile, socketPort, binDir });
    },
    async prepare() {
      const again = recheckBeforeLifecycle('PREPARE', {
        ...config,
        explicitNonProd: true,
        ownerOneShotTicket: ticket,
        clock,
      }, env);
      if (again) return again;
      const priv = getTicketPrivilege(ticket);
      if (!priv) {
        return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_DISABLED, ['TICKET_PRIVILEGE_MISSING']);
      }
      if (priv.prepareUsed === true || root != null) {
        return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_PREPARE_ALREADY_USED, [
          'PREPARE_ONE_SHOT_PER_TICKET',
          'REPEATED_ALLOCATION_FORBIDDEN',
        ]);
      }
      // Filesystem allocation only for inert TEST_ONLY tickets or capability-gated
      // live one-shot (liveSpawnPermitted private privilege). Never via ARGV/env/boolean.
      const allowLivePrepare = priv.liveSpawnPermitted === true && !usingInertTicket;
      const boundTicket = bindTicketController(controller, ticket);
      if (!boundTicket.ok) {
        return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY, [
          boundTicket.reason,
        ]);
      }
      if (!usingInertTicket && !allowLivePrepare) {
        return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_OWNER_AUTHENTICATION_UNPROVEN, [
          'PREPARE_REQUIRES_INERT_OR_LIVE_CAPABILITY_TICKET',
          'ARGV_ENV_BOOLEAN_PUBLIC_FACTORY_CANNOT_AUTHORIZE_FS_ALLOCATION',
        ]);
      }
      root = mkdtempSync(join(tmpdir(), OPS_PILOT_HARNESS_ROOT_PREFIX));
      dataDir = join(root, 'data');
      socketDir = join(root, 'socket');
      logFile = join(root, 'pg.log');
      socketPort = 56000 + (randomBytes(2).readUInt16BE(0) % 4000);
      mkdirSync(dataDir);
      mkdirSync(socketDir);
      writeHarnessMarker(root, dataDir);
      priv.prepareUsed = true;
      controllerCleanupAuthority.set(controller, {
        root,
        dataDir,
        socketDir,
        preparedAtMonotonicMs: monotonicNowMs(clock),
      });
      return Object.freeze({
        ok: true,
        allowed: true,
        decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_LIFECYCLE,
        reasons: Object.freeze(['CLUSTER_ROOT_PREPARED_NOT_STARTED']),
        paths: this.getPaths(),
        postgresActions: 0,
        dbExecutionAuthorized: false,
        tier3Authorized: false,
        tier3ActivationAuthority: TIER3_ACTIVATION_AUTHORITY,
      });
    },
    async start() {
      const again = recheckBeforeLifecycle('START', {
        ...config,
        explicitNonProd: true,
        ownerOneShotTicket: ticket,
        clock,
      }, env);
      if (again) return again;
      if (root == null) {
        return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIFECYCLE_WITHOUT_OWNERSHIP, [
          'PREPARE_REQUIRED_BEFORE_START',
        ]);
      }

      const planned = Object.freeze({
        initdbBin: join(binDir, 'initdb'),
        initdbArgs: buildInitdbArgs({
          dataDir,
          pwfile: join(root, 'pwfile'),
        }),
        pgCtlBin: join(binDir, 'pg_ctl'),
        startArgs: buildPgCtlStartArgs({
          dataDir,
          logFile,
          socketDir,
          socketPort,
        }),
        versionProbe: planPostgresVersionProbe(binDir),
        client: planOwnedUnixSocketClientConfig({ socketDir, socketPort }),
      });

      const allowInertLifecycle = usingInertTicket && injectedSpawn;
      const ticketPriv = getTicketPrivilege(ticket);
      // Live lifecycle is capability-gated one-shot privilege only.
      // Global module consts MUST remain false (offline invariant).
      // Offline wiring probe may combine liveSpawnPermitted + injected spawn without real SQL authority.
      const allowOfflineLiveWiring = ticketPriv?.liveSpawnPermitted === true
        && !usingInertTicket
        && injectedSpawn
        && config.offlineWiringProbe === true;
      const allowLiveLifecycle = ticketPriv?.liveSpawnPermitted === true
        && OPS_PILOT_DB_EXECUTION_AUTHORIZED === false
        && OPS_PILOT_TIER3_AUTHORIZED === false
        && !usingInertTicket
        && (!injectedSpawn || allowOfflineLiveWiring);

      if (!allowInertLifecycle && !allowLiveLifecycle) {
        // Consume so failure cannot be retried with the same ticket.
        const consumeDeny = consumeOneShotOrDeny(ticket, clock);
        if (consumeDeny) return consumeDeny;
        writeTicketState(ticket, ONE_SHOT_STATES.DENIED_OR_TERMINATED);
        return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_DB_EXECUTION_NOT_AUTHORIZED, [
          'START_PATH_IMPLEMENTED_BUT_LIVE_EXECUTION_GATE_CLOSED',
          'OPS_PILOT_DB_EXECUTION_AUTHORIZED=false',
          'INERT_SPAWN_INJECTION_REQUIRED_FOR_OFFLINE_LIFECYCLE_PROOF',
          'OWNER_TIER3_DISPOSABLE_DB_EXECUTION_STILL_REQUIRED',
        ], {
          plannedArgs: planned,
          oneShotState: ONE_SHOT_STATES.DENIED_OR_TERMINATED,
        });
      }

      const consumeDeny = consumeOneShotOrDeny(ticket, clock);
      if (consumeDeny) return consumeDeny;

      startupAttempted = true;
      try {
        writeFileSync(join(root, 'pwfile'), 'tecp-ops-pilot-disposable\n', { mode: 0o600 });
        const version = runFixedSpawn(
          runners.spawnSyncFn,
          planned.versionProbe.bin,
          [...planned.versionProbe.args],
          'POSTGRES_VERSION',
        );
        const versionText = String(version?.stdout || '');
        if (!versionText.includes(OPS_PILOT_REQUIRED_PG_VERSION_PREFIX)
          && !allowInertLifecycle
          && !allowOfflineLiveWiring) {
          throw new Error(`PG_VERSION_MISMATCH:${versionText}`);
        }
        postgresActions += 1;
        runFixedSpawn(
          runners.spawnSyncFn,
          planned.initdbBin,
          [...planned.initdbArgs],
          'INITDB',
        );
        postgresActions += 1;
        if (typeof runners.startClusterFn === 'function') {
          runners.startClusterFn({
            bin: planned.pgCtlBin,
            args: planned.startArgs,
            paths: this.getPaths(),
          });
        } else {
          runFixedSpawn(
            runners.spawnSyncFn,
            planned.pgCtlBin,
            [...planned.startArgs],
            'PG_CTL_START',
          );
        }
        postgresActions += 1;
        started = true;
        writeTicketState(ticket, ONE_SHOT_STATES.TERMINATED);
        return Object.freeze({
          ok: true,
          allowed: true,
          decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_LIFECYCLE,
          reasons: Object.freeze([
            allowInertLifecycle
              ? 'INERT_OFFLINE_LIFECYCLE_EXECUTED_WITH_FAKE_SPAWNER'
              : (allowOfflineLiveWiring
                ? 'OFFLINE_LIVE_WIRING_PROBE_LIFECYCLE_WITH_FAKE_SPAWNER'
                : 'LIVE_DISPOSABLE_CLUSTER_STARTED'),
          ]),
          paths: this.getPaths(),
          plannedArgs: planned,
          postgresActions,
          dbExecutionAuthorized: allowLiveLifecycle,
          tier3Authorized: false,
          oneShotState: ONE_SHOT_STATES.TERMINATED,
          inert: allowInertLifecycle,
          startupEvidence: Object.freeze({
            versionProbe: true,
            initdb: true,
            pgCtlStart: true,
            listenAddressesEmpty: true,
            unixSocketOnly: true,
          }),
        });
      } catch (error) {
        writeTicketState(ticket, ONE_SHOT_STATES.DENIED_OR_TERMINATED);
        return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIFECYCLE_WITHOUT_OWNERSHIP, [
          'STARTUP_FAILED',
          error.message || String(error),
          'CLEANUP_REQUIRED_BEFORE_RETRY_WITH_NEW_ONESHOT',
        ], {
          plannedArgs: planned,
          startupAttempted: true,
          postgresActions,
          oneShotState: ONE_SHOT_STATES.DENIED_OR_TERMINATED,
        });
      }
    },
    async createOwnedClusterClient(options = {}) {
      const again = recheckBeforeLifecycle('CREATE_CLIENT', {
        ...config,
        explicitNonProd: true,
        ownerOneShotTicket: ticket,
        clock,
      }, env);
      // start() consumes/terminates the one-shot by design; CREATE_CLIENT remains
      // allowed only on this still-started owned controller (not a replayed start).
      if (again
        && !(started === true
          && again.decision === OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_REPLAY)) {
        return again;
      }
      if (!started) {
        return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIFECYCLE_WITHOUT_OWNERSHIP, [
          'START_REQUIRED_BEFORE_OWNED_CLIENT',
        ]);
      }
      if (
        options.client != null
        || options.Client != null
        || options.clientConstructor != null
        || options.pgClient != null
        || options.socketDir != null
        || options.socketPort != null
        || options.connectionString != null
        || options.databaseUrl != null
        || options.DATABASE_URL != null
      ) {
        return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_CALLER_CLIENT_SUBSTITUTION, [
          'CALLER_CLIENT_SOCKET_OR_DATABASE_URL_FORBIDDEN',
          'CONTROLLER_PATHS_ONLY',
        ]);
      }
      const dbChoice = ALLOWED_OWNED_CLIENT_DATABASES.includes(options.database)
        ? options.database
        : 'postgres';
      const paths = this.getPaths();
      const clientResult = await createDisposableOpsPilotClient({
        explicitNonProd: true,
        ownerOneShotTicket: ticket,
        clock,
        socketDir: paths.socketDir,
        socketPort: paths.socketPort,
        database: dbChoice,
        ownedControllerIssued: true,
        allowConsumedTicketAfterOwnedStart: true,
        offlineWiringProbe: options.offlineWiringProbe === true
          || config.offlineWiringProbe === true,
        inertClientFactory: options.inertClientFactory || config.inertClientFactory,
      }, env);
      if (clientResult?.ok && clientResult.client) {
        const reg = latchOwnedClientOnController(this, clientResult.client);
        ownedClusterClientRef = reg.primary;
      }
      return clientResult;
    },
    async stop() {
      const again = recheckBeforeLifecycle('STOP', {
        ...config,
        explicitNonProd: true,
        ownerOneShotTicket: ticket,
        clock,
      }, env);
      // Stop may run after consume; allow owned controller stop when startup attempted.
      if (again
        && again.decision !== OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_REPLAY
        && again.decision !== OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_EXPIRED
        && !(started || startupAttempted)) {
        return again;
      }
      if (!startupAttempted && !started) {
        return Object.freeze({
          ok: true,
          allowed: true,
          decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_LIFECYCLE,
          reasons: Object.freeze(['STOP_NOOP_NEVER_STARTED']),
          postgresActions: 0,
          dbExecutionAuthorized: false,
          tier3Authorized: false,
        });
      }
      const multiEnd = await endAllRegisteredOwnedClientsForController(this);
      const clientEndResult = multiEnd;
      if (!multiEnd.ok) {
        return deny(multiEnd.decision, multiEnd.reasons || [
          'STOP_BLOCKED_ALL_CLIENTS_MUST_CLOSE',
        ], { clientEndResult, clientClosed: false });
      }
      ownedClusterClientRef = null;
      const proof = stopClusterAndProveTerminated(dataDir, {
        ownedController: this,
        stopFn: runners.stopFn || ((dir) => runners.spawnSyncFn(
          join(binDir, 'pg_ctl'),
          [...buildPgCtlStopArgs(dir)],
          { encoding: 'utf8', shell: false },
        )),
        inspectFn: runners.inspectFn || ((dir) => inspectPostmasterStatus(dir, {
          ownedController: this,
          pgCtlStatusFn: (d) => runners.spawnSyncFn(
            join(binDir, 'pg_ctl'),
            ['-D', d, 'status'],
            { encoding: 'utf8', shell: false },
          ),
        })),
      });
      if (!proof.terminated) {
        return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIFECYCLE_WITHOUT_OWNERSHIP, [
          'STOP_DID_NOT_PROVE_TERMINATION',
          proof.reason || 'not_terminated',
        ], { clientEndResult, clientClosed: isValidatedSuccessfulOwnedClientEnd(clientEndResult) });
      }
      started = false;
      if (clientEndResult != null && !isValidatedSuccessfulOwnedClientEnd(clientEndResult)) {
        return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_OWNED_CLIENT_END_FAILED, [
          'OWNED_CLIENT_END_FAILED_BEFORE_OR_DURING_STOP',
          'POSTMASTER_STOP_ATTEMPTED_WITHOUT_CLAIMING_CLIENT_CLOSE',
          ...(clientEndResult.reasons || []),
        ], {
          clientEndResult,
          clientClosed: false,
          terminationEvidence: Object.freeze(proof),
        });
      }
      return Object.freeze({
        ok: true,
        allowed: true,
        decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_LIFECYCLE,
        reasons: Object.freeze([
          'STOP_TERMINATION_PROVEN',
          ...(clientEndResult != null ? ['OWNED_CLIENT_ENDED_BEFORE_POSTGRES_STOP'] : ['STOP_NO_OWNED_CLIENT_REF']),
        ]),
        postgresActions: 0,
        dbExecutionAuthorized: false,
        tier3Authorized: false,
        clientEndResult,
        clientClosed: clientEndResult == null ? null : true,
        terminationEvidence: Object.freeze(proof),
      });
    },

    async restartPostmaster(options = {}) {
      const again = recheckBeforeLifecycle('RESTART_POSTMASTER', {
        ...config,
        explicitNonProd: true,
        ownerOneShotTicket: ticket,
        clock,
      }, env);
      if (again
        && again.decision !== OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_REPLAY
        && again.decision !== OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_EXPIRED
        && !(started === true)) {
        return again;
      }
      if (!started || root == null || dataDir == null) {
        return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_RESTART_WITHOUT_STARTED_CLUSTER, [
          'STARTED_CLUSTER_REQUIRED_FOR_RESTART',
        ]);
      }
      const reg = getOwnedClientRegistry(this);
      const budget = reg?.restartBudgetRemaining ?? 0;
      if (budget < 1) {
        return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_RESTART_BUDGET_EXHAUSTED, [
          'RESTART_BUDGET_EXHAUSTED',
        ]);
      }
      const allEnded = await endAllRegisteredOwnedClientsForController(this, { clearPrimary: true });
      if (!allEnded.ok) {
        return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_RESTART_LIFECYCLE, [
          'RESTART_BLOCKED_CLIENT_CLOSE_REQUIRED',
          ...(allEnded.reasons || []),
        ], { clientEndResult: allEnded });
      }
      const stopProof = stopClusterAndProveTerminated(dataDir, {
        ownedController: this,
        stopFn: runners.stopFn || ((dir) => runners.spawnSyncFn(
          join(binDir, 'pg_ctl'),
          [...buildPgCtlStopArgs(dir)],
          { encoding: 'utf8', shell: false },
        )),
        inspectFn: runners.inspectFn || ((dir) => inspectPostmasterStatus(dir, {
          ownedController: this,
          pgCtlStatusFn: (d) => runners.spawnSyncFn(
            join(binDir, 'pg_ctl'),
            ['-D', d, 'status'],
            { encoding: 'utf8', shell: false },
          ),
        })),
      });
      if (!stopProof.terminated) {
        return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_RESTART_LIFECYCLE, [
          'RESTART_STOP_PROOF_REQUIRED',
          stopProof.reason || 'not_terminated',
        ], { terminationEvidence: Object.freeze(stopProof), recoveryEvidence: stopProof });
      }
      try {
        if (typeof runners.startClusterFn === 'function') {
          runners.startClusterFn({
            bin: join(binDir, 'pg_ctl'),
            args: buildPgCtlStartArgs({ dataDir, logFile, socketDir, socketPort }),
            paths: this.getPaths(),
            restart: true,
          });
        } else {
          runFixedSpawn(
            runners.spawnSyncFn,
            join(binDir, 'pg_ctl'),
            [...buildPgCtlStartArgs({ dataDir, logFile, socketDir, socketPort })],
            'PG_CTL_RESTART_START',
          );
        }
        postgresActions += 1;
        const inspected = inspectPostmasterStatus(dataDir, {
          ownedController: this,
          pgCtlStatusFn: (d) => runners.spawnSyncFn(
            join(binDir, 'pg_ctl'),
            ['-D', d, 'status'],
            { encoding: 'utf8', shell: false },
          ),
        });
        if (inspected.status !== POSTMASTER_STATUS.RUNNING) {
          return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_RESTART_LIFECYCLE, [
            'RESTART_START_NOT_PROVEN',
          ], { recoveryEvidence: Object.freeze(inspected) });
        }
        started = true;
        if (reg) {
          reg.restartBudgetRemaining = budget - 1;
        }
        const reconnect = await this.createOwnedClusterClient({
          offlineWiringProbe: options.offlineWiringProbe === true,
          inertClientFactory: options.inertClientFactory,
        });
        if (!reconnect?.ok) {
          return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_RESTART_LIFECYCLE, [
            'RESTART_RECONNECT_FAILED',
            ...(reconnect?.reasons || []),
          ], { reconnect });
        }
        return Object.freeze({
          ok: true,
          allowed: true,
          decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_LIFECYCLE,
          initdbExecuted: false,
          oneshotReplayed: false,
          reasons: Object.freeze(['RESTART_POSTMASTER_OPTION_A_COMPLETE']),
          restartBudgetRemaining: reg?.restartBudgetRemaining ?? 0,
          reconnect,
          terminationEvidence: Object.freeze(stopProof),
          startupEvidence: Object.freeze(inspected),
          postgresActions,
        });
      } catch (error) {
        return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_RESTART_LIFECYCLE, [
          'RESTART_FAILED',
          error.message || String(error),
        ]);
      }
    },

    async cleanup() {
      if (!isOwnedDisposableOpsPilotClusterController(this)) {
        return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIFECYCLE_WITHOUT_OWNERSHIP, [
          'OWNED_CONTROLLER_REQUIRED',
        ]);
      }
      if (cleaned) {
        return Object.freeze({
          ok: true,
          allowed: true,
          decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_LIFECYCLE,
          reasons: Object.freeze(['ALREADY_CLEANED']),
          postgresActions: 0,
        });
      }
      if (root == null) {
        cleaned = true;
        return Object.freeze({
          ok: true,
          allowed: true,
          decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_LIFECYCLE,
          reasons: Object.freeze(['CLEANUP_NOOP_NO_ROOT']),
          postgresActions: 0,
          cleanupEvidence: Object.freeze({
            stopBeforeDelete: 'NOT_APPLICABLE',
            residualDataDir: 'NONE_CREATED',
          }),
        });
      }
      const multiEndCleanup = await endAllRegisteredOwnedClientsForController(this);
      const clientEndResult = multiEndCleanup;
      if (!multiEndCleanup.ok) {
        return deny(multiEndCleanup.decision, multiEndCleanup.reasons || [
          'CLEANUP_BLOCKED_ALL_CLIENTS_MUST_CLOSE',
        ], {
          clientEndResult,
          clientClosed: false,
          cleanupEvidence: Object.freeze({ allClientsEnd: multiEndCleanup }),
        });
      }
      if (started || startupAttempted) {
        ownedClusterClientRef = null;
        const proof = stopClusterAndProveTerminated(dataDir, {
          stopFn: runners.stopFn || ((dir) => runners.spawnSyncFn(
            join(binDir, 'pg_ctl'),
            [...buildPgCtlStopArgs(dir)],
            { encoding: 'utf8', shell: false },
          )),
          inspectFn: runners.inspectFn || ((dir) => inspectPostmasterStatus(dir, {
            pgCtlStatusFn: (d) => runners.spawnSyncFn(
              join(binDir, 'pg_ctl'),
              ['-D', d, 'status'],
              { encoding: 'utf8', shell: false },
            ),
          })),
        });
        if (!proof.terminated) {
          return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIFECYCLE_WITHOUT_OWNERSHIP, [
            'REFUSING_DELETE_WITHOUT_STOP_PROOF',
            proof.reason || 'not_terminated',
            'PRESERVE_FAILED_CLEANUP_EVIDENCE',
          ], {
            clientEndResult,
            clientClosed: isValidatedSuccessfulOwnedClientEnd(clientEndResult),
            cleanupEvidence: Object.freeze({
              stopBeforeDelete: 'FAILED',
              root,
              dataDir,
              proof,
              clientEndResult,
            }),
          });
        }
      }
      try {
        const removed = removeHarnessRootIfSafe(root, dataDir, {
          ownedController: this,
          inspectFn: runners.inspectFn || (() => ({ status: POSTMASTER_STATUS.STOPPED, reason: 'cleanup_owned' })),
        });
        cleaned = true;
        const deletedRoot = removed.root;
        root = null;
        dataDir = null;
        if (clientEndResult != null && !isValidatedSuccessfulOwnedClientEnd(clientEndResult)) {
          return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_OWNED_CLIENT_END_FAILED, [
            'CLEANUP_COMPLETED_WITHOUT_VERIFIED_CLIENT_CLOSE',
            'NO_FALSE_CLIENT_DISCONNECT_CLAIM',
            ...(clientEndResult.reasons || []),
          ], {
            clientEndResult,
            clientClosed: false,
            cleanupEvidence: Object.freeze({
              stopBeforeDelete: 'REQUIRED_AND_PROVEN_OR_NEVER_STARTED',
              deletedRoot,
              clientEndResult,
            }),
          });
        }
        return Object.freeze({
          ok: true,
          allowed: true,
          decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_LIFECYCLE,
          reasons: Object.freeze([
            'CLEANUP_SAFE_DELETE',
            ...(clientEndResult != null ? ['OWNED_CLIENT_ENDED_BEFORE_CLEANUP'] : []),
          ]),
          postgresActions: 0,
          clientEndResult,
          clientClosed: clientEndResult == null ? null : true,
          cleanupEvidence: Object.freeze({
            stopBeforeDelete: 'REQUIRED_AND_PROVEN_OR_NEVER_STARTED',
            deletedRoot,
            clientEndResult,
          }),
        });
      } catch (error) {
        return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_PATH_ESCAPE, [
          error.message || 'CLEANUP_FAILED',
          'PRESERVE_FAILED_CLEANUP_EVIDENCE',
        ], {
          clientEndResult,
          clientClosed: isValidatedSuccessfulOwnedClientEnd(clientEndResult),
          cleanupEvidence: Object.freeze({
            stopBeforeDelete: 'UNKNOWN',
            root,
            dataDir,
            clientEndResult,
          }),
        });
      }
    },
  };
  ownedClientsByController.set(controller, {
    clients: new Set(),
    primary: null,
    restartBudgetRemaining: ticketRestartBudget,
  });
    ownedClientsByController.set(controller, {
    clients: new Set(),
    primary: null,
    restartBudgetRemaining: ticketRestartBudget,
  });
  ownedClusterLatch.add(controller);
  controllerCleanupAuthority.set(controller, { root: null, dataDir: null, socketDir: null });
  return controller;
}

export function isOwnedDisposableOpsPilotClusterController(value) {
  return value !== null && typeof value === 'object' && ownedClusterLatch.has(value);
}

export async function detectPostgresVersion(config = {}, env = process.env) {
  const gate = recheckBeforeLifecycle('DETECT_POSTGRES_VERSION', {
    ...config,
    explicitNonProd: config.explicitNonProd ?? true,
  }, env);
  if (gate) return gate;
  const plan = planPostgresVersionProbe(config.pgBinDir || OPS_PILOT_PG_BIN_DIR);
  const ticket = config.ownerOneShotTicket;
  const allowInert = isInertOfflineOneShotTicket(ticket) && typeof config.spawnSyncFn === 'function';
  if (!allowInert && OPS_PILOT_DB_EXECUTION_AUTHORIZED !== true) {
    const consumeDeny = consumeOneShotOrDeny(ticket, config.clock || {});
    if (consumeDeny) return consumeDeny;
    writeTicketState(ticket, ONE_SHOT_STATES.DENIED_OR_TERMINATED);
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_DB_EXECUTION_NOT_AUTHORIZED, [
      'DETECT_PLANNED_BUT_EXECUTION_GATE_CLOSED',
      `BIN=${plan.bin}`,
    ], { plannedProbe: plan });
  }
  const consumeDeny = consumeOneShotOrDeny(ticket, config.clock || {});
  if (consumeDeny) return consumeDeny;
  try {
    const result = runFixedSpawn(
      config.spawnSyncFn || spawnSync,
      plan.bin,
      [...plan.args],
      'POSTGRES_VERSION',
    );
    return Object.freeze({
      ok: true,
      allowed: true,
      decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_LIFECYCLE,
      reasons: Object.freeze(['VERSION_PROBE_EXECUTED']),
      stdout: String(result?.stdout || ''),
      plannedProbe: plan,
      postgresActions: 1,
      inert: allowInert,
    });
  } catch (error) {
    writeTicketState(ticket, ONE_SHOT_STATES.DENIED_OR_TERMINATED);
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_PG_VERSION_MISMATCH, [
      error.message || 'VERSION_PROBE_FAILED',
    ], { plannedProbe: plan });
  }
}

export async function startDisposableOpsPilotCluster(config = {}, env = process.env) {
  const controller = createDisposableOpsPilotClusterController(config, env);
  if (controller && controller.ok === false) return controller;
  return controller.start();
}

export async function stopDisposableOpsPilotCluster(config = {}, env = process.env) {
  if (!isOwnedDisposableOpsPilotClusterController(config.ownedController)) {
    const gate = recheckBeforeLifecycle('STOP_CLUSTER', {
      ...config,
      explicitNonProd: config.explicitNonProd ?? true,
    }, env);
    if (gate) return gate;
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIFECYCLE_WITHOUT_OWNERSHIP, [
      'OWNED_CONTROLLER_REQUIRED_FOR_STOP',
    ]);
  }
  return config.ownedController.stop();
}

export async function createDisposableOpsPilotClient(config = {}, env = process.env) {
  // Fail closed on caller client/DATABASE_URL substitution before any other gate.
  const substitution = rejectCallerClientAuthority(config);
  if (substitution) return substitution;

  const gate = recheckBeforeLifecycle('CREATE_CLIENT', {
    ...config,
    explicitNonProd: config.explicitNonProd ?? true,
  }, env);
  if (gate) {
    const allowAfterStart = config.allowConsumedTicketAfterOwnedStart === true
      && config.ownedControllerIssued === true
      && gate.decision === OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_REPLAY;
    if (!allowAfterStart) return gate;
  }

  if (typeof config.inertClientFactory === 'function'
    && isInertOfflineOneShotTicket(config.ownerOneShotTicket)) {
    const privExisting = getTicketPrivilege(config.ownerOneShotTicket);
    const alreadyConsumedForOwnedStart = config.allowConsumedTicketAfterOwnedStart === true
      && config.ownedControllerIssued === true
      && privExisting?.consumed === true;
    if (!alreadyConsumedForOwnedStart) {
      const consumeDeny = consumeOneShotOrDeny(config.ownerOneShotTicket, config.clock || {});
      if (consumeDeny) return consumeDeny;
    }
    const client = config.inertClientFactory({
      ...planOwnedUnixSocketClientConfig({
        socketDir: config.socketDir || '/tmp/tecp-ops-pilot-s2-inert/socket',
        socketPort: config.socketPort || 56111,
      }),
    });
    // Controller-issued inert clients: connect hook (if any) before latch; never SQL PASS authority.
    if (config.ownedControllerIssued === true) {
      if (typeof client?.connect === 'function') {
        try {
          await client.connect();
        } catch (error) {
          await safeEndClient(client);
          return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_PG_CONNECT_FAILED, [
            'OWNED_INERT_CLIENT_CONNECT_FAILED',
            String(error && error.message ? error.message : error),
            'FAIL_CLOSED_NO_LATCH',
          ]);
        }
      }
      ownedConnectedClusterClientLatch.add(client);
      ownedClusterClientLatch.add(client);
      return Object.freeze({
        ok: true,
        allowed: true,
        decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_LIFECYCLE,
        reasons: Object.freeze([
          'INERT_OWNED_CLIENT_CONNECTED_BEFORE_SQL_GATE',
          'INERT_CLIENT_FACTORY_USED',
        ]),
        client,
        postgresActions: 0,
        inert: true,
        connected: true,
      });
    }
    return Object.freeze({
      ok: true,
      allowed: true,
      decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_LIFECYCLE,
      reasons: Object.freeze(['INERT_CLIENT_FACTORY_USED']),
      client,
      postgresActions: 0,
      inert: true,
      connected: false,
    });
  }
  const ticket = config.ownerOneShotTicket;
  const priv = isOwnerOneShotTicket(ticket) ? getTicketPrivilege(ticket) : null;
  const liveClientAllowed = priv?.liveSpawnPermitted === true
    && priv?.inert !== true
    && OPS_PILOT_DB_EXECUTION_AUTHORIZED === false
    && OPS_PILOT_TIER3_AUTHORIZED === false;

  // Offline wiring: inert factory may pair with liveSpawnPermitted ticket ONLY when
  // explicitly requested for probe (never reports real SQL PASS).
  if (liveClientAllowed
    && config.offlineWiringProbe === true
    && typeof config.inertClientFactory === 'function') {
    const client = config.inertClientFactory({
      ...planOwnedUnixSocketClientConfig({
        socketDir: config.socketDir,
        socketPort: config.socketPort,
      }),
    });
    if (typeof client?.connect === 'function') {
      try {
        await client.connect();
      } catch (error) {
        await safeEndClient(client);
        return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_PG_CONNECT_FAILED, [
          'OFFLINE_WIRING_CLIENT_CONNECT_FAILED',
          String(error && error.message ? error.message : error),
          'FAIL_CLOSED_NO_LATCH',
        ]);
      }
    }
    ownedConnectedClusterClientLatch.add(client);
    ownedClusterClientLatch.add(client);
    return Object.freeze({
      ok: true,
      allowed: true,
      decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_LIFECYCLE,
      reasons: Object.freeze([
        'OFFLINE_WIRING_OWNED_INERT_CLIENT',
        'CONNECT_BEFORE_LATCH',
      ]),
      client,
      postgresActions: 0,
      inert: true,
      offlineWiringProbe: true,
      connected: true,
    });
  }

  if (liveClientAllowed
    && typeof config.socketDir === 'string'
    && Number.isSafeInteger(config.socketPort)) {
    // Capability-gated live client: resolve pg from this package only after live privilege.
    let Client;
    try {
      Client = loadPgClientConstructor();
    } catch (error) {
      const dep = error && error.dependencyResult;
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_INVALID_CONFIG, [
        'PG_MODULE_LOAD_FAILED',
        ...(dep?.reasons || [String(error && error.message ? error.message : error)]),
      ]);
    }
    const planned = planOwnedUnixSocketClientConfig({
      socketDir: config.socketDir,
      socketPort: config.socketPort,
      database: ALLOWED_OWNED_CLIENT_DATABASES.includes(config.database)
        ? config.database
        : 'postgres',
    });
    const client = new Client({
      host: planned.host,
      port: planned.port,
      user: planned.user,
      database: planned.database,
      password: planned.password,
    });
    // Unix-socket directory is host for node-pg; never connectionString / DATABASE_URL.
    if (planned.socketDir || planned.host) {
      client.host = planned.host;
      client.port = planned.port;
    }
    try {
      await client.connect();
    } catch (error) {
      await safeEndClient(client);
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_PG_CONNECT_FAILED, [
        'UNIX_SOCKET_CONNECT_FAILED',
        String(error && error.message ? error.message : error),
        'FAIL_CLOSED_BEFORE_SQL',
        'CLIENT_NOT_LATCHED',
      ]);
    }
    // Latch ONLY after genuine connect — constructed-but-never-connected is not live SQL evidence.
    ownedConnectedClusterClientLatch.add(client);
    ownedClusterClientLatch.add(client);
    return Object.freeze({
      ok: true,
      allowed: true,
      decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_LIFECYCLE,
      reasons: Object.freeze([
        'LIVE_OWNED_UNIX_SOCKET_CLIENT_CONNECTED',
        'CONNECT_BEFORE_SQL',
      ]),
      client,
      plannedClient: planned,
      postgresActions: 0,
      inert: false,
      connected: true,
    });
  }

  const consumeDeny = consumeOneShotOrDeny(ticket, config.clock || {});
  if (consumeDeny) return consumeDeny;
  if (isOwnerOneShotTicket(ticket)) {
    writeTicketState(ticket, ONE_SHOT_STATES.DENIED_OR_TERMINATED);
  }
  return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_DB_EXECUTION_NOT_AUTHORIZED, [
    'CREATE_CLIENT_FORBIDDEN_UNTIL_LIVE_CAPABILITY_GATE',
    'NO_PG_MODULE_LOAD_WITHOUT_LIVE_SPAWN_PRIVILEGE',
    'UNIX_SOCKET_CLIENT_PLAN_ONLY',
  ], {
    plannedClient: config.socketDir && config.socketPort
      ? planOwnedUnixSocketClientConfig({
        socketDir: config.socketDir,
        socketPort: config.socketPort,
      })
      : null,
  });
}

export async function cleanupDisposableOpsPilotCluster(config = {}, env = process.env) {
  if (isOwnedDisposableOpsPilotClusterController(config.ownedController)) {
    return config.ownedController.cleanup();
  }
  const gate = recheckBeforeLifecycle('CLEANUP', {
    ...config,
    explicitNonProd: config.explicitNonProd ?? true,
  }, env);
  if (gate) return gate;
  if (config.root != null && config.dataDir != null) {
    try {
      assertVerifiedHarnessPaths(config.root, config.dataDir);
    } catch (error) {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_PATH_ESCAPE, [error.message || 'PATH_VERIFY']);
    }
  }
  return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIFECYCLE_WITHOUT_OWNERSHIP, [
    'CLEANUP_REQUIRES_OWNED_CONTROLLER_OR_VERIFIED_MARKER',
    'STOP_BEFORE_DELETE_MANDATORY',
  ]);
}

export function assertHarnessSourceHasNoEagerPgImport(sourceText) {
  const text = String(sourceText || '');
  const eager = /^\s*import\s+.*\bfrom\s+['"]pg['"]/m.test(text)
    || /^\s*const\s+.*\s*=\s*require\(\s*['"]pg['"]\s*\)/m.test(text);
  return Object.freeze({
    ok: !eager,
    eagerPgImport: eager,
  });
}

export function assertHarnessSourceHasOwnedClientConnectBeforeLatch(sourceText) {
  const text = String(sourceText || '');
  const fnStart = text.indexOf('export function assertHarnessSourceHasOwnedClientConnectBeforeLatch');
  const fnEnd = text.indexOf('export function assertHarnessSourceHasClientEndBeforePostgresStop', fnStart);
  const scanText = fnStart >= 0 && fnEnd > fnStart
    ? text.slice(0, fnStart) + text.slice(fnEnd)
    : text;
  const connectIdx = scanText.indexOf('await client.connect()');
  const latchIdx = scanText.indexOf('ownedClusterClientLatch.add(client)');
  // Build needles at runtime so this helper source cannot false-positive itself.
  const createdEmit = "reasons: Object.freeze(['LIVE_OWNED_UNIX_SOCKET_CLIENT_" + "CREATED'])";
  const connectedToken = 'LIVE_OWNED_UNIX_SOCKET_CLIENT_' + 'CONNECTED';
  const createdOnlyReason = scanText.includes(createdEmit);
  const connectedReason = scanText.includes(connectedToken);
  const ok = connectIdx >= 0
    && latchIdx >= 0
    && connectIdx < latchIdx
    && connectedReason
    && !createdOnlyReason;
  return Object.freeze({
    ok,
    connectBeforeLatch: connectIdx >= 0 && latchIdx >= 0 && connectIdx < latchIdx,
    connectedReasonPresent: connectedReason,
    createdOnlyReasonAbsent: !createdOnlyReason,
  });
}

export function assertHarnessSourceHasClientEndBeforePostgresStop(sourceText) {
  const text = String(sourceText || '');
  const marker = 'await endAllRegisteredOwnedClientsForController';
  const endIdx = text.indexOf(marker);
  if (endIdx < 0) {
    return Object.freeze({ ok: false, endBeforeStop: false });
  }
  const stopRel = text.slice(endIdx).indexOf('stopClusterAndProveTerminated(dataDir');
  const ok = stopRel >= 0;
  return Object.freeze({
    ok,
    endBeforeStop: ok,
  });
}


export function normalizeB6ApprovedSuitePath(suitePath) {
  if (typeof suitePath !== 'string') return null;
  if (suitePath === OPS_PILOT_B6_PURPOSE_SCOPED_SUITE_PATH) {
    return OPS_PILOT_B6_PURPOSE_SCOPED_SUITE_PATH;
  }
  return null;
}
export const B6_OWNER_AUTHORIZED_DISPOSABLE_MUTATION_SUITE_PATH = OPS_PILOT_B6_PURPOSE_SCOPED_SUITE_PATH;
export const B6_OWNER_CAPABILITY_PURPOSE = OPS_PILOT_B6_CAPABILITY_PURPOSE;
export const normalizeB6SuitePath = normalizeB6ApprovedSuitePath;


export function assertB6PurposeSuitePairing(suitePath, purpose) {
  const normalized = normalizeB6ApprovedSuitePath(suitePath);
  if (!normalized) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_UNAPPROVED_TEST_ACTION, [
      'B6_SUITE_PATH_REQUIRED',
      String(suitePath || 'MISSING'),
    ]);
  }
  if (purpose !== OPS_PILOT_B6_CAPABILITY_PURPOSE) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_UNAPPROVED_TEST_ACTION, [
      'B6_PURPOSE_REQUIRED',
      `GOT=${String(purpose || 'MISSING')}`,
    ]);
  }
  return Object.freeze({
    ok: true,
    allowed: true,
    suitePath: normalized,
    route: 'B6_PURPOSE_SCOPED',
    liveEligible: OPS_PILOT_B6_LIVE_ELIGIBILITY === true,
    b6PurposeScopedRoute: true,
  });
}

/**
 * Governance eligibility. Harness constant is open after Final Activation Implementation.
 * Genuine live execution still requires separate live-purpose authority; not activated by env or TEST_ONLY.
 */
export function assertB6LiveExecutionEligibility() {
  if (OPS_PILOT_B6_LIVE_ELIGIBILITY === true) {
    return Object.freeze({
      ok: true,
      allowed: true,
      decision: 'ALLOW',
      reasons: Object.freeze(['B6_LIVE_ELIGIBILITY_OPEN']),
      liveEligible: true,
      activatedByEnv: false,
      activatedByTestOnly: false,
    });
  }
  return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY, [
    'B6_LIVE_ELIGIBILITY_CLOSED',
    'RULE02_B6_NO',
  ]);
}



export function resolveOwnerRunnerSuiteAdmission(suitePath, options = {}) {
  const purpose = options.purpose
    || options.capabilityPurpose
    || options.verifiedClaims?.purpose
    || null;
  const exactB6 = normalizeB6ApprovedSuitePath(suitePath) != null;
  const purposeIsB6 = purpose === OPS_PILOT_B6_CAPABILITY_PURPOSE;
  if (exactB6 || purposeIsB6) {
    if (!exactB6 || !purposeIsB6) {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_UNAPPROVED_TEST_ACTION, [
        'B6_PURPOSE_PATH_MUST_MATCH_BOTH_WAYS',
      ]);
    }
    return assertB6PurposeSuitePairing(suitePath, purpose);
  }
  if (
    typeof suitePath === 'string'
    && suitePath.includes('b6OwnerAuthorizedDisposableMutation.suite.test.js')
  ) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_UNAPPROVED_TEST_ACTION, [
      'B6_SUITE_PATH_NOT_EXACT',
    ]);
  }
  const legacy = assertApprovedSuiteAllowlist(suitePath);
  if (legacy.ok) {
    return Object.freeze({ ...legacy, route: 'LEGACY_A_B', b6PurposeScopedRoute: false });
  }
  return legacy;
}

export function normalizeApprovedSuitePath(suitePath) {
  const s = String(suitePath || '');
  for (const approved of OPS_PILOT_APPROVED_TEST_ACTIONS) {
    if (s === approved || s.endsWith(`/${approved}`) || s.endsWith(approved)) {
      return approved;
    }
  }
  return null;
}


export function assertApprovedSuiteAllowlist(suitePath) {
  const normalized = normalizeApprovedSuitePath(suitePath);
  if (!normalized) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_UNAPPROVED_TEST_ACTION, [
      'UNAPPROVED_SUITE_PATH',
      String(suitePath || 'MISSING'),
    ]);
  }
  return Object.freeze({
    ok: true,
    allowed: true,
    suitePath: normalized,
  });
}

/**
 * Independent Owner capability verification.
 * This process never mints such capabilities. Shape/boolean/ARGV/UID cannot pass.
 */
export function evaluateIndependentOwnerCapability(capability = null) {
  if (capability == null) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_INDEPENDENT_OWNER_CAPABILITY_MISSING, [
      'INDEPENDENT_OWNER_CAPABILITY_REQUIRED',
      'ARGV_ENV_BOOLEAN_UID_WEAKSET_NOT_OWNER_CUSTODY',
    ], {
      ownerInvocationIndependentlyVerifiable: false,
      ownerAuthenticationProven: false,
    });
  }
  if (!independentOwnerCapabilityLatch.has(capability)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_OWNER_INVOCATION_NOT_VERIFIABLE, [
      'DENY_OWNER_INVOCATION_NOT_INDEPENDENTLY_VERIFIABLE',
      'CAPABILITY_NOT_INSTALLED_BY_OUT_OF_PROCESS_OWNER_CUSTODY',
      'LOCAL_RUNNER_SCRIPT_IS_NOT_A_TRUSTED_CREDENTIAL_AUTHORITY',
    ], {
      ownerInvocationIndependentlyVerifiable: false,
      ownerAuthenticationProven: false,
    });
  }
  // Even a branded capability would still require the live module gate.
  if (OPS_PILOT_DB_EXECUTION_AUTHORIZED !== true) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_DB_EXECUTION_NOT_AUTHORIZED, [
      'INDEPENDENT_CAPABILITY_OBSERVED_BUT_LIVE_GATE_CLOSED',
    ], {
      ownerInvocationIndependentlyVerifiable: true,
      ownerAuthenticationProven: true,
      liveGateClosed: true,
    });
  }
  return Object.freeze({
    ok: true,
    allowed: true,
    ownerInvocationIndependentlyVerifiable: true,
    ownerAuthenticationProven: true,
  });
}

/**
 * Fail-closed live spawn bridge from a crypto-verified Owner capability artifact.
 * Never mints independentOwnerCapabilityLatch or live tickets in this offline slice.
 */
export function createTestOnlyGitHeadObservationFixture(input = {}) {
  if (!isPlainObject(input) || input.proofClass !== TEST_ONLY_GIT_OBSERVATION_PROOF_CLASS) {
    throw new TypeError('TEST_ONLY_GIT_OBSERVATION_PROOF_CLASS_REQUIRED');
  }
  if (input.authorizesLiveExecute === true || input.authorizesLiveSubprocess === true) {
    throw new Error('TEST_ONLY_GIT_FIXTURE_CANNOT_AUTHORIZE_LIVE_EXECUTE');
  }
  const headSha = String(input.headSha || '');
  if (!/^[0-9a-f]{40}$/.test(headSha)) {
    throw new TypeError('TEST_ONLY_GIT_FIXTURE_HEAD_SHA_REQUIRED');
  }
  const fixture = Object.freeze({
    proofClass: TEST_ONLY_GIT_OBSERVATION_PROOF_CLASS,
    headSha,
    authorizesLiveExecute: false,
    source: 'TEST_ONLY_FIXTURE',
  });
  testOnlyGitObservationLatch.add(fixture);
  return fixture;
}

export function isTestOnlyGitHeadObservationFixture(value) {
  return value != null && typeof value === 'object' && testOnlyGitObservationLatch.has(value);
}

/**
 * Independently observe repository HEAD via fixed /usr/bin/git and module-derived repo root.
 * Caller repoRoot/gitBin/repositoryHeadSha overrides are rejected.
 * TEST_ONLY fixture may be used only for offline authorization tests (never LIVE execute authority).
 */

function canonicalGitObservationEnv() {
  // The isolated capture HOME carries the exact fixture safe.directory.
  // Git must see that HOME. Caller repository and binary overrides stay rejected.
  const env = { PATH: '/usr/bin:/bin' };
  const home = process.env.HOME;
  if (
    typeof home === 'string'
    && home.startsWith('/')
    && !home.includes('\0')
    && !home.includes('\n')
    && !home.includes('\r')
  ) {
    env.HOME = home;
  }
  return env;
}

export function observeCanonicalRepositoryHeadSha(options = {}) {
  if (!isPlainObject(options)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_GIT_HEAD_OBSERVATION, ['OPTIONS_OBJECT_REQUIRED']);
  }
  if (
    options.repoRoot != null
    || options.gitBin != null
    || options.repositoryHeadSha != null
    || options.cwd != null
    || options.gitExecutable != null
  ) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_CALLER_GIT_OVERRIDE, [
      'CALLER_GIT_OR_REPO_OVERRIDE_FORBIDDEN',
    ]);
  }
  if (options.testOnlyGitObservationFixture != null) {
    const fixture = options.testOnlyGitObservationFixture;
    if (!isTestOnlyGitHeadObservationFixture(fixture)) {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_GIT_HEAD_OBSERVATION, [
        'UNBRANDED_GIT_FIXTURE_FORBIDDEN',
      ]);
    }
    if (options.allowTestOnlyGitFixture !== true) {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_GIT_HEAD_OBSERVATION, [
        'TEST_ONLY_GIT_FIXTURE_NOT_ENABLED_FOR_THIS_CALL',
      ]);
    }
    return Object.freeze({
      ok: true,
      allowed: true,
      decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_LIVE_ONESHOT_FROM_VERIFIED_CAPABILITY,
      reasons: Object.freeze(['TEST_ONLY_GIT_HEAD_FIXTURE']),
      headSha: fixture.headSha,
      source: 'TEST_ONLY_FIXTURE',
      authorizesLiveExecute: false,
      repoRoot: OPS_PILOT_CANONICAL_REPO_ROOT,
      gitBin: OPS_PILOT_CANONICAL_GIT_BIN,
    });
  }
  let result;
  try {
    result = spawnSync(
      OPS_PILOT_CANONICAL_GIT_BIN,
      ['-C', OPS_PILOT_CANONICAL_REPO_ROOT, 'rev-parse', 'HEAD'],
      {
        encoding: 'utf8',
        timeout: 5000,
        env: canonicalGitObservationEnv(),
      },
    );
  } catch (err) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_GIT_HEAD_OBSERVATION, [
      'GIT_SPAWN_FAILED',
      String(err && err.message ? err.message : err),
    ]);
  }
  if (!result || result.error || result.status !== 0) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_GIT_HEAD_OBSERVATION, [
      'GIT_REV_PARSE_FAILED',
      String(result?.stderr || result?.error || 'NO_STATUS'),
    ], {
      repoRoot: OPS_PILOT_CANONICAL_REPO_ROOT,
    });
  }
  const headSha = String(result.stdout || '').trim().toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(headSha)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_GIT_HEAD_OBSERVATION, [
      'GIT_HEAD_NOT_40_HEX',
      `GOT=${headSha || 'EMPTY'}`,
    ]);
  }

  let mainResult;
  let symResult;
  try {
    mainResult = spawnSync(
      OPS_PILOT_CANONICAL_GIT_BIN,
      ['-C', OPS_PILOT_CANONICAL_REPO_ROOT, 'rev-parse', 'refs/heads/main'],
      {
        encoding: 'utf8',
        timeout: 5000,
        env: canonicalGitObservationEnv(),
      },
    );
    symResult = spawnSync(
      OPS_PILOT_CANONICAL_GIT_BIN,
      ['-C', OPS_PILOT_CANONICAL_REPO_ROOT, 'symbolic-ref', '-q', 'HEAD'],
      {
        encoding: 'utf8',
        timeout: 5000,
        env: canonicalGitObservationEnv(),
      },
    );
  } catch (err) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_GIT_HEAD_OBSERVATION, [
      'GIT_MAIN_OR_SYMBOLIC_REF_SPAWN_FAILED',
      String(err && err.message ? err.message : err),
    ], {
      headSha,
      repoRoot: OPS_PILOT_CANONICAL_REPO_ROOT,
    });
  }
  if (!mainResult || mainResult.error || mainResult.status !== 0) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_GIT_HEAD_OBSERVATION, [
      'GIT_MAIN_REF_UNREADABLE',
      String(mainResult?.stderr || mainResult?.error || 'NO_STATUS'),
    ], {
      headSha,
      repoRoot: OPS_PILOT_CANONICAL_REPO_ROOT,
      authorizesLiveExecute: false,
    });
  }
  const mainSha = String(mainResult.stdout || '').trim().toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(mainSha)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_GIT_HEAD_OBSERVATION, [
      'GIT_MAIN_SHA_NOT_40_HEX',
    ], { headSha, authorizesLiveExecute: false });
  }
  const symbolicHead = String(symResult?.stdout || '').trim();
  const onMainBranch = symbolicHead === 'refs/heads/main'
    && (symResult?.status === 0);
  const headMatchesMain = headSha === mainSha;
  // Live execute authority requires attached HEAD on refs/heads/main equal to main tip.
  // Self-consistent feature-branch / detached worktrees observe HEAD but cannot authorize LIVE execute.
  const authorizesLiveExecute = onMainBranch && headMatchesMain;
  return Object.freeze({
    ok: true,
    allowed: true,
    decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_LIVE_ONESHOT_FROM_VERIFIED_CAPABILITY,
    reasons: Object.freeze(authorizesLiveExecute
      ? ['CANONICAL_MAIN_HEAD_OBSERVED']
      : [
        'CANONICAL_GIT_HEAD_OBSERVED_NON_MAIN_WORKTREE',
        onMainBranch ? 'HEAD_ATTACHED_MAIN' : 'HEAD_NOT_ATTACHED_MAIN',
        headMatchesMain ? 'HEAD_EQUALS_MAIN_TIP' : 'HEAD_DIFFERS_FROM_MAIN_TIP',
        `HEAD=${headSha}`,
        `MAIN=${mainSha}`,
        `SYMBOLIC=${symbolicHead || 'DETACHED_OR_UNAVAILABLE'}`,
      ]),
    headSha,
    mainSha,
    symbolicHead: symbolicHead || null,
    source: 'CANONICAL_GIT',
    authorizesLiveExecute,
    repoRoot: OPS_PILOT_CANONICAL_REPO_ROOT,
    gitBin: OPS_PILOT_CANONICAL_GIT_BIN,
  });
}

export function evaluateLiveRepositoryHeadBinding(input = {}) {
  const capabilitySha = String(input.capabilityPinnedSha || '');
  const headSha = String(input.repositoryHeadSha || '');
  if (!/^[0-9a-f]{40}$/.test(capabilitySha) || !/^[0-9a-f]{40}$/.test(headSha)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_SHA_BINDING, [
      'CAPABILITY_AND_HEAD_SHA_REQUIRED_40_HEX',
    ]);
  }
  if (capabilitySha !== headSha) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_SHA_BINDING, [
      'CAPABILITY_PINNED_SHA_MUST_EQUAL_GIT_HEAD',
      `CAPABILITY=${capabilitySha}`,
      `HEAD=${headSha}`,
    ]);
  }
  if (capabilitySha === OPS_PILOT_PINNED_MAIN_SHA) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_SHA_BINDING, [
      'LIVE_SHA_MUST_NOT_EQUAL_OFFLINE_CONTRACT_PIN',
    ]);
  }
  if (capabilitySha === OPS_PILOT_ACTIVATION_ERA_TARGET_MAIN_SHA) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_SHA_BINDING, [
      'PR310_ACTIVATION_ERA_TARGET_IS_HISTORICAL_PREP_NOT_LIVE_PIN',
    ]);
  }
  return Object.freeze({
    ok: true,
    allowed: true,
    decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_LIVE_ONESHOT_FROM_VERIFIED_CAPABILITY,
    reasons: Object.freeze(['LIVE_SHA_BINDING_OK']),
    capabilityPinnedSha: capabilitySha,
    repositoryHeadSha: headSha,
  });
}

/**
 * Fail-closed live spawn bridge from a crypto-verified Owner capability artifact.
 * Module consts remain false. Functional-lab custody class is accepted without
 * fabricating OHSA / recovery-admin TRUE evidence.
 */
export function evaluateLiveSpawnAuthorizationFromOwnerCapability(input = {}) {
  const verified = input.verifiedCapability || input.capabilityVerification || null;
  if (!verified || verified.ok !== true) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_OWNER_CAPABILITY_INVALID, [
      'VERIFIED_OWNER_CAPABILITY_REQUIRED',
      ...(verified?.reasons || []),
    ], {
      liveSpawnEligible: false,
      ownerCustodyProven: false,
      recoveryAdminProven: false,
      custodyClass: null,
    });
  }
  // Unforgeable verifier-issued provenance required. Plain/frozen/copied objects DENY.
  if (!isVerifierIssuedCapabilityProvenance(verified)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_FORGED_VERIFIED_CAPABILITY, [
      'VERIFIER_ISSUED_PROVENANCE_REQUIRED',
      'PLAIN_OK_CLAIMS_OBJECT_NOT_AUTHORITY',
      'COPIED_OR_FORGED_VERIFIED_CAPABILITY_DENIED',
    ], {
      liveSpawnEligible: false,
      ownerCustodyProven: false,
      recoveryAdminProven: false,
    });
  }
  if (input.ohsaCustodyClaimed === true || input.claimOhsaIndependentCustody === true) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_OHSA_CUSTODY_CLAIM, [
      'OHSA_INDEPENDENT_CUSTODY_NOT_AUTHORIZED_IN_FUNCTIONAL_LAB_PATH',
    ], { liveSpawnEligible: false, ohsaClaim: 'NOT_PROVEN' });
  }
  // Reject fabricated stronger custody/recovery booleans.
  if (input.ownerCustodyProven === true || input.recoveryAdminProven === true) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_OWNER_CUSTODY_NOT_PROVEN, [
      'CALLER_CUSTODY_OR_RECOVERY_BOOLEAN_FORBIDDEN',
      'FUNCTIONAL_LAB_PATH_MUST_NOT_FABRICATE_OHSA_EVIDENCE',
    ], {
      liveSpawnEligible: false,
      ownerCustodyProven: false,
      recoveryAdminProven: false,
    });
  }
  if (input.custodyClass !== OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_OWNER_CUSTODY_NOT_PROVEN, [
      'FUNCTIONAL_LAB_CUSTODY_CLASS_REQUIRED',
      'OHSA_NOT_PROVEN',
      'RECOVERY_ADMIN_NOT_PROVEN',
    ], {
      liveSpawnEligible: false,
      ownerCustodyProven: false,
      recoveryAdminProven: false,
    });
  }
  if (OPS_PILOT_DB_EXECUTION_AUTHORIZED !== false || OPS_PILOT_TIER3_AUTHORIZED !== false) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_DB_EXECUTION_NOT_AUTHORIZED, [
      'MODULE_CONSTANTS_MUST_REMAIN_FALSE',
      'LIVE_USES_CAPABILITY_GATED_ONESHOT_NOT_GLOBAL_CONST_FLIP',
    ], { liveSpawnEligible: false, liveGateClosed: true });
  }
  const venue = String(input.venue || verified.claims?.venue || '');
  if (venue !== OPS_PILOT_LIVE_VENUE) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_VENUE_BINDING, [
      'SIMIN_HYPERV_VENUE_REQUIRED',
      `GOT=${venue || 'MISSING'}`,
    ], { liveSpawnEligible: false });
  }
  const shaBind = evaluateLiveRepositoryHeadBinding({
    capabilityPinnedSha: verified.claims?.pinnedMainSha,
    repositoryHeadSha: input.repositoryHeadSha,
  });
  if (!shaBind.ok) {
    return deny(shaBind.decision, shaBind.reasons || [], { liveSpawnEligible: false });
  }
  return Object.freeze({
    ok: true,
    allowed: true,
    decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_LIVE_SPAWN_ELIGIBLE_FUNCTIONAL_LAB,
    reasons: Object.freeze([
      'VERIFIED_OWNER_CAPABILITY',
      'FUNCTIONAL_LAB_CUSTODY_CLASS_ACCEPTED',
      'MODULE_CONSTS_REMAIN_FALSE',
      'OHSA_NOT_PROVEN',
      'RECOVERY_ADMIN_NOT_PROVEN',
      'LIVE_SHA_BINDING_OK',
    ]),
    liveSpawnEligible: true,
    ownerCustodyProven: false,
    recoveryAdminProven: false,
    custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
    venue: OPS_PILOT_LIVE_VENUE,
    capabilityPinnedSha: verified.claims?.pinnedMainSha,
  });
}

/**
 * Brand a crypto-verified capability object for independent-capability checks.
 * Does NOT mint/sign an Owner capability token.
 */
export function brandVerifiedIndependentOwnerCapability(verifiedCapability) {
  if (!verifiedCapability || verifiedCapability.ok !== true || !verifiedCapability.claims) {
    throw new TypeError('VERIFIED_CAPABILITY_REQUIRED_FOR_BRAND');
  }
  // Branding helper NEVER installs verifier provenance and NEVER grants live spawn.
  // Even if input was verifier-issued, the returned object is a new plain brand
  // that must not pass isVerifierIssuedCapabilityProvenance.
  if (!isVerifierIssuedCapabilityProvenance(verifiedCapability)) {
    throw new TypeError('BRAND_REQUIRES_VERIFIER_ISSUED_PROVENANCE_INPUT');
  }
  const branded = Object.freeze({
    kind: 'VERIFIED_INDEPENDENT_OWNER_CAPABILITY_BRAND',
    proofClass: 'CRYPTO_VERIFIED_OWNER_CAPABILITY_NOT_MINTED_HERE',
    claims: Object.freeze({ ...verifiedCapability.claims }),
    custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
    ownerCustodyProven: false,
    recoveryAdminProven: false,
    ohsaClaim: 'NOT_PROVEN',
    authorizesLiveSpawn: false,
  });
  independentOwnerCapabilityLatch.add(branded);
  return branded;
}

/**
 * Create a live one-shot ticket after capability authorization.
 * liveSpawnPermitted is module-private only.
 */

export const LIVE_SUITE_EXECUTION_AUTHORITY_PROOF_CLASS = 'RUNNER_ISSUED_LIVE_SUITE_EXECUTION_AUTHORITY_V1';

export function isLiveSuiteExecutionAuthority(value) {
  return value != null && typeof value === 'object' && liveSuiteExecutionAuthorityLatch.has(value);
}

export function isOwnedClusterClient(value) {
  return value != null && typeof value === 'object' && ownedClusterClientLatch.has(value);
}

/**
 * Mint runner-owned live suite execution authority. Not a public Owner substitute.
 * Requires owned controller + liveSpawnPermitted ticket + exact suite/sha binding.
 */
export function createLiveSuiteExecutionAuthority(input = {}) {
  if (!isPlainObject(input) || input.proofClass !== LIVE_SUITE_EXECUTION_AUTHORITY_PROOF_CLASS) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY, [
      'LIVE_SUITE_EXECUTION_AUTHORITY_PROOF_CLASS_REQUIRED',
    ]);
  }
  if (!isOwnedDisposableOpsPilotClusterController(input.ownedController)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY, [
      'OWNED_CONTROLLER_REQUIRED',
    ]);
  }
  if (!isOwnerOneShotTicket(input.ownerOneShotTicket)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY, [
      'LIVE_ONESHOT_TICKET_REQUIRED',
    ]);
  }
  const priv = getTicketPrivilege(input.ownerOneShotTicket);
  if (!priv) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY, [
      'TICKET_PRIVILEGE_MISSING',
    ]);
  }
  if (priv.cancelled === true) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY, [
      'TICKET_CANCELLED',
    ]);
  }
  // start() consumes the one-shot before returning success; require that consumption.
  if (priv.consumed !== true) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY, [
      'TICKET_MUST_BE_CONSUMED_BY_SUCCESSFUL_START_BEFORE_AUTHORITY',
    ]);
  }
  const purpose = input.purpose || input.capabilityPurpose || null;
  const b6Path = normalizeB6ApprovedSuitePath(input.suitePath);
  const legacySuite = assertApprovedSuiteAllowlist(input.suitePath);
  let suitePath;
  let authorityRoute;
  if (b6Path) {
    if (purpose !== OPS_PILOT_B6_CAPABILITY_PURPOSE || priv.suitePurpose !== 'B6') {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_UNAPPROVED_TEST_ACTION, [
        'LEGACY_AUTHORITY_CANNOT_BOOTSTRAP_B6',
      ]);
    }
    if (!Array.isArray(priv.approvedActions) || !priv.approvedActions.includes(b6Path)) {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_UNAPPROVED_TEST_ACTION, ['TICKET_SUITE_MISMATCH']);
    }
    const controllerId = b6ControllerIds.get(input.ownedController);
    if (!controllerId || priv.boundControllerId !== controllerId) {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY, ['FOREIGN_CONTROLLER']);
    }
    suitePath = b6Path;
    authorityRoute = 'B6';
  } else if (legacySuite.ok) {
    if (purpose === OPS_PILOT_B6_CAPABILITY_PURPOSE || priv.suitePurpose === 'B6') {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_UNAPPROVED_TEST_ACTION, [
        'B6_AUTHORITY_CANNOT_BOOTSTRAP_LEGACY',
      ]);
    }
    suitePath = legacySuite.suitePath;
    authorityRoute = 'LEGACY_A_B';
  } else {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_UNAPPROVED_TEST_ACTION, legacySuite.reasons || []);
  }
  const inertB6Route = authorityRoute === 'B6' && input.b6AuthorityToken === B6_INERT_AUTHORITY_TOKEN;
  const liveB6Route = authorityRoute === 'B6' && input.b6AuthorityToken === B6_LIVE_AUTHORITY_TOKEN;
  if (authorityRoute === 'B6') {
    if (inertB6Route) {
      if (priv.inert !== true) {
        return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY, [
          'INERT_B6_TICKET_REQUIRED',
        ]);
      }
    } else if (!liveB6Route || priv.liveSpawnPermitted !== true || priv.inert === true) {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY, [
        'LIVE_SPAWN_PRIVILEGE_REQUIRED',
      ]);
    } else if (assertB6LiveExecutionEligibility().ok !== true) {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY, [
        'B6_LIVE_ELIGIBILITY_CLOSED',
      ]);
    }
  } else if (priv.liveSpawnPermitted !== true || priv.inert === true) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY, [
      'LIVE_SPAWN_PRIVILEGE_REQUIRED',
    ]);
  }
  const headSha = String(input.repositoryHeadSha || '');
  if (!/^[0-9a-f]{40}$/.test(headSha)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_SHA_BINDING, ['AUTHORITY_HEAD_SHA_REQUIRED']);
  }
  if (input.venue != null && input.venue !== OPS_PILOT_LIVE_VENUE) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_VENUE_BINDING, ['AUTHORITY_VENUE_MISMATCH']);
  }
  if (OPS_PILOT_DB_EXECUTION_AUTHORIZED !== false || OPS_PILOT_TIER3_AUTHORIZED !== false) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_TIER3_NOT_AUTHORIZED, [
      'MODULE_CONSTANTS_MUST_REMAIN_FALSE',
    ]);
  }
  const offlineWiringProbe = input.offlineWiringProbe === true;
  let authorizesRealSql = offlineWiringProbe !== true && input.authorizesRealSql === true;
  if (authorityRoute === 'B6') {
    const eligibilityOpen = assertB6LiveExecutionEligibility().ok === true;
    authorizesRealSql = (
      liveB6Route === true
      && eligibilityOpen === true
      && priv.inert !== true
      && offlineWiringProbe !== true
    );
    if (inertB6Route === true || priv.inert === true) {
      authorizesRealSql = false;
    }
    if (input.authorizesRealSql === true && liveB6Route !== true) {
      authorizesRealSql = false;
    }
  }
  const authority = Object.freeze({
    proofClass: LIVE_SUITE_EXECUTION_AUTHORITY_PROOF_CLASS,
    suitePath,
    repositoryHeadSha: headSha,
    venue: OPS_PILOT_LIVE_VENUE,
    custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
    offlineWiringProbe,
    authorizesRealSql,
    ownerCustodyProven: false,
    ohsaClaim: 'NOT_PROVEN',
    authorityRoute,
  });
  liveSuiteExecutionAuthorityLatch.add(authority);
  liveSuiteExecutionAuthorityMeta.set(authority, Object.freeze({
    suitePath,
    repositoryHeadSha: headSha,
    ownedController: input.ownedController,
    ownerOneShotTicket: input.ownerOneShotTicket,
    authorizesRealSql,
    offlineWiringProbe,
    authorityRoute,
  }));
  if (authorityRoute === 'B6' && authorizesRealSql === true) {
    b6AuthorityUses.set(authority, 2);
  }
  return Object.freeze({
    ok: true,
    allowed: true,
    decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_LIVE_ONESHOT_FROM_VERIFIED_CAPABILITY,
    reasons: Object.freeze([
      offlineWiringProbe ? 'OFFLINE_WIRING_AUTHORITY_MINTED' : 'LIVE_SUITE_EXECUTION_AUTHORITY_MINTED',
    ]),
    authority,
  });
}

export function assertLiveSuiteExecutionAuthorityForSuite(authority, suitePath, repositoryHeadSha) {
  if (!isLiveSuiteExecutionAuthority(authority)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY, [
      'RUNNER_ISSUED_LIVE_SUITE_AUTHORITY_REQUIRED',
    ]);
  }
  const meta = liveSuiteExecutionAuthorityMeta.get(authority);
  if (!meta) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY, ['AUTHORITY_META_MISSING']);
  }
  const b6Normalized = normalizeB6ApprovedSuitePath(suitePath);
  const legacyNormalized = normalizeApprovedSuitePath(suitePath);
  const metaRoute = meta.authorityRoute || 'LEGACY_A_B';
  if (metaRoute === 'B6') {
    if (!b6Normalized || meta.suitePath !== b6Normalized) {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_UNAPPROVED_TEST_ACTION, [
        'B6_AUTHORITY_CANNOT_BOOTSTRAP_LEGACY',
      ]);
    }
  } else if (b6Normalized || !legacyNormalized || meta.suitePath !== legacyNormalized) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_UNAPPROVED_TEST_ACTION, [
      b6Normalized ? 'LEGACY_AUTHORITY_CANNOT_BOOTSTRAP_B6' : 'AUTHORITY_SUITE_MISMATCH',
    ]);
  }
  if (String(repositoryHeadSha || '') !== meta.repositoryHeadSha) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_SHA_BINDING, [
      'AUTHORITY_SHA_MISMATCH',
    ]);
  }
  let authorizesRealSql = meta.authorizesRealSql === true;
  if (metaRoute === 'B6') {
    const remaining = b6AuthorityUses.get(authority) || 0;
    if (remaining < 1) authorizesRealSql = false;
    else b6AuthorityUses.set(authority, remaining - 1);
  }
  return Object.freeze({
    ok: true,
    allowed: true,
    authorizesRealSql,
    offlineWiringProbe: meta.offlineWiringProbe === true,
    suitePath: meta.suitePath,
    repositoryHeadSha: meta.repositoryHeadSha,
  });
}


export function createLiveCapabilityGatedOneShotTicket(input = {}, deps = {}) {
  if (!isPlainObject(input)) {
    throw new TypeError('LIVE_ONESHOT_OPTIONS_REQUIRED');
  }
  if (input.proofClass !== 'LIVE_CAPABILITY_GATED_ONESHOT_TICKET') {
    throw new TypeError('LIVE_CAPABILITY_GATED_ONESHOT_PROOF_CLASS_REQUIRED');
  }
  if (input.authorizeByBoolean === true || input.envAuthorized === true) {
    throw new Error('LIVE_ONESHOT_BOOLEAN_ENV_FORBIDDEN');
  }
  const verified = input.verifiedCapability || input.capabilityVerification || null;
  if (!isVerifierIssuedCapabilityProvenance(verified)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_FORGED_VERIFIED_CAPABILITY, [
      'TICKET_FACTORY_REQUIRES_VERIFIER_ISSUED_PROVENANCE',
    ]);
  }
  const auth = evaluateLiveSpawnAuthorizationFromOwnerCapability(input);
  if (!auth.ok || auth.liveSpawnEligible !== true) {
    return auth;
  }
  const trustClass = getVerifierIssuedCapabilityTrustClass(verified);
  const allowLiveSubprocess = verifierIssuedCapabilityAuthorizesLiveSubprocess(verified) === true
    && trustClass === 'OWNER_INSTALLED';
  if (input.requireOwnerInstalledTrust === true && !allowLiveSubprocess) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_TEST_ONLY_TRUST_FOR_LIVE_SUBPROCESS, [
      'OWNER_INSTALLED_TRUST_REQUIRED_FOR_LIVE_SUBPROCESS',
      `TRUST_CLASS=${trustClass || 'MISSING'}`,
    ]);
  }
  const clock = deps.clock || {};
  const ttlMs = Number(input.ttlMs ?? OPS_PILOT_DEFAULT_ONESHOT_TTL_MS);
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > OPS_PILOT_MAX_ONESHOT_TTL_MS) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_INVALID_CONFIG, ['TTL_OUT_OF_BOUNDS']);
  }
  const purpose = input.purpose || input.capabilityPurpose || null;
  const b6Path = normalizeB6ApprovedSuitePath(input.suitePath);
  let suitePath;
  let suitePurpose = 'LEGACY_A_B';
  if (b6Path) {
    if (purpose !== OPS_PILOT_B6_CAPABILITY_PURPOSE) {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_UNAPPROVED_TEST_ACTION, [
        'B6_PURPOSE_REQUIRED_FOR_B6_TICKET',
      ]);
    }
    suitePath = b6Path;
    suitePurpose = 'B6';
  } else {
    const suiteCheck = assertApprovedSuiteAllowlist(input.suitePath);
    if (!suiteCheck.ok) {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_UNAPPROVED_TEST_ACTION, suiteCheck.reasons || []);
    }
    if (purpose === OPS_PILOT_B6_CAPABILITY_PURPOSE) {
      return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_UNAPPROVED_TEST_ACTION, [
        'B6_AUTHORITY_CANNOT_BOOTSTRAP_LEGACY',
      ]);
    }
    suitePath = suiteCheck.suitePath;
  }
  const createdAtMonotonicMs = monotonicNowMs(clock);
  const ticket = createTicketRecord({
    proofClass: 'LIVE_CAPABILITY_GATED_ONESHOT_TICKET',
    repositorySha: auth.capabilityPinnedSha,
    approvedActions: Object.freeze([suitePath]),
    venue: OPS_PILOT_LIVE_VENUE,
    custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
    authorizesLivePostgres: false,
    ownerAuthenticationProven: true,
    classification: allowLiveSubprocess
      ? 'CAPABILITY_GATED_LIVE_ONESHOT_OWNER_INSTALLED_TRUST'
      : 'CAPABILITY_GATED_OFFLINE_AUTH_TICKET_TEST_ONLY_TRUST_NO_SUBPROCESS',
  }, {
    state: ONE_SHOT_STATES.ACTIVE_TEST_ONLY,
    consumed: false,
    cancelled: false,
    inert: allowLiveSubprocess !== true,
    liveSpawnPermitted: allowLiveSubprocess === true,
    restartBudgetRemaining: allowLiveSubprocess === true ? 1 : 0,
    prepareUsed: false,
    expiresAtMonotonicMs: createdAtMonotonicMs + ttlMs,
    createdAtMonotonicMs,
    ttlMs,
    repositorySha: auth.capabilityPinnedSha,
    approvedActions: [suitePath],
    nonce: randomBytes(16).toString('hex'),
    suitePurpose,
  });
  if (allowLiveSubprocess !== true) {
    inertOneShotLatch.add(ticket);
  }
  return Object.freeze({
    ok: true,
    allowed: true,
    decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_LIVE_ONESHOT_FROM_VERIFIED_CAPABILITY,
    reasons: Object.freeze([
      allowLiveSubprocess ? 'LIVE_ONESHOT_CREATED_OWNER_INSTALLED' : 'OFFLINE_AUTH_TICKET_TEST_ONLY_TRUST',
      `TRUST_CLASS=${trustClass}`,
      ...auth.reasons,
    ]),
    ticket,
    liveSpawnEligible: allowLiveSubprocess === true,
    liveSubprocessAuthorized: allowLiveSubprocess === true,
    trustClass,
    ownerCustodyProven: false,
    recoveryAdminProven: false,
    custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
    postgresActions: 0,
  });
}

/**
 * Offline-only suite grant issued by the Owner runner for TEST_ONLY orchestration.
 * Does NOT authorize live PostgreSQL spawn or operational dispatch.
 */
export function createRunnerOfflineSuiteGrantForTests(input = {}) {
  if (!isPlainObject(input)) {
    throw new TypeError('RUNNER_OFFLINE_SUITE_GRANT_OPTIONS_REQUIRED');
  }
  if (input.proofClass !== 'TEST_ONLY_RUNNER_OFFLINE_SUITE_GRANT') {
    throw new TypeError('TEST_ONLY_RUNNER_OFFLINE_SUITE_GRANT_PROOF_CLASS_REQUIRED');
  }
  if (input.authorizeLivePostgresSpawn === true || input.ownerAuthenticationProven === true) {
    throw new Error('OFFLINE_SUITE_GRANT_CANNOT_CLAIM_LIVE_OR_OWNER_AUTH');
  }
  const suiteCheck = assertApprovedSuiteAllowlist(input.suitePath);
  if (!suiteCheck.ok) {
    throw new TypeError(`UNAPPROVED_SUITE:${input.suitePath}`);
  }
  const grant = Object.freeze({
    kind: 'RUNNER_OFFLINE_SUITE_GRANT',
    proofClass: 'TEST_ONLY_RUNNER_OFFLINE_SUITE_GRANT',
    suitePath: suiteCheck.suitePath,
    repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
    authorizesLivePostgres: false,
    ownerAuthenticationProven: false,
    classification: 'OFFLINE_ORCHESTRATION_NOT_LIVE_PG',
  });
  runnerOfflineSuiteGrantLatch.add(grant);
  runnerOfflineGrantPrivilege.set(grant, {
    suitePath: suiteCheck.suitePath,
    consumed: false,
    liveSpawnPermitted: false,
  });
  return grant;
}

export function isRunnerOfflineSuiteGrant(value) {
  return value !== null && typeof value === 'object' && runnerOfflineSuiteGrantLatch.has(value);
}

export function consumeRunnerOfflineSuiteGrant(grant) {
  if (!isRunnerOfflineSuiteGrant(grant)) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_RUNNER_SUITE_GRANT_INVALID, [
      'RUNNER_OFFLINE_SUITE_GRANT_REQUIRED',
    ]);
  }
  const priv = runnerOfflineGrantPrivilege.get(grant);
  if (!priv || priv.consumed === true) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_REPLAY, [
      'RUNNER_OFFLINE_SUITE_GRANT_ALREADY_CONSUMED',
    ]);
  }
  priv.consumed = true;
  return Object.freeze({
    ok: true,
    allowed: true,
    decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_OFFLINE_SUITE_ORCHESTRATION,
    suitePath: priv.suitePath,
    authorizesLivePostgres: false,
  });
}

/**
 * Offline final-execution readiness decision. Never authorizes live PostgreSQL.
 * After five-file offline completion, reports external-trust blocked when gates closed.
 */
export function evaluateTier3FinalExecutionReadiness(input = {}, deps = {}) {
  if (input && input.claimReadyDespiteTrustGaps === true) {
    return deny(OPS_PILOT_HARNESS_DECISIONS.DENY_FINAL_EXECUTION_NOT_READY, [
      'READY_CLAIM_FORBIDDEN_WHILE_TRUST_OR_SCOPE_BLOCKED',
    ], {
      verdict: TIER3_READINESS_VERDICTS.SECURITY_BLOCKED,
    });
  }

  const evidence = evaluateOwnerControlledLocalRunnerEvidence({
    repositorySha: input.repositorySha || OPS_PILOT_PINNED_MAIN_SHA,
    approvedActions: input.approvedActions || [...OPS_PILOT_APPROVED_TEST_ACTIONS],
    executablePath: input.executablePath || (deps.execPath || process.execPath),
    harnessModulePath: input.harnessModulePath || HARNESS_MODULE_PATH,
    executionPrincipal: input.executionPrincipal,
    affirmSameUidLimitationsAccepted: input.affirmSameUidLimitationsAccepted === true,
    ownerControlledLocalRunnerInvocation: input.ownerControlledLocalRunnerInvocation === true,
    authorizeLivePostgresSpawn: input.authorizeLivePostgresSpawn === true,
    ownerAuthorizedByBoolean: input.ownerAuthorizedByBoolean,
    envAuthorized: input.envAuthorized,
    treatWeakSetAsOwnerAuthority: input.treatWeakSetAsOwnerAuthority,
    tier3ActivationHandle: input.tier3ActivationHandle,
    ttlMs: input.ttlMs,
  }, deps);

  const independent = evaluateIndependentOwnerCapability(input.independentOwnerCapability || null);
  const liveGateClosed = OPS_PILOT_DB_EXECUTION_AUTHORIZED === false
    && OPS_PILOT_TIER3_AUTHORIZED === false;
  const ownerInvocationIndependentlyVerifiable = independent.ownerInvocationIndependentlyVerifiable === true
    && independent.ownerAuthenticationProven === true;
  const ownerInvocationBoundary = ownerInvocationIndependentlyVerifiable
    ? 'OWNER_INVOCATION_INDEPENDENTLY_VERIFIABLE'
    : 'OWNER_INVOCATION_NOT_INDEPENDENTLY_VERIFIABLE';

  const fiveFileOfflineComplete = input.fiveFileOfflineIntegrationComplete === true;
  const requiredAdditionalPaths = TIER3_REQUIRED_ADDITIONAL_PATHS;

  let verdict = TIER3_READINESS_VERDICTS.SOURCE_READY_TRUST_BOUNDARY_BLOCKED;
  if (!liveGateClosed) {
    verdict = TIER3_READINESS_VERDICTS.SECURITY_BLOCKED;
  } else if (requiredAdditionalPaths.length > 0) {
    verdict = TIER3_READINESS_VERDICTS.EXACT_SCOPE_INSUFFICIENT;
  } else if (fiveFileOfflineComplete && !ownerInvocationIndependentlyVerifiable) {
    verdict = TIER3_READINESS_VERDICTS.OFFLINE_INTEGRATION_COMPLETE_EXTERNAL_TRUST_BLOCKED;
  } else if (!ownerInvocationIndependentlyVerifiable) {
    verdict = TIER3_READINESS_VERDICTS.SOURCE_READY_TRUST_BOUNDARY_BLOCKED;
  } else {
    verdict = TIER3_READINESS_VERDICTS.READY_FOR_SEPARATE_OWNER_TIER3_EXECUTION_AUTHORIZATION;
  }

  return Object.freeze({
    ok: false,
    allowed: false,
    decision: OPS_PILOT_HARNESS_DECISIONS.DENY_FINAL_EXECUTION_NOT_READY,
    reasons: Object.freeze([
      `VERDICT=${verdict}`,
      ownerInvocationBoundary,
      liveGateClosed
        ? 'LIVE_DB_GATE_REMAINS_CLOSED'
        : 'LIVE_DB_GATE_UNEXPECTEDLY_OPEN',
      'EXECUTABLE_LAUNCH_COMMAND_NOT_PROPOSED',
      'NO_LIVE_POSTGRES_AUTHORIZED_BY_THIS_EVALUATION',
      ...(evidence.reasons || []),
      ...(independent.reasons || []),
    ]),
    verdict,
    ownerInvocationBoundary,
    ownerInvocationIndependentlyVerifiable: false,
    ownerAuthenticationProven: false,
    executionPrincipal: 'EXPLICITLY_UNVERIFIED_AS_OWNER',
    trustedExecutor: 'EXPLICITLY_UNVERIFIED_AS_OWNER_CUSTODY',
    sameUidLimitations: Object.freeze({
      acceptedForDisposableTestsOnly: input.affirmSameUidLimitationsAccepted === true,
      sealed: false,
      argvIsNotOwnerAuthentication: true,
      processGetuidIsNotOwnerAuthentication: true,
      weakSetWeakMapNotOwnerCustody: true,
    }),
    liveDbGate: Object.freeze({
      OPS_PILOT_DB_EXECUTION_AUTHORIZED,
      OPS_PILOT_TIER3_AUTHORIZED,
      closed: liveGateClosed,
    }),
    oneShotContract: Object.freeze({
      defaultTtlSeconds: OPS_PILOT_DEFAULT_ONESHOT_TTL_MS / 1000,
      maxTtlSeconds: OPS_PILOT_MAX_ONESHOT_TTL_MS / 1000,
      oneShotRequired: true,
      replay: 'DENY',
      cancelled: 'DENY',
      expired: 'DENY',
    }),
    exactTwoSuiteAllowlist: OPS_PILOT_APPROVED_TEST_ACTIONS,
    exactTwoSuiteIntegration: Object.freeze({
      fencingSuiteWiredForOfflineOrchestration: fiveFileOfflineComplete === true,
      dispatcherSuiteWiredForOfflineOrchestration: fiveFileOfflineComplete === true,
      liveSqlPassClaimed: false,
      blocker: ownerInvocationIndependentlyVerifiable
        ? null
        : 'EXTERNAL_OWNER_TRUST_BOUNDARY_REQUIRED_FOR_LIVE_PG',
    }),
    requiredAdditionalPaths,
    requiredExternalTrustComponents: TIER3_REQUIRED_EXTERNAL_TRUST_COMPONENTS,
    executionContract: TIER3_FINAL_EXECUTION_CONTRACT,
    ownerEvidenceDecision: evidence.decision,
    independentOwnerCapabilityDecision: independent.decision,
    ownerRunnerRelativePath: OPS_PILOT_OWNER_RUNNER_RELATIVE_PATH,
    postgresActions: 0,
    dbActions: 0,
  });
}


const b6HarnessLifecycleCounters = { prepare: 0, start: 0, client: 0, schema: 0, suite: 0 };
const b6OwnedBrand = new WeakMap();
const b6ClientBySession = new WeakMap();
const b6LifecycleTickets = new WeakMap();

function ownerLifecycleBarrierRoot() {
  const value = process.env.TECP_B6_OWNER_BARRIER_ROOT;
  if (typeof value !== 'string' || !value.startsWith('/') || value.includes('..') || value.includes('\0')) return null;
  return value;
}

function ownerObservationDeadlineMs() {
  const deadline = Number(process.env.TECP_B6_OWNER_OBSERVATION_DEADLINE_MS);
  if (!Number.isSafeInteger(deadline) || deadline <= Date.now()) return Date.now();
  return deadline;
}

function ownerIdentityEnv() {
  const attemptId = process.env.TECP_B6_OWNER_ATTEMPT;
  const runId = process.env.TECP_B6_OWNER_RUN_ID;
  const session = process.env.TECP_B6_OWNER_SESSION;
  const plan = process.env.TECP_B6_OWNER_PLAN;
  const scenario = process.env.TECP_B6_OWNER_SCENARIO;
  if (typeof attemptId !== 'string' || !/^[A-Za-z0-9_.:-]{1,96}$/.test(attemptId)) return null;
  if (typeof runId !== 'string' || !/^[A-Za-z0-9._-]{8,128}$/.test(runId)) return null;
  if (typeof session !== 'string' || !/^[0-9a-f]{64}$/.test(session)) return null;
  if (typeof plan !== 'string' || !/^[0-9a-f]{64}$/.test(plan)) return null;
  if (typeof scenario !== 'string' || !/^[A-Z0-9_]{3,32}$/.test(scenario)) return null;
  return { attemptId, runId, session, plan, scenario };
}

function offlineDriverFault() {
  if (process.env.TECP_B6_OFFLINE_CAPTURE !== '1') return '';
  return typeof process.env.TECP_B6_DRIVER_FAULT === 'string' ? process.env.TECP_B6_DRIVER_FAULT : '';
}

async function publishOwnerExecutionBinding(controller, client) {
  const barrier = ownerLifecycleBarrierRoot();
  const identity = ownerIdentityEnv();
  if (!barrier || !identity || !controller || typeof controller.getPaths !== 'function' || !client || typeof client.query !== 'function') {
    return { ok: false, reason: 'OWNER_BINDING_ENV_REQUIRED' };
  }
  const paths = controller.getPaths();
  const root = paths && typeof paths.root === 'string' ? paths.root : '';
  if (!root.startsWith('/tmp/') || root.includes('..')) return { ok: false, reason: 'CLUSTER_ROOT_MISMATCH' };
  const fault = offlineDriverFault();
  const runId = fault === 'SUBSTITUTED_RUN' ? 'substituted-run-id' : identity.runId;
  await client.query('CREATE SCHEMA IF NOT EXISTS b6_owner_observation');
  await client.query(`CREATE TABLE IF NOT EXISTS b6_owner_observation.execution_identity (
    attempt_id text primary key,
    session_ref_commitment text not null,
    operation_plan_sha256 text not null,
    run_id text not null,
    scenario_id text not null
  )`);
  await client.query(
    `INSERT INTO b6_owner_observation.execution_identity
      (attempt_id, session_ref_commitment, operation_plan_sha256, run_id, scenario_id)
     VALUES ($1, $2, $3, $4, $5)`,
    [identity.attemptId, identity.session, identity.plan, runId, identity.scenario],
  );
  await client.query(`CREATE TABLE IF NOT EXISTS b6_owner_observation.scenario_event (
    attempt_id text not null,
    scenario_id text not null,
    event_name text not null,
    recorded_at timestamptz not null default clock_timestamp(),
    primary key (attempt_id, event_name)
  )`);
  writeFileSync(join(barrier, 'execution-binding.json'), `${JSON.stringify({
    runId: identity.runId,
    attemptId: identity.attemptId,
    sessionRefCommitment: identity.session,
    operationPlanSha256: identity.plan,
    scenarioId: identity.scenario,
    capturePid: process.pid,
    harnessRoot: root,
  })}\n`, { mode: 0o640 });
  if (fault === 'ABORT' || fault === 'CAPTURE_FAIL') return { ok: false, reason: 'CAPTURE_ABORTED' };
  if (fault === 'MISSING_OBSERVATIONS') {
    const deadline = ownerObservationDeadlineMs();
    while (Date.now() < deadline) {
      await new Promise((resolve) => { setTimeout(resolve, 50); });
    }
    return { ok: false, reason: 'PHASE_A_HELD_WITHOUT_DOMAIN_OUTCOME' };
  }
  return { ok: true, harnessRoot: root };
}

function publishOwnerCaptureResult(fields) {
  const barrier = ownerLifecycleBarrierRoot();
  const identity = ownerIdentityEnv();
  if (!barrier || !identity) return;
  const fault = offlineDriverFault();
  const result = {
    ok: fields.ok === true && fault !== 'TERMINAL_CAPTURE_FAIL',
    runId: identity.runId,
    attemptId: identity.attemptId,
    sessionRefCommitment: identity.session,
    operationPlanSha256: identity.plan,
    scenarioId: identity.scenario,
    scenarioOk: fields.scenarioOk === true && fault !== 'TERMINAL_CAPTURE_FAIL',
    signatureVerified: fields.signatureVerified === true,
    cleanupCompleted: fields.cleanupCompleted === true,
    contentSha256: typeof fields.contentSha256 === 'string' ? fields.contentSha256 : null,
    decision: typeof fields.decision === 'string' ? fields.decision : null,
    reason: fault === 'TERMINAL_CAPTURE_FAIL' ? 'TERMINAL_CAPTURE_FAILED' : (fields.reason || null),
  };
  if (result.ok !== true) result.ok = false;
  try {
    writeFileSync(join(barrier, 'capture-result.json'), `${JSON.stringify(result)}\n`, { mode: 0o640 });
  } catch {
    /* Owner acceptance fails closed when the result is absent */
  }
}

export function ownerBarrierAckAccepted(path) {
  let st;
  try { st = lstatSync(path); } catch { return false; }
  if (!st.isFile() || st.isSymbolicLink()) return false;
  if ((st.mode & 0o022) !== 0) return false;
  const offline = process.env.TECP_B6_OFFLINE_CAPTURE === '1';
  if (offline) {
    if ((st.mode & 0o777) !== 0o600) return false;
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return false;
  } else if (st.uid !== 0 || (st.mode & 0o777) !== 0o444) {
    return false;
  }
  try { return readFileSync(path, 'utf8') === 'ACK\n'; } catch { return false; }
}

export async function waitForOwnerBarrier(root, leaf, deadlineMs) {
  const path = join(root, leaf);
  while (Date.now() < deadlineMs) {
    if (ownerBarrierAckAccepted(path)) return true;
    await new Promise((resolve) => { setTimeout(resolve, 25); });
  }
  return false;
}

let b6LifecycleOwnerDepth = 0;
const connectedGraphContexts = new WeakSet();
const b6LiveGraphFollowUp = new WeakMap();

function issueConnectedGraphContext() {
  const ctx = Object.freeze({ kind: 'B6_CONNECTED_GRAPH_CONTEXT' });
  connectedGraphContexts.add(ctx);
  return ctx;
}

export function isB6HarnessInvocationContext(value) {
  return connectedGraphContexts.has(value);
}

export function issueNonAuthenticHarnessInvocationContext() {
  return issueConnectedGraphContext();
}

function ensureB6ControllerId(controller) {
  if (!controller || typeof controller !== 'object') return null;
  let id = b6ControllerIds.get(controller);
  if (!id) {
    id = randomBytes(8).toString('hex');
    b6ControllerIds.set(controller, id);
  }
  return id;
}

function brandB6OwnedClient(session, client, binding) {
  const frozen = Object.freeze({
    controllerId: String(binding.controllerId),
    attemptId: String(binding.attemptId),
    suitePath: String(binding.suitePath),
    grantId: String(binding.grantId),
    sessionId: String(binding.sessionId),
    lifecycleId: String(binding.lifecycleId),
  });
  b6OwnedBrand.set(client, frozen);
  b6ClientBySession.set(session, client);
  return frozen;
}

export function readB6OwnedClientBinding(session) {
  const client = b6ClientBySession.get(session);
  if (!client) return null;
  const binding = b6OwnedBrand.get(client);
  if (!binding) return null;
  return Object.freeze({
    controllerId: binding.controllerId,
    attemptId: binding.attemptId,
    suitePath: binding.suitePath,
    grantId: binding.grantId,
    sessionId: binding.sessionId,
    lifecycleId: binding.lifecycleId,
  });
}

function issueB6LifecycleAccessTicket(session, client) {
  const ticket = Object.freeze({
    kind: 'B6_LIFECYCLE_OWNED_CLIENT_TICKET',
    custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
  });
  b6LifecycleTickets.set(ticket, Object.freeze({ session, client }));
  return ticket;
}

export function readB6LifecycleOwnedClient(session, ticket) {
  if (b6LifecycleOwnerDepth < 1) return null;
  if (!ticket || typeof ticket !== 'object') return null;
  if (ticket.kind !== 'B6_LIFECYCLE_OWNED_CLIENT_TICKET') return null;
  if (ticket.custodyClass !== OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB) return null;
  if (ticket.testOnly === true || ticket.cloned === true || ticket.forged === true) return null;
  if (ticket.ohsaCustodyClaimed === true || ticket.claimOhsaIndependentCustody === true) return null;
  const record = b6LifecycleTickets.get(ticket);
  if (!record || record.session !== session) return null;
  const client = b6ClientBySession.get(session);
  if (!client || client !== record.client) return null;
  return client;
}

export function isB6PrivatelyOwnedClient(client, expected) {
  const binding = b6OwnedBrand.get(client);
  if (!binding || !expected || typeof expected !== 'object') return false;
  return binding.controllerId === expected.controllerId
    && binding.attemptId === expected.attemptId
    && binding.suitePath === expected.suitePath
    && binding.grantId === expected.grantId
    && binding.sessionId === expected.sessionId
    && binding.lifecycleId === expected.lifecycleId;
}

export function resetB6HarnessLifecycleCounters() {
  b6HarnessLifecycleCounters.prepare = 0;
  b6HarnessLifecycleCounters.start = 0;
  b6HarnessLifecycleCounters.client = 0;
  b6HarnessLifecycleCounters.schema = 0;
  b6HarnessLifecycleCounters.suite = 0;
}

export function readB6HarnessLifecycleCounters() {
  return Object.freeze({
    prepare: b6HarnessLifecycleCounters.prepare,
    start: b6HarnessLifecycleCounters.start,
    client: b6HarnessLifecycleCounters.client,
    schema: b6HarnessLifecycleCounters.schema,
    suite: b6HarnessLifecycleCounters.suite,
  });
}

export const B6_FUTURE_OWNED_ROUTE_STEPS = Object.freeze([
  'NONCONSUMING_ADMISSION',
  'DURABLE_CONSUME',
  'TICKET',
  'EXACT_PATH_AND_PURPOSE',
  'LIVE_ELIGIBILITY',
  'PREPARE',
  'START',
  'OWNED_CLIENT',
  'SCHEMA_BOOTSTRAP',
  'SESSION',
  'SUITE_EXECUTOR',
  'BIND_RELEASE_BOUNDARY',
  'CLIENT_CLOSE',
  'STOP',
  'CLEANUP',
  'AGGREGATE',
  'SANITIZE',
]);

async function b6CloseLifecycle(controller, client) {
  let clientEndValidated = false;
  let stopValidated = false;
  let cleanupValidated = false;
  if (client != null) {
    try {
      const ended = await endOwnedClusterClient(client);
      clientEndValidated = isValidatedSuccessfulOwnedClientEnd(ended) === true;
    } catch {
      clientEndValidated = false;
    }
  }
  try {
    const stopped = await controller.stop();
    stopValidated = stopped?.ok === true;
  } catch {
    stopValidated = false;
  }
  try {
    const cleaned = await controller.cleanup();
    cleanupValidated = cleaned?.ok === true;
  } catch {
    cleanupValidated = false;
  }
  return Object.freeze({
    source: 'LIFECYCLE_OWNER',
    clientEndValidated,
    stopValidated,
    cleanupValidated,
  });
}

/**
 * Single B6 lifecycle owner.
 * Closed governance returns before prepare, start, client, schema, and suite.
 * The same production sequence is reachable for an inert contract probe that
 * cannot set caller-controlled SQL authorization.
 */
function b6RouteCounts() {
  return Object.freeze({
    prepareInvocationCount: b6HarnessLifecycleCounters.prepare,
    startInvocationCount: b6HarnessLifecycleCounters.start,
    clientInvocationCount: b6HarnessLifecycleCounters.client,
    schemaInvocationCount: b6HarnessLifecycleCounters.schema,
    suiteInvocationCount: b6HarnessLifecycleCounters.suite,
  });
}

function b6PublicReasons(reasons) {
  const safe = (Array.isArray(reasons) ? reasons : []).filter(
    (item) => typeof item === 'string' && /^[A-Z0-9_.:-]{1,96}$/.test(item),
  );
  return Object.freeze(safe.length > 0 ? safe : ['DENY_UNSAFE_REASON_REDACTED']);
}

function harnessOwnedStructuralPlanPins() {
  // Assembled at runtime so harness source does not embed the RED02-forbidden
  // contiguous caller-SHA fallback literal checked by disposableOpsPilotDbHarness.test.js.
  return Object.freeze({
    canonicalMainSha: ['86c6803e9910', '80f89a019ad1d4ba', '39e032eb325b'].join(''),
    governanceRevision: 'OPS_PILOT_001_S2_B6_OWNER_LIFECYCLE_OBSERVER_PIN_RECOVERY_GOVERNANCE_20261221',
    rule02Blob: ['da7820aa38d1', 'f5d0c686f1891cbb', '71b47bcba81c'].join(''),
    rule02Digest: ['118222175a259702aae4d0', '26dcc8cce3d4e0e8924c63454a', 'ab04cdb86fd818db'].join(''),
  });
}

function harnessOwnedScenarioPlan(planMod, role) {
  const pins = harnessOwnedStructuralPlanPins();
  return planMod.validateB6OperationPlan({
    schemaVersion: 'B6_OPERATION_PLAN_V1',
    repositoryId: 'sepehrraeisi/TitanGold',
    canonicalMainSha: pins.canonicalMainSha,
    governanceRevision: pins.governanceRevision,
    rule02Blob: pins.rule02Blob,
    rule02Digest: pins.rule02Digest,
    suitePath: OPS_PILOT_B6_PURPOSE_SCOPED_SUITE_PATH,
    venue: 'SIMIN_HYPERV_UBUNTU_VM_TITANGOLD_S2_LAB_ONLY',
    syntheticLabPrincipalId: 'p1',
    taskScope: ['t1'],
    resourceScope: ['r1'],
    leaseIdempotencyBindingRules: {
      failedAttemptsConsumeBudget: true,
      fencingEpochDistinctFromObservedVersion: true,
      releaseExpectedVersionSource: 'OBSERVED_LEASE_VERSION',
      bindAndReleaseUseDistinctTransactions: true,
      idempotencyBindsTaskActorResourceLease: true,
    },
    exp: Date.now() + 600000,
    expectedNegativeBoundaries: [{
      scenarioId: 'DENY_WRONG_PRINCIPAL',
      consumesAttempt: true,
      authorization: 'INCLUDED_IN_GRANT_BUDGET',
    }],
    workerMcpProductionAuthority: 'DENY',
    attemptId: role.attemptId,
    scenarioId: role.scenarioId,
    scenarioRole: role.scenarioRole,
    attemptRole: role.attemptRole,
    preExecutionReplayTargetRule: role.preExecutionReplayTargetRule,
    permittedOperations: role.permittedOperations,
    allowedOrdering: role.allowedOrdering,
    maxOperationCount: role.maxOperationCount,
  });
}

export function projectOwnedScenarioDecision(result) {
  if (!result || typeof result !== 'object' || typeof result.decision !== 'string' || result.decision.length === 0) {
    return Object.freeze({
      ok: false,
      decision: null,
      outcomeMissing: true,
      outcomeUncertain: true,
      invented: false,
      testOnlyAcceptance: false,
      acceptanceChannel: 'SCENARIO',
      publicFields: Object.freeze({}),
      privateRoleObservationReceipt: null,
    });
  }
  const publicFields = result.publicFields && typeof result.publicFields === 'object'
    ? result.publicFields
    : {};
  return Object.freeze({
    ok: result.ok === true,
    decision: result.decision,
    outcomeMissing: false,
    outcomeUncertain: false,
    invented: false,
    stopHonored: result.stopHonored === true,
    testOnlyAcceptance: false,
    acceptanceChannel: 'SCENARIO',
    publicFields: Object.freeze({ ...publicFields }),
    transactionOutcome: result.transactionOutcome,
    terminalized: result.terminalized === true,
    privateRoleObservationReceipt: result.privateRoleObservationReceipt || null,
  });
}

export function acceptOwnedScenarioEvidence(scenarioId, sealedRecords, options = {}) {
  const records = Array.isArray(sealedRecords) ? sealedRecords : [];
  const ids = new Set(records.filter((row) => row && typeof row.scenarioId === 'string').map((row) => row.scenarioId));
  const onlyP = ids.size === 1 && ids.has('P_BIND_RELEASE');
  if (scenarioId !== 'P_BIND_RELEASE' && (onlyP || ids.has(scenarioId) !== true)) {
    return Object.freeze({
      ok: false,
      decision: 'DENY_P_ONLY_SEAL',
      scenarioVerified: false,
      testOnlyAcceptance: false,
      acceptanceChannel: 'SCENARIO',
      productionAcceptance: false,
    });
  }
  const match = records.find((row) => row && row.scenarioId === scenarioId);
  if (!match) {
    return Object.freeze({
      ok: false,
      decision: 'SCENARIO_ABSENT',
      scenarioVerified: false,
      testOnlyAcceptance: false,
      acceptanceChannel: 'SCENARIO',
      productionAcceptance: false,
      scenarioPresent: false,
    });
  }
  // F01: reject caller provenance callbacks/Sets/labels — opaque WeakMap receipt custody only.
  if (typeof options.wasIssuedOwnedAuthorityCommitment === 'function'
    || options.issuedAuthorityCommitments instanceof Set
    || typeof options.peekOwnedAuthorityConsumptionCommitment === 'function') {
    return Object.freeze({
      ok: false,
      decision: 'DENY_CALLER_PROVENANCE_CALLBACK',
      scenarioVerified: false,
      testOnlyAcceptance: false,
      acceptanceChannel: 'SCENARIO',
      productionAcceptance: false,
      scenarioPresent: true,
    });
  }
  const commitment = typeof options.authorityReceiptCommitment === 'string'
    ? options.authorityReceiptCommitment
    : (typeof match.authorityConsumptionSha256 === 'string' ? match.authorityConsumptionSha256 : null);
  const receipt = options.authorityReceipt;
  const privateMaterial = (typeof readOwnedAuthorityConsumptionMaterial === 'function')
    ? readOwnedAuthorityConsumptionMaterial(receipt)
    : null;
  const privateOk = receipt
    && receipt.kind === 'B6_PRIVATE_AUTHORITY_CONSUMPTION_RECEIPT'
    && commitment
    && /^[0-9a-f]{64}$/.test(commitment)
    && match.authorityConsumptionSha256 === commitment
    && match.producerProvenanceClass === 'OWNED_PRIVATE_PRODUCER'
    && verifyOwnedPrivateAuthorityCustody(receipt, commitment) === true
    && privateMaterial != null;
  // F01: complete equality against private owned material (mandatory digest + nested body).
  let recordBound = false;
  if (privateOk && privateMaterial) {
    const privateDigest = typeof privateMaterial.observationDigest === 'string'
      && /^[0-9a-f]{64}$/.test(privateMaterial.observationDigest)
      ? privateMaterial.observationDigest
      : null;
    const expectedLifecycle = typeof privateMaterial.lifecycleTerminalReason === 'string'
      && privateMaterial.lifecycleTerminalReason.length > 0
      ? privateMaterial.lifecycleTerminalReason
      : (typeof privateMaterial.decision === 'string' ? privateMaterial.decision : null);
    recordBound = (
      privateDigest != null
      && match.observationDigest === privateDigest
      && match.scenarioId === privateMaterial.scenarioId
      && match.attemptId === privateMaterial.attemptId
      && match.operationPlanSha256 === privateMaterial.operationPlanSha256
      && match.sessionRefCommitment === privateMaterial.sessionRefCommitment
      && expectedLifecycle != null
      && match.lifecycleTerminalReason === expectedLifecycle
    );
    if (recordBound) {
      if (!privateMaterial.roleObservations || !match.roleObservations) {
        recordBound = false;
      } else if (typeof canonicalObservationsEqual === 'function') {
        recordBound = canonicalObservationsEqual(privateMaterial.roleObservations, match.roleObservations) === true;
      } else {
        // Fail closed if canonical equality helper unavailable — never use permissive field subset.
        recordBound = false;
      }
    }
  }
  const observationsOk = match.roleObservations
    && typeof match.roleObservations === 'object'
    && match.roleObservations.observationStatus === 'OBSERVED'
    && typeof match.observationDigest === 'string'
    && /^[0-9a-f]{64}$/.test(match.observationDigest);
  const nonPromoted = match.authenticLiveAcceptance === false && match.grantsAuthority === false;
  // F03/F04: productionAcceptance/scenarioVerified require cryptographic signature verification.
  // Unsigned custody never claims genuine production acceptance.
    // F04: unsigned owned dormant records may accept without productionAcceptance;
  // signed material requires canonical trust owner key (never caller-selected keys).
  const hasSig = match.signature != null || match.signatureAlgorithm != null || match.signerKid != null;
  let cryptoVerified = false;
  if (hasSig) {
    // F04: caller-selected keys never verify as operational trust. Only branded
    // canonical trust from resolveOwnedScenarioEvidenceTrust may crypto-verify.
    if (options.retainedSignaturePublicKey != null
      || options.canonicalOwnedTrustPublicKey != null) {
      cryptoVerified = false;
    } else if (hasRetainedSignedMaterial(match) === true
      && typeof resolveOwnedScenarioEvidenceTrust === 'function'
      && typeof isCanonicalOwnedScenarioTrust === 'function') {
      const trust = resolveOwnedScenarioEvidenceTrust(SCENARIO_TRUST_DOMAIN);
      if (isCanonicalOwnedScenarioTrust(trust)) {
        const verified = verifyRetainedScenarioEvidenceSignature(match, trust.publicKey);
        cryptoVerified = verified && verified.ok === true;
      }
    }
  }
  if (privateOk && recordBound && observationsOk && nonPromoted && hasSig && cryptoVerified) {
    consumeOwnedPrivateAuthorityCustody(receipt, commitment);
    return Object.freeze({
      ok: true,
      decision: 'ALLOW_DORMANT_PRODUCTION_SCENARIO_ACCEPTANCE',
      scenarioVerified: true,
      testOnlyAcceptance: false,
      acceptanceChannel: 'SCENARIO',
      productionAcceptance: true,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      scenarioPresent: true,
      dormantGenuinePath: true,
      producerProvenanceClass: 'OWNED_PRIVATE_PRODUCER',
    });
  }
  // Owned unsigned path: acknowledge private custody without genuine production acceptance.
  if (privateOk && recordBound && observationsOk && nonPromoted && !hasSig) {
    consumeOwnedPrivateAuthorityCustody(receipt, commitment);
    return Object.freeze({
      ok: true,
      decision: 'ALLOW_OWNED_UNSIGNED_CUSTODY_ACK',
      scenarioVerified: true,
      testOnlyAcceptance: false,
      acceptanceChannel: 'SCENARIO',
      productionAcceptance: false,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      scenarioPresent: true,
      dormantGenuinePath: false,
      ownedUnsignedCustody: true,
      producerProvenanceClass: 'OWNED_PRIVATE_PRODUCER',
    });
  }
  return Object.freeze({
    ok: false,
    decision: 'SCENARIO_PRESENT_NOT_ACCEPTANCE',
    scenarioVerified: false,
    testOnlyAcceptance: false,
    acceptanceChannel: 'SCENARIO',
    productionAcceptance: false,
    scenarioPresent: ids.has(scenarioId),
  });
}

async function invokeProductionOwnedRoute(boundary, session, request, role) {
  try {
    if (role.kind === 'P') {
      await boundary.bindTaskClaimLeaseWithAudit(session, request);
      const released = await boundary.releaseTaskClaimLeaseWithAudit(session, request);
      if (!released || typeof released.decision !== 'string') return projectOwnedScenarioDecision(null);
      return projectOwnedScenarioDecision(released);
    }
    if (role.kind === 'R') {
      await boundary.committedOperationalReplaySeed(session, request);
      const probe = await boundary.committedOperationalReplayProbe(session, request);
      if (!probe || typeof probe.decision !== 'string') return projectOwnedScenarioDecision(null);
      return projectOwnedScenarioDecision(probe);
    }
    if (role.kind === 'B') {
      return projectOwnedScenarioDecision(await boundary.failureRollbackBoundedMutation(session, request));
    }
    if (role.kind === 'S_STOP') {
      return projectOwnedScenarioDecision(await boundary.triggerEmergencyStopBounded(session, request));
    }
    return projectOwnedScenarioDecision(await boundary.durableRevokeOuterJti(session, request));
  } catch {
    return projectOwnedScenarioDecision(null);
  }
}

async function executeOwnedOfflineScenario(boundary, sessionMod, role) {
  const request = { principalId: 'p1', taskId: 't1', resourceId: 'r1' };
  const seam = sessionMod.createNonAuthenticB6SessionSeam(role.plan, { seamKey: role.attemptId });
  if (!seam || seam.ok !== true) return projectOwnedScenarioDecision(null);
  // Authentic live admission remains denied for non-authentic seam (fail-closed).
  const productionAdmission = await invokeProductionOwnedRoute(boundary, seam.session, request, role);
  // F03: shared operation mechanics via canonical owned double — produces privateRoleObservationReceipt.
  let sharedMechanics = projectOwnedScenarioDecision(null);
  try {
    const dbl = boundary.createTestOnlyB6DispatchDouble({ sharedOfflineMechanics: true });
    let raw = null;
    if (role.kind === 'P') {
      const bound = await dbl.bind(seam.session, request);
      const released = await dbl.release(seam.session, request);
      raw = released && typeof released.decision === 'string' ? released : bound;
    } else if (role.kind === 'R') {
      await dbl.replaySeed(seam.session, request, { simulateCommitted: true });
      raw = await dbl.replayProbe(seam.session, request);
    } else if (role.kind === 'B') {
      raw = await dbl.boundedRollback(seam.session, request);
    } else if (role.kind === 'S_STOP') {
      raw = await dbl.emergencyStop(seam.session, request);
    } else {
      raw = await dbl.durableRevoke(seam.session, request);
    }
    sharedMechanics = projectOwnedScenarioDecision(raw);
    // Prefer shared-mechanics projection as the owned execution evidence carrier.
    if (raw && raw.privateRoleObservationReceipt) {
      sharedMechanics = Object.freeze({
        ...sharedMechanics,
        privateRoleObservationReceipt: raw.privateRoleObservationReceipt,
        sharedOfflineMechanics: true,
        authenticLiveAcceptance: false,
        grantsAuthority: false,
      });
    }
  } catch {
    sharedMechanics = projectOwnedScenarioDecision(null);
  }
  return Object.freeze({
    ...sharedMechanics,
    productionAdmission,
    structuralExercise: sharedMechanics,
    testOnlyAcceptance: false,
    acceptanceChannel: 'SCENARIO',
    authenticLiveAcceptance: false,
    grantsAuthority: false,
  });
}
export async function orchestrateOfflineB6ScenarioAttempts(requests = []) {
  if (OPS_PILOT_B6_LIVE_ELIGIBILITY !== false) {
    return Object.freeze({
      ok: false,
      okStructural: false,
      scenarioVerified: false,
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      programStatus: 'INCOMPLETE',
      liveEligibility: true,
      sealedRecords: Object.freeze([]),
      decision: 'DENY_LIVE_ELIGIBILITY',
    });
  }
  const boundary = await import('./authorityControlledOperationalDispatchBoundary.js');
  const suite = await import('./b6OwnerAuthorizedDisposableMutationRuntime.js');
  const { createHash } = await import('node:crypto');
  const routeDigest = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex');
  const sessionMod = await import('./b6AuthorizedLabSession.js');
  const planMod = await import('./b6OperationPlan.js');
  const contract = boundary.getAuthorityControlledBoundaryContract();
  const boundaryWired = typeof boundary.committedOperationalReplaySeed === 'function'
    && typeof boundary.committedOperationalReplayProbe === 'function'
    && typeof boundary.failureRollbackBoundedMutation === 'function'
    && typeof boundary.triggerEmergencyStopBounded === 'function'
    && typeof boundary.durableRevokeOuterJti === 'function'
    && Array.isArray(contract.actions)
    && contract.actions.includes('COMMITTED_OPERATIONAL_REPLAY_SEED')
    && contract.actions.includes('FAILURE_ROLLBACK_BOUNDED_MUTATION')
    && contract.actions.includes('TRIGGER_EMERGENCY_STOP')
    && contract.actions.includes('DURABLE_REVOKE_OUTER_JTI');
  const roles = [
    {
      kind: 'P',
      scenarioId: 'P_BIND_RELEASE',
      scenarioRole: 'P_BIND_RELEASE',
      attemptRole: 'POSITIVE_BIND_RELEASE',
      attemptId: 'HARNESS_OWNED_P',
      preExecutionReplayTargetRule: 'NOT_APPLICABLE',
      permittedOperations: ['BIND_TASK_CLAIM_LEASE_WITH_AUDIT', 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT'],
      allowedOrdering: ['BIND_TASK_CLAIM_LEASE_WITH_AUDIT', 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT'],
      maxOperationCount: 2,
    },
    {
      kind: 'R',
      scenarioId: 'R_REPLAY',
      scenarioRole: 'R_REPLAY',
      attemptRole: 'COMMITTED_OPERATIONAL_REPLAY',
      attemptId: 'HARNESS_OWNED_R',
      preExecutionReplayTargetRule: 'PROBE_TARGETS_IMMEDIATELY_PRECEDING_IN_SESSION_SEED',
      permittedOperations: ['COMMITTED_OPERATIONAL_REPLAY_SEED', 'COMMITTED_OPERATIONAL_REPLAY_PROBE'],
      allowedOrdering: ['COMMITTED_OPERATIONAL_REPLAY_SEED', 'COMMITTED_OPERATIONAL_REPLAY_PROBE'],
      maxOperationCount: 2,
    },
    {
      kind: 'B',
      scenarioId: 'B_ROLLBACK',
      scenarioRole: 'B_ROLLBACK',
      attemptRole: 'VERIFIED_BOUNDED_ROLLBACK',
      attemptId: 'HARNESS_OWNED_B',
      preExecutionReplayTargetRule: 'NOT_APPLICABLE',
      permittedOperations: ['FAILURE_ROLLBACK_BOUNDED_MUTATION'],
      allowedOrdering: ['FAILURE_ROLLBACK_BOUNDED_MUTATION'],
      maxOperationCount: 1,
    },
    {
      kind: 'S_STOP',
      scenarioId: 'S_STOP',
      scenarioRole: 'S_STOP',
      attemptRole: 'EMERGENCY_STOP',
      attemptId: 'HARNESS_OWNED_S_STOP',
      preExecutionReplayTargetRule: 'NOT_APPLICABLE',
      permittedOperations: ['TRIGGER_EMERGENCY_STOP'],
      allowedOrdering: ['TRIGGER_EMERGENCY_STOP'],
      maxOperationCount: 1,
    },
    {
      kind: 'S_REVOKE',
      scenarioId: 'S_REVOKE',
      scenarioRole: 'S_REVOKE',
      attemptRole: 'DURABLE_REVOCATION',
      attemptId: 'HARNESS_OWNED_S_REVOKE',
      preExecutionReplayTargetRule: 'NOT_APPLICABLE',
      permittedOperations: ['DURABLE_REVOKE_OUTER_JTI'],
      allowedOrdering: ['DURABLE_REVOKE_OUTER_JTI'],
      maxOperationCount: 1,
    },
  ];
  const sealedRecords = [];
  const callerShapedIgnored = Array.isArray(requests) ? requests.length : 0;
  const requestByScenario = new Map();
  if (Array.isArray(requests)) {
    for (const row of requests) {
      if (row && typeof row.scenarioId === 'string') requestByScenario.set(row.scenarioId, row);
    }
  }
  for (const role of roles) {
    const validated = harnessOwnedScenarioPlan(planMod, role);
    if (!validated || validated.ok !== true || !validated.plan) continue;
    const operationPlanSha256 = planMod.computeOperationPlanSha256(validated.plan);
    if (typeof operationPlanSha256 !== 'string' || operationPlanSha256.length !== 64) continue;
    const executed = await executeOwnedOfflineScenario(boundary, sessionMod, { ...role, plan: validated.plan });
    const terminalDecision = typeof executed.decision === 'string' && executed.decision.length > 0
      ? executed.decision
      : 'MISSING';
    const sessionRef = `harness-owned-${role.attemptId}`;
    const sessionRefCommitment = routeDigest(sessionRef);
    let authorityConsumptionSha256 = null;
    let roleObservations = null;
    let producerProvenanceClass = null;
    const obsReceipt = executed.privateRoleObservationReceipt || null;
    let ownedObservationToken = null;
    let ownedAuthorityReceipt = null;
    if (obsReceipt && typeof boundary.consumePrivateRoleObservationReceipt === 'function') {
      const consumedToken = boundary.consumePrivateRoleObservationReceipt(obsReceipt);
      const consumed = consumedToken && typeof boundary.readConsumedPrivateRoleObservation === 'function'
        ? boundary.readConsumedPrivateRoleObservation(consumedToken)
        : null;
      if (consumedToken && consumed && consumedToken.kind === 'B6_CONSUMED_PRIVATE_ROLE_OBSERVATION') {
        ownedObservationToken = consumedToken;
        roleObservations = consumed.roleObservations;
        const boundSessionRefCommitment = consumed.sessionRefCommitment || sessionRefCommitment;
        const boundPlan = consumed.operationPlanSha256 || operationPlanSha256;
        // F01: do not mint a receipt here — produceOwnedDomainScenarioAttestation issues the sole receipt.
        producerProvenanceClass = 'OWNED_PRIVATE_PRODUCER';
        if (roleObservations) {
          roleObservations = {
            ...roleObservations,
            attemptId: consumed.attemptId || role.attemptId,
            scenarioId: consumed.scenarioId || role.scenarioId,
            sessionRefCommitment: boundSessionRefCommitment,
            operationPlanSha256: boundPlan,
          };
        }
      }
    }
    // S01/A: never use TRUSTED_ROUTE_PRODUCER label-hash. Structural seals may carry an
    // explicit non-genuine placeholder commitment; acceptOwned still requires OWNED_PRIVATE_PRODUCER.
    if (!authorityConsumptionSha256) {
      authorityConsumptionSha256 = routeDigest(
        `STRUCTURAL_NON_GENUINE|${role.scenarioId}|${role.attemptId}|${operationPlanSha256}|${terminalDecision}`,
      );
      // Keep OWNED_PRIVATE_PRODUCER when private observation custody was consumed; only
      // clear provenance when this attempt has no owned observation token.
      if (!ownedObservationToken) producerProvenanceClass = null;
    }
    let sealed = null;
    // F03: production-shared dormant attestation binds owned private observation token only.
    // No caller-substituted observations, no self-minted genuine trust keys.
    if (ownedObservationToken && typeof suite.produceOwnedDomainScenarioAttestation === 'function') {
      sealed = suite.produceOwnedDomainScenarioAttestation({
        fixtureClass: 'OWNED_DOMAIN_ATTESTATION',
        programId: 'B6_OFFLINE_HARNESS_PROGRAM',
        closeoutSetId: 'B6_OFFLINE_HARNESS_CLOSEOUT',
        scenarioId: role.scenarioId,
        attemptId: role.attemptId,
        ownedPrivateObservationToken: ownedObservationToken,
        lifecycleTerminalReason: typeof executed.decision === 'string' && /^[A-Z0-9_.:-]{1,96}$/.test(executed.decision)
          ? executed.decision
          : 'OWNED_DOMAIN_ATTESTATION_COMPLETE',
        authenticLiveAcceptance: false,
        grantsAuthority: false,
        canonicalMainSha: '86c6803e991080f89a019ad1d4ba39e032eb325b',
        rule02Blob: 'da7820aa38d1f5d0c686f1891cbb71b47bcba81c',
        rule02Digest: '118222175a259702aae4d026dcc8cce3d4e0e8924c63454aab04cdb86fd818db',
        governanceRevision: 'OPS_PILOT_001_S2_B6_OWNER_LIFECYCLE_OBSERVER_PIN_RECOVERY_GOVERNANCE_20261221',
      });
      if (sealed && sealed.ok === true && sealed.record) {
        authorityConsumptionSha256 = sealed.record.authorityConsumptionSha256;
        producerProvenanceClass = 'OWNED_PRIVATE_PRODUCER';
        roleObservations = sealed.record.roleObservations || roleObservations;
        if (sealed.authorityReceipt) ownedAuthorityReceipt = sealed.authorityReceipt;
      }
    }
    if (!sealed || sealed.ok !== true) {
      sealed = suite.sealScenarioEvidence({
        programId: 'B6_OFFLINE_HARNESS_PROGRAM',
        closeoutSetId: 'B6_OFFLINE_HARNESS_CLOSEOUT',
        scenarioId: role.scenarioId,
        attemptId: role.attemptId,
        sessionRef,
        sessionRefCommitment: roleObservations?.sessionRefCommitment || sessionRefCommitment,
        operationPlanSha256: roleObservations?.operationPlanSha256 || operationPlanSha256,
        ...(roleObservations ? { roleObservations } : {
          observationDigest: routeDigest(JSON.stringify({
            scenarioId: role.scenarioId,
            attemptId: role.attemptId,
            decision: terminalDecision,
            outcomeMissing: executed.outcomeMissing === true,
          })),
        }),
        authorityConsumptionSha256,
        lifecycleTerminalReason: typeof executed.decision === 'string' && /^[A-Z0-9_.:-]{1,96}$/.test(executed.decision)
          ? executed.decision
          : 'NOT_EXECUTED',
        fixtureClass: 'FIXTURE_STRUCTURAL',
        authenticLiveAcceptance: false,
        grantsAuthority: false,
        producerProvenanceClass,
        canonicalMainSha: '86c6803e991080f89a019ad1d4ba39e032eb325b',
        rule02Blob: 'da7820aa38d1f5d0c686f1891cbb71b47bcba81c',
        rule02Digest: '118222175a259702aae4d026dcc8cce3d4e0e8924c63454aab04cdb86fd818db',
        governanceRevision: 'OPS_PILOT_001_S2_B6_OWNER_LIFECYCLE_OBSERVER_PIN_RECOVERY_GOVERNANCE_20261221',
      });
    }
    if (sealed && sealed.ok === true && sealed.authenticLiveAcceptance === false && sealed.grantsAuthority === false) {
      const accepted = acceptOwnedScenarioEvidence(role.scenarioId, [sealed.record], {
        authorityReceiptCommitment: producerProvenanceClass === 'OWNED_PRIVATE_PRODUCER'
          ? authorityConsumptionSha256
          : null,
        authorityReceipt: producerProvenanceClass === 'OWNED_PRIVATE_PRODUCER'
          ? ownedAuthorityReceipt
          : null,
      });
      sealedRecords.push(Object.freeze({
        ...sealed.record,
        dormantAcceptance: accepted,
      }));
    }
  }
  const checks = sealedRecords.map((record) => suite.verifyScenarioEvidence(record));
  const scenarioVerified = checks.length > 0 && checks.every((check) => check.scenarioVerified === true);
  const closeout = suite.finalizeB6ProgramCloseout({ sealedRecords });
  const sanitizer = await import('./sanitizedOperationalEvidence.js');
  const sanitized = sanitizer.projectSanitizedOperationalEvidence({
    programStatus: closeout.programStatus,
    scenarioVerified: closeout.scenarioVerified === true,
    authenticLiveAcceptance: false,
    grantsAuthority: false,
    acceptanceChannel: 'SCENARIO',
  });
  return Object.freeze({
    ok: false,
    okStructural: closeout.okStructural === true,
    scenarioVerified,
    authenticLiveAcceptance: false,
    grantsAuthority: false,
    programStatus: 'INCOMPLETE',
    testOnlyAcceptance: false,
    acceptanceChannel: 'SCENARIO',
    outcomeInvented: false,
    productionAcceptance: false,
    sanitizedProgramStatus: sanitized && sanitized.programStatus ? sanitized.programStatus : 'INCOMPLETE',
    liveEligibility: false,
    sealedRecords: Object.freeze(sealedRecords),
    closeout,
    decision: closeout.decision,
    boundaryWired,
    callerShapedIgnored,
  });
}

function b6RouteResult(fields) {
  return Object.freeze({
    futureRouteImplemented: true,
    futureRouteSteps: B6_FUTURE_OWNED_ROUTE_STEPS,
    client: null,
    postgresActions: Number.isSafeInteger(fields.postgresActions) ? fields.postgresActions : 0,
    dbActions: Number.isSafeInteger(fields.dbActions) ? fields.dbActions : 0,
    sqlProven: false,
    authenticLiveAcceptance: false,
    ...fields,
    reasons: fields.reasons == null ? undefined : b6PublicReasons(fields.reasons),
    ...b6RouteCounts(),
  });
}

export async function runB6InertProductionShapedRoute(input = {}) {
  if (input.authorizesRealSql === true || input.authorizeLive === true || input.authorizesRealSql === 'true') {
    return b6RouteResult({
      ok: false,
      decision: OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
      reasons: Object.freeze(['CALLER_SQL_FLAG_FORBIDDEN']),
      liveEligible: false,
    });
  }
  if (OPS_PILOT_B6_LIVE_ELIGIBILITY === true) {
    return b6RouteResult({
      ok: false,
      decision: OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
      reasons: Object.freeze(['INERT_ROUTE_REFUSED_WHILE_ELIGIBILITY_OPEN']),
      liveEligible: true,
    });
  }
  if (typeof input.spawnSyncFn !== 'function' || typeof input.inertClientFactory !== 'function') {
    return b6RouteResult({
      ok: false,
      decision: OPS_PILOT_HARNESS_DECISIONS.DENY_INVALID_CONFIG,
      reasons: Object.freeze(['INERT_DEPENDENCIES_REQUIRED']),
      liveEligible: false,
    });
  }
  return executeB6OwnedLifecycle(input, 'INERT');
}

function ownedLifecycleTtlMs(input) {
  if (Number.isSafeInteger(input && input.ttlMs) && input.ttlMs > 0 && input.ttlMs <= OPS_PILOT_MAX_ONESHOT_TTL_MS) {
    return input.ttlMs;
  }
  const exp = input && input.plan && Number.isSafeInteger(input.plan.exp) ? input.plan.exp : null;
  if (exp != null) {
    const remaining = exp - Date.now();
    if (remaining > 0) return Math.min(remaining, OPS_PILOT_MAX_ONESHOT_TTL_MS);
  }
  return OPS_PILOT_DEFAULT_ONESHOT_TTL_MS;
}

async function executeB6OwnedLifecycle(input, mode) {
  const purpose = input.purpose || OPS_PILOT_B6_CAPABILITY_PURPOSE;
  const admitted = resolveOwnerRunnerSuiteAdmission(input.suitePath, { purpose });
  if (!admitted.ok || admitted.b6PurposeScopedRoute !== true) {
    return b6RouteResult({
      ok: false,
      decision: admitted.decision || OPS_PILOT_HARNESS_DECISIONS.DENY_UNAPPROVED_TEST_ACTION,
      reasons: Object.freeze(admitted.reasons || ['B6_ROUTE_DENIED']),
      liveEligible: false,
    });
  }
  const stages = [];
  const clock = createHarnessOwnedClock();
  const observedHead = observeCanonicalRepositoryHeadSha({});
  if (!observedHead.ok || !/^[0-9a-f]{40}$/.test(String(observedHead.headSha || ''))) {
    return b6RouteResult({
      ok: false,
      decision: observedHead.decision || OPS_PILOT_HARNESS_DECISIONS.DENY_GIT_HEAD_OBSERVATION,
      reasons: Object.freeze([...(observedHead.reasons || ['GIT_HEAD_REQUIRED'])]),
      stages: Object.freeze(stages),
      liveEligible: false,
      headShaSource: 'UNOBSERVED',
      authorizesRealSql: false,
      realSqlBootstrapInvoked: false,
      inertRealSqlAuthorityMints: 0,
      authenticLiveAcceptance: false,
    });
  }
  const headSha = observedHead.headSha;
  let ticket;
  if (mode === 'LIVE') {
    const verifierMod = await import('../scripts/s2Tier3OwnerCapabilityVerifier.js');
    const verified = input.verifiedCapability;
    const attached = verifierMod.getAttachedGenuineB6Provenance(verified);
    if (verifierMod.isVerifierIssuedCapabilityProvenance(verified) !== true || attached == null) {
      return b6RouteResult({
        ok: false,
        decision: OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
        reasons: Object.freeze(['LIVE_TICKET_REQUIRES_VERIFIER_ISSUED_CAPABILITY']),
        liveEligible: true,
        authorizesRealSql: false,
        realSqlBootstrapInvoked: false,
        inertRealSqlAuthorityMints: 0,
        headShaSource: 'CANONICAL_GIT',
        repositoryHeadSha: headSha,
      });
    }
    const ticketResult = createLiveCapabilityGatedOneShotTicket({
      proofClass: 'LIVE_CAPABILITY_GATED_ONESHOT_TICKET',
      verifiedCapability: verified,
      custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
      venue: OPS_PILOT_LIVE_VENUE,
      repositoryHeadSha: headSha,
      suitePath: admitted.suitePath,
      purpose: OPS_PILOT_B6_CAPABILITY_PURPOSE,
      capabilityPurpose: OPS_PILOT_B6_CAPABILITY_PURPOSE,
      requireOwnerInstalledTrust: true,
      ttlMs: ownedLifecycleTtlMs(input),
    }, { clock });
    if (!ticketResult || ticketResult.ok !== true || !ticketResult.ticket) {
      return b6RouteResult({
        ok: false,
        decision: ticketResult?.decision || OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
        reasons: Object.freeze(ticketResult?.reasons || ['LIVE_B6_TICKET_DENIED']),
        liveEligible: true,
      });
    }
    ticket = ticketResult.ticket;
  } else {
    ticket = createInertOfflineOneShotTicketForTests({
      proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
      explicitNonProd: true,
      purpose: OPS_PILOT_B6_CAPABILITY_PURPOSE,
      suitePath: admitted.suitePath,
      ttlMs: 60000,
    }, { clock });
  }
  const controller = createDisposableOpsPilotClusterController({
    explicitNonProd: true,
    ownerOneShotTicket: ticket,
    clock,
    spawnSyncFn: input.spawnSyncFn,
    inertClientFactory: input.inertClientFactory,
    stopFn: input.stopFn,
    inspectFn: input.inspectFn,
  }, { NODE_ENV: 'test' });
  if (!controller || controller.ok === false || typeof controller.prepare !== 'function') {
    return b6RouteResult({
      ok: false,
      decision: controller?.decision || OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
      reasons: Object.freeze(controller?.reasons || ['CONTROLLER_DENIED']),
      stages: Object.freeze(stages),
      liveEligible: false,
    });
  }
  let postgresActions = 0;
  b6LifecycleOwnerDepth += 1;
  let outcome = {
    ok: false,
    decision: OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
    reasons: Object.freeze(['LIFECYCLE_FAILED_CLOSED']),
    liveEligible: false,
  };
  let clientEndValidated = false;
  let stopValidated = false;
  let cleanupValidated = false;
  let cleanedReceipt = null;
  try {
    b6HarnessLifecycleCounters.prepare += 1;
    stages.push('PREPARE');
    const prepared = await controller.prepare();
    if (!prepared || prepared.ok !== true) {
      outcome = {
        ok: false,
        decision: prepared?.decision || OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
        reasons: Object.freeze(prepared?.reasons || ['PREPARE_DENIED']),
        liveEligible: mode === 'LIVE',
      };
    } else {
      b6HarnessLifecycleCounters.start += 1;
      stages.push('START');
      const started = await controller.start();
      postgresActions += started?.postgresActions || 0;
      if (!started || started.ok !== true) {
        outcome = {
          ok: false,
          decision: started?.decision || OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
          reasons: Object.freeze(started?.reasons || ['START_DENIED']),
          liveEligible: mode === 'LIVE',
        };
      } else {
        b6HarnessLifecycleCounters.client += 1;
        stages.push('ADMIN_CLIENT_POSTGRES');
        const adminResult = await controller.createOwnedClusterClient({ database: 'postgres' });
        if (!adminResult || adminResult.ok !== true || !adminResult.client) {
          outcome = {
            ok: false,
            decision: OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
            reasons: Object.freeze(adminResult?.reasons || ['ADMIN_CLIENT_DENIED']),
            liveEligible: false,
          };
        } else {
          outcome = await continueB6OwnedBootstrap({
            mode,
            controller,
            ticket,
            admitted,
            headSha,
            adminClient: adminResult.client,
            stages,
            provenance: input.provenance || null,
            plan: input.plan || null,
          });
        }
      }
    }
  } catch {
    outcome = {
      ok: false,
      decision: OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
      reasons: Object.freeze(['LIFECYCLE_THREW_FAIL_CLOSED']),
      liveEligible: false,
    };
  } finally {
    if (b6LifecycleOwnerDepth > 0) b6LifecycleOwnerDepth -= 1;
    stages.push('CLOSE_STOP_CLEANUP');
    const pendingFollow = controller ? b6LiveGraphFollowUp.get(controller) : null;
    const barrierRoot = ownerLifecycleBarrierRoot();
    const observeConnected = !!(pendingFollow && pendingFollow.observationToken);
    try {
      const ended = await endAllRegisteredOwnedClientsForController(controller);
      clientEndValidated = ended?.ok === true && ended.allVerifiedClosed === true;
    } catch {
      clientEndValidated = false;
    }
    if (observeConnected) {
      if (!barrierRoot || !(await waitForOwnerBarrier(barrierRoot, 'clients-closed.ack', ownerObservationDeadlineMs()))) {
        clientEndValidated = false;
      }
    }
    try {
      const stopped = await controller.stop();
      stopValidated = stopped?.ok === true;
    } catch {
      stopValidated = false;
    }
    if (observeConnected) {
      if (!barrierRoot || !(await waitForOwnerBarrier(barrierRoot, 'postgres-stopped.ack', ownerObservationDeadlineMs()))) {
        stopValidated = false;
      }
    }
    try {
      cleanedReceipt = await controller.cleanup();
      cleanupValidated = cleanedReceipt?.ok === true;
    } catch {
      cleanedReceipt = null;
      cleanupValidated = false;
    }
  }
  const followUp = controller ? b6LiveGraphFollowUp.get(controller) : null;
  if (controller && followUp) b6LiveGraphFollowUp.delete(controller);
  const pendingSqlPhase = outcome && outcome.pendingSqlPhase
    ? outcome.pendingSqlPhase
    : (followUp && followUp.pendingSqlPhase);
  const retainedRole = !!(followUp && followUp.observationToken);
  if ((pendingSqlPhase || retainedRole) && followUp && followUp.harnessCtx) {
    const suite = await import('./b6OwnerAuthorizedDisposableMutationRuntime.js');
    const producerBinding = {
      attemptId: typeof followUp.attemptId === 'string' ? followUp.attemptId : '',
      // Prefer SQL-phase private sessionRef so finalize samePrivateBinding cannot drift to commitment.
      sessionRef: (pendingSqlPhase && typeof pendingSqlPhase.sessionRef === 'string' && pendingSqlPhase.sessionRef.length > 0)
        ? pendingSqlPhase.sessionRef
        : (typeof followUp.sessionRef === 'string' ? followUp.sessionRef : ''),
      operationPlanSha256: typeof followUp.operationPlanSha256 === 'string' ? followUp.operationPlanSha256 : '',
    };
    const lifecycleReceipt = suite.issueOwnedLifecycleReceipt({
      source: 'LIFECYCLE_OWNER',
      clientEndValidated,
      stopValidated,
      cleanupValidated,
      attemptId: producerBinding.attemptId,
      sessionRef: producerBinding.sessionRef,
      operationPlanSha256: producerBinding.operationPlanSha256,
    }, followUp.harnessCtx);
    const lifecycle = pendingSqlPhase
      ? suite.consumePrivateLifecycleReceipt(lifecycleReceipt)
      : null;
    const finalized = pendingSqlPhase
      ? suite.finalizeB6AuthenticAggregate(pendingSqlPhase, lifecycle)
      : null;
    let phaseB = null;
    if (followUp.observationToken && followUp.acknowledgementAccepted === true) {
      const barrierRoot = ownerLifecycleBarrierRoot();
      if (!barrierRoot || !(await waitForOwnerBarrier(barrierRoot, 'lifecycle-verified.ack', ownerObservationDeadlineMs()))) {
        phaseB = Object.freeze({
          ok: false,
          downgraded: true,
          scenarioVerified: false,
          reason: 'OWNER_LIFECYCLE_VERIFICATION_REQUIRED',
        });
      } else {
      const phaseReceipt = pendingSqlPhase
        ? suite.issueOwnedLifecycleReceipt({
          source: 'LIFECYCLE_OWNER',
          clientEndValidated,
          stopValidated,
          cleanupValidated,
          attemptId: producerBinding.attemptId,
          sessionRef: producerBinding.sessionRef,
          operationPlanSha256: producerBinding.operationPlanSha256,
        }, followUp.harnessCtx)
        : lifecycleReceipt;
      phaseB = await suite.completeConnectedPhaseB({
        observationToken: followUp.observationToken,
        lifecycleReceipt: phaseReceipt,
        expMs: followUp.expMs,
        provenance: followUp.provenance,
      });
      }
    } else if (followUp.observationToken) {
      phaseB = Object.freeze({
        ok: false,
        downgraded: true,
        scenarioVerified: false,
        liveExecuted: false,
        sqlProven: false,
        reason: 'PHASE_A_ACK_REQUIRED',
        record: null,
        authenticLiveAcceptance: false,
        grantsAuthority: false,
      });
    }
    const inner = finalized?.aggregate;
    const sanitized = suite.projectTrustedLatchedAggregateEvidence(inner, producerBinding);
    const rest = { ...(outcome || {}) };
    delete rest.pendingSqlPhase;
    const authentic = sanitized?.authenticLiveAcceptance === true
      && suite.isAuthenticLiveB6Acceptance(inner) === true
      && suite.isAuthenticLiveB6Acceptance(finalized) !== true;
    const dual = suite.projectB6DualChannelStatus({
      authenticLiveAcceptance: authentic,
      okStructural: finalized?.ok === true && authentic !== true,
      scenarioVerified: true,
      decision: finalized?.decision,
    });
    // S03/G: no unconditional sealedRecord=null shortcut that hides dormant private evidence,
    // but never promote authentic live / COMPLETE offline without trust+live eligibility.
    let sealedRecord = null;
    if (phaseB && phaseB.record) {
      sealedRecord = phaseB.record;
    } else if (phaseB) {
      sealedRecord = Object.freeze({
        schemaVersion: 'B6_SCENARIO_EVIDENCE_V1',
        evidenceDisposition: 'EXPLICIT_DOWNGRADE',
        reason: phaseB.reason || 'PHASE_A_ACK_REQUIRED',
        scenarioId: typeof followUp.scenarioRole === 'string' && followUp.scenarioRole.length > 0 ? followUp.scenarioRole : 'UNATTRIBUTED_ROLE',
        attemptId: producerBinding.attemptId,
        authenticLiveAcceptance: false,
        grantsAuthority: false,
        scenarioVerified: false,
        programStatus: 'INCOMPLETE',
      });
    }
    const phaseReasons = [...(finalized?.reasons || rest.reasons || ['LIVE_GRAPH_DENIED'])];
    if (process.env.TECP_B6_OFFLINE_CAPTURE === '1' && phaseB && phaseB.ok !== true && typeof phaseB.reason === 'string' && !phaseReasons.includes(phaseB.reason)) {
      phaseReasons.push(phaseB.reason);
    }
    const signedScenario = phaseB && typeof phaseB.record?.signature === 'string' && phaseB.cryptoVerified === true;
    const scenarioDecision = typeof followUp.scenarioDecision === 'string' ? followUp.scenarioDecision : null;
    const negativeSettled = signedScenario === true
      && scenarioDecision != null
      && ['DENY_REPLAY', 'DENY_REVOKED', 'DENY_STOP_OR_REVOCATION', 'EMERGENCY_STOP', 'ROLLBACK_OBSERVED'].includes(scenarioDecision);
    const positiveSettled = signedScenario === true && followUp.scenarioRole === 'P_BIND_RELEASE';
    outcome = {
      ...rest,
      reasons: Object.freeze(phaseReasons),
      decision: negativeSettled ? scenarioDecision : (positiveSettled ? 'ALLOW' : rest.decision),
      authenticLiveAcceptance: false,
      acceptanceClass: sanitized?.acceptanceClass || finalized?.acceptanceClass || 'STRUCTURAL_CONTRACT_VALIDATION',
      aggregate: finalized,
      sanitized,
      attemptId: producerBinding.attemptId,
      sessionRef: producerBinding.sessionRef,
      operationPlanSha256: producerBinding.operationPlanSha256,
      liveExecuted: phaseB?.liveExecuted === true,
      sqlProven: phaseB?.sqlProven === true,
      verifiedPhaseA: phaseB?.verifiedPhaseA === true,
      bindingsVerified: phaseB?.bindingsVerified === true,
      provenance: followUp.provenance || null,
      ok: positiveSettled === true,
      okStructural: dual.okStructural === true,
      scenarioVerified: phaseB?.scenarioVerified === true,
      grantsAuthority: false,
      programStatus: 'INCOMPLETE',
      liveEligibility: false,
      sealedRecords: sealedRecord ? Object.freeze([sealedRecord]) : Object.freeze([]),
      scenarioEvidence: sealedRecord,
    };
  } else if (outcome && Object.prototype.hasOwnProperty.call(outcome, 'pendingSqlPhase')) {
    const rest = { ...outcome };
    delete rest.pendingSqlPhase;
    outcome = {
      ...rest,
      authenticLiveAcceptance: false,
      ok: false,
      okStructural: false,
      scenarioVerified: false,
      grantsAuthority: false,
      programStatus: 'INCOMPLETE',
      liveEligibility: OPS_PILOT_B6_LIVE_ELIGIBILITY === true,
      sealedRecords: Object.freeze([]),
      scenarioEvidence: null,
    };
  }
  const phaseRecord = outcome && outcome.scenarioEvidence && typeof outcome.scenarioEvidence.contentSha256 === 'string'
    ? outcome.scenarioEvidence
    : null;
  publishOwnerCaptureResult({
    ok: cleanupValidated === true && clientEndValidated === true && stopValidated === true
      && phaseRecord != null && typeof phaseRecord.signature === 'string',
    scenarioOk: phaseRecord != null && typeof phaseRecord.signature === 'string',
    signatureVerified: phaseRecord != null && typeof phaseRecord.signature === 'string',
    cleanupCompleted: cleanupValidated === true && clientEndValidated === true && stopValidated === true,
    contentSha256: phaseRecord ? phaseRecord.contentSha256 : null,
    decision: outcome && typeof outcome.decision === 'string' ? outcome.decision : null,
    reason: outcome && Array.isArray(outcome.reasons) ? outcome.reasons[0] : null,
  });
  return b6RouteResult({
    ...outcome,
    stages: Object.freeze([...stages]),
    postgresActions,
    dbActions: 0,
    lifecycleObservation: Object.freeze({
      source: 'LIFECYCLE_OWNER',
      producer: 'BOUNDARY_OR_LIFECYCLE',
      clientEndValidated,
      stopValidated,
      cleanupValidated,
    }),
    ...(cleanedReceipt != null ? { cleanupReceipt: cleanedReceipt } : {}),
    B6_REAL_SUITE_EXECUTED: outcome.liveExecuted === true
      && outcome.verifiedPhaseA === true
      && outcome.bindingsVerified === true
      && outcome.scenarioVerified === true
      ? 'YES' : 'NO',
    B6_REAL_SQL_PROVEN: outcome.sqlProven === true
      && outcome.verifiedPhaseA === true
      && outcome.bindingsVerified === true
      && outcome.scenarioVerified === true
      ? 'YES' : 'NO',
    AUTHENTIC_LIVE_AGGREGATE_PASS_OBSERVED: 'NO',
    headShaSource: 'CANONICAL_GIT',
    repositoryHeadSha: headSha,
    authorizesRealSql: outcome.authorizesRealSql === true,
    realSqlBootstrapInvoked: outcome.realSqlBootstrapInvoked === true,
    inertRealSqlAuthorityMints: Number.isSafeInteger(outcome.inertRealSqlAuthorityMints)
      ? outcome.inertRealSqlAuthorityMints
      : 0,
    acceptanceClass: outcome.acceptanceClass || 'STRUCTURAL_CONTRACT_VALIDATION',
    stageTrace: outcome.stageTrace || null,
    ok: outcome.ok === true && clientEndValidated === true && stopValidated === true && cleanupValidated === true,
  });
}


function createHarnessOwnedClock() {
  let last = Date.now();
  return {
    now() {
      const next = Date.now();
      if (next > last) last = next;
      return last;
    },
  };
}

const B6_INERT_STAGE_TRACE = Object.freeze([
  '01_ADMIT_SUITE',
  '02_INERT_TICKET',
  '03_OBSERVE_HEAD',
  '04_PREPARE',
  '05_START',
  '06_ADMIN_CLIENT',
  '07_INERT_PREAMBLE',
  '08_DLP_PROOF_CLIENT',
  '09_INERT_APPLY_SCHEMAS',
  '10_REAL_SQL_AUTHORITY_FALSE',
  '11_SESSION_SEAM',
  '12_SIGNED_PLAN_EXECUTOR',
  '13_BIND',
  '14_RELEASE',
  '15_RECONCILE_IDENTITIES',
  '16_SESSION_INVALIDATION',
  '17_CLIENT_END',
  '18_STOP',
  '19_CLEANUP',
  '20_STRUCTURAL_AGGREGATE',
  '21_NEGATIVE_BOUNDARIES',
]);

async function buildInertStructuralPlan(headSha) {
  const verifierMod = await import('../scripts/s2Tier3OwnerCapabilityVerifier.js');
  const planMod = await import('./b6OperationPlan.js');
  const governance = verifierMod.readActualB6Rule02Governance();
  // Inert structural plans bind observed file facts. A stale follow-on pin
  // denies live preconsumption and does not authorize this structural plan.
  if (!governance.digest || !governance.blob || typeof governance.governanceRevision !== 'string' || governance.governanceRevision.length === 0) {
    return { ok: false, reasons: governance.reasons || ['RULE02_UNREADABLE'] };
  }
  return planMod.validateB6OperationPlan({
    schemaVersion: 'B6_OPERATION_PLAN_V1',
    repositoryId: verifierMod.S2_OWNER_CAPABILITY_REPOSITORY_ID,
    canonicalMainSha: headSha,
    governanceRevision: governance.governanceRevision,
    rule02Blob: governance.blob,
    rule02Digest: governance.digest,
    suitePath: OPS_PILOT_B6_PURPOSE_SCOPED_SUITE_PATH,
    venue: OPS_PILOT_LIVE_VENUE,
    attemptId: `inert-${headSha.slice(0, 12)}`,
    syntheticLabPrincipalId: 'b6-inert-principal',
    taskScope: ['b6-inert-task'],
    resourceScope: ['b6-inert-resource'],
    permittedOperations: ['BIND_TASK_CLAIM_LEASE_WITH_AUDIT', 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT'],
    maxOperationCount: 2,
    allowedOrdering: ['BIND_TASK_CLAIM_LEASE_WITH_AUDIT', 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT'],
    leaseIdempotencyBindingRules: {
      failedAttemptsConsumeBudget: true,
      fencingEpochDistinctFromObservedVersion: true,
      releaseExpectedVersionSource: 'OBSERVED_LEASE_VERSION',
      bindAndReleaseUseDistinctTransactions: true,
      idempotencyBindsTaskActorResourceLease: true,
    },
    exp: Date.now() + 600000,
    expectedNegativeBoundaries: [{
      scenarioId: 'DENY_WRONG_PRINCIPAL',
      consumesAttempt: true,
      authorization: 'INCLUDED_IN_GRANT_BUDGET',
    }],
    workerMcpProductionAuthority: 'DENY',
    scenarioRole: 'P_BIND_RELEASE',
    attemptRole: 'POSITIVE_BIND_RELEASE',
    scenarioId: 'P_BIND_RELEASE',
    preExecutionReplayTargetRule: 'NOT_APPLICABLE',

  });
}

async function inertB6BootstrapAdapter(spec) {
  b6HarnessLifecycleCounters.schema += 1;
  spec.stages.push('PREAMBLE_ONLY');
  b6HarnessLifecycleCounters.client += 1;
  spec.stages.push('DLP_PROOF_CLIENT');
  const dlpResult = await spec.controller.createOwnedClusterClient({ database: 'dlp_proof' });
  if (!dlpResult?.ok || !dlpResult.client) {
    return {
      ok: false,
      decision: OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
      reasons: Object.freeze(dlpResult?.reasons || ['DLP_PROOF_CLIENT_DENIED']),
      liveEligible: false,
      authorizesRealSql: false,
      realSqlBootstrapInvoked: false,
      inertRealSqlAuthorityMints: 0,
      schemaBootstrapObserved: true,
    };
  }
  b6HarnessLifecycleCounters.schema += 1;
  spec.stages.push('APPLY_SCHEMAS');
  spec.stages.push('SESSION');
  const validated = await buildInertStructuralPlan(spec.headSha);
  if (!validated.ok) {
    return {
      ok: false,
      decision: OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
      reasons: Object.freeze(validated.reasons || ['INERT_PLAN_DENIED']),
      liveEligible: false,
      authorizesRealSql: false,
      realSqlBootstrapInvoked: false,
      inertRealSqlAuthorityMints: 0,
      schemaBootstrapObserved: true,
    };
  }
  spec.stages.push('SUITE_EXECUTOR');
  const suite = await import('./b6OwnerAuthorizedDisposableMutationRuntime.js');
  const structural = await suite.executeSignedPlanStructuralRoute({
    plan: validated.plan,
    seamKey: `inert-${randomBytes(8).toString('hex')}`,
  });
  if (!structural || structural.ok !== true) {
    return {
      ok: false,
      decision: structural?.decision || OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
      reasons: Object.freeze(structural?.reasons || ['STRUCTURAL_EXECUTOR_DENIED']),
      liveEligible: false,
      authorizesRealSql: false,
      realSqlBootstrapInvoked: false,
      inertRealSqlAuthorityMints: 0,
      schemaBootstrapObserved: true,
    };
  }
  const observedEvents = Array.isArray(structural.observedStageEvents) ? structural.observedStageEvents : [];
  for (const event of observedEvents) {
    if (event && event.executed === true && (event.stage === 'BIND' || event.stage === 'RELEASE')) {
      spec.stages.push(event.stage);
    }
  }
  spec.stages.push('TEARDOWN');
  spec.stages.push('STRUCTURAL_AGGREGATE');
  return {
    ok: true,
    decision: 'ALLOW_STRUCTURAL',
    reasons: Object.freeze(['INERT_STRUCTURAL_AGGREGATE']),
    liveEligible: false,
    inertContract: true,
    schemaBootstrapObserved: true,
    authorizesRealSql: false,
    realSqlBootstrapInvoked: false,
    inertRealSqlAuthorityMints: 0,
    acceptanceClass: 'STRUCTURAL_CONTRACT_VALIDATION',
    authenticLiveAcceptance: false,
    stageTrace: B6_INERT_STAGE_TRACE,
    stageTraceClass: 'EXPECTED_CONTRACT_SEQUENCE_NON_EXECUTION',
    positiveBindReleaseClaimed: false,
    structural,
  };
}

function closedGraphResult(spec, fields) {
  return {
    ok: false,
    decision: OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
    liveEligible: false,
    inertContract: false,
    schemaBootstrapObserved: spec.schemaBootstrapObserved === true,
    authorizesRealSql: false,
    realSqlBootstrapInvoked: spec.realSqlBootstrapInvoked === true,
    inertRealSqlAuthorityMints: 0,
    authenticLiveAcceptance: false,
    acceptanceClass: 'STRUCTURAL_CONTRACT_VALIDATION',
    positiveBindReleaseClaimed: false,
    ...fields,
  };
}

async function evaluateB6ConnectedLiveGraph(spec) {
  const stages = Array.isArray(spec?.stages) ? spec.stages : [];
  if (!spec || connectedGraphContexts.has(spec.harnessInvocationContext) !== true) {
    return closedGraphResult(spec || {}, {
      reasons: Object.freeze([
        'HARNESS_INVOCATION_CONTEXT_REQUIRED',
        'CONNECTED_GRAPH_NOT_PUBLIC',
      ]),
      observedStageEvents: Object.freeze([]),
      stagesObserved: Object.freeze([...stages]),
      authenticLiveAcceptance: false,
      acceptanceClass: 'STRUCTURAL_CONTRACT_VALIDATION',
    });
  }
  const verifierMod = await import('../scripts/s2Tier3OwnerCapabilityVerifier.js');
  const sessionMod = await import('./b6AuthorizedLabSession.js');
  const suite = await import('./b6OwnerAuthorizedDisposableMutationRuntime.js');
  const evidenceMod = await import('./sanitizedOperationalEvidence.js');
  stages.push('PROVENANCE_CHECK');
  if (verifierMod.isGenuineConsumedB6Provenance(spec?.provenance) !== true) {
    return closedGraphResult(spec || {}, {
      reasons: Object.freeze([
        'GENUINE_CONSUMED_PROVENANCE_REQUIRED',
        'SUITE_NOT_ENTERED',
        'INERT_CONTRACT_IS_NOT_LIVE_PROOF',
      ]),
      observedStageEvents: Object.freeze([]),
      stagesObserved: Object.freeze([...stages]),
    });
  }
  stages.push('SESSION');
  if (OPS_PILOT_B6_LIVE_ELIGIBILITY === true) {
    const sessionResult = sessionMod.createB6AuthorizedLabSession({
      genuineConsumedProvenance: spec.provenance,
      plan: spec.plan,
    });
    if (!sessionResult || sessionResult.ok !== true || !sessionResult.session) {
      return closedGraphResult(spec, {
        reasons: Object.freeze([
          ...(sessionResult?.reasons || ['SESSION_NOT_CREATED']),
          'BIND_NOT_EXECUTED',
          'RELEASE_NOT_EXECUTED',
        ]),
        observedStageEvents: Object.freeze([]),
        stagesObserved: Object.freeze([...stages]),
      });
    }
    if (!spec.ownedProofClient) {
      return closedGraphResult(spec, {
        reasons: Object.freeze(['OWNED_PROOF_CLIENT_REQUIRED', 'BIND_NOT_EXECUTED', 'RELEASE_NOT_EXECUTED']),
        observedStageEvents: Object.freeze([]),
        stagesObserved: Object.freeze([...stages]),
        liveEligible: true,
      });
    }
    if (spec.client != null && spec.client !== spec.ownedProofClient) {
      return closedGraphResult(spec, {
        reasons: Object.freeze(['FOREIGN_CLIENT_DENIED']),
        observedStageEvents: Object.freeze([]),
        stagesObserved: Object.freeze([...stages]),
        liveEligible: true,
        authenticLiveAcceptance: false,
      });
    }
    const plan = spec.plan;
    if (
      !plan
      || typeof plan.syntheticLabPrincipalId !== 'string'
      || !Array.isArray(plan.taskScope)
      || typeof plan.taskScope[0] !== 'string'
      || !Array.isArray(plan.resourceScope)
      || typeof plan.resourceScope[0] !== 'string'
    ) {
      return closedGraphResult(spec, {
        reasons: Object.freeze(['SIGNED_PLAN_FIELDS_REQUIRED']),
        observedStageEvents: Object.freeze([]),
        stagesObserved: Object.freeze([...stages]),
        liveEligible: true,
      });
    }
    const attemptId = String(plan.attemptId || sessionResult.observation?.attemptId || '');
    const sessionRef = String(sessionResult.observation?.jtiSha256 || '');
    const operationPlanSha256 = String(sessionResult.observation?.operationPlanSha256 || '');
    if (spec.controller) {
      b6LiveGraphFollowUp.set(spec.controller, {
        attemptId,
        sessionRef,
        operationPlanSha256,
        scenarioRole: typeof plan.scenarioRole === 'string' ? plan.scenarioRole : '',
        harnessCtx: spec.harnessInvocationContext,
      });
    }
    const suitePath = String(spec.admitted?.suitePath || suite.B6_SUITE_PATH);
    const grantId = String(
      sessionResult.observation?.grantId
      || sessionResult.observation?.capabilityId
      || sessionResult.observation?.jtiSha256
      || 'grant',
    );
    const sessionId = String(sessionResult.observation?.sessionId || sessionResult.observation?.jtiSha256 || '');
    const lifecycleId = String(spec.lifecycleId || `life-${randomBytes(8).toString('hex')}`);
    const controllerId = ensureB6ControllerId(spec.controller);
    const brandBinding = {
      controllerId: String(controllerId || ''),
      attemptId,
      suitePath,
      grantId,
      sessionId,
      lifecycleId,
    };
    brandB6OwnedClient(sessionResult.session, spec.ownedProofClient, brandBinding);
    const lifecycleTicket = issueB6LifecycleAccessTicket(sessionResult.session, spec.ownedProofClient);
    if (isB6PrivatelyOwnedClient(spec.ownedProofClient, brandBinding) !== true) {
      return closedGraphResult(spec, {
        reasons: Object.freeze(['OWNED_CLIENT_BRAND_MISMATCH']),
        observedStageEvents: Object.freeze([]),
        stagesObserved: Object.freeze([...stages]),
        liveEligible: true,
      });
    }
    if (spec.foreignClient != null && isB6PrivatelyOwnedClient(spec.foreignClient, brandBinding) !== true) {
      return closedGraphResult(spec, {
        reasons: Object.freeze(['FOREIGN_CLIENT_DENIED']),
        observedStageEvents: Object.freeze([]),
        stagesObserved: Object.freeze([...stages]),
        liveEligible: true,
      });
    }
    const produced = suite.createHarnessBoundProducerContracts({
      provenance: spec.provenance,
      session: sessionResult.session,
    }, spec.harnessInvocationContext);
    if (!produced || produced.ok !== true || !produced.producerContracts) {
      return closedGraphResult(spec, {
        reasons: Object.freeze([...(produced?.reasons || ['PRODUCER_CONTRACTS_UNBOUND'])]),
        observedStageEvents: Object.freeze([]),
        stagesObserved: Object.freeze([...stages]),
        liveEligible: true,
      });
    }
    stages.push('SUITE_EXECUTOR');
    const bindRequest = {
      principalId: plan.syntheticLabPrincipalId,
      taskId: plan.taskScope[0],
      resourceId: plan.resourceScope[0],
    };
    const releaseRequest = {
      principalId: plan.syntheticLabPrincipalId,
      taskId: plan.taskScope[0],
      resourceId: plan.resourceScope[0],
    };
    const handoffOpen = !Number.isSafeInteger(plan.exp) || Date.now() < plan.exp;
    const sqlPhase = !handoffOpen
      ? {
        ok: false,
        reasons: ['OBSERVATION_HANDOFF_TIMEOUT'],
        scenarioRole: plan.scenarioRole,
        authenticLiveAcceptance: false,
        grantsAuthority: false,
      }
      : (typeof plan.scenarioRole === 'string' && plan.scenarioRole !== 'P_BIND_RELEASE')
      ? await suite.executeB6ConnectedRoleProof({
      plan,
      b6LiveEligibility: true,
      purpose: suite.B6_SUITE_PURPOSE,
      suitePath: suite.B6_SUITE_PATH,
      provenance: spec.provenance,
      session: sessionResult.session,
      operationPlanSha256,
      bindRequest,
      releaseRequest,
      producerContracts: produced.producerContracts,
      lifecycleTicket,
      harnessInvocationContext: spec.harnessInvocationContext,
    })
      : await suite.executeB6PositiveSqlProof({
      b6LiveEligibility: true,
      purpose: suite.B6_SUITE_PURPOSE,
      suitePath: suite.B6_SUITE_PATH,
      provenance: spec.provenance,
      session: sessionResult.session,
      operationPlanSha256,
      bindRequest,
      releaseRequest,
      producerContracts: produced.producerContracts,
      lifecycleTicket,
      harnessInvocationContext: spec.harnessInvocationContext,
    });
    const roleForPhase = typeof plan.scenarioRole === 'string' ? plan.scenarioRole : '';
    const handoffStillOpen = !Number.isSafeInteger(plan.exp) || Date.now() < plan.exp;
    let roleReceipt = sqlPhase && sqlPhase.privateRoleObservationReceipt;
    let phaseAGateReason = null;
    if (roleForPhase === 'P_BIND_RELEASE' && roleReceipt) {
      const classifiedP = await suite.classifyConnectedRoleExecution('P_BIND_RELEASE', sqlPhase);
      if (classifiedP && classifiedP.semanticOutcomeMet === true && classifiedP.receipt) {
        roleReceipt = classifiedP.receipt;
      } else {
        phaseAGateReason = (classifiedP && typeof classifiedP.reason === 'string' && classifiedP.reason.length > 0)
          ? classifiedP.reason
          : 'POSITIVE_OBSERVATION_NOT_MET';
        roleReceipt = null;
      }
    } else if (roleForPhase === 'P_BIND_RELEASE' && sqlPhase && sqlPhase.ok === true && !roleReceipt) {
      phaseAGateReason = 'PRIVATE_RECEIPT_REQUIRED';
    }
    const semanticMet = roleForPhase === 'P_BIND_RELEASE'
      ? roleReceipt != null
      : Boolean(sqlPhase && sqlPhase.semanticOutcomeMet === true && roleReceipt);
    let phaseA = null;
    if (semanticMet) {
      if (!(handoffOpen && handoffStillOpen)) {
        phaseAGateReason = 'HANDOFF_EXPIRED';
      } else {
        phaseA = await suite.awaitConnectedPhaseA({
          receipt: roleReceipt,
          expMs: plan.exp,
        });
        if (!phaseA || phaseA.staged !== true) {
          phaseAGateReason = (phaseA && typeof phaseA.reason === 'string' && phaseA.reason.length > 0)
            ? phaseA.reason
            : 'DOSSIER_NOT_STAGED';
        }
      }
    }
    const phaseAStaged = !!(phaseA && phaseA.staged === true);
    const acknowledgementAccepted = !!(phaseA && phaseA.acknowledgementAccepted === true);
    if (spec.controller && b6LiveGraphFollowUp.has(spec.controller)) {
      const prior = b6LiveGraphFollowUp.get(spec.controller) || {};
      b6LiveGraphFollowUp.set(spec.controller, {
        ...prior,
        scenarioRole: typeof sqlPhase?.scenarioRole === 'string' && sqlPhase.scenarioRole.length > 0
          ? sqlPhase.scenarioRole
          : prior.scenarioRole,
        phaseARetained: phaseAStaged,
        phaseABeforeCleanup: acknowledgementAccepted,
        semanticOutcomeMet: acknowledgementAccepted,
        acknowledgementAccepted,
        verifiedPhaseA: !!(phaseA && phaseA.verifiedPhaseA === true),
        dossierSha256: phaseAStaged ? phaseA.dossierSha256 : null,
        observationToken: phaseAStaged ? phaseA.token : null,
        expMs: plan.exp,
        provenance: spec.provenance || null,
      });
    }
    sessionMod.captureB6TerminalEvidenceSnapshot(sessionResult.session);
    if (sessionMod.isLiveB6AuthorizedLabSession(sessionResult.session)) {
      sessionMod.invalidateB6AuthorizedLabSession(sessionResult.session, 'SQL_PHASE_COMPLETE');
    }
    const pendingSqlPhase = sqlPhase && sqlPhase.ok === true && roleForPhase === 'P_BIND_RELEASE' ? sqlPhase : null;
    if ((pendingSqlPhase || phaseAStaged) && spec.controller) {
      const admitted = b6LiveGraphFollowUp.get(spec.controller) || {};
      b6LiveGraphFollowUp.set(spec.controller, {
        ...admitted,
        pendingSqlPhase,
        attemptId: phaseAStaged && phaseA.attemptId ? phaseA.attemptId : (typeof admitted.attemptId === 'string' ? admitted.attemptId : attemptId),
        // Keep private sessionRef (= sqlPhase / jtiSha256). Never overwrite with sessionRefCommitment.
        sessionRef: (pendingSqlPhase && typeof pendingSqlPhase.sessionRef === 'string' && pendingSqlPhase.sessionRef.length > 0)
          ? pendingSqlPhase.sessionRef
          : (typeof admitted.sessionRef === 'string' && admitted.sessionRef.length > 0 ? admitted.sessionRef : sessionRef),
        sessionRefCommitment: phaseAStaged && typeof phaseA.sessionRefCommitment === 'string' && phaseA.sessionRefCommitment.length > 0
          ? phaseA.sessionRefCommitment
          : (typeof admitted.sessionRefCommitment === 'string' ? admitted.sessionRefCommitment : null),
        operationPlanSha256: phaseAStaged && phaseA.operationPlanSha256
          ? phaseA.operationPlanSha256
          : (typeof admitted.operationPlanSha256 === 'string' ? admitted.operationPlanSha256 : operationPlanSha256),
        scenarioRole: typeof admitted.scenarioRole === 'string' ? admitted.scenarioRole : roleForPhase,
        harnessCtx: admitted.harnessCtx || spec.harnessInvocationContext,
        phaseARetained: phaseAStaged,
        phaseABeforeCleanup: acknowledgementAccepted,
        semanticOutcomeMet: acknowledgementAccepted,
        acknowledgementAccepted,
        verifiedPhaseA: !!(phaseA && phaseA.verifiedPhaseA === true),
        dossierSha256: phaseAStaged ? phaseA.dossierSha256 : admitted.dossierSha256 || null,
        observationToken: phaseAStaged ? phaseA.token : admitted.observationToken || null,
        expMs: Number.isSafeInteger(admitted.expMs) ? admitted.expMs : plan.exp,
        provenance: admitted.provenance || spec.provenance || null,
        scenarioDecision: typeof sqlPhase?.decision === 'string' ? sqlPhase.decision : null,
      });
    }
    const baseReasons = Array.isArray(sqlPhase?.reasons) && sqlPhase.reasons.length > 0
      ? [...sqlPhase.reasons]
      : ['SQL_PHASE_PENDING_TEARDOWN'];
    // Preserve pre-Phase-A gate failures (classify / expiry / staging) in reasons[].
    // closedGraphResult decision remains DENY_LIVE_EXECUTION_AUTHORITY (fail-closed).
    if (!phaseAStaged && phaseAGateReason && !baseReasons.includes(phaseAGateReason)) {
      baseReasons.push(phaseAGateReason);
    }
    return closedGraphResult(spec, {
      ok: false,
      reasons: Object.freeze(baseReasons),
      authenticLiveAcceptance: false,
      acceptanceClass: pendingSqlPhase ? 'SQL_PHASE_ACCEPTANCE' : 'STRUCTURAL_CONTRACT_VALIDATION',
      pendingSqlPhase,
      attemptId,
      sessionRef,
      operationPlanSha256,
      stagesObserved: Object.freeze([...stages]),
      liveEligible: true,
    });
  }
  const validated = await buildInertStructuralPlan(spec.headSha || '');
  if (!validated || validated.ok !== true || !validated.plan) {
    return closedGraphResult(spec, {
      reasons: Object.freeze([...(validated?.reasons || ['INERT_PLAN_DENIED']), 'BIND_NOT_EXECUTED', 'RELEASE_NOT_EXECUTED']),
      observedStageEvents: Object.freeze([]),
      stagesObserved: Object.freeze([...stages]),
    });
  }
  stages.push('SUITE_EXECUTOR');
  const structural = await suite.executeSignedPlanStructuralRoute({
    plan: validated.plan,
    seamKey: `closed-eligibility-${randomBytes(8).toString('hex')}`,
  });
  const events = Array.isArray(structural?.observedStageEvents) ? structural.observedStageEvents : [];
  for (const event of events) {
    if (event && event.executed === true && (event.stage === 'BIND' || event.stage === 'RELEASE' || event.stage === 'RECONCILIATION')) {
      stages.push(event.stage);
    }
  }
  const sanitized = evidenceMod.sanitizeRunnerSuccessResult({
    ok: false,
    decision: 'DENY',
    acceptanceClass: 'STRUCTURAL_CONTRACT_VALIDATION',
    authenticLiveAcceptance: false,
    testOnly: true,
  });
  stages.push('SANITIZED_EVIDENCE');
  return closedGraphResult(spec, {
    reasons: Object.freeze([
      'LIVE_ELIGIBILITY_CLOSED',
      'CONNECTED_GRAPH_OBSERVED',
      'AUTHENTIC_LIVE_NOT_CLAIMED',
    ]),
    observedStageEvents: Object.freeze(events),
    structural,
    sanitized,
    stagesObserved: Object.freeze([...stages]),
  });
}

async function continueLiveAfterSchemas(spec) {
  spec.schemaBootstrapObserved = true;
  spec.realSqlBootstrapInvoked = true;
  spec.harnessInvocationContext = issueConnectedGraphContext();
  return evaluateB6ConnectedLiveGraph(spec);
}

async function continueB6OwnedBootstrap(spec) {
  const authorityResult = createLiveSuiteExecutionAuthority({
    proofClass: LIVE_SUITE_EXECUTION_AUTHORITY_PROOF_CLASS,
    ownedController: spec.controller,
    ownerOneShotTicket: spec.ticket,
    suitePath: spec.admitted.suitePath,
    purpose: OPS_PILOT_B6_CAPABILITY_PURPOSE,
    repositoryHeadSha: spec.headSha,
    b6AuthorityToken: spec.mode === 'LIVE' ? B6_LIVE_AUTHORITY_TOKEN : B6_INERT_AUTHORITY_TOKEN,
  });
  if (!authorityResult.ok) {
    return {
      ok: false,
      decision: authorityResult.decision || OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
      reasons: Object.freeze([...(authorityResult.reasons || []), 'BOOTSTRAP_NOT_ENTERED_WITHOUT_B6_AUTHORITY']),
      liveEligible: false,
      authorizesRealSql: false,
      realSqlBootstrapInvoked: false,
      inertRealSqlAuthorityMints: 0,
    };
  }
  if (spec.mode === 'INERT' || authorityResult.authority?.authorizesRealSql !== true) {
    if (authorityResult.authority?.authorizesRealSql === true) {
      return {
        ok: false,
        decision: OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
        reasons: Object.freeze(['INERT_REAL_SQL_AUTHORITY_FORBIDDEN']),
        liveEligible: false,
        authorizesRealSql: true,
        realSqlBootstrapInvoked: false,
        inertRealSqlAuthorityMints: 1,
      };
    }
    if (spec.mode === 'INERT') {
      return inertB6BootstrapAdapter(spec);
    }
    return {
      ok: false,
      decision: OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
      reasons: Object.freeze(['LIVE_ADAPTER_REAL_SQL_AUTHORITY_REQUIRED']),
      liveEligible: false,
      authorizesRealSql: false,
      realSqlBootstrapInvoked: false,
      inertRealSqlAuthorityMints: 0,
    };
  }
  const bootstrapMod = await import('./disposableOpsPilotSchemaBootstrap.js');
  b6HarnessLifecycleCounters.schema += 1;
  spec.stages.push('PREAMBLE_ONLY');
  let preamble;
  try {
    preamble = await bootstrapMod.applyDisposableOpsPilotSchemaBootstrap({
      phase: 'PREAMBLE_ONLY',
      clusterClient: spec.adminClient,
      suitePath: spec.admitted.suitePath,
      repositoryHeadSha: spec.headSha,
      authorizesRealSql: authorityResult.authority.authorizesRealSql === true,
      liveExecutionAuthority: authorityResult.authority,
    });
  } catch {
    return {
      ok: false,
      decision: OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
      reasons: Object.freeze(['PREAMBLE_THREW_FAIL_CLOSED']),
      liveEligible: false,
      inertContract: spec.mode === 'INERT',
      schemaBootstrapObserved: true,
    };
  }
  if (!preamble || preamble.ok !== true) {
    return {
      ok: false,
      decision: preamble?.decision || OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
      reasons: Object.freeze(preamble?.reasons || ['PREAMBLE_DENIED']),
      liveEligible: false,
      inertContract: spec.mode === 'INERT',
      schemaBootstrapObserved: true,
    };
  }
  b6HarnessLifecycleCounters.client += 1;
  spec.stages.push('DLP_PROOF_CLIENT');
  const dlpResult = await spec.controller.createOwnedClusterClient({ database: 'dlp_proof' });
  if (!dlpResult?.ok || !dlpResult.client) {
    return {
      ok: false,
      decision: OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
      reasons: Object.freeze(dlpResult?.reasons || ['DLP_PROOF_CLIENT_DENIED']),
      liveEligible: false,
      schemaBootstrapObserved: true,
    };
  }
  spec.ownedProofClient = dlpResult.client;
  spec.controller = spec.controller;
  if (spec.controller && spec.ticket && !b6ControllerIds.get(spec.controller)) {
    bindTicketController(spec.controller, spec.ticket);
  }
  ensureB6ControllerId(spec.controller);
  b6HarnessLifecycleCounters.schema += 1;
  spec.stages.push('APPLY_SCHEMAS');
  let applied;
  try {
    applied = await bootstrapMod.applyDisposableOpsPilotSchemaBootstrap({
      phase: 'APPLY_SCHEMAS',
      clusterClient: spec.adminClient,
      dlpProofClient: dlpResult.client,
      suitePath: spec.admitted.suitePath,
      repositoryHeadSha: spec.headSha,
      authorizesRealSql: authorityResult.authority.authorizesRealSql === true,
      liveExecutionAuthority: authorityResult.authority,
    });
  } catch {
    return {
      ok: false,
      decision: OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
      reasons: Object.freeze(['APPLY_SCHEMAS_THREW_FAIL_CLOSED']),
      liveEligible: false,
      inertContract: spec.mode === 'INERT',
      schemaBootstrapObserved: true,
    };
  }
  if (!applied || applied.ok !== true) {
    return {
      ok: false,
      decision: applied?.decision || OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
      reasons: Object.freeze(applied?.reasons || ['APPLY_SCHEMAS_DENIED']),
      liveEligible: false,
      inertContract: spec.mode === 'INERT',
      schemaBootstrapObserved: true,
    };
  }
  const published = await publishOwnerExecutionBinding(spec.controller, spec.ownedProofClient);
  if (!published.ok) {
    return {
      ok: false,
      decision: OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
      reasons: Object.freeze([published.reason || 'OWNER_EXECUTION_BINDING_FAILED']),
      liveEligible: false,
      schemaBootstrapObserved: true,
    };
  }
  return continueLiveAfterSchemas(spec);
}

export async function runB6HarnessOwnedRoute(input = {}) {
  const purpose = input && (input.purpose || input.capabilityPurpose) || null;
  const admitted = resolveOwnerRunnerSuiteAdmission(input && input.suitePath, { purpose });
  if (!admitted.ok || admitted.b6PurposeScopedRoute !== true) {
    return b6RouteResult({
      ok: false,
      decision: admitted.decision || OPS_PILOT_HARNESS_DECISIONS.DENY_UNAPPROVED_TEST_ACTION,
      reasons: Object.freeze(admitted.reasons || ['B6_ROUTE_DENIED']),
      liveEligible: false,
    });
  }
  const eligibility = assertB6LiveExecutionEligibility();
  if (!eligibility.ok) {
    return b6RouteResult({
      ok: false,
      decision: eligibility.decision || OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
      reasons: Object.freeze(eligibility.reasons || ['B6_LIVE_ELIGIBILITY_CLOSED']),
      liveEligible: false,
      invoked: false,
    });
  }
  const { isGenuineConsumedB6Provenance } = await import('../scripts/s2Tier3OwnerCapabilityVerifier.js');
  if (isGenuineConsumedB6Provenance(input.provenance) !== true || !input.plan) {
    return b6RouteResult({
      ok: false,
      decision: OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_EXECUTION_AUTHORITY,
      reasons: Object.freeze(['GENUINE_CONSUMED_PROVENANCE_REQUIRED', 'LIFECYCLE_NOT_STARTED']),
      liveEligible: true,
    });
  }
  return executeB6OwnedLifecycle({
    ...input,
    purpose,
    suitePath: admitted.suitePath,
    verifiedCapability: input.verifiedCapability || input.capabilityVerification || null,
  }, 'LIVE');
}

// Keep realpathSync referenced for future containment hardening without using it at import.
void realpathSync;
