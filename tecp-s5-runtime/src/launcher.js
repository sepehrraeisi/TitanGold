/**
 * Real Cursor SDK launcher.
 * Pre-operational preparation only. Governed launch requires an installed
 * Owner-signed Mission Grant and is forbidden until that grant exists.
 *
 * Live restricted sessions receive nonsecret verification metadata and the
 * credential exclusively through wrapper-inherited file descriptors. They must
 * not read /etc/titangold-s5 or the privileged grant directory.
 */

import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { canonicalFrozenManifest } from './frozenManifest.js';
import { loadMissionGrantEnvelope, verifyS5MissionGrant } from './missionGrant.js';
import { loadConsumedJtis, loadRevokedJtis } from './jtiLog.js';
import { readActualOsPrincipal, s5RuntimePaths } from './osPrincipal.js';
import {
  closeInheritedSessionFds,
  isLiveRestrictedSession,
  loadSessionFrozenManifest,
  loadSessionGrantEnvelope,
  loadSessionPrincipalRegistry,
  readSessionCredential,
  S5_SESSION_FD_ENV,
  fdNumber,
} from './sessionAuthority.js';
import { brokerRequest } from './brokerClient.js';
import { coordinatorHandle } from './coordinator.js';
import {
  grantMissionMode,
  S5_COMPATIBILITY_MODE,
  verifyCompatibilityGrantBinding,
} from './providerReservation.js';
import { loadPrincipalRegistry } from './osPrincipal.js';

function requireLiveSessionFds() {
  if (!isLiveRestrictedSession()) return { ok: true, code: 'OK' };
  for (const [key, envName] of Object.entries(S5_SESSION_FD_ENV)) {
    if (key === 'instruction') continue;
    if (fdNumber(envName) === null) {
      return { ok: false, code: 'DENY_INHERITED_FD_MISSING', envName };
    }
  }
  return { ok: true, code: 'OK' };
}

export function credentialStatus() {
  const paths = s5RuntimePaths();
  const fd = fdNumber(S5_SESSION_FD_ENV.credential);
  const live = isLiveRestrictedSession();
  return {
    present: live ? fd !== null : (existsSync(paths.credentialPath) || fd !== null),
    path: live ? null : paths.credentialPath,
    viaInheritedFd: fd !== null,
    sdkPackage: '@cursor/sdk',
    sdkVersion: '1.7.0',
    launchApi: 'Agent.create({ local: { cwd, sandboxOptions } })',
  };
}

function readApiKey(paths) {
  if (isLiveRestrictedSession()) {
    const loaded = readSessionCredential();
    if (!loaded.ok) return null;
    return loaded.apiKey;
  }
  const fd = fdNumber(S5_SESSION_FD_ENV.credential);
  if (fd !== null) {
    const loaded = readSessionCredential();
    if (loaded.ok) return loaded.apiKey;
  }
  if (!paths.isolated) return null;
  if (!existsSync(paths.credentialPath)) return null;
  return readFileSync(paths.credentialPath, 'utf8').trim();
}

export function buildAgentCreateArgs({ apiKey, cwd }) {
  return {
    apiKey,
    model: { id: 'composer-2.5' },
    local: {
      cwd,
      settingSources: [],
      // SDK 1.7.0 local sandboxing requires Landlock V3 or a root-owned bwrap
      // helper. This host has neither, so the accepted outer wrapper isolation
      // is the execution boundary. Do not request the unsupported SDK sandbox.
      sandboxOptions: { enabled: false },
    },
  };
}

export function validateAgentCreateArgs(args, bound) {
  if (!args || typeof args !== 'object') return { ok: false, code: 'SDK_ARGS_MISSING' };
  if (typeof args.apiKey !== 'string' || args.apiKey.length < 8) {
    return { ok: false, code: 'SDK_ARGS_CREDENTIAL_INVALID' };
  }
  if (!args.model || args.model.id !== 'composer-2.5') {
    return { ok: false, code: 'SDK_ARGS_MODEL_INVALID' };
  }
  if (!args.local || args.local.cwd !== bound.worktreePath) {
    return { ok: false, code: 'SDK_ARGS_CWD_MISMATCH' };
  }
  if (!Array.isArray(args.local.settingSources) || args.local.settingSources.length !== 0) {
    return { ok: false, code: 'SDK_ARGS_SETTING_SOURCES_INVALID' };
  }
  if (!args.local.sandboxOptions || args.local.sandboxOptions.enabled !== false) {
    return { ok: false, code: 'SDK_ARGS_SANDBOX_UNSUPPORTED_ON_HOST' };
  }
  return { ok: true, code: 'OK' };
}

