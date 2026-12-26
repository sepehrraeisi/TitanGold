import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { coordinatorHandle, sweepExpiredLeases } from '../src/coordinator.js';
import { launchGovernedLocalAgent } from '../src/launcher.js';
import { makeIsolatedRoot, freezeAndSign, logical, peer } from './fixture.mjs';
import {
  compatibilityClockPath,
  compatibilityReservationPath,
  readProviderBoundaryCount,
  S4_COMPATIBILITY_RESOURCE,
} from '../src/providerReservation.js';

const here = path.dirname(fileURLToPath(import.meta.url));

function compatibilityTasks() {
  return [{
    taskId: 'tecp-s4-compat-1',
    goal: 'compat',
    fileAllowlist: [S4_COMPATIBILITY_RESOURCE],
  }];
}

function operationalTasks(count = 6) {
  return Array.from({ length: count }, (_, i) => ({
    taskId: `t-op-${i + 1}`,
    goal: `op-${i + 1}`,
    fileAllowlist: [logical(`s4-ops/op-${i + 1}.txt`)],
  }));
}

function signCompatibility(fixture, overrides = {}) {
  return freezeAndSign(fixture, compatibilityTasks(), {
    jti: overrides.jti || 's4-jti-compat-test-001',
    claims: {
      missionId: 'tecp-s4-sdk-compatibility-test',
      usageLimits: {
        mode: 'COMPATIBILITY',
        maxAgents: 1,
        maxProviderCreationAttemptsTotal: 1,
        maxExperimentRuntimeSeconds: 900,
        authorizedSlot: 5,
        authorizedTaskId: 'tecp-s4-compat-1',
        authorizedResource: S4_COMPATIBILITY_RESOURCE,
        noReplacement: true,
        noProviderCreationRetry: true,
        harmlessTasksOnly: true,
        noProductionDb: true,
      },
      validationSequence: ['COMPATIBILITY'],
      ...(overrides.claims || {}),
    },
  });
}

async function setupCompatibility(overrides = {}) {
  const fixture = makeIsolatedRoot();
  const tasks = compatibilityTasks();
  const signed = signCompatibility(fixture, overrides);
  const created = await coordinatorHandle({ op: 'prepareTasks', tasks }, { uid: 0, role: 'PROVISIONING' });
  assert.equal(created.ok, true, JSON.stringify(created));
  return { fixture, signed, tasks };
}

async function setupOperational(count = 6, claims = {}) {
  const fixture = makeIsolatedRoot();
  const tasks = operationalTasks(count);
  freezeAndSign(fixture, tasks, { claims: { usageLimits: { maxAgents: 5 }, ...claims } });
  const created = await coordinatorHandle({ op: 'prepareTasks', tasks }, { uid: 0, role: 'PROVISIONING' });
  assert.equal(created.ok, true, JSON.stringify(created));
  return { fixture, tasks };
}

function coordinatorCli(request, peerInfo, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(here, '..', 'src', 'coordinatorCli.js')], {
      env: {
        ...process.env,
        TECP_S4_ISOLATED_TEST: '1',
        ...extraEnv,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    child.on('close', (code) => {
      try {
        resolve(JSON.parse(out || '{}'));
      } catch (parseErr) {
        reject(new Error(`coordinatorCli failed ${code}: ${err || out || parseErr.message}`));
      }
    });
    child.stdin.end(JSON.stringify({ request, peer: peerInfo }));
  });
}

test('A valid compatibility authorization reaches the provider creation boundary once', async () => {
  const { fixture } = await setupCompatibility();
  process.env.TECP_S4_DIRECT_COORDINATOR = '1';
  process.env.TECP_S4_INTERCEPT_PROVIDER = '1';
  const launched = await launchGovernedLocalAgent({
    slot: 5,
    taskId: 'tecp-s4-compat-1',
    phase: 'COMPATIBILITY',
    allowOperationalLaunch: true,
  });
  assert.equal(launched.ok, true, JSON.stringify(launched));
  assert.equal(launched.code, 'AGENT_CREATE_BOUNDARY');
  assert.equal(launched.invokedProvider, false);
  const counts = readProviderBoundaryCount({ reservationDir: path.join(fixture.root, 'control', 'provider-reservations') });
  assert.equal(counts.reached, 1);
  assert.equal(counts.invokedProvider, 0);
});

