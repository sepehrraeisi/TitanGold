/**
 * Durable outbound mutation journal.
 * Intent is persisted before any external mutation. Unknown outcomes are
 * reconciled; blind retry after an uncertain create is forbidden.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const MUTATION_STATES = Object.freeze({
  INTENT_RECORDED: 'INTENT_RECORDED',
  MUTATION_ATTEMPTED: 'MUTATION_ATTEMPTED',
  SUCCEEDED: 'SUCCEEDED',
  UNKNOWN_OUTCOME: 'UNKNOWN_OUTCOME',
  RECONCILED: 'RECONCILED',
  FAILED_NO_RETRY: 'FAILED_NO_RETRY',
});

function journalPath(dataDir) {
  return path.join(dataDir, 'outbound-mutations.jsonl');
}

async function readAll(dataDir) {
  const file = journalPath(dataDir);
  try {
    const raw = await fsp.readFile(file, 'utf8');
    return raw.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  } catch (err) {
    if (err && err.code === 'ENOENT') return [];
    throw err;
  }
}

async function append(dataDir, record) {
  const file = journalPath(dataDir);
  await fsp.mkdir(dataDir, { recursive: true, mode: 0o700 });
  const handle = await fsp.open(file, 'a', 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(record)}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
  return record;
}

export async function listMutations(dataDir, { taskId } = {}) {
  const rows = await readAll(dataDir);
  const latest = new Map();
  for (const row of rows) latest.set(row.mutationId, row);
  const values = [...latest.values()];
  return taskId ? values.filter((row) => row.taskId === taskId) : values;
}

export async function recordIntent({
  dataDir,
  taskId,
  target,
  operation,
  correlationKey,
  payloadDigest,
  nowMs,
} = {}) {
  if (!dataDir || !taskId || !target || !operation || !correlationKey) {
    return { ok: false, code: 'MUTATION_INTENT_INCOMPLETE' };
  }
  const existing = (await listMutations(dataDir, { taskId }))
    .find((row) => row.correlationKey === correlationKey && row.target === target);
  if (existing) {
    if (existing.state === MUTATION_STATES.UNKNOWN_OUTCOME
      || existing.state === MUTATION_STATES.MUTATION_ATTEMPTED) {
      return {
        ok: false,
        code: 'DENY_BLIND_RETRY_AFTER_UNCERTAIN_OUTCOME',
        mutation: existing,
      };
    }
    return { ok: true, code: 'IDEMPOTENT_INTENT', mutation: existing, replay: true };
  }
  const mutation = {
    mutationId: randomUUID(),
    taskId,
    target,
    operation,
    correlationKey,
    payloadDigest: payloadDigest || null,
    state: MUTATION_STATES.INTENT_RECORDED,
    createdAtMs: Number.isFinite(nowMs) ? nowMs : Date.now(),
    updatedAtMs: Number.isFinite(nowMs) ? nowMs : Date.now(),
    externalId: null,
    note: 'intent persisted before external mutation',
  };
  await append(dataDir, mutation);
  return { ok: true, code: 'OK', mutation, replay: false };
}

export async function markAttempted(dataDir, mutationId, nowMs) {
  const current = (await listMutations(dataDir)).find((row) => row.mutationId === mutationId);
  if (!current) return { ok: false, code: 'MUTATION_NOT_FOUND' };
  if (current.state !== MUTATION_STATES.INTENT_RECORDED) {
    return { ok: false, code: 'INVALID_MUTATION_TRANSITION', mutation: current };
  }
  const next = {
    ...current,
    state: MUTATION_STATES.MUTATION_ATTEMPTED,
    updatedAtMs: Number.isFinite(nowMs) ? nowMs : Date.now(),
  };
  await append(dataDir, next);
  return { ok: true, code: 'OK', mutation: next };
}

export async function markSucceeded(dataDir, mutationId, { externalId, nowMs } = {}) {
  const current = (await listMutations(dataDir)).find((row) => row.mutationId === mutationId);
  if (!current) return { ok: false, code: 'MUTATION_NOT_FOUND' };
  const next = {
    ...current,
    state: MUTATION_STATES.SUCCEEDED,
    externalId: externalId || current.externalId,
    updatedAtMs: Number.isFinite(nowMs) ? nowMs : Date.now(),
  };
  await append(dataDir, next);
  return { ok: true, code: 'OK', mutation: next };
}

export async function markUnknown(dataDir, mutationId, { note, nowMs } = {}) {
  const current = (await listMutations(dataDir)).find((row) => row.mutationId === mutationId);
  if (!current) return { ok: false, code: 'MUTATION_NOT_FOUND' };
  const next = {
    ...current,
    state: MUTATION_STATES.UNKNOWN_OUTCOME,
    note: note || 'external outcome unknown; retry forbidden until reconciled',
    updatedAtMs: Number.isFinite(nowMs) ? nowMs : Date.now(),
  };
  await append(dataDir, next);
  return { ok: true, code: 'UNKNOWN_OUTCOME', mutation: next };
}

export async function reconcileMutation(dataDir, mutationId, { foundExternalId, nowMs } = {}) {
  const current = (await listMutations(dataDir)).find((row) => row.mutationId === mutationId);
  if (!current) return { ok: false, code: 'MUTATION_NOT_FOUND' };
  if (current.state !== MUTATION_STATES.UNKNOWN_OUTCOME
    && current.state !== MUTATION_STATES.MUTATION_ATTEMPTED) {
    return { ok: false, code: 'RECONCILE_NOT_APPLICABLE', mutation: current };
  }
  const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
  if (foundExternalId) {
    const next = {
      ...current,
      state: MUTATION_STATES.RECONCILED,
      externalId: foundExternalId,
      updatedAtMs: ts,
      note: 'reconciled to existing external record; no second create',
    };
    await append(dataDir, next);
    return { ok: true, code: 'RECONCILED', mutation: next };
  }
  const next = {
    ...current,
    state: MUTATION_STATES.FAILED_NO_RETRY,
    updatedAtMs: ts,
    note: 'reconciliation found no external record; create remains forbidden until Owner review',
  };
  await append(dataDir, next);
  return { ok: false, code: 'UNRESOLVED_NO_BLIND_RETRY', mutation: next };
}
