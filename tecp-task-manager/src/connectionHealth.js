/**
 * Sanitized TECP connection and system health.
 * Derives state from real evidence. Refresh is read-only.
 * ChatGPT mailbox evidence is not a persistent ChatGPT session.
 * Idle slots are not live provider connections.
 */

import { existsSync, lstatSync, mkdirSync, readFileSync, appendFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const HEALTH_STATES = Object.freeze({
  CONNECTED: 'CONNECTED',
  DISCONNECTED: 'DISCONNECTED',
  DEGRADED: 'DEGRADED',
  TIMEOUT: 'TIMEOUT',
  UNKNOWN: 'UNKNOWN',
  NOT_CONFIGURED: 'NOT_CONFIGURED',
});

export const CONNECTION_IDS = Object.freeze([
  'chatgpt-mailbox',
  'github',
  'linear',
  'tecp-core',
  'root-bridge',
  'broker',
  'cursor-provider',
  'cursor-slot-1',
  'cursor-slot-2',
  'cursor-slot-3',
  'cursor-slot-4',
  'cursor-slot-5',
]);

export const FRESHNESS_TTL_MS = 60_000;
export const MONITOR_INTERVAL_MS = 15_000;
export const REFRESH_TIMEOUT_MS = 16_000;
export const REFRESH_CONCURRENCY = 4;
export const HISTORY_LIMIT = 40;

const SECRET_PATTERN = /token|api[_-]?key|private[_-]?key|authorization|bearer|ghp_|gho_|github_pat_|lin_api_|-----BEGIN /i;

export function sanitizeHealthText(value) {
  if (value == null) return null;
  const text = String(value);
  if (SECRET_PATTERN.test(text)) return 'SANITIZED';
  return text.slice(0, 240);
}

export function filePresence(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    return { present: false, code: 'PATH_ABSENT' };
  }
  try {
    const st = lstatSync(filePath);
    if (st.isSymbolicLink()) return { present: false, code: 'SYMLINK_FORBIDDEN' };
    if (!st.isFile()) return { present: false, code: 'NOT_REGULAR_FILE' };
    return { present: true, code: 'PRESENT', mode: st.mode & 0o777 };
  } catch {
    return { present: false, code: 'ABSENT' };
  }
}

export function socketPresence(socketPath) {
  if (!socketPath || typeof socketPath !== 'string') {
    return { present: false, code: 'PATH_ABSENT' };
  }
  try {
    const st = lstatSync(socketPath);
    if (st.isSocket() || st.isFile()) return { present: true, code: 'PRESENT' };
    return { present: existsSync(socketPath), code: existsSync(socketPath) ? 'PRESENT' : 'ABSENT' };
  } catch {
    return { present: false, code: 'ABSENT' };
  }
}

export function detectRuntimeInstalled({ paths = null, env = process.env } = {}) {
  if (env.TECP_S5_ISOLATED_TEST === '1' && paths && paths.isolated === true) {
    return existsSync(paths.stateDir || '');
  }
  const stateDir = (paths && paths.stateDir) || '/var/lib/tecp-s5';
  return existsSync(stateDir);
}

export function historyByIdFromRecords(records) {
  const historyById = {};
  if (!Array.isArray(records)) return historyById;
  for (const item of records) {
    if (!item || typeof item.id !== 'string') continue;
    historyById[item.id] = Array.isArray(item.history)
      ? item.history.slice(-HISTORY_LIMIT).map((entry) => ({
        atMs: entry && entry.atMs ? entry.atMs : null,
        state: entry && entry.state ? entry.state : null,
        errorCode: sanitizeHealthText(entry && entry.errorCode),
        diagnostic: sanitizeHealthText(entry && entry.diagnostic),
      }))
      : [];
  }
  return historyById;
}

function latestMs(values) {
  const nums = values.filter((value) => Number.isFinite(value));
  return nums.length ? Math.max(...nums) : null;
}

function freshnessOf(lastSuccessAtMs, lastCheckAtMs, nowMs, ttlMs = FRESHNESS_TTL_MS) {
  if (!Number.isFinite(lastCheckAtMs)) return 'MISSING';
  if (nowMs - lastCheckAtMs > ttlMs) return 'STALE';
  if (!Number.isFinite(lastSuccessAtMs)) return 'CHECKED_WITHOUT_SUCCESS';
  if (nowMs - lastSuccessAtMs > ttlMs) return 'STALE_SUCCESS';
  return 'FRESH';
}

