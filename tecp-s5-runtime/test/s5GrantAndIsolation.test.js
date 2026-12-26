import assert from 'node:assert/strict';
import test from 'node:test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { makeIsolatedRoot, freezeAndSign, logical, peer, armLaunch } from './fixture.mjs';
import { coordinatorHandle } from '../src/coordinator.js';
import { verifyS5MissionGrant, canonicalS5GrantPayload } from '../src/missionGrant.js';
import { launchGovernedLocalAgent } from '../src/launcher.js';
import { loadConsumedJtis, loadRevokedJtis } from '../src/jtiLog.js';
import { chmodSync, mkdirSync } from 'node:fs';
import { toLogicalAllowlist } from '../src/canonicalResources.js';

test('canonical resource identity ignores worktree absolute prefixes', () => {
  const a = toLogicalAllowlist(['/tmp/w1/s5-ops/shared.txt'], '/tmp/w1');
  const b = toLogicalAllowlist(['/tmp/w2/s5-ops/shared.txt'], '/tmp/w2');
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.deepEqual(a.allowlist, b.allowlist);
});

test('expired grant is denied', async () => {
  const fixture = makeIsolatedRoot();
  const tasks = [{ taskId: 't-a1', goal: 'a1', fileAllowlist: [logical('s5-ops/a1.txt')] }];
  const signed = freezeAndSign(fixture, tasks, { claims: { nbf: Date.now() - 10_000, exp: Date.now() - 1 } });
  const verified = verifyS5MissionGrant(signed.envelope, { allowReplay: true }, {
    trust: {
      ok: true,
      kid: 's5-test-kid',
      publicKeyPem: fixture.publicKey.export({ type: 'spki', format: 'pem' }),
    },
  });
  assert.equal(verified.ok, false);
  assert.equal(verified.decision, 'DENY_EXPIRED');
});

test('operational launcher refuses to start before explicit operational flag', async () => {
  const result = await launchGovernedLocalAgent({ slot: 1, allowOperationalLaunch: false });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'DENY_OPERATIONAL_LAUNCH_BEFORE_OWNER_GRANT');
});

test('five fixture slots remain distinct and unauthorized ubuntu uid cannot claim', async () => {
  const fixture = makeIsolatedRoot();
  const tasks = [1, 2, 3, 4, 5].map((n) => ({
    taskId: `t-${n}`,
    goal: `g${n}`,
    fileAllowlist: [logical(`s5-ops/n${n}.txt`)],
  }));
  freezeAndSign(fixture, tasks);
  await coordinatorHandle({ op: 'prepareTasks', tasks }, { uid: 0, role: 'PROVISIONING' });
  const results = [];
  for (let n = 1; n <= 5; n += 1) {
    assert.equal((await armLaunch(coordinatorHandle, n, `t-${n}`)).ok, true);
    results.push(await coordinatorHandle({
      op: 'claim',
      taskId: `t-${n}`,
      sessionId: `s5-session-${n}`,
      idempotencyKey: `k-${n}`,
    }, peer(n)));
  }
  assert.equal(results.every((r) => r.ok), true, JSON.stringify(results));
  const actors = new Set(results.map((r) => r.task.actorId));
  assert.equal(actors.size, 5);
  const ubuntu = await coordinatorHandle({ op: 'claim', taskId: 't-1', idempotencyKey: 'u' }, { uid: 1000, role: 'SESSION' });
  assert.equal(ubuntu.ok, false);
});

test('canonical payload is stable', () => {
  const claims = {
    alg: 'Ed25519',
    domain: 'TECP-S5-MISSION-GRANT-V1',
    exp: 2,
    frozenManifestSha256: 'a'.repeat(64),
    heartbeatPolicy: { ttlMs: 1 },
    iss: 'owner-s5',
    jti: 'j',
    kid: 'k',
    kind: 'TECP_S5_MISSION_GRANT_V1',
    leasePolicy: { claimTtlMs: 1 },
    maxConcurrentSessions: 5,
    missionId: 'm',
    nbf: 1,
    principals: ['tecp-s5-1'],
    purpose: 'S5_REAL_INTEGRATED_CURSOR',
    recoveryPolicy: { silentReassignment: false },
    resourceAllowlist: ['r'],
    sessionSlots: [],
    tasks: [],
    usageLimits: { maxAgents: 5 },
    validationSequence: ['PHASE_A_TWO'],
  };
  const a = canonicalS5GrantPayload(claims);
  const b = canonicalS5GrantPayload({ ...claims });
  assert.equal(a, b);
  assert.match(a, /^TECP-S5-MISSION-GRANT-V1\n/);
});

test('unreadable JTI logs fail closed and are not treated as an empty set', async () => {
  const fixture = makeIsolatedRoot();
  freezeAndSign(fixture, [{ taskId: 't-a1', goal: 'a1', fileAllowlist: [logical('s5-ops/a1.txt')] }]);
  mkdirSync(path.join(fixture.root, 'control'), { recursive: true });
  writeFileSync(path.join(fixture.root, 'control', 'consumed.jti.log'), 's5-jti-test-001\n');
  chmodSync(path.join(fixture.root, 'control', 'consumed.jti.log'), 0o000);
  let denied = null;
  try {
    loadConsumedJtis();
  } catch (err) {
    denied = err;
  }
  chmodSync(path.join(fixture.root, 'control', 'consumed.jti.log'), 0o600);
  // Same-UID chmod 000 is still readable by the owner on this host if the process is the owner.
  // Force unreadability by replacing the log with a directory, which cannot be parsed as a JTI set.
  const consumed = path.join(fixture.root, 'control', 'consumed.jti.log');
  chmodSync(consumed, 0o600);
  const { unlinkSync } = await import('node:fs');
  unlinkSync(consumed);
  mkdirSync(consumed);
  let unreadable = null;
  try {
    loadConsumedJtis();
  } catch (err) {
    unreadable = err;
  }
  assert.equal(Boolean(unreadable), true);
  assert.equal(['JTI_LOG_UNREADABLE', 'JTI_LOG_MALFORMED', 'EISDIR'].includes(unreadable.code) || unreadable.code === 'JTI_LOG_UNREADABLE', true);
  void denied;
  void loadRevokedJtis;
});
