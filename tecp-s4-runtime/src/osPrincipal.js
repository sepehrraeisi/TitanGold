/**
 * S4 OS identity, slot mapping, and runtime paths.
 * Caller-supplied principal strings are never trusted.
 */

import os from 'node:os';
import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';

export const S4_SLOT_COUNT = 5;
export const S4_BASELINE_SHA = '9aa8b2f01cf715cac8de9189c87e98b634a03329';
export const S4_IMPLEMENTATION_CLONE = '/home/ubuntu/worktrees/titangold-tecp-s4';
export const S4_OWNER_ACTOR_ID = 'owner-s4';
export const S4_BROKER_SOCKET = '/var/lib/tecp-s4/broker.sock';
export const S4_DATA_DIR = '/var/lib/tecp-s4/task-manager';
export const S4_STATE_DIR = '/var/lib/tecp-s4';
export const S4_CONTROL_DIR = '/var/lib/tecp-s4-control';
export const S4_GRANT_PATH = '/var/lib/tecp-s4/authority/mission-grant.json';
export const S4_TRUST_DIR = '/etc/titangold-s4';
export const S4_TRUST_PUBKEY = '/etc/titangold-s4/owner-ed25519.pub.pem';
export const S4_TRUST_KID = '/etc/titangold-s4/kid.txt';
export const S4_PRINCIPALS_PATH = '/etc/titangold-s4/principals.json';
export const S4_INSTALLED_SNAPSHOT_ROOT = '/usr/local/lib/tecp-s4/srcroot';
export const S4_WRAPPER_PATH = '/usr/local/sbin/tecp-s4-exec';
export const S4_CONTAIN_PATH = '/usr/local/sbin/tecp-s4-contain';
export const S4_CREDENTIAL_PATH = '/etc/titangold-s4/cursor-api.key';
export const S4_SESSION_META_DIR = '/usr/local/lib/tecp-s4/session-meta';
export const S4_NODE_BIN = '/usr/local/lib/tecp-s4/node/bin/node';
export const S4_PREFLIGHT_MODE_PATH = '/var/lib/tecp-s4/authority/preflight-mode.json';
export const S4_RULE01_PATH = '/home/ubuntu/worktrees/titangold-tecp-s4/.cursor/rules/titangold-core-engineering-rules.mdc';
export const S4_RULE02_PATH = '/home/ubuntu/worktrees/titangold-tecp-s4/.cursor/rules/titangold-current-active-work.mdc';

export const S4_SLOT_BINDINGS = Object.freeze([
  Object.freeze({ slot: 1, principalId: 'tecp-s4-1', sessionId: 's4-session-1', worktreePath: '/home/ubuntu/worktrees/titangold-tecp-s4-w1' }),
  Object.freeze({ slot: 2, principalId: 'tecp-s4-2', sessionId: 's4-session-2', worktreePath: '/home/ubuntu/worktrees/titangold-tecp-s4-w2' }),
  Object.freeze({ slot: 3, principalId: 'tecp-s4-3', sessionId: 's4-session-3', worktreePath: '/home/ubuntu/worktrees/titangold-tecp-s4-w3' }),
  Object.freeze({ slot: 4, principalId: 'tecp-s4-4', sessionId: 's4-session-4', worktreePath: '/home/ubuntu/worktrees/titangold-tecp-s4-w4' }),
  Object.freeze({ slot: 5, principalId: 'tecp-s4-5', sessionId: 's4-session-5', worktreePath: '/home/ubuntu/worktrees/titangold-tecp-s4-w5' }),
]);

const LIVE_FORBIDDEN_PREFIXES = Object.freeze([
  '/var/lib/tecp-s3',
  '/var/lib/tecp-s3-control',
  '/var/lib/tecp-s4',
  '/var/lib/tecp-s4-control',
  '/etc/titangold-s3',
  '/etc/titangold-s4',
  '/usr/local/lib/tecp-s3',
  '/usr/local/lib/tecp-s4',
  '/usr/local/sbin/tecp-s3-exec',
  '/usr/local/sbin/tecp-s4-exec',
  '/home/ubuntu/webapp/TitanGold',
  '/home/ubuntu/worktrees/titangold-tecp-s3',
  '/home/ubuntu/worktrees/titangold-tecp-s4',
]);

function isolatedRoot() {
  if (process.env.TECP_S4_ISOLATED_TEST !== '1') return null;
  const root = process.env.TECP_S4_TEST_ROOT;
  if (typeof root !== 'string' || !path.isAbsolute(root)) {
    throw new Error('ISOLATED_TEST_ROOT_REQUIRED');
  }
  const resolved = path.resolve(root);
  if (!resolved.startsWith('/tmp/') && resolved !== '/tmp') {
    throw new Error('ISOLATED_TEST_ROOT_MUST_BE_UNDER_TMP');
  }
  for (const prefix of LIVE_FORBIDDEN_PREFIXES) {
    if (resolved === prefix || resolved.startsWith(`${prefix}/`)) {
      throw new Error('ISOLATED_TEST_ROOT_MUST_NOT_BE_LIVE_STORE');
    }
  }
  return resolved;
}

