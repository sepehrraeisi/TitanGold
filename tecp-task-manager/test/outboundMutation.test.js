import assert from 'node:assert/strict';
import test from 'node:test';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  recordIntent,
  markAttempted,
  markUnknown,
  reconcileMutation,
  listMutations,
} from '../src/outboundMutation.js';

async function tmpDir() {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'tecp-mut-'));
}

test('intent is persisted before mutation and unknown outcome forbids blind retry', async () => {
  const dir = await tmpDir();
  try {
    const intent = await recordIntent({
      dataDir: dir,
      taskId: 't1',
      target: 'GITHUB',
      operation: 'CREATE_ISSUE',
      correlationKey: 'TECP-TASK:t1',
    });
    assert.equal(intent.ok, true);
    await markAttempted(dir, intent.mutation.mutationId);
    const unknown = await markUnknown(dir, intent.mutation.mutationId, { note: 'timeout' });
    assert.equal(unknown.mutation.state, 'UNKNOWN_OUTCOME');
    const retry = await recordIntent({
      dataDir: dir,
      taskId: 't1',
      target: 'GITHUB',
      operation: 'CREATE_ISSUE',
      correlationKey: 'TECP-TASK:t1',
    });
    assert.equal(retry.ok, false);
    assert.equal(retry.code, 'DENY_BLIND_RETRY_AFTER_UNCERTAIN_OUTCOME');
    const reconciled = await reconcileMutation(dir, intent.mutation.mutationId, {
      foundExternalId: 'gh-9',
    });
    assert.equal(reconciled.ok, true);
    assert.equal(reconciled.mutation.externalId, 'gh-9');
    const listed = await listMutations(dir, { taskId: 't1' });
    assert.equal(listed.length, 1);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
