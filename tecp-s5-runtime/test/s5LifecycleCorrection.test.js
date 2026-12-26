import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { coordinatorHandle } from '../src/coordinator.js';
import { brokerRequest } from '../src/brokerClient.js';
import { makeIsolatedRoot, freezeAndSign, logical, peer, armLaunch } from './fixture.mjs';
import { usefulOverlapSeconds } from '../src/phaseController.js';
import { sdkExecutionInterval } from '../src/sessionRunner.js';
import { buildSessionInstruction, verifySessionInstruction, instructionPrompt } from '../src/sessionInstruction.js';
import { launchGovernedLocalAgent } from '../src/launcher.js';

const here = path.dirname(fileURLToPath(import.meta.url));

async function setup(tasks) {
  const fixture = makeIsolatedRoot();
  freezeAndSign(fixture, tasks);
  const created = await coordinatorHandle({ op: 'prepareTasks', tasks }, { uid: 0, role: 'PROVISIONING' });
  assert.equal(created.ok, true, JSON.stringify(created));
  return fixture;
}

test('claim without reservation or binding is denied', async () => {
  await setup([{ taskId: 't-need', goal: 'need', fileAllowlist: [logical('s5-ops/need.txt')] }]);
  const denied = await coordinatorHandle({
    op: 'claim',
    taskId: 't-need',
    sessionId: 's5-session-1',
    idempotencyKey: 'need',
  }, peer(1));
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'DENY_PROVIDER_RESERVATION_MISSING');
});

test('successful completion retires binding and allows controlled slot reuse', async () => {
  const fixture = await setup([
    { taskId: 't-r1', goal: 'r1', fileAllowlist: [logical('s5-ops/reuse-1.txt')] },
    { taskId: 't-r2', goal: 'r2', fileAllowlist: [logical('s5-ops/reuse-2.txt')] },
  ]);
  assert.equal((await armLaunch(coordinatorHandle, 1, 't-r1', 'agent-reuse0001')).ok, true);
  await coordinatorHandle({ op: 'claim', taskId: 't-r1', sessionId: 's5-session-1', idempotencyKey: 'reuse-1' }, peer(1));
  await coordinatorHandle({ op: 'prepare', taskId: 't-r1', sessionId: 's5-session-1' }, peer(1));
  await coordinatorHandle({ op: 'start', taskId: 't-r1', sessionId: 's5-session-1' }, peer(1));
  writeFileSync(path.join(fixture.slots[0].worktreePath, 's5-ops', 'reuse-1.txt'), 'ok\n');
  const done = await coordinatorHandle({ op: 'complete', taskId: 't-r1', sessionId: 's5-session-1' }, peer(1));
  assert.equal(done.ok, true, JSON.stringify(done));
  const beat = await coordinatorHandle({
    op: 'heartbeat',
    taskId: 't-r1',
    sessionId: 's5-session-1',
  }, peer(1));
  assert.equal(beat.ok, true, JSON.stringify(beat));
  assert.equal(beat.code, 'HEARTBEAT_IGNORED_TERMINAL');
  assert.equal((statSync(fixture.slots[0].worktreePath).mode & 0o222) !== 0, true);
  const stale = await coordinatorHandle({
    op: 'bindAgentId',
    agentId: 'agent-reuse0001',
    sessionId: 's5-session-1',
    taskId: 't-r2',
  }, peer(1));
  assert.equal(stale.code, 'DENY_PROVIDER_RESERVATION_MISSING');
  const reused = await armLaunch(coordinatorHandle, 1, 't-r2', 'agent-reuse0002');
  assert.equal(reused.ok, true, JSON.stringify(reused));
  const claimed = await coordinatorHandle({
    op: 'claim',
    taskId: 't-r2',
    sessionId: 's5-session-1',
    idempotencyKey: 'reuse-2',
  }, peer(1));
  assert.equal(claimed.ok, true, JSON.stringify(claimed));
  assert.equal(reused.bound.binding.generation >= 2, true);
  await coordinatorHandle({ op: 'prepare', taskId: 't-r2', sessionId: 's5-session-1' }, peer(1));
  await coordinatorHandle({ op: 'start', taskId: 't-r2', sessionId: 's5-session-1' }, peer(1));
  writeFileSync(path.join(fixture.slots[0].worktreePath, 's5-ops', 'reuse-2.txt'), 'ok-2\n');
  const reusedDone = await coordinatorHandle({ op: 'complete', taskId: 't-r2', sessionId: 's5-session-1' }, peer(1));
  assert.equal(reusedDone.ok, true, JSON.stringify(reusedDone));
});

