import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { createS5ProductOrchestrator } from '../../tecp-task-manager/src/taskManager.js';
import os from 'node:os';
import path from 'node:path';
import { handleBridgeRequest } from '../src/externalBridgeBroker.js';

function uidOf(user) {
  const got = spawnSync('id', ['-u', user], { encoding: 'utf8' });
  if (got.status !== 0) return null;
  return Number(String(got.stdout).trim());
}

test('connection health observe stays sanitized and denies non-provisioning principals', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 's5-health-xprin-'));
  mkdirSync(path.join(root, 'control'), { recursive: true });
  mkdirSync(path.join(root, 'task-manager'), { recursive: true });
  writeFileSync(path.join(root, 'control', 'github-issues.token'), 'ghp_this_must_never_leak_from_health\n', { mode: 0o600 });

  const previous = {
    isolated: process.env.TECP_S5_ISOLATED_TEST,
    testRoot: process.env.TECP_S5_TEST_ROOT,
    dataDir: process.env.TECP_S5_TASK_MANAGER_DATA_DIR,
    fixture: process.env.TECP_S5_OFFLINE_FIXTURE,
    allow: process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS,
  };
  process.env.TECP_S5_ISOLATED_TEST = '1';
  process.env.TECP_S5_TEST_ROOT = root;
  process.env.TECP_S5_TASK_MANAGER_DATA_DIR = path.join(root, 'task-manager');
  process.env.TECP_S5_OFFLINE_FIXTURE = '1';
  process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS = 'sepehrraeisi';

  try {
    const selfUid = typeof process.getuid === 'function' ? process.getuid() : null;
    const observed = await handleBridgeRequest({
      peer: { uid: selfUid },
      request: { op: 'OBSERVE', requestId: `health-${Date.now()}` },
    });
    assert.equal(observed.ok, true);
    assert.ok(observed.connectionHealth);
    assert.equal(observed.connectionHealth.records.length, 12);
    const serialized = JSON.stringify(observed);
    assert.equal(serialized.includes('ghp_this_must_never_leak_from_health'), false);
    assert.equal(observed.credentialPresence.github, true);
    assert.equal(observed.connectionHealth.refreshReadOnly, true);
    const mailbox = observed.connectionHealth.records.find((item) => item.id === 'chatgpt-mailbox');
    assert.equal(mailbox.details.persistentChatgptSession, false);
    assert.ok(observed.connectionHealth.records.some((item) => Array.isArray(item.history) && item.history.length > 0));

    const reprobe = await handleBridgeRequest({
      peer: { uid: selfUid },
      request: { op: 'HEALTH_REPROBE', requestId: `reprobe-${Date.now()}`, connectionId: 'github' },
    });
    assert.equal(reprobe.ok, true);
    assert.equal(reprobe.code, 'FIXTURE_REPROBE_OK');
    assert.equal(reprobe.mutatedExternal, false);
    assert.equal(JSON.stringify(reprobe).includes('ghp_this_must_never_leak_from_health'), false);

    const tokenAfterReprobe = readFileSync(path.join(root, 'control', 'github-issues.token'), 'utf8');
    assert.equal(tokenAfterReprobe.includes('ghp_this_must_never_leak_from_health'), true);

    const foreignUsers = ['tecp-s5-1', 'tecp-s4-1', 'nobody'];
    let denied = null;
    for (const user of foreignUsers) {
      const uid = uidOf(user);
      if (!Number.isInteger(uid) || uid === selfUid) continue;
      denied = await handleBridgeRequest({
        peer: { uid },
        request: { op: 'OBSERVE', requestId: `deny-${user}-${Date.now()}` },
      });
      if (denied && denied.code === 'BRIDGE_CALLER_UNAUTHORIZED') break;
    }
    assert.ok(denied, 'cross-principal denial requires a non-self OS uid');
    assert.equal(denied.code, 'BRIDGE_CALLER_UNAUTHORIZED');

    const tokenAfter = readFileSync(path.join(root, 'control', 'github-issues.token'), 'utf8');
    assert.equal(tokenAfter.includes('ghp_this_must_never_leak_from_health'), true);
  } finally {
    if (previous.isolated === undefined) delete process.env.TECP_S5_ISOLATED_TEST;
    else process.env.TECP_S5_ISOLATED_TEST = previous.isolated;
    if (previous.testRoot === undefined) delete process.env.TECP_S5_TEST_ROOT;
    else process.env.TECP_S5_TEST_ROOT = previous.testRoot;
    if (previous.dataDir === undefined) delete process.env.TECP_S5_TASK_MANAGER_DATA_DIR;
    else process.env.TECP_S5_TASK_MANAGER_DATA_DIR = previous.dataDir;
    if (previous.fixture === undefined) delete process.env.TECP_S5_OFFLINE_FIXTURE;
    else process.env.TECP_S5_OFFLINE_FIXTURE = previous.fixture;
    if (previous.allow === undefined) delete process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS;
    else process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS = previous.allow;
  }
});

