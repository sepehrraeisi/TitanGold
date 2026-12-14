/**
 * TECP-OPS-PILOT-001 S2 Tier-3 Owner capability verifier (verify-only).
 *
 * Ed25519 public-key verification only. No private keys, signing, or issuance.
 * OPERATIONAL_ISSUANCE_ENABLED=false — never mints independentOwnerCapabilityLatch.
 */

import { createHash, createPublicKey, verify } from 'node:crypto';
import { existsSync, readFileSync as readFsSync } from 'node:fs';
import { userInfo } from 'node:os';
import { basename, dirname, join as pathJoin, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createDurableLiveOwnerReplayRegistry,
  LIVE_OWNER_JTI_CLAIM_OUTCOMES,
} from '../src/liveOwnerCapabilityReplayLedger.js';

import {
  computeOperationPlanSha256,
  validateB6OperationPlan,
} from '../src/b6OperationPlan.js';
import { sanitizeCliTransportBoundary } from '../src/sanitizedOperationalEvidence.js';
import { parseRule02 } from '../../tecp/src/rule02Parser.js';

import {
  OPS_PILOT_APPROVED_TEST_ACTIONS,
  OPS_PILOT_DB_EXECUTION_AUTHORIZED,
  OPS_PILOT_GOVERNANCE_MERGE_BASE_SHA,
  OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
  OPS_PILOT_LIVE_VENUE,
  OPS_PILOT_MAX_ONESHOT_TTL_MS,
  OPS_PILOT_OWNER_TRUST_KID_FILENAME,
  OPS_PILOT_OWNER_TRUST_PUBKEY_FILENAME,
  OPS_PILOT_OWNER_TRUST_REGISTRY_RELATIVE_DIR,
  OPS_PILOT_PINNED_MAIN_SHA,
  OPS_PILOT_TIER3_AUTHORIZED,
  OPS_PILOT_B6_PURPOSE_SCOPED_SUITE_PATH,
  OPS_PILOT_B6_LIVE_ELIGIBILITY,
  OPS_PILOT_B6_CAPABILITY_PURPOSE,
  normalizeApprovedSuitePath,
  normalizeB6ApprovedSuitePath,
} from '../src/disposableOpsPilotDbHarness.js';

export const OPERATIONAL_ISSUANCE_ENABLED = false;
export const S2_OWNER_CAPABILITY_KIND = 'TECP_OPS_S2_TIER3_OWNER_CAPABILITY_V1';
export const S2_OWNER_CAPABILITY_PURPOSE = 'S2_WSL_LAB_OWNER_CAPABILITY_V1';
export const S2_OWNER_CAPABILITY_PURPOSE_WSL_LEGACY = S2_OWNER_CAPABILITY_PURPOSE;
export const S2_OWNER_CAPABILITY_PURPOSE_SIMIN = 'S2_SIMIN_HYPERV_LAB_OWNER_CAPABILITY_V1';
export const S2_OWNER_CAPABILITY_PURPOSE_B6 = 'S2_B6_OWNER_AUTHORIZED_DISPOSABLE_MUTATION_V1';
export const S2_B6_SCENARIO_EVIDENCE_ATTESTATION_PURPOSE = 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION';
export const S2_OWNER_CAPABILITY_ISSUER_B6 = 'titangold-owner-s2-b6-simin-hyperv-lab';
export const S2_OWNER_CAPABILITY_REPOSITORY_ID = 'sepehrraeisi/TitanGold';
export const S2_OWNER_CAPABILITY_ALG = 'Ed25519';
export const S2_OWNER_CAPABILITY_ISSUER = 'titangold-owner-s2-wsl-lab';
export const S2_OWNER_CAPABILITY_ISSUER_SIMIN = 'titangold-owner-s2-simin-hyperv-lab';
export const S2_OWNER_CAPABILITY_VENUE_SIMIN = 'SIMIN_HYPERV_UBUNTU_VM_TITANGOLD_S2_LAB_ONLY';
export const S2_OWNER_INSTALLED_TRUST_DEPS_PROOF_CLASS = 'OWNER_INSTALLED_FIXED_TRUST_VERIFIER_DEPS_V1';

export const S2_TIER3_OWNER_CAPABILITY_DECISIONS = Object.freeze({
  ALLOW_VERIFY_ONLY: 'ALLOW_VERIFY_ONLY',
  DENY_MALFORMED: 'DENY_MALFORMED',
  DENY_INVALID_SIGNATURE: 'DENY_INVALID_SIGNATURE',
  DENY_UNSUPPORTED_ALGORITHM: 'DENY_UNSUPPORTED_ALGORITHM',
  DENY_UNKNOWN_KID: 'DENY_UNKNOWN_KID',
  DENY_WRONG_REPOSITORY: 'DENY_WRONG_REPOSITORY',
  DENY_WRONG_SHA: 'DENY_WRONG_SHA',
  DENY_WRONG_SUITE: 'DENY_WRONG_SUITE',
  DENY_WRONG_PURPOSE: 'DENY_WRONG_PURPOSE',
  DENY_WRONG_KIND: 'DENY_WRONG_KIND',
  DENY_WRONG_CAPABILITY_ID: 'DENY_WRONG_CAPABILITY_ID',
  DENY_EXPIRED: 'DENY_EXPIRED',
  DENY_NBF_VIOLATION: 'DENY_NBF_VIOLATION',
  DENY_EXCESSIVE_TTL: 'DENY_EXCESSIVE_TTL',
  DENY_REPLAY: 'DENY_REPLAY',
  DENY_REPLAY_STORAGE: 'DENY_REPLAY_STORAGE',
  DENY_REVOKED: 'DENY_REVOKED',
  DENY_REVOCATION_UNAVAILABLE: 'DENY_REVOCATION_UNAVAILABLE',
  DENY_WORKER_SUPPLIED_TRUST_ANCHOR: 'DENY_WORKER_SUPPLIED_TRUST_ANCHOR',
  DENY_OPERATIONAL_ISSUANCE_DISABLED: 'DENY_OPERATIONAL_ISSUANCE_DISABLED',
  DENY_DEFAULT_FAIL_CLOSED: 'DENY_DEFAULT_FAIL_CLOSED',
  DENY_LIVE_SPAWN_INELIGIBLE: 'DENY_LIVE_SPAWN_INELIGIBLE',
  DENY_EVIDENCE_SIGNATURE_NOT_EXECUTION_CAPABILITY: 'DENY_EVIDENCE_SIGNATURE_NOT_EXECUTION_CAPABILITY',
  DENY_MISSING_TRUSTED_VERIFIER_DEPS: 'DENY_MISSING_TRUSTED_VERIFIER_DEPS',
  DENY_CALLER_SUPPLIED_TRUST_ANCHOR: 'DENY_CALLER_SUPPLIED_TRUST_ANCHOR',
  DENY_WRONG_VENUE: 'DENY_WRONG_VENUE',
  DENY_LEGACY_WSL_PURPOSE_FOR_SIMIN: 'DENY_LEGACY_WSL_PURPOSE_FOR_SIMIN',
  DENY_OWNER_TRUST_REGISTRY_MISSING: 'DENY_OWNER_TRUST_REGISTRY_MISSING',
  ALLOW_LIVE_SPAWN_ELIGIBLE_FUNCTIONAL_LAB: 'ALLOW_LIVE_SPAWN_ELIGIBLE_FUNCTIONAL_LAB',
});

const CLAIM_KEY_ORDER_LEGACY_WSL = Object.freeze([
  'alg',
  'capabilityId',
  'exp',
  'iss',
  'jti',
  'kid',
  'kind',
  'nbf',
  'pinnedMainSha',
  'purpose',
  'repositoryId',
  'suitePath',
]);
const CLAIM_KEY_ORDER_B6 = Object.freeze([
  'alg',
  'capabilityId',
  'exp',
  'iss',
  'jti',
  'kid',
  'kind',
  'nbf',
  'operationPlanSha256',
  'pinnedMainSha',
  'purpose',
  'repositoryId',
  'suitePath',
  'venue',
]);
const CLAIM_KEY_ORDER_SIMIN = Object.freeze([
  'alg',
  'capabilityId',
  'exp',
  'iss',
  'jti',
  'kid',
  'kind',
  'nbf',
  'pinnedMainSha',
  'purpose',
  'repositoryId',
  'suitePath',
  'venue',
]);
const CLAIM_KEY_ORDER = CLAIM_KEY_ORDER_LEGACY_WSL;

const __testKeyRegistry = new Map();
const __testReplayRegistry = new Set();
const __testRevokedRegistry = new Set();
let __testRevocationAvailable = true;
/** Brands TEST_ONLY verifier deps objects. Never operational trust. */
const testOnlyVerifierDepsLatch = new WeakSet();
/** Brands Owner-installed fixed-path trust deps. Not request-supplied. */
const ownerInstalledTrustDepsLatch = new WeakSet();
/** Module-private authoritative bindings for Owner-installed deps (not caller-mutable). */
const ownerInstalledAuthoritativeBindings = new WeakMap();
/**
 * Module-private provenance for crypto-verified capability result objects.
 * Only successful verifyS2Tier3OwnerCapabilityArtifact may add entries.
 * Plain/frozen/copied caller objects cannot forge membership.
 */
const verifierIssuedProvenanceLatch = new WeakSet();
const verifierIssuedProvenanceMeta = new WeakMap();
const b6ConsumedProvenanceLatch = new WeakSet();
const b6ConsumedProvenanceMeta = new WeakMap();
const b6ProvenanceByVerified = new WeakMap();
const b6MintedJtiSha256 = new Set();
const b6OuterJtiConsumed = new Set();

export const S2_OWNER_CAPABILITY_TEST_ONLY_DEPS_PROOF_CLASS =
  'TEST_ONLY_S2_OWNER_CAPABILITY_VERIFIER_DEPS';

const VERIFIER_MODULE_PATH = fileURLToPath(import.meta.url);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