function liveBasePaths() {
  return {
    isolated: false,
    implementationClone: S4_IMPLEMENTATION_CLONE,
    baselineSha: S4_BASELINE_SHA,
    dataDir: S4_DATA_DIR,
    stateDir: S4_STATE_DIR,
    controlDir: S4_CONTROL_DIR,
    grantPath: S4_GRANT_PATH,
    consumedLog: path.join(S4_CONTROL_DIR, 'consumed.jti.log'),
    revokedLog: path.join(S4_CONTROL_DIR, 'revoked.jti.log'),
    frozenManifestPath: path.join(S4_CONTROL_DIR, 'frozen-prestart-manifest.json'),
    snapshotRoot: S4_INSTALLED_SNAPSHOT_ROOT,
    wrapperPath: S4_WRAPPER_PATH,
    containPath: S4_CONTAIN_PATH,
    principalsPath: S4_PRINCIPALS_PATH,
    trustPub: S4_TRUST_PUBKEY,
    trustKid: S4_TRUST_KID,
    credentialPath: S4_CREDENTIAL_PATH,
    socketPath: S4_BROKER_SOCKET,
    heartbeatDir: path.join(S4_STATE_DIR, 'heartbeats'),
    bindingDir: path.join(S4_CONTROL_DIR, 'session-bindings'),
    reservationDir: path.join(S4_CONTROL_DIR, 'provider-reservations'),
    retiredBindingDir: path.join(S4_CONTROL_DIR, 'retired-bindings'),
    groupDir: path.join(S4_CONTROL_DIR, 'groups'),
    brokerLockPath: path.join(S4_CONTROL_DIR, 'broker.lock'),
    brokerDiagnosticsPath: path.join(S4_CONTROL_DIR, 'broker-diagnostics.jsonl'),
    containmentDir: path.join(S4_STATE_DIR, 'containment'),
    evidenceDir: path.join(S4_DATA_DIR, 'evidence'),
    decisionsLog: path.join(S4_CONTROL_DIR, 'authorization-decisions.jsonl'),
    rule01Path: S4_RULE01_PATH,
    rule02Path: S4_RULE02_PATH,
    sessionMetaDir: S4_SESSION_META_DIR,
    sessionPrincipalsPath: path.join(S4_SESSION_META_DIR, 'principals.json'),
    sessionTrustPub: path.join(S4_SESSION_META_DIR, 'owner-ed25519.pub.pem'),
    sessionTrustKid: path.join(S4_SESSION_META_DIR, 'kid.txt'),
    nodeBin: S4_NODE_BIN,
    preflightModePath: S4_PREFLIGHT_MODE_PATH,
    slots: S4_SLOT_BINDINGS,
  };
}

function applyRootPreflightOverlay(base) {
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  if (uid !== 0 || !existsSync(S4_PREFLIGHT_MODE_PATH)) return base;
  try {
    const overlay = JSON.parse(readFileSync(S4_PREFLIGHT_MODE_PATH, 'utf8'));
    if (!overlay || overlay.kind !== 'TECP_S4_NONOPERATIONAL_PREFLIGHT') return base;
    return {
      ...base,
      grantPath: overlay.grantPath || base.grantPath,
      trustPub: overlay.trustPub || base.trustPub,
      trustKid: overlay.trustKid || base.trustKid,
      dataDir: overlay.dataDir || base.dataDir,
      evidenceDir: overlay.evidenceDir || (overlay.dataDir ? path.join(overlay.dataDir, 'evidence') : base.evidenceDir),
      bindingDir: overlay.bindingDir || base.bindingDir,
      reservationDir: overlay.reservationDir || base.reservationDir,
      principalsPath: overlay.principalsPath || base.principalsPath,
      sessionPrincipalsPath: overlay.sessionPrincipalsPath || overlay.principalsPath || base.sessionPrincipalsPath,
      retiredBindingDir: overlay.retiredBindingDir || base.retiredBindingDir,
      groupDir: overlay.groupDir || base.groupDir,
      brokerLockPath: overlay.brokerLockPath || base.brokerLockPath,
      brokerDiagnosticsPath: overlay.brokerDiagnosticsPath || base.brokerDiagnosticsPath,
      socketPath: overlay.socketPath || base.socketPath,
      containmentDir: overlay.containmentDir || base.containmentDir,
      consumedLog: overlay.consumedLog || base.consumedLog,
      revokedLog: overlay.revokedLog || base.revokedLog,
      frozenManifestPath: overlay.frozenManifestPath || base.frozenManifestPath,
      decisionsLog: overlay.decisionsLog || base.decisionsLog,
      heartbeatDir: overlay.heartbeatDir || base.heartbeatDir,
      slots: Array.isArray(overlay.slots) && overlay.slots.length === 5 ? overlay.slots : base.slots,
      preflight: true,
    };
  } catch {
    return base;
  }
}

