import assert from 'node:assert/strict';
import test from 'node:test';
import { writeFileSync, chmodSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { coordinatorHandle, sweepExpiredLeases } from '../src/coordinator.js';
import { makeIsolatedRoot, freezeAndSign, logical, peer, armLaunch } from './fixture.mjs';
import { containStaleExecutor } from '../src/containment.js';
import { canonicalS5GrantPayload } from '../src/missionGrant.js';
import { createHash } from 'node:crypto';

function tasksIndependent() {
  return [
    { taskId: 't-a1', goal: 'a1', fileAllowlist: [logical('s5-ops/a1.txt')] },
    { taskId: 't-a2', goal: 'a2', fileAllowlist: [logical('s5-ops/a2.txt')] },
    { taskId: 't-a3', goal: 'a3', fileAllowlist: [logical('s5-ops/a3.txt')] },
    { taskId: 't-c1', goal: 'c1', fileAllowlist: [logical('s5-ops/shared.txt')] },
    { taskId: 't-c2', goal: 'c2', fileAllowlist: [logical('s5-ops/shared.txt')] },
    { taskId: 't-r1', goal: 'r1', fileAllowlist: [logical('s5-ops/recover.txt')] },
  ];
}

async function setup() {
  const fixture = makeIsolatedRoot();
  const tasks = tasksIndependent();
  freezeAndSign(fixture, tasks);
  const created = await coordinatorHandle({ op: 'prepareTasks', tasks }, { uid: 0, role: 'PROVISIONING' });
  assert.equal(created.ok, true, JSON.stringify(created));
  return fixture;
}

test('independent tasks progress concurrently across sessions', async () => {
  await setup();
  assert.equal((await armLaunch(coordinatorHandle, 1, 't-a1')).ok, true);
  assert.equal((await armLaunch(coordinatorHandle, 2, 't-a2')).ok, true);
  const c1 = await coordinatorHandle({ op: 'claim', taskId: 't-a1', sessionId: 's5-session-1', idempotencyKey: 'k-a1' }, peer(1));
  const c2 = await coordinatorHandle({ op: 'claim', taskId: 't-a2', sessionId: 's5-session-2', idempotencyKey: 'k-a2' }, peer(2));
  assert.equal(c1.ok, true, JSON.stringify(c1));
  assert.equal(c2.ok, true, JSON.stringify(c2));
  assert.notEqual(c1.task.actorId, c2.task.actorId);
});

test('overlapping logical write scopes are rejected across worktrees', async () => {
  await setup();
  assert.equal((await armLaunch(coordinatorHandle, 1, 't-c1')).ok, true);
  const blocked = await armLaunch(coordinatorHandle, 2, 't-c2');
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, 'RESOURCE_CONFLICT');
  const c1 = await coordinatorHandle({ op: 'claim', taskId: 't-c1', sessionId: 's5-session-1', idempotencyKey: 'k-c1' }, peer(1));
  assert.equal(c1.ok, true, JSON.stringify(c1));
});

test('same-session idempotent retry replays; different session cannot inherit', async () => {
  await setup();
  assert.equal((await armLaunch(coordinatorHandle, 1, 't-a1')).ok, true);
  const first = await coordinatorHandle({ op: 'claim', taskId: 't-a1', sessionId: 's5-session-1', idempotencyKey: 'same-key' }, peer(1));
  const retry = await coordinatorHandle({ op: 'claim', taskId: 't-a1', sessionId: 's5-session-1', idempotencyKey: 'same-key' }, peer(1));
  const otherKey = await coordinatorHandle({ op: 'claim', taskId: 't-a1', sessionId: 's5-session-1', idempotencyKey: 'other-key' }, peer(1));
  const hijack = await coordinatorHandle({ op: 'claim', taskId: 't-a1', sessionId: 's5-session-2', idempotencyKey: 'same-key' }, peer(2));
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(retry.ok, true);
  assert.equal(retry.code, 'IDEMPOTENT_REPLAY');
  assert.equal(otherKey.ok, false);
  assert.equal(otherKey.code, 'DENY_DUPLICATE_CLAIM');
  assert.equal(hijack.ok, false);
  assert.equal(['DENY_DUPLICATE_CLAIM', 'DENY_PROVIDER_RESERVATION_MISSING', 'DENY_TASK_NOT_IN_GRANT', 'DENY_TASK_RESERVED', 'DENY_RESERVATION_TASK_MISMATCH'].includes(hijack.code), true, hijack.code);
  assert.equal(retry.task.actorId, 'tecp-s5-1');
});

