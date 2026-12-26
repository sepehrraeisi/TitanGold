import assert from 'node:assert/strict';
import test from 'node:test';
import fsp from 'node:fs/promises';
import { createDisposableDataDir } from '../src/fileQueueStore.js';
import { createTaskManager, TASK_STATUSES } from '../src/taskManager.js';

const BASE = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

function createInput(overrides = {}) {
  return {
    taskId: 'task-local-1',
    ownerActorId: 'owner-1',
    repository: 'sepehrraeisi/TitanGold',
    baseSha: BASE,
    goal: 'Edit docs/a.md only',
    fileAllowlist: ['docs/a.md'],
    ...overrides,
  };
}

function localEvidence() {
  return {
    evidence: {
      kind: 'S3_LOCAL_UNPUBLISHED_EVIDENCE',
      remotePublication: false,
      scopeOk: true,
      changedFiles: ['docs/a.md'],
      outOfScope: [],
    },
    verified: { ok: true, code: 'OK' },
  };
}

async function withRunning(fn) {
  const dir = await createDisposableDataDir();
  const manager = await createTaskManager({ dataDir: dir, claimTtlMs: 60_000, runningTtlMs: 60_000 });
  try {
    await manager.create(createInput());
    await manager.claim({ taskId: 'task-local-1', actorId: 'cursor-1' });
    await manager.prepare({ taskId: 'task-local-1', actorId: 'cursor-1' });
    const started = await manager.ackRunning({ taskId: 'task-local-1', actorId: 'cursor-1' });
    await fn(manager, started.task);
  } finally {
    await manager.close();
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

test('local unpublished completion releases lease without owner accept or remote publication', async () => {
  await withRunning(async (manager, task) => {
    const done = await manager.completeLocalUnpublished({
      taskId: 'task-local-1',
      actorId: 'cursor-1',
      sessionId: 'session-1',
      fencingToken: task.lease.leaseKey,
      leaseKey: task.lease.leaseKey,
      attempt: task.attempt,
      localEvidence: localEvidence(),
    });
    assert.equal(done.ok, true);
    assert.equal(done.task.status, TASK_STATUSES.LOCAL_UNPUBLISHED_VERIFIED);
    assert.equal(done.task.lease.status, 'RELEASED');
    assert.equal(done.task.localUnpublished.remotePublication, false);
    assert.equal(done.task.localUnpublished.ownerAcceptance, false);
    const accept = await manager.accept({ taskId: 'task-local-1', actorId: 'owner-1' });
    assert.equal(accept.ok, false);
    assert.equal(accept.code, 'INVALID_TRANSITION');
    const recover = await manager.recover({ taskId: 'task-local-1', actorId: 'owner-1' });
    assert.equal(recover.ok, false);
    assert.equal(recover.code, 'LOCAL_UNPUBLISHED_COMPLETE');
  });
});

test('unauthorized actor cannot complete local unpublished work', async () => {
  await withRunning(async (manager, task) => {
    const done = await manager.completeLocalUnpublished({
      taskId: 'task-local-1',
      actorId: 'other-actor',
      fencingToken: task.lease.leaseKey,
      leaseKey: task.lease.leaseKey,
      localEvidence: localEvidence(),
    });
    assert.equal(done.ok, false);
    assert.equal(done.code, 'ACTOR_MISMATCH');
  });
});

test('wrong fencing token cannot complete', async () => {
  await withRunning(async (manager) => {
    const done = await manager.completeLocalUnpublished({
      taskId: 'task-local-1',
      actorId: 'cursor-1',
      fencingToken: 'wrong-fence',
      leaseKey: 'wrong-fence',
      localEvidence: localEvidence(),
    });
    assert.equal(done.ok, false);
    assert.equal(done.code, 'FENCING_MISMATCH');
  });
});

test('invalid evidence cannot complete', async () => {
  await withRunning(async (manager, task) => {
    const done = await manager.completeLocalUnpublished({
      taskId: 'task-local-1',
      actorId: 'cursor-1',
      fencingToken: task.lease.leaseKey,
      leaseKey: task.lease.leaseKey,
      localEvidence: {
        evidence: { kind: 'S3_LOCAL_UNPUBLISHED_EVIDENCE', remotePublication: false, scopeOk: true },
        verified: { ok: false, code: 'SCOPE_VIOLATION' },
      },
    });
    assert.equal(done.ok, false);
    assert.equal(done.code, 'LOCAL_EVIDENCE_NOT_VERIFIED');
  });
});

test('completion from CLAIMED is denied', async () => {
  const dir = await createDisposableDataDir();
  const manager = await createTaskManager({ dataDir: dir });
  try {
    await manager.create(createInput({ taskId: 'task-claimed' }));
    const claimed = await manager.claim({ taskId: 'task-claimed', actorId: 'cursor-1' });
    const done = await manager.completeLocalUnpublished({
      taskId: 'task-claimed',
      actorId: 'cursor-1',
      fencingToken: claimed.task.lease.leaseKey,
      leaseKey: claimed.task.lease.leaseKey,
      localEvidence: localEvidence(),
    });
    assert.equal(done.ok, false);
    assert.equal(done.code, 'INVALID_TRANSITION');
  } finally {
    await manager.close();
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('PR-centric submit and verify remain required for ordinary acceptance', async () => {
  await withRunning(async (manager) => {
    const submitted = await manager.submitEvidence({
      taskId: 'task-local-1',
      actorId: 'cursor-1',
      prNumber: 1,
    });
    assert.equal(submitted.ok, true);
    assert.equal(submitted.task.status, TASK_STATUSES.EVIDENCE_SUBMITTED);
  });
});
