/**
 * TECP S5 Mission Grant V1.
 * Owner-signed Ed25519 grant covering one bounded multi-session mission.
 * Verify-only. No issuance, no private-key handling.
 */

import { createPublicKey, verify } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { canonicalJson } from '../../tecp/src/workerCapabilityToken.js';
import { s5RuntimePaths } from './osPrincipal.js';
import { isLiveRestrictedSession, loadSessionGrantEnvelope, loadSessionTrust } from './sessionAuthority.js';

export const S5_GRANT_KIND = 'TECP_S5_MISSION_GRANT_V1';
export const S5_GRANT_DOMAIN = 'TECP-S5-MISSION-GRANT-V1';
export const S5_GRANT_PURPOSE = 'S5_REAL_INTEGRATED_CURSOR';
export const S5_GRANT_ALG = 'Ed25519';
export const S5_GRANT_MAX_TTL_MS = 8 * 60 * 60 * 1000;

export const S5_GRANT_CLAIM_ORDER = Object.freeze([
  'alg',
  'domain',
  'exp',
  'frozenManifestSha256',
  'heartbeatPolicy',
  'iss',
  'jti',
  'kid',
  'kind',
  'leasePolicy',
  'maxConcurrentSessions',
  'missionId',
  'nbf',
  'principals',
  'purpose',
  'recoveryPolicy',
  'resourceAllowlist',
  'sessionSlots',
  'tasks',
  'usageLimits',
  'validationSequence',
]);

