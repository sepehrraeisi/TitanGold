/**
 * Root external bridge broker.
 * PEERCRED identifies the caller. Owner authority is re-verified independently.
 * Credentials are loaded only inside this process and never returned.
 */

import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  openSync,
  closeSync,
  lstatSync,
  chmodSync,
  statSync,
  fsyncSync,
  renameSync,
} from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { s5RuntimePaths } from './osPrincipal.js';
import { requireLiveInstallationBaseline } from './installationBaseline.js';
import { archiveEvidenceCustody } from './evidenceCustody.js';
import { launchAuthorizedSlotSession } from './slotSessionLauncher.js';
import { hashFrozenManifest, verifyFrozenPrestartManifest } from './frozenManifest.js';
import { verifyS5MissionGrant } from './missionGrant.js';
import { loadJtiSetsOrDeny } from './jtiLog.js';
import {
  recordIntent,
  markAttempted,
  markSucceeded,
  markUnknown,
  listMutations,
} from '../../tecp-task-manager/src/outboundMutation.js';

export const LIVE_PROVISIONING_UIDS = Object.freeze([0, 1000]);
export const BRIDGE_MAX_REQUEST_BYTES = 64 * 1024;
const SECRET_KEYS = /token|api[_-]?key|private[_-]?key|authorization|bearer|credential/i;
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/i,
  /ghp_[A-Za-z0-9]{20,}/,
  /lin_api_[A-Za-z0-9]+/,
  /gho_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]+/,
  /(api[_-]?key|authorization|bearer)\s*[:=]\s*\S+/i,
];
const TERMINAL_OWNER_RESULT_STATUSES = new Set([
  'OWNER_ACCEPTED',
  'OWNER_REJECTED',
]);
const RECOVERY_ARCHIVE_STATUSES = new Set([
  'PENDING',
  'CLAIMED',
  'PREPARED',
  'RUNNING',
  'UNCERTAIN_RUNNING',
  'RECOVERY_REQUIRED',
  'FAILED',
  'LOCAL_UNPUBLISHED_VERIFIED',
]);
const LIVE_GITHUB_API_BASE = 'https://api.github.com';
const LIVE_LINEAR_API_BASE = 'https://api.linear.app';

function deny(code, extra = {}) {
  return sanitize({ ok: false, code, ...extra });
}

function publicUnsafe(text) {
  if (SECRET_KEYS.test(text) && /ghp_|lin_api_|gho_|github_pat_|BEGIN /.test(text)) return true;
  return SECRET_PATTERNS.some((pattern) => pattern.test(text));
}

function sanitize(value) {
  const text = JSON.stringify(value ?? {});
  if (publicUnsafe(text) || /"confidentialityClass":"CONFIDENTIAL"/.test(text)) {
    return { ok: false, code: 'SANITIZED_RESPONSE_BLOCKED' };
  }
  return value;
}

function isolatedTestBoundary(env = process.env) {
  return env.TECP_S5_ISOLATED_TEST === '1'
    && String(env.TECP_S5_TEST_ROOT || '').startsWith('/tmp');
}

function isolatedApiOverride(raw) {
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, code: 'API_BASE_OVERRIDE_INVALID' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, code: 'API_BASE_OVERRIDE_INVALID' };
  }
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    return { ok: false, code: 'API_BASE_OVERRIDE_FORBIDDEN' };
  }
  return { ok: true, origin: parsed.origin };
}

function resolveApiBase(kind, env = process.env) {
  const override = kind === 'github'
    ? env.TECP_S5_GITHUB_API_BASE
    : env.TECP_S5_LINEAR_API_BASE;
  if (override) {
    if (!isolatedTestBoundary(env)) {
      return { ok: false, code: 'API_BASE_OVERRIDE_FORBIDDEN' };
    }
    return isolatedApiOverride(override);
  }
  return {
    ok: true,
    origin: kind === 'github' ? LIVE_GITHUB_API_BASE : LIVE_LINEAR_API_BASE,
  };
}

function replayPath(paths) {
  return path.join(paths.controlDir, 'bridge-replay.jsonl');
}

function replayReservationPath(paths, requestId) {
  return path.join(paths.controlDir, 'bridge-replay', `${requestId}.json`);
}

function fsyncDirectory(dirPath) {
  const dirFd = openSync(dirPath, 'r');
  try {
    fsyncSync(dirFd);
  } finally {
    closeSync(dirFd);
  }
}

function durableWriteJson(filePath, value, { exclusive = false, mode = 0o600 } = {}) {
  const dirPath = path.dirname(filePath);
  mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  const contents = `${JSON.stringify(value, null, 2)}\n`;
  if (exclusive) {
    const fd = openSync(filePath, 'wx', mode);
    try {
      writeFileSync(fd, contents);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    fsyncDirectory(dirPath);
    return;
  }
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const fd = openSync(tmpPath, 'w', mode);
  try {
    writeFileSync(fd, contents);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmpPath, filePath);
  fsyncDirectory(dirPath);
}

function protectControlFile(filePath, isolated) {
  try {
    chmodSync(filePath, 0o600);
    if (!isolated && typeof process.getuid === 'function' && process.getuid() === 0) {
      // root-owned replay records stay inaccessible to unprivileged callers
    }
  } catch {
    // custody chmod is best-effort after exclusive create
  }
}

function reserveReplay(paths, requestId) {
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(requestId)) {
    return { ok: false, code: 'BRIDGE_REQUEST_SCHEMA_INVALID' };
  }
  mkdirSync(path.dirname(replayReservationPath(paths, requestId)), { recursive: true, mode: 0o700 });
  try {
    const fd = openSync(replayReservationPath(paths, requestId), 'wx', 0o600);
    writeFileSync(fd, `${JSON.stringify({ requestId, atMs: Date.now() })}\n`);
    closeSync(fd);
    protectControlFile(replayReservationPath(paths, requestId), paths.isolated);
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      return { ok: false, code: 'BRIDGE_REPLAY_REJECTED' };
    }
    throw err;
  }
  mkdirSync(paths.controlDir, { recursive: true, mode: 0o700 });
  appendFileSync(replayPath(paths), `${JSON.stringify({ requestId, atMs: Date.now() })}\n`);
  protectControlFile(replayPath(paths), paths.isolated);
  return { ok: true };
}

function allowedProvisioningUid(peerUid, paths) {
  if (LIVE_PROVISIONING_UIDS.includes(peerUid)) return true;
  if (paths.isolated && Number.isInteger(peerUid) && peerUid === process.getuid()) return true;
  return false;
}

function slotPrincipalUids(paths) {
  try {
    const registry = JSON.parse(readFileSync(paths.principalsPath, 'utf8'));
    return new Set((registry.slots || []).map((slot) => slot.principalUid));
  } catch {
    return new Set();
  }
}

function credentialPath(paths, name) {
  if (paths.isolated) return path.join(paths.controlDir, name);
  if (name === 'github-issues.token') return '/etc/titangold-s5/github-issues.token';
  if (name === 'linear-api.key') return '/etc/titangold-s5/linear-api.key';
  return null;
}

function readRootCredential(filePath, isolated) {
  if (!filePath) return { ok: false, code: 'CREDENTIAL_CUSTODY_ABSENT' };
  let link;
  try {
    link = lstatSync(filePath);
  } catch {
    return { ok: false, code: 'CREDENTIAL_CUSTODY_ABSENT' };
  }
  if (link.isSymbolicLink()) return { ok: false, code: 'CREDENTIAL_SYMLINK_FORBIDDEN' };
  if (!link.isFile()) return { ok: false, code: 'CREDENTIAL_NOT_REGULAR_FILE' };
  if (!isolated) {
    if (typeof process.getuid === 'function' && process.getuid() !== 0) {
      return { ok: false, code: 'CREDENTIAL_READ_REQUIRES_ROOT_BRIDGE' };
    }
    const st = statSync(filePath);
    if (st.uid !== 0) return { ok: false, code: 'CREDENTIAL_NOT_ROOT_OWNED' };
    if ((st.mode & 0o077) !== 0) return { ok: false, code: 'CREDENTIAL_MODE_INVALID' };
  }
  return { ok: true, value: readFileSync(filePath, 'utf8').trim() };
}

