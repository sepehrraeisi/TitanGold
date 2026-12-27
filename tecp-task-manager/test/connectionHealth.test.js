import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  HEALTH_STATES,
  CONNECTION_IDS,
  deriveConnectionHealth,
  createRefreshCoordinator,
  evaluateReconnect,
  appendConnectionHistory,
  readConnectionHistory,
  sanitizeHealthText,
  filePresence,
  collectTaskCommunicationEvidence,
  detectRuntimeInstalled,
  writeProbeEvidence,
  readProbeEvidence,
} from '../src/connectionHealth.js';
import { mkdirSync } from 'node:fs';

test('derives twelve connection records and never treats mailbox or idle slots as persistent sessions', () => {
  const nowMs = 1_000_000;
  const health = deriveConnectionHealth({
    nowMs,
    lastCheckAtMs: nowMs,
    configured: true,
    observationOk: true,
    liveBridgeEstablished: false,
    runtimeAvailable: false,
    runtimeInstalled: false,
    mailboxAllowlistConfigured: true,
    lastMailboxSuccessAtMs: nowMs - 1000,
    githubCredentialPresent: false,
    linearCredentialPresent: false,
    cursorCredentialPresent: false,
    slots: [
      { slot: 1, projection: 'IDLE', taskId: null },
      { slot: 2, projection: 'UNAVAILABLE', taskId: null },
    ],
  });
  assert.equal(health.records.length, CONNECTION_IDS.length);
  const mailbox = health.records.find((item) => item.id === 'chatgpt-mailbox');
  assert.equal(mailbox.state, HEALTH_STATES.CONNECTED);
  assert.equal(mailbox.details.persistentChatgptSession, false);
  const slot = health.records.find((item) => item.id === 'cursor-slot-1');
  assert.equal(slot.state, HEALTH_STATES.DISCONNECTED);
  assert.equal(slot.details.idleIsNotProviderConnection, true);
  assert.equal(slot.details.providerSessionState, 'NOT_ACTIVE');
  const completed = deriveConnectionHealth({
    nowMs,
    lastCheckAtMs: nowMs,
    configured: true,
    observationOk: true,
    runtimeInstalled: true,
    slots: [{ slot: 1, projection: 'COMPLETED', taskId: 'done-1' }],
  }).records.find((item) => item.id === 'cursor-slot-1');
  assert.equal(completed.state, HEALTH_STATES.DISCONNECTED);
  assert.equal(completed.details.providerSessionState, 'NOT_ACTIVE');
  const github = health.records.find((item) => item.id === 'github');
  assert.equal(github.state, HEALTH_STATES.NOT_CONFIGURED);
  assert.equal(health.refreshReadOnly, true);
  assert.equal(health.refreshCreatesTasks, false);
  assert.equal(health.refreshSpends, false);
});

test('stale connected evidence is degraded and never remains falsely healthy', () => {
  const nowMs = 1_000_000;
  const health = deriveConnectionHealth({
    nowMs,
    lastCheckAtMs: nowMs,
    freshnessTtlMs: 1000,
    configured: true,
    observationOk: true,
    mailboxAllowlistConfigured: true,
    lastMailboxSuccessAtMs: nowMs - 5000,
    githubCredentialPresent: true,
    lastGithubCommunicationAtMs: nowMs - 5000,
    slots: [],
  });
  const mailbox = health.records.find((item) => item.id === 'chatgpt-mailbox');
  assert.equal(mailbox.state, HEALTH_STATES.DEGRADED);
  const github = health.records.find((item) => item.id === 'github');
  assert.equal(github.state, HEALTH_STATES.DEGRADED);
});

test('timeout and missing configuration remain explicit', () => {
  const health = deriveConnectionHealth({
    nowMs: 50,
    configured: false,
    configurationCode: 'TECP_DATA_DIR_UNCONFIGURED',
    timedOut: true,
    refreshTarget: 'ALL',
    mailboxAllowlistConfigured: false,
    slots: [],
  });
  assert.equal(health.records.find((item) => item.id === 'tecp-core').state, HEALTH_STATES.TIMEOUT);
  assert.equal(health.records.find((item) => item.id === 'chatgpt-mailbox').state, HEALTH_STATES.TIMEOUT);
});

test('refresh coordinator deduplicates in-flight work and times out', async () => {
  const coordinator = createRefreshCoordinator({ timeoutMs: 30, concurrency: 1 });
  let started = 0;
  const slow = () => coordinator.run('ALL', async () => {
    started += 1;
    await new Promise((resolve) => setTimeout(resolve, 80));
    return 'done';
  });
  const first = slow();
  const second = slow();
  await assert.rejects(first, /HEALTH_REFRESH_TIMEOUT/);
  await assert.rejects(second, /HEALTH_REFRESH_TIMEOUT/);
  assert.equal(started, 1);
});

