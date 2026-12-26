/**
 * Offline GitHub issue adapter.
 * Live writes are disabled unless a separately authorized operational gate
 * enables them. Fixture transports are required for offline QA.
 */

import { createHash } from 'node:crypto';
import {
  recordIntent,
  markAttempted,
  markSucceeded,
  markUnknown,
  reconcileMutation,
  listMutations,
} from './outboundMutation.js';

export const GITHUB_ADAPTER_MODE = 'OFFLINE_FIXTURE_OR_DISABLED_LIVE';

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function githubCorrelationMarker(taskId) {
  return `TECP-TASK:${taskId}`;
}

export function createGithubIssueAdapter({
  dataDir,
  transport,
  liveWriteEnabled = false,
  operationalAuthority = null,
} = {}) {
  if (!dataDir) throw new Error('github adapter requires dataDir');
  if (!transport || typeof transport.searchByMarker !== 'function') {
    throw new Error('github adapter requires fixture or injected transport');
  }

  async function syncTaskIssue({ task, title, body } = {}) {
    if (!task || !task.taskId) return { ok: false, code: 'TASK_REQUIRED' };
    if (liveWriteEnabled === true && !operationalAuthority) {
      return { ok: false, code: 'BOOLEAN_OR_ENV_LIVE_WRITE_AUTHORITY' };
    }
    if (transport.kind === 'GITHUB_LIVE_TRANSPORT') {
      if (!operationalAuthority || operationalAuthority.kind !== 'TECP_S5_OPERATIONAL_AUTHORITY_V1') {
        return { ok: false, code: 'OPERATIONAL_AUTHORITY_REQUIRED' };
      }
      if (operationalAuthority.githubIssueId && typeof transport.bindOriginatingIssue === 'function') {
        const bound = await transport.bindOriginatingIssue({
          githubIssueId: operationalAuthority.githubIssueId,
          taskId: task.taskId,
        });
        if (!bound || bound.ok === false) {
          return { ok: false, code: bound && bound.code ? bound.code : 'ORIGINATING_MAILBOX_RECEIPT_REQUIRED' };
        }
        return {
          ok: true,
          code: 'BOUND_ORIGINATING_ISSUE',
          correlation: {
            provider: 'GITHUB',
            marker: githubCorrelationMarker(task.taskId),
            externalId: bound.externalId || operationalAuthority.githubIssueId,
            url: bound.url || null,
            boundTaskId: task.taskId,
            originatingMailboxIssue: true,
          },
        };
      }
      return { ok: false, code: 'ORIGINATING_MAILBOX_RECEIPT_REQUIRED' };
    }
    const marker = githubCorrelationMarker(task.taskId);
    const pending = (await listMutations(dataDir, { taskId: task.taskId }))
      .find((row) => row.target === 'GITHUB' && row.correlationKey === marker);
    if (pending && (pending.state === 'UNKNOWN_OUTCOME' || pending.state === 'MUTATION_ATTEMPTED')) {
      const reconciled = await transport.searchByMarker({ marker, repository: task.repository });
      if (reconciled && reconciled.found) {
        const done = await reconcileMutation(dataDir, pending.mutationId, {
          foundExternalId: reconciled.externalId,
        });
        return {
          ok: true,
          code: 'RECONCILED',
          mutation: done.mutation,
          correlation: {
            provider: 'GITHUB',
            marker,
            externalId: reconciled.externalId,
            url: reconciled.url || null,
            boundTaskId: task.taskId,
          },
        };
      }
      return {
        ok: false,
        code: 'UNKNOWN_OUTCOME_UNRESOLVED',
        mutation: pending,
        note: 'blind GitHub create retry is forbidden',
      };
    }

    const existing = await transport.searchByMarker({ marker, repository: task.repository });
    if (existing && existing.found) {
      return {
        ok: true,
        code: 'DEDUPLICATED',
        correlation: {
          provider: 'GITHUB',
          marker,
          externalId: existing.externalId,
          url: existing.url || null,
          boundTaskId: task.taskId,
        },
      };
    }

    const intent = await recordIntent({
      dataDir,
      taskId: task.taskId,
      target: 'GITHUB',
      operation: 'CREATE_ISSUE',
      correlationKey: marker,
      payloadDigest: digest({ title, body, marker }),
    });
    if (!intent.ok) return intent;
    await markAttempted(dataDir, intent.mutation.mutationId);
    try {
      const created = await transport.createIssue({
        repository: task.repository,
        title: title || task.goal,
        body: `${body || task.goal}\n\n${marker}`,
        marker,
      });
      if (!created || created.outcome === 'UNKNOWN') {
        const unknown = await markUnknown(dataDir, intent.mutation.mutationId, {
          note: 'GitHub create outcome unknown',
        });
        return { ok: false, code: 'UNKNOWN_OUTCOME', mutation: unknown.mutation };
      }
      await markSucceeded(dataDir, intent.mutation.mutationId, { externalId: created.externalId });
      return {
        ok: true,
        code: 'CREATED',
        correlation: {
          provider: 'GITHUB',
          marker,
          externalId: created.externalId,
          url: created.url || null,
          boundTaskId: task.taskId,
        },
      };
    } catch (err) {
      const unknown = await markUnknown(dataDir, intent.mutation.mutationId, {
        note: err && err.message ? err.message : 'GitHub create threw',
      });
      return { ok: false, code: 'UNKNOWN_OUTCOME', mutation: unknown.mutation };
    }
  }

  return { syncTaskIssue, mode: GITHUB_ADAPTER_MODE };
}

export function createFixtureGithubTransport(seed = []) {
  const issues = [...seed];
  return {
    kind: 'GITHUB_FIXTURE_TRANSPORT',
    async searchByMarker({ marker }) {
      const found = issues.find((issue) => issue.marker === marker);
      return found
        ? { found: true, externalId: found.externalId, url: found.url }
        : { found: false };
    },
    async createIssue({ marker, title }) {
      if (this.failUnknownOnce) {
        this.failUnknownOnce = false;
        issues.push({
          marker,
          title,
          externalId: `gh-unknown-${issues.length + 1}`,
          url: null,
          hiddenUntilReconcile: true,
        });
        return { outcome: 'UNKNOWN' };
      }
      const issue = {
        marker,
        title,
        externalId: `gh-${issues.length + 1}`,
        url: `https://github.example/issues/${issues.length + 1}`,
      };
      issues.push(issue);
      return issue;
    },
    dump() {
      return issues.map((issue) => ({ ...issue }));
    },
  };
}
