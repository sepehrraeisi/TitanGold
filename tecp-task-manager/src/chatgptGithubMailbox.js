/**
 * Candidate ChatGPT-TECP GitHub mailbox.
 * Public GitHub transport is not execution authority and is not an established bridge.
 * An allowlisted GitHub account proves account origin only, never ChatGPT origin.
 */

import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/i,
  /ghp_[A-Za-z0-9]{20,}/,
  /lin_api_[A-Za-z0-9]+/,
  /(api[_-]?key|authorization|bearer)\s*[:=]\s*\S+/i,
];

function requestPath(dataDir, requestId) {
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(requestId)) {
    throw new Error('INVALID_MAILBOX_REQUEST_ID');
  }
  return path.join(dataDir, 'mailbox', `${requestId}.json`);
}

function hashBody(body) {
  return createHash('sha256').update(String(body || ''), 'utf8').digest('hex');
}

export function sanitizeMailboxResult(result) {
  const text = JSON.stringify(result ?? {});
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.test(text)) {
      return {
        ok: false,
        code: 'SANITIZED_RESULT_BLOCKED',
        result: { summary: 'Result withheld because it contained secret-like material' },
      };
    }
  }
  return { ok: true, code: 'OK', result };
}

export function createChatgptGithubMailbox({
  dataDir,
  allowlistedAuthors = [],
  publicTransport = true,
} = {}) {
  if (!dataDir) throw new Error('mailbox requires dataDir');

  async function load(requestId) {
    try {
      return JSON.parse(await fsp.readFile(requestPath(dataDir, requestId), 'utf8'));
    } catch (err) {
      if (err && err.code === 'ENOENT') return null;
      throw err;
    }
  }

  async function save(record) {
    await fsp.mkdir(path.join(dataDir, 'mailbox'), { recursive: true, mode: 0o700 });
    const file = requestPath(dataDir, record.requestId);
    const tmp = `${file}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    await fsp.rename(tmp, file);
    return record;
  }

  async function submit({
    requestId,
    author,
    body,
    confidentialityClass = 'PUBLIC_NON_SENSITIVE',
    edited = false,
    commentAuthor = null,
    githubIssueId = null,
    githubIssueNumber = null,
  } = {}) {
    if (!requestId || !author || typeof body !== 'string') {
      return { ok: false, code: 'MAILBOX_REQUEST_INCOMPLETE' };
    }
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(requestId)) {
      return { ok: false, code: 'INVALID_MAILBOX_REQUEST_ID' };
    }
    if (!allowlistedAuthors.includes(author)) {
      return { ok: false, code: 'UNAUTHORIZED_AUTHOR' };
    }
    if (commentAuthor && !allowlistedAuthors.includes(commentAuthor)) {
      return { ok: false, code: 'UNAUTHORIZED_COMMENT' };
    }
    if (edited === true) {
      return { ok: false, code: 'REQUEST_EDIT_REJECTED_IMMUTABLE_BINDING' };
    }
    if (publicTransport && confidentialityClass === 'CONFIDENTIAL') {
      return {
        ok: false,
        code: 'CONFIDENTIAL_REQUEST_REQUIRES_PRIVATE_TRANSPORT',
      };
    }
    const existing = await load(requestId);
    const bodySha256 = hashBody(body);
    if (existing) {
      if (existing.bodySha256 !== bodySha256 || existing.author !== author) {
        return { ok: false, code: 'IMMUTABLE_REQUEST_BINDING_VIOLATION' };
      }
      return { ok: false, code: 'REPLAY_REJECTED', request: existing };
    }
    const record = {
      requestId,
      author,
      bodySha256,
      confidentialityClass,
      submittedAtMs: Date.now(),
      submissionAuthorized: true,
      executionAuthorized: false,
      chatgptOriginProven: false,
      allowlistedGithubIdentityProvesChatgptOrigin: false,
      githubIssueId: githubIssueId || null,
      githubIssueNumber: githubIssueNumber || null,
      githubReceiptBound: Boolean(githubIssueId),
      bridgeEstablished: false,
      transport: publicTransport ? 'PUBLIC_GITHUB_MAILBOX_CANDIDATE' : 'PRIVATE_TRANSPORT',
      ownerDecisionId: null,
      executionGrantId: null,
      status: 'SUBMITTED_NOT_EXECUTABLE',
    };
    await save(record);
    return { ok: true, code: 'SUBMITTED_NOT_EXECUTABLE', request: record };
  }

  async function authorizeExecution({
    requestId,
    ownerDecision,
    executionGrant,
  } = {}) {
    const existing = await load(requestId);
    if (!existing) return { ok: false, code: 'REQUEST_NOT_FOUND' };
    if (!ownerDecision || ownerDecision.ok !== true) {
      return { ok: false, code: 'OWNER_DECISION_REQUIRED' };
    }
    if (!executionGrant || executionGrant.valid !== true || !executionGrant.grantId) {
      return { ok: false, code: 'EXECUTION_GRANT_REQUIRED' };
    }
    const next = {
      ...existing,
      executionAuthorized: true,
      ownerDecisionId: ownerDecision.decisionId,
      executionGrantId: executionGrant.grantId,
      status: 'EXECUTION_AUTHORIZED',
    };
    await save(next);
    return { ok: true, code: 'EXECUTION_AUTHORIZED', request: next };
  }

  async function deliverResult({ requestId, result, deliveryId = null } = {}) {
    const existing = await load(requestId);
    if (!existing) return { ok: false, code: 'REQUEST_NOT_FOUND' };
    if (existing.executionAuthorized !== true) {
      return { ok: false, code: 'RESULT_DELIVERY_REQUIRES_EXECUTION_AUTHORIZATION' };
    }
    const resolvedDeliveryId = deliveryId || `delivery:${requestId}`;
    if (existing.status === 'RESULT_DELIVERED_SANITIZED') {
      if (!existing.deliveryId || existing.deliveryId === resolvedDeliveryId) {
        return { ok: true, code: 'IDEMPOTENT_DELIVERY_REPLAY', request: existing };
      }
      return { ok: false, code: 'DELIVERY_REPLAY_REJECTED', request: existing };
    }
    if (existing.deliveryAttempt && existing.deliveryAttempt.state === 'UNKNOWN_OUTCOME') {
      if (existing.result) {
        const reconciled = {
          ...existing,
          status: 'RESULT_DELIVERED_SANITIZED',
          deliveryId: existing.deliveryId || resolvedDeliveryId,
          deliveryAttempt: {
            ...existing.deliveryAttempt,
            state: 'RECONCILED',
            reconciledAtMs: Date.now(),
          },
        };
        await save(reconciled);
        return { ok: true, code: 'DELIVERY_RECONCILED', request: reconciled };
      }
      return {
        ok: false,
        code: 'DELIVERY_UNKNOWN_OUTCOME_UNRESOLVED',
        request: existing,
        note: 'blind mailbox result retry is forbidden until the prior delivery is reconciled',
      };
    }
    const sanitized = sanitizeMailboxResult(result);
    if (!sanitized.ok) return sanitized;
    const pending = {
      ...existing,
      deliveryId: resolvedDeliveryId,
      deliveryAttempt: {
        deliveryId: resolvedDeliveryId,
        state: 'ATTEMPTED',
        atMs: Date.now(),
      },
    };
    await save(pending);
    try {
      const next = {
        ...pending,
        status: 'RESULT_DELIVERED_SANITIZED',
        result: sanitized.result,
        githubPublication: result && result.githubPublication ? result.githubPublication : null,
        deliveryAttempt: {
          deliveryId: resolvedDeliveryId,
          state: 'DELIVERED',
          atMs: Date.now(),
        },
      };
      await save(next);
      return { ok: true, code: 'RESULT_DELIVERED_SANITIZED', request: next };
    } catch (err) {
      const unknown = {
        ...pending,
        deliveryAttempt: {
          deliveryId: resolvedDeliveryId,
          state: 'UNKNOWN_OUTCOME',
          atMs: Date.now(),
          note: err && err.message ? err.message : 'mailbox delivery outcome unknown',
        },
      };
      try { await save(unknown); } catch { /* durable unknown remains best-effort */ }
      return { ok: false, code: 'DELIVERY_UNKNOWN_OUTCOME', request: unknown };
    }
  }

  return {
    submit,
    authorizeExecution,
    deliverResult,
    load,
    bridgeEstablished: false,
  };
}