test('B/C second simultaneous and sequential compatibility creation are denied before Agent.create', async () => {
  const { fixture } = await setupCompatibility({ jti: 's4-jti-compat-test-bc' });
  const env = { TECP_S4_TEST_ROOT: fixture.root, TECP_S4_TEST_BASELINE_SHA: fixture.baseline };
  const request = {
    op: 'reserveProviderCreation',
    taskId: 'tecp-s4-compat-1',
    sessionId: 's4-session-5',
    phase: 'COMPATIBILITY',
  };
  const [first, second] = await Promise.all([
    coordinatorCli(request, peer(5), env),
    coordinatorCli(request, peer(5), env),
  ]);
  const winners = [first, second].filter((r) => r.ok);
  const losers = [first, second].filter((r) => !r.ok);
  assert.equal(winners.length, 1, JSON.stringify([first, second]));
  assert.equal(losers.length, 1);
  assert.equal(losers[0].code, 'DENY_COMPATIBILITY_ATTEMPT_CONSUMED');
  const begun = await coordinatorHandle({
    op: 'beginProviderCreation',
    taskId: 'tecp-s4-compat-1',
    sessionId: 's4-session-5',
  }, peer(5));
  assert.equal(begun.ok, true, JSON.stringify(begun));
  const sequential = await coordinatorHandle(request, peer(5));
  assert.equal(sequential.ok, false);
  assert.equal(sequential.code, 'DENY_COMPATIBILITY_ATTEMPT_CONSUMED');
  const counts = readProviderBoundaryCount({ reservationDir: path.join(fixture.root, 'control', 'provider-reservations') });
  assert.equal(counts.reached, 1);
  assert.equal(counts.invokedProvider, 0);
});

test('D a different slot cannot create another compatibility agent', async () => {
  await setupCompatibility({ jti: 's4-jti-compat-test-d' });
  const denied = await coordinatorHandle({
    op: 'reserveProviderCreation',
    taskId: 'tecp-s4-compat-1',
    sessionId: 's4-session-4',
    phase: 'COMPATIBILITY',
  }, peer(4));
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'DENY_COMPATIBILITY_SLOT');
});

test('E/F/G failed, uncertain, broker-equivalent and process restart do not restore compatibility allowance', async () => {
  const { fixture } = await setupCompatibility({ jti: 's4-jti-compat-test-efg' });
  const reserved = await coordinatorHandle({
    op: 'reserveProviderCreation',
    taskId: 'tecp-s4-compat-1',
    sessionId: 's4-session-5',
  }, peer(5));
  assert.equal(reserved.ok, true, JSON.stringify(reserved));
  await coordinatorHandle({ op: 'beginProviderCreation', taskId: 'tecp-s4-compat-1', sessionId: 's4-session-5' }, peer(5));
  const failed = await coordinatorHandle({
    op: 'recordProviderCreationOutcome',
    taskId: 'tecp-s4-compat-1',
    sessionId: 's4-session-5',
    outcome: 'FAILED',
  }, peer(5));
  assert.equal(failed.ok, true);
  const afterFail = await coordinatorHandle({
    op: 'reserveProviderCreation',
    taskId: 'tecp-s4-compat-1',
    sessionId: 's4-session-5',
  }, peer(5));
  assert.equal(afterFail.ok, false);
  assert.equal(afterFail.code, 'DENY_COMPATIBILITY_ATTEMPT_CONSUMED');

  const { fixture: uncertainFixture } = await setupCompatibility({ jti: 's4-jti-compat-test-uncertain' });
  await coordinatorHandle({
    op: 'reserveProviderCreation',
    taskId: 'tecp-s4-compat-1',
    sessionId: 's4-session-5',
  }, peer(5));
  await coordinatorHandle({ op: 'beginProviderCreation', taskId: 'tecp-s4-compat-1', sessionId: 's4-session-5' }, peer(5));
  const afterUncertain = await coordinatorHandle({
    op: 'reserveProviderCreation',
    taskId: 'tecp-s4-compat-1',
    sessionId: 's4-session-5',
  }, peer(5));
  assert.equal(afterUncertain.ok, false);
  assert.equal(afterUncertain.code, 'DENY_COMPATIBILITY_ATTEMPT_CONSUMED');

  const restarted = await coordinatorCli({
    op: 'reserveProviderCreation',
    taskId: 'tecp-s4-compat-1',
    sessionId: 's4-session-5',
  }, peer(5), { TECP_S4_TEST_ROOT: fixture.root, TECP_S4_TEST_BASELINE_SHA: fixture.baseline });
  assert.equal(restarted.ok, false);
  assert.equal(restarted.code, 'DENY_COMPATIBILITY_ATTEMPT_CONSUMED');
  assert.equal(existsSync(compatibilityReservationPath('s4-jti-compat-test-efg', {
    reservationDir: path.join(fixture.root, 'control', 'provider-reservations'),
  })), true);
  void uncertainFixture;
});