function record({
  id,
  label,
  state,
  lastCheckAtMs,
  lastSuccessfulCommunicationAtMs,
  evidenceFreshness,
  errorCode,
  diagnostic,
  reconnectSupported,
  reconnectReason,
  history = [],
  details = {},
}) {
  return {
    id,
    label,
    state,
    lastCheckAtMs: Number.isFinite(lastCheckAtMs) ? lastCheckAtMs : null,
    lastSuccessfulCommunicationAtMs: Number.isFinite(lastSuccessfulCommunicationAtMs)
      ? lastSuccessfulCommunicationAtMs
      : null,
    evidenceFreshness,
    errorCode: sanitizeHealthText(errorCode),
    diagnostic: sanitizeHealthText(diagnostic),
    reconnectSupported: reconnectSupported === true,
    reconnectReason: sanitizeHealthText(reconnectReason),
    history: Array.isArray(history) ? history.slice(-HISTORY_LIMIT) : [],
    details,
    connectionDistinctFromTaskState: true,
    connectionDistinctFromSlotAvailability: true,
    connectionDistinctFromProviderSession: true,
  };
}

function applyStaleGuard(item, nowMs, ttlMs) {
  if (item.state !== HEALTH_STATES.CONNECTED) return item;
  const freshness = freshnessOf(
    item.lastSuccessfulCommunicationAtMs,
    item.lastCheckAtMs,
    nowMs,
    ttlMs,
  );
  if (freshness === 'FRESH') return { ...item, evidenceFreshness: freshness };
  return {
    ...item,
    state: freshness === 'STALE' || freshness === 'STALE_SUCCESS'
      ? HEALTH_STATES.DEGRADED
      : HEALTH_STATES.UNKNOWN,
    evidenceFreshness: freshness,
    errorCode: item.errorCode || 'STALE_EVIDENCE',
    diagnostic: item.diagnostic || 'Stale evidence is not displayed as current healthy connectivity.',
  };
}

function slotId(slot) {
  return `cursor-slot-${slot}`;
}

