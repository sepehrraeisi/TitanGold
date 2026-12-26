/**
 * Prepared operational session lifecycle.
 * Does not start unless allowOperationalLaunch is true and the Owner grant is installed.
 */

import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { brokerRequest } from './brokerClient.js';
import { launchGovernedLocalAgent } from './launcher.js';
import { s5RuntimePaths } from './osPrincipal.js';
import { loadSessionInstruction } from './sessionInstruction.js';

function walkFiles(root, acc = []) {
  if (!statSync(root, { throwIfNoEntry: false })) return acc;
  const st = statSync(root);
  if (st.isFile()) {
    acc.push(root);
    return acc;
  }
  if (!st.isDirectory()) return acc;
  for (const name of readdirSync(root).sort()) {
    if (name === '.git' || name === 'node_modules') continue;
    walkFiles(path.join(root, name), acc);
  }
  return acc;
}

export function sdkExecutionInterval({ sendStartedAtMs, waitEndedAtMs, waited } = {}) {
  return {
    startedAtMs: Number.isFinite(sendStartedAtMs) ? sendStartedAtMs : null,
    endedAtMs: Number.isFinite(waitEndedAtMs) ? waitEndedAtMs : null,
    sdkDurationMs: waited && Number.isFinite(waited.durationMs) ? waited.durationMs : null,
    providerStatus: waited && waited.status ? waited.status : null,
    providerRunId: waited && waited.id ? waited.id : null,
  };
}