test('H unauthorized task or resource is denied before Agent.create', async () => {
  await setupCompatibility({ jti: 's4-jti-compat-test-h' });
  const denied = await coordinatorHandle({
    op: 'reserveProviderCreation',
    taskId: 't-not-authorized',
    sessionId: 's4-session-5',
  }, peer(5));
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'DENY_TASK_NOT_IN_GRANT');
});

test('I operational phase requests under compatibility authority are denied', async () => {
  await setupCompatibility({ jti: 's4-jti-compat-test-i' });
  const denied = await coordinatorHandle({
    op: 'reserveProviderCreation',
    taskId: 'tecp-s4-compat-1',
    sessionId: 's4-session-5',
    phase: 'PHASE_A_TWO',
  }, peer(5));
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'DENY_OPERATIONAL_PHASE_UNDER_COMPATIBILITY');
});

test('J missing, invalid, expired, revoked, or mismatched authority is denied before Agent.create', async () => {
  const { fixture, signed } = await setupCompatibility({ jti: 's4-jti-compat-test-j' });
  signed.envelope.signature = 'AAAA';
  writeFileSync(path.join(fixture.root, 'authority', 'mission-grant.json'), `${JSON.stringify(signed.envelope)}\n`);
  const invalid = await coordinatorHandle({
    op: 'reserveProviderCreation',
    taskId: 'tecp-s4-compat-1',
    sessionId: 's4-session-5',
  }, peer(5));
  assert.equal(invalid.ok, false);

  const { fixture: expiredFixture } = await setupCompatibility({
    jti: 's4-jti-compat-test-expired',
    claims: { nbf: Date.now() - 10_000, exp: Date.now() - 1 },
  });
  const expired = await coordinatorHandle({
    op: 'reserveProviderCreation',
    taskId: 'tecp-s4-compat-1',
    sessionId: 's4-session-5',
  }, peer(5));
  assert.equal(expired.ok, false);

  const { fixture: revokedFixture } = await setupCompatibility({ jti: 's4-jti-compat-test-revoked' });
  writeFileSync(path.join(revokedFixture.root, 'control', 'revoked.jti.log'), 's4-jti-compat-test-revoked\n');
  const revoked = await coordinatorHandle({
    op: 'reserveProviderCreation',
    taskId: 'tecp-s4-compat-1',
    sessionId: 's4-session-5',
  }, peer(5));
  assert.equal(revoked.ok, false);
  assert.equal(revoked.decision === 'DENY_REVOKED' || revoked.code === 'DENY_REVOKED', true);

  const mismatch = await coordinatorHandle({
    op: 'reserveProviderCreation',
    taskId: 'tecp-s4-compat-1',
    sessionId: 's4-session-4',
  }, peer(1));
  assert.equal(mismatch.ok, false);
  void expiredFixture;
});

test('K/L/M trusted 900s deadline cannot be extended by heartbeat and timeout contains mutation', async () => {
  const { fixture, signed } = await setupCompatibility({ jti: 's4-jti-compat-test-klm' });
  const t0 = Date.now();
  const reserved = await coordinatorHandle({
    op: 'reserveProviderCreation',
    taskId: 'tecp-s4-compat-1',
    sessionId: 's4-session-5',
  }, peer(5), { nowMs: t0 });
  assert.equal(reserved.ok, true, JSON.stringify(reserved));
  const clock = JSON.parse(readFileSync(compatibilityClockPath('s4-jti-compat-test-klm', {
    reservationDir: path.join(fixture.root, 'control', 'provider-reservations'),
  }), 'utf8'));
  assert.equal(clock.deadlineAtMs, Math.min(t0 + 900_000, signed.claims.exp));
  await coordinatorHandle({ op: 'beginProviderCreation', taskId: 'tecp-s4-compat-1', sessionId: 's4-session-5' }, peer(5), { nowMs: t0 });
  await coordinatorHandle({
    op: 'recordProviderCreationOutcome',
    taskId: 'tecp-s4-compat-1',
    sessionId: 's4-session-5',
    outcome: 'CREATED',
    agentId: 'agent-compat0001',
  }, peer(5), { nowMs: t0 });
  await coordinatorHandle({ op: 'bindAgentId', agentId: 'agent-compat0001', sessionId: 's4-session-5' }, peer(5), { nowMs: t0 });
  const claimed = await coordinatorHandle({
    op: 'claim',
    taskId: 'tecp-s4-compat-1',
    sessionId: 's4-session-5',
    idempotencyKey: 'compat-k',
  }, peer(5), { nowMs: t0 + 1000 });
  assert.equal(claimed.ok, true, JSON.stringify(claimed));
  await coordinatorHandle({ op: 'prepare', taskId: 'tecp-s4-compat-1', sessionId: 's4-session-5' }, peer(5), { nowMs: t0 + 2000 });
  await coordinatorHandle({ op: 'start', taskId: 'tecp-s4-compat-1', sessionId: 's4-session-5' }, peer(5), { nowMs: t0 + 3000 });
  const beat = await coordinatorHandle({
    op: 'heartbeat',
    taskId: 'tecp-s4-compat-1',
    sessionId: 's4-session-5',
    fencingToken: claimed.fencingToken,
  }, peer(5), { nowMs: t0 + 900_001 });
  assert.equal(beat.ok, false);
  assert.equal(beat.code, 'DENY_COMPATIBILITY_DEADLINE');
  const swept = await sweepExpiredLeases(t0 + 900_001);
  assert.equal(swept.ok, true);
  const mutate = await coordinatorHandle({
    op: 'assertMutation',
    taskId: 'tecp-s4-compat-1',
    sessionId: 's4-session-5',
    fencingToken: claimed.fencingToken,
  }, peer(5), { nowMs: t0 + 900_002 });
  assert.equal(mutate.ok, false);
  const wt = fixture.slots[4].worktreePath;
  assert.equal((statSync(wt).mode & 0o222) === 0, true);
});