function resolveBoundSlot(slot, paths) {
  const compiled = paths.slots.find((entry) => entry.slot === slot);
  if (!compiled) return { ok: false, code: 'UNKNOWN_SLOT' };
  const actual = readActualOsPrincipal();
  if (paths.isolated) {
    return { ok: true, bound: compiled, actual };
  }
  if (isLiveRestrictedSession()) {
    const registry = loadSessionPrincipalRegistry();
    if (!registry.ok) return registry;
    const match = (registry.principals.slots || []).find((entry) => entry.slot === slot);
    if (!match) return { ok: false, code: 'DENY_LAUNCHER_NOT_IN_RESTRICTED_PRINCIPAL' };
    if (
      actual.principalUid !== match.principalUid
      || actual.principalId !== match.principalId
      || actual.principalId !== compiled.principalId
      || actual.cwd !== match.worktreePath
      || match.sessionId !== compiled.sessionId
    ) {
      return { ok: false, code: 'DENY_LAUNCHER_NOT_IN_RESTRICTED_PRINCIPAL' };
    }
    return { ok: true, bound: { ...compiled, worktreePath: match.worktreePath }, actual, registrySlot: match };
  }
  return { ok: false, code: 'DENY_LAUNCHER_NOT_IN_RESTRICTED_PRINCIPAL' };
}

async function prepareLaunch({ slot }) {
  const paths = s5RuntimePaths();
  const fdCheck = requireLiveSessionFds();
  if (!fdCheck.ok) return fdCheck;
  const resolved = resolveBoundSlot(slot, paths);
  if (!resolved.ok) return resolved;
  const bound = resolved.bound;
  const loaded = fdNumber(S5_SESSION_FD_ENV.grant) !== null
    ? loadSessionGrantEnvelope()
    : loadMissionGrantEnvelope();
  if (!loaded.ok) return loaded;
  let consumedJtis;
  let revokedJtis;
  try {
    consumedJtis = loadConsumedJtis();
    revokedJtis = loadRevokedJtis();
  } catch (err) {
    return { ok: false, code: err.code || 'JTI_LOG_UNREADABLE' };
  }
  const verified = verifyS5MissionGrant(loaded.envelope, {
    principalId: bound.principalId,
    sessionId: bound.sessionId,
    worktreePath: bound.worktreePath,
    allowReplay: true,
  }, {
    consumedJtis,
    revokedJtis,
  });
  if (!verified.ok) return verified;
  if (isLiveRestrictedSession()) {
    const frozen = loadSessionFrozenManifest();
    if (!frozen.ok) return frozen;
    const storedHash = createHash('sha256').update(canonicalFrozenManifest(frozen.manifest)).digest('hex');
    if (storedHash !== verified.grant.frozenManifestSha256) {
      return { ok: false, code: 'DENY_FROZEN_MANIFEST_MISMATCH', storedHash, expected: verified.grant.frozenManifestSha256 };
    }
  }
  const apiKey = readApiKey(paths);
  if (!apiKey) return { ok: false, code: 'SDK_CREDENTIAL_MISSING' };
  const args = buildAgentCreateArgs({ apiKey, cwd: bound.worktreePath });
  const argCheck = validateAgentCreateArgs(args, bound);
  if (!argCheck.ok) return argCheck;
  if (isLiveRestrictedSession()) {
    closeInheritedSessionFds();
  }
  const modeCheck = verifyCompatibilityGrantBinding(verified.grant);
  if (!modeCheck.ok) return modeCheck;
  return {
    ok: true,
    code: 'OK',
    paths,
    bound,
    actual: resolved.actual,
    verified,
    args,
  };
}

