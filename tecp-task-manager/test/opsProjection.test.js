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
  assert.equal(projected.queue[0].blockedReason, 'Blocked until dependencies complete: low');
  assert.equal(projected.fiveSlotCapacity, 5);
  assert.equal(projected.liveBridgeEstablished, false);
});

test('projection distinguishes idle slots, evidence, approvals, and monitor records', () => {
  const idle = projectRuntimeSlotState({
    slot: 1,
    principalId: 'tecp-s5-1',
    sessionId: 's5-session-1',
    task: null,
    runtimeObserved: true,
  });
  assert.equal(idle.projection, 'IDLE');
  assert.equal(idle.providerSessionState, 'NOT_ACTIVE');
  assert.equal(idle.idleIsNotProviderConnection, true);

  const projected = projectOpsState({
    nowMs: 50,
    tasks: [
      {
        taskId: 'pending-1',
        status: 'PENDING',
        priority: 3,
        createdAtMs: 1,
        dependsOnTaskIds: [],
        goal: 'wait',
        pendingOwnerAuthorization: true,
        mailboxRequestId: 'req-1',
        evidence: { kind: 'S5_LOCAL_UNPUBLISHED_EVIDENCE', evidenceId: 'e1', changedFiles: ['s5-ops/e2e-001.txt'] },
        verification: { decision: 'PASS' },
        auditTrail: [{ action: 'CREATED', atMs: 1 }],
      },
    ],
    slots: [idle],
  });
  assert.equal(projected.ownerApprovals[0].taskId, 'pending-1');
  assert.equal(projected.reports[0].evidence.independentlyVerified, true);
  assert.equal(projected.executionMonitor[0].simulatedProgress, false);
  assert.equal(projected.executionMonitor[0].lifecycle[0].action, 'CREATED');
  assert.equal(projected.chatgptMailboxIsPersistentSession, false);
  assert.equal(projected.s6Implemented, false);
  assert.ok(projected.s6AcceptanceRequirements.includes('AUTOMATIC_RESULT_DISCOVERY'));
});
