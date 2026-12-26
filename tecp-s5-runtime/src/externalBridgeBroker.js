/**
 * Root external bridge broker.
 * PEERCRED identifies the caller. Owner authority is re-verified independently.
 * Credentials are loaded only inside this process and never returned.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { s5RuntimePaths } from './osPrincipal.js';
import { requireLiveInstallationBaseline } from './installationBaseline.js';
import { archiveEvidenceCustody } from './evidenceCustody.js';
import { launchAuthorizedSlotSession } from './slotSessionLauncher.js';
import { hashFrozenManifest } from './frozenManifest.js';
import { verifyS5MissionGrant } from './missionGrant.js';
import { loadConsumedJtis, loadRevokedJtis } from './jtiLog.js';
import { statSync } from 'node:fs';

export const LIVE_PROVISIONING_UIDS = Object.freeze([0, 1000]);
export const BRIDGE_MAX_REQUEST_BYTES = 64 * 1024;
const SECRET_KEYS = /token|api[_-]?key|private[_-]?key|authorization|bearer|credential/i;

function deny(code, extra = {}) {
  return sanitize({ ok: false, code, ...extra });
}

function sanitize(value) {
  const text = JSON.stringify(value ?? {});
  if (SECRET_KEYS.test(text) && /ghp_|lin_api_|BEGIN /.test(text)) {
    return { ok: false, code: 'SANITIZED_RESPONSE_BLOCKED' };
  }
  return value;
}

function replayPath(paths) {
  return path.join(paths.controlDir, 'bridge-replay.jsonl');
}

function seenReplay(paths, requestId) {
  const file = replayPath(paths);
  if (!existsSync(file)) return false;
  return readFileSync(file, 'utf8').split('\n').some((line) => line.includes(`"requestId":"${requestId}"`));
}

function recordReplay(paths, requestId) {
  mkdirSync(paths.controlDir, { recursive: true });
  appendFileSync(replayPath(paths), `${JSON.stringify({ requestId, atMs: Date.now() })}\n`);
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
  if (!filePath || !existsSync(filePath)) return { ok: false, code: 'CREDENTIAL_CUSTODY_ABSENT' };
  if (!isolated) {
    // Live readers fail closed unless the process is the root bridge.
    if (typeof process.getuid === 'function' && process.getuid() !== 0) {
      return { ok: false, code: 'CREDENTIAL_READ_REQUIRES_ROOT_BRIDGE' };
    }
    const st = statSync(filePath);
    if (st.uid !== 0) return { ok: false, code: 'CREDENTIAL_NOT_ROOT_OWNED' };
    if ((st.mode & 0o077) !== 0) return { ok: false, code: 'CREDENTIAL_MODE_INVALID' };
  }
  return { ok: true, value: readFileSync(filePath, 'utf8').trim() };
}

function githubApiBase(env = process.env) {
  return env.TECP_S5_GITHUB_API_BASE || 'https://api.github.com';
}

function linearApiBase(env = process.env) {
  return env.TECP_S5_LINEAR_API_BASE || 'https://api.linear.app';
}

async function githubFetch(paths, pathname, { method = 'GET', body = null } = {}) {
  const cred = readRootCredential(credentialPath(paths, 'github-issues.token'), paths.isolated);
  if (!cred.ok) return cred;
  const res = await fetch(`${githubApiBase()}${pathname}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${cred.value}`,
      'Content-Type': 'application/json',
      'User-Agent': 'tecp-s5-bridge',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { raw: text }; }
  return { ok: res.ok, status: res.status, body: parsed };
}

async function linearFetch(paths, query, variables) {
  const cred = readRootCredential(credentialPath(paths, 'linear-api.key'), paths.isolated);
  if (!cred.ok) return cred;
  const res = await fetch(`${linearApiBase()}/graphql`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: cred.value,
    },
    body: JSON.stringify({ query, variables }),
  });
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

function inspectOwnerDecisionLog(paths, decisionId, taskId) {
  if (!decisionId || !existsSync(paths.decisionsLog)) return 'ABSENT';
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
}

function loadJson(file, fallback = null) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

async function reverifyOwnerAuthority(paths, request, { requireGrant = true } = {}) {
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
  const verified = verifyS5MissionGrant(grant, { allowReplay: true }, {
    consumedJtis: loadConsumedJtis(),
    revokedJtis: loadRevokedJtis(),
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
  if (freeze.baselineSha && freeze.baselineSha !== baseline.sourceCommitSha) {
    return deny('STALE_INSTALLATION_BASELINE');
  }
  const task = loadJson(path.join(dataDir, 'tasks', `${taskId}.json`), null);
  if (!task || task.taskId !== taskId) return deny('TASK_REQUIRED');
  if (task.pendingOwnerAuthorization === true || !task.ownerAuthorization) {
    return deny('PENDING_OWNER_AUTHORIZATION');
  }
  if (!task.ownerAuthorization.decisionId) return deny('BRIDGE_AUTHORITY_REQUIRED');
  if (decisionId !== task.ownerAuthorization.decisionId) {
    return deny('OWNER_DECISION_MISMATCH');
  }
  const logState = inspectOwnerDecisionLog(paths, task.ownerAuthorization.decisionId, taskId);
  if (logState === 'REJECTED') {
    return deny('OWNER_DECISION_REJECTED');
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
  if (receipt.executionAuthorized !== true || receipt.ownerDecisionId !== task.ownerAuthorization.decisionId) {
    return deny('MAILBOX_RECEIPT_NOT_OWNER_AUTHORIZED');
  }
  if (request.githubIssueId && String(request.githubIssueId) !== String(receipt.githubIssueId)) {
    return deny('ORIGINATING_MAILBOX_RECEIPT_MISMATCH');
  }
  if (logState !== 'AUTHORIZED') {
    recordVerifiedOwnerDecision(paths, task.ownerAuthorization.decisionId, taskId);
  }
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
    ownerDecisionId: task.ownerAuthorization.decisionId,
  };
}

export async function handleBridgeRequest(envelope = {}) {
  const paths = s5RuntimePaths();
  const peer = envelope.peer || {};
  const request = envelope.request || {};
  const peerUid = Number(peer.uid);
  if (!Number.isInteger(peerUid)) return deny('BRIDGE_CALLER_UNAUTHORIZED');
  if (slotPrincipalUids(paths).has(peerUid)) return deny('BRIDGE_CALLER_UNAUTHORIZED', { reason: 'SLOT_PRINCIPAL' });
  if (!allowedProvisioningUid(peerUid, paths)) return deny('BRIDGE_CALLER_UNAUTHORIZED');
  if (typeof request !== 'object' || !request.op) return deny('BRIDGE_REQUEST_SCHEMA_INVALID');
  if (request.requestId) {
    if (seenReplay(paths, request.requestId)) return deny('BRIDGE_REPLAY_REJECTED');
    recordReplay(paths, request.requestId);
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
      const body = String(issue.body || '');
      accepted.push({
        requestId: `gh-${issue.number}`,
        author,
        body,
        githubIssueId: String(issue.id),
        githubIssueNumber: issue.number,
        bodySha256: createHash('sha256').update(body, 'utf8').digest('hex'),
        confidentialityClass: 'PUBLIC_NON_SENSITIVE',
        edited: false,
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

  const auth = await reverifyOwnerAuthority(paths, request, { requireGrant: request.op !== 'POLL_MAILBOX' });
  if (!auth.ok) return auth.code ? auth : deny('BRIDGE_AUTHORITY_REQUIRED');

  if (request.op === 'GITHUB_SEARCH') {
    if (request.repository && request.repository !== 'sepehrraeisi/TitanGold') {
      return deny('REPOSITORY_BINDING_MISMATCH');
    }
    const listed = await githubFetch(paths, '/repos/sepehrraeisi/TitanGold/issues?state=all&per_page=50');
    if (!listed.ok) return deny(listed.code || 'GITHUB_SEARCH_FAILED');
    const issues = Array.isArray(listed.body) ? listed.body : [];
    const found = issues.find((issue) => String(issue.body || '').includes(request.marker || `TECP-TASK:${request.taskId}`)
      || String(issue.id) === String(request.githubIssueId || ''));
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
      url: `https://github.com/sepehrraeisi/TitanGold/issues/${(boundReceipt && boundReceipt.githubIssueNumber) || request.githubIssueNumber || ''}`.replace(/\/$/, ''),
      boundTaskId: request.taskId,
    });
  }

  if (request.op === 'LINEAR_SEARCH') {
    const linear = auth.linear || trustedLinearBinding(paths);
    if (!linear.ok) return deny(linear.code || 'LINEAR_TEAM_PROJECT_BINDING_REQUIRED');
    const searched = await linearFetch(
      paths,
      'query($term: String!) { searchIssues(term: $term) { nodes { id identifier url } } }',
      { term: request.marker },
    );
    if (!searched.ok) return deny(searched.code || 'LINEAR_SEARCH_FAILED');
    const nodes = searched.body && searched.body.data && searched.body.data.searchIssues
      ? searched.body.data.searchIssues.nodes
      : [];
    const found = nodes[0];
    if (!found) return sanitize({ found: false });
    return sanitize({ found: true, externalId: found.id, url: found.url || null });
  }

  if (request.op === 'LINEAR_CREATE') {
    const linear = auth.linear || trustedLinearBinding(paths);
    if (!linear.ok) return deny(linear.code || 'LINEAR_TEAM_PROJECT_BINDING_REQUIRED');
    const created = await linearFetch(
      paths,
      'mutation($teamId: String!, $projectId: String!, $title: String!, $description: String!) { issueCreate(input: { teamId: $teamId, projectId: $projectId, title: $title, description: $description }) { success issue { id url } } }',
      {
        teamId: linear.teamId,
        projectId: linear.projectId,
        title: request.title,
        description: `${request.body || ''}\n\n${request.marker || ''}`.trim(),
      },
    );
    if (!created.ok) return sanitize({ outcome: 'UNKNOWN' });
    const issue = created.body && created.body.data && created.body.data.issueCreate
      ? created.body.data.issueCreate.issue
      : null;
    if (!issue) return sanitize({ outcome: 'UNKNOWN' });
    return sanitize({ externalId: issue.id, url: issue.url || null });
  }

  if (request.op === 'DISPATCH_LAUNCH') {
    const launched = await launchAuthorizedSlotSession({ taskId: request.taskId });
    return sanitize(launched);
  }

  if (request.op === 'DELIVER_RESULT') {
    const receipt = auth.task && auth.task.mailboxRequestId
      ? loadJson(path.join(paths.dataDir, 'mailbox', `${auth.task.mailboxRequestId}.json`), null)
      : null;
    const originatingId = request.githubIssueId || (receipt && receipt.githubIssueId);
    if (!originatingId) return deny('ORIGINATING_MAILBOX_RECEIPT_REQUIRED');
    if (receipt && receipt.githubIssueId && String(receipt.githubIssueId) !== String(originatingId)) {
      return deny('ORIGINATING_MAILBOX_RECEIPT_MISMATCH');
    }
    const published = await githubFetch(
      paths,
      `/repos/sepehrraeisi/TitanGold/issues/${(receipt && receipt.githubIssueNumber) || request.githubIssueNumber || originatingId}/comments`,
      { method: 'POST', body: { body: JSON.stringify(request.result || {}) } },
    );
    if (!published.ok) return deny(published.code || 'DELIVERY_UNKNOWN_OUTCOME');
    return sanitize({
      ok: true,
      code: 'RESULT_PUBLISHED',
      commentId: published.body && published.body.id ? String(published.body.id) : null,
    });
  }

  if (request.op === 'ARCHIVE_EVIDENCE') {
    return sanitize(archiveEvidenceCustody({ taskId: request.taskId || null }));
  }

  if (request.op === 'CORRELATE') {
    return sanitize({ ok: true, code: 'CORRELATE_AUTHORIZED' });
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

if (isDirect) {
  const raw = await readStdin();
  if (Buffer.byteLength(raw) > BRIDGE_MAX_REQUEST_BYTES) {
    process.stdout.write(`${JSON.stringify(deny('BRIDGE_REQUEST_TOO_LARGE'))}\n`);
    process.exit(0);
  }
  let envelope;
  try {
    envelope = JSON.parse(raw || '{}');
  } catch {
    process.stdout.write(`${JSON.stringify(deny('BRIDGE_REQUEST_SCHEMA_INVALID'))}\n`);
    process.exit(0);
  }
  const result = await handleBridgeRequest(envelope);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