async function githubFetch(paths, pathname, { method = 'GET', body = null } = {}) {
  const base = resolveApiBase('github');
  if (!base.ok) return base;
  const cred = readRootCredential(credentialPath(paths, 'github-issues.token'), paths.isolated);
  if (!cred.ok) return cred;
  let res;
  try {
    res = await fetch(`${base.origin}${pathname}`, {
      method,
      redirect: 'error',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${cred.value}`,
        'Content-Type': 'application/json',
        'User-Agent': 'tecp-s5-bridge',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    return { ok: false, code: err && err.message && String(err.message).includes('redirect')
      ? 'API_REDIRECT_REJECTED'
      : 'GITHUB_FETCH_FAILED' };
  }
  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { raw: text }; }
  return { ok: res.ok, status: res.status, body: parsed };
}

async function linearFetch(paths, query, variables) {
  const base = resolveApiBase('linear');
  if (!base.ok) return base;
  const cred = readRootCredential(credentialPath(paths, 'linear-api.key'), paths.isolated);
  if (!cred.ok) return cred;
  let res;
  try {
    res = await fetch(`${base.origin}/graphql`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Authorization: cred.value,
      },
      body: JSON.stringify({ query, variables }),
    });
  } catch (err) {
    return { ok: false, code: err && err.message && String(err.message).includes('redirect')
      ? 'API_REDIRECT_REJECTED'
      : 'LINEAR_FETCH_FAILED' };
  }
  const parsed = await res.json();
  return { ok: res.ok && !parsed.errors, status: res.status, body: parsed };
}

function trustedLinearBinding(paths) {
  const filePath = paths.isolated
    ? path.join(paths.controlDir, 'linear-binding.json')
    : '/etc/titangold-s5/linear-binding.json';
  if (existsSync(filePath)) {
    const parsed = loadJson(filePath, null);
    if (parsed && parsed.teamId && parsed.projectId) {
      return { ok: true, teamId: String(parsed.teamId), projectId: String(parsed.projectId) };
    }
    return { ok: false, code: 'LINEAR_TEAM_PROJECT_BINDING_REQUIRED' };
  }
  if (paths.isolated) {
    const teamId = process.env.TECP_LINEAR_TEAM_ID || '';
    const projectId = process.env.TECP_LINEAR_PROJECT_ID || '';
    if (teamId && projectId) return { ok: true, teamId, projectId };
  }
  return { ok: false, code: 'LINEAR_TEAM_PROJECT_BINDING_REQUIRED' };
}

function decisionLogCustodyOk(paths) {
  if (!existsSync(paths.decisionsLog)) return true;
  let link;
  try {
    link = lstatSync(paths.decisionsLog);
  } catch {
    return false;
  }
  if (link.isSymbolicLink() || !link.isFile()) return false;
  const st = statSync(paths.decisionsLog);
  if ((st.mode & 0o077) !== 0) return false;
  if (!paths.isolated && st.uid !== 0) return false;
  return true;
}

function resolveTrustedOwnerUserId(paths) {
  if (paths.isolated) {
    const fromEnv = String(process.env.TECP_OWNER_USER_ID || '').trim();
    if (fromEnv) return { ok: true, ownerUserId: fromEnv };
    const isolatedFile = path.join(paths.controlDir, 'owner-user-id');
    if (existsSync(isolatedFile)) {
      const value = readFileSync(isolatedFile, 'utf8').trim();
      if (value) return { ok: true, ownerUserId: value };
    }
    return deny('OWNER_IDENTITY_UNRESOLVED');
  }
  const filePath = '/etc/titangold-s5/owner-user-id';
  let link;
  try {
    link = lstatSync(filePath);
  } catch {
    return deny('OWNER_IDENTITY_UNRESOLVED');
  }
  if (link.isSymbolicLink() || !link.isFile()) return deny('OWNER_IDENTITY_UNRESOLVED');
  const st = statSync(filePath);
  if (st.uid !== 0 || (st.mode & 0o022) !== 0) return deny('OWNER_IDENTITY_UNRESOLVED');
  const value = readFileSync(filePath, 'utf8').trim();
  if (!value) return deny('OWNER_IDENTITY_UNRESOLVED');
  return { ok: true, ownerUserId: value };
}

function resolveOwnerSessionVerifyUrl(env = process.env, paths = s5RuntimePaths()) {
  const override = env.TECP_S5_OWNER_SESSION_VERIFY_URL;
  if (override) {
    if (!isolatedTestBoundary(env)) {
      return { ok: false, code: 'OWNER_SESSION_VERIFY_OVERRIDE_FORBIDDEN' };
    }
    let parsed;
    try {
      parsed = new URL(override);
    } catch {
      return { ok: false, code: 'OWNER_SESSION_VERIFY_URL_INVALID' };
    }
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      return { ok: false, code: 'OWNER_SESSION_VERIFY_OVERRIDE_FORBIDDEN' };
    }
    return { ok: true, url: parsed.toString() };
  }
  const filePath = paths.controlCenterEndpointPath;
  try {
    const link = lstatSync(filePath);
    if (link.isSymbolicLink() || !link.isFile()) {
      return { ok: false, code: 'CONTROL_CENTER_ENDPOINT_INVALID' };
    }
    const st = statSync(filePath);
    if (!paths.isolated && (st.uid !== 0 || (st.mode & 0o022) !== 0)) {
      return { ok: false, code: 'CONTROL_CENTER_ENDPOINT_CUSTODY_INVALID' };
    }
    const url = readFileSync(filePath, 'utf8').trim();
    const parsed = new URL(url);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      return { ok: false, code: 'CONTROL_CENTER_ENDPOINT_INVALID' };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, code: 'CONTROL_CENTER_ENDPOINT_MISSING' };
  }
}

async function verifyOwnerSessionProof(paths, request) {
  const token = request && request.sessionToken;
  if (typeof token !== 'string' || !token.trim()) {
    return deny('OWNER_SESSION_PROOF_REQUIRED');
  }
  const target = resolveOwnerSessionVerifyUrl(process.env, paths);
  if (!target.ok) return deny(target.code);
  let res;
  try {
    res = await fetch(target.url, {
      method: 'GET',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${token.trim()}`,
        Accept: 'application/json',
      },
    });
  } catch {
    return deny('OWNER_SESSION_PROOF_UNAVAILABLE');
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    return deny('OWNER_SESSION_PROOF_INVALID');
  }
  if (!res.ok || !body || body.ok !== true || body.sessionValid !== true) {
    return deny('OWNER_SESSION_PROOF_INVALID');
  }
  const trusted = resolveTrustedOwnerUserId(paths);
  if (!trusted.ok) return trusted;
  if (String(body.ownerUserId) !== String(trusted.ownerUserId)) {
    return deny('OWNER_IDENTITY_MISMATCH');
  }
  if (!body.role || body.role !== 'admin') {
    return deny('ADMIN_ROLE_ALONE_INSUFFICIENT');
  }
  return { ok: true, ownerUserId: trusted.ownerUserId };
}

function requireAuthenticatedOwnerIdentity(paths, request) {
  const decision = request && request.ownerDecision;
  if (!decision || decision.ok !== true || decision.authorityClass !== 'AUTHENTICATED_OWNER_DECISION') {
    return deny('AUTHENTICATED_OWNER_DECISION_REQUIRED');
  }
  if (!decision.ownerUserId) return deny('OWNER_IDENTITY_UNRESOLVED');
  const trusted = resolveTrustedOwnerUserId(paths);
  if (!trusted.ok) return trusted;
  if (String(decision.ownerUserId) !== String(trusted.ownerUserId)) {
    return deny('OWNER_IDENTITY_MISMATCH');
  }
  return { ok: true, ownerUserId: trusted.ownerUserId };
}

function requireAuthenticatedOwnerDecision(paths, request) {
  const decision = request && request.ownerDecision;
  if (!decision || decision.ok !== true || decision.authorityClass !== 'AUTHENTICATED_OWNER_DECISION') {
    return deny('AUTHENTICATED_OWNER_DECISION_REQUIRED');
  }
  if (!decision.decisionId || decision.decisionId !== request.ownerDecisionId) {
    return deny('OWNER_DECISION_MISMATCH');
  }
  if (!decision.ownerUserId) return deny('OWNER_IDENTITY_UNRESOLVED');
  const trusted = resolveTrustedOwnerUserId(paths);
  if (!trusted.ok) return trusted;
  if (String(decision.ownerUserId) !== String(trusted.ownerUserId)) {
    return deny('OWNER_IDENTITY_MISMATCH');
  }
  const action = String(decision.action || '');
  if (action && action !== 'AUTHORIZE' && action !== 'AUTHORIZE_EXECUTION') {
    return deny('OWNER_DECISION_ACTION_MISMATCH');
  }
  return { ok: true, ownerUserId: trusted.ownerUserId };
}