export function runBoundedChecksumTask(worktreePath, relativeOut) {
  const startedAtMs = Date.now();
  const rounds = Number(process.env.TECP_S5_CHECKSUM_ROUNDS || '800000');
  const opsRoot = path.join(worktreePath, 's5-ops');
  mkdirSync(opsRoot, { recursive: true });
  let hex = createHash('sha256').update(`start:${relativeOut}\n`).digest('hex');
  if (statSync(opsRoot, { throwIfNoEntry: false })) {
    for (const filePath of walkFiles(opsRoot)) {
      hex = createHash('sha256').update(hex).update(readFileSync(filePath)).digest('hex');
    }
  }
  for (let round = 0; round < rounds; round += 1) {
    hex = createHash('sha256').update(hex).update(String(round)).digest('hex');
  }
  const endedAtMs = Date.now();
  const outPath = path.join(worktreePath, relativeOut);
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify({
    kind: 'S5_BOUNDED_CHECKSUM_TASK',
    sha256: hex,
    startedAtMs,
    endedAtMs,
    rounds,
  }, null, 2)}\n`);
  return { startedAtMs, endedAtMs, sha256: hex };
}

async function waitForGroupStart(groupId, sessionId) {
  const deadline = Date.now() + Number(process.env.TECP_S5_GROUP_WAIT_MS || '120000');
  while (Date.now() < deadline) {
    const status = await brokerRequest({ op: 'groupAwaitStart', groupId, sessionId });
    if (!status.ok && status.code === 'GROUP_ABORTED') return status;
    if (status.ok && status.code === 'GROUP_STARTED') return status;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return { ok: false, code: 'GROUP_START_TIMEOUT' };
}

export async function runPreparedSession({
  slot,
  taskId,
  prompt = null,
  allowOperationalLaunch = false,
} = {}) {
  if (allowOperationalLaunch !== true) {
    return { ok: false, code: 'DENY_OPERATIONAL_LAUNCH_BEFORE_OWNER_GRANT' };
  }
  if (prompt) {
    return { ok: false, code: 'CALLER_PROMPT_SUBSTITUTION_FORBIDDEN' };
  }
  const paths = s5RuntimePaths();
  const bound = paths.slots.find((entry) => entry.slot === slot);
  if (!bound) return { ok: false, code: 'UNKNOWN_SLOT' };

  const instruction = loadSessionInstruction({ taskId });
  if (!instruction.ok) return instruction;

  const launched = await launchGovernedLocalAgent({
    slot,
    prompt: instruction.prompt,
    taskId,
    allowOperationalLaunch: true,
  });
  if (!launched.ok) return launched;
  if (launched.intercepted !== true && launched.invokedProvider !== true) {
    return { ok: false, code: 'PROVIDER_CREATION_EVIDENCE_REQUIRED', launched };
  }

  const bind = await brokerRequest({
    op: 'bindAgentId',
    agentId: launched.agentId,
    sessionId: bound.sessionId,
    taskId,
  });
  if (!bind.ok) {
    if (launched.agent && typeof launched.agent.close === 'function') await launched.agent.close();
    await brokerRequest({
      op: 'reconcileFailedLaunch',
      taskId,
      sessionId: bound.sessionId,
      reason: bind.code || 'BIND_FAILED',
    }).catch(() => {});
    return bind;
  }

  const claimed = await brokerRequest({
    op: 'claim',
    taskId,
    sessionId: bound.sessionId,
    idempotencyKey: `${bound.sessionId}:${taskId}`,
  });
  if (!claimed.ok) {
    if (launched.agent && typeof launched.agent.close === 'function') await launched.agent.close();
    await brokerRequest({
      op: 'reconcileFailedLaunch',
      taskId,
      sessionId: bound.sessionId,
      reason: claimed.code || 'CLAIM_FAILED',
    }).catch(() => {});
    return claimed;
  }

  await brokerRequest({ op: 'prepare', taskId, sessionId: bound.sessionId });
  const started = await brokerRequest({ op: 'start', taskId, sessionId: bound.sessionId });
  if (!started.ok) {
    if (launched.agent && typeof launched.agent.close === 'function') await launched.agent.close();
    await brokerRequest({
      op: 'reconcileFailedLaunch',
      taskId,
      sessionId: bound.sessionId,
      reason: started.code || 'START_FAILED',
    }).catch(() => {});
    return started;
  }

  let cancelled = false;
  let completedOk = false;
  let reconciled = false;
  let heartbeatInFlight = Promise.resolve();
  const heartbeat = setInterval(() => {
    heartbeatInFlight = heartbeatInFlight.then(() => brokerRequest({
      op: 'heartbeat',
      taskId,
      sessionId: bound.sessionId,
      fencingToken: claimed.fencingToken,
    })).catch(() => {});
  }, 10_000);

  const stopHeartbeat = async () => {
    clearInterval(heartbeat);
    await heartbeatInFlight;
  };

  const reconcileIfNeeded = async (reason) => {
    if (completedOk || reconciled) return;
    reconciled = true;
    await brokerRequest({
      op: 'reconcileFailedLaunch',
      taskId,
      sessionId: bound.sessionId,
      reason: reason || 'SESSION_FAILED',
    }).catch(() => {});
  };

  const shutdown = async () => {
    cancelled = true;
    await stopHeartbeat();
    if (launched.agent && typeof launched.agent.close === 'function') {
      await launched.agent.close();
    }
    await reconcileIfNeeded('SESSION_SHUTDOWN');
  };
  process.once('SIGTERM', () => { shutdown().catch(() => {}); });
  process.once('SIGINT', () => { shutdown().catch(() => {}); });

  const groupId = process.env.TECP_S5_GROUP_ID || null;
  if (groupId) {
    const ready = await brokerRequest({ op: 'groupReady', groupId, sessionId: bound.sessionId });
    if (!ready.ok) {
      await shutdown();
      return ready;
    }
    const startedGroup = await waitForGroupStart(groupId, bound.sessionId);
    if (!startedGroup.ok) {
      await shutdown();
      return startedGroup;
    }
  }

  try {
    let execution = null;
    if (launched.intercepted === true || launched.substituted === true) {
      const relativeOut = process.env.TECP_S5_TASK_OUTPUT
        || (instruction.instruction.expectedResult && instruction.instruction.expectedResult.path)
        || `s5-ops/${taskId}.json`;
      const worktreePath = paths.isolated ? bound.worktreePath : process.cwd();
      execution = runBoundedChecksumTask(worktreePath, relativeOut.replace(/^.*FILE:/, ''));
    } else {
      const sendStartedAtMs = Date.now();
      const run = await launched.agent.send(instruction.prompt);
      const waited = await run.wait();
      execution = sdkExecutionInterval({
        sendStartedAtMs,
        waitEndedAtMs: Date.now(),
        waited,
      });
    }
    await stopHeartbeat();
    if (cancelled) {
      await reconcileIfNeeded('SESSION_CANCELLED');
      return { ok: false, code: 'SESSION_CANCELLED', agentId: launched.agentId };
    }
    const verifiedTerminal = launched.intercepted === true || launched.substituted === true
      ? Boolean(execution && execution.sha256)
      : Boolean(execution && execution.providerStatus && execution.endedAtMs);
    if (!verifiedTerminal) {
      await reconcileIfNeeded('TERMINAL_STATE_UNVERIFIED');
      return {
        ok: false,
        code: 'UNCERTAIN_TERMINAL_STATE',
        agentId: launched.agentId,
        sessionId: bound.sessionId,
        note: 'Process disappearance or missing provider terminal evidence is not treated as success',
        execution,
      };
    }
    const completed = await brokerRequest({ op: 'complete', taskId, sessionId: bound.sessionId });
    if (!completed.ok) {
      await reconcileIfNeeded(completed.code || 'COMPLETE_FAILED');
      return {
        ...completed,
        agentId: launched.agentId,
        sessionId: bound.sessionId,
        intercepted: launched.intercepted === true,
        invokedProvider: launched.invokedProvider === true,
        instructionDigest: instruction.instruction.digest,
        lifecycle: {
          processStarted: true,
          providerAttempted: true,
          providerCreated: launched.invokedProvider === true,
          running: true,
          terminal: launched.intercepted === true
            ? 'INTERCEPTED'
            : (launched.substituted === true ? 'SUBSTITUTED_CREATED' : ((execution && execution.providerStatus) || 'UNKNOWN')),
        },
        execution,
      };
    }
    completedOk = true;
    return {
      ...completed,
      agentId: launched.agentId,
      sessionId: bound.sessionId,
      intercepted: launched.intercepted === true,
      invokedProvider: launched.invokedProvider === true,
      instructionDigest: instruction.instruction.digest,
      lifecycle: {
        processStarted: true,
        providerAttempted: true,
        providerCreated: launched.invokedProvider === true,
        running: true,
        terminal: launched.intercepted === true
          ? 'INTERCEPTED'
          : (launched.substituted === true ? 'SUBSTITUTED_CREATED' : ((execution && execution.providerStatus) || 'UNKNOWN')),
      },
      execution,
    };
  } finally {
    await shutdown();
  }
}