test('N/O operational pre-provider capacity and later phase progression remain possible', async () => {
  await setupOperational(3, { usageLimits: { maxAgents: 2 } });
  const firstCap = await coordinatorHandle({
    op: 'reserveProviderCreation',
    taskId: 't-op-1',
    sessionId: 's4-session-1',
  }, peer(1));
  const secondCap = await coordinatorHandle({
    op: 'reserveProviderCreation',
    taskId: 't-op-2',
    sessionId: 's4-session-2',
  }, peer(2));
  const thirdCap = await coordinatorHandle({
    op: 'reserveProviderCreation',
    taskId: 't-op-3',
    sessionId: 's4-session-3',
  }, peer(3));
  assert.equal(firstCap.ok, true, JSON.stringify(firstCap));
  assert.equal(secondCap.ok, true, JSON.stringify(secondCap));
  assert.equal(thirdCap.ok, false);
  assert.equal(thirdCap.code, 'DENY_USAGE_LIMIT');

  const { fixture } = await setupOperational(2);
  const first = await coordinatorHandle({
    op: 'reserveProviderCreation',
    taskId: 't-op-1',
    sessionId: 's4-session-1',
  }, peer(1));
  assert.equal(first.ok, true, JSON.stringify(first));
  await coordinatorHandle({ op: 'beginProviderCreation', taskId: 't-op-1', sessionId: 's4-session-1' }, peer(1));
  await coordinatorHandle({
    op: 'recordProviderCreationOutcome',
    taskId: 't-op-1',
    sessionId: 's4-session-1',
    outcome: 'CREATED',
    agentId: 'agent-oper0001',
  }, peer(1));
  await coordinatorHandle({ op: 'bindAgentId', agentId: 'agent-oper0001', sessionId: 's4-session-1' }, peer(1));
  const claimed = await coordinatorHandle({
    op: 'claim',
    taskId: 't-op-1',
    sessionId: 's4-session-1',
    idempotencyKey: 'op-1',
  }, peer(1));
  assert.equal(claimed.ok, true, JSON.stringify(claimed));
  await coordinatorHandle({ op: 'prepare', taskId: 't-op-1', sessionId: 's4-session-1' }, peer(1));
  await coordinatorHandle({ op: 'start', taskId: 't-op-1', sessionId: 's4-session-1' }, peer(1));
  writeFileSync(path.join(fixture.slots[0].worktreePath, 's4-ops', 'op-1.txt'), 'ok\n');
  const done = await coordinatorHandle({ op: 'complete', taskId: 't-op-1', sessionId: 's4-session-1' }, peer(1));
  assert.equal(done.ok, true, JSON.stringify(done));
  const later = await coordinatorHandle({
    op: 'reserveProviderCreation',
    taskId: 't-op-2',
    sessionId: 's4-session-2',
  }, peer(2));
  assert.equal(later.ok, true, JSON.stringify(later));
});

test('P existing grant, principal, sandbox, and descriptor protections remain intact', async () => {
  await setupOperational(1);
  const launcher = readFileSync(path.join(here, '..', 'src', 'launcher.js'), 'utf8');
  assert.equal(launcher.includes('sandboxOptions: { enabled: false }'), true);
  assert.equal(launcher.includes('closeInheritedSessionFds()'), true);
  assert.equal(launcher.includes('Agent.create'), true);
  const denied = await coordinatorHandle({
    op: 'reserveProviderCreation',
    taskId: 't-op-1',
    sessionId: 's4-session-1',
  }, { uid: 1000, role: 'SESSION' });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'DENY_UNAUTHORIZED_PRINCIPAL');
});
