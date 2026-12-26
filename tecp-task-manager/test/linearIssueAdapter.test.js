import assert from 'node:assert/strict';
import test from 'node:test';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createLinearIssueAdapter,
  createFixtureLinearTransport,
} from '../src/linearIssueAdapter.js';

test('linear adapter deduplicates and refuses live writes', async () => {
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
    assert.equal(denied.code, 'LIVE_LINEAR_WRITE_FORBIDDEN_IN_OFFLINE_IMPLEMENTATION');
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
