import assert from 'node:assert/strict';
import test from 'node:test';
import { accessSync, constants, statSync } from 'node:fs';
import { coordinatorHandle } from '../src/coordinator.js';
import { makeIsolatedRoot, freezeAndSign, logical, peer, armLaunch } from './fixture.mjs';

test('claim and start leases cannot outlive the mission grant', async () => {
  const fixture = makeIsolatedRoot();
  const tasks = [{ taskId: 't-cap', goal: 'cap', fileAllowlist: [logical('s5-ops/cap.txt')] }];
  const signed = freezeAndSign(fixture, tasks, { claims: { exp: Date.now() + 15_000 } });
  await coordinatorHandle({ op: 'prepareTasks', tasks }, { uid: 0, role: 'PROVISIONING' });
  assert.equal((await armLaunch(coordinatorHandle, 1, 't-cap')).ok, true);
  const claimed = await coordinatorHandle(
    { op: 'claim', taskId: 't-cap', sessionId: 's5-session-1', idempotencyKey: 'cap' },
    peer(1),
    { claimTtlMs: 60_000, runningTtlMs: 60_000 },
  );
  assert.equal(claimed.ok, true, JSON.stringify(claimed));
  assert.equal(claimed.task.lease.expiresAtMs <= signed.claims.exp, true);
  await coordinatorHandle({ op: 'prepare', taskId: 't-cap', sessionId: 's5-session-1' }, peer(1));
  const started = await coordinatorHandle({ op: 'start', taskId: 't-cap', sessionId: 's5-session-1' }, peer(1), { runningTtlMs: 60_000 });
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.equal(started.task.lease.expiresAtMs <= signed.claims.exp, true);
});

test('session cannot recover or close another session task', async () => {
  const fixture = makeIsolatedRoot();
  const tasks = [{ taskId: 't-own', goal: 'own', fileAllowlist: [logical('s5-ops/own.txt')] }];
  freezeAndSign(fixture, tasks);
  await coordinatorHandle({ op: 'prepareTasks', tasks }, { uid: 0, role: 'PROVISIONING' });
  assert.equal((await armLaunch(coordinatorHandle, 1, 't-own')).ok, true);
  await coordinatorHandle({ op: 'claim', taskId: 't-own', sessionId: 's5-session-1', idempotencyKey: 'own' }, peer(1));
  const steal = await coordinatorHandle({ op: 'recoverExpired', taskId: 't-own' }, peer(2));
  assert.equal(steal.ok, false);
  assert.equal(steal.code, 'DENY_CROSS_SESSION_RECOVERY');
  const close = await coordinatorHandle({ op: 'closeRecovery', taskId: 't-own' }, peer(1));
  assert.equal(close.ok, false);
  assert.equal(close.code, 'DENY_RECOVERY_CLOSURE_REQUIRES_PROVISIONING');
  const recovered = await coordinatorHandle({ op: 'recoverExpired', taskId: 't-own' }, peer(1));
  assert.equal(recovered.ok, true, JSON.stringify(recovered));
  const closed = await coordinatorHandle({ op: 'closeRecovery', taskId: 't-own' }, { uid: 0, role: 'PROVISIONING' });
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.task.status, 'OWNER_REJECTED');
});

test('ubuntu provisioning can close recovery and still cannot claim', async () => {
  const fixture = makeIsolatedRoot();
  const tasks = [{ taskId: 't-prov', goal: 'prov', fileAllowlist: [logical('s5-ops/prov.txt')] }];
  freezeAndSign(fixture, tasks);
  await coordinatorHandle({ op: 'prepareTasks', tasks }, { uid: 1000, role: 'PROVISIONING' });
  assert.equal((await armLaunch(coordinatorHandle, 1, 't-prov')).ok, true);
  await coordinatorHandle({ op: 'claim', taskId: 't-prov', sessionId: 's5-session-1', idempotencyKey: 'prov' }, peer(1));
  const recovered = await coordinatorHandle({ op: 'recoverExpired', taskId: 't-prov' }, { uid: 0, role: 'PROVISIONING' });
  assert.equal(recovered.ok, true, JSON.stringify(recovered));
  const sessionClose = await coordinatorHandle({ op: 'closeRecovery', taskId: 't-prov' }, peer(1));
  assert.equal(sessionClose.code, 'DENY_RECOVERY_CLOSURE_REQUIRES_PROVISIONING');
  const closed = await coordinatorHandle({ op: 'closeRecovery', taskId: 't-prov' }, { uid: 1000, role: 'PROVISIONING' });
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const ubuntuClaim = await coordinatorHandle({ op: 'claim', taskId: 't-prov', idempotencyKey: 'u' }, { uid: 1000, role: 'SESSION' });
  assert.equal(ubuntuClaim.ok, false);
  assert.equal(ubuntuClaim.code, 'DENY_UNAUTHORIZED_PRINCIPAL');
  void fixture;
});

test('caller-supplied pid is ignored for containment', async () => {
  const fixture = makeIsolatedRoot();
  const tasks = [{ taskId: 't-pid', goal: 'pid', fileAllowlist: [logical('s5-ops/pid.txt')] }];
  const signed = freezeAndSign(fixture, tasks, { claims: { nbf: Date.now() - 1000, exp: Date.now() + 60_000 } });
  const issuedExp = signed.claims.exp;
  await coordinatorHandle({ op: 'prepareTasks', tasks }, { uid: 0, role: 'PROVISIONING' });
  assert.equal((await armLaunch(coordinatorHandle, 1, 't-pid')).ok, true);
  await coordinatorHandle({ op: 'claim', taskId: 't-pid', sessionId: 's5-session-1', idempotencyKey: 'pid' }, peer(1));
  const denied = await coordinatorHandle({
    op: 'claim',
    taskId: 't-pid',
    sessionId: 's5-session-1',
    idempotencyKey: 'pid2',
    pid: 1,
  }, peer(1));
  assert.equal(denied.ok, false);
  assert.equal(signed.claims.exp, issuedExp);
  void fixture;
});

test('grant expiry contains the session workspace', async () => {
  const fixture = makeIsolatedRoot();
  const tasks = [{ taskId: 't-exp', goal: 'exp', fileAllowlist: [logical('s5-ops/exp.txt')] }];
  const ttlMs = 8_000;
  freezeAndSign(fixture, tasks, { claims: { nbf: Date.now() - 1000, exp: Date.now() + ttlMs } });
  await coordinatorHandle({ op: 'prepareTasks', tasks }, { uid: 0, role: 'PROVISIONING' });
  assert.equal((await armLaunch(coordinatorHandle, 1, 't-exp')).ok, true);
  const claimed = await coordinatorHandle({ op: 'claim', taskId: 't-exp', sessionId: 's5-session-1', idempotencyKey: 'exp' }, peer(1));
  assert.equal(claimed.ok, true, JSON.stringify(claimed));
  await new Promise((r) => setTimeout(r, ttlMs + 250));
  const denied = await coordinatorHandle({ op: 'heartbeat', taskId: 't-exp', sessionId: 's5-session-1', fencingToken: claimed.fencingToken }, peer(1));
  assert.equal(denied.ok, false);
  assert.equal((statSync(fixture.slots[0].worktreePath).mode & 0o222) === 0, true);
  if (typeof process.getuid === 'function' && process.getuid() !== 0) {
    let writable = true;
    try {
      accessSync(fixture.slots[0].worktreePath, constants.W_OK);
    } catch {
      writable = false;
    }
    assert.equal(writable, false);
  }
});
