/**
 * S5 OS identity, slot mapping, and runtime paths.
 * Caller-supplied principal strings are never trusted.
 */

import os from 'node:os';
import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { readInstallationBaseline } from './installationBaseline.js';

export const S5_SLOT_COUNT = 5;
export const S5_BRIDGE_SOCKET = '/var/lib/tecp-s5/bridge.sock';
export const S5_IMPLEMENTATION_CLONE = '/home/ubuntu/worktrees/titangold-tecp-s5';
export const S5_OWNER_ACTOR_ID = 'owner-s5';
export const S5_BROKER_SOCKET = '/var/lib/tecp-s5/broker.sock';
export const S5_DATA_DIR = '/var/lib/tecp-s5/task-manager';
export const S5_STATE_DIR = '/var/lib/tecp-s5';
export const S5_CONTROL_DIR = '/var/lib/tecp-s5-control';
export const S5_GRANT_PATH = '/var/lib/tecp-s5/authority/mission-grant.json';
export const S5_TRUST_DIR = '/etc/titangold-s5';
export const S5_TRUST_PUBKEY = '/etc/titangold-s5/owner-ed25519.pub.pem';
export const S5_TRUST_KID = '/etc/titangold-s5/kid.txt';
export const S5_PRINCIPALS_PATH = '/etc/titangold-s5/principals.json';
export const S5_INSTALLED_SNAPSHOT_ROOT = '/usr/local/lib/tecp-s5/srcroot';
export const S5_WRAPPER_PATH = '/usr/local/sbin/tecp-s5-exec';
export const S5_CONTAIN_PATH = '/usr/local/sbin/tecp-s5-contain';
export const S5_CREDENTIAL_PATH = '/etc/titangold-s5/cursor-api.key';
export const S5_SESSION_META_DIR = '/usr/local/lib/tecp-s5/session-meta';
export const S5_NODE_BIN = '/usr/local/lib/tecp-s5/node/bin/node';
export const S5_PREFLIGHT_MODE_PATH = '/var/lib/tecp-s5/authority/preflight-mode.json';
export const S5_RULE01_PATH = '/home/ubuntu/worktrees/titangold-tecp-s5/.cursor/rules/titangold-core-engineering-rules.mdc';
export const S5_RULE02_PATH = '/home/ubuntu/worktrees/titangold-tecp-s5/.cursor/rules/titangold-current-active-work.mdc';
export const S5_CONTROL_CENTER_ENDPOINT_PATH = '/etc/titangold-s5/control-center-endpoint';
export const S5_SESSION_INSTRUCTION_DIR = '/var/lib/tecp-s5-control/session-instructions';

export const S5_SLOT_BINDINGS = Object.freeze([
  Object.freeze({ slot: 1, principalId: 'tecp-s5-1', sessionId: 's5-session-1', worktreePath: '/home/ubuntu/worktrees/titangold-tecp-s5-w1' }),
  Object.freeze({ slot: 2, principalId: 'tecp-s5-2', sessionId: 's5-session-2', worktreePath: '/home/ubuntu/worktrees/titangold-tecp-s5-w2' }),
  Object.freeze({ slot: 3, principalId: 'tecp-s5-3', sessionId: 's5-session-3', worktreePath: '/home/ubuntu/worktrees/titangold-tecp-s5-w3' }),
  Object.freeze({ slot: 4, principalId: 'tecp-s5-4', sessionId: 's5-session-4', worktreePath: '/home/ubuntu/worktrees/titangold-tecp-s5-w4' }),
  Object.freeze({ slot: 5, principalId: 'tecp-s5-5', sessionId: 's5-session-5', worktreePath: '/home/ubuntu/worktrees/titangold-tecp-s5-w5' }),
]);

