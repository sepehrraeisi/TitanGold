/**
 * Non-secret mailbox bridge client.
 * Requests root poll/publish. Does not itself poll GitHub or load credentials.
 */

import { bridgeRequest } from './githubLiveTransport.js';

function bridgeSocketPath(env = process.env) {
  if (typeof env.TECP_S5_BRIDGE_SOCKET === 'string' && env.TECP_S5_BRIDGE_SOCKET.trim()) {
    return env.TECP_S5_BRIDGE_SOCKET.trim();
  }
  if (env.TECP_S5_ISOLATED_TEST === '1' && env.TECP_S5_TEST_ROOT) {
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
    async publishResult({
      taskId,
      mailboxRequestId,
      ownerDecisionId,
      grantJti,
      githubIssueId,
      result,
    } = {}) {
      return bridgeRequest({
        op: 'DELIVER_RESULT',
        taskId,
        mailboxRequestId,
        ownerDecisionId,
        grantJti,
        githubIssueId,
        result,
      }, { socketPath: bridgeSocketPath(env) });
    },
    async dispatchLaunch({
      taskId,
      ownerDecisionId,
      grantJti,
      mailboxRequestId,
    } = {}) {
      return bridgeRequest({
        op: 'DISPATCH_LAUNCH',
        taskId,
        ownerDecisionId,
        grantJti,
        mailboxRequestId,
      }, { socketPath: bridgeSocketPath(env) });
    },
    async archiveEvidence({ taskId, ownerDecisionId, grantJti } = {}) {
      return bridgeRequest({
        op: 'ARCHIVE_EVIDENCE',
        taskId,
        ownerDecisionId,
        grantJti,
      }, { socketPath: bridgeSocketPath(env) });
    },
  };
}