export function s4RuntimePaths() {
  const root = isolatedRoot();
  if (!root) {
    return Object.freeze(applyRootPreflightOverlay(liveBasePaths()));
  }
  const slots = S4_SLOT_BINDINGS.map((slot) => Object.freeze({
    ...slot,
    worktreePath: path.join(root, `w${slot.slot}`),
  }));
  return Object.freeze({
    isolated: true,
    implementationClone: path.join(root, 'impl'),
    baselineSha: process.env.TECP_S4_TEST_BASELINE_SHA || S4_BASELINE_SHA,
    dataDir: path.join(root, 'task-manager'),
    stateDir: root,
    controlDir: path.join(root, 'control'),
    grantPath: path.join(root, 'authority', 'mission-grant.json'),
    consumedLog: path.join(root, 'control', 'consumed.jti.log'),
    revokedLog: path.join(root, 'control', 'revoked.jti.log'),
    frozenManifestPath: path.join(root, 'control', 'frozen-prestart-manifest.json'),
    snapshotRoot: path.join(root, 'snapshot'),
    wrapperPath: path.join(root, 'wrapper', 'tecp-s4-exec'),
    containPath: path.join(root, 'wrapper', 'tecp-s4-contain'),
    principalsPath: path.join(root, 'control', 'principals.json'),
    trustPub: path.join(root, 'control', 'test-owner.pub.pem'),
    trustKid: path.join(root, 'control', 'test-kid.txt'),
    credentialPath: path.join(root, 'control', 'cursor-api.key'),
    socketPath: path.join(root, 'broker.sock'),
    heartbeatDir: path.join(root, 'heartbeats'),
    bindingDir: path.join(root, 'control', 'session-bindings'),
    reservationDir: path.join(root, 'control', 'provider-reservations'),
    retiredBindingDir: path.join(root, 'control', 'retired-bindings'),
    groupDir: path.join(root, 'control', 'groups'),
    brokerLockPath: path.join(root, 'control', 'broker.lock'),
    brokerDiagnosticsPath: path.join(root, 'control', 'broker-diagnostics.jsonl'),
    containmentDir: path.join(root, 'containment'),
    evidenceDir: path.join(root, 'task-manager', 'evidence'),
    decisionsLog: path.join(root, 'control', 'authorization-decisions.jsonl'),
    rule01Path: path.join(root, 'rules', 'rule01.mdc'),
    rule02Path: path.join(root, 'rules', 'rule02.mdc'),
    sessionMetaDir: path.join(root, 'session-meta'),
    sessionPrincipalsPath: path.join(root, 'session-meta', 'principals.json'),
    sessionTrustPub: path.join(root, 'session-meta', 'owner-ed25519.pub.pem'),
    sessionTrustKid: path.join(root, 'session-meta', 'kid.txt'),
    nodeBin: process.env.TECP_S4_NODE || process.execPath,
    preflightModePath: path.join(root, 'authority', 'preflight-mode.json'),
    slots,
  });
}

export function readActualOsPrincipal() {
  const info = os.userInfo();
  return Object.freeze({
    principalId: info.username,
    principalUid: typeof process.getuid === 'function' ? process.getuid() : null,
    gid: typeof process.getgid === 'function' ? process.getgid() : null,
    cwd: process.cwd(),
  });
}

export function loadPrincipalRegistry(paths = s4RuntimePaths()) {
  if (!existsSync(paths.principalsPath)) {
    return { ok: false, code: 'PRINCIPAL_REGISTRY_MISSING', principals: null };
  }
  try {
    const parsed = JSON.parse(readFileSync(paths.principalsPath, 'utf8'));
    return { ok: true, code: 'OK', principals: parsed };
  } catch (err) {
    return { ok: false, code: 'PRINCIPAL_REGISTRY_MALFORMED', message: err.message, principals: null };
  }
}

export function resolvePeerPrincipal(peerUid, paths = s4RuntimePaths()) {
  if (!Number.isInteger(peerUid) || peerUid === 0) {
    return { ok: false, code: 'DENY_ROOT_OR_INVALID_PEER', principal: null };
  }
  const registry = loadPrincipalRegistry(paths);
  if (!registry.ok) return { ...registry, principal: null };
  const slots = Array.isArray(registry.principals.slots) ? registry.principals.slots : [];
  const match = slots.find((slot) => slot.principalUid === peerUid);
  if (!match) {
    return { ok: false, code: 'DENY_UNAUTHORIZED_PRINCIPAL', principal: null, peerUid };
  }
  return {
    ok: true,
    code: 'OK',
    principal: Object.freeze({
      slot: match.slot,
      principalId: match.principalId,
      principalUid: match.principalUid,
      sessionId: match.sessionId,
      worktreePath: match.worktreePath,
    }),
  };
}

export function slotById(slot, paths = s4RuntimePaths()) {
  return paths.slots.find((entry) => entry.slot === slot) || null;
}
