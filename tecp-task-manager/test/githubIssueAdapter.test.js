import assert from 'node:assert/strict';
import test from 'node:test';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createGithubIssueAdapter,
  createFixtureGithubTransport,
} from '../src/githubIssueAdapter.js';

test('github adapter deduplicates by task marker and refuses live writes', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'tecp-gh-'));
  try {
    const transport = createFixtureGithubTransport();
    const adapter = createGithubIssueAdapter({ dataDir: dir, transport });
    const task = { taskId: 'task-a', repository: 'sepehrraeisi/TitanGold', goal: 'offline' };
    const first = await adapter.syncTaskIssue({ task });
    assert.equal(first.ok, true);
    assert.equal(first.code, 'CREATED');
    const second = await adapter.syncTaskIssue({ task });
    assert.equal(second.ok, true);
    assert.equal(second.code, 'DEDUPLICATED');
    assert.equal(second.correlation.externalId, first.correlation.externalId);
    const live = createGithubIssueAdapter({ dataDir: dir, transport, liveWriteEnabled: true });
    const denied = await live.syncTaskIssue({ task: { ...task, taskId: 'task-b' } });
    assert.equal(denied.code, 'LIVE_GITHUB_WRITE_FORBIDDEN_IN_OFFLINE_IMPLEMENTATION');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('unknown github create is reconciled without a second create', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'tecp-gh-'));
  try {
    const transport = createFixtureGithubTransport();
    transport.failUnknownOnce = true;
    const adapter = createGithubIssueAdapter({ dataDir: dir, transport });
    const task = { taskId: 'task-u', repository: 'sepehrraeisi/TitanGold', goal: 'offline' };
    const unknown = await adapter.syncTaskIssue({ task });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.code, 'UNKNOWN_OUTCOME');
    const retry = await adapter.syncTaskIssue({ task });
    assert.equal(retry.ok, true);
    assert.equal(retry.code, 'RECONCILED');
    assert.equal(transport.dump().filter((row) => row.marker === 'TECP-TASK:task-u').length, 1);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