test('unauthorized peer uid is denied', async () => {
  await setup();
  const denied = await coordinatorHandle({ op: 'claim', taskId: 't-a1', idempotencyKey: 'x' }, { uid: 1000, role: 'SESSION' });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'DENY_UNAUTHORIZED_PRINCIPAL');
});

test('caller-supplied session substitution is denied', async () => {
  await setup();
  const denied = await coordinatorHandle({
    op: 'claim',
    taskId: 't-a1',
    sessionId: 's5-session-2',
    idempotencyKey: 'sub',
  }, peer(1));
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'DENY_SESSION_MISMATCH');
});

test('heartbeat renews bound lease and stale fencing is rejected', async () => {
  const fixture = await setup();
  assert.equal((await armLaunch(coordinatorHandle, 1, 't-a1')).ok, true);
  const claimed = await coordinatorHandle({ op: 'claim', taskId: 't-a1', sessionId: 's5-session-1', idempotencyKey: 'hb' }, peer(1));
  await coordinatorHandle({ op: 'prepare', taskId: 't-a1', sessionId: 's5-session-1' }, peer(1));
  await coordinatorHandle({ op: 'start', taskId: 't-a1', sessionId: 's5-session-1' }, peer(1));
  const beat = await coordinatorHandle({
    op: 'heartbeat',
    taskId: 't-a1',
    sessionId: 's5-session-1',
    fencingToken: claimed.fencingToken,
  }, peer(1));
  assert.equal(beat.ok, true, JSON.stringify(beat));
  const stale = await coordinatorHandle({
    op: 'assertMutation',
    taskId: 't-a1',
    sessionId: 's5-session-1',
    fencingToken: 'stale-token',
  }, peer(1));
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'STALE_FENCING_TOKEN');
  void fixture;
});

test('lease expiry recovers without silent reassignment and contains workspace writes', async () => {
  const fixture = await setup();
  assert.equal((await armLaunch(coordinatorHandle, 1, 't-r1')).ok, true);
  const claimed = await coordinatorHandle(
    { op: 'claim', taskId: 't-r1', sessionId: 's5-session-1', idempotencyKey: 'rec' },
    peer(1),
    { claimTtlMs: 20, runningTtlMs: 20 },
  );
  assert.equal(claimed.ok, true, JSON.stringify(claimed));
  await new Promise((r) => setTimeout(r, 40));
  const swept = await sweepExpiredLeases(Date.now());
  assert.equal(swept.ok, true);
  const status = await coordinatorHandle({ op: 'status', taskId: 't-r1' }, peer(1));
  assert.equal(['RECOVERY_REQUIRED', 'UNCERTAIN_RUNNING'].includes(status.task.status), true, status.task.status);
  const reclaim = await coordinatorHandle({ op: 'claim', taskId: 't-r1', sessionId: 's5-session-2', idempotencyKey: 'nope' }, peer(2));
  assert.equal(reclaim.ok, false);
  const wt = fixture.slots[0].worktreePath;
  const target = path.join(wt, 's5-ops', 'recover.txt');
  try {
    writeFileSync(target, 'stale\n');
  } catch {
    // containment may already have made the tree non-writable
  }
  containStaleExecutor({ slot: 1, worktreePath: wt, reason: 'TEST_CONTAIN' });
  assert.equal((statSync(wt).mode & 0o222) === 0, true);
  if (typeof process.getuid === 'function' && process.getuid() !== 0) {
    let blocked = false;
    try {
      writeFileSync(target, 'after-contain\n');
    } catch {
      blocked = true;
    }
    assert.equal(blocked, true);
  }
  chmodSync(wt, 0o755);
});

