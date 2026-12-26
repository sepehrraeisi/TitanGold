import assert from 'node:assert/strict';
import test from 'node:test';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createLinearIssueAdapter,
  createFixtureLinearTransport,
} from '../src/linearIssueAdapter.js';
import { createLinearLiveTransport } from '../src/linearLiveTransport.js';

test('linear adapter deduplicates and refuses boolean live writes', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'tecp-lin-'));
  try {
    const transport = createFixtureLinearTransport();
    const adapter = createLinearIssueAdapter({ dataDir: dir, transport });
    const task = { taskId: 'task-l', goal: 'offline linear' };
    const first = await adapter.syncTaskIssue({ task });
    assert.equal(first.code, 'CREATED');
    const second = await adapter.syncTaskIssue({ task });
    assert.equal(second.code, 'DEDUPLICATED');
    const live = createLinearIssueAdapter({ dataDir: dir, transport, liveWriteEnabled: true });
    const denied = await live.syncTaskIssue({ task: { taskId: 'task-l2', goal: 'x' } });
    assert.equal(denied.code, 'BOOLEAN_OR_ENV_LIVE_WRITE_AUTHORITY');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('unknown linear create does not blindly retry', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'tecp-lin-'));
  try {
    const transport = createFixtureLinearTransport();
    transport.failUnknownOnce = true;
    const adapter = createLinearIssueAdapter({ dataDir: dir, transport });
    const task = { taskId: 'task-lu', goal: 'offline' };
    const unknown = await adapter.syncTaskIssue({ task });
    assert.equal(unknown.code, 'UNKNOWN_OUTCOME');
    const unresolved = await adapter.syncTaskIssue({ task });
    assert.equal(unresolved.code, 'UNKNOWN_OUTCOME_UNRESOLVED');
    assert.equal(transport.dump().length, 0);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('verified Linear authority requires team and project binding', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'tecp-lin-'));
  try {
    const deniedTeam = createLinearIssueAdapter({
      dataDir: dir,
      transport: createLinearLiveTransport({}),
      operationalAuthority: { kind: 'TECP_S5_OPERATIONAL_AUTHORITY_V1' },
    });
    const missingTeam = await deniedTeam.syncTaskIssue({ task: { taskId: 'task-lt', goal: 'x' } });
    assert.equal(missingTeam.code, 'LINEAR_TEAM_PROJECT_BINDING_REQUIRED');
    const noAuth = createLinearIssueAdapter({
      dataDir: dir,
      transport: createLinearLiveTransport({}),
    });
    const missingAuth = await noAuth.syncTaskIssue({ task: { taskId: 'task-lt2', goal: 'x' } });
    assert.equal(missingAuth.code, 'OPERATIONAL_AUTHORITY_REQUIRED');
    const live = createLinearIssueAdapter({
      dataDir: dir,
      transport: createLinearLiveTransport({
        authority: {
          kind: 'TECP_S5_OPERATIONAL_AUTHORITY_V1',
          taskId: 'task-lt3',
          linearTeamId: 'team-1',
          linearProjectId: 'project-1',
          ownerDecisionId: 'd1',
          grantId: 'g1',
          mailboxRequestId: 'gh-11',
        },
      }),
      operationalAuthority: {
        kind: 'TECP_S5_OPERATIONAL_AUTHORITY_V1',
        linearTeamId: 'team-1',
        linearProjectId: 'project-1',
      },
    });
    const absent = await live.syncTaskIssue({ task: { taskId: 'task-lt3', goal: 'x' } });
    assert.equal(absent.ok, false);
    assert.notEqual(absent.code, 'CREATED');
    assert.equal(absent.correlation, undefined);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
