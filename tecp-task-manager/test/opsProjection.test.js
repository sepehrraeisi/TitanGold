import assert from 'node:assert/strict';
import test from 'node:test';
import { projectRuntimeSlotState, projectOpsState } from '../src/opsProjection.js';

test('expired heartbeat or missing process is uncertain, never success', () => {
  const nowMs = 1_000_000;
  const task = {
    taskId: 't1',
    status: 'RUNNING',
    createdAtMs: nowMs - 5000,
    updatedAtMs: nowMs - 1000,
    lease: { status: 'ACTIVE', expiresAtMs: nowMs + 1000 },
  };
  const expired = projectRuntimeSlotState({
    slot: 1,
    task,
    heartbeat: { taskId: 't1', expiresAtMs: nowMs - 1, atMs: nowMs - 40_000 },
    nowMs,
    processAlive: true,
  });
  assert.equal(expired.projection, 'UNCERTAIN');
  assert.equal(expired.inferredSuccessFromHeartbeatExpiry, false);
  const gone = projectRuntimeSlotState({
    slot: 1,
    task,
    heartbeat: { taskId: 't1', expiresAtMs: nowMs + 10_000, atMs: nowMs },
    nowMs,
    processAlive: false,
  });
  assert.equal(gone.projection, 'UNCERTAIN');
  assert.equal(gone.inferredSuccessFromProcessDisappearance, false);
});

test('absent runtime observation is unavailable, never synthesized idle', () => {
  const missing = projectRuntimeSlotState({
    slot: 1,
    principalId: 'tecp-s5-1',
    sessionId: 's5-session-1',
    task: null,
    runtimeObserved: false,
  });
  assert.equal(missing.projection, 'UNAVAILABLE');
});

test('queue projection preserves priority and five-slot capacity', () => {
  const projected = projectOpsState({
    nowMs: 50,
    tasks: [
      { taskId: 'low', status: 'PENDING', priority: 1, createdAtMs: 1, dependsOnTaskIds: [], goal: 'a' },
      { taskId: 'high', status: 'PENDING', priority: 9, createdAtMs: 2, dependsOnTaskIds: ['low'], goal: 'b' },
    ],
    slots: [{ slot: 1 }, { slot: 2 }, { slot: 3 }, { slot: 4 }, { slot: 5 }],
  });
  assert.equal(projected.queue[0].taskId, 'high');
  assert.equal(projected.fiveSlotCapacity, 5);
  assert.equal(projected.liveBridgeEstablished, false);
});