test('live control center history comes from the root bridge and does not open an inaccessible store', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 's5-health-live-hist-'));
  mkdirSync(path.join(root, 'control'), { recursive: true });
  mkdirSync(path.join(root, 'task-manager'), { recursive: true });
  const unread = mkdtempSync(path.join(os.tmpdir(), 's5-health-unread-'));
  chmodSync(unread, 0o000);

  const previous = {
    isolated: process.env.TECP_S5_ISOLATED_TEST,
    testRoot: process.env.TECP_S5_TEST_ROOT,
    dataDir: process.env.TECP_S5_TASK_MANAGER_DATA_DIR,
    fixture: process.env.TECP_S5_OFFLINE_FIXTURE,
    allow: process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS,
  };
  process.env.TECP_S5_ISOLATED_TEST = '1';
  process.env.TECP_S5_TEST_ROOT = root;
  process.env.TECP_S5_TASK_MANAGER_DATA_DIR = unread;
  delete process.env.TECP_S5_OFFLINE_FIXTURE;
  process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS = 'sepehrraeisi';

  try {
    const orch = createS5ProductOrchestrator({ dataDir: unread, env: process.env });
    const refreshed = await orch.refreshConnectionHealth({});
    assert.equal(refreshed.health.records.length, 12);
    assert.ok(refreshed.health.records.some((item) => Array.isArray(item.history) && item.history.length > 0));
    const bridge = refreshed.health.records.find((item) => item.id === 'root-bridge');
    assert.equal(bridge.state, 'DISCONNECTED');
    assert.equal(bridge.errorCode, 'BRIDGE_SOCKET_ABSENT');
    assert.equal(refreshed.runtimeInstalled, true);

    writeFileSync(path.join(root, 'bridge.sock'), 'present-not-a-listener\n');
    const established = await orch.refreshConnectionHealth({});
    const establishedBridge = established.health.records.find((item) => item.id === 'root-bridge');
    assert.equal(establishedBridge.state, 'CONNECTED');
    const lastHistory = establishedBridge.history[establishedBridge.history.length - 1];
    assert.ok(lastHistory);
    assert.equal(lastHistory.state, 'CONNECTED');
    assert.equal(lastHistory.errorCode, null);
  } finally {
    chmodSync(unread, 0o700);
    if (previous.isolated === undefined) delete process.env.TECP_S5_ISOLATED_TEST;
    else process.env.TECP_S5_ISOLATED_TEST = previous.isolated;
    if (previous.testRoot === undefined) delete process.env.TECP_S5_TEST_ROOT;
    else process.env.TECP_S5_TEST_ROOT = previous.testRoot;
    if (previous.dataDir === undefined) delete process.env.TECP_S5_TASK_MANAGER_DATA_DIR;
    else process.env.TECP_S5_TASK_MANAGER_DATA_DIR = previous.dataDir;
    if (previous.fixture === undefined) delete process.env.TECP_S5_OFFLINE_FIXTURE;
    else process.env.TECP_S5_OFFLINE_FIXTURE = previous.fixture;
    if (previous.allow === undefined) delete process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS;
    else process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS = previous.allow;
  }
});