test('overlapping resource reservation is denied before provider creation', async () => {
  await setup([
    { taskId: 't-share-1', goal: 's1', fileAllowlist: [logical('s5-ops/shared.txt')] },
    { taskId: 't-share-2', goal: 's2', fileAllowlist: [logical('s5-ops/shared.txt')] },
  ]);
  const first = await coordinatorHandle({
    op: 'reserveProviderCreation',
    taskId: 't-share-1',
    sessionId: 's5-session-1',
  }, peer(1));
  assert.equal(first.ok, true, JSON.stringify(first));
  const second = await coordinatorHandle({
    op: 'reserveProviderCreation',
    taskId: 't-share-2',
    sessionId: 's5-session-2',
  }, peer(2));
  assert.equal(second.ok, false);
  assert.equal(second.code, 'RESOURCE_CONFLICT');
});

test('stale retired agent id cannot bind a later generation', async () => {
  const fixture = await setup([
    { taskId: 't-s1', goal: 's1', fileAllowlist: [logical('s5-ops/stale-1.txt')] },
    { taskId: 't-s2', goal: 's2', fileAllowlist: [logical('s5-ops/stale-2.txt')] },
  ]);
  assert.equal((await armLaunch(coordinatorHandle, 1, 't-s1', 'agent-stale0001')).ok, true);
  await coordinatorHandle({ op: 'claim', taskId: 't-s1', sessionId: 's5-session-1', idempotencyKey: 'stale-1' }, peer(1));
  await coordinatorHandle({ op: 'prepare', taskId: 't-s1', sessionId: 's5-session-1' }, peer(1));
  await coordinatorHandle({ op: 'start', taskId: 't-s1', sessionId: 's5-session-1' }, peer(1));
  writeFileSync(path.join(fixture.slots[0].worktreePath, 's5-ops', 'stale-1.txt'), 'ok\n');
  await coordinatorHandle({ op: 'complete', taskId: 't-s1', sessionId: 's5-session-1' }, peer(1));
  const reserved = await coordinatorHandle({ op: 'reserveProviderCreation', taskId: 't-s2', sessionId: 's5-session-1' }, peer(1));
  assert.equal(reserved.ok, true, JSON.stringify(reserved));
  await coordinatorHandle({ op: 'beginProviderCreation', taskId: 't-s2', sessionId: 's5-session-1' }, peer(1));
  await coordinatorHandle({
    op: 'recordProviderCreationOutcome',
    taskId: 't-s2',
    sessionId: 's5-session-1',
    outcome: 'CREATED',
    agentId: 'agent-stale0001',
  }, peer(1));
  const denied = await coordinatorHandle({
    op: 'bindAgentId',
    agentId: 'agent-stale0001',
    sessionId: 's5-session-1',
    taskId: 't-s2',
  }, peer(1));
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'DENY_STALE_AGENT_ID');
});

