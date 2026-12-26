/**
 * Non-secret mailbox bridge client.
 * Requests root poll/publish. Does not itself poll GitHub or load credentials.
 */

import { bridgeRequest } from './githubLiveTransport.js';

function isolatedTestBoundary(env = process.env) {
  return env.TECP_S5_ISOLATED_TEST === '1'
    && String(env.TECP_S5_TEST_ROOT || '').startsWith('/tmp');
}

function bridgeSocketPath(env = process.env) {
  if (isolatedTestBoundary(env) && typeof env.TECP_S5_BRIDGE_SOCKET === 'string' && env.TECP_S5_BRIDGE_SOCKET.trim()) {
    return env.TECP_S5_BRIDGE_SOCKET.trim();
  }
  if (isolatedTestBoundary(env) && env.TECP_S5_TEST_ROOT) {
    return `${env.TECP_S5_TEST_ROOT.replace(/\/$/, '')}/bridge.sock`;
  }
  return '/var/lib/tecp-s5/bridge.sock';
}

export function createGithubMailboxBridge({ env = process.env } = {}) {
  return {
    kind: 'GITHUB_MAILBOX_BRIDGE_CLIENT',
    async pollMailbox() {
      return bridgeRequest({ op: 'POLL_MAILBOX' }, { socketPath: bridgeSocketPath(env) });
    },
    async ingestMailbox(issue = {}) {
      return bridgeRequest({
        op: 'INGEST_MAILBOX',
        githubIssueId: issue.githubIssueId,
        githubIssueNumber: issue.githubIssueNumber,
      }, { socketPath: bridgeSocketPath(env) });
    },
    async recordOwnerResult({
      taskId,
      ownerDecisionId,
      authorizeDecisionId,
      ownerDecision,
      grantJti,
      mailboxRequestId,
      sessionToken,
    } = {}) {
      return bridgeRequest({
        op: 'RECORD_OWNER_RESULT',
        taskId,
        ownerDecisionId,
        authorizeDecisionId,
        ownerDecision,
        grantJti,
        mailboxRequestId,
        sessionToken,
      }, { socketPath: bridgeSocketPath(env) });
    },
    async recordOwnerDecision({
      taskId,
      ownerDecisionId,
      ownerDecision,
      grantJti,
      mailboxRequestId,
      sessionToken,
    } = {}) {
      return bridgeRequest({
        op: 'RECORD_OWNER_DECISION',
        taskId,
        ownerDecisionId,
        ownerDecision,
        grantJti,
        mailboxRequestId,
        sessionToken,
      }, { socketPath: bridgeSocketPath(env) });
    },
    async publishResult({
      taskId,
      mailboxRequestId,
      ownerDecision,
      ownerDecisionId,
      grantJti,
      githubIssueId,
      sessionToken,
      result,
    } = {}) {
      return bridgeRequest({
        op: 'DELIVER_RESULT',
        taskId,
        mailboxRequestId,
        ownerDecision,
        ownerDecisionId,
        grantJti,
        githubIssueId,
        sessionToken,
        result,
      }, { socketPath: bridgeSocketPath(env) });
    },
    async dispatchLaunch({
      taskId,
      ownerDecisionId,
      ownerDecision,
      grantJti,
      mailboxRequestId,
      sessionToken,
    } = {}) {
      return bridgeRequest({
        op: 'DISPATCH_LAUNCH',
        taskId,
        ownerDecisionId,
        ownerDecision,
        grantJti,
        mailboxRequestId,
        sessionToken,
      }, { socketPath: bridgeSocketPath(env) });
    },
    async archiveEvidence({ taskId, ownerDecision, ownerDecisionId, grantJti, sessionToken } = {}) {
      return bridgeRequest({
        op: 'ARCHIVE_EVIDENCE',
        taskId,
        ownerDecision,
        ownerDecisionId,
        grantJti,
        sessionToken,
      }, { socketPath: bridgeSocketPath(env) });
    },
    async verifyAuthority() {
      return bridgeRequest({ op: 'VERIFY_AUTHORITY' }, { socketPath: bridgeSocketPath(env) });
    },
    async observe() {
      return bridgeRequest({ op: 'OBSERVE' }, { socketPath: bridgeSocketPath(env) });
    },
    async correlate({ taskId, ownerDecision, ownerDecisionId, grantJti, mailboxRequestId, sessionToken } = {}) {
      return bridgeRequest({
        op: 'CORRELATE',
        taskId,
        ownerDecision,
        ownerDecisionId,
        grantJti,
        mailboxRequestId,
        sessionToken,
      }, { socketPath: bridgeSocketPath(env) });
    },
    async acceptResult({ taskId, ownerDecision, ownerDecisionId, authorizeDecisionId, grantJti, sessionToken, acknowledgement } = {}) {
      return bridgeRequest({
        op: 'ACCEPT_RESULT',
        taskId,
        ownerDecision,
        ownerDecisionId,
        authorizeDecisionId,
        grantJti,
        sessionToken,
        acknowledgement,
      }, { socketPath: bridgeSocketPath(env) });
    },
    async rejectResult({ taskId, ownerDecision, ownerDecisionId, authorizeDecisionId, grantJti, sessionToken, reason } = {}) {
      return bridgeRequest({
        op: 'REJECT_RESULT',
        taskId,
        ownerDecision,
        ownerDecisionId,
        authorizeDecisionId,
        grantJti,
        sessionToken,
        reason,
      }, { socketPath: bridgeSocketPath(env) });
    },
    async controlledStop({ taskId, ownerDecision, ownerDecisionId, grantJti, sessionToken } = {}) {
      return bridgeRequest({
        op: 'CONTROLLED_STOP',
        taskId,
        ownerDecision,
        ownerDecisionId,
        grantJti,
        sessionToken,
      }, { socketPath: bridgeSocketPath(env) });
    },
    async recoverTask({ taskId, ownerDecision, ownerDecisionId, grantJti, sessionToken, reason } = {}) {
      return bridgeRequest({
        op: 'RECOVER_TASK',
        taskId,
        ownerDecision,
        ownerDecisionId,
        grantJti,
        sessionToken,
        reason,
      }, { socketPath: bridgeSocketPath(env) });
    },
    async setPriority({ taskId, priority, ownerDecision, ownerDecisionId, grantJti, sessionToken } = {}) {
      return bridgeRequest({
        op: 'SET_PRIORITY',
        taskId,
        priority,
        ownerDecision,
        ownerDecisionId,
        grantJti,
        sessionToken,
      }, { socketPath: bridgeSocketPath(env) });
    },
  };
}