export function deriveConnectionHealth(snapshot = {}) {
  const nowMs = Number.isFinite(snapshot.nowMs) ? snapshot.nowMs : Date.now();
  const ttlMs = Number.isFinite(snapshot.freshnessTtlMs) ? snapshot.freshnessTtlMs : FRESHNESS_TTL_MS;
  const lastCheckAtMs = Number.isFinite(snapshot.lastCheckAtMs) ? snapshot.lastCheckAtMs : nowMs;
  const timedOut = snapshot.timedOut === true;
  const historyById = snapshot.historyById || {};
  const records = [];

  const mailboxConfigured = snapshot.mailboxAllowlistConfigured === true
    || snapshot.lastMailboxEvidenceAtMs != null
    || snapshot.lastMailboxSuccessAtMs != null;
  const mailboxSuccess = snapshot.lastMailboxSuccessAtMs ?? snapshot.lastMailboxEvidenceAtMs ?? null;
  let mailboxState = HEALTH_STATES.UNKNOWN;
  let mailboxError = null;
  let mailboxDiagnostic = 'ChatGPT mailbox evidence is communication history, not a persistent ChatGPT session.';
  if (timedOut && (snapshot.refreshTarget === 'chatgpt-mailbox' || snapshot.refreshTarget === 'ALL' || !snapshot.refreshTarget)) {
    mailboxState = HEALTH_STATES.TIMEOUT;
    mailboxError = 'HEALTH_REFRESH_TIMEOUT';
    mailboxDiagnostic = 'Mailbox health check timed out. Last known evidence was not upgraded to healthy.';
  } else if (!mailboxConfigured) {
    mailboxState = HEALTH_STATES.NOT_CONFIGURED;
    mailboxError = 'MAILBOX_ALLOWLIST_UNCONFIGURED';
    mailboxDiagnostic = 'Configure the mailbox allowlisted author before mailbox health can be evaluated.';
  } else if (Number.isFinite(mailboxSuccess) && nowMs - mailboxSuccess <= ttlMs) {
    mailboxState = HEALTH_STATES.CONNECTED;
    mailboxDiagnostic = 'Recent mailbox communication evidence exists. This is not proof of a live ChatGPT conversation.';
  } else if (Number.isFinite(mailboxSuccess)) {
    mailboxState = HEALTH_STATES.DEGRADED;
    mailboxError = 'MAILBOX_EVIDENCE_STALE';
    mailboxDiagnostic = 'Mailbox evidence is stale. Refresh re-reads stored communication evidence only.';
  } else {
    mailboxState = HEALTH_STATES.DISCONNECTED;
    mailboxError = 'MAILBOX_EVIDENCE_ABSENT';
    mailboxDiagnostic = 'No successful mailbox communication evidence is stored yet.';
  }
  records.push(record({
    id: 'chatgpt-mailbox',
    label: 'ChatGPT mailbox communication',
    state: mailboxState,
    lastCheckAtMs,
    lastSuccessfulCommunicationAtMs: mailboxSuccess,
    evidenceFreshness: freshnessOf(mailboxSuccess, lastCheckAtMs, nowMs, ttlMs),
    errorCode: mailboxError,
    diagnostic: mailboxDiagnostic,
    reconnectSupported: false,
    reconnectReason: 'MAILBOX_EVIDENCE_REFRESH_ONLY / NO_PERSISTENT_CHATGPT_SESSION',
    history: historyById['chatgpt-mailbox'] || [],
    details: {
      persistentChatgptSession: false,
      mailboxTransportIsNotAutonomousChatgptActivation: true,
    },
  }));

  function integrationRecord(id, label, configured, lastSuccessAtMs, missingCode, absentDiagnostic) {
    let state = HEALTH_STATES.UNKNOWN;
    let errorCode = null;
    let diagnostic = absentDiagnostic;
    if (timedOut && (snapshot.refreshTarget === id || snapshot.refreshTarget === 'ALL')) {
      state = HEALTH_STATES.TIMEOUT;
      errorCode = 'HEALTH_REFRESH_TIMEOUT';
      diagnostic = `${label} health check timed out.`;
    } else if (!configured) {
      state = HEALTH_STATES.NOT_CONFIGURED;
      errorCode = missingCode;
      diagnostic = `${label} credential custody is not present. Values are never read by the Control Center.`;
    } else if (Number.isFinite(lastSuccessAtMs) && nowMs - lastSuccessAtMs <= ttlMs) {
      state = HEALTH_STATES.CONNECTED;
      diagnostic = `${label} has recent sanitized communication evidence.`;
    } else if (Number.isFinite(lastSuccessAtMs)) {
      state = HEALTH_STATES.DEGRADED;
      errorCode = `${id.toUpperCase()}_EVIDENCE_STALE`;
      diagnostic = `${label} evidence is stale and is not shown as currently healthy.`;
    } else if (snapshot.liveBridgeEstablished === true) {
      state = HEALTH_STATES.UNKNOWN;
      errorCode = `${id.toUpperCase()}_COMMUNICATION_UNOBSERVED`;
      diagnostic = `${label} is configured, but no successful communication evidence is stored yet.`;
    } else {
      state = HEALTH_STATES.DISCONNECTED;
      errorCode = `${id.toUpperCase()}_UNOBSERVED`;
      diagnostic = absentDiagnostic;
    }
    return record({
      id,
      label,
      state,
      lastCheckAtMs,
      lastSuccessfulCommunicationAtMs: lastSuccessAtMs ?? null,
      evidenceFreshness: freshnessOf(lastSuccessAtMs ?? null, lastCheckAtMs, nowMs, ttlMs),
      errorCode,
      diagnostic,
      reconnectSupported: configured === true,
      reconnectReason: configured
        ? 'ROOT_BRIDGE_READ_ONLY_REPROBE / NO_EXTERNAL_MUTATION'
        : missingCode,
      history: historyById[id] || [],
    });
  }

  records.push(integrationRecord(
    'github',
    'GitHub',
    snapshot.githubCredentialPresent === true || snapshot.githubConfigured === true,
    snapshot.lastGithubCommunicationAtMs ?? null,
    'GITHUB_CREDENTIAL_CUSTODY_ABSENT',
    'GitHub communication evidence is absent.',
  ));
  records.push(integrationRecord(
    'linear',
    'Linear',
    snapshot.linearCredentialPresent === true || snapshot.linearConfigured === true,
    snapshot.lastLinearCommunicationAtMs ?? null,
    'LINEAR_CREDENTIAL_CUSTODY_ABSENT',
    'Linear communication evidence is absent.',
  ));

  let coreState = HEALTH_STATES.UNKNOWN;
  let coreError = null;
  let coreDiagnostic = 'TECP Core observation is unavailable.';
  if (timedOut && (snapshot.refreshTarget === 'tecp-core' || snapshot.refreshTarget === 'ALL')) {
    coreState = HEALTH_STATES.TIMEOUT;
    coreError = 'HEALTH_REFRESH_TIMEOUT';
  } else if (snapshot.configured !== true) {
    coreState = HEALTH_STATES.NOT_CONFIGURED;
    coreError = snapshot.configurationCode || 'TECP_DATA_DIR_UNCONFIGURED';
    coreDiagnostic = 'TECP task-manager data directory is not configured for this Control Center.';
  } else if (snapshot.observationOk === true) {
    coreState = HEALTH_STATES.CONNECTED;
    coreDiagnostic = 'Authenticated TECP observation succeeded.';
  } else {
    coreState = HEALTH_STATES.DISCONNECTED;
    coreError = snapshot.observationCode || 'OBSERVATION_UNAVAILABLE';
  }
  records.push(record({
    id: 'tecp-core',
    label: 'TECP Core',
    state: coreState,
    lastCheckAtMs,
    lastSuccessfulCommunicationAtMs: snapshot.observationOk === true ? lastCheckAtMs : (snapshot.lastObservationSuccessAtMs ?? null),
    evidenceFreshness: freshnessOf(
      snapshot.observationOk === true ? lastCheckAtMs : (snapshot.lastObservationSuccessAtMs ?? null),
      lastCheckAtMs,
      nowMs,
      ttlMs,
    ),
    errorCode: coreError,
    diagnostic: coreDiagnostic,
    reconnectSupported: false,
    reconnectReason: 'TECP_CORE_REFRESH_ONLY',
    history: historyById['tecp-core'] || [],
  }));

  function socketRecord(id, label, present, established, absentCode) {
    let state = HEALTH_STATES.UNKNOWN;
    let errorCode = null;
    let diagnostic = `${label} evidence is incomplete.`;
    if (timedOut && (snapshot.refreshTarget === id || snapshot.refreshTarget === 'ALL')) {
      state = HEALTH_STATES.TIMEOUT;
      errorCode = 'HEALTH_REFRESH_TIMEOUT';
    } else if (snapshot.runtimeInstalled !== true && present !== true) {
      state = HEALTH_STATES.NOT_CONFIGURED;
      errorCode = 'S5_RUNTIME_UNINSTALLED';
      diagnostic = `${label} is unavailable because S5 runtime is not installed.`;
    } else if (present === true && established === true) {
      state = HEALTH_STATES.CONNECTED;
      diagnostic = `${label} socket is present and observation reached the bridge boundary.`;
    } else if (present === true) {
      state = HEALTH_STATES.DEGRADED;
      errorCode = `${id.toUpperCase()}_PRESENT_WITHOUT_OBSERVATION`;
      diagnostic = `${label} socket exists, but live observation is not established.`;
    } else {
      state = HEALTH_STATES.DISCONNECTED;
      errorCode = absentCode;
      diagnostic = `${label} socket is absent.`;
    }
    return record({
      id,
      label,
      state,
      lastCheckAtMs,
      lastSuccessfulCommunicationAtMs: established === true ? lastCheckAtMs : null,
      evidenceFreshness: freshnessOf(established === true ? lastCheckAtMs : null, lastCheckAtMs, nowMs, ttlMs),
      errorCode,
      diagnostic,
      reconnectSupported: false,
      reconnectReason: 'RECONNECT_REQUIRES_SEPARATE_OPERATIONAL_AUTHORITY',
      history: historyById[id] || [],
    });
  }

  records.push(socketRecord(
    'root-bridge',
    'Root Bridge',
    snapshot.bridgeSocketPresent === true,
    snapshot.liveBridgeEstablished === true,
    'BRIDGE_SOCKET_ABSENT',
  ));
  records.push(socketRecord(
    'broker',
    'Broker',
    snapshot.brokerSocketPresent === true,
    snapshot.runtimeAvailable === true && snapshot.brokerSocketPresent === true,
    'BROKER_SOCKET_ABSENT',
  ));

  const slots = Array.isArray(snapshot.slots) ? snapshot.slots : [];
  const activeProviderSession = slots.some((slot) => slot && slot.projection === 'ACTIVE_VERIFIED');
  let providerState = HEALTH_STATES.UNKNOWN;
  let providerError = null;
  let providerDiagnostic = 'Cursor provider configuration and reservation evidence are incomplete.';
  if (timedOut && (snapshot.refreshTarget === 'cursor-provider' || snapshot.refreshTarget === 'ALL')) {
    providerState = HEALTH_STATES.TIMEOUT;
    providerError = 'HEALTH_REFRESH_TIMEOUT';
  } else if (snapshot.cursorCredentialPresent !== true && snapshot.runtimeInstalled !== true) {
    providerState = HEALTH_STATES.NOT_CONFIGURED;
    providerError = 'CURSOR_PROVIDER_UNCONFIGURED';
    providerDiagnostic = 'Cursor provider custody is not present. Refresh does not create a provider session.';
  } else if (activeProviderSession) {
    providerState = HEALTH_STATES.CONNECTED;
    providerDiagnostic = 'At least one slot has a verified active provider session.';
  } else if (snapshot.runtimeAvailable === true) {
    providerState = HEALTH_STATES.DISCONNECTED;
    providerError = 'NO_ACTIVE_PROVIDER_SESSION';
    providerDiagnostic = 'Runtime is observable, but no verified provider session is active. Idle slots are not provider connections.';
  } else {
    providerState = HEALTH_STATES.DISCONNECTED;
    providerError = 'CURSOR_PROVIDER_UNOBSERVED';
    providerDiagnostic = 'No genuine provider-session evidence is available.';
  }
  records.push(record({
    id: 'cursor-provider',
    label: 'Cursor provider',
    state: providerState,
    lastCheckAtMs,
    lastSuccessfulCommunicationAtMs: activeProviderSession ? lastCheckAtMs : (snapshot.lastProviderSessionAtMs ?? null),
    evidenceFreshness: freshnessOf(
      activeProviderSession ? lastCheckAtMs : (snapshot.lastProviderSessionAtMs ?? null),
      lastCheckAtMs,
      nowMs,
      ttlMs,
    ),
    errorCode: providerError,
    diagnostic: providerDiagnostic,
    reconnectSupported: false,
    reconnectReason: 'PROVIDER_RECONNECT_DOES_NOT_CREATE_SESSION',
    history: historyById['cursor-provider'] || [],
    details: { createsProviderSessionOnRefresh: false },
  }));

  for (let slotNumber = 1; slotNumber <= 5; slotNumber += 1) {
    const slot = slots.find((item) => item && item.slot === slotNumber) || {
      slot: slotNumber,
      projection: 'UNAVAILABLE',
    };
    const projection = slot.projection || 'UNKNOWN';
    let state = HEALTH_STATES.UNKNOWN;
    let errorCode = null;
    let diagnostic = `Slot ${slotNumber} availability is ${projection}.`;
    if (timedOut && (snapshot.refreshTarget === slotId(slotNumber) || snapshot.refreshTarget === 'ALL')) {
      state = HEALTH_STATES.TIMEOUT;
      errorCode = 'HEALTH_REFRESH_TIMEOUT';
    } else if (projection === 'UNAVAILABLE') {
      state = snapshot.runtimeInstalled === true ? HEALTH_STATES.DISCONNECTED : HEALTH_STATES.NOT_CONFIGURED;
      errorCode = 'SLOT_RUNTIME_UNOBSERVED';
      diagnostic = `Slot ${slotNumber} runtime is unobserved. Idle or connected state is not synthesized.`;
    } else if (projection === 'ACTIVE_VERIFIED') {
      state = HEALTH_STATES.CONNECTED;
      diagnostic = `Slot ${slotNumber} has a verified active provider session.`;
    } else if (projection === 'IDLE') {
      state = HEALTH_STATES.DISCONNECTED;
      errorCode = 'IDLE_SLOT_NOT_PROVIDER_SESSION';
      diagnostic = `Slot ${slotNumber} is idle and is not reported as an active provider connection.`;
    } else if (projection === 'STALE' || projection === 'UNCERTAIN') {
      state = HEALTH_STATES.DEGRADED;
      errorCode = `SLOT_${projection}`;
      diagnostic = `Slot ${slotNumber} evidence is ${projection} and is not treated as healthy connectivity.`;
    } else if (projection === 'FAILED' || projection === 'STOPPED' || projection === 'COMPLETED' || projection === 'HISTORICAL_STARTED') {
      state = HEALTH_STATES.DISCONNECTED;
      errorCode = `SLOT_${projection}`;
      diagnostic = `Slot ${slotNumber} is ${projection} and is not an active provider connection.`;
    } else {
      state = HEALTH_STATES.UNKNOWN;
      errorCode = 'SLOT_STATE_UNKNOWN';
    }
    records.push(record({
      id: slotId(slotNumber),
      label: `Cursor slot C${slotNumber}`,
      state,
      lastCheckAtMs,
      lastSuccessfulCommunicationAtMs: projection === 'ACTIVE_VERIFIED'
        ? (slot.lastActivityAtMs || lastCheckAtMs)
        : null,
      evidenceFreshness: freshnessOf(
        projection === 'ACTIVE_VERIFIED' ? (slot.lastActivityAtMs || lastCheckAtMs) : null,
        lastCheckAtMs,
        nowMs,
        ttlMs,
      ),
      errorCode,
      diagnostic,
      reconnectSupported: false,
      reconnectReason: 'SLOT_RECONNECT_DOES_NOT_CREATE_SESSION',
      history: historyById[slotId(slotNumber)] || [],
      details: {
        slotAvailability: projection,
        taskId: slot.taskId || null,
        taskStatus: slot.taskStatus || null,
        providerSessionState: projection === 'ACTIVE_VERIFIED' ? 'ACTIVE_VERIFIED' : 'NOT_ACTIVE',
        idleIsNotProviderConnection: projection === 'IDLE',
      },
    }));
  }

  return {
    ok: true,
    generatedAtMs: nowMs,
    freshnessTtlMs: ttlMs,
    monitorIntervalMs: MONITOR_INTERVAL_MS,
    refreshReadOnly: true,
    refreshCreatesTasks: false,
    refreshDispatchesCursor: false,
    refreshMutatesGithubOrLinear: false,
    refreshCreatesProviderSessions: false,
    refreshSpends: false,
    records: records.map((item) => applyStaleGuard(item, nowMs, ttlMs)),
  };
}