function isSafeInteger(value) {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function deny(decision, reasons = [], extra = {}) {
  return Object.freeze({
    ok: false,
    allowed: false,
    decision,
    reasons: Object.freeze([...reasons]),
    claims: null,
    operationalIssuanceEnabled: OPERATIONAL_ISSUANCE_ENABLED,
    governanceMergeBaseSha: OPS_PILOT_GOVERNANCE_MERGE_BASE_SHA,
    ...extra,
  });
}

function allow(claims, reasons = [], trustMeta = {}) {
  const trustClass = trustMeta.trustClass === 'OWNER_INSTALLED'
    ? 'OWNER_INSTALLED'
    : (trustMeta.trustClass === 'TEST_ONLY' ? 'TEST_ONLY' : null);
  if (trustClass == null) {
    throw new TypeError('VERIFIER_TRUST_CLASS_REQUIRED_FOR_PROVENANCE');
  }
  const result = Object.freeze({
    ok: true,
    allowed: true,
    decision: S2_TIER3_OWNER_CAPABILITY_DECISIONS.ALLOW_VERIFY_ONLY,
    reasons: Object.freeze([...reasons, 'VERIFY_ONLY_NOT_LIVE_AUTHORITY']),
    claims: Object.freeze({ ...claims }),
    operationalIssuanceEnabled: OPERATIONAL_ISSUANCE_ENABLED,
    governanceMergeBaseSha: OPS_PILOT_GOVERNANCE_MERGE_BASE_SHA,
    liveSpawnEligible: false,
    ownerCustodyProven: false,
    recoveryAdminProven: false,
    // Public marker is non-authoritative; WeakSet membership is authoritative.
    provenanceProofClass: 'VERIFIER_ISSUED_CAPABILITY_PROVENANCE_V1',
  });
  verifierIssuedProvenanceLatch.add(result);
  verifierIssuedProvenanceMeta.set(result, Object.freeze({
    trustClass,
    authorizesLiveSubprocess: trustClass === 'OWNER_INSTALLED',
  }));
  return result;
}

export function isVerifierIssuedCapabilityProvenance(value) {
  return value != null
    && typeof value === 'object'
    && verifierIssuedProvenanceLatch.has(value);
}

export function getVerifierIssuedCapabilityTrustClass(value) {
  if (!isVerifierIssuedCapabilityProvenance(value)) return null;
  return verifierIssuedProvenanceMeta.get(value)?.trustClass || null;
}

export function verifierIssuedCapabilityAuthorizesLiveSubprocess(value) {
  if (!isVerifierIssuedCapabilityProvenance(value)) return false;
  return verifierIssuedProvenanceMeta.get(value)?.authorizesLiveSubprocess === true;
}

function b64urlDecode(text) {
  try {
    return Buffer.from(String(text), 'base64url');
  } catch {
    return null;
  }
}

function canonicalJson(value, keyOrder = CLAIM_KEY_ORDER_LEGACY_WSL) {
  const parts = [];
  for (const key of keyOrder) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      throw new TypeError(`MISSING_CLAIM:${key}`);
    }
    const claimVal = value[key];
    if (typeof claimVal === 'string') {
      parts.push(`"${key}":"${claimVal.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
    } else if (typeof claimVal === 'number') {
      parts.push(`"${key}":${claimVal}`);
    } else {
      throw new TypeError(`UNSUPPORTED_CLAIM_TYPE:${key}`);
    }
  }
  return `{${parts.join(',')}}`;
}

function claimKeyOrderForPurpose(purpose) {
  if (purpose === S2_OWNER_CAPABILITY_PURPOSE_B6) return CLAIM_KEY_ORDER_B6;
  if (purpose === S2_OWNER_CAPABILITY_PURPOSE_SIMIN) return CLAIM_KEY_ORDER_SIMIN;
  return CLAIM_KEY_ORDER_LEGACY_WSL;
}

function parseJsonObject(text) {
  try {
    const value = JSON.parse(text);
    if (!isPlainObject(value)) return { ok: false, reason: 'NOT_OBJECT' };
    return { ok: true, value };
  } catch (err) {
    return { ok: false, reason: String(err.message || err) };
  }
}

function isExplicitTestOnlyVerifierDeps(deps = {}) {
  return deps != null
    && typeof deps === 'object'
    && deps.proofClass === S2_OWNER_CAPABILITY_TEST_ONLY_DEPS_PROOF_CLASS
    && deps.__testMode === true
    && testOnlyVerifierDepsLatch.has(deps);
}

function isOwnerInstalledTrustVerifierDeps(deps = {}) {
  return deps != null
    && typeof deps === 'object'
    && deps.proofClass === S2_OWNER_INSTALLED_TRUST_DEPS_PROOF_CLASS
    && deps.__ownerInstalledTrust === true
    && ownerInstalledTrustDepsLatch.has(deps);
}

function isTrustedVerifierDeps(deps = {}) {
  return isExplicitTestOnlyVerifierDeps(deps) || isOwnerInstalledTrustVerifierDeps(deps);
}

function rejectCallerTrustAnchorsInDeps(deps = {}) {
  if (!isPlainObject(deps)) return null;
  if (deps.trustAnchor || deps.publicKey || deps.verifier || deps.verifyKey
    || deps.ownerPublicKeyPem || deps.callerPublicKey) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_CALLER_SUPPLIED_TRUST_ANCHOR, [
      'CALLER_TRUST_ANCHOR_IN_DEPS_FORBIDDEN',
    ]);
  }
  return null;
}

function resolveKeyRegistry(deps = {}) {
  if (!isTrustedVerifierDeps(deps)) {
    return null;
  }
  const authoritative = ownerInstalledAuthoritativeBindings.get(deps);
  if (authoritative) {
    return authoritative.keyRegistry;
  }
  if (deps.keyRegistry && typeof deps.keyRegistry.get === 'function') {
    return deps.keyRegistry;
  }
  return {
    get(kid) {
      return __testKeyRegistry.get(kid) || null;
    },
  };
}

function resolveClock(deps = {}) {
  if (!isTrustedVerifierDeps(deps)) {
    return null;
  }
  if (isOwnerInstalledTrustVerifierDeps(deps)) {
    return Object.freeze({ nowMs: () => Date.now() });
  }
  if (deps.clock && typeof deps.clock.nowMs === 'function') {
    return deps.clock;
  }
  if (isSafeInteger(deps.nowMs)) {
    return { nowMs: () => deps.nowMs };
  }
  return { nowMs: () => Date.now() };
}

function resolveRevocation(deps = {}) {
  if (!isTrustedVerifierDeps(deps)) {
    return null;
  }
  const authoritative = ownerInstalledAuthoritativeBindings.get(deps);
  if (authoritative) {
    return authoritative.revocationRegistry;
  }
  if (deps.revocationRegistry) {
    return deps.revocationRegistry;
  }
  return {
    isRevoked(jti) {
      if (!__testRevocationAvailable) {
        return { ok: false, unavailable: true };
      }
      return { ok: true, revoked: __testRevokedRegistry.has(jti) };
    },
  };
}

function resolveReplay(deps = {}) {
  if (!isTrustedVerifierDeps(deps)) {
    return null;
  }
  const authoritative = ownerInstalledAuthoritativeBindings.get(deps);
  if (authoritative) {
    return authoritative.replayRegistry;
  }
  if (isOwnerInstalledTrustVerifierDeps(deps) && !authoritative) {
    // Brand without authoritative binding is insufficient.
    return null;
  }
  if (deps.replayRegistry) {
    return deps.replayRegistry;
  }
  return {
    has(jti) {
      return __testReplayRegistry.has(jti);
    },
    record(jti) {
      __testReplayRegistry.add(jti);
    },
  };
}

function isScenarioEvidenceAttestation(value) {
  if (!isPlainObject(value)) return false;
  return value.purpose === S2_B6_SCENARIO_EVIDENCE_ATTESTATION_PURPOSE
    || value.attestationRole === S2_B6_SCENARIO_EVIDENCE_ATTESTATION_PURPOSE
    || value.attestationPurpose === S2_B6_SCENARIO_EVIDENCE_ATTESTATION_PURPOSE;
}

function denyEvidenceSignatureAsExecutionCapability() {
  return deny(
    S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_EVIDENCE_SIGNATURE_NOT_EXECUTION_CAPABILITY,
    ['EVIDENCE_SIGNATURE_NOT_EXECUTION_CAPABILITY'],
    {
      authorizesLifecycle: false,
      authorizesSql: false,
      consumed: false,
      liveSpawnEligible: false,
    },
  );
}

function validateClaimShape(claims, expectation = {}) {
  if (
    claims.purpose === S2_B6_SCENARIO_EVIDENCE_ATTESTATION_PURPOSE
    || expectation.purpose === S2_B6_SCENARIO_EVIDENCE_ATTESTATION_PURPOSE
    || isScenarioEvidenceAttestation(claims)
  ) {
    return 'EVIDENCE_SIGNATURE_NOT_EXECUTION_CAPABILITY';
  }
  if (claims.alg !== S2_OWNER_CAPABILITY_ALG) return 'UNSUPPORTED_ALGORITHM';
  if (claims.kind !== S2_OWNER_CAPABILITY_KIND) return 'WRONG_KIND';
  if (claims.repositoryId !== S2_OWNER_CAPABILITY_REPOSITORY_ID) return 'WRONG_REPOSITORY';
  const expectPurpose = expectation.purpose || null;
  if (claims.purpose === S2_OWNER_CAPABILITY_PURPOSE_B6 || expectPurpose === S2_OWNER_CAPABILITY_PURPOSE_B6) {
    if (expectPurpose && expectPurpose !== S2_OWNER_CAPABILITY_PURPOSE_B6) return 'WRONG_PURPOSE';
    if (claims.purpose !== S2_OWNER_CAPABILITY_PURPOSE_B6) return 'WRONG_PURPOSE';
    if (claims.iss !== S2_OWNER_CAPABILITY_ISSUER_B6) return 'MALFORMED';
    if (claims.venue !== S2_OWNER_CAPABILITY_VENUE_SIMIN) return 'WRONG_VENUE';
    if (expectation.venue && expectation.venue !== claims.venue) return 'WRONG_VENUE';
    if (!/^[0-9a-f]{64}$/.test(String(claims.operationPlanSha256 || ''))) return 'MALFORMED';
    const b6Suite = normalizeB6ApprovedSuitePath(claims.suitePath);
    if (!b6Suite) return 'WRONG_SUITE';
    if (expectation.suitePath && expectation.suitePath !== b6Suite) return 'WRONG_SUITE';
    if (!/^[0-9a-f]{40}$/.test(String(claims.pinnedMainSha || ''))) return 'WRONG_SHA';
    if (expectation.pinnedMainSha && claims.pinnedMainSha !== expectation.pinnedMainSha) {
      return 'WRONG_SHA';
    }
    if (expectation.operationPlanSha256
      && expectation.operationPlanSha256 !== claims.operationPlanSha256) {
      return 'WRONG_CAPABILITY_ID';
    }
  } else if (expectPurpose === S2_OWNER_CAPABILITY_PURPOSE_SIMIN) {
    if (claims.purpose === S2_OWNER_CAPABILITY_PURPOSE_WSL_LEGACY) {
      return 'LEGACY_WSL_PURPOSE_FOR_SIMIN';
    }
    if (claims.purpose !== S2_OWNER_CAPABILITY_PURPOSE_SIMIN) return 'WRONG_PURPOSE';
    if (normalizeB6ApprovedSuitePath(claims.suitePath)) return 'WRONG_SUITE';
    if (claims.iss !== S2_OWNER_CAPABILITY_ISSUER_SIMIN) return 'MALFORMED';
    if (claims.venue !== S2_OWNER_CAPABILITY_VENUE_SIMIN) return 'WRONG_VENUE';
    if (expectation.venue && expectation.venue !== claims.venue) return 'WRONG_VENUE';
    if (!/^[0-9a-f]{40}$/.test(String(claims.pinnedMainSha || ''))) return 'WRONG_SHA';
    if (expectation.pinnedMainSha && claims.pinnedMainSha !== expectation.pinnedMainSha) {
      return 'WRONG_SHA';
    }
    if (expectation.forbidOfflinePinAsLiveSha === true
      && claims.pinnedMainSha === OPS_PILOT_PINNED_MAIN_SHA) {
      return 'WRONG_SHA';
    }
  } else {
    if (claims.pinnedMainSha !== OPS_PILOT_PINNED_MAIN_SHA) return 'WRONG_SHA';
    if (claims.purpose !== S2_OWNER_CAPABILITY_PURPOSE) return 'WRONG_PURPOSE';
    if (normalizeB6ApprovedSuitePath(claims.suitePath)) return 'WRONG_SUITE';
    if (claims.iss !== S2_OWNER_CAPABILITY_ISSUER) return 'MALFORMED';
  }
  if (claims.purpose !== S2_OWNER_CAPABILITY_PURPOSE_B6) {
    const suite = normalizeApprovedSuitePath(claims.suitePath);
    if (!suite) return 'WRONG_SUITE';
    if (expectation.suitePath && expectation.suitePath !== suite) return 'WRONG_SUITE';
  }
  if (!isNonEmptyString(claims.capabilityId)) return 'WRONG_CAPABILITY_ID';
  if (!isNonEmptyString(claims.kid) || !isNonEmptyString(claims.jti) || !isNonEmptyString(claims.iss)) {
    return 'MALFORMED';
  }
  if (!isSafeInteger(claims.nbf) || !isSafeInteger(claims.exp)) return 'MALFORMED';
  if (claims.exp <= claims.nbf) return 'MALFORMED';
  if (claims.exp - claims.nbf > OPS_PILOT_MAX_ONESHOT_TTL_MS) return 'EXCESSIVE_TTL';
  if (expectation.capabilityId && expectation.capabilityId !== claims.capabilityId) {
    return 'WRONG_CAPABILITY_ID';
  }
  if (claims.purpose !== S2_OWNER_CAPABILITY_PURPOSE_B6 && normalizeB6ApprovedSuitePath(claims.suitePath)) {
    return 'WRONG_PURPOSE';
  }
  return null;
}

/**
 * Verify-only Ed25519 Owner capability artifact (payloadB64.sigB64).
 */
export function verifyS2Tier3OwnerCapabilityArtifact(token, expectation = {}, deps = {}) {
  if (token == null) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_DEFAULT_FAIL_CLOSED, ['TOKEN_REQUIRED']);
  }
  if (isPlainObject(token)
    && (token.trustAnchor || token.publicKey || token.verifier || token.verifyKey)) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_WORKER_SUPPLIED_TRUST_ANCHOR, [
      'TRUST_ANCHOR_IN_PAYLOAD_FORBIDDEN',
    ]);
  }
  if (isPlainObject(expectation)
    && (expectation.trustAnchor || expectation.publicKey || expectation.verifier)) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_WORKER_SUPPLIED_TRUST_ANCHOR, [
      'TRUST_ANCHOR_IN_EXPECTATION_FORBIDDEN',
    ]);
  }
  if (isScenarioEvidenceAttestation(token) || isScenarioEvidenceAttestation(expectation)) {
    return denyEvidenceSignatureAsExecutionCapability();
  }

  const depsTrustDeny = rejectCallerTrustAnchorsInDeps(deps);
  if (depsTrustDeny) return depsTrustDeny;

  // Branded TEST_ONLY or Owner-installed fixed-trust deps only. Fail closed otherwise.
  if (!isTrustedVerifierDeps(deps)) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_MISSING_TRUSTED_VERIFIER_DEPS, [
      'TRUSTED_OR_TEST_ONLY_VERIFIER_DEPS_REQUIRED',
      'NO_IMPLICIT_TEST_MODE',
      'NO_REQUEST_SUPPLIED_TRUST_ANCHOR',
    ]);
  }

  if (!isNonEmptyString(token) || !token.includes('.')) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_MALFORMED, ['TOKEN_FORMAT']);
  }
  const parts = token.split('.');
  if (parts.length !== 2) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_MALFORMED, ['TOKEN_PARTS']);
  }
  const [payloadB64, sigB64] = parts;
  const payloadBuf = b64urlDecode(payloadB64);
  const sigBuf = b64urlDecode(sigB64);
  if (!payloadBuf || !sigBuf) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_MALFORMED, ['B64URL_DECODE']);
  }
  const payloadText = payloadBuf.toString('utf8');
  const parsed = parseJsonObject(payloadText);
  if (!parsed.ok) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_MALFORMED, [parsed.reason]);
  }
  const claims = parsed.value;
  if (isScenarioEvidenceAttestation(claims)) {
    return denyEvidenceSignatureAsExecutionCapability();
  }
  const keyOrder = claimKeyOrderForPurpose(claims.purpose);
  let canonical;
  try {
    canonical = canonicalJson(claims, keyOrder);
  } catch (err) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_MALFORMED, [String(err.message || err)]);
  }
  if (canonical !== payloadText) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_MALFORMED, ['PAYLOAD_NOT_CANONICAL']);
  }

  const shapeErr = validateClaimShape(claims, expectation);
  if (shapeErr) {
    const map = {
      UNSUPPORTED_ALGORITHM: S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_UNSUPPORTED_ALGORITHM,
      WRONG_REPOSITORY: S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_WRONG_REPOSITORY,
      WRONG_SHA: S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_WRONG_SHA,
      WRONG_SUITE: S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_WRONG_SUITE,
      WRONG_PURPOSE: S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_WRONG_PURPOSE,
      WRONG_KIND: S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_WRONG_KIND,
      WRONG_CAPABILITY_ID: S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_WRONG_CAPABILITY_ID,
      EXCESSIVE_TTL: S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_EXCESSIVE_TTL,
      WRONG_VENUE: S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_WRONG_VENUE,
      LEGACY_WSL_PURPOSE_FOR_SIMIN: S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_LEGACY_WSL_PURPOSE_FOR_SIMIN,
      EVIDENCE_SIGNATURE_NOT_EXECUTION_CAPABILITY:
        S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_EVIDENCE_SIGNATURE_NOT_EXECUTION_CAPABILITY,
    };
    const decision = map[shapeErr] || S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_MALFORMED;
    return deny(decision, [shapeErr]);
  }

  const keyRegistry = resolveKeyRegistry(deps);
  if (!keyRegistry) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_UNKNOWN_KID, ['KEY_REGISTRY_REQUIRED']);
  }
  const pub = keyRegistry.get(claims.kid);
  if (!pub) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_UNKNOWN_KID, [`KID:${claims.kid}`]);
  }

  const clock = resolveClock(deps);
  if (!clock || typeof clock.nowMs !== 'function') {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_MISSING_TRUSTED_VERIFIER_DEPS, [
      'CLOCK_REQUIRED',
    ]);
  }
  const nowMs = clock.nowMs();
  if (nowMs < claims.nbf) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_NBF_VIOLATION, ['NOT_YET_VALID']);
  }
  if (nowMs >= claims.exp) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_EXPIRED, ['EXPIRED']);
  }

  const revocation = resolveRevocation(deps);
  if (!revocation) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_REVOCATION_UNAVAILABLE, [
      'REVOCATION_REGISTRY_REQUIRED',
    ]);
  }
  const rev = typeof revocation.isRevoked === 'function'
    ? revocation.isRevoked(claims.jti)
    : { ok: false, unavailable: true };
  if (rev.unavailable === true || rev.ok === false) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_REVOCATION_UNAVAILABLE, [
      'REVOCATION_EVIDENCE_UNAVAILABLE',
    ]);
  }
  if (rev.revoked === true) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_REVOKED, [publicJtiReason(claims.jti)]);
  }

  const replay = resolveReplay(deps);
  const ownerInstalled = isOwnerInstalledTrustVerifierDeps(deps);
  const hasAtomicConsume = replay && typeof replay.consumeAtomic === 'function';
  if (!replay) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_DEFAULT_FAIL_CLOSED, [
      'REPLAY_REGISTRY_REQUIRED',
    ]);
  }
  if (ownerInstalled && !hasAtomicConsume) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_REPLAY_STORAGE, [
      'OWNER_INSTALLED_REQUIRES_DURABLE_ATOMIC_CONSUME',
      'NO_PROCESS_LOCAL_REPLAY_FALLBACK',
    ]);
  }
  // Process-local/TEST_ONLY has/record path: early replay deny is non-consuming.
  if (!hasAtomicConsume) {
    if (typeof replay.has !== 'function') {
      return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_DEFAULT_FAIL_CLOSED, [
        'REPLAY_REGISTRY_HAS_REQUIRED',
      ]);
    }
    if (replay.has(claims.jti)) {
      return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_REPLAY, [publicJtiReason(claims.jti)]);
    }
  }

  let publicKey;
  try {
    publicKey = createPublicKey(pub);
  } catch (err) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_UNKNOWN_KID, [
      String(err.message || err),
    ]);
  }

  const valid = verify(null, Buffer.from(canonical, 'utf8'), publicKey, sigBuf);
  if (!valid) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_INVALID_SIGNATURE, ['SIG_VERIFY_FAILED']);
  }

  if (OPERATIONAL_ISSUANCE_ENABLED !== false) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_OPERATIONAL_ISSUANCE_DISABLED, [
      'ISSUANCE_DISABLED',
    ]);
  }

  let b6Admission = null;
  if (claims.purpose === S2_OWNER_CAPABILITY_PURPOSE_B6) {
    const pre = evaluateB6PreconsumptionChain({
      claims,
      expectation,
      nowMs,
      clock,
      revocation,
      trustClass: ownerInstalled ? 'OWNER_INSTALLED' : (isExplicitTestOnlyVerifierDeps(deps) ? 'TEST_ONLY' : null),
    });
    if (!pre.ok) {
      return deny(
        pre.decision || S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_LIVE_SPAWN_INELIGIBLE,
        pre.reasons,
        {
          authorizesLifecycle: false,
          authorizesSql: false,
          consumed: false,
          consumeAttempted: false,
          preconsumptionChecks: pre.checks,
        },
      );
    }
    if (isExplicitTestOnlyVerifierDeps(deps)) {
      return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_LIVE_SPAWN_INELIGIBLE, [
        'TEST_ONLY_CANNOT_MINT_GENUINE_PROVENANCE',
        'ZERO_CONSUME',
      ], {
        authorizesLifecycle: false,
        authorizesSql: false,
        consumed: false,
        consumeAttempted: false,
        preconsumptionChecks: pre.checks,
      });
    }
    b6Admission = pre.admission;
  }

  const consumeNowMs = clock.nowMs();
  if (!Number.isSafeInteger(consumeNowMs)) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_MISSING_TRUSTED_VERIFIER_DEPS, [
      'FRESH_CLOCK_UNAVAILABLE',
    ]);
  }
  if (consumeNowMs < claims.nbf) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_NBF_VIOLATION, [
      'FRESH_CLOCK_NOT_YET_VALID',
    ]);
  }
  if (consumeNowMs >= claims.exp) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_EXPIRED, [
      'FRESH_CLOCK_EXPIRED_BEFORE_CONSUME',
    ]);
  }

  if (
    claims.purpose === S2_OWNER_CAPABILITY_PURPOSE_B6
    && b6OuterJtiConsumed.has(claims.jti)
  ) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_REPLAY, [
      publicJtiReason(claims.jti),
      'DUPLICATE_OUTER_JTI_CONSUME',
    ]);
  }
  // Durable atomic consume only after the B6 chain above, or for legacy purposes.
  if (hasAtomicConsume) {
    let claim;
    if (claims.purpose === S2_OWNER_CAPABILITY_PURPOSE_B6) {
      const freshRule01 = readActualB6Rule01Governance();
      // Remaining TOCTOU: Rule01 can change after this read and before the shared-guard continuation consumeAtomic.
      // This guard does not accept caller hashes or a reader override.
      let rule01Gate;
      try {
        rule01Gate = runFinalRule01GuardAndContinuation(freshRule01, () => replay.consumeAtomic(claims.jti, {
          suitePath: claims.suitePath,
          repositoryId: claims.repositoryId,
          pinnedMainSha: claims.pinnedMainSha,
          kid: claims.kid,
          purpose: claims.purpose,
        }));
      } catch (err) {
        return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_REPLAY_STORAGE, [
          publicJtiReason(claims.jti),
          'DURABLE_ATOMIC_CLAIM_THREW',
        ]);
      }
      if (
        rule01Gate.failed
        || rule01Gate.finalRule01Validation !== 'PASS'
        || freshRule01.ok !== true
        || rule01Gate.continuationInvocations !== 1
      ) {
        return deny(
          S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_LIVE_SPAWN_INELIGIBLE,
          rule01Gate.reasons || freshRule01.reasons || ['RULE01_UNREADABLE', 'ZERO_CONSUME'],
          {
            authorizesLifecycle: false,
            authorizesSql: false,
            consumed: false,
            consumeAttempted: false,
            atomicConsumeCallCount: rule01Gate.continuationInvocations || 0,
            finalRule01Validation: 'FAIL',
          },
        );
      }
      claim = rule01Gate.continuationResult;
    } else {
      try {
        claim = replay.consumeAtomic(claims.jti, {
          suitePath: claims.suitePath,
          repositoryId: claims.repositoryId,
          pinnedMainSha: claims.pinnedMainSha,
          kid: claims.kid,
          purpose: claims.purpose,
        });
      } catch (err) {
        return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_REPLAY_STORAGE, [
          publicJtiReason(claims.jti),
          'DURABLE_ATOMIC_CLAIM_THREW',
        ]);
      }
    }
    if (!claim || typeof claim !== 'object') {
      return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_REPLAY_STORAGE, [
        publicJtiReason(claims.jti),
        'DURABLE_ATOMIC_CLAIM_MALFORMED_RESULT',
      ]);
    }
    if (claim.outcome === LIVE_OWNER_JTI_CLAIM_OUTCOMES.CLAIM_ALREADY_CONSUMED) {
      return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_REPLAY, [
        publicJtiReason(claims.jti),
        'DURABLE_ATOMIC_CLAIM_ALREADY_CONSUMED',
        ...(claim.reasons || []),
      ]);
    }
    if (!claim.ok || claim.outcome !== LIVE_OWNER_JTI_CLAIM_OUTCOMES.CLAIM_CONSUMED_SUCCESSFULLY) {
      return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_REPLAY_STORAGE, [
        publicJtiReason(claims.jti),
        'DURABLE_ATOMIC_CLAIM_STORAGE_FAILURE',
        ...(claim.reasons || []),
      ]);
    }
    if (claims.purpose === S2_OWNER_CAPABILITY_PURPOSE_B6) {
      b6OuterJtiConsumed.add(claims.jti);
    }
  } else if (typeof replay.record === 'function') {
    replay.record(claims.jti);
  }

  const trustClass = isOwnerInstalledTrustVerifierDeps(deps)
    ? 'OWNER_INSTALLED'
    : (isExplicitTestOnlyVerifierDeps(deps) ? 'TEST_ONLY' : null);
  if (trustClass == null) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_MISSING_TRUSTED_VERIFIER_DEPS, [
      'TRUST_CLASS_UNRESOLVED',
    ]);
  }
  // Reaching here with an atomic registry means consumeAtomic already succeeded.
  // Process-local record() is not durable consumption and cannot mint B6 provenance.
  const durableConsumeSucceeded = hasAtomicConsume === true;
  const suitePath = claims.purpose === S2_OWNER_CAPABILITY_PURPOSE_B6
    ? normalizeB6ApprovedSuitePath(claims.suitePath)
    : normalizeApprovedSuitePath(claims.suitePath);
  const result = allow({
    ...claims,
    suitePath,
  }, ['SIGNATURE_VALID', 'CLAIMS_VALID'], { trustClass });
  const b6Trust = classifyB6ConsumptionTrust(
    trustClass,
    durableConsumeSucceeded && claims.purpose === S2_OWNER_CAPABILITY_PURPOSE_B6,
  );
  if (b6Trust === 'GENUINE_ELIGIBLE') {
    const minted = mintGenuineConsumedB6Provenance(result, claims, b6Admission);
    if (!minted.ok) {
      return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_REPLAY, [
        'B6_GENUINE_PROVENANCE_NOT_MINTED',
        minted.reason,
      ]);
    }
  }
  return result;
}

/**
 * Live spawn eligibility from verified capability only (always DENY in offline slice).
 */
export function evaluateVerifiedCapabilityLiveSpawnEligibility(verified = {}, context = {}) {
  if (!verified || verified.ok !== true) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_LIVE_SPAWN_INELIGIBLE, [
      'VERIFIED_CAPABILITY_REQUIRED',
    ], { liveSpawnEligible: false });
  }
  if (context.ohsaCustodyClaimed === true || context.claimOhsaIndependentCustody === true) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_LIVE_SPAWN_INELIGIBLE, [
      'OHSA_INDEPENDENT_CUSTODY_NOT_AUTHORIZED',
    ], { liveSpawnEligible: false, ohsaClaim: 'NOT_PROVEN' });
  }
  if (context.ownerCustodyProven === true || context.recoveryAdminProven === true) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_LIVE_SPAWN_INELIGIBLE, [
      'CALLER_CUSTODY_OR_RECOVERY_BOOLEAN_FORBIDDEN',
    ], {
      liveSpawnEligible: false,
      ownerCustodyProven: false,
      recoveryAdminProven: false,
    });
  }
  if (context.custodyClass !== OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_LIVE_SPAWN_INELIGIBLE, [
      'FUNCTIONAL_LAB_CUSTODY_CLASS_REQUIRED',
      'OWNER_CUSTODY_NOT_PROVEN',
      'RECOVERY_ADMIN_NOT_PROVEN',
    ], {
      liveSpawnEligible: false,
      ownerCustodyProven: false,
      recoveryAdminProven: false,
    });
  }
  if (OPS_PILOT_DB_EXECUTION_AUTHORIZED !== false || OPS_PILOT_TIER3_AUTHORIZED !== false) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_LIVE_SPAWN_INELIGIBLE, [
      'MODULE_CONSTANTS_MUST_REMAIN_FALSE',
    ], { liveSpawnEligible: false });
  }
  if (verified.claims?.purpose !== S2_OWNER_CAPABILITY_PURPOSE_SIMIN) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_LIVE_SPAWN_INELIGIBLE, [
      'SIMIN_PURPOSE_REQUIRED_FOR_LIVE_ELIGIBILITY',
    ], { liveSpawnEligible: false });
  }
  if (verified.claims?.venue !== S2_OWNER_CAPABILITY_VENUE_SIMIN) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_WRONG_VENUE, [
      'SIMIN_VENUE_REQUIRED',
    ], { liveSpawnEligible: false });
  }
  return Object.freeze({
    ok: true,
    allowed: true,
    decision: S2_TIER3_OWNER_CAPABILITY_DECISIONS.ALLOW_LIVE_SPAWN_ELIGIBLE_FUNCTIONAL_LAB,
    reasons: Object.freeze([
      'VERIFIED_SIMIN_CAPABILITY',
      'FUNCTIONAL_LAB_CUSTODY_CLASS_ACCEPTED',
      'MODULE_CONSTS_REMAIN_FALSE',
      'OHSA_NOT_PROVEN',
      'RECOVERY_ADMIN_NOT_PROVEN',
      'VERIFY_ONLY_PLUS_LAB_POLICY_NOT_STANDING_AUTHORITY',
    ]),
    liveSpawnEligible: true,
    ownerCustodyProven: false,
    recoveryAdminProven: false,
    custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
    claims: verified.claims,
  });
}

function resolveTrustedOwnerOsHomeForVerifier() {
  let info;
  try {
    info = userInfo();
  } catch (err) {
    return { ok: false, reasons: ['USERINFO_UNAVAILABLE', String(err.message || err)] };
  }
  if (!info || typeof info.homedir !== 'string' || info.homedir.length === 0) {
    return { ok: false, reasons: ['TRUSTED_HOMEDIR_UNAVAILABLE'] };
  }
  if (typeof process.getuid === 'function' && info.uid !== process.getuid()) {
    return {
      ok: false,
      reasons: ['TRUSTED_UID_MISMATCH', `USERINFO_UID=${info.uid}`, `PROCESS_UID=${process.getuid()}`],
    };
  }
  return { ok: true, home: info.homedir, uid: info.uid };
}

export function resolveOwnerInstalledFixedTrustRegistryPath(home = undefined) {
  // Caller-supplied home is ignored for trust resolution authority.
  void home;
  const resolved = resolveTrustedOwnerOsHomeForVerifier();
  if (!resolved.ok) {
    // Preserve prior throw-free path API for callers that only preview; createOwnerInstalled fails closed.
    return Object.freeze({
      dir: null,
      pubkeyPath: null,
      kidPath: null,
      unavailableReasons: Object.freeze([...(resolved.reasons || [])]),
    });
  }
  const dir = pathJoin(resolved.home, OPS_PILOT_OWNER_TRUST_REGISTRY_RELATIVE_DIR);
  return Object.freeze({
    dir,
    pubkeyPath: pathJoin(dir, OPS_PILOT_OWNER_TRUST_PUBKEY_FILENAME),
    kidPath: pathJoin(dir, OPS_PILOT_OWNER_TRUST_KID_FILENAME),
    uid: resolved.uid,
  });
}

export function createOwnerInstalledFixedTrustVerifierDeps(options = {}) {
  if (options == null || typeof options !== 'object' || Array.isArray(options)) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_CALLER_SUPPLIED_TRUST_ANCHOR, [
      'OWNER_INSTALLED_DEPS_OPTIONS_OBJECT_REQUIRED',
    ]);
  }
  const forbiddenOverrides = [
    'home',
    'trustHome',
    'publicKey',
    'pubkeyPem',
    'kid',
    'keyRegistry',
    'pubkeyPath',
    'kidPath',
    'dir',
    'trustRegistryPaths',
    'replayRegistry',
    'ledgerRoot',
    'ledgerPath',
    'testOnlyLedgerRoot',
  ];
  for (const key of forbiddenOverrides) {
    if (options[key] != null) {
      return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_CALLER_SUPPLIED_TRUST_ANCHOR, [
        'CALLER_TRUST_HOME_OR_KEY_OVERRIDE_FORBIDDEN',
        `FORBIDDEN_OPTION=${key}`,
      ]);
    }
  }
  // Runtime trust directory is always the Owner-local OS-identity registry — never request-driven.
  const paths = resolveOwnerInstalledFixedTrustRegistryPath();
  if (!paths.dir || !paths.pubkeyPath || !paths.kidPath) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_OWNER_TRUST_REGISTRY_MISSING, [
      'TRUSTED_OWNER_HOME_UNAVAILABLE',
      ...(paths.unavailableReasons || []),
    ]);
  }
  if (!existsSync(paths.pubkeyPath) || !existsSync(paths.kidPath)) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_OWNER_TRUST_REGISTRY_MISSING, [
      'OWNER_INSTALLED_PUBKEY_OR_KID_MISSING',
      `PUBKEY=${paths.pubkeyPath}`,
      `KID=${paths.kidPath}`,
    ], {
      liveSpawnEligible: false,
      paths,
    });
  }
  let pubkeyPem;
  let kid;
  try {
    pubkeyPem = readFsSync(paths.pubkeyPath, 'utf8');
    kid = readFsSync(paths.kidPath, 'utf8').trim();
  } catch (err) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_OWNER_TRUST_REGISTRY_MISSING, [
      'OWNER_TRUST_REGISTRY_UNREADABLE',
      String(err.message || err),
    ], { paths });
  }
  if (!isNonEmptyString(pubkeyPem) || !isNonEmptyString(kid)) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_OWNER_TRUST_REGISTRY_MISSING, [
      'OWNER_TRUST_REGISTRY_EMPTY',
    ], { paths });
  }
  if (/BEGIN .*PRIVATE KEY/i.test(pubkeyPem)) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_OWNER_TRUST_REGISTRY_MISSING, [
      'PRIVATE_KEY_MATERIAL_FORBIDDEN_IN_TRUST_REGISTRY',
    ], { paths });
  }
  const revoked = new Set();
  let durableReplay;
  try {
    durableReplay = createDurableLiveOwnerReplayRegistry({});
  } catch (err) {
    return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_REPLAY_STORAGE, [
      'DURABLE_REPLAY_REGISTRY_CONSTRUCT_FAILED',
      String(err.message || err),
    ], { paths });
  }
  const frozenKeyRegistry = Object.freeze({
    get(queryKid) {
      return queryKid === kid ? pubkeyPem : null;
    },
  });
  const frozenRevocation = Object.freeze({
    isRevoked(jti) {
      return { ok: true, revoked: revoked.has(jti) };
    },
  });
  const bindings = Object.freeze({
    keyRegistry: frozenKeyRegistry,
    revocationRegistry: frozenRevocation,
    replayRegistry: durableReplay,
    trustRegistryPaths: paths,
    installedKid: kid,
  });
  const deps = Object.freeze({
    proofClass: S2_OWNER_INSTALLED_TRUST_DEPS_PROOF_CLASS,
    __ownerInstalledTrust: true,
    keyRegistry: frozenKeyRegistry,
    revocationRegistry: frozenRevocation,
    replayRegistry: durableReplay,
    trustRegistryPaths: paths,
    installedKid: kid,
    durableLiveOwnerReplay: true,
  });
  ownerInstalledAuthoritativeBindings.set(deps, bindings);
  ownerInstalledTrustDepsLatch.add(deps);
  return deps;
}

export function isOwnerInstalledFixedTrustVerifierDeps(deps) {
  return isOwnerInstalledTrustVerifierDeps(deps);
}

export function getVerifierImportSideEffectsReport() {
  // Static import-time attestation only — NOT measured runtime telemetry.
  return Object.freeze({
    kind: 'IMPORT_TIME_STATIC_ATTESTATION_NOT_MEASURED_RUNTIME_EVIDENCE',
    filesystemActions: 0,
    processSpawnActions: 0,
    databaseActions: 0,
    networkActions: 0,
    postgresActions: 0,
  });
}

/** TEST_ONLY registry helpers — no signing exports. Not operational trust. */
export function __testOnlyResetS2Tier3OwnerCapabilityRegistries() {
  __testKeyRegistry.clear();
  __testReplayRegistry.clear();
  __testRevokedRegistry.clear();
  __testRevocationAvailable = true;
}

export function __testOnlyRegisterOwnerPublicKeyForVerification(kid, publicKeyPem) {
  __testKeyRegistry.set(String(kid), publicKeyPem);
}

export function __testOnlyRegisterReplayJti(jti) {
  __testReplayRegistry.add(String(jti));
}

export function __testOnlyRegisterRevokedJti(jti) {
  __testRevokedRegistry.add(String(jti));
}

export function __testOnlySetRevocationRegistryUnavailable(unavailable = true) {
  __testRevocationAvailable = unavailable !== true;
}

/**
 * Create branded TEST_ONLY verifier deps for isolated test invocation.
 * Plain {__testMode:true} objects are NOT accepted.
 */
export function __testOnlyCreateS2Tier3OwnerCapabilityVerifierDeps(options = {}) {
  const deps = {
    proofClass: S2_OWNER_CAPABILITY_TEST_ONLY_DEPS_PROOF_CLASS,
    __testMode: true,
    nowMs: options.nowMs,
    clock: options.clock,
    keyRegistry: options.keyRegistry,
    revocationRegistry: options.revocationRegistry,
    replayRegistry: options.replayRegistry,
  };
  testOnlyVerifierDepsLatch.add(deps);
  return deps;
}

export function isTestOnlyS2Tier3OwnerCapabilityVerifierDeps(deps) {
  return isExplicitTestOnlyVerifierDeps(deps);
}


export function isDirectVerifierCliEntrypoint(argv = process.argv, metaUrl = import.meta.url) {
  if (!Array.isArray(argv) || argv.length < 2) return false;
  try {
    return resolve(fileURLToPath(metaUrl)) === resolve(String(argv[1]));
  } catch {
    return false;
  }
}

export function runS2Tier3OwnerCapabilityVerifierCli(argv = process.argv, deps = {}) {
  const token = argv[2] || '';
  // CLI never enables test mode implicitly. Absent trusted deps => fail closed.
  return verifyS2Tier3OwnerCapabilityArtifact(token, {}, deps || {});
}




const B6_RULE02_ELIGIBILITY_NO = '**TECP_OPS_PILOT_001_S2_B6_LIVE_ELIGIBILITY = NO / FALSE / NOT_ACTIVATED_BY_THIS_GOVERNANCE / GENUINE_LIVE_REQUIRES_SEPARATE_LIVE_PURPOSE_AUTHORIZATION_AFTER_INDEPENDENTLY_VERIFIED_READINESS**';
export const B6_HISTORICAL_ACTIVATION_GOVERNANCE_REVISION = 'OPS_PILOT_001_S2_B6_FINAL_LIVE_ACTIVATION_GOVERNANCE_20261212';
export const B6_HISTORICAL_ACTIVATION_MAIN_SHA = 'cdbc4bcf4dd9646b6d2355b1a65ad8fa8a268b52';
export const B6_HISTORICAL_ACTIVATION_RULE02_BLOB = '2901264c960427fe059024e515b9cdb11003c726';
export const B6_HISTORICAL_ACTIVATION_RULE02_SHA256 = 'c24bc234a880c1dd4ce0b3bd2ec1e8eb59f119269768ba7f316646e99267b21c';
export const B6_CANONICAL_GOVERNANCE_REVISION = 'OPS_PILOT_001_S2_B6_PERMANENT_OWNER_INFRASTRUCTURE_RESOLUTION_GOVERNANCE_20261214';
export const B6_CANONICAL_MAIN_SHA = '86c6803e991080f89a019ad1d4ba39e032eb325b';
const B6_CANONICAL_GATE_PROGRAM_ID = 'TECP-OPS-PILOT-001-CONTROLLED-ONE-TO-FIVE-CURSOR';
const B6_CANONICAL_REMEDIATION_CONTEXT = 'TECP-OPS-PILOT-001-S2-B6-R9-CONSOLIDATED-EIGHT-PATH-SECURITY';
export const B6_GOVERNANCE_TEXT_EVALUATOR_AUTHORITATIVE = false;
const EXPECTED_RULE01_GIT_BLOB = 'cb1b4b600c66b616af7f747f6bf107987a5a90a8';
const EXPECTED_RULE01_SHA256 = '2b353abaf96d562198cbf62c4d100400b00e4768b75019c5f946625a44d87f88';
export const EXPECTED_RULE02_GIT_BLOB = 'f1b160fe8e0c3d332ac02506710024536ea90b82';
export const EXPECTED_RULE02_SHA256 = '63c80934b5e1512005731423c743434fb86fbdd522ae9bbaa85290774651da1f';
const B6_RULE02_ELIGIBILITY_YES = '**TECP_OPS_PILOT_001_S2_B6_LIVE_ELIGIBILITY = YES**';

function b6Rule02Path() {
  return resolve(dirname(VERIFIER_MODULE_PATH), '../../.cursor/rules/titangold-current-active-work.mdc');
}

function b6Rule01Path() {
  return resolve(dirname(VERIFIER_MODULE_PATH), '../../.cursor/rules/titangold-core-engineering-rules.mdc');
}

export function assertRule02ExactPins(bytes, expectedBlob = EXPECTED_RULE02_GIT_BLOB, expectedSha256 = EXPECTED_RULE02_SHA256) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 32) {
    return Object.freeze({ ok: false, reasons: Object.freeze(['RULE02_UNREADABLE']), digest: null, blob: null });
  }
  const digest = createHash('sha256').update(bytes).digest('hex');
  const header = Buffer.from(`blob ${bytes.length}\0`, 'utf8');
  const blob = createHash('sha1').update(header).update(bytes).digest('hex');
  const reasons = [];
  if (digest !== expectedSha256) reasons.push('RULE02_DIGEST_MISMATCH');
  if (blob !== expectedBlob) reasons.push('RULE02_BLOB_MISMATCH');
  return Object.freeze({
    ok: reasons.length === 0,
    digest,
    blob,
    reasons: reasons.length ? Object.freeze(reasons) : undefined,
    source: 'RULE02_EXACT_PIN_ASSERT',
  });
}

export function assertRule01ExactPins(bytes, expectedBlob = EXPECTED_RULE01_GIT_BLOB, expectedSha256 = EXPECTED_RULE01_SHA256) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 32) {
    return Object.freeze({ ok: false, reasons: Object.freeze(['RULE01_UNREADABLE']), digest: null, blob: null });
  }
  const digest = createHash('sha256').update(bytes).digest('hex');
  const header = Buffer.from(`blob ${bytes.length}\0`, 'utf8');
  const blob = createHash('sha1').update(header).update(bytes).digest('hex');
  const reasons = [];
  if (digest !== expectedSha256) reasons.push('RULE01_DIGEST_MISMATCH');
  if (blob !== expectedBlob) reasons.push('RULE01_BLOB_MISMATCH');
  return Object.freeze({
    ok: reasons.length === 0,
    digest,
    blob,
    reasons: reasons.length ? Object.freeze(reasons) : undefined,
    source: 'RULE01_EXACT_PIN_ASSERT',
  });
}

function readActualB6Rule01Governance() {
  const filePath = b6Rule01Path();
  if (!existsSync(filePath)) {
    return Object.freeze({ ok: false, reasons: Object.freeze(['RULE01_UNREADABLE']) });
  }
  let bytes;
  try {
    bytes = readFsSync(filePath); // raw bytes; ignore caller expected hashes
  } catch {
    return Object.freeze({ ok: false, reasons: Object.freeze(['RULE01_UNREADABLE']) });
  }
  const pinned = assertRule01ExactPins(bytes, EXPECTED_RULE01_GIT_BLOB, EXPECTED_RULE01_SHA256);
  if (!pinned.ok) {
    return Object.freeze({
      ok: false,
      digest: pinned.digest,
      blob: pinned.blob,
      reasons: pinned.reasons || Object.freeze(['RULE01_DIGEST_MISMATCH']),
      source: 'CANONICAL_RULE01_FILE',
    });
  }
  return Object.freeze({
    ok: true,
    digest: pinned.digest,
    blob: pinned.blob,
    source: 'CANONICAL_RULE01_FILE',
  });
}

function primaryGovernanceToken(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  const cut = trimmed.indexOf(' / ');
  return (cut === -1 ? trimmed : trimmed.slice(0, cut)).trim();
}

function extractActiveAwpBody(text) {
  const lines = String(text).split(/\r?\n/);
  let start = -1;
  let inFence = false;
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trim();
    if (trimmed.startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const heading = trimmed.match(/^(#{2,6})\s+(\S.*)$/);
    if (!heading) continue;
    const title = heading[2].trim();
    const historical = /^Historical\b/.test(title);
    const awp = title.includes('Active Work Package');
    const superseded = title.includes('SUPERSEDED AS ACTIVE AUTHORITY');
    const closeout = title.includes('CLOSEOUT');
    const active = awp && !historical && !superseded && !closeout;
    if (active) {
      if (start !== -1) return { duplicateHeading: true, body: '' };
      start = index + 1;
      continue;
    }
    if (start !== -1) return { duplicateHeading: false, body: lines.slice(start, index).join('\n') };
  }
  if (start === -1) return { duplicateHeading: false, body: '' };
  return { duplicateHeading: false, body: lines.slice(start).join('\n') };
}


function classifyMirroredSectionHeading(title) {
  const normalized = String(title).trim();
  return {
    historical: /^Historical\b/.test(normalized),
    superseded: normalized.includes('SUPERSEDED AS ACTIVE AUTHORITY'),
    closeout: normalized.includes('CLOSEOUT'),
    awp: normalized.includes('Active Work Package'),
    snapshot: normalized.startsWith('Canonical Project Progress Snapshot'),
    nextGate: normalized === 'Next Owner gate',
  };
}

function splitMirroredGovernanceSections(text) {
  const sections = [];
  let current = null;
  let inFence = false;
  for (const raw of String(text).split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (trimmed.startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const heading = trimmed.match(/^(#{2,6})\s+(\S.*)$/);
    if (heading) {
      current = { title: heading[2].trim(), lines: [] };
      sections.push(current);
      continue;
    }
    if (current) current.lines.push(raw);
  }
  return sections.map((section) => ({
    ...section,
    flags: classifyMirroredSectionHeading(section.title),
  }));
}

function isMirroredAuthoritativeRegion(flags) {
  if (!flags || flags.historical) return false;
  // Parser-authoritative Snapshot remains selected by flags.snapshot even with CLOSEOUT/SUPERSEDED.
  if (flags.snapshot) return true;
  if (flags.nextGate) return true;
  // AWP matches frozen isActiveAwp: closeout/superseded remain excluded.
  return flags.awp && !flags.historical && !flags.superseded && !flags.closeout;
}

function crossRegionAssignmentValues(ruleText, key) {
  const found = [];
  for (const section of splitMirroredGovernanceSections(ruleText)) {
    if (!isMirroredAuthoritativeRegion(section.flags)) continue;
    const body = section.lines.join('\n');
    found.push(...activeAssignmentValues(body, key));
  }
  return found;
}

const B6_REMEDIATION_ASSIGNMENT_KEY = 'TECP_OPS_PILOT_001_S2_B6_R9_REMEDIATION_SUB_SLICE_ID';

function cleanMirroredAssignmentValue(raw) {
  let value = String(raw).trim();
  if (value.startsWith('`') && value.endsWith('`') && value.length >= 2) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

/**
 * Narrow local mirror of frozen parseAssignmentLine.
 * Optional "- " / "* " prefix, optional wrapping asterisks, optional (label).
 * Not a general Rule02 parser and not an import of parser internals.
 */
function mirrorParseAssignmentLine(raw) {
  let line = String(raw).trim();
  if (line.startsWith('- ') || line.startsWith('* ')) line = line.slice(2).trim();
  if (line.startsWith('**') && line.endsWith('**') && line.length > 4) {
    const inner = line.slice(2, -2).trim();
    if (!inner.includes('**')) line = inner;
  }
  const match = line.match(/^([A-Z][A-Z0-9_]*)(?:\s*\(([^)]+)\))?\s*=\s*(.+)$/);
  if (!match) return null;
  const value = cleanMirroredAssignmentValue(match[3]);
  if (!value) return null;
  return {
    key: match[1],
    label: match[2] ? match[2].trim() : null,
    value,
  };
}

function activeAssignmentValues(body, key) {
  const found = [];
  let inFence = false;
  for (const raw of String(body).split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (trimmed.startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const assignment = mirrorParseAssignmentLine(raw);
    if (assignment && assignment.key === key) found.push(assignment.value);
  }
  return found;
}

function exactActiveRevisionAssignments(body) {
  return activeAssignmentValues(body, 'GOVERNANCE_REVISION');
}

function activeRemediationAssignments(body) {
  return activeAssignmentValues(body, B6_REMEDIATION_ASSIGNMENT_KEY);
}

function activeRemediationContext(body) {
  const values = activeRemediationAssignments(body);
  return values.length === 1 ? values[0] : null;
}

function parserFailureReason(code) {
  if (code === 'STALE_HISTORICAL_ONLY') return 'HISTORICAL_ONLY_GOVERNANCE';
  if (code === 'DUPLICATE_ACTIVE_AUTHORITY') return 'DUPLICATE_ACTIVE_AWP';
  if (code === 'CONTRADICTORY_AUTHORIZATION' || code === 'CONFLICTING_ACTIVE_GOVERNANCE_FACT') {
    return 'CONTRADICTORY_ACTIVE_AUTHORITY';
  }
  return 'MALFORMED_ACTIVE_GOVERNANCE';
}

/**
 * Non-authoritative active-governance evaluation for fixtures and the
 * canonical reader. Pasted text is never production authority.
 */

/**
 * Production-used Rule01 consume gate.
 * FAIL refuses the supplied replay. PASS does not consume and does not grant
 * consume authority; verifyS2Tier3OwnerCapabilityArtifact still requires the
 * canonical readActualB6Rule01Governance result before the single consumeAtomic.
 * Caller-supplied expected hashes on the observation are ignored.
 * Remaining TOCTOU is the window between that read and consumeAtomic.
 */
function runFinalRule01GuardAndContinuation(observation, continuation) {
  const failed = !observation || observation.ok !== true;
  const reasons = failed
    ? Object.freeze([
      ...(observation && Array.isArray(observation.reasons) && observation.reasons.length
        ? observation.reasons
        : ['RULE01_UNREADABLE']),
    ])
    : undefined;
  if (failed) {
    return Object.freeze({
      failed: true,
      finalRule01Validation: 'FAIL',
      reasons,
      continuationInvocations: 0,
      continuationResult: undefined,
    });
  }
  if (typeof continuation !== 'function') {
    throw new TypeError('FINAL_RULE01_CONTINUATION_REQUIRED');
  }
  const continuationResult = continuation();
  return Object.freeze({
    failed: false,
    finalRule01Validation: 'PASS',
    reasons: undefined,
    continuationInvocations: 1,
    continuationResult,
  });
}

export function evaluateFinalRule01BeforeConsume(replay, observation, inertProbe) {
  void replay;
  let actualInertContinuationCalls = 0;
  const flow = runFinalRule01GuardAndContinuation(observation, () => {
    actualInertContinuationCalls += 1;
    if (typeof inertProbe === 'function') {
      inertProbe({ kind: 'INERT_FINAL_RULE01_CONTINUATION' });
    }
    return Object.freeze({ diagnosticInert: true });
  });
  if (flow.continuationInvocations !== actualInertContinuationCalls) {
    throw new Error('INERT_CONTINUATION_COUNTER_MISMATCH');
  }
  return Object.freeze({
    authoritative: false,
    grantsConsumeAuthority: false,
    finalRule01Validation: flow.finalRule01Validation,
    consumed: false,
    consumeAttempted: false,
    atomicConsumeCallCount: actualInertContinuationCalls,
    actualInertContinuationCalls,
    reasons: flow.reasons,
  });
}


export function evaluateB6ActiveGovernanceText(ruleText) {
  const reasons = [];
  let parsed = null;
  try {
    parsed = parseRule02(ruleText);
  } catch (err) {
    const code = err && err.code ? err.code : 'MALFORMED_ACTIVE_GOVERNANCE';
    return Object.freeze({
      ok: false,
      authoritative: B6_GOVERNANCE_TEXT_EVALUATOR_AUTHORITATIVE,
      governanceRevision: null,
      gateProgramId: null,
      remediationContext: null,
      reasons: Object.freeze([parserFailureReason(code)]),
      parserCode: code,
    });
  }
  const awp = parsed.authority && parsed.authority.activeWorkPackage;
  if (!awp) reasons.push('ACTIVE_AWP_REQUIRED');
  const region = extractActiveAwpBody(ruleText);
  if (region.duplicateHeading) reasons.push('DUPLICATE_ACTIVE_AWP');
  const revisions = region.duplicateHeading ? [] : exactActiveRevisionAssignments(region.body);
  if (!region.duplicateHeading && revisions.length === 0) reasons.push('HISTORICAL_ONLY_GOVERNANCE');
  if (revisions.length > 1) reasons.push('REPEATED_ACTIVE_GOVERNANCE_REVISION');
  const activeRevision = revisions.length === 1 ? revisions[0] : null;
  const parsedRevision = parsed.authority ? parsed.authority.governanceRevision : null;
  // Frozen parser must observe the active revision. Fenced-only markers are not authority.
  if (!parsedRevision) {
    reasons.push('PARSER_ACTIVE_REVISION_REQUIRED');
  } else if (primaryGovernanceToken(parsedRevision) !== B6_CANONICAL_GOVERNANCE_REVISION) {
    reasons.push('STALE_ACTIVE_GOVERNANCE_REVISION');
  }
  if (
    activeRevision
    && parsedRevision
    && primaryGovernanceToken(parsedRevision) !== primaryGovernanceToken(activeRevision)
  ) {
    reasons.push('CONTRADICTORY_ACTIVE_AUTHORITY');
  }
  const revisionToken = primaryGovernanceToken(parsedRevision || activeRevision || '');
  if (revisions.length === 0) {
    // already recorded HISTORICAL_ONLY_GOVERNANCE
  } else if (revisions.length === 1 && primaryGovernanceToken(activeRevision || '') !== B6_CANONICAL_GOVERNANCE_REVISION) {
    reasons.push('STALE_ACTIVE_GOVERNANCE_REVISION');
  } else if (!activeRevision && revisions.length <= 1 && !parsedRevision) {
    reasons.push('STALE_ACTIVE_GOVERNANCE_REVISION');
  }
  const crossGovernanceRevisions = crossRegionAssignmentValues(ruleText, 'GOVERNANCE_REVISION');
  if (crossGovernanceRevisions.length > 1) {
    const tokens = new Set(crossGovernanceRevisions.map((value) => primaryGovernanceToken(value)));
    reasons.push('REPEATED_ACTIVE_GOVERNANCE_REVISION');
    if (tokens.size > 1) reasons.push('CONTRADICTORY_ACTIVE_AUTHORITY');
  } else if (crossGovernanceRevisions.length === 1) {
    const crossToken = primaryGovernanceToken(crossGovernanceRevisions[0]);
    if (parsedRevision && primaryGovernanceToken(parsedRevision) !== crossToken) {
      reasons.push('CONTRADICTORY_ACTIVE_AUTHORITY');
    }
    if (activeRevision && primaryGovernanceToken(activeRevision) !== crossToken) {
      reasons.push('CONTRADICTORY_ACTIVE_AUTHORITY');
    }
  }
  const crossRemediationValues = crossRegionAssignmentValues(ruleText, B6_REMEDIATION_ASSIGNMENT_KEY);
  if (crossRemediationValues.length > 1) {
    const tokens = new Set(crossRemediationValues.map((value) => primaryGovernanceToken(value)));
    if (!reasons.includes('REPEATED_ACTIVE_REMEDIATION_CONTEXT')) {
      reasons.push('REPEATED_ACTIVE_REMEDIATION_CONTEXT');
    }
    if (tokens.size > 1) reasons.push('CONTRADICTORY_REMEDIATION_CONTEXT');
  }
  const slice = primaryGovernanceToken(parsed.tecp && parsed.tecp.TECP_AUTHORIZED_SLICE);
  const sliceId = primaryGovernanceToken(awp && awp.sliceId);
  const official = primaryGovernanceToken(awp && awp.officialName);
  if (
    slice !== B6_CANONICAL_GATE_PROGRAM_ID
    || sliceId !== B6_CANONICAL_GATE_PROGRAM_ID
    || official !== B6_CANONICAL_GATE_PROGRAM_ID
  ) {
    reasons.push('WRONG_GATE_PROGRAM_IDENTITY');
  }
  const remediationValues = region.duplicateHeading ? [] : activeRemediationAssignments(region.body);
  let remediation = null;
  if (region.duplicateHeading) {
    remediation = null;
  } else if (remediationValues.length === 0) {
    reasons.push('REMEDIATION_CONTEXT_MISMATCH');
  } else if (remediationValues.length > 1) {
    const tokens = new Set(remediationValues.map((value) => primaryGovernanceToken(value)));
    reasons.push('REPEATED_ACTIVE_REMEDIATION_CONTEXT');
    if (tokens.size > 1) reasons.push('CONTRADICTORY_REMEDIATION_CONTEXT');
  } else if (primaryGovernanceToken(remediationValues[0]) !== B6_CANONICAL_REMEDIATION_CONTEXT) {
    reasons.push('REMEDIATION_CONTEXT_MISMATCH');
    remediation = remediationValues[0];
  } else {
    remediation = remediationValues[0];
  }
  const unique = Object.freeze([...new Set(reasons)]);
  return Object.freeze({
    ok: unique.length === 0,
    authoritative: B6_GOVERNANCE_TEXT_EVALUATOR_AUTHORITATIVE,
    governanceRevision: unique.length === 0 ? B6_CANONICAL_GOVERNANCE_REVISION : (revisionToken || null),
    gateProgramId: sliceId || null,
    remediationContext: remediation,
    reasons: unique.length ? unique : undefined,
  });
}

/**
 * Read the canonical Rule02 file. Caller text, booleans, and expectation
 * objects are not governance facts. Active revision comes from parseRule02
 * plus the single active-AWP assignment, not a whole-document substring.
 */
export function readActualB6Rule02Governance() {
  const filePath = b6Rule02Path();
  if (!existsSync(filePath)) {
    return Object.freeze({ ok: false, reasons: Object.freeze(['RULE02_UNREADABLE']) });
  }
  let ruleText;
  try {
    ruleText = readFsSync(filePath, 'utf8');
  } catch {
    return Object.freeze({ ok: false, reasons: Object.freeze(['RULE02_UNREADABLE']) });
  }
  const bytes = Buffer.from(ruleText, 'utf8');
  const pinned = assertRule02ExactPins(bytes, EXPECTED_RULE02_GIT_BLOB, EXPECTED_RULE02_SHA256);
  const digest = pinned.digest;
  const blob = pinned.blob;
  const active = evaluateB6ActiveGovernanceText(ruleText);
  const fileYes = ruleText.includes(B6_RULE02_ELIGIBILITY_YES);
  const fileNo = ruleText.includes(B6_RULE02_ELIGIBILITY_NO);
  const constantOpen = OPS_PILOT_B6_LIVE_ELIGIBILITY === true;
  const effectiveLiveEligibility = constantOpen === true && fileYes === true && fileNo === false
    && pinned.ok === true
    && active.ok === true;
  const reasons = [];
  if (!pinned.ok) reasons.push(...(pinned.reasons || ['RULE02_DIGEST_MISMATCH']));
  if (active.ok !== true) {
    reasons.push(...(active.reasons || ['GOVERNANCE_REVISION_NOT_IN_RULE02']));
  }
  return Object.freeze({
    ok: reasons.length === 0,
    digest,
    blob,
    fileYes,
    fileNo,
    constantOpen,
    effectiveLiveEligibility,
    governanceRevision: reasons.length === 0 ? B6_CANONICAL_GOVERNANCE_REVISION : active.governanceRevision,
    gateProgramId: active.gateProgramId,
    remediationContext: active.remediationContext,
    source: 'CANONICAL_RULE02_FILE',
    reasons: reasons.length ? Object.freeze(reasons) : undefined,
  });
}

/**
 * Full B6 preconsumption chain. Structural admission stays non-authorizing.
 * A false result never consumes.
 */
export function evaluateB6PreconsumptionChain(input = {}) {
  const checks = [];
  const fail = (reasons, decision = S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_LIVE_SPAWN_INELIGIBLE) => Object.freeze({
    ok: false,
    decision,
    reasons: Object.freeze([...new Set(reasons)]),
    checks: Object.freeze([...checks]),
    admission: null,
    consumed: false,
    authorizesLifecycle: false,
    authorizesSql: false,
  });
  checks.push('ENTRYPOINT_VERIFY');
  checks.push('SIGNATURE_TRUST_ALREADY_VERIFIED');
  const claims = input.claims;
  const expectation = isPlainObject(input.expectation) ? input.expectation : {};
  const admission = admitB6NonConsumingCapability({
    claims,
    plan: expectation.b6OperationPlan,
  });
  checks.push('STRUCTURAL_ADMISSION_NONAUTHORIZING');
  checks.push('PURPOSE_SUITE_REPO_VENUE_MAIN');
  if (
    !admission.ok
    || admission.authorizesLifecycle !== false
    || admission.authorizesSql !== false
    || admission.consumed !== false
  ) {
    return fail(admission.reasons || ['ADMISSION_DENIED']);
  }
  const governance = readActualB6Rule02Governance();
  checks.push('RULE02_READ');
  checks.push('RULE02_REVALIDATE');
  const ownerInstalled = input.trustClass === 'OWNER_INSTALLED';
  const planNowMs = ownerInstalled ? Date.now() : input.nowMs;
  checks.push('EFFECTIVE_ELIGIBILITY');
  if (expectation.b6LiveEligibility === true || expectation.liveEligible === true) {
    checks.push('CALLER_ELIGIBILITY_IGNORED');
  }
  const reasons = [];
  if (!governance.ok) {
    reasons.push(...(governance.reasons || ['RULE02_UNREADABLE']));
  }
  const rule01 = readActualB6Rule01Governance();
  checks.push('RULE01_REVALIDATE');
  if (!rule01.ok) {
    reasons.push(...(rule01.reasons || ['RULE01_UNREADABLE']));
  }
  if (isPlainObject(input.governance) || isPlainObject(input.callerGovernance) || expectation.governanceRevision != null || expectation.rule02Blob != null || expectation.rule02Digest != null || expectation.rule01Blob != null || expectation.rule01Digest != null || expectation.expectedRule01Sha256 != null || expectation.expectedRule01GitBlob != null) {
    checks.push('CALLER_GOVERNANCE_IGNORED');
  }
  const validated = validateB6OperationPlan(expectation.b6OperationPlan, { nowMs: planNowMs });
  checks.push('STRICT_PLAN_VALIDATE');
  let admittedPlan = null;
  if (!validated.ok) {
    reasons.push(...(validated.reasons || ['PLAN_INVALID']));
  } else {
    admittedPlan = validated.plan;
    const computed = computeOperationPlanSha256(admittedPlan);
    checks.push('CANONICAL_PLAN_DIGEST');
    if (computed !== claims.operationPlanSha256) reasons.push('PLAN_DIGEST_MISMATCH');
    const plan = admittedPlan;
    if (plan.rule02Digest !== governance.digest || plan.rule02Blob !== governance.blob) {
      reasons.push('PLAN_GOVERNANCE_DIGEST');
    }
    if (
      governance.governanceRevision !== B6_CANONICAL_GOVERNANCE_REVISION
      || plan.governanceRevision !== governance.governanceRevision
    ) {
      reasons.push('GOVERNANCE_REVISION');
    }
    if (
      plan.repositoryId !== claims.repositoryId
      || plan.canonicalMainSha !== claims.pinnedMainSha
      || plan.venue !== claims.venue
      || plan.suitePath !== admission.snapshot.suitePath
      || plan.attemptId !== expectation.b6OperationPlan.attemptId
    ) {
      reasons.push('GRANT_PLAN_ATTEMPT_BINDING');
    }
    checks.push('GRANT_PLAN_EXPIRY');
    checks.push('GRANT_REVALIDATE');
    checks.push('PURPOSE_REVALIDATE');
    checks.push('SUITE_REVALIDATE');
    checks.push('VENUE_REVALIDATE');
    checks.push('PRINCIPAL_REVALIDATE');
    checks.push('EXPIRY_REVALIDATE');
    if (!(plan.exp <= claims.exp)) reasons.push('PLAN_EXPIRES_AFTER_GRANT');
    if (!(planNowMs < claims.exp) || !(planNowMs < plan.exp)) reasons.push('EXPIRED');
    if (claims.purpose !== S2_OWNER_CAPABILITY_PURPOSE_B6) reasons.push('PURPOSE');
    if (plan.suitePath !== admission.snapshot.suitePath || plan.venue !== claims.venue) reasons.push('SUITE');
    if (plan.venue !== claims.venue) reasons.push('VENUE');
    if (typeof plan.syntheticLabPrincipalId !== 'string' || plan.syntheticLabPrincipalId.length === 0) {
      reasons.push('PRINCIPAL');
    }
    if (isNonEmptyString(expectation.principalId) && expectation.principalId !== plan.syntheticLabPrincipalId) {
      reasons.push('PRINCIPAL');
    }
    if (!isNonEmptyString(claims.capabilityId) || !isNonEmptyString(claims.jti)) reasons.push('GRANT');
  }
  const revocation = input.revocation;
  const rev = revocation && typeof revocation.isRevoked === 'function'
    ? revocation.isRevoked(claims.jti)
    : { ok: false, unavailable: true };
  checks.push('REVOCATION_TRUST');
  checks.push('REVOCATION_REVALIDATE');
  if (!rev || rev.unavailable === true || rev.ok === false) reasons.push('REVOCATION_EVIDENCE_UNAVAILABLE');
  else if (rev.revoked === true) reasons.push('REVOKED');
  const fresh = readActualB6Rule02Governance();
  checks.push('FRESHNESS_IMMEDIATE');
  if (!fresh.digest || !governance.digest || fresh.digest !== governance.digest || fresh.blob !== governance.blob) {
    reasons.push('FRESHNESS_GOVERNANCE_CHANGED');
  }
  if (admittedPlan) {
    const recomputed = computeOperationPlanSha256(admittedPlan);
    checks.push('FRESH_PLAN_DIGEST');
    if (recomputed !== claims.operationPlanSha256) reasons.push('FRESH_PLAN_DIGEST');
    if (
      fresh.governanceRevision !== B6_CANONICAL_GOVERNANCE_REVISION
      || admittedPlan.governanceRevision !== fresh.governanceRevision
    ) {
      reasons.push('FRESH_GOVERNANCE_REVISION');
    }
    if (admittedPlan.rule02Digest !== fresh.digest || admittedPlan.rule02Blob !== fresh.blob) {
      reasons.push('FRESHNESS_GOVERNANCE_CHANGED');
    }
  }
  let freshNowMs = null;
  if (ownerInstalled) {
    freshNowMs = Date.now();
    checks.push('CALLER_TIME_IGNORED');
  } else {
    let clockNow = null;
    if (input.clock && typeof input.clock.nowMs === 'function') {
      const readClock = input.clock.nowMs();
      clockNow = Number.isSafeInteger(readClock) ? readClock : null;
    }
    const admissionNow = Number.isSafeInteger(input.nowMs) ? input.nowMs : null;
    freshNowMs = clockNow;
    if (admissionNow != null) {
      freshNowMs = freshNowMs == null ? admissionNow : Math.max(freshNowMs, admissionNow);
    }
    if (Number.isSafeInteger(input.callerNowMs) || Number.isSafeInteger(expectation.nowMs)) {
      checks.push('CALLER_TIME_IGNORED');
    }
  }
  checks.push('FRESH_CLAIMS_EXP');
  checks.push('FRESH_PLAN_EXP');
  if (
    !Number.isSafeInteger(freshNowMs)
    || !(freshNowMs < claims.exp)
    || (admittedPlan != null && !(freshNowMs < admittedPlan.exp))
  ) {
    reasons.push('FRESHNESS_EXPIRED');
  }
  if (fresh.effectiveLiveEligibility !== true || OPS_PILOT_B6_LIVE_ELIGIBILITY !== true) {
    reasons.push('B6_LIVE_ELIGIBILITY=NO');
    reasons.push('RULE02_B6_NO');
  }
  if (reasons.length > 0) return fail(reasons);
  return Object.freeze({
    ok: true,
    decision: 'PRECONSUMPTION_READY',
    reasons: Object.freeze(['PRECONSUMPTION_COMPLETE']),
    checks: Object.freeze([...checks]),
    admission,
    consumed: false,
    authorizesLifecycle: false,
    authorizesSql: false,
  });
}

/**
 * Non-consuming B6 admission. The result never authorizes lifecycle or SQL
 * and is not genuine consumed provenance.
 */
export function admitB6NonConsumingCapability(input = {}) {
  const claims = input.claims;
  const plan = input.plan;
  const fail = (reason) => Object.freeze({
    ok: false,
    consumed: false,
    authorizesLifecycle: false,
    authorizesSql: false,
    reasons: Object.freeze([reason]),
    provenance: null,
  });
  if (!claims || typeof claims !== 'object') return fail('CLAIMS_REQUIRED');
  if (claims.purpose === S2_B6_SCENARIO_EVIDENCE_ATTESTATION_PURPOSE || isScenarioEvidenceAttestation(claims)) {
    return fail('EVIDENCE_SIGNATURE_NOT_EXECUTION_CAPABILITY');
  }
  if (claims.purpose !== S2_OWNER_CAPABILITY_PURPOSE_B6) return fail('B6_PURPOSE_REQUIRED');
  if (claims.iss !== S2_OWNER_CAPABILITY_ISSUER_B6) return fail('B6_ISSUER_REQUIRED');
  const suitePath = normalizeB6ApprovedSuitePath(claims.suitePath);
  if (!suitePath) return fail('B6_SUITE_REQUIRED');
  if (claims.repositoryId !== S2_OWNER_CAPABILITY_REPOSITORY_ID) return fail('REPOSITORY');
  if (!/^[0-9a-f]{40}$/.test(String(claims.pinnedMainSha || ''))) return fail('CANONICAL_MAIN');
  if (claims.venue !== S2_OWNER_CAPABILITY_VENUE_SIMIN) return fail('VENUE');
  if (!isNonEmptyString(claims.capabilityId) || !isNonEmptyString(claims.jti)) return fail('GRANT_IDENTITY');
  if (!isSafeInteger(claims.exp)) return fail('GRANT_EXPIRY');
  if (!plan || plan.suitePath !== suitePath) return fail('PLAN_BINDING');
  if (plan.repositoryId !== claims.repositoryId) return fail('PLAN_REPOSITORY');
  if (plan.canonicalMainSha !== claims.pinnedMainSha) return fail('PLAN_CANON');
  if (plan.venue !== claims.venue) return fail('PLAN_VENUE');
  if (!Number.isSafeInteger(plan.exp) || plan.exp > claims.exp) return fail('PLAN_EXPIRES_AFTER_GRANT');
  if (!/^[0-9a-f]{64}$/.test(String(claims.operationPlanSha256 || ''))) return fail('PLAN_DIGEST');
  if (plan.operationPlanSha256 != null && plan.operationPlanSha256 !== claims.operationPlanSha256) {
    return fail('PLAN_DIGEST');
  }
  if (!isNonEmptyString(plan.governanceRevision) || !isNonEmptyString(plan.rule02Blob) || !isNonEmptyString(plan.rule02Digest)) {
    return fail('PLAN_GOVERNANCE');
  }
  if (!isNonEmptyString(plan.attemptId)) return fail('ATTEMPT');
  return Object.freeze({
    ok: true,
    consumed: false,
    authorizesLifecycle: false,
    authorizesSql: false,
    decision: 'ADMITTED_NOT_CONSUMED',
    reasons: Object.freeze(['NONCONSUMING_ADMISSION']),
    snapshot: Object.freeze({
      capabilityId: String(claims.capabilityId),
      jtiSha256: b6Sha256(claims.jti),
      repository: claims.repositoryId,
      canonicalMain: claims.pinnedMainSha,
      purpose: S2_OWNER_CAPABILITY_PURPOSE_B6,
      suitePath,
      venue: claims.venue,
      expiry: claims.exp,
      operationPlanSha256: claims.operationPlanSha256,
      governanceRevision: plan.governanceRevision,
      rule02Blob: plan.rule02Blob,
      rule02Digest: plan.rule02Digest,
      attemptId: plan.attemptId,
    }),
  });
}

export function isGenuineConsumedB6Provenance(value) {
  return value != null && typeof value === 'object' && b6ConsumedProvenanceLatch.has(value);
}

export function getB6ConsumedProvenanceMeta(value) {
  if (!isGenuineConsumedB6Provenance(value)) return null;
  return b6ConsumedProvenanceMeta.get(value) || null;
}

export function classifyB6ConsumptionTrust(trustClass, durableConsumeSucceeded) {
  if (trustClass === 'TEST_ONLY') return 'PERMANENTLY_NON_AUTHENTIC';
  if (trustClass === 'OWNER_INSTALLED' && durableConsumeSucceeded === true) {
    return 'GENUINE_ELIGIBLE';
  }
  return 'DENY';
}

function publicJtiReason(jti) {
  return `JTI_SHA256:${b6Sha256(jti)}`;
}

function b6Sha256(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex');
}

/**
 * Internal only. Caller consumption metadata cannot mint this brand.
 * Invoked solely after OWNER_INSTALLED verification and durable consumeAtomic success.
 */
function mintGenuineConsumedB6Provenance(verified, claims, admission) {
  const trustClass = getVerifierIssuedCapabilityTrustClass(verified);
  if (classifyB6ConsumptionTrust(trustClass, true) !== 'GENUINE_ELIGIBLE') {
    return { ok: false, reason: 'PERMANENTLY_NON_AUTHENTIC' };
  }
  const governance = readActualB6Rule02Governance();
  if (!governance.ok || governance.effectiveLiveEligibility !== true || OPS_PILOT_B6_LIVE_ELIGIBILITY !== true) {
    return { ok: false, reason: 'B6_LIVE_ELIGIBILITY=NO' };
  }
  if (!admission || admission.ok !== true || admission.consumed !== false || !admission.snapshot) {
    return { ok: false, reason: 'NONCONSUMING_ADMISSION_REQUIRED' };
  }
  const snapshot = admission.snapshot;
  if (snapshot.jtiSha256 !== b6Sha256(claims.jti)) return { ok: false, reason: 'JTI_BINDING' };
  if (b6MintedJtiSha256.has(snapshot.jtiSha256) || b6MintedJtiSha256.has(snapshot.capabilityId)) {
    return { ok: false, reason: 'ONE_GRANT_ONE_PROVENANCE' };
  }
  const marker = Object.freeze({
    kind: 'B6_CONSUMED_OUTER_GRANT_PROVENANCE_V1',
    authenticConsumedB6Grant: true,
    reusable: false,
    testOnly: false,
  });
  b6MintedJtiSha256.add(snapshot.jtiSha256);
  b6MintedJtiSha256.add(snapshot.capabilityId);
  b6ConsumedProvenanceLatch.add(marker);
  b6ConsumedProvenanceMeta.set(marker, Object.freeze({
    trustClass: 'OWNER_INSTALLED',
    durable: true,
    consumed: true,
    testOnly: false,
    capabilityId: snapshot.capabilityId,
    jtiSha256: snapshot.jtiSha256,
    repository: snapshot.repository,
    canonicalMain: snapshot.canonicalMain,
    purpose: snapshot.purpose,
    suitePath: snapshot.suitePath,
    venue: snapshot.venue,
    expiry: snapshot.expiry,
    operationPlanSha256: snapshot.operationPlanSha256,
    governanceRevision: snapshot.governanceRevision,
    rule02Blob: snapshot.rule02Blob,
    rule02Digest: snapshot.rule02Digest,
    attemptId: snapshot.attemptId,
  }));
  b6ProvenanceByVerified.set(verified, marker);
  return { ok: true, provenance: marker };
}


export function deriveB6ExecutionBindingFromConsumedProvenance(marker, validatedPlan) {
  const meta = getB6ConsumedProvenanceMeta(marker);
  if (!meta || !validatedPlan || validatedPlan.ok !== true) return null;
  const planDigest = typeof validatedPlan.operationPlanSha256 === 'string'
    ? validatedPlan.operationPlanSha256
    : '';
  const attemptId = validatedPlan.plan && typeof validatedPlan.plan.attemptId === 'string'
    ? validatedPlan.plan.attemptId
    : '';
  if (
    !attemptId
    || typeof meta.attemptId !== 'string'
    || meta.attemptId !== attemptId
    || typeof meta.jtiSha256 !== 'string'
    || !meta.jtiSha256
    || typeof meta.operationPlanSha256 !== 'string'
    || !meta.operationPlanSha256
    || meta.operationPlanSha256 !== planDigest
  ) {
    return null;
  }
  return Object.freeze({
    attemptId: meta.attemptId,
    sessionRef: meta.jtiSha256,
    operationPlanSha256: meta.operationPlanSha256,
  });
}

export function getAttachedGenuineB6Provenance(verified) {
  const marker = b6ProvenanceByVerified.get(verified);
  if (!isGenuineConsumedB6Provenance(marker)) return null;
  return marker;
}

export function __testOnlyMintB6VerifierIssuedCapability(claims) {
  if (!isPlainObject(claims)) throw new TypeError('CLAIMS_REQUIRED');
  const result = Object.freeze({
    ok: true,
    allowed: true,
    decision: S2_TIER3_OWNER_CAPABILITY_DECISIONS.ALLOW_VERIFY_ONLY,
    reasons: Object.freeze(['TEST_ONLY_B6_VERIFIER_FIXTURE', 'PERMANENTLY_NON_AUTHENTIC']),
    claims: Object.freeze({ ...claims }),
    operationalIssuanceEnabled: OPERATIONAL_ISSUANCE_ENABLED,
    provenanceProofClass: 'VERIFIER_ISSUED_CAPABILITY_PROVENANCE_V1',
    testOnly: true,
    authenticConsumedB6Grant: false,
  });
  verifierIssuedProvenanceLatch.add(result);
  verifierIssuedProvenanceMeta.set(result, Object.freeze({
    trustClass: 'TEST_ONLY',
    authorizesLiveSubprocess: false,
  }));
  return result;
}

export function evaluateB6CapabilityLiveEligibilityFromGovernance() {
  if (OPS_PILOT_B6_LIVE_ELIGIBILITY === true) {
    return Object.freeze({
      ok: true,
      allowed: true,
      decision: S2_TIER3_OWNER_CAPABILITY_DECISIONS.ALLOW_VERIFY_ONLY,
      reasons: Object.freeze(['B6_GOVERNANCE_ELIGIBILITY_TRUE']),
      liveSpawnEligible: true,
      b6LiveEligibility: true,
      authorizesLifecycle: false,
      authorizesSql: false,
      activatedByEnv: false,
      activatedByTestOnly: false,
    });
  }
  return deny(S2_TIER3_OWNER_CAPABILITY_DECISIONS.DENY_LIVE_SPAWN_INELIGIBLE, [
    'B6_LIVE_ELIGIBILITY=NO',
    'RULE02_B6_NO',
  ], {
    liveSpawnEligible: false,
    b6LiveEligibility: false,
    authorizesLifecycle: false,
    authorizesSql: false,
  });
}

if (isDirectVerifierCliEntrypoint()) {
  const result = runS2Tier3OwnerCapabilityVerifierCli(process.argv, {});
  const safe = sanitizeCliTransportBoundary({
    ok: result.ok === true,
    decision: result.decision,
    reasons: result.reasons,
    cliExitCode: result.ok ? 0 : 1,
    transportClassification: 'OFFLINE_CLI',
    observedSqlExecution: false,
  });
  process.stdout.write(`${JSON.stringify({
    ok: safe.ok === true,
    decision: safe.decision,
    reasons: safe.reasons || [],
    operationalIssuanceEnabled: OPERATIONAL_ISSUANCE_ENABLED,
    approvedSuites: OPS_PILOT_APPROVED_TEST_ACTIONS,
    testModeEnabled: false,
    redactionFinding: safe.redactionFinding,
  })}\n`);
  process.exitCode = result.ok ? 0 : 1;
}

void basename;