function inspectOwnerDecisionLog(paths, decisionId, taskId) {
  if (!decisionId || !existsSync(paths.decisionsLog)) return 'ABSENT';
  if (!decisionLogCustodyOk(paths)) return 'REJECTED';
  const lines = readFileSync(paths.decisionsLog, 'utf8').split('\n').filter(Boolean);
  let authorized = false;
  for (const line of lines) {
    try {
      const row = JSON.parse(line);
      if (row.decisionId !== decisionId) continue;
      if (row.taskId && taskId && row.taskId !== taskId) continue;
      if (row.ok === false || row.authorized === false || row.action === 'REJECT') {
        return 'REJECTED';
      }
      if (row.recordedBy !== 'ROOT_BRIDGE') continue;
      if (row.ok === true && row.authorized === true && (!taskId || row.taskId === taskId)) {
        authorized = true;
      }
    } catch {
      return 'REJECTED';
    }
  }
  return authorized ? 'AUTHORIZED' : 'ABSENT';
}

function recordVerifiedOwnerDecision(paths, decisionId, taskId) {
  mkdirSync(path.dirname(paths.decisionsLog), { recursive: true, mode: 0o700 });
  appendFileSync(paths.decisionsLog, `${JSON.stringify({
    ok: true,
    authorized: true,
    decisionId,
    action: 'AUTHORIZE',
    taskId,
    recordedBy: 'ROOT_BRIDGE',
    atMs: Date.now(),
  })}\n`);
  protectControlFile(paths.decisionsLog, paths.isolated);
}

function loadJson(file, fallback = null) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function parseApprovedMailboxIssue(issue) {
  if (!issue || issue.pull_request) return null;
  if (!Number.isInteger(issue.number) || issue.id == null) return null;
  const body = String(issue.body || '');
  let spec;
  try {
    spec = JSON.parse(body);
  } catch {
    return null;
  }
  if (!spec || typeof spec !== 'object') return null;
  if (!spec.taskId || !spec.goal || !spec.baseSha || !Array.isArray(spec.fileAllowlist) || !spec.expectedResult) return null;
  return { body, spec };
}

function issueEdited(issue) {
  if (!issue || !issue.created_at || !issue.updated_at) return false;
  return String(issue.updated_at) !== String(issue.created_at);
}

async function reverifyOriginatingBody(paths, receipt) {
  if (!receipt || !Number.isInteger(receipt.githubIssueNumber) || !receipt.bodySha256) {
    return deny('ORIGINATING_MAILBOX_RECEIPT_REQUIRED');
  }
  const fetched = await githubFetch(
    paths,
    `/repos/sepehrraeisi/TitanGold/issues/${receipt.githubIssueNumber}`,
  );
  if (!fetched.ok || !fetched.body || Array.isArray(fetched.body) || fetched.body.pull_request) {
    return deny(fetched.code || 'ORIGINATING_ISSUE_REVALIDATION_FAILED');
  }
  if (String(fetched.body.id) !== String(receipt.githubIssueId)) {
    return deny('ORIGINATING_MAILBOX_RECEIPT_MISMATCH');
  }
  const currentHash = createHash('sha256').update(String(fetched.body.body || ''), 'utf8').digest('hex');
  if (currentHash !== receipt.bodySha256) {
    return deny('REQUEST_EDIT_INVALIDATES_AUTHORIZATION');
  }
  return { ok: true };
}

function ownerAuthorizationIntentPath(paths, taskId) {
  return path.join(paths.dataDir, 'owner-authorization-intents', `${taskId}.json`);
}

function writeRootOwnerAuthorizationIntent(paths, request) {
  const decision = request.ownerDecision || {};
  mkdirSync(path.dirname(ownerAuthorizationIntentPath(paths, request.taskId)), { recursive: true, mode: 0o700 });
  writeFileSync(ownerAuthorizationIntentPath(paths, request.taskId), `${JSON.stringify({
    kind: 'S5_OWNER_AUTHORIZATION_INTENT',
    taskId: request.taskId,
    decisionId: request.ownerDecisionId,
    ownerUserId: decision.ownerUserId,
    authorityClass: decision.authorityClass,
    action: decision.action || 'AUTHORIZE',
    requestedAtMs: Date.now(),
    recordedBy: 'ROOT_BRIDGE',
  }, null, 2)}\n`, { mode: 0o600 });
}

function requireOwnerAuthorizationIntent(paths, request) {
  const intent = loadJson(ownerAuthorizationIntentPath(paths, request.taskId), null);
  if (!intent || intent.kind !== 'S5_OWNER_AUTHORIZATION_INTENT' || intent.taskId !== request.taskId) {
    return deny('OWNER_AUTHORIZATION_INTENT_REQUIRED');
  }
  if (intent.decisionId !== request.ownerDecisionId) {
    return deny('OWNER_DECISION_MISMATCH');
  }
  const decision = request.ownerDecision || {};
  if (intent.ownerUserId !== decision.ownerUserId
    || intent.authorityClass !== 'AUTHENTICATED_OWNER_DECISION') {
    return deny('AUTHENTICATED_OWNER_DECISION_REQUIRED');
  }
  return { ok: true, intent };
}

function ownerResultIntentPath(paths, taskId) {
  return path.join(paths.dataDir, 'owner-result-intents', `${taskId}.json`);
}

function requireOwnerResultIntent(paths, request) {
  const intent = loadJson(ownerResultIntentPath(paths, request.taskId), null);
  const decision = request.ownerDecision || {};
  const action = String(decision.action || request.action || '');
  if (!intent || intent.kind !== 'S5_OWNER_RESULT_INTENT' || intent.taskId !== request.taskId) {
    return deny('OWNER_RESULT_INTENT_REQUIRED');
  }
  if (intent.decisionId !== decision.decisionId || intent.action !== action) {
    return deny('OWNER_DECISION_MISMATCH');
  }
  if (intent.ownerUserId !== decision.ownerUserId
    || intent.authorityClass !== 'AUTHENTICATED_OWNER_DECISION') {
    return deny('AUTHENTICATED_OWNER_DECISION_REQUIRED');
  }
  return { ok: true, intent };
}

function inspectOwnerResultLog(paths, taskId) {
  if (!taskId || !existsSync(paths.decisionsLog)) return 'ABSENT';
  if (!decisionLogCustodyOk(paths)) return 'REJECTED';
  const lines = readFileSync(paths.decisionsLog, 'utf8').split('\n').filter(Boolean);
  let result = 'ABSENT';
  for (const line of lines) {
    try {
      const row = JSON.parse(line);
      if (row.taskId !== taskId) continue;
      if (row.recordedBy !== 'ROOT_BRIDGE') continue;
      if (row.action === 'ACCEPT' && row.ok === true) result = 'OWNER_ACCEPTED';
      if (row.action === 'REJECT' && row.authorized === false) result = 'OWNER_REJECTED';
    } catch {
      return 'REJECTED';
    }
  }
  return result;
}

function recordVerifiedOwnerResult(paths, { taskId, decisionId, action, ownerUserId }) {
  mkdirSync(path.dirname(paths.decisionsLog), { recursive: true, mode: 0o700 });
  appendFileSync(paths.decisionsLog, `${JSON.stringify({
    ok: action === 'ACCEPT',
    authorized: action === 'ACCEPT',
    decisionId,
    action,
    taskId,
    ownerUserId: ownerUserId || null,
    recordedBy: 'ROOT_BRIDGE',
    atMs: Date.now(),
  })}\n`);
  protectControlFile(paths.decisionsLog, paths.isolated);
}

function dispatchAuthorizationPath(paths, taskId) {
  return path.join(paths.controlDir, 'dispatch-authorizations', `${taskId}.json`);
}

function writeDispatchAuthorization(paths, { taskId, grantJti, fencingToken }) {
  const filePath = dispatchAuthorizationPath(paths, taskId);
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const record = {
    kind: 'S5_DISPATCH_AUTHORIZATION',
    taskId,
    grantJti: grantJti || null,
    fencingToken,
    recordedBy: 'ROOT_BRIDGE',
    atMs: Date.now(),
  };
  writeFileSync(filePath, `${JSON.stringify(record, null, 2)}\n`);
  protectControlFile(filePath, paths.isolated);
  return record;
}