const LIVE_FORBIDDEN_PREFIXES = Object.freeze([
  '/var/lib/tecp-s3',
  '/var/lib/tecp-s3-control',
  '/var/lib/tecp-s4',
  '/var/lib/tecp-s4-control',
  '/var/lib/tecp-s5',
  '/var/lib/tecp-s5-control',
  '/etc/titangold-s3',
  '/etc/titangold-s5',
  '/usr/local/lib/tecp-s3',
  '/usr/local/lib/tecp-s5',
  '/usr/local/sbin/tecp-s3-exec',
  '/usr/local/sbin/tecp-s5-exec',
  '/home/ubuntu/webapp/TitanGold',
  '/home/ubuntu/worktrees/titangold-tecp-s3',
  '/home/ubuntu/worktrees/titangold-tecp-s5',

  '/etc/titangold-s4',
  '/usr/local/lib/tecp-s4',
  '/usr/local/sbin/tecp-s4-exec',
  '/home/ubuntu/worktrees/titangold-tecp-s4',
]);

function isolatedRoot() {
  if (process.env.TECP_S5_ISOLATED_TEST !== '1') return null;
  const root = process.env.TECP_S5_TEST_ROOT;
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

function liveBaselineSha() {
  const loaded = readInstallationBaseline({ isolated: false });
  return loaded.ok ? loaded.sourceCommitSha : null;
}

function isolatedBaselineSha(root) {
  const loaded = readInstallationBaseline({
    isolated: true,
    controlDir: path.join(root, 'control'),
  });
  if (loaded.ok) return loaded.sourceCommitSha;
  // Protected isolated fixtures remain compatible only under /tmp isolated tests.
  return process.env.TECP_S5_TEST_BASELINE_SHA || null;
}

function resolveAuthorizedNodeBin({ isolated }) {
  if (isolated) {
    const configured = process.env.TECP_S5_NODE;
    const candidate = typeof configured === 'string' && configured.length > 0
      ? configured
      : process.execPath;
    const resolved = path.resolve(candidate);
    if (!existsSync(resolved)) {
      throw new Error('S5_NODE_BIN_MISSING');
    }
    return resolved;
  }
  if (!existsSync(S5_NODE_BIN)) {
    throw new Error('S5_NODE_BIN_MISSING');
  }
  return S5_NODE_BIN;
}

function liveBasePaths() {
  return {
    isolated: false,
    implementationClone: S5_IMPLEMENTATION_CLONE,
    baselineSha: liveBaselineSha(),
    dataDir: S5_DATA_DIR,
    stateDir: S5_STATE_DIR,
    controlDir: S5_CONTROL_DIR,
    grantPath: S5_GRANT_PATH,
    consumedLog: path.join(S5_CONTROL_DIR, 'consumed.jti.log'),
    revokedLog: path.join(S5_CONTROL_DIR, 'revoked.jti.log'),
    frozenManifestPath: path.join(S5_CONTROL_DIR, 'frozen-prestart-manifest.json'),
    snapshotRoot: S5_INSTALLED_SNAPSHOT_ROOT,
    wrapperPath: S5_WRAPPER_PATH,
    containPath: S5_CONTAIN_PATH,
    principalsPath: S5_PRINCIPALS_PATH,
    trustPub: S5_TRUST_PUBKEY,
    trustKid: S5_TRUST_KID,
    credentialPath: S5_CREDENTIAL_PATH,
    socketPath: S5_BROKER_SOCKET,
    bridgeSocketPath: S5_BRIDGE_SOCKET,
    heartbeatDir: path.join(S5_STATE_DIR, 'heartbeats'),
    bindingDir: path.join(S5_CONTROL_DIR, 'session-bindings'),
    reservationDir: path.join(S5_CONTROL_DIR, 'provider-reservations'),
    retiredBindingDir: path.join(S5_CONTROL_DIR, 'retired-bindings'),
    groupDir: path.join(S5_CONTROL_DIR, 'groups'),
    brokerLockPath: path.join(S5_CONTROL_DIR, 'broker.lock'),
    brokerDiagnosticsPath: path.join(S5_CONTROL_DIR, 'broker-diagnostics.jsonl'),
    containmentDir: path.join(S5_STATE_DIR, 'containment'),
    evidenceDir: path.join(S5_DATA_DIR, 'evidence'),
    decisionsLog: path.join(S5_CONTROL_DIR, 'authorization-decisions.jsonl'),
    rule01Path: S5_RULE01_PATH,
    rule02Path: S5_RULE02_PATH,
    sessionMetaDir: S5_SESSION_META_DIR,
    sessionPrincipalsPath: path.join(S5_SESSION_META_DIR, 'principals.json'),
    sessionTrustPub: path.join(S5_SESSION_META_DIR, 'owner-ed25519.pub.pem'),
    sessionTrustKid: path.join(S5_SESSION_META_DIR, 'kid.txt'),
    nodeBin: resolveAuthorizedNodeBin({ isolated: false }),
    preflightModePath: S5_PREFLIGHT_MODE_PATH,
    controlCenterEndpointPath: S5_CONTROL_CENTER_ENDPOINT_PATH,
    sessionInstructionDir: S5_SESSION_INSTRUCTION_DIR,
    slots: S5_SLOT_BINDINGS,
  };
}

function applyRootPreflightOverlay(base) {
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  if (uid !== 0 || !existsSync(S5_PREFLIGHT_MODE_PATH)) return base;
  try {
    const overlay = JSON.parse(readFileSync(S5_PREFLIGHT_MODE_PATH, 'utf8'));
    if (!overlay || overlay.kind !== 'TECP_S5_NONOPERATIONAL_PREFLIGHT') return base;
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
      sessionInstructionDir: overlay.sessionInstructionDir || base.sessionInstructionDir,
      controlCenterEndpointPath: overlay.controlCenterEndpointPath || base.controlCenterEndpointPath,
      nodeBin: overlay.nodeBin || base.nodeBin,
      decisionsLog: overlay.decisionsLog || base.decisionsLog,
      heartbeatDir: overlay.heartbeatDir || base.heartbeatDir,
      slots: Array.isArray(overlay.slots) && overlay.slots.length === 5 ? overlay.slots : base.slots,
      preflight: true,
    };
  } catch {
    return base;
  }
}