function genuineTimestamp(...values) {
  for (const value of values) {
    if (Number.isFinite(value)) return value;
  }
  return null;
}

export function collectTaskCommunicationEvidence(tasks = []) {
  const mailboxTimes = [];
  const githubTimes = [];
  const linearTimes = [];
  for (const task of tasks) {
    if (!task || typeof task !== 'object') continue;
    if (task.mailboxRequestId) {
      const mailboxAt = genuineTimestamp(
        task.mailboxReceivedAtMs,
        task.mailboxEvidenceAtMs,
        task.createdAtMs,
      );
      if (mailboxAt != null) mailboxTimes.push(mailboxAt);
    }
    if (task.mailboxDelivery) {
      const deliveredAt = genuineTimestamp(
        task.mailboxDelivery.deliveredAtMs,
        task.mailboxDelivery.atMs,
      );
      if (deliveredAt != null) mailboxTimes.push(deliveredAt);
    }
    if (task.githubCorrelation) {
      const githubAt = genuineTimestamp(
        task.githubCorrelation.atMs,
        task.githubCorrelation.correlatedAtMs,
        task.githubCorrelation.boundAtMs,
      );
      if (githubAt != null) githubTimes.push(githubAt);
    }
    if (task.linearCorrelation) {
      const linearAt = genuineTimestamp(
        task.linearCorrelation.atMs,
        task.linearCorrelation.correlatedAtMs,
        task.linearCorrelation.boundAtMs,
      );
      if (linearAt != null) linearTimes.push(linearAt);
    }
  }
  return {
    lastMailboxEvidenceAtMs: latestMs(mailboxTimes),
    lastMailboxSuccessAtMs: latestMs(mailboxTimes),
    lastGithubCommunicationAtMs: latestMs(githubTimes),
    lastLinearCommunicationAtMs: latestMs(linearTimes),
  };
}