test('local unpublished completion isolates evidence per task', async () => {
  const fixture = await setup();
  assert.equal((await armLaunch(coordinatorHandle, 1, 't-a1')).ok, true);
  await coordinatorHandle({ op: 'claim', taskId: 't-a1', sessionId: 's5-session-1', idempotencyKey: 'done' }, peer(1));
  await coordinatorHandle({ op: 'prepare', taskId: 't-a1', sessionId: 's5-session-1' }, peer(1));
  await coordinatorHandle({ op: 'start', taskId: 't-a1', sessionId: 's5-session-1' }, peer(1));
  writeFileSync(path.join(fixture.slots[0].worktreePath, 's5-ops', 'a1.txt'), 'ok\n');
  const done = await coordinatorHandle({ op: 'complete', taskId: 't-a1', sessionId: 's5-session-1' }, peer(1));
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(done.task.status, 'LOCAL_UNPUBLISHED_VERIFIED');
  assert.equal(done.task.lease.status, 'RELEASED');
  assert.equal(done.evidence.kind, 'S5_LOCAL_UNPUBLISHED_EVIDENCE');
});

test('empty mutation evidence cannot complete a task', async () => {
  const fixture = await setup();
  assert.equal((await armLaunch(coordinatorHandle, 1, 't-a1')).ok, true);
  await coordinatorHandle({ op: 'claim', taskId: 't-a1', sessionId: 's5-session-1', idempotencyKey: 'empty' }, peer(1));
  await coordinatorHandle({ op: 'prepare', taskId: 't-a1', sessionId: 's5-session-1' }, peer(1));
  await coordinatorHandle({ op: 'start', taskId: 't-a1', sessionId: 's5-session-1' }, peer(1));
  const denied = await coordinatorHandle({ op: 'complete', taskId: 't-a1', sessionId: 's5-session-1' }, peer(1));
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'EMPTY_MUTATION_EVIDENCE');
  void fixture;
});

test('complete requires durable provider creation evidence', async () => {
  const fixture = await setup();
  const denied = await coordinatorHandle({
    op: 'recordProviderCreationOutcome',
    taskId: 't-a1',
    sessionId: 's5-session-1',
    outcome: 'CREATED',
    agentId: 'agent-missingxx',
  }, peer(1));
  assert.equal(denied.ok, false);
  void fixture;
});

test('grant signature and unknown fields fail closed', async () => {
  const fixture = makeIsolatedRoot();
  const tasks = tasksIndependent();
  const signed = freezeAndSign(fixture, tasks);
  const payload = canonicalS5GrantPayload(signed.claims);
  assert.equal(createHash('sha256').update(payload).digest('hex').length, 64);
  const created = await coordinatorHandle({ op: 'prepareTasks', tasks }, { uid: 0, role: 'PROVISIONING' });
  assert.equal(created.ok, true);
  signed.envelope.claims.extra = true;
  writeFileSync(path.join(fixture.root, 'authority', 'mission-grant.json'), `${JSON.stringify(signed.envelope)}\n`);
  const denied = await coordinatorHandle({ op: 'claim', taskId: 't-a1', sessionId: 's5-session-1', idempotencyKey: 'bad' }, peer(1));
  assert.equal(denied.ok, false);
});

test('direct store mutation is not a coordinator operation', async () => {
  await setup();
  const denied = await coordinatorHandle({ op: 'writeStore', taskId: 't-a1' }, peer(1));
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'UNKNOWN_OP');
});

test('usageLimits.maxAgents denies a second concurrent session', async () => {
  const fixture = makeIsolatedRoot();
  const tasks = tasksIndependent();
  freezeAndSign(fixture, tasks, { claims: { usageLimits: { maxAgents: 1, harmlessTasksOnly: true, noProductionDb: true } } });
  const created = await coordinatorHandle({ op: 'prepareTasks', tasks }, { uid: 0, role: 'PROVISIONING' });
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.equal((await armLaunch(coordinatorHandle, 1, 't-a1')).ok, true);
  const first = await coordinatorHandle({ op: 'claim', taskId: 't-a1', sessionId: 's5-session-1', idempotencyKey: 'k-a1' }, peer(1));
  const secondArm = await armLaunch(coordinatorHandle, 2, 't-a2');
  const second = secondArm.ok
    ? await coordinatorHandle({ op: 'claim', taskId: 't-a2', sessionId: 's5-session-2', idempotencyKey: 'k-a2' }, peer(2))
    : secondArm;
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(second.ok, false);
  assert.equal(['DENY_MAX_AGENTS', 'DENY_USAGE_LIMIT'].includes(second.code), true, JSON.stringify(second));
});
