/**
 * Non-secret GitHub live transport client.
 * Talks only to the root bridge socket. Does not load credentials.
 */

import net from 'node:net';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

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

export function bridgeRequest(request, { socketPath = bridgeSocketPath(), timeoutMs = 15_000 } = {}) {
  return new Promise((resolve) => {
    if (!socketPath || !existsSync(socketPath)) {
      resolve({ ok: false, code: 'BRIDGE_HELPER_ABSENT' });
      return;
    }
    const payload = {
      ...request,
      requestId: request.requestId || randomUUID(),
    };
    const socket = net.createConnection(socketPath);
    let buf = '';
    const timer = setTimeout(() => {
      socket.destroy();
      resolve({ ok: false, code: 'BRIDGE_TIMEOUT_UNKNOWN', note: 'bridge timeout' });
    }, timeoutMs);
    socket.on('connect', () => {
      socket.write(`${JSON.stringify(payload)}\n`);
    });
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (buf.includes('\n')) {
        clearTimeout(timer);
        socket.end();
        try {
          resolve(JSON.parse(buf.split('\n')[0]));
        } catch {
          resolve({ ok: false, code: 'BRIDGE_RESPONSE_MALFORMED' });
        }
      }
    });
    socket.on('error', () => {
      clearTimeout(timer);
      resolve({ ok: false, code: 'BRIDGE_HELPER_ABSENT' });
    });
  });
}

export function createGithubLiveTransport({
  authority = null,
  env = process.env,
} = {}) {
  return {
    kind: 'GITHUB_LIVE_TRANSPORT',
    async searchByMarker({ marker, repository }) {
      return bridgeRequest({
        op: 'GITHUB_SEARCH',
        marker,
        repository: repository || 'sepehrraeisi/TitanGold',
        taskId: authority && authority.taskId,
        ownerDecisionId: authority && authority.ownerDecisionId,
        grantJti: authority && authority.grantId,
        mailboxRequestId: authority && authority.mailboxRequestId,
        githubIssueId: authority && authority.githubIssueId,
      }, { socketPath: bridgeSocketPath(env) });
    },
    async createIssue({ repository, title, body, marker }) {
      return bridgeRequest({
        op: 'GITHUB_CREATE',
        repository: repository || 'sepehrraeisi/TitanGold',
        title,
        body,
        marker,
        taskId: authority && authority.taskId,
        ownerDecisionId: authority && authority.ownerDecisionId,
        grantJti: authority && authority.grantId,
        mailboxRequestId: authority && authority.mailboxRequestId,
      }, { socketPath: bridgeSocketPath(env) });
    },
    async bindOriginatingIssue({ githubIssueId, taskId }) {
      return bridgeRequest({
        op: 'GITHUB_BIND_ORIGIN',
        githubIssueId,
        taskId: taskId || (authority && authority.taskId),
        ownerDecisionId: authority && authority.ownerDecisionId,
        grantJti: authority && authority.grantId,
        mailboxRequestId: authority && authority.mailboxRequestId,
      }, { socketPath: bridgeSocketPath(env) });
    },
  };
}