function sessionPeerUid(bound, paths) {
  if (paths.isolated) {
    const registry = loadPrincipalRegistry(paths);
    const match = registry.ok
      ? (registry.principals.slots || []).find((entry) => entry.slot === bound.slot)
      : null;
    return match ? match.principalUid : null;
  }
  const actual = readActualOsPrincipal();
  return actual.principalUid;
}

async function authorityRequest(request, bound, paths) {
  if (paths.isolated && process.env.TECP_S5_DIRECT_COORDINATOR === '1') {
    return coordinatorHandle(request, {
      uid: sessionPeerUid(bound, paths),
      role: 'SESSION',
      pid: process.pid,
    });
  }
  return brokerRequest(request);
}

function shouldInterceptProvider(paths) {
  if (process.env.TECP_S5_INTERCEPT_PROVIDER !== '1') return false;
  if (paths.isolated) return true;
  return process.env.TECP_S5_PREFLIGHT_INTERCEPT === '1';
}

function interceptWorkRounds() {
  const rounds = Number(process.env.TECP_S5_INTERCEPT_CREATE_WORK_ROUNDS || '0');
  return Number.isInteger(rounds) && rounds > 0 ? rounds : 0;
}

function runInterceptCreateWork(cwd) {
  const rounds = interceptWorkRounds();
  if (rounds < 1) return;
  for (let i = 0; i < rounds; i += 1) {
    createHash('sha256').update(`${cwd}:${i}`).digest('hex');
  }
}