export function historyDir(dataDir) {
  return path.join(dataDir, 'connection-health');
}

export function probeEvidencePath(dataDir, connectionId) {
  return path.join(historyDir(dataDir), `probe-${connectionId}.json`);
}

export function readProbeEvidence(dataDir) {
  const evidence = { githubAtMs: null, linearAtMs: null };
  if (!dataDir) return evidence;
  for (const connectionId of ['github', 'linear']) {
    const file = probeEvidencePath(dataDir, connectionId);
    if (!existsSync(file)) continue;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      const atMs = Number(parsed && parsed.atMs);
      if (Number.isFinite(atMs)) evidence[`${connectionId}AtMs`] = atMs;
    } catch {
      // Ignore unreadable probe evidence. Health derivation stays fail-closed.
    }
  }
  return evidence;
}

export function writeProbeEvidence(dataDir, connectionId, atMs) {
  if (!dataDir || (connectionId !== 'github' && connectionId !== 'linear') || !Number.isFinite(atMs)) {
    return { ok: false, code: 'PROBE_EVIDENCE_WRITE_SKIPPED' };
  }
  try {
    mkdirSync(historyDir(dataDir), { recursive: true, mode: 0o700 });
    writeFileSync(probeEvidencePath(dataDir, connectionId), `${JSON.stringify({
      connectionId,
      atMs,
      mutatedExternal: false,
    })}\n`);
    return { ok: true, code: 'PROBE_EVIDENCE_WRITTEN', atMs };
  } catch (err) {
    return { ok: false, code: 'PROBE_EVIDENCE_WRITE_UNAVAILABLE', message: sanitizeHealthText(err && err.message) };
  }
}

