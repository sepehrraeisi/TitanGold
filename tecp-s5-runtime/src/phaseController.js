/**
 * Installed operational phase controller.
 * Prepares a signed group, waits for every member to reach RUNNING, then
 * releases a single start. Simulated intercept overlap is not genuine Cursor
 * concurrency.
 */

import { spawn } from 'node:child_process';
import { brokerRequest } from './brokerClient.js';
import { s5RuntimePaths } from './osPrincipal.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function usefulOverlapSeconds(intervals) {
  if (!Array.isArray(intervals) || intervals.length < 2) return 0;
  const starts = intervals.map((entry) => entry.startedAtMs).filter(Number.isFinite);
  const ends = intervals.map((entry) => entry.endedAtMs).filter(Number.isFinite);
  if (starts.length !== intervals.length || ends.length !== intervals.length) return 0;
  const overlapMs = Math.min(...ends) - Math.max(...starts);
  return overlapMs > 0 ? overlapMs / 1000 : 0;
}

function launchMember({ slot, taskId, groupId, outputRel, createWorkRounds, checksumRounds }) {
  const paths = s5RuntimePaths();
  const child = spawn(paths.wrapperPath, [
    String(slot),
    paths.nodeBin,
    `${paths.snapshotRoot}/tecp-s5-runtime/src/cli.js`,
    'run-session',
    '--slot',
    String(slot),
    '--task-id',
    taskId,
    '--operational',
    'true',
  ], {
    env: {
      ...process.env,
      TECP_S5_GROUP_ID: groupId,
      TECP_S5_TASK_OUTPUT: outputRel,
      TECP_S5_INTERCEPT_CREATE_WORK_ROUNDS: String(createWorkRounds || 0),
      TECP_S5_CHECKSUM_ROUNDS: String(checksumRounds || 800000),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  const done = new Promise((resolve) => {
    child.on('close', (code) => {
      let parsed = null;
      try { parsed = JSON.parse(stdout.trim().split('\n').pop() || 'null'); } catch { parsed = null; }
      resolve({ slot, taskId, code, stdout, stderr, result: parsed });
    });
  });
  return { child, done };
}

export async function runCoordinatedGroup({
  groupId,
  members,
  deadlineMs = 120_000,
  checksumRounds = 800000,
} = {}) {
  const declared = await brokerRequest({
    op: 'groupDeclare',
    groupId,
    slots: members.map((member) => member.slot),
    taskIds: members.map((member) => member.taskId),
    deadlineAtMs: Date.now() + deadlineMs,
  });
  if (!declared.ok) return { ok: false, code: declared.code, declared };

  const launched = members.map((member) => launchMember({
    slot: member.slot,
    taskId: member.taskId,
    groupId,
    outputRel: member.outputRel || `s5-ops/${member.taskId}.json`,
    createWorkRounds: member.createWorkRounds || 0,
    checksumRounds: checksumRounds || 800000,
  }));

  const waitUntil = Date.now() + deadlineMs;
  let ready = false;
  while (Date.now() < waitUntil) {
    const status = await brokerRequest({ op: 'groupStatus', groupId });
    const group = status.group;
    if (group && group.state === 'ABORTED') {
      launched.forEach((entry) => entry.child.kill('SIGTERM'));
      const results = await Promise.all(launched.map((entry) => entry.done));
      return { ok: false, code: 'GROUP_ABORTED', group, results };
    }
    const readyCount = group && group.slots
      ? group.slots.filter((slot) => group.ready && group.ready[slot]).length
      : 0;
    if (readyCount === members.length) {
      ready = true;
      break;
    }
    const failed = launched.find((entry) => entry.child.exitCode !== null);
    if (failed) {
      await brokerRequest({ op: 'groupAbort', groupId, reason: 'GROUP_MEMBER_FAILED' });
      launched.forEach((entry) => entry.child.kill('SIGTERM'));
      const results = await Promise.all(launched.map((entry) => entry.done));
      return { ok: false, code: 'GROUP_MEMBER_FAILED', results };
    }
    await sleep(50);
  }
  if (!ready) {
    await brokerRequest({ op: 'groupAbort', groupId, reason: 'GROUP_PREPARE_DEADLINE' });
    launched.forEach((entry) => entry.child.kill('SIGTERM'));
    const results = await Promise.all(launched.map((entry) => entry.done));
    return { ok: false, code: 'GROUP_PREPARE_DEADLINE', results };
  }

  const released = await brokerRequest({ op: 'groupRelease', groupId });
  if (!released.ok) {
    await brokerRequest({ op: 'groupAbort', groupId, reason: released.code || 'GROUP_RELEASE_FAILED' });
    launched.forEach((entry) => entry.child.kill('SIGTERM'));
    const results = await Promise.all(launched.map((entry) => entry.done));
    return { ok: false, code: released.code, results };
  }

  const results = await Promise.all(launched.map((entry) => entry.done));
  const intervals = results
    .map((entry) => entry.result && entry.result.execution)
    .filter((entry) => entry && Number.isFinite(entry.startedAtMs) && Number.isFinite(entry.endedAtMs));
  const allOk = results.every((entry) => entry.code === 0 && entry.result && entry.result.ok === true);
  const overlapSeconds = usefulOverlapSeconds(intervals);
  return {
    ok: allOk && intervals.length === members.length && overlapSeconds > 0,
    code: allOk && overlapSeconds > 0 ? 'GROUP_COMPLETED' : 'GROUP_EXECUTION_FAILED',
    groupId,
    overlapSeconds,
    intervals,
    results,
    simulated: results.every((entry) => entry.result && entry.result.intercepted === true),
    invokedProvider: results.some((entry) => entry.result && entry.result.invokedProvider === true),
  };
}
