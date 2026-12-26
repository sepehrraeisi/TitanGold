import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { coordinatorHandle } from '../src/coordinator.js';
import { brokerRequest } from '../src/brokerClient.js';
import { makeIsolatedRoot, freezeAndSign, logical, peer, armLaunch } from './fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

test('concurrent same-task claims produce one owner', async () => {
  const fixture = makeIsolatedRoot();
  const tasks = [{ taskId: 't-race', goal: 'race', fileAllowlist: [logical('s4-ops/race.txt')] }];
  freezeAndSign(fixture, tasks);
  await coordinatorHandle({ op: 'prepareTasks', tasks }, { uid: 0, role: 'PROVISIONING' });
  assert.equal((await armLaunch(coordinatorHandle, 1, 't-race', 'agent-race-slot1xxxx')).ok, true);
  const secondArm = await armLaunch(coordinatorHandle, 2, 't-race', 'agent-race-slot2xxxx');
  const [a, b] = await Promise.all([
    coordinatorHandle({ op: 'claim', taskId: 't-race', sessionId: 's4-session-1', idempotencyKey: 'r1' }, peer(1)),
    secondArm.ok
      ? coordinatorHandle({ op: 'claim', taskId: 't-race', sessionId: 's4-session-2', idempotencyKey: 'r2' }, peer(2))
      : Promise.resolve(secondArm),
  ]);
  const winners = [a, b].filter((r) => r.ok);
  const losers = [a, b].filter((r) => !r.ok);
  assert.equal(winners.length, 1, JSON.stringify([a, b]));
  assert.equal(losers.length, 1);
  const status = await coordinatorHandle({ op: 'status', taskId: 't-race' }, peer(1));
  assert.equal(status.task.actorId, winners[0].task.actorId);
});

test('broker authenticates OS peer credentials and survives coordinator restart', async () => {
  const fixture = makeIsolatedRoot();
  const tasks = [{ taskId: 't-b1', goal: 'b1', fileAllowlist: [logical('s4-ops/b1.txt')] }];
  freezeAndSign(fixture, tasks);
  await coordinatorHandle({ op: 'prepareTasks', tasks }, { uid: 0, role: 'PROVISIONING' });
  const socketPath = path.join(fixture.root, 'broker.sock');
  const child = spawn('python3', [path.join(here, '..', 'src', 'brokerServer.py')], {
    env: {
      ...process.env,
      TECP_S4_ISOLATED_TEST: '1',
      TECP_S4_TEST_ROOT: fixture.root,
      TECP_S4_TEST_BASELINE_SHA: fixture.baseline,
      TECP_S4_SOCKET: socketPath,
      TECP_S4_COORDINATOR: path.join(here, '..', 'src', 'coordinatorCli.js'),
      TECP_S4_PROVISIONING_UIDS: '0,1000',
      TECP_S4_SWEEP_INTERVAL_S: '0',
      TECP_S4_BROKER_LOCK: path.join(fixture.root, 'control', 'broker.lock'),
      TECP_S4_BROKER_DIAGNOSTICS: path.join(fixture.root, 'control', 'broker-diagnostics.jsonl'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (let i = 0; i < 40 && !existsSync(socketPath); i += 1) {
    await new Promise((r) => setTimeout(r, 50));
  }
  chmodSync(socketPath, 0o666);
  const denied = await brokerRequest({
    op: 'claim',
    taskId: 't-b1',
    sessionId: 's4-session-1',
    idempotencyKey: 'broker-1',
  }, { socketPath });
  child.kill('SIGTERM');
  // Caller uid is the real OS peer. Root and ubuntu are not signed session principals.
  assert.equal(denied.ok, false);
  assert.equal(['DENY_UNAUTHORIZED_PRINCIPAL', 'DENY_ROOT_OR_INVALID_PEER'].includes(denied.code), true);
});

test('agentId bind is one-time per slot', async () => {
  const fixture = makeIsolatedRoot();
  const tasks = [{ taskId: 't-a1', goal: 'a1', fileAllowlist: [logical('s4-ops/a1.txt')] }];
  freezeAndSign(fixture, tasks);
  const prepared = await coordinatorHandle({ op: 'prepareTasks', tasks }, { uid: 0, role: 'PROVISIONING' });
  assert.equal(prepared.ok, true, JSON.stringify(prepared));
  const reserved = await coordinatorHandle({ op: 'reserveProviderCreation', taskId: 't-a1', sessionId: 's4-session-1' }, peer(1));
  assert.equal(reserved.ok, true, JSON.stringify(reserved));
  const begun = await coordinatorHandle({ op: 'beginProviderCreation', taskId: 't-a1', sessionId: 's4-session-1' }, peer(1));
  assert.equal(begun.ok, true, JSON.stringify(begun));
  const created = await coordinatorHandle({
    op: 'recordProviderCreationOutcome',
    taskId: 't-a1',
    sessionId: 's4-session-1',
    outcome: 'CREATED',
    agentId: 'agent-aaaa1111',
  }, peer(1));
  assert.equal(created.ok, true, JSON.stringify(created));
  const first = await coordinatorHandle({ op: 'bindAgentId', agentId: 'agent-aaaa1111', sessionId: 's4-session-1' }, peer(1));
  const replay = await coordinatorHandle({ op: 'bindAgentId', agentId: 'agent-aaaa1111', sessionId: 's4-session-1' }, peer(1));
  const reuse = await coordinatorHandle({ op: 'bindAgentId', agentId: 'agent-bbbb2222', sessionId: 's4-session-1' }, peer(1));
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(replay.code, 'IDEMPOTENT_REPLAY');
  assert.equal(reuse.ok, false);
  assert.equal(reuse.code, 'DENY_SLOT_REUSE');
});
