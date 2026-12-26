import { generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import { canonicalS5GrantPayload, S5_GRANT_CLAIM_ORDER } from '../src/missionGrant.js';
import { buildFrozenPrestartManifest, hashFrozenManifest } from '../src/frozenManifest.js';
import { canonicalFileResource } from '../src/canonicalResources.js';

export function makeIsolatedRoot() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'tecp-s5-'));
  process.env.TECP_S5_ISOLATED_TEST = '1';
  process.env.TECP_S5_TEST_ROOT = root;
  mkdirSync(path.join(root, 'impl', 'tecp-s5-runtime'), { recursive: true });
  mkdirSync(path.join(root, 'impl', 'tecp-task-manager'), { recursive: true });
  mkdirSync(path.join(root, 'impl', 'tecp'), { recursive: true });
  mkdirSync(path.join(root, 'snapshot'), { recursive: true });
  mkdirSync(path.join(root, 'wrapper'), { recursive: true });
  mkdirSync(path.join(root, 'control'), { recursive: true });
  mkdirSync(path.join(root, 'authority'), { recursive: true });
  mkdirSync(path.join(root, 'rules'), { recursive: true });
  mkdirSync(path.join(root, 'task-manager'), { recursive: true });
  mkdirSync(path.join(root, 'control', 'provider-reservations'), { recursive: true });
  writeFileSync(path.join(root, 'control', 'cursor-api.key'), 'isolated-test-key-not-a-secret\n');
  writeFileSync(path.join(root, 'wrapper', 'tecp-s5-exec'), '#!/bin/bash\n');
  writeFileSync(path.join(root, 'wrapper', 'tecp-s5-contain'), '#!/bin/bash\n');
  writeFileSync(path.join(root, 'rules', 'rule01.mdc'), 'rule01\n');
  writeFileSync(path.join(root, 'rules', 'rule02.mdc'), 'rule02\n');
  writeFileSync(path.join(root, 'impl', 'tecp-s5-runtime', 'marker.txt'), 'impl\n');
  execFileSync('git', ['init'], { cwd: path.join(root, 'impl') });
  execFileSync('git', ['config', 'user.email', 's5@local'], { cwd: path.join(root, 'impl') });
  execFileSync('git', ['config', 'user.name', 's5'], { cwd: path.join(root, 'impl') });
  execFileSync('git', ['add', '.'], { cwd: path.join(root, 'impl') });
  execFileSync('git', ['commit', '-m', 'impl'], { cwd: path.join(root, 'impl') });
  const template = path.join(root, 'template');
  mkdirSync(path.join(template, 's5-ops'), { recursive: true });
  execFileSync('git', ['init'], { cwd: template });
  execFileSync('git', ['config', 'user.email', 's5@local'], { cwd: template });
  execFileSync('git', ['config', 'user.name', 's5'], { cwd: template });
  writeFileSync(path.join(template, 'README'), 'baseline\n');
  execFileSync('git', ['add', 'README'], { cwd: template });
  execFileSync('git', ['commit', '-m', 'baseline'], { cwd: template });
  const baseline = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: template, encoding: 'utf8' }).trim();
  const slots = [];
  for (let slot = 1; slot <= 5; slot += 1) {
    const wt = path.join(root, `w${slot}`);
    execFileSync('git', ['clone', '--no-local', template, wt]);
    mkdirSync(path.join(wt, 's5-ops'), { recursive: true });
    slots.push({
      slot,
      principalId: `tecp-s5-${slot}`,
      principalUid: 2000 + slot,
      sessionId: `s5-session-${slot}`,
      worktreePath: wt,
    });
  }
  process.env.TECP_S5_TEST_BASELINE_SHA = baseline;
  writeFileSync(path.join(root, 'control', 'principals.json'), `${JSON.stringify({ slots }, null, 2)}\n`);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  writeFileSync(path.join(root, 'control', 'test-owner.pub.pem'), publicKey.export({ type: 'spki', format: 'pem' }));
  writeFileSync(path.join(root, 'control', 'test-kid.txt'), 's5-test-kid\n');
  return { root, slots, baseline, privateKey, publicKey };
}

export function freezeAndSign(fixture, tasks, overrides = {}) {
  const manifest = buildFrozenPrestartManifest();
  const hash = hashFrozenManifest(manifest);
  writeFileSync(path.join(fixture.root, 'control', 'frozen-prestart-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const now = Date.now();
  const claims = {
    alg: 'Ed25519',
    domain: 'TECP-S5-MISSION-GRANT-V1',
    exp: now + 60 * 60 * 1000,
    frozenManifestSha256: hash,
    heartbeatPolicy: { ttlMs: 30_000, missLimit: 2 },
    iss: 'owner-s5',
    jti: overrides.jti || 's5-jti-test-001',
    kid: 's5-test-kid',
    kind: 'TECP_S5_MISSION_GRANT_V1',
    leasePolicy: { claimTtlMs: 60_000, runningTtlMs: 120_000 },
    maxConcurrentSessions: 5,
    missionId: 'tecp-s5-operational-concurrency-20261223-001',
    nbf: now - 1000,
    principals: fixture.slots.map((s) => s.principalId),
    purpose: 'S5_REAL_INTEGRATED_CURSOR',
    recoveryPolicy: { silentReassignment: false },
    resourceAllowlist: [...new Set(tasks.flatMap((t) => t.fileAllowlist))],
    sessionSlots: fixture.slots.map((s) => ({
      slot: s.slot,
      principalId: s.principalId,
      sessionId: s.sessionId,
      worktreePath: s.worktreePath,
    })),
    tasks: tasks.map((t) => ({ taskId: t.taskId, allowlist: t.fileAllowlist })),
    usageLimits: { maxAgents: 5 },
    validationSequence: ['PHASE_A_TWO'],
    ...overrides.claims,
  };
  for (const key of S5_GRANT_CLAIM_ORDER) {
    if (!(key in claims)) throw new Error(`missing ${key}`);
  }
  const payload = canonicalS5GrantPayload(claims);
  const signature = sign(null, Buffer.from(payload, 'utf8'), fixture.privateKey).toString('base64');
  const envelope = { claims, signature };
  writeFileSync(path.join(fixture.root, 'authority', 'mission-grant.json'), `${JSON.stringify(envelope, null, 2)}\n`);
  return { envelope, hash, claims };
}

export function logical(rel) {
  return canonicalFileResource(rel);
}

export function peer(slot) {
  return { uid: 2000 + slot, role: 'SESSION' };
}

export async function armLaunch(coordinatorHandle, slot, taskId, agentId) {
  const sessionId = `s5-session-${slot}`;
  const id = agentId || `agent-slot${slot}-${String(taskId).replace(/[^A-Za-z0-9]/g, '').slice(-12)}xx`;
  const reserved = await coordinatorHandle({ op: 'reserveProviderCreation', taskId, sessionId }, peer(slot));
  if (!reserved.ok) return reserved;
  const begun = await coordinatorHandle({ op: 'beginProviderCreation', taskId, sessionId }, peer(slot));
  if (!begun.ok) return begun;
  const created = await coordinatorHandle({
    op: 'recordProviderCreationOutcome',
    taskId,
    sessionId,
    outcome: 'CREATED',
    agentId: id,
  }, peer(slot));
  if (!created.ok) return created;
  const bound = await coordinatorHandle({ op: 'bindAgentId', agentId: id, sessionId, taskId }, peer(slot));
  if (!bound.ok) return bound;
  return { ok: true, code: 'OK', agentId: id, reserved, bound };
}