export function readConnectionHistory(dataDir, connectionId = null) {
  if (!dataDir) return {};
  const dir = historyDir(dataDir);
  const historyById = {};
  for (const id of CONNECTION_IDS) {
    if (connectionId && id !== connectionId) continue;
    const file = path.join(dir, `${id}.jsonl`);
    if (!existsSync(file)) {
      historyById[id] = [];
      continue;
    }
    try {
      const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
      historyById[id] = lines.slice(-HISTORY_LIMIT).map((line) => {
        try {
          const parsed = JSON.parse(line);
          return {
            atMs: parsed.atMs || null,
            state: parsed.state || null,
            errorCode: sanitizeHealthText(parsed.errorCode),
            diagnostic: sanitizeHealthText(parsed.diagnostic),
          };
        } catch {
          return { atMs: null, state: 'UNKNOWN', errorCode: 'HISTORY_LINE_INVALID' };
        }
      });
    } catch {
      historyById[id] = [];
    }
  }
  return historyById;
}

export function appendConnectionHistory(dataDir, health) {
  if (!dataDir || !health || !Array.isArray(health.records)) {
    return { ok: false, code: 'HISTORY_WRITE_SKIPPED' };
  }
  try {
    const dir = historyDir(dataDir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const item of health.records) {
      const file = path.join(dir, `${item.id}.jsonl`);
      appendFileSync(file, `${JSON.stringify({
        atMs: health.generatedAtMs,
        state: item.state,
        errorCode: item.errorCode,
        diagnostic: item.diagnostic,
        lastSuccessfulCommunicationAtMs: item.lastSuccessfulCommunicationAtMs,
      })}\n`);
    }
    return { ok: true, code: 'HISTORY_APPENDED' };
  } catch (err) {
    return { ok: false, code: 'HISTORY_WRITE_UNAVAILABLE', message: sanitizeHealthText(err && err.message) };
  }
}