export function s5RuntimePaths() {
  const root = isolatedRoot();
  if (!root) {
    const live = applyRootPreflightOverlay(liveBasePaths());
    if (typeof live.nodeBin !== 'string' || !path.isAbsolute(live.nodeBin) || !existsSync(live.nodeBin)) {
      throw new Error('S5_NODE_BIN_MISSING');
    }
    return Object.freeze(live);
  }
  const slots = S5_SLOT_BINDINGS.map((slot) => Object.freeze({
    ...slot,
    worktreePath: path.join(root, `w${slot.slot}`),
  }));
  return Object.freeze({
    isolated: true,
    implementationClone: path.join(root, 'impl'),
    baselineSha: isolatedBaselineSha(root),
    dataDir: path.join(root, 'task-manager'),
    stateDir: root,
    controlDir: path.join(root, 'control'),
    grantPath: path.join(root, 'authority', 'mission-grant.json'),
    consumedLog: path.join(root, 'control', 'consumed.jti.log'),
    revokedLog: path.join(root, 'control', 'revoked.jti.log'),
    frozenManifestPath: path.join(root, 'control', 'frozen-prestart-manifest.json'),
    snapshotRoot: path.join(root, 'snapshot'),
    wrapperPath: path.join(root, 'wrapper', 'tecp-s5-exec'),
    containPath: path.join(root, 'wrapper', 'tecp-s5-contain'),
    principalsPath: path.join(root, 'control', 'principals.json'),
    trustPub: path.join(root, 'control', 'test-owner.pub.pem'),
    trustKid: path.join(root, 'control', 'test-kid.txt'),
    credentialPath: path.join(root, 'control', 'cursor-api.key'),
    socketPath: path.join(root, 'broker.sock'),
    bridgeSocketPath: path.join(root, 'bridge.sock'),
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
    nodeBin: resolveAuthorizedNodeBin({ isolated: true }),
    preflightModePath: path.join(root, 'authority', 'preflight-mode.json'),
    controlCenterEndpointPath: path.join(root, 'control', 'control-center-endpoint'),
    sessionInstructionDir: path.join(root, 'control', 'session-instructions'),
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

export function loadPrincipalRegistry(paths = s5RuntimePaths()) {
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

export function resolvePeerPrincipal(peerUid, paths = s5RuntimePaths()) {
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

export function slotById(slot, paths = s5RuntimePaths()) {
  return paths.slots.find((entry) => entry.slot === slot) || null;
}