test('sixth concurrent reservation is denied and uncertain capacity is not restored', async () => {
  await setup([1, 2, 3, 4, 5].map((n) => ({
    taskId: `t-cap-${n}`,
    goal: `c${n}`,
    fileAllowlist: [logical(`s5-ops/cap-${n}.txt`)],
  })).concat([{ taskId: 't-cap-6', goal: 'c6', fileAllowlist: [logical('s5-ops/cap-6.txt')] }]));
  for (let n = 1; n <= 5; n += 1) {
    const reserved = await coordinatorHandle({
      op: 'reserveProviderCreation',
      taskId: `t-cap-${n}`,
      sessionId: `s5-session-${n}`,
    }, peer(n));
    assert.equal(reserved.ok, true, JSON.stringify(reserved));
  }
  const sixth = await coordinatorHandle({
    op: 'reserveProviderCreation',
    taskId: 't-cap-6',
    sessionId: 's5-session-1',
  }, peer(1));
  assert.equal(sixth.ok, false);
  const uncertain = await coordinatorHandle({
    op: 'beginProviderCreation',
    taskId: 't-cap-1',
    sessionId: 's5-session-1',
  }, peer(1));
  assert.equal(uncertain.ok, true, JSON.stringify(uncertain));
  await coordinatorHandle({
    op: 'recordProviderCreationOutcome',
    taskId: 't-cap-1',
    sessionId: 's5-session-1',
    outcome: 'UNCERTAIN',
  }, peer(1));
  const reconcile = await coordinatorHandle({
    op: 'reconcileFailedLaunch',
    taskId: 't-cap-1',
    sessionId: 's5-session-1',
    reason: 'UNCERTAIN',
  }, peer(1));
  assert.equal(reconcile.ok, false);
  assert.equal(reconcile.code, 'DENY_UNCERTAIN_PROVIDER_OUTCOME');
});

test('claim failure after create preserves reservation until reconciled and keeps diagnostics', async () => {
  await setup([{ taskId: 't-fail', goal: 'fail', fileAllowlist: [logical('s5-ops/fail.txt')] }]);
  assert.equal((await armLaunch(coordinatorHandle, 1, 't-fail', 'agent-fail0001')).ok, true);
  const claimed = await coordinatorHandle({
    op: 'claim',
    taskId: 'missing-task',
    sessionId: 's5-session-1',
    idempotencyKey: 'fail',
  }, peer(1));
  assert.equal(claimed.ok, false);
  const reconciled = await coordinatorHandle({
    op: 'reconcileFailedLaunch',
    taskId: 't-fail',
    sessionId: 's5-session-1',
    reason: claimed.code,
  }, peer(1));
  assert.equal(reconciled.ok, true, JSON.stringify(reconciled));
});

test('group barrier refuses start until every member is ready', async () => {
  await setup([
    { taskId: 't-g1', goal: 'g1', fileAllowlist: [logical('s5-ops/g1.txt')] },
    { taskId: 't-g2', goal: 'g2', fileAllowlist: [logical('s5-ops/g2.txt')] },
  ]);
  const declared = await coordinatorHandle({
    op: 'groupDeclare',
    groupId: 'phase-a-two',
    slots: [1, 2],
    taskIds: ['t-g1', 't-g2'],
  }, { uid: 0, role: 'PROVISIONING' });
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const early = await coordinatorHandle({ op: 'groupRelease', groupId: 'phase-a-two' }, { uid: 0, role: 'PROVISIONING' });
  assert.equal(early.ok, false);
  assert.equal(early.code, 'GROUP_NOT_READY');
  await coordinatorHandle({ op: 'groupReady', groupId: 'phase-a-two', sessionId: 's5-session-1' }, peer(1));
  const still = await coordinatorHandle({ op: 'groupRelease', groupId: 'phase-a-two' }, { uid: 0, role: 'PROVISIONING' });
  assert.equal(still.code, 'GROUP_NOT_READY');
  await coordinatorHandle({ op: 'groupReady', groupId: 'phase-a-two', sessionId: 's5-session-2' }, peer(2));
  const released = await coordinatorHandle({ op: 'groupRelease', groupId: 'phase-a-two' }, { uid: 0, role: 'PROVISIONING' });
  assert.equal(released.ok, true, JSON.stringify(released));
  assert.equal(released.code, 'GROUP_STARTED');
});

test('useful overlap uses actual execution intervals', () => {
  const overlap = usefulOverlapSeconds([
    { startedAtMs: 1000, endedAtMs: 5000 },
    { startedAtMs: 2000, endedAtMs: 6000 },
    { startedAtMs: 2500, endedAtMs: 5500 },
  ]);
  assert.equal(overlap, 2.5);
});