function deny(decision, reasons = []) {
  return Object.freeze({
    ok: false,
    allowed: false,
    decision,
    reasons: Object.freeze([...reasons]),
    grant: null,
  });
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function modeWritableByOthers(mode) {
  return (mode & 0o022) !== 0;
}

export function canonicalS5GrantPayload(claims) {
  const ordered = {};
  for (const key of S5_GRANT_CLAIM_ORDER) ordered[key] = claims[key];
  return `${S5_GRANT_DOMAIN}\n${canonicalJson(ordered)}`;
}

export function loadS5OwnerInstalledTrust() {
  if (isLiveRestrictedSession()) {
    return loadSessionTrust();
  }
  const paths = s5RuntimePaths();
  if (!existsSync(paths.trustPub) || !existsSync(paths.trustKid)) {
    return deny('DENY_OWNER_TRUST_MISSING', ['S5_OWNER_TRUST_REGISTRY_MISSING']);
  }
  if (!paths.isolated) {
    const dirStat = statSync('/etc/titangold-s5');
    const keyStat = statSync(paths.trustPub);
    const kidStat = statSync(paths.trustKid);
    if (dirStat.uid !== 0 || keyStat.uid !== 0 || kidStat.uid !== 0) {
      return deny('DENY_TRUST_WRITABLE', ['S5_TRUST_MUST_BE_ROOT_OWNED']);
    }
    if (modeWritableByOthers(dirStat.mode) || modeWritableByOthers(keyStat.mode) || modeWritableByOthers(kidStat.mode)) {
      return deny('DENY_TRUST_WRITABLE', ['S5_TRUST_GROUP_OR_WORLD_WRITABLE']);
    }
  }
  const publicKeyPem = readFileSync(paths.trustPub, 'utf8');
  const kid = readFileSync(paths.trustKid, 'utf8').trim();
  if (/BEGIN .*PRIVATE KEY/i.test(publicKeyPem)) {
    return deny('DENY_PRIVATE_KEY_IN_TRUST', ['PRIVATE_KEY_FORBIDDEN_IN_TRUST_REGISTRY']);
  }
  if (!kid || !publicKeyPem.includes('BEGIN PUBLIC KEY')) {
    return deny('DENY_OWNER_TRUST_MISSING', ['S5_OWNER_TRUST_EMPTY_OR_MALFORMED']);
  }
  return Object.freeze({ ok: true, allowed: true, decision: 'ALLOW', kid, publicKeyPem });
}

export function verifyS5MissionGrant(envelope, expectation = {}, deps = {}) {
  if (!isPlainObject(envelope) || !isPlainObject(envelope.claims)) {
    return deny('DENY_MALFORMED', ['ENVELOPE_REQUIRED']);
  }
  if (envelope.privateKey || envelope.privateKeyPem || envelope.publicKeyPem) {
    return deny('DENY_SELF_ISSUED', ['EMBEDDED_SIGNING_MATERIAL_FORBIDDEN']);
  }
  if (expectation.callerPublicKey || expectation.trustDir) {
    return deny('DENY_CALLER_SUPPLIED_TRUST', ['CALLER_SUPPLIED_TRUST_FORBIDDEN']);
  }
  const trust = deps.trust || loadS5OwnerInstalledTrust();
  if (!trust.ok) return trust;
  const claims = envelope.claims;
  const allowed = new Set(S5_GRANT_CLAIM_ORDER);
  for (const key of Object.keys(claims)) {
    if (!allowed.has(key)) return deny('DENY_UNKNOWN_CLAIM_FIELD', [`UNKNOWN_CLAIM:${key}`]);
  }
  for (const key of S5_GRANT_CLAIM_ORDER) {
    if (!Object.prototype.hasOwnProperty.call(claims, key)) {
      return deny('DENY_MALFORMED', [`MISSING_CLAIM:${key}`]);
    }
  }
  if (claims.kind !== S5_GRANT_KIND || claims.domain !== S5_GRANT_DOMAIN) {
    return deny('DENY_MALFORMED', ['WRONG_KIND_OR_DOMAIN']);
  }
  if (claims.purpose !== S5_GRANT_PURPOSE) {
    return deny('DENY_WRONG_PURPOSE', ['WRONG_PURPOSE']);
  }
  if (claims.alg !== S5_GRANT_ALG) {
    return deny('DENY_MALFORMED', ['UNSUPPORTED_ALG']);
  }
  if (claims.kid !== trust.kid) {
    return deny('DENY_UNKNOWN_KID', ['KID_MISMATCH']);
  }
  if (typeof envelope.signature !== 'string' || envelope.signature.length === 0) {
    return deny('DENY_MALFORMED', ['SIGNATURE_REQUIRED']);
  }
  if (!/^[0-9a-f]{64}$/.test(String(claims.frozenManifestSha256 || ''))) {
    return deny('DENY_MALFORMED', ['FROZEN_MANIFEST_SHA256_REQUIRED']);
  }
  if (claims.maxConcurrentSessions !== 5) {
    return deny('DENY_MALFORMED', ['MAX_CONCURRENT_MUST_BE_FIVE']);
  }
  if (!Array.isArray(claims.sessionSlots) || claims.sessionSlots.length !== 5) {
    return deny('DENY_MALFORMED', ['FIVE_SESSION_SLOTS_REQUIRED']);
  }
  const nowMs = Number.isFinite(deps.nowMs) ? deps.nowMs : Date.now();
  if (!Number.isSafeInteger(claims.nbf) || !Number.isSafeInteger(claims.exp)) {
    return deny('DENY_MALFORMED', ['INVALID_TIME_BOUNDS']);
  }
  if (nowMs < claims.nbf) return deny('DENY_NBF', ['NOT_YET_VALID']);
  if (nowMs >= claims.exp) return deny('DENY_EXPIRED', ['EXPIRED']);
  if (claims.exp - claims.nbf > S5_GRANT_MAX_TTL_MS) {
    return deny('DENY_MALFORMED', ['TTL_EXCEEDS_MAX']);
  }
  let signatureOk = false;
  try {
    signatureOk = verify(
      null,
      Buffer.from(canonicalS5GrantPayload(claims), 'utf8'),
      createPublicKey(trust.publicKeyPem),
      Buffer.from(envelope.signature, 'base64'),
    );
  } catch {
    signatureOk = false;
  }
  if (!signatureOk) return deny('DENY_INVALID_SIGNATURE', ['SIGNATURE_INVALID']);
  if (expectation.missionId && claims.missionId !== expectation.missionId) {
    return deny('DENY_MISSION_MISMATCH', ['MISSION_MISMATCH']);
  }
  if (expectation.frozenManifestSha256 && claims.frozenManifestSha256 !== expectation.frozenManifestSha256) {
    return deny('DENY_FROZEN_MANIFEST_MISMATCH', ['FROZEN_MANIFEST_SHA256_MISMATCH']);
  }
  if (expectation.principalId) {
    const principals = Array.isArray(claims.principals) ? claims.principals : [];
    if (!principals.includes(expectation.principalId)) {
      return deny('DENY_PRINCIPAL_MISMATCH', ['PRINCIPAL_NOT_IN_GRANT']);
    }
  }
  if (expectation.sessionId) {
    const slots = Array.isArray(claims.sessionSlots) ? claims.sessionSlots : [];
    if (!slots.some((slot) => slot && slot.sessionId === expectation.sessionId)) {
      return deny('DENY_SESSION_MISMATCH', ['SESSION_NOT_IN_GRANT']);
    }
  }
  if (expectation.worktreePath) {
    const slots = Array.isArray(claims.sessionSlots) ? claims.sessionSlots : [];
    if (!slots.some((slot) => slot && slot.worktreePath === expectation.worktreePath)) {
      return deny('DENY_WORKTREE_MISMATCH', ['WORKTREE_NOT_IN_GRANT']);
    }
  }
  const revoked = deps.revokedJtis instanceof Set ? deps.revokedJtis : new Set();
  if (revoked.has(claims.jti)) return deny('DENY_REVOKED', ['JTI_REVOKED']);
  const consumed = deps.consumedJtis instanceof Set ? deps.consumedJtis : new Set();
  if (consumed.has(claims.jti) && expectation.allowReplay !== true) {
    return deny('DENY_REPLAY', ['JTI_REPLAY']);
  }
  return Object.freeze({
    ok: true,
    allowed: true,
    decision: 'ALLOW',
    reasons: Object.freeze(['S5_MISSION_GRANT_VERIFIED']),
    grant: Object.freeze({ ...claims }),
  });
}

export function loadMissionGrantEnvelope(grantPath = s5RuntimePaths().grantPath) {
  if (isLiveRestrictedSession() && grantPath === s5RuntimePaths().grantPath) {
    return loadSessionGrantEnvelope();
  }
  if (!existsSync(grantPath)) {
    return { ok: false, code: 'AUTHORITY_ENVELOPE_MISSING', envelope: null };
  }
  try {
    return { ok: true, code: 'OK', envelope: JSON.parse(readFileSync(grantPath, 'utf8')) };
  } catch (err) {
    return { ok: false, code: 'AUTHORITY_ENVELOPE_MALFORMED', message: err.message, envelope: null };
  }
}

export function findGrantedSlot(grant, { principalId, sessionId, worktreePath, slot }) {
  const slots = Array.isArray(grant.sessionSlots) ? grant.sessionSlots : [];
  return slots.find((entry) => (
    entry
    && entry.slot === slot
    && entry.principalId === principalId
    && entry.sessionId === sessionId
    && entry.worktreePath === worktreePath
  )) || null;
}

export function grantAllowsTask(grant, taskId, allowlist) {
  const tasks = Array.isArray(grant.tasks) ? grant.tasks : [];
  const task = tasks.find((entry) => entry && entry.taskId === taskId);
  if (!task) return { ok: false, code: 'DENY_TASK_NOT_IN_GRANT' };
  const expected = [...(task.allowlist || [])].sort().join('\n');
  const actual = [...(allowlist || [])].sort().join('\n');
  if (expected !== actual) return { ok: false, code: 'DENY_SCOPE_MISMATCH' };
  const resources = new Set(grant.resourceAllowlist || []);
  for (const item of task.allowlist || []) {
    if (!resources.has(item)) return { ok: false, code: 'DENY_RESOURCE_NOT_IN_GRANT' };
  }
  return { ok: true, code: 'OK', task };
}