test('reconnect stays bounded and sanitizes secrets', () => {
  const denied = evaluateReconnect({ connectionId: 'github', ownerAuthorized: false });
  assert.equal(denied.code, 'OWNER_AUTHORIZATION_REQUIRED');
  const mailbox = evaluateReconnect({ connectionId: 'chatgpt-mailbox', ownerAuthorized: true });
  assert.equal(mailbox.reconnectPerformed, false);
  assert.equal(mailbox.code, 'MAILBOX_EVIDENCE_REFRESH_ONLY');
  const provider = evaluateReconnect({ connectionId: 'cursor-provider', ownerAuthorized: true });
  assert.equal(provider.code, 'PROVIDER_RECONNECT_DOES_NOT_CREATE_SESSION');
  const github = evaluateReconnect({ connectionId: 'github', ownerAuthorized: true, credentialPresent: true });
  assert.equal(github.ok, false);
  assert.equal(github.code, 'ROOT_BRIDGE_REPROBE_REQUIRED');
  assert.equal(github.probeRequired, true);
  assert.equal(github.reconnectPerformed, false);
  const installedBridge = evaluateReconnect({
    connectionId: 'root-bridge',
    ownerAuthorized: true,
    runtimeInstalled: true,
  });
  assert.equal(installedBridge.code, 'RECONNECT_REQUIRES_SEPARATE_OPERATIONAL_AUTHORITY');
  const uninstalledBridge = evaluateReconnect({
    connectionId: 'root-bridge',
    ownerAuthorized: true,
    runtimeInstalled: false,
  });
  assert.equal(uninstalledBridge.code, 'S5_RUNTIME_UNINSTALLED');
  assert.equal(sanitizeHealthText('ghp_abcdefghijklmnopqrstuvwxyz1234'), 'SANITIZED');
});

test('installed runtime with a missing bridge socket is disconnected rather than uninstalled', () => {
  const nowMs = 1_000_000;
  const health = deriveConnectionHealth({
    nowMs,
    lastCheckAtMs: nowMs,
    configured: true,
    observationOk: false,
    liveBridgeEstablished: false,
    runtimeInstalled: true,
    bridgeSocketPresent: false,
    brokerSocketPresent: false,
    mailboxAllowlistConfigured: true,
    slots: [],
  });
  const bridge = health.records.find((item) => item.id === 'root-bridge');
  assert.equal(bridge.state, HEALTH_STATES.DISCONNECTED);
  assert.equal(bridge.errorCode, 'BRIDGE_SOCKET_ABSENT');
  const isolatedRoot = mkdtempSync(path.join(os.tmpdir(), 'tecp-health-install-'));
  mkdirSync(isolatedRoot, { recursive: true });
  assert.equal(detectRuntimeInstalled({
    env: { TECP_S5_ISOLATED_TEST: '1' },
    paths: { isolated: true, stateDir: isolatedRoot },
  }), true);
});

test('probe evidence is durable communication evidence without reading secrets', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tecp-health-probe-'));
  const written = writeProbeEvidence(dir, 'github', 1234);
  assert.equal(written.ok, true);
  assert.equal(readProbeEvidence(dir).githubAtMs, 1234);
});

test('communication evidence ignores later task mutation timestamps', () => {
  const evidence = collectTaskCommunicationEvidence([{
    mailboxRequestId: 'req-1',
    createdAtMs: 100,
    updatedAtMs: 900,
    lastActivityAtMs: 900,
    githubCorrelation: { externalId: 'gh-1', atMs: 200 },
    linearCorrelation: { externalId: 'lin-1' },
  }, {
    githubCorrelation: { externalId: 'gh-2' },
    updatedAtMs: 950,
    lastActivityAtMs: 950,
  }]);
  assert.equal(evidence.lastMailboxSuccessAtMs, 100);
  assert.equal(evidence.lastGithubCommunicationAtMs, 200);
  assert.equal(evidence.lastLinearCommunicationAtMs, null);
});

test('failed observation and live bridge establishment stay truthful', () => {
  const nowMs = 1_000_000;
  const failed = deriveConnectionHealth({
    nowMs,
    lastCheckAtMs: nowMs,
    configured: true,
    observationOk: false,
    observationCode: 'OBSERVATION_UNAVAILABLE',
    liveBridgeEstablished: false,
    runtimeInstalled: false,
    mailboxAllowlistConfigured: true,
    slots: [],
  });
  assert.equal(failed.records.find((item) => item.id === 'tecp-core').state, HEALTH_STATES.DISCONNECTED);
  const live = deriveConnectionHealth({
    nowMs,
    lastCheckAtMs: nowMs,
    configured: true,
    observationOk: true,
    liveBridgeEstablished: true,
    runtimeAvailable: true,
    runtimeInstalled: true,
    bridgeSocketPresent: true,
    brokerSocketPresent: true,
    mailboxAllowlistConfigured: true,
    slots: [{ slot: 1, projection: 'IDLE' }],
  });
  assert.equal(live.records.find((item) => item.id === 'root-bridge').state, HEALTH_STATES.CONNECTED);
  assert.equal(live.records.find((item) => item.id === 'broker').state, HEALTH_STATES.CONNECTED);
  const unobservedBroker = deriveConnectionHealth({
    nowMs,
    lastCheckAtMs: nowMs,
    configured: true,
    observationOk: true,
    liveBridgeEstablished: true,
    runtimeAvailable: false,
    runtimeInstalled: true,
    bridgeSocketPresent: true,
    brokerSocketPresent: true,
    mailboxAllowlistConfigured: true,
    slots: [{ slot: 1, projection: 'UNAVAILABLE' }],
  });
  assert.equal(unobservedBroker.records.find((item) => item.id === 'broker').state, HEALTH_STATES.DEGRADED);
});

test('history persistence stores sanitized state transitions', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tecp-health-'));
  const health = deriveConnectionHealth({
    nowMs: 10,
    configured: true,
    observationOk: true,
    mailboxAllowlistConfigured: false,
    slots: [],
  });
  const written = appendConnectionHistory(dir, health);
  assert.equal(written.ok, true);
  const history = readConnectionHistory(dir, 'tecp-core');
  assert.equal(history['tecp-core'].length, 1);
  const raw = readFileSync(path.join(dir, 'connection-health', 'tecp-core.jsonl'), 'utf8');
  assert.equal(raw.includes('ghp_'), false);
  assert.equal(filePresence(path.join(dir, 'missing.token')).present, false);
});
