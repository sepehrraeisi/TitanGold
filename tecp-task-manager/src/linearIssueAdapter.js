/**
 * Offline Linear issue adapter.
 * Live writes remain forbidden in this implementation mission.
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

export const LINEAR_ADAPTER_MODE = 'OFFLINE_FIXTURE_OR_DISABLED_LIVE';

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function linearCorrelationMarker(taskId) {
  return `TECP-TASK:${taskId}`;
}

export function createLinearIssueAdapter({
  dataDir,
  transport,
  liveWriteEnabled = false,
  operationalAuthority = null,
} = {}) {
  if (!dataDir) throw new Error('linear adapter requires dataDir');
  if (!transport || typeof transport.searchByMarker !== 'function') {
    throw new Error('linear adapter requires fixture or injected transport');
  }

  async function syncTaskIssue({ task, title, body } = {}) {
    if (!task || !task.taskId) return { ok: false, code: 'TASK_REQUIRED' };
    if (liveWriteEnabled === true && !operationalAuthority) {
      return { ok: false, code: 'BOOLEAN_OR_ENV_LIVE_WRITE_AUTHORITY' };
    }
    if (transport.kind === 'LINEAR_LIVE_TRANSPORT') {
      if (!operationalAuthority || operationalAuthority.kind !== 'TECP_S5_OPERATIONAL_AUTHORITY_V1') {
        return { ok: false, code: 'OPERATIONAL_AUTHORITY_REQUIRED' };
      }
      if (!operationalAuthority.linearTeamId || !operationalAuthority.linearProjectId) {
        return { ok: false, code: 'LINEAR_TEAM_PROJECT_BINDING_REQUIRED' };
      }
    }
    const marker = linearCorrelationMarker(task.taskId);
    const pending = (await listMutations(dataDir, { taskId: task.taskId }))
      .find((row) => row.target === 'LINEAR' && row.correlationKey === marker);
    if (pending && (pending.state === 'UNKNOWN_OUTCOME' || pending.state === 'MUTATION_ATTEMPTED')) {
      const reconciled = await transport.searchByMarker({ marker });
      if (reconciled && reconciled.found) {
        const done = await reconcileMutation(dataDir, pending.mutationId, {
          foundExternalId: reconciled.externalId,
        });
        return {
          ok: true,
          code: 'RECONCILED',
          mutation: done.mutation,
          correlation: {
            provider: 'LINEAR',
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
        note: 'blind Linear create retry is forbidden',
      };
    }

    const existing = await transport.searchByMarker({ marker });
    if (existing && existing.ok === false) {
      return { ok: false, code: existing.code || 'LINEAR_SEARCH_FAILED' };
    }
    if (existing && existing.found) {
      if (!existing.externalId) {
        return { ok: false, code: 'LINEAR_CORRELATION_EXTERNAL_ID_REQUIRED' };
      }
      return {
        ok: true,
        code: 'DEDUPLICATED',
        correlation: {
          provider: 'LINEAR',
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
      target: 'LINEAR',
      operation: 'CREATE_ISSUE',
      correlationKey: marker,
      payloadDigest: digest({ title, body, marker }),
    });
    if (!intent.ok) return intent;
    await markAttempted(dataDir, intent.mutation.mutationId);
    try {
      const created = await transport.createIssue({
        title: title || task.goal,
        body: `${body || task.goal}\n\n${marker}`,
        marker,
      });
      if (created && created.ok === false) {
        const unknown = await markUnknown(dataDir, intent.mutation.mutationId, {
          note: created.code || 'Linear create denied',
        });
        return { ok: false, code: created.code || 'LINEAR_CREATE_DENIED', mutation: unknown.mutation };
      }
      if (!created || created.outcome === 'UNKNOWN' || !created.externalId) {
        const unknown = await markUnknown(dataDir, intent.mutation.mutationId, {
          note: 'Linear create outcome unknown',
        });
        return { ok: false, code: 'UNKNOWN_OUTCOME', mutation: unknown.mutation };
      }
      await markSucceeded(dataDir, intent.mutation.mutationId, { externalId: created.externalId });
      return {
        ok: true,
        code: 'CREATED',
        correlation: {
          provider: 'LINEAR',
          marker,
          externalId: created.externalId,
          url: created.url || null,
          boundTaskId: task.taskId,
        },
      };
    } catch (err) {
      const unknown = await markUnknown(dataDir, intent.mutation.mutationId, {
        note: err && err.message ? err.message : 'Linear create threw',
      });
      return { ok: false, code: 'UNKNOWN_OUTCOME', mutation: unknown.mutation };
    }
  }

  return { syncTaskIssue, mode: LINEAR_ADAPTER_MODE };
}

export function createFixtureLinearTransport(seed = []) {
  const issues = [...seed];
  return {
    kind: 'LINEAR_FIXTURE_TRANSPORT',
    async searchByMarker({ marker }) {
      const found = issues.find((issue) => issue.marker === marker);
      return found
        ? { found: true, externalId: found.externalId, url: found.url }
        : { found: false };
    },
    async createIssue({ marker, title }) {
      if (this.failUnknownOnce) {
        this.failUnknownOnce = false;
        return { outcome: 'UNKNOWN' };
      }
      const issue = {
        marker,
        title,
        externalId: `lin-${issues.length + 1}`,
        url: `https://linear.example/issue/${issues.length + 1}`,
      };
      issues.push(issue);
      return issue;
    },
    dump() {
      return issues.map((issue) => ({ ...issue }));
    },
  };
}
