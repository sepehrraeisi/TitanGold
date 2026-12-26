/**
 * Non-secret Linear live transport client.
 * Talks only to the root bridge socket. Does not load credentials.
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

export function createLinearLiveTransport({
  authority = null,
  env = process.env,
} = {}) {
  return {
    kind: 'LINEAR_LIVE_TRANSPORT',
    async searchByMarker({ marker }) {
      return bridgeRequest({
        op: 'LINEAR_SEARCH',
        marker,
        teamId: authority && authority.linearTeamId,
        projectId: authority && authority.linearProjectId,
        taskId: authority && authority.taskId,
        ownerDecisionId: authority && authority.ownerDecisionId,
        grantJti: authority && authority.grantId,
        mailboxRequestId: authority && authority.mailboxRequestId,
      }, { socketPath: bridgeSocketPath(env) });
    },
    async createIssue({ title, body, marker }) {
      return bridgeRequest({
        op: 'LINEAR_CREATE',
        title,
        body,
        marker,
        teamId: authority && authority.linearTeamId,
        projectId: authority && authority.linearProjectId,
        taskId: authority && authority.taskId,
        ownerDecisionId: authority && authority.ownerDecisionId,
        grantJti: authority && authority.grantId,
        mailboxRequestId: authority && authority.mailboxRequestId,
      }, { socketPath: bridgeSocketPath(env) });
    },
  };
}