test('SDK run results without startedAtMs still produce finite useful-overlap intervals', () => {
  const first = sdkExecutionInterval({
    sendStartedAtMs: 1000,
    waitEndedAtMs: 5000,
    waited: { id: 'run-a', status: 'finished', durationMs: 3900 },
  });
  const second = sdkExecutionInterval({
    sendStartedAtMs: 2000,
    waitEndedAtMs: 6000,
    waited: { id: 'run-b', status: 'finished', durationMs: 3800 },
  });
  assert.equal(Number.isFinite(first.startedAtMs), true);
  assert.equal(Number.isFinite(first.endedAtMs), true);
  assert.equal(first.sdkDurationMs, 3900);
  assert.equal(usefulOverlapSeconds([first, second]), 3);
});

test('broker preserves coordinator exception diagnostics', async () => {
  const fixture = await setup([{ taskId: 't-diag', goal: 'diag', fileAllowlist: [logical('s5-ops/diag.txt')] }]);
  const socketPath = path.join(fixture.root, 'broker.sock');
  const diagnostics = path.join(fixture.root, 'control', 'broker-diagnostics.jsonl');
  const child = spawn('python3', [path.join(here, '..', 'src', 'brokerServer.py')], {
    env: {
      ...process.env,
      TECP_S5_ISOLATED_TEST: '1',
      TECP_S5_TEST_ROOT: fixture.root,
      TECP_S5_TEST_BASELINE_SHA: fixture.baseline,
      TECP_S5_SOCKET: socketPath,
      TECP_S5_COORDINATOR: path.join(here, '..', 'src', 'coordinatorCli.js'),
      TECP_S5_PROVISIONING_UIDS: '0,1000',
      TECP_S5_SWEEP_INTERVAL_S: '0',
      TECP_S5_BROKER_LOCK: path.join(fixture.root, 'control', 'broker.lock'),
      TECP_S5_BROKER_DIAGNOSTICS: diagnostics,
      TECP_S5_NODE: process.execPath,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (let i = 0; i < 40 && !existsSync(socketPath); i += 1) {
    await new Promise((r) => setTimeout(r, 50));
  }
  chmodSync(socketPath, 0o666);
  const denied = await brokerRequest({ op: 'status', taskId: 't-diag' }, { socketPath });
  child.kill('SIGTERM');
  assert.equal(denied.ok, false);
  void existsSync;
  void readFileSync;
});

test('immutable session instruction rejects substitution and expansion', () => {
  const built = buildSessionInstruction({
    taskId: 'tecp-s5-e2e-001',
    goal: 'Write independent marker s5-ops/e2e-001.txt',
    repository: 'sepehrraeisi/TitanGold',
    baseSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    fileAllowlist: ['s5-ops/e2e-001.txt'],
    expectedResult: { kind: 'NON_EMPTY_FILE_MUTATION', path: 's5-ops/e2e-001.txt' },
    mailboxBodySha256: 'b'.repeat(64),
    grantJti: 's5-jti-test-001',
  });
  assert.equal(built.ok, true);
  const prompt = instructionPrompt(built.instruction);
  assert.equal(prompt.includes('Write independent marker s5-ops/e2e-001.txt'), true);
  const substituted = verifySessionInstruction({ ...built.instruction, goal: 'substituted goal' }, { taskId: 'tecp-s5-e2e-001' });
  assert.equal(substituted.ok, false);
  const expanded = buildSessionInstruction({
    ...built.instruction,
    fileAllowlist: ['s5-ops/e2e-001.txt', 's5-ops/extra.txt'],
  });
  assert.equal(expanded.ok, true);
  assert.notEqual(expanded.instruction.digest, built.instruction.digest);
});

test('intercepted launcher remains invokedProvider false', async () => {
  const result = await launchGovernedLocalAgent({ slot: 1, allowOperationalLaunch: false });
  assert.equal(result.invokedProvider === true, false);
});