function persistLiveOwnerAuthorization(paths, task, receipt, decisionId, grantId) {
  const taskFile = path.join(paths.dataDir, 'tasks', `${task.taskId}.json`);
  const receiptFile = path.join(paths.dataDir, 'mailbox', `${receipt.requestId || task.mailboxRequestId}.json`);
  const nextTask = {
    ...task,
    pendingOwnerAuthorization: false,
    ownerAuthorization: { decisionId, action: 'AUTHORIZE' },
    executionGrantId: grantId || task.executionGrantId || null,
  };
  const nextReceipt = {
    ...receipt,
    executionAuthorized: true,
    ownerDecisionId: decisionId,
    executionGrantId: grantId || receipt.executionGrantId || null,
    status: 'EXECUTION_AUTHORIZED',
  };
  writeFileSync(taskFile, `${JSON.stringify(nextTask, null, 2)}\n`);
  writeFileSync(receiptFile, `${JSON.stringify(nextReceipt, null, 2)}\n`);
}

function mutationJournalDir(paths) {
  return paths.controlDir;
}

function exactMarkerPresent(text, marker) {
  if (!marker) return false;
  const escaped = String(marker).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9._:-])${escaped}([^A-Za-z0-9._:-]|$)`).test(String(text || ''));
}

function requireIndependentOwnerResult(paths, task, operation) {
  if (!task || !TERMINAL_OWNER_RESULT_STATUSES.has(task.status)) {
    return deny(operation === 'ARCHIVE_EVIDENCE'
      ? 'ARCHIVE_REQUIRES_TERMINAL_OWNER_RESULT'
      : 'DELIVER_REQUIRES_TERMINAL_OWNER_RESULT', { status: task && task.status });
  }
  const logged = inspectOwnerResultLog(paths, task.taskId);
  if (logged !== task.status) {
    return deny(operation === 'ARCHIVE_EVIDENCE'
      ? 'ARCHIVE_REQUIRES_INDEPENDENT_OWNER_RESULT'
      : 'DELIVER_REQUIRES_INDEPENDENT_OWNER_RESULT', { status: task.status, logged });
  }
  return { ok: true };
}

async function requireArchiveAuthority(paths, request, task) {
  const terminal = requireIndependentOwnerResult(paths, task, 'ARCHIVE_EVIDENCE');
  if (terminal.ok) return terminal;
  const sessionBound = await verifyOwnerSessionProof(paths, request);
  if (!sessionBound.ok) {
    return deny('ARCHIVE_REQUIRES_INDEPENDENT_OWNER_RESULT', {
      status: task && task.status,
      session: sessionBound.code,
    });
  }
  if (task && RECOVERY_ARCHIVE_STATUSES.has(task.status)) {
    return { ok: true, recoveryArchive: true };
  }
  return terminal;
}

async function reverifyOwnerAuthority(paths, request, { requireGrant = true, requireDecisionLog = true } = {}) {
  const baseline = requireLiveInstallationBaseline(paths);
  if (!baseline.ok) return deny(baseline.code || 'INSTALLATION_BASELINE_REQUIRED');
  if (!requireGrant) return { ok: true, baseline };
  const dataDir = paths.dataDir;
  const taskId = request.taskId;
  if (!taskId) return deny('TASK_REQUIRED');
  const decisionId = request.ownerDecisionId;
  if (!decisionId) return deny('BRIDGE_AUTHORITY_REQUIRED');
  const grant = loadJson(paths.grantPath, null);
  if (!grant) return deny('EXECUTION_GRANT_REQUIRED');
  if (grant.kind === 'TECP_S5_OFFLINE_FIXTURE_GRANT' || !grant.claims || !grant.signature) {
    return deny('FIXTURE_GRANT_IS_NOT_LIVE_AUTHORITY');
  }
  const jtis = loadJtiSetsOrDeny();
  if (!jtis.ok) return deny(jtis.code);
  const verified = verifyS5MissionGrant(grant, { allowReplay: true }, {
    consumedJtis: jtis.consumedJtis,
    revokedJtis: jtis.revokedJtis,
  });
  if (!verified.ok) {
    return deny(verified.decision || verified.code || 'GRANT_VERIFICATION_FAILED');
  }
  if (request.grantJti && verified.grant.jti && request.grantJti !== verified.grant.jti) {
    return deny('GRANT_JTI_MISMATCH');
  }
  const freeze = loadJson(paths.frozenManifestPath, null);
  if (!freeze) return deny('FROZEN_MANIFEST_HASH_REQUIRED');
  const freezeHash = hashFrozenManifest(freeze);
  if (freezeHash !== verified.grant.frozenManifestSha256) {
    return deny('FROZEN_MANIFEST_HASH_MISMATCH');
  }
  const liveFreeze = verifyFrozenPrestartManifest(verified.grant.frozenManifestSha256);
  if (!liveFreeze.ok) {
    return deny(liveFreeze.code || 'DENY_FROZEN_MANIFEST_MISMATCH');
  }
  if (freeze.baselineSha && freeze.baselineSha !== baseline.sourceCommitSha) {
    return deny('STALE_INSTALLATION_BASELINE');
  }
  if (freeze.sourceTreeDigest && baseline.sourceTreeDigest
    && freeze.sourceTreeDigest !== baseline.sourceTreeDigest) {
    return deny('INSTALLATION_SOURCE_TREE_MISMATCH');
  }
  const task = loadJson(path.join(dataDir, 'tasks', `${taskId}.json`), null);
  if (!task || task.taskId !== taskId) return deny('TASK_REQUIRED');
  if (requireDecisionLog) {
    if (task.pendingOwnerAuthorization === true || !task.ownerAuthorization) {
      return deny('PENDING_OWNER_AUTHORIZATION');
    }
    if (!task.ownerAuthorization.decisionId) return deny('BRIDGE_AUTHORITY_REQUIRED');
    if (decisionId !== task.ownerAuthorization.decisionId) {
      const identity = requireAuthenticatedOwnerIdentity(paths, request);
      if (!identity.ok) return deny('OWNER_DECISION_MISMATCH');
    }
  }
  const logState = inspectOwnerDecisionLog(
    paths,
    requireDecisionLog ? task.ownerAuthorization.decisionId : decisionId,
    taskId,
  );
  if (logState === 'REJECTED') {
    return deny('OWNER_DECISION_REJECTED');
  }
  if (requireDecisionLog && logState !== 'AUTHORIZED') {
    return deny('OWNER_DECISION_LOG_REQUIRED');
  }
  if ((task.repository || 'sepehrraeisi/TitanGold') !== 'sepehrraeisi/TitanGold') {
    return deny('REPOSITORY_BINDING_MISMATCH');
  }
  if (request.repository && request.repository !== 'sepehrraeisi/TitanGold') {
    return deny('REPOSITORY_BINDING_MISMATCH');
  }
  const grantTasks = Array.isArray(verified.grant.tasks) ? verified.grant.tasks : [];
  if (grantTasks.length > 0 && !grantTasks.some((row) => row && row.taskId === taskId)) {
    return deny('GRANT_TASK_MISMATCH');
  }
  if (request.mailboxRequestId && task.mailboxRequestId && request.mailboxRequestId !== task.mailboxRequestId) {
    return deny('MAILBOX_TASK_CORRELATION_MISMATCH');
  }
  const receipt = task.mailboxRequestId
    ? loadJson(path.join(dataDir, 'mailbox', `${task.mailboxRequestId}.json`), null)
    : null;
  if (!receipt || !receipt.githubIssueId || receipt.githubReceiptBound !== true) {
    return deny('ORIGINATING_MAILBOX_RECEIPT_REQUIRED');
  }
  if (requireDecisionLog && (receipt.executionAuthorized !== true
    || receipt.ownerDecisionId !== task.ownerAuthorization.decisionId)) {
    return deny('MAILBOX_RECEIPT_NOT_OWNER_AUTHORIZED');
  }
  if (!requireDecisionLog && receipt.githubReceiptBound !== true) {
    return deny('ORIGINATING_MAILBOX_RECEIPT_REQUIRED');
  }
  if (request.githubIssueId && String(request.githubIssueId) !== String(receipt.githubIssueId)) {
    return deny('ORIGINATING_MAILBOX_RECEIPT_MISMATCH');
  }
  const bodyBound = await reverifyOriginatingBody(paths, receipt);
  if (!bodyBound.ok) return bodyBound;
  const linear = trustedLinearBinding(paths);
  if (!linear.ok) return deny(linear.code);
  if (request.teamId && String(request.teamId) !== linear.teamId) {
    return deny('LINEAR_TEAM_PROJECT_BINDING_MISMATCH');
  }
  if (request.projectId && String(request.projectId) !== linear.projectId) {
    return deny('LINEAR_TEAM_PROJECT_BINDING_MISMATCH');
  }
  return {
    ok: true,
    baseline,
    grant: verified.grant,
    task,
    freeze,
    freezeHash,
    receipt,
    linear,
    ownerDecisionId: (task.ownerAuthorization && task.ownerAuthorization.decisionId) || decisionId,
    logState,
  };
}

async function journaledExternalMutation({
  paths,
  taskId,
  target,
  operation,
  correlationKey,
  payload,
  execute,
}) {
  const journalDir = mutationJournalDir(paths);
  const lockDir = path.join(journalDir, 'bridge-mutation-locks');
  mkdirSync(lockDir, { recursive: true, mode: 0o700 });
  const lockPath = path.join(lockDir, `${target}-${operation}-${correlationKey}`.replace(/[^A-Za-z0-9._-]/g, '_') + '.lock');
  try {
    const fd = openSync(lockPath, 'wx', 0o600);
    closeSync(fd);
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      const existing = (await listMutations(journalDir, { taskId }))
        .find((row) => row.correlationKey === correlationKey && row.target === target);
      if (existing && (existing.state === 'UNKNOWN_OUTCOME' || existing.state === 'MUTATION_ATTEMPTED')) {
        return deny('DENY_BLIND_RETRY_AFTER_UNCERTAIN_OUTCOME', { mutation: existing });
      }
      if (existing && (existing.state === 'SUCCEEDED' || existing.state === 'RECONCILED')) {
        return sanitize({
          ok: true,
          replay: true,
          externalId: existing.externalId,
          commentId: existing.externalId,
        });
      }
      return deny('MUTATION_RESERVATION_CONFLICT');
    }
    throw err;
  }
  const payloadDigest = createHash('sha256').update(JSON.stringify(payload || {})).digest('hex');
  const intent = await recordIntent({
    dataDir: journalDir,
    taskId,
    target,
    operation,
    correlationKey,
    payloadDigest,
  });
  if (!intent.ok) {
    return deny(intent.code, { mutation: intent.mutation || null });
  }
  if (intent.replay && intent.mutation && (intent.mutation.state === 'SUCCEEDED' || intent.mutation.state === 'RECONCILED')) {
    return sanitize({
      ok: true,
      replay: true,
      externalId: intent.mutation.externalId,
      commentId: intent.mutation.externalId,
      url: null,
    });
  }
  if (intent.replay && intent.mutation && intent.mutation.state !== 'INTENT_RECORDED') {
    return deny('DENY_BLIND_RETRY_AFTER_UNCERTAIN_OUTCOME', { mutation: intent.mutation });
  }
  const attempted = await markAttempted(journalDir, intent.mutation.mutationId);
  if (!attempted.ok) return deny(attempted.code, { mutation: attempted.mutation || null });
  let result;
  try {
    result = await execute();
  } catch {
    await markUnknown(journalDir, intent.mutation.mutationId, { note: 'bridge mutation threw' });
    return deny('UNKNOWN_OUTCOME');
  }
  if (!result || result.unknown === true || result.ok === false && result.code === 'UNKNOWN_OUTCOME') {
    await markUnknown(journalDir, intent.mutation.mutationId, { note: 'external outcome unknown' });
    return result && result.ok === false ? result : sanitize({ outcome: 'UNKNOWN' });
  }
  if (result.ok === false) {
    await markUnknown(journalDir, intent.mutation.mutationId, { note: result.code || 'mutation failed' });
    return result;
  }
  await markSucceeded(journalDir, intent.mutation.mutationId, {
    externalId: result.externalId || result.commentId || null,
  });
  protectControlFile(path.join(journalDir, 'outbound-mutations.jsonl'), paths.isolated);
  return result;
}

export async function handleBridgeRequest(envelope = {}) {
  try {
    return await handleBridgeRequestUnlocked(envelope);
  } catch (err) {
    return deny(err && err.code ? err.code : 'BRIDGE_HANDLER_FAILED', {
      message: err && err.message ? err.message : 'BRIDGE_HANDLER_FAILED',
    });
  }
}

async function handleBridgeRequestUnlocked(envelope = {}) {
  const paths = s5RuntimePaths();
  const peer = envelope.peer || {};
  const request = envelope.request || {};
  const peerUid = Number(peer.uid);
  if (!Number.isInteger(peerUid)) return deny('BRIDGE_CALLER_UNAUTHORIZED');
  if (slotPrincipalUids(paths).has(peerUid)) return deny('BRIDGE_CALLER_UNAUTHORIZED', { reason: 'SLOT_PRINCIPAL' });
  if (!allowedProvisioningUid(peerUid, paths)) return deny('BRIDGE_CALLER_UNAUTHORIZED');
  if (typeof request !== 'object' || !request.op) return deny('BRIDGE_REQUEST_SCHEMA_INVALID');
  if (!request.requestId) return deny('BRIDGE_REQUEST_ID_REQUIRED');
  const reserved = reserveReplay(paths, request.requestId);
  if (!reserved.ok) return deny(reserved.code);

  if (request.op === 'VERIFY_AUTHORITY') {
    const baseline = requireLiveInstallationBaseline(paths);
    if (!baseline.ok) return deny(baseline.code || 'INSTALLATION_BASELINE_REQUIRED');
    const grant = loadJson(paths.grantPath, null);
    if (!grant) return deny('EXECUTION_GRANT_REQUIRED');
    if (grant.kind === 'TECP_S5_OFFLINE_FIXTURE_GRANT' || !grant.claims || !grant.signature) {
      return deny('FIXTURE_GRANT_IS_NOT_LIVE_AUTHORITY');
    }
    const jtis = loadJtiSetsOrDeny();
    if (!jtis.ok) return deny(jtis.code);
    const verified = verifyS5MissionGrant(grant, { allowReplay: true }, {
      consumedJtis: jtis.consumedJtis,
      revokedJtis: jtis.revokedJtis,
    });
    if (!verified.ok) return deny(verified.decision || verified.code || 'GRANT_VERIFICATION_FAILED');
    if (jtis.revokedJtis.has(verified.grant.jti)) return deny('DENY_REVOKED');
    const freeze = loadJson(paths.frozenManifestPath, null);
    if (!freeze) return deny('FROZEN_MANIFEST_HASH_REQUIRED');
    const freezeHash = hashFrozenManifest(freeze);
    if (freezeHash !== verified.grant.frozenManifestSha256) {
      return deny('FROZEN_MANIFEST_HASH_MISMATCH');
    }
    const liveFreeze = verifyFrozenPrestartManifest(verified.grant.frozenManifestSha256);
    if (!liveFreeze.ok) return deny(liveFreeze.code || 'DENY_FROZEN_MANIFEST_MISMATCH');
    return sanitize({
      ok: true,
      code: 'AUTHORITY_VERIFIED',
      grantId: verified.grant.jti,
      frozenManifestSha256: verified.grant.frozenManifestSha256,
      maxConcurrentSessions: verified.grant.maxConcurrentSessions,
      taskIds: (verified.grant.tasks || []).map((row) => row && row.taskId).filter(Boolean),
      revoked: false,
      consumed: jtis.consumedJtis.has(verified.grant.jti),
    });
  }

  if (request.op === 'OBSERVE') {
    const { createS5ProductOrchestrator } = await import('../../tecp-task-manager/src/taskManager.js');
    const { filePresence, socketPresence, readProbeEvidence } = await import('../../tecp-task-manager/src/connectionHealth.js');
    const orch = createS5ProductOrchestrator({ dataDir: paths.dataDir, env: process.env, bridgeWriter: true });
    const observed = await orch.observe({ nowMs: Date.now() });
    const health = await orch.refreshConnectionHealth({ nowMs: Date.now(), liveBridgeEstablished: true });
    const githubCred = filePresence(credentialPath(paths, 'github-issues.token'));
    const linearCred = filePresence(credentialPath(paths, 'linear-api.key'));
    const cursorCred = filePresence(paths.credentialPath);
    const launchRecords = [];
    const launchDir = path.join(paths.controlDir, 'slot-launches');
    if (existsSync(launchDir)) {
      for (const name of readdirSync(launchDir)) {
        if (!name.endsWith('.json')) continue;
        try {
          const record = JSON.parse(readFileSync(path.join(launchDir, name), 'utf8'));
          if (!record || typeof record.taskId !== 'string') continue;
          launchRecords.push({
            taskId: record.taskId,
            slot: record.slot || null,
            state: record.state || null,
            requestId: record.requestId || null,
            grantJti: record.grantJti || null,
            fencingToken: record.fencingToken || null,
            instructionDigest: record.instructionDigest || null,
            pid: record.pid || null,
          });
        } catch {
          launchRecords.push({ taskId: name.replace(/\.json$/, ''), state: 'LAUNCH_RECORD_UNREADABLE' });
        }
      }
    }
    return sanitize({
      ...observed,
      launchRecords,
      connectionHealth: health && health.health ? health.health : null,
      probeEvidence: readProbeEvidence(paths.dataDir),
      credentialPresence: {
        github: githubCred.present === true,
        linear: linearCred.present === true,
        cursor: cursorCred.present === true,
      },
      socketPresence: {
        bridge: socketPresence(paths.bridgeSocketPath).present === true,
        broker: socketPresence(paths.socketPath).present === true,
      },
    });
  }

  if (request.op === 'HEALTH_REPROBE') {
    const connectionId = request.connectionId;
    if (connectionId !== 'github' && connectionId !== 'linear') {
      return deny('HEALTH_REPROBE_UNSUPPORTED');
    }
    const { filePresence, writeProbeEvidence } = await import('../../tecp-task-manager/src/connectionHealth.js');
    const credFile = connectionId === 'github'
      ? credentialPath(paths, 'github-issues.token')
      : credentialPath(paths, 'linear-api.key');
    if (filePresence(credFile).present !== true) {
      return deny(connectionId === 'github' ? 'GITHUB_CREDENTIAL_CUSTODY_ABSENT' : 'LINEAR_CREDENTIAL_CUSTODY_ABSENT');
    }
    if (process.env.TECP_S5_OFFLINE_FIXTURE === '1') {
      const written = writeProbeEvidence(paths.dataDir, connectionId, Date.now());
      if (!written.ok) return deny(written.code || 'PROBE_EVIDENCE_WRITE_UNAVAILABLE');
      return sanitize({
        ok: true,
        code: 'FIXTURE_REPROBE_OK',
        connectionId,
        probedAtMs: written.atMs,
        mutatedExternal: false,
        networkProbe: false,
        spent: false,
      });
    }
    if (paths.isolated && !(connectionId === 'github' ? process.env.TECP_S5_GITHUB_API_BASE : process.env.TECP_S5_LINEAR_API_BASE)) {
      return deny('ISOLATED_REPROBE_REQUIRES_FIXTURE_OR_API_OVERRIDE');
    }
    const probed = connectionId === 'github'
      ? await githubFetch(paths, '/repos/sepehrraeisi/TitanGold')
      : await linearFetch(paths, 'query { viewer { id } }', {});
    if (!probed.ok) {
      return deny(probed.code || (connectionId === 'github' ? 'GITHUB_REPROBE_FAILED' : 'LINEAR_REPROBE_FAILED'), {
        status: probed.status || null,
      });
    }
    const written = writeProbeEvidence(paths.dataDir, connectionId, Date.now());
    if (!written.ok) return deny(written.code || 'PROBE_EVIDENCE_WRITE_UNAVAILABLE');
    return sanitize({
      ok: true,
      code: connectionId === 'github' ? 'GITHUB_REPROBE_OK' : 'LINEAR_REPROBE_OK',
      connectionId,
      status: probed.status || null,
      probedAtMs: written.atMs,
      mutatedExternal: false,
      networkProbe: true,
      spent: false,
    });
  }

  if (request.op === 'POLL_MAILBOX') {
    const baseline = requireLiveInstallationBaseline(paths);
    if (!baseline.ok) return deny(baseline.code || 'INSTALLATION_BASELINE_REQUIRED');
    const authors = String(process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS || '')
      .split(',').map((item) => item.trim()).filter(Boolean);
    if (authors.length === 0) return deny('MAILBOX_AUTHOR_ALLOWLIST_UNCONFIGURED');
    const listed = await githubFetch(paths, '/repos/sepehrraeisi/TitanGold/issues?state=open&per_page=20');
    if (!listed.ok) {
      return deny(listed.code || 'GITHUB_POLL_FAILED', { status: listed.status || null });
    }
    const issues = Array.isArray(listed.body) ? listed.body : [];
    const accepted = [];
    for (const issue of issues) {
      const author = issue.user && issue.user.login;
      if (!authors.includes(author)) continue;
      if (/confidential/i.test(String(issue.title || '')) || /confidential/i.test(String(issue.body || ''))) continue;
      const parsed = parseApprovedMailboxIssue(issue);
      if (!parsed) continue;
      accepted.push({
        requestId: `gh-${issue.number}`,
        author,
        body: parsed.body,
        githubIssueId: String(issue.id),
        githubIssueNumber: issue.number,
        bodySha256: createHash('sha256').update(parsed.body, 'utf8').digest('hex'),
        confidentialityClass: 'PUBLIC_NON_SENSITIVE',
        edited: issueEdited(issue),
      });
    }
    return sanitize({
      ok: true,
      code: 'MAILBOX_POLLED',
      issues: accepted,
      executionAuthorized: false,
      pollIsNotExecutionAuthority: true,
    });
  }

  if (request.op === 'RECORD_OWNER_DECISION') {
    const sessionBound = await verifyOwnerSessionProof(paths, request);
    if (!sessionBound.ok) return sessionBound;
    const ownerBound = requireAuthenticatedOwnerDecision(paths, request);
    if (!ownerBound.ok) return ownerBound;
    writeRootOwnerAuthorizationIntent(paths, request);
    const intentBound = requireOwnerAuthorizationIntent(paths, request);
    if (!intentBound.ok) return intentBound;
    const recordedAuth = await reverifyOwnerAuthority(paths, request, { requireDecisionLog: false });
    if (!recordedAuth.ok) return recordedAuth.code ? recordedAuth : deny('BRIDGE_AUTHORITY_REQUIRED');
    if (recordedAuth.logState === 'REJECTED') return deny('OWNER_DECISION_REJECTED');
    if (recordedAuth.task.pendingOwnerAuthorization !== true && recordedAuth.logState !== 'AUTHORIZED') {
      return deny('OWNER_DECISION_LOG_REQUIRED');
    }
    if (recordedAuth.receipt && recordedAuth.receipt.executionAuthorized === true
      && recordedAuth.logState !== 'AUTHORIZED') {
      return deny('OWNER_DECISION_LOG_REQUIRED');
    }
    if (recordedAuth.logState !== 'AUTHORIZED') {
      recordVerifiedOwnerDecision(paths, request.ownerDecisionId, request.taskId);
    }
    persistLiveOwnerAuthorization(
      paths,
      recordedAuth.task,
      recordedAuth.receipt,
      request.ownerDecisionId,
      recordedAuth.grant && (recordedAuth.grant.jti || recordedAuth.grant.grantId),
    );
    return sanitize({
      ok: true,
      code: 'OWNER_DECISION_RECORDED',
      decisionId: request.ownerDecisionId,
      recordedBy: 'ROOT_BRIDGE',
    });
  }

  if (request.op === 'INGEST_MAILBOX') {
    const baseline = requireLiveInstallationBaseline(paths);
    if (!baseline.ok) return deny(baseline.code || 'INSTALLATION_BASELINE_REQUIRED');
    if (!Number.isInteger(Number(request.githubIssueNumber))) {
      return deny('ORIGINATING_ISSUE_NUMBER_REQUIRED');
    }
    const fetched = await githubFetch(
      paths,
      `/repos/sepehrraeisi/TitanGold/issues/${Number(request.githubIssueNumber)}`,
    );
    if (!fetched.ok || !fetched.body || Array.isArray(fetched.body) || fetched.body.pull_request) {
      return deny(fetched.code || 'MAILBOX_INGEST_REJECTED');
    }
    const authors = String(process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS || '')
      .split(',').map((item) => item.trim()).filter(Boolean);
    const author = fetched.body.user && fetched.body.user.login;
    if (!authors.includes(author)) return deny('UNAUTHORIZED_AUTHOR');
    if (issueEdited(fetched.body)) return deny('REQUEST_EDIT_REJECTED_IMMUTABLE_BINDING');
    const parsed = parseApprovedMailboxIssue(fetched.body);
    if (!parsed) return deny('MAILBOX_TASK_SPEC_REQUIRED');
    const { createS5ProductOrchestrator } = await import('../../tecp-task-manager/src/taskManager.js');
    const orch = createS5ProductOrchestrator({ dataDir: paths.dataDir, env: process.env, bridgeWriter: true });
    const ingested = await orch.ingestMailboxRequest({
      requestId: `gh-${fetched.body.number}`,
      author,
      body: parsed.body,
      confidentialityClass: 'PUBLIC_NON_SENSITIVE',
      edited: false,
      githubIssueId: String(fetched.body.id),
      githubIssueNumber: fetched.body.number,
      fromRootPoll: true,
    });
    return sanitize(ingested);
  }

  if (request.op === 'RECORD_OWNER_RESULT') {
    const decision = request.ownerDecision || {};
    const action = String(decision.action || request.action || '');
    if (action !== 'ACCEPT' && action !== 'REJECT') return deny('OWNER_RESULT_ACTION_REQUIRED');
    if (decision.ok !== true || decision.authorityClass !== 'AUTHENTICATED_OWNER_DECISION' || !decision.decisionId) {
      return deny('AUTHENTICATED_OWNER_DECISION_REQUIRED');
    }
    const trusted = resolveTrustedOwnerUserId(paths);
    if (!trusted.ok) return trusted;
    if (String(decision.ownerUserId) !== String(trusted.ownerUserId)) {
      return deny('OWNER_IDENTITY_MISMATCH');
    }
    const sessionBound = await verifyOwnerSessionProof(paths, request);
    if (!sessionBound.ok) return sessionBound;
    mkdirSync(path.dirname(ownerResultIntentPath(paths, request.taskId)), { recursive: true, mode: 0o700 });
    writeFileSync(ownerResultIntentPath(paths, request.taskId), `${JSON.stringify({
      kind: 'S5_OWNER_RESULT_INTENT',
      taskId: request.taskId,
      decisionId: decision.decisionId,
      ownerUserId: decision.ownerUserId,
      authorityClass: decision.authorityClass,
      action,
      authorizeDecisionId: request.authorizeDecisionId || null,
      requestedAtMs: Date.now(),
      recordedBy: 'ROOT_BRIDGE',
    }, null, 2)}\n`, { mode: 0o600 });
    const resultIntent = requireOwnerResultIntent(paths, request);
    if (!resultIntent.ok) return resultIntent;
    const authResult = await reverifyOwnerAuthority(paths, {
      ...request,
      ownerDecisionId: request.authorizeDecisionId || request.ownerDecisionId,
    });
    if (!authResult.ok) return authResult.code ? authResult : deny('BRIDGE_AUTHORITY_REQUIRED');
    recordVerifiedOwnerResult(paths, {
      taskId: request.taskId,
      decisionId: decision.decisionId,
      action,
      ownerUserId: trusted.ownerUserId,
    });
    return sanitize({
      ok: true,
      code: action === 'ACCEPT' ? 'OWNER_RESULT_ACCEPTED' : 'OWNER_RESULT_REJECTED',
      recordedBy: 'ROOT_BRIDGE',
    });
  }

  if (['ACCEPT_RESULT', 'REJECT_RESULT', 'CONTROLLED_STOP', 'RECOVER_TASK', 'SET_PRIORITY'].includes(request.op)) {
    const sessionBound = await verifyOwnerSessionProof(paths, request);
    if (!sessionBound.ok) return sessionBound;
    const { createS5ProductOrchestrator } = await import('../../tecp-task-manager/src/taskManager.js');
    const orch = createS5ProductOrchestrator({ dataDir: paths.dataDir, env: process.env, bridgeWriter: true });
    if (request.op === 'ACCEPT_RESULT') {
      return sanitize(await orch.acceptOwnerResult({
        taskId: request.taskId,
        ownerDecision: request.ownerDecision,
        acknowledgement: request.acknowledgement || null,
        sessionToken: request.sessionToken,
      }));
    }
    if (request.op === 'REJECT_RESULT') {
      return sanitize(await orch.rejectOwnerResult({
        taskId: request.taskId,
        ownerDecision: request.ownerDecision,
        reason: request.reason || null,
        sessionToken: request.sessionToken,
      }));
    }
    if (request.op === 'CONTROLLED_STOP') {
      return sanitize(await orch.controlledStop({
        taskId: request.taskId,
        ownerDecision: request.ownerDecision,
      }));
    }
    if (request.op === 'RECOVER_TASK') {
      return sanitize(await orch.recoverTask({
        taskId: request.taskId,
        ownerDecision: request.ownerDecision,
        reason: request.reason || 'OWNER_AUTHORIZED_RECOVERY',
        sessionToken: request.sessionToken,
      }));
    }
    if (request.op === 'SET_PRIORITY') {
      const { createTaskManager } = await import('../../tecp-task-manager/src/taskManager.js');
      let manager = null;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        try {
          manager = await createTaskManager({ dataDir: paths.dataDir });
          break;
        } catch (err) {
          if (!err || err.code !== 'MANAGER_LOCK_HELD' || attempt === 39) throw err;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      }
      try {
        return sanitize(await manager.setPriority({
          taskId: request.taskId,
          priority: Number(request.priority),
          actorId: 'owner-s5',
        }));
      } finally {
        await manager.close();
      }
    }
  }

  const auth = await reverifyOwnerAuthority(paths, request, { requireGrant: request.op !== 'POLL_MAILBOX' });
  if (!auth.ok) return auth.code ? auth : deny('BRIDGE_AUTHORITY_REQUIRED');

  if (request.op === 'CORRELATE') {
    const sessionBound = await verifyOwnerSessionProof(paths, request);
    if (!sessionBound.ok) return sessionBound;
    try {
      const { createS5ProductOrchestrator } = await import('../../tecp-task-manager/src/taskManager.js');
      const orch = createS5ProductOrchestrator({ dataDir: paths.dataDir, env: process.env, bridgeWriter: true });
      return sanitize(await orch.correlateExternalIssues({
        taskId: request.taskId,
        ownerDecision: request.ownerDecision || {
          ok: true,
          decisionId: request.ownerDecisionId,
          action: 'CORRELATE',
        },
      }));
    } catch (err) {
      return deny(err && err.code ? err.code : 'CORRELATE_FAILED', { message: err && err.message ? err.message : 'CORRELATE_FAILED' });
    }
  }

  if (request.op === 'GITHUB_SEARCH') {
    if (request.repository && request.repository !== 'sepehrraeisi/TitanGold') {
      return deny('REPOSITORY_BINDING_MISMATCH');
    }
    const listed = await githubFetch(paths, '/repos/sepehrraeisi/TitanGold/issues?state=all&per_page=50');
    if (!listed.ok) return deny(listed.code || 'GITHUB_SEARCH_FAILED');
    const issues = Array.isArray(listed.body) ? listed.body : [];
    const found = issues.find((issue) => !issue.pull_request && (
      exactMarkerPresent(issue.body, request.marker || `TECP-TASK:${request.taskId}`)
      || String(issue.id) === String(request.githubIssueId || '')
    ));
    if (!found) return sanitize({ found: false });
    return sanitize({ found: true, externalId: String(found.id), url: found.html_url || null });
  }

  if (request.op === 'GITHUB_BIND_ORIGIN' || request.op === 'GITHUB_CREATE') {
    if (request.op === 'GITHUB_CREATE') {
      return deny('GITHUB_CORRELATION_MUST_BIND_ORIGINATING_MAILBOX_ISSUE');
    }
    const receiptId = request.githubIssueId
      || (auth.task && auth.task.githubCorrelation && auth.task.githubCorrelation.externalId)
      || null;
    const mailboxDir = path.join(paths.dataDir, 'mailbox');
    let boundReceipt = null;
    if (auth.task && auth.task.mailboxRequestId) {
      boundReceipt = loadJson(path.join(mailboxDir, `${auth.task.mailboxRequestId}.json`), null);
    }
    const originatingId = (boundReceipt && boundReceipt.githubIssueId) || receiptId;
    if (!originatingId) return deny('ORIGINATING_MAILBOX_RECEIPT_REQUIRED');
    if (request.githubIssueId && String(request.githubIssueId) !== String(originatingId)) {
      return deny('ORIGINATING_MAILBOX_RECEIPT_MISMATCH');
    }
    return sanitize({
      ok: true,
      found: true,
      externalId: String(originatingId),
      url: `https://github.com/sepehrraeisi/TitanGold/issues/${(boundReceipt && boundReceipt.githubIssueNumber) || ''}`.replace(/\/$/, ''),
      boundTaskId: request.taskId,
    });
  }

  if (request.op === 'LINEAR_SEARCH') {
    const linear = auth.linear || trustedLinearBinding(paths);
    if (!linear.ok) return deny(linear.code || 'LINEAR_TEAM_PROJECT_BINDING_REQUIRED');
    const marker = request.marker || `TECP-TASK:${request.taskId}`;
    const searched = await linearFetch(
      paths,
      'query($term: String!) { searchIssues(term: $term) { nodes { id identifier url title description team { id } project { id } } } }',
      { term: marker },
    );
    if (!searched.ok) return deny(searched.code || 'LINEAR_SEARCH_FAILED');
    const nodes = searched.body && searched.body.data && searched.body.data.searchIssues
      ? searched.body.data.searchIssues.nodes
      : [];
    const found = (nodes || []).find((node) => {
      const teamId = node && node.team && node.team.id;
      const projectId = node && node.project && node.project.id;
      const haystack = `${node && node.title || ''}\n${node && node.description || ''}\n${node && node.marker || ''}`;
      return String(teamId) === linear.teamId
        && String(projectId) === linear.projectId
        && exactMarkerPresent(haystack, marker);
    });
    if (!found) return sanitize({ found: false });
    return sanitize({ found: true, externalId: found.id, url: found.url || null });
  }

  if (request.op === 'LINEAR_CREATE') {
    const linear = auth.linear || trustedLinearBinding(paths);
    if (!linear.ok) return deny(linear.code || 'LINEAR_TEAM_PROJECT_BINDING_REQUIRED');
    const marker = request.marker || `TECP-TASK:${request.taskId}`;
    return journaledExternalMutation({
      paths,
      taskId: request.taskId,
      target: 'LINEAR_BRIDGE',
      operation: 'CREATE',
      correlationKey: marker,
      payload: { title: request.title, body: request.body, marker },
      execute: async () => {
        const created = await linearFetch(
          paths,
          'mutation($teamId: String!, $projectId: String!, $title: String!, $description: String!) { issueCreate(input: { teamId: $teamId, projectId: $projectId, title: $title, description: $description }) { success issue { id url } } }',
          {
            teamId: linear.teamId,
            projectId: linear.projectId,
            title: request.title,
            description: `${request.body || ''}\n\n${marker}`.trim(),
          },
        );
        if (!created.ok) return { ok: false, unknown: true, code: created.code || 'UNKNOWN_OUTCOME' };
        const issue = created.body && created.body.data && created.body.data.issueCreate
          ? created.body.data.issueCreate.issue
          : null;
        if (!issue) return { ok: false, unknown: true, outcome: 'UNKNOWN' };
        return sanitize({ ok: true, externalId: issue.id, url: issue.url || null });
      },
    });
  }

  if (request.op === 'DISPATCH_LAUNCH') {
    const sessionBound = await verifyOwnerSessionProof(paths, request);
    if (!sessionBound.ok) return sessionBound;
    if (!auth.task || auth.task.status !== 'PENDING') {
      return deny('LAUNCH_REQUIRES_PENDING_TASK', { status: auth.task && auth.task.status });
    }
    const grantJti = auth.grant && (auth.grant.jti || auth.grant.grantId);
    if (!grantJti) return deny('GRANT_JTI_MISMATCH');
    const fencingToken = (auth.task.lease && auth.task.lease.leaseKey)
      || `${grantJti}:${request.taskId}`;
    writeDispatchAuthorization(paths, {
      taskId: request.taskId,
      grantJti,
      fencingToken,
    });
    const intentPath = path.join(paths.dataDir, 'dispatch-intents', `${request.taskId}.json`);
    const requestId = typeof request.requestId === 'string' && request.requestId
      ? request.requestId
      : `dispatch-${request.taskId}-${Date.now()}`;
    durableWriteJson(intentPath, {
      kind: 'S5_DISPATCH_INTENT',
      requestId,
      taskId: request.taskId,
      grantId: grantJti,
      grantJti,
      requestedAtMs: Date.now(),
      awaitingSlotSession: true,
      slotPeerRequired: true,
      controlCenterDoesNotImpersonateSlot: true,
      fencingToken,
      recordedBy: 'ROOT_BRIDGE',
    });
    const launched = await launchAuthorizedSlotSession({ taskId: request.taskId });
    return sanitize({
      ...launched,
      requestId: launched.requestId || requestId,
      grantJti: launched.grantJti || grantJti,
      fencingToken: launched.fencingToken || fencingToken,
    });
  }

  if (request.op === 'DELIVER_RESULT') {
    const sessionBound = await verifyOwnerSessionProof(paths, request);
    if (!sessionBound.ok) return sessionBound;
    const terminal = requireIndependentOwnerResult(paths, auth.task, 'DELIVER_RESULT');
    if (!terminal.ok) return terminal;
    const receipt = auth.task && auth.task.mailboxRequestId
      ? loadJson(path.join(paths.dataDir, 'mailbox', `${auth.task.mailboxRequestId}.json`), null)
      : null;
    const originatingId = request.githubIssueId || (receipt && receipt.githubIssueId);
    if (!originatingId) return deny('ORIGINATING_MAILBOX_RECEIPT_REQUIRED');
    if (receipt && receipt.githubIssueId && String(receipt.githubIssueId) !== String(originatingId)) {
      return deny('ORIGINATING_MAILBOX_RECEIPT_MISMATCH');
    }
    if (!receipt || !Number.isInteger(receipt.githubIssueNumber)) {
      return deny('ORIGINATING_ISSUE_NUMBER_REQUIRED');
    }
    if (request.githubIssueNumber != null && Number(request.githubIssueNumber) !== receipt.githubIssueNumber) {
      return deny('ORIGINATING_ISSUE_NUMBER_MISMATCH');
    }
    const safeResult = sanitize(request.result || {});
    if (safeResult && safeResult.code === 'SANITIZED_RESPONSE_BLOCKED') return safeResult;
    return journaledExternalMutation({
      paths,
      taskId: request.taskId,
      target: 'GITHUB',
      operation: 'DELIVER_RESULT',
      correlationKey: String(receipt.githubIssueId),
      payload: safeResult,
      execute: async () => {
        const published = await githubFetch(
          paths,
          `/repos/sepehrraeisi/TitanGold/issues/${receipt.githubIssueNumber}/comments`,
          { method: 'POST', body: { body: JSON.stringify(safeResult) } },
        );
        if (!published.ok) {
          return deny(published.code || 'DELIVERY_UNKNOWN_OUTCOME', { unknown: true });
        }
        return sanitize({
          ok: true,
          code: 'RESULT_PUBLISHED',
          commentId: published.body && published.body.id ? String(published.body.id) : null,
          externalId: published.body && published.body.id ? String(published.body.id) : null,
        });
      },
    });
  }

  if (request.op === 'ARCHIVE_EVIDENCE') {
    const archiveAuth = await requireArchiveAuthority(paths, request, auth.task);
    if (!archiveAuth.ok) return archiveAuth;
    return sanitize(archiveEvidenceCustody({ taskId: request.taskId || null }));
  }

  return deny('BRIDGE_OPERATION_UNKNOWN');
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

const isDirect = process.argv[1]
  && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

function writeJsonAndExit(payload) {
  const line = `${JSON.stringify(payload)}\n`;
  process.stdout.write(line, () => {
    process.exit(0);
  });
}

if (isDirect) {
  // Finish module evaluation before handling so nested dynamic imports of this
  // module from the orchestrator cannot deadlock on top-level await.
  void (async () => {
    const raw = await readStdin();
    if (Buffer.byteLength(raw) > BRIDGE_MAX_REQUEST_BYTES) {
      writeJsonAndExit(deny('BRIDGE_REQUEST_TOO_LARGE'));
      return;
    }
    let envelope;
    try {
      envelope = JSON.parse(raw || '{}');
    } catch {
      writeJsonAndExit(deny('BRIDGE_REQUEST_SCHEMA_INVALID'));
      return;
    }
    const result = await handleBridgeRequest(envelope);
    writeJsonAndExit(result);
  })().catch((err) => {
    writeJsonAndExit(deny(err && err.code ? err.code : 'BRIDGE_HANDLER_FAILED', {
      message: err && err.message ? err.message : 'BRIDGE_HANDLER_FAILED',
    }));
  });
}