function createInterceptedAgent({ bound, slot }) {
  runInterceptCreateWork(bound.worktreePath);
  const agentId = `intercept-slot-${slot}-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  return {
    agentId,
    close: async () => {},
    send: async () => ({
      wait: async () => ({ status: 'FINISHED', intercepted: true }),
    }),
  };
}

async function authorizeProviderCreation({ bound, paths, verified, taskId, phase }) {
  if (grantMissionMode(verified.grant) === S5_COMPATIBILITY_MODE && bound.slot !== 5) {
    return { ok: false, code: 'DENY_COMPATIBILITY_SLOT' };
  }
  if (!taskId) {
    return { ok: false, code: 'DENY_TASK_NOT_IN_GRANT' };
  }
  const claimable = await authorityRequest({
    op: 'assertTaskClaimable',
    taskId,
    sessionId: bound.sessionId,
  }, bound, paths);
  if (!claimable.ok) return claimable;
  const reserved = await authorityRequest({
    op: 'reserveProviderCreation',
    taskId,
    sessionId: bound.sessionId,
    phase: phase || (grantMissionMode(verified.grant) === S5_COMPATIBILITY_MODE ? S5_COMPATIBILITY_MODE : undefined),
  }, bound, paths);
  if (!reserved.ok) return reserved;
  const started = await authorityRequest({
    op: 'beginProviderCreation',
    taskId,
    sessionId: bound.sessionId,
  }, bound, paths);
  if (!started.ok) return started;
  return started;
}

export async function reachAgentCreateBoundary({
  slot,
  allowOperationalLaunch = false,
} = {}) {
  if (allowOperationalLaunch !== true) {
    return {
      ok: false,
      code: 'DENY_OPERATIONAL_LAUNCH_BEFORE_OWNER_GRANT',
      note: 'Real governed Cursor agents must not start before Owner-signed Mission Grant activation.',
    };
  }
  const prepared = await prepareLaunch({ slot });
  if (!prepared.ok) return prepared;
  const sdk = await import('@cursor/sdk');
  if (!sdk.Agent || typeof sdk.Agent.create !== 'function') {
    return { ok: false, code: 'SDK_AGENT_CREATE_MISSING' };
  }
  return {
    ok: true,
    code: 'AGENT_CREATE_BOUNDARY',
    invokedProvider: false,
    sdkPackage: '@cursor/sdk',
    sdkExport: 'Agent.create',
    sessionId: prepared.bound.sessionId,
    principalId: prepared.bound.principalId,
    worktreePath: prepared.bound.worktreePath,
    uid: prepared.actual.principalUid,
    gid: prepared.actual.gid,
    grantDecision: prepared.verified.decision,
    grantJti: prepared.verified.grant && prepared.verified.grant.jti,
    argsValidated: true,
    credentialDelivered: true,
    args: {
      model: prepared.args.model,
      local: {
        cwd: prepared.args.local.cwd,
        settingSources: prepared.args.local.settingSources,
        sandboxOptions: prepared.args.local.sandboxOptions,
      },
      apiKeyPresent: true,
      apiKeyLength: prepared.args.apiKey.length,
    },
  };
}

export async function launchGovernedLocalAgent({
  slot,
  prompt,
  taskId,
  phase,
  allowOperationalLaunch = false,
} = {}) {
  if (allowOperationalLaunch !== true) {
    return {
      ok: false,
      code: 'DENY_OPERATIONAL_LAUNCH_BEFORE_OWNER_GRANT',
      note: 'Real governed Cursor agents must not start before Owner-signed Mission Grant activation.',
    };
  }
  const prepared = await prepareLaunch({ slot });
  if (!prepared.ok) return prepared;
  const authorized = await authorizeProviderCreation({
    bound: prepared.bound,
    paths: prepared.paths,
    verified: prepared.verified,
    taskId,
    phase,
  });
  if (!authorized.ok) return authorized;
  if (shouldInterceptProvider(prepared.paths)) {
    const agent = createInterceptedAgent({ bound: prepared.bound, slot });
    await authorityRequest({
      op: 'recordProviderCreationOutcome',
      taskId,
      sessionId: prepared.bound.sessionId,
      outcome: 'INTERCEPTED',
      agentId: agent.agentId,
    }, prepared.bound, prepared.paths);
    return {
      ok: true,
      code: 'AGENT_CREATE_BOUNDARY',
      invokedProvider: false,
      intercepted: true,
      agentId: agent.agentId,
      agent,
      sessionId: prepared.bound.sessionId,
      principalId: prepared.bound.principalId,
      worktreePath: prepared.bound.worktreePath,
      grantJti: prepared.verified.grant && prepared.verified.grant.jti,
      reservation: authorized,
    };
  }
  if (prepared.paths.isolated
    && process.env.TECP_S5_ISOLATED_TEST === '1'
    && process.env.TECP_S5_PROVIDER_SUBSTITUTE === '1') {
    const agent = createInterceptedAgent({ bound: prepared.bound, slot });
    await authorityRequest({
      op: 'recordProviderCreationOutcome',
      taskId,
      sessionId: prepared.bound.sessionId,
      outcome: 'CREATED',
      agentId: agent.agentId,
    }, prepared.bound, prepared.paths);
    return {
      ok: true,
      code: 'OK',
      invokedProvider: true,
      intercepted: false,
      substituted: true,
      agentId: agent.agentId,
      sessionId: prepared.bound.sessionId,
      principalId: prepared.bound.principalId,
      worktreePath: prepared.bound.worktreePath,
      grantJti: prepared.verified.grant && prepared.verified.grant.jti,
      taskId: taskId || null,
      slot,
      attempt: authorized.attempt || authorized.reservationAttempt || 1,
      agent,
      prompt: prompt || null,
    };
  }
  try {
    const { Agent } = await import('@cursor/sdk');
    const agent = await Agent.create(prepared.args);
    await authorityRequest({
      op: 'recordProviderCreationOutcome',
      taskId,
      sessionId: prepared.bound.sessionId,
      outcome: 'CREATED',
      agentId: agent.agentId,
    }, prepared.bound, prepared.paths);
    return {
      ok: true,
      code: 'OK',
      invokedProvider: true,
      intercepted: false,
      agentId: agent.agentId,
      sessionId: prepared.bound.sessionId,
      principalId: prepared.bound.principalId,
      worktreePath: prepared.bound.worktreePath,
      grantJti: prepared.verified.grant && prepared.verified.grant.jti,
      taskId: taskId || null,
      slot,
      attempt: authorized.attempt || authorized.reservationAttempt || 1,
      agent,
      prompt: prompt || null,
    };
  } catch (err) {
    await authorityRequest({
      op: 'recordProviderCreationOutcome',
      taskId,
      sessionId: prepared.bound.sessionId,
      outcome: err ? 'FAILED' : 'UNCERTAIN',
    }, prepared.bound, prepared.paths).catch(() => {});
    return {
      ok: false,
      code: 'PROVIDER_CREATION_FAILED',
      message: err && err.message ? err.message : 'UNCERTAIN',
    };
  }
}