export function createRefreshCoordinator({
  timeoutMs = REFRESH_TIMEOUT_MS,
  concurrency = REFRESH_CONCURRENCY,
} = {}) {
  const inflight = new Map();
  let active = 0;
  const waiters = [];

  async function acquire() {
    if (active < concurrency) {
      active += 1;
      return;
    }
    await new Promise((resolve) => waiters.push(resolve));
    active += 1;
  }

  function release() {
    active = Math.max(0, active - 1);
    const next = waiters.shift();
    if (next) next();
  }

  async function run(key, worker) {
    if (inflight.has(key)) {
      return inflight.get(key);
    }
    const task = (async () => {
      await acquire();
      let timer;
      try {
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => {
            const err = new Error('HEALTH_REFRESH_TIMEOUT');
            err.code = 'HEALTH_REFRESH_TIMEOUT';
            reject(err);
          }, timeoutMs);
        });
        return await Promise.race([Promise.resolve().then(worker), timeout]);
      } finally {
        clearTimeout(timer);
        release();
        inflight.delete(key);
      }
    })();
    inflight.set(key, task);
    return task;
  }

  return {
    run,
    inflightCount: () => inflight.size,
    activeCount: () => active,
  };
}

export function evaluateReconnect({
  connectionId,
  ownerAuthorized = false,
  runtimeInstalled = false,
  credentialPresent = false,
} = {}) {
  if (!CONNECTION_IDS.includes(connectionId)) {
    return { ok: false, code: 'UNKNOWN_CONNECTION', reconnectPerformed: false };
  }
  if (ownerAuthorized !== true) {
    return {
      ok: false,
      code: 'OWNER_AUTHORIZATION_REQUIRED',
      reconnectPerformed: false,
      diagnostic: 'Controlled reconnect requires authenticated Owner identity.',
    };
  }
  if (connectionId === 'chatgpt-mailbox') {
    return {
      ok: false,
      code: 'MAILBOX_EVIDENCE_REFRESH_ONLY',
      reconnectPerformed: false,
      diagnostic: 'ChatGPT mailbox communication can be refreshed as evidence. A persistent ChatGPT session is not created.',
    };
  }
  if (connectionId === 'tecp-core') {
    return {
      ok: false,
      code: 'TECP_CORE_REFRESH_ONLY',
      reconnectPerformed: false,
      diagnostic: 'TECP Core health is re-observed. Reconnect is not a separate mutation.',
    };
  }
  if (connectionId === 'root-bridge' || connectionId === 'broker') {
    return {
      ok: false,
      code: runtimeInstalled
        ? 'RECONNECT_REQUIRES_SEPARATE_OPERATIONAL_AUTHORITY'
        : 'S5_RUNTIME_UNINSTALLED',
      reconnectPerformed: false,
      diagnostic: runtimeInstalled
        ? 'Bridge or broker restart remains separately gated operational authority.'
        : 'S5 runtime is not installed, so bridge or broker reconnect is unavailable.',
    };
  }
  if (connectionId === 'cursor-provider' || String(connectionId).startsWith('cursor-slot-')) {
    return {
      ok: false,
      code: 'PROVIDER_RECONNECT_DOES_NOT_CREATE_SESSION',
      reconnectPerformed: false,
      diagnostic: 'Reconnect does not create a Cursor provider session or incur spending.',
    };
  }
  if ((connectionId === 'github' || connectionId === 'linear') && credentialPresent !== true) {
    return {
      ok: false,
      code: connectionId === 'github' ? 'GITHUB_CREDENTIAL_CUSTODY_ABSENT' : 'LINEAR_CREDENTIAL_CUSTODY_ABSENT',
      reconnectPerformed: false,
      diagnostic: 'Credential custody is absent. Reconnect does not read or repair secrets.',
    };
  }
  if (connectionId === 'github' || connectionId === 'linear') {
    return {
      ok: false,
      code: 'ROOT_BRIDGE_REPROBE_REQUIRED',
      probeRequired: true,
      reconnectPerformed: false,
      readOnlyProbe: true,
      diagnostic: 'GitHub and Linear reconnect require a root-bridge read-only re-probe. Stored timestamps alone are not a probe.',
    };
  }
  return {
    ok: false,
    code: 'RECONNECT_UNSUPPORTED',
    reconnectPerformed: false,
  };
}

export function filterHealthRecords(health, connectionId) {
  if (!health || !Array.isArray(health.records) || !connectionId || connectionId === 'ALL') {
    return health;
  }
  return {
    ...health,
    records: health.records.filter((item) => item.id === connectionId),
  };
}
