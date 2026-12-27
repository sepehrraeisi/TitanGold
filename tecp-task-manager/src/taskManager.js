/**
 * Single-Cursor Task Manager V1 orchestrator.
 *
 * Import-only reuse of frozen TECP contracts for task graph, resource claims,
 * conflicts, leases, evidence, audit, idempotency, recovery, and actor
 * capability vocabulary. Local workflow claims are NOT production TECP
 * authorization or fencing.
 */

import { randomUUID } from 'node:crypto';
import {
  buildTaskGraph,
  evaluateTaskReadiness,
  TASK_COMPLETION_STATUS,
  TASK_READINESS_DECISIONS,
} from '../../tecp/src/taskGraph.js';
import {
  buildResourceClaims,
  CLAIM_ACCESS_MODES,
  RESOURCE_TYPES,
} from '../../tecp/src/resourceClaims.js';
import {
  evaluateConflictSet,
  CONFLICT_VERDICTS,
} from '../../tecp/src/conflictEngine.js';
import { validateAuditEvent } from '../../tecp/src/auditEvent.js';
import {
  compareIdempotency,
  validateOperation,
  IDEMPOTENCY_COMPARISON_DECISIONS,
} from '../../tecp/src/idempotencyOps.js';
import {
  evaluateRecovery,
  RECOVERY_DECISIONS,
} from '../../tecp/src/recovery.js';
import {
  evaluateCapability,
  TECP_AUTHORITY_BOUNDARY,
} from '../../tecp/src/actorCapabilityEngine.js';
import {
  createTaskRecord,
  freezeTask,
  cloneMutable,
  appendAudit,
  TASK_STATUSES,
  GOVERNANCE_REVISION,
  isActiveWriteStatus,
  isTerminalStatus,
  normalizeAllowlistPath,
} from './taskRecord.js';
import {
  openFileQueueStore,
} from './fileQueueStore.js';
import {
  issueWorkflowLease,
  validateWorkflowLease,
  renewWorkflowLease,
  releaseWorkflowLease,
  DEFAULT_CLAIM_TTL_MS,
  DEFAULT_RUNNING_TTL_MS,
} from './claimLease.js';
import { buildInstructionPacket } from './instructionPacket.js';
import {
  verifyTaskEvidence,
  verifyAppendOnlyReconciliation,
  VERIFY_DECISIONS,
  RECONCILIATION_DECISIONS,
  GOVERNANCE_ONLY_RULE02_PATH,
} from './evidenceVerifier.js';
import { existsSync } from 'node:fs';
import os from 'node:os';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createChatgptGithubMailbox } from './chatgptGithubMailbox.js';
import {
  createGithubIssueAdapter,
} from './githubIssueAdapter.js';
import {
  createLinearIssueAdapter,
} from './linearIssueAdapter.js';
import { bridgeRequest, createGithubLiveTransport } from './githubLiveTransport.js';
import { createLinearLiveTransport } from './linearLiveTransport.js';
import { createGithubMailboxBridge } from './githubMailboxBridge.js';
import { verifyOperationalAuthority } from './operationalAuthority.js';
import { rejectSameUidCliAsOwnerIdentity } from './ownerDecision.js';
import { projectOpsState, projectRuntimeSlotState } from './opsProjection.js';
import {
  appendConnectionHistory,
  collectTaskCommunicationEvidence,
  createRefreshCoordinator,
  deriveConnectionHealth,
  detectRuntimeInstalled,
  evaluateReconnect,
  filePresence,
  filterHealthRecords,
  historyByIdFromRecords,
  readConnectionHistory,
  readProbeEvidence,
  socketPresence,
  writeProbeEvidence,
} from './connectionHealth.js';

const OWNER_ACK_MIN_LEN = 8;
const HEALTH_REFRESH_COORDINATORS = new Map();

function sharedHealthRefreshCoordinator(dataDir) {
  const key = dataDir || 'unconfigured';
  if (!HEALTH_REFRESH_COORDINATORS.has(key)) {
    HEALTH_REFRESH_COORDINATORS.set(key, createRefreshCoordinator());
  }
  return HEALTH_REFRESH_COORDINATORS.get(key);
}

function reconciliationBinding(request) {
  return {
    attempt: request.expectedAttempt,
    baseSha: String(request.expectedBaseSha || '').toLowerCase(),
    governancePrNumber: request.governancePrNumber,
    governanceMergeSha: String(request.expectedGovernanceMergeSha || '').toLowerCase(),
    implementationPrNumber: request.implementationPrNumber,
    implementationHeadSha: String(request.expectedImplementationHeadSha || '').toLowerCase(),
    implementationMergeSha: String(request.expectedImplementationMergeSha || '').toLowerCase(),
  };
}

function bindingsEqual(a, b) {
  if (!a || !b) return false;
  return a.attempt === b.attempt
    && a.baseSha === b.baseSha
    && a.governancePrNumber === b.governancePrNumber
    && a.governanceMergeSha === b.governanceMergeSha
    && a.implementationPrNumber === b.implementationPrNumber
    && a.implementationHeadSha === b.implementationHeadSha
    && a.implementationMergeSha === b.implementationMergeSha;
}

function isDurableReconciliation(task) {
  const r = task && task.reconciliation;
  if (!r || typeof r !== 'object') return false;
  if (r.decision !== RECONCILIATION_DECISIONS.RECONCILED) return false;
  if (r.ok !== true) return false;
  if (r.attempt !== task.attempt) return false;
  if (typeof r.originalBaseSha !== 'string'
    || r.originalBaseSha.toLowerCase() !== String(task.baseSha).toLowerCase()) {
    return false;
  }
  if (!task.verification
    || task.verification.decision !== VERIFY_DECISIONS.FAIL
    || task.verification.code !== 'BASE_SHA_MISMATCH') {
    return false;
  }
  if (!task.evidence || !Number.isInteger(task.evidence.prNumber)) return false;
  if (!r.github || !r.ownerAcknowledgement) return false;
  if (!r.historicalEvidence
    || r.historicalEvidence.prNumber !== task.evidence.prNumber) {
    return false;
  }
  if (r.github.implementationPrNumber !== task.evidence.prNumber) return false;
  if (isShaLike(task.evidence.headShaHint)) {
    if (!isShaLike(r.historicalEvidence.headShaHint)
      || r.historicalEvidence.headShaHint.toLowerCase()
        !== task.evidence.headShaHint.toLowerCase()) {
      return false;
    }
    if (!isShaLike(r.github.implementationHeadSha)
      || r.github.implementationHeadSha.toLowerCase()
        !== task.evidence.headShaHint.toLowerCase()) {
      return false;
    }
  }
  return true;
}

function isShaLike(value) {
  return typeof value === 'string' && /^[0-9a-f]{40}$/i.test(value);
}

function result(ok, code, extra = {}) {
  return { ok, code, ...extra };
}

function actor(actorId, actorType = 'OWNER') {
  return { actorId, actorType };
}

function requireCapability(actorId, actorType, capability) {
  // Local V1 workflow gate only: imports TECP capability vocabulary.
  // This is NOT production TECP authorization or Owner key custody.
  return evaluateCapability(
    actor(actorId, actorType),
    capability,
    {
      authorityBoundary: TECP_AUTHORITY_BOUNDARY,
      governanceDecision: {
        allowed: true,
        decision: 'LOCAL_V1_WORKFLOW_VOCABULARY_CHECK_NOT_PRODUCTION_AUTHZ',
      },
    },
  );
}

function fileClaimsForTask(task) {
  return (task.fileAllowlist || []).map((resourceKey) => ({
    taskId: task.taskId,
    resourceType: 'FILE',
    resourceKey,
    accessMode: 'WRITE',
  }));
}

function graphStatusForTask(task) {
  if (task.status === TASK_STATUSES.OWNER_ACCEPTED) {
    return TASK_COMPLETION_STATUS.COMPLETED;
  }
  return 'OPEN';
}

/**
 * @param {{ dataDir: string, nowMs?: number, githubReader?: object, claimTtlMs?: number, runningTtlMs?: number }} options
 */
export async function createTaskManager(options) {
  if (!options || typeof options.dataDir !== 'string') {
    throw new Error('createTaskManager requires options.dataDir');
  }
  const store = await openFileQueueStore(options.dataDir, { nowMs: options.nowMs });
  const claimTtlMs = Number.isFinite(options.claimTtlMs) ? options.claimTtlMs : DEFAULT_CLAIM_TTL_MS;
  const runningTtlMs = Number.isFinite(options.runningTtlMs)
    ? options.runningTtlMs
    : DEFAULT_RUNNING_TTL_MS;
  const githubReader = options.githubReader || null;
  // Process-local cache of durable idempotency ledger entries.
  // Populated from task records on open; updated only AFTER a successful writeTask.
  const seenIdempotency = new Map();

  async function loadAllTasks() {
    const ids = await store.listTaskIds();
    const tasks = [];
    for (const id of ids) {
      const t = await store.readTask(id);
      if (t) tasks.push(freezeTask(t));
    }
    return tasks;
  }

  function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function copyIdempotencyRecords(records) {
    if (records == null) return {};
    if (!isPlainObject(records)) return null;
    const out = {};
    for (const [key, entry] of Object.entries(records)) {
      if (!isPlainObject(entry) || !isPlainObject(entry.operation)) return null;
      if (!Number.isInteger(entry.attempt) || entry.attempt < 0) return null;
      const validated = validateOperation(entry.operation);
      if (!validated.valid) return null;
      if (validated.operation.idempotencyKey !== key) return null;
      out[key] = {
        operation: { ...validated.operation },
        attempt: entry.attempt,
        recordedAtMs: Number.isFinite(entry.recordedAtMs) ? entry.recordedAtMs : null,
      };
    }
    return out;
  }

  /**
   * Rebuild in-memory idempotency index from durable task records.
   * Fail closed on corrupt ledger data (never silent grant).
   */
  async function hydrateIdempotencyFromStore() {
    seenIdempotency.clear();
    const tasks = await loadAllTasks();
    for (const task of tasks) {
      if (task.idempotencyRecords == null) continue;
      const copied = copyIdempotencyRecords(task.idempotencyRecords);
      if (copied == null) {
        return result(false, 'CORRUPT_IDEMPOTENCY_LEDGER', {
          taskId: task.taskId,
          note: 'durable idempotencyRecords failed validation; refusing silent grant',
        });
      }
      for (const [key, entry] of Object.entries(copied)) {
        if (seenIdempotency.has(key)) {
          return result(false, 'CORRUPT_IDEMPOTENCY_LEDGER', {
            taskId: task.taskId,
            note: 'duplicate durable idempotency key across tasks',
          });
        }
        seenIdempotency.set(key, {
          operation: entry.operation,
          attempt: entry.attempt,
          sourceTaskId: task.taskId,
        });
      }
    }
    return result(true, 'OK');
  }

  const hydrated = await hydrateIdempotencyFromStore();
  if (!hydrated.ok) {
    await store.close();
    throw Object.assign(new Error(hydrated.code), hydrated);
  }

  async function save(task, auditEvent) {
    let next = task;
    let canonicalAudit = null;
    if (auditEvent) {
      const validated = validateAuditEvent({
        eventId: auditEvent.eventId,
        eventType: auditEvent.eventType,
        taskId: task.taskId,
        actorId: auditEvent.actorId,
        governanceRevision: GOVERNANCE_REVISION,
      });
      if (!validated.valid) {
        return result(false, `AUDIT_${validated.decision}`);
      }
      canonicalAudit = {
        eventId: auditEvent.eventId,
        eventType: auditEvent.eventType,
        actorId: auditEvent.actorId,
        atMs: auditEvent.atMs,
        note: auditEvent.note,
      };
      // Authoritative audit lives inside the task record (atomic with writeTask).
      next = appendAudit(task, canonicalAudit);
    }
    await store.writeTask(next);
    // Supplemental events.jsonl must not silently diverge: if append fails after
    // a successful task write, surface failure (task.auditTrail remains SoT).
    try {
      await store.appendEvent({
        atMs: canonicalAudit ? canonicalAudit.atMs : Date.now(),
        taskId: next.taskId,
        status: next.status,
        type: canonicalAudit ? canonicalAudit.eventType : 'PERSIST',
        eventId: canonicalAudit ? canonicalAudit.eventId : null,
        authorityClass: 'SUPPLEMENTAL_EVENT_LOG_TASK_AUDIT_TRAIL_IS_CANONICAL',
      });
    } catch (err) {
      return result(false, 'AUDIT_EVENT_APPEND_FAILED', {
        task: next,
        detail: err && err.message,
        note: 'task.auditTrail was persisted; supplemental events.jsonl append failed',
      });
    }
    return result(true, 'OK', { task: next });
  }

  function buildGraph(tasks) {
    const nodes = tasks.map((t) => ({
      taskId: t.taskId,
      status: graphStatusForTask(t),
    }));
    const deps = [];
    for (const t of tasks) {
      for (const d of t.dependsOnTaskIds || []) {
        deps.push({ taskId: t.taskId, dependsOnTaskId: d });
      }
    }
    return buildTaskGraph(nodes, deps);
  }

  function collectActiveFileClaims(tasks, exceptTaskId = null) {
    const claims = [];
    for (const t of tasks) {
      if (exceptTaskId && t.taskId === exceptTaskId) continue;
      if (!isActiveWriteStatus(t.status)) continue;
      claims.push(...fileClaimsForTask(t));
    }
    return claims;
  }

  /**
   * Lookup durable idempotency binding. Does NOT reserve a key on miss —
   * successful CLAIM must persist the binding atomically with the state change,
   * then update the in-memory cache.
   */
  async function checkIdempotency(op, { expectedAttempt } = {}) {
    const validated = validateOperation(op);
    if (!validated.valid) {
      return result(false, validated.decision);
    }

    // Re-hydrate from durable store so CLI/process restarts and concurrent
    // manager reopenings observe committed bindings (not process-local only).
    const hydrate = await hydrateIdempotencyFromStore();
    if (!hydrate.ok) return hydrate;

    const prev = seenIdempotency.get(op.idempotencyKey);
    if (!prev) {
      return result(true, 'OK', {
        replay: false,
        operation: validated.operation,
      });
    }

    const cmp = compareIdempotency(prev.operation, validated.operation);
    if (cmp.decision === IDEMPOTENCY_COMPARISON_DECISIONS.SAME_OPERATION) {
      if (Number.isInteger(expectedAttempt) && expectedAttempt !== prev.attempt) {
        return result(false, 'STALE_ATTEMPT', {
          expectedAttempt,
          boundAttempt: prev.attempt,
          sourceTaskId: prev.sourceTaskId,
        });
      }
      return result(true, 'IDEMPOTENT_REPLAY', {
        replay: true,
        operation: validated.operation,
        boundAttempt: prev.attempt,
        sourceTaskId: prev.sourceTaskId,
      });
    }
    return result(false, 'IDEMPOTENCY_CONFLICT', {
      comparison: cmp.decision,
      sourceTaskId: prev.sourceTaskId,
    });
  }

  function rememberIdempotency(key, entry) {
    seenIdempotency.set(key, {
      operation: { ...entry.operation },
      attempt: entry.attempt,
      sourceTaskId: entry.sourceTaskId,
    });
  }

  const api = {
    dataDir: store.root,
    governanceRevision: GOVERNANCE_REVISION,

    async create(input) {
      const nowMs = Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
      const built = createTaskRecord(input, { nowMs });
      if (!built.ok) return result(false, built.code);
      const existing = await store.readTask(built.task.taskId);
      if (existing) return result(false, 'DUPLICATE_TASK_ID');

      const tasks = await loadAllTasks();
      // Validate dependency graph including new task
      const withNew = [...tasks, built.task];
      const graph = buildGraph(withNew);
      if (!graph.valid) {
        return result(false, graph.decision || 'INVALID_GRAPH', { reasons: graph.reasons });
      }

      // Validate resource claim shapes
      const claims = buildResourceClaims(fileClaimsForTask(built.task));
      if (!claims.valid) {
        return result(false, claims.decision || 'INVALID_RESOURCE_CLAIMS');
      }

      const cap = requireCapability(built.task.ownerActorId, 'OWNER', 'REQUEST_IMPLEMENTATION');
      if (cap.decision !== 'ALLOW') {
        return result(false, cap.decision);
      }

      return save(built.task, {
        eventId: randomUUID(),
        eventType: 'TASK_CREATED',
        actorId: built.task.ownerActorId,
        atMs: nowMs,
      });
    },

    async claim({
      taskId,
      actorId,
      actorType = 'CURSOR_WORKER',
      nowMs,
      idempotencyKey,
      attempt: expectedAttempt,
    }) {
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      const cap = requireCapability(actorId, actorType, 'CLAIM_TASK');
      if (cap.decision !== 'ALLOW') return result(false, cap.decision);

      let pendingIdempotencyOperation = null;
      if (idempotencyKey) {
        const idem = await checkIdempotency({
          idempotencyKey,
          taskId,
          actorId,
          operationType: 'CLAIM',
          governanceRevision: GOVERNANCE_REVISION,
        }, { expectedAttempt: Number.isInteger(expectedAttempt) ? expectedAttempt : undefined });
        if (!idem.ok) return idem;
        if (idem.replay) {
          const task = await store.readTask(taskId);
          if (!task) return result(false, 'TASK_NOT_FOUND');
          // Replay must never mint a second active claim / bump attempt.
          if (Number.isInteger(idem.boundAttempt) && task.attempt !== idem.boundAttempt) {
            return result(false, 'STALE_ATTEMPT', {
              expectedAttempt: idem.boundAttempt,
              actualAttempt: task.attempt,
            });
          }
          return result(true, 'IDEMPOTENT_REPLAY', { task: freezeTask(task) });
        }
        pendingIdempotencyOperation = idem.operation;
      }

      const task = await store.readTask(taskId);
      if (!task) return result(false, 'TASK_NOT_FOUND');
      if (task.mailboxRequestId && (task.pendingOwnerAuthorization === true || !task.ownerAuthorization)) {
        return result(false, 'PENDING_OWNER_AUTHORIZATION');
      }
      if (task.mailboxRequestId) {
        const intentPath = path.join(options.dataDir, 'dispatch-intents', `${task.taskId}.json`);
        if (!existsSync(intentPath)) {
          return result(false, 'DISPATCH_INTENT_REQUIRED');
        }
      }
      if (task.status !== TASK_STATUSES.PENDING) {
        return result(false, 'INVALID_TRANSITION', { status: task.status });
      }
      if (Number.isInteger(expectedAttempt) && expectedAttempt !== task.attempt + 1) {
        return result(false, 'STALE_ATTEMPT', {
          expectedAttempt,
          nextAttempt: task.attempt + 1,
        });
      }

      const tasks = await loadAllTasks();
      const graph = buildGraph(tasks);
      if (!graph.valid) return result(false, 'INVALID_GRAPH', { reasons: graph.reasons });
      const readinessResult = evaluateTaskReadiness(graph.graph, taskId);
      if (readinessResult.decision !== TASK_READINESS_DECISIONS.READY) {
        return result(false, readinessResult.decision, { readiness: readinessResult });
      }

      const proposedClaims = fileClaimsForTask(task);
      const active = collectActiveFileClaims(tasks, task.taskId);
      const conflict = evaluateConflictSet([...active, ...proposedClaims]);
      if (!conflict.valid) return result(false, 'INVALID_CONFLICT_INPUT');
      if (conflict.verdict === CONFLICT_VERDICTS.BLOCKED
        || conflict.verdict === CONFLICT_VERDICTS.SERIALIZE) {
        return result(false, 'RESOURCE_CONFLICT', {
          verdict: conflict.verdict,
          conflicts: conflict.conflicts,
        });
      }

      const attempt = task.attempt + 1;
      const lease = issueWorkflowLease({
        taskId,
        actorId,
        attempt,
        branchName: task.branchName,
        ttlMs: claimTtlMs,
        nowMs: ts,
      });
      if (!lease.ok) return result(false, lease.code);

      const next = cloneMutable(task);
      next.status = TASK_STATUSES.CLAIMED;
      next.actorId = actorId;
      next.attempt = attempt;
      next.lease = lease.lease;
      next.updatedAtMs = ts;

      // Persist idempotency binding atomically with the claim state change.
      // Do not update the process-local cache until writeTask succeeds.
      if (pendingIdempotencyOperation) {
        const existingRecords = copyIdempotencyRecords(task.idempotencyRecords || {});
        if (existingRecords == null) {
          return result(false, 'CORRUPT_IDEMPOTENCY_LEDGER', { taskId });
        }
        existingRecords[pendingIdempotencyOperation.idempotencyKey] = {
          operation: { ...pendingIdempotencyOperation },
          attempt,
          recordedAtMs: ts,
        };
        next.idempotencyRecords = existingRecords;
      }

      const saved = await save(freezeTask(next), {
        eventId: randomUUID(),
        eventType: 'TASK_CLAIMED',
        actorId,
        atMs: ts,
      });
      if (saved.ok && pendingIdempotencyOperation) {
        rememberIdempotency(pendingIdempotencyOperation.idempotencyKey, {
          operation: pendingIdempotencyOperation,
          attempt,
          sourceTaskId: taskId,
        });
      }
      return saved;
    },

    async prepare({ taskId, actorId, nowMs }) {
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      const task = await store.readTask(taskId);
      if (!task) return result(false, 'TASK_NOT_FOUND');
      if (task.status !== TASK_STATUSES.CLAIMED) {
        return result(false, 'INVALID_TRANSITION', { status: task.status });
      }
      if (task.actorId !== actorId) return result(false, 'ACTOR_MISMATCH');
      const leaseCheck = validateWorkflowLease(task.lease, {
        taskId,
        actorId,
        attempt: task.attempt,
        nowMs: ts,
      });
      if (!leaseCheck.ok) {
        if (leaseCheck.expired) {
          return api.recover({ taskId, actorId, nowMs: ts, reason: 'CLAIM_LEASE_EXPIRED' });
        }
        return result(false, leaseCheck.code);
      }

      const packet = buildInstructionPacket(task, {
        attempt: task.attempt,
        actorId,
        nowMs: ts,
      });
      const next = cloneMutable(task);
      next.status = TASK_STATUSES.PREPARED;
      next.instructionPacket = {
        issuedAtMs: packet.issuedAtMs,
        markdown: packet.markdown,
        structured: packet.structured,
      };
      next.updatedAtMs = ts;
      const saved = await save(freezeTask(next), {
        eventId: randomUUID(),
        eventType: 'INSTRUCTION_PREPARED',
        actorId,
        atMs: ts,
      });
      if (!saved.ok) return saved;
      return result(true, 'OK', { task: saved.task, instruction: packet });
    },

    async ackRunning({ taskId, actorId, nowMs }) {
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      const task = await store.readTask(taskId);
      if (!task) return result(false, 'TASK_NOT_FOUND');
      if (task.status !== TASK_STATUSES.PREPARED) {
        return result(false, 'INVALID_TRANSITION', { status: task.status });
      }
      if (task.actorId !== actorId) return result(false, 'ACTOR_MISMATCH');
      const leaseCheck = validateWorkflowLease(task.lease, {
        taskId,
        actorId,
        attempt: task.attempt,
        nowMs: ts,
      });
      if (!leaseCheck.ok) {
        if (leaseCheck.expired) {
          return api.recover({ taskId, actorId, nowMs: ts, reason: 'CLAIM_LEASE_EXPIRED' });
        }
        return result(false, leaseCheck.code);
      }

      // Extend TTL for running phase (local workflow only)
      const extended = issueWorkflowLease({
        taskId,
        actorId,
        attempt: task.attempt,
        branchName: task.branchName,
        ttlMs: runningTtlMs,
        nowMs: ts,
      });
      if (!extended.ok) return result(false, extended.code);

      const next = cloneMutable(task);
      next.status = TASK_STATUSES.RUNNING;
      next.lease = extended.lease;
      next.updatedAtMs = ts;
      return save(freezeTask(next), {
        eventId: randomUUID(),
        eventType: 'RUNNING_ACK',
        actorId,
        atMs: ts,
        note: 'Owner acknowledges supervised Cursor work started; not automatic execution',
      });
    },

    async submitEvidence({ taskId, actorId, prNumber, headShaHint, evidenceId, nowMs, attempt }) {
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      const cap = requireCapability(actorId, 'CURSOR_WORKER', 'SUBMIT_EVIDENCE');
      // OWNER may also submit
      const capOwner = requireCapability(actorId, 'OWNER', 'SUBMIT_EVIDENCE');
      if (cap.decision !== 'ALLOW' && capOwner.decision !== 'ALLOW') {
        return result(false, cap.decision);
      }

      const task = await store.readTask(taskId);
      if (!task) return result(false, 'TASK_NOT_FOUND');
      if (task.status !== TASK_STATUSES.RUNNING && task.status !== TASK_STATUSES.PREPARED) {
        return result(false, 'INVALID_TRANSITION', { status: task.status });
      }
      if (Number.isInteger(attempt) && attempt !== task.attempt) {
        return result(false, 'STALE_ATTEMPT');
      }
      if (task.lease) {
        const leaseCheck = validateWorkflowLease(task.lease, {
          taskId,
          actorId: task.actorId,
          attempt: task.attempt,
          nowMs: ts,
        });
        if (!leaseCheck.ok && leaseCheck.expired) {
          return result(false, 'LEASE_EXPIRED_RECOVERY_REQUIRED');
        }
      }

      const next = cloneMutable(task);
      next.status = TASK_STATUSES.EVIDENCE_SUBMITTED;
      next.evidence = {
        submittedAtMs: ts,
        submittedBy: actorId,
        prNumber,
        headShaHint: headShaHint || null,
        evidenceId: evidenceId || null,
        // Explicitly ignore any success flag
        callerSuccessFlagIgnored: true,
      };
      next.updatedAtMs = ts;
      return save(freezeTask(next), {
        eventId: randomUUID(),
        eventType: 'EVIDENCE_SUBMITTED',
        actorId,
        atMs: ts,
      });
    },

    async verify({ taskId, actorId, nowMs }) {
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      const task = await store.readTask(taskId);
      if (!task) return result(false, 'TASK_NOT_FOUND');
      if (task.status !== TASK_STATUSES.EVIDENCE_SUBMITTED) {
        return result(false, 'INVALID_TRANSITION', { status: task.status });
      }
      if (!task.evidence) return result(false, 'MISSING_EVIDENCE');

      const verification = await verifyTaskEvidence(
        task,
        {
          prNumber: task.evidence.prNumber,
          headShaHint: task.evidence.headShaHint,
          evidenceId: task.evidence.evidenceId,
          actorId: task.evidence.submittedBy || actorId,
          attempt: task.attempt,
        },
        { githubReader, nowMs: ts },
      );

      const next = cloneMutable(task);
      next.verification = {
        decision: verification.decision,
        code: verification.code,
        atMs: ts,
        remote: verification.remote || null,
        limitations: verification.limitations || null,
      };
      next.updatedAtMs = ts;

      if (verification.ok && verification.decision === VERIFY_DECISIONS.PASS) {
        next.status = TASK_STATUSES.EVIDENCE_VERIFIED;
      } else if (verification.decision === VERIFY_DECISIONS.BLOCKED
        || verification.unverified) {
        next.status = TASK_STATUSES.BLOCKED;
      } else {
        next.status = TASK_STATUSES.FAILED;
      }

      const saved = await save(freezeTask(next), {
        eventId: randomUUID(),
        eventType: 'EVIDENCE_VERIFIED',
        actorId: actorId || task.ownerActorId,
        atMs: ts,
        note: verification.code,
      });
      if (!saved.ok) return saved;
      return result(verification.ok, verification.code, {
        task: saved.task,
        verification,
      });
    },

    /**
     * Owner-gated append-only reconciliation of a FAILED task.
     * Preserves historical verification FAIL; never fabricates VERIFY PASS.
     * Does NOT perform OWNER_ACCEPT.
     */
    async reconcile({
      taskId,
      actorId,
      nowMs,
      expectedAttempt,
      expectedBaseSha,
      governancePrNumber,
      expectedGovernanceMergeSha,
      implementationPrNumber,
      expectedImplementationHeadSha,
      expectedImplementationMergeSha,
      ownerAcknowledgement,
      success,
    }) {
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      if (!actorId || typeof actorId !== 'string') {
        return result(false, 'OWNER_ACTOR_REQUIRED');
      }
      if (
        typeof ownerAcknowledgement !== 'string'
        || ownerAcknowledgement.trim().length < OWNER_ACK_MIN_LEN
      ) {
        return result(false, 'OWNER_ACKNOWLEDGEMENT_REQUIRED', {
          note: 'Explicit Owner acknowledgement text is required; actor name alone is insufficient',
          identityLimitation:
            'LOCAL_CLI_ACK_SAME_UID_NOT_INDEPENDENT_OWNER_AUTHENTICATION',
        });
      }

      const task = await store.readTask(taskId);
      if (!task) return result(false, 'TASK_NOT_FOUND');
      if (task.status !== TASK_STATUSES.FAILED) {
        return result(false, 'INVALID_TRANSITION', { status: task.status });
      }
      if (!task.verification || task.verification.decision !== VERIFY_DECISIONS.FAIL) {
        return result(false, 'HISTORICAL_FAIL_MISSING');
      }
      if (task.verification.code !== 'BASE_SHA_MISMATCH') {
        return result(false, 'WRONG_HISTORICAL_FAILURE_TYPE', {
          expectedCode: 'BASE_SHA_MISMATCH',
          actualCode: task.verification.code,
        });
      }
      if (!task.evidence || !Number.isInteger(task.evidence.prNumber)) {
        return result(false, 'HISTORICAL_EVIDENCE_MISSING');
      }
      if (
        Number.isInteger(implementationPrNumber)
        && implementationPrNumber !== task.evidence.prNumber
      ) {
        return result(false, 'IMPLEMENTATION_PR_NOT_BOUND_TO_HISTORICAL_EVIDENCE', {
          requestedImplementationPr: implementationPrNumber,
          historicalEvidencePr: task.evidence.prNumber,
        });
      }
      if (
        isShaLike(task.evidence.headShaHint)
        && typeof expectedImplementationHeadSha === 'string'
        && expectedImplementationHeadSha.toLowerCase()
          !== task.evidence.headShaHint.toLowerCase()
      ) {
        return result(false, 'IMPLEMENTATION_HEAD_NOT_BOUND_TO_HISTORICAL_EVIDENCE', {
          requestedImplementationHeadSha: expectedImplementationHeadSha,
          historicalEvidenceHeadShaHint: task.evidence.headShaHint,
        });
      }

      const request = {
        expectedAttempt,
        expectedBaseSha,
        governancePrNumber,
        expectedGovernanceMergeSha,
        implementationPrNumber,
        expectedImplementationHeadSha,
        expectedImplementationMergeSha,
        ownerAcknowledgement: ownerAcknowledgement.trim(),
        success,
      };
      const binding = reconciliationBinding(request);

      // Idempotent replay of the exact same binding — no duplicate audit.
      if (task.reconciliation && isDurableReconciliation(task)) {
        const existingBinding = reconciliationBinding({
          expectedAttempt: task.reconciliation.attempt,
          expectedBaseSha: task.reconciliation.originalBaseSha,
          governancePrNumber: task.reconciliation.github.governancePrNumber,
          expectedGovernanceMergeSha: task.reconciliation.github.governanceMergeSha,
          implementationPrNumber: task.reconciliation.github.implementationPrNumber,
          expectedImplementationHeadSha: task.reconciliation.github.implementationHeadSha,
          expectedImplementationMergeSha: task.reconciliation.github.implementationMergeSha,
        });
        if (bindingsEqual(existingBinding, binding)) {
          return result(true, 'RECONCILIATION_REPLAY', {
            task: freezeTask(task),
            reconciliation: task.reconciliation,
            note: 'identical append-only reconciliation already recorded; audit not duplicated',
            identityLimitation:
              'LOCAL_CLI_ACK_SAME_UID_NOT_INDEPENDENT_OWNER_AUTHENTICATION',
          });
        }
        return result(false, 'RECONCILIATION_CONFLICT', {
          existing: existingBinding,
          requested: binding,
        });
      }
      if (task.reconciliation && !isDurableReconciliation(task)) {
        return result(false, 'CORRUPT_RECONCILIATION_RECORD', {
          note: 'existing reconciliation metadata failed validation; refusing silent grant',
        });
      }

      const verified = await verifyAppendOnlyReconciliation(task, request, {
        githubReader,
        nowMs: ts,
      });
      if (!verified.ok) {
        return result(false, verified.code, {
          decision: verified.decision,
          reconciliation: verified,
          identityLimitation:
            'LOCAL_CLI_ACK_SAME_UID_NOT_INDEPENDENT_OWNER_AUTHENTICATION',
        });
      }

      const next = cloneMutable(task);
      // Preserve historical FAIL verification, evidence, baseSha byte-for-byte.
      if (!next.verification || next.verification.decision !== VERIFY_DECISIONS.FAIL
        || next.verification.code !== 'BASE_SHA_MISMATCH') {
        return result(false, 'HISTORICAL_FAIL_MISSING');
      }
      if (!next.evidence || next.evidence.prNumber !== task.evidence.prNumber) {
        return result(false, 'HISTORICAL_EVIDENCE_MISSING');
      }
      next.status = TASK_STATUSES.FAILED;
      next.reconciliation = Object.freeze({
        ok: true,
        decision: RECONCILIATION_DECISIONS.RECONCILED,
        code: verified.code,
        atMs: ts,
        attempt: task.attempt,
        originalBaseSha: task.baseSha.toLowerCase(),
        originalFailure: verified.originalFailure,
        historicalEvidence: verified.historicalEvidence,
        ownerAcknowledgement: request.ownerAcknowledgement,
        ownerActorId: actorId,
        github: verified.github,
        limitations: verified.limitations,
        identityLimitation:
          'LOCAL_CLI_ACK_SAME_UID_NOT_INDEPENDENT_OWNER_AUTHENTICATION',
        authorityClass: 'APPEND_ONLY_RECONCILIATION_NOT_RETROSPECTIVE_VERIFY_PASS',
        historicalStatusPreserved: TASK_STATUSES.FAILED,
        ownerAcceptStillRequired: true,
      });
      next.updatedAtMs = ts;

      const saved = await save(freezeTask(next), {
        eventId: randomUUID(),
        eventType: 'APPEND_ONLY_RECONCILIATION_RECORDED',
        actorId,
        atMs: ts,
        note: verified.code,
      });
      if (!saved.ok) return saved;
      return result(true, verified.code, {
        task: saved.task,
        reconciliation: saved.task.reconciliation,
        identityLimitation:
          'LOCAL_CLI_ACK_SAME_UID_NOT_INDEPENDENT_OWNER_AUTHENTICATION',
        note: 'Historical verification remains FAIL; Owner ACCEPT remains a separate action',
      });
    },

    async accept({ taskId, actorId, nowMs, acknowledgement }) {
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      const cap = requireCapability(actorId, 'OWNER', 'APPROVE_MERGE');
      // APPROVE_MERGE capability on OWNER is used as local review vocabulary only
      if (cap.decision !== 'ALLOW') {
        // fall back to APPROVE_HUMAN_QA
        const cap2 = requireCapability(actorId, 'OWNER', 'APPROVE_HUMAN_QA');
        if (cap2.decision !== 'ALLOW') return result(false, cap.decision);
      }

      const task = await store.readTask(taskId);
      if (!task) return result(false, 'TASK_NOT_FOUND');

      if (task.status === TASK_STATUSES.FAILED && task.reconciliation
        && !isDurableReconciliation(task)) {
        return result(false, 'CORRUPT_RECONCILIATION_RECORD');
      }

      const viaOrdinaryVerify = task.status === TASK_STATUSES.EVIDENCE_VERIFIED;
      const viaReconciliation = task.status === TASK_STATUSES.FAILED
        && isDurableReconciliation(task);
      if (!viaOrdinaryVerify && !viaReconciliation) {
        return result(false, 'INVALID_TRANSITION', {
          status: task.status,
          note: task.status === TASK_STATUSES.FAILED
            ? 'FAILED tasks require durable append-only reconciliation before OWNER_ACCEPT'
            : 'only EVIDENCE_VERIFIED or FAILED+RECONCILED tasks may be accepted',
        });
      }

      const next = cloneMutable(task);
      next.status = TASK_STATUSES.OWNER_ACCEPTED;
      next.ownerReview = {
        decision: 'ACCEPT',
        actorId,
        atMs: ts,
        acknowledgement: acknowledgement || null,
        identityLimitation:
          'LOCAL_CLI_ACK_SAME_UID_NOT_INDEPENDENT_OWNER_AUTHENTICATION',
        authorityClass: 'LOCAL_OWNER_REVIEW_NOT_PRODUCTION_AUTHZ',
        acceptancePath: viaReconciliation
          ? 'AFTER_APPEND_ONLY_RECONCILIATION'
          : 'AFTER_ORDINARY_EVIDENCE_VERIFIED',
        historicalVerificationPreserved: viaReconciliation
          ? {
            decision: task.verification.decision,
            code: task.verification.code,
          }
          : null,
      };
      if (next.lease) {
        const released = releaseWorkflowLease(next.lease);
        if (released.ok) next.lease = released.lease;
      }
      next.updatedAtMs = ts;
      return save(freezeTask(next), {
        eventId: randomUUID(),
        eventType: 'OWNER_ACCEPTED',
        actorId,
        atMs: ts,
      });
    },

    async reject({ taskId, actorId, nowMs, reason }) {
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      const task = await store.readTask(taskId);
      if (!task) return result(false, 'TASK_NOT_FOUND');
      if (![
        TASK_STATUSES.EVIDENCE_VERIFIED,
        TASK_STATUSES.EVIDENCE_SUBMITTED,
        TASK_STATUSES.BLOCKED,
        TASK_STATUSES.FAILED,
        TASK_STATUSES.RECOVERY_REQUIRED,
        TASK_STATUSES.UNCERTAIN_RUNNING,
      ].includes(task.status)) {
        return result(false, 'INVALID_TRANSITION', { status: task.status });
      }

      const next = cloneMutable(task);
      next.status = TASK_STATUSES.OWNER_REJECTED;
      next.ownerReview = {
        decision: 'REJECT',
        actorId,
        atMs: ts,
        reason: reason || null,
        identityLimitation:
          'LOCAL_CLI_ACK_SAME_UID_NOT_INDEPENDENT_OWNER_AUTHENTICATION',
        authorityClass: 'LOCAL_OWNER_REVIEW_NOT_PRODUCTION_AUTHZ',
      };
      if (next.lease) {
        const released = releaseWorkflowLease(next.lease);
        if (released.ok) next.lease = released.lease;
      }
      next.updatedAtMs = ts;
      return save(freezeTask(next), {
        eventId: randomUUID(),
        eventType: 'OWNER_REJECTED',
        actorId,
        atMs: ts,
        note: reason || null,
      });
    },

    /**
     * Local unpublished completion for S3. Does not claim remote publication
     * and does not perform Owner acceptance. Requires RUNNING, matching actor,
     * active lease/fencing, and verified local unpublished evidence.
     */
    async completeLocalUnpublished({
      taskId,
      actorId,
      sessionId,
      fencingToken,
      leaseKey,
      attempt,
      localEvidence,
      nowMs,
    }) {
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      if (!actorId || typeof actorId !== 'string') {
        return result(false, 'ACTOR_REQUIRED');
      }
      const task = await store.readTask(taskId);
      if (!task) return result(false, 'TASK_NOT_FOUND');
      if (task.status === TASK_STATUSES.LOCAL_UNPUBLISHED_VERIFIED) {
        return result(true, 'IDEMPOTENT_REPLAY', { task: freezeTask(task) });
      }
      if (task.status !== TASK_STATUSES.RUNNING) {
        return result(false, 'INVALID_TRANSITION', { status: task.status });
      }
      if (task.actorId !== actorId) return result(false, 'ACTOR_MISMATCH');
      if (Number.isInteger(attempt) && attempt !== task.attempt) {
        return result(false, 'STALE_ATTEMPT');
      }
      const leaseCheck = validateWorkflowLease(task.lease, {
        taskId,
        actorId,
        attempt: task.attempt,
        nowMs: ts,
      });
      if (!leaseCheck.ok) return result(false, leaseCheck.code);
      if (leaseKey && task.lease.leaseKey !== leaseKey) {
        return result(false, 'FENCING_MISMATCH');
      }
      if (fencingToken && task.lease.leaseKey !== fencingToken) {
        return result(false, 'FENCING_MISMATCH');
      }
      if (!localEvidence || typeof localEvidence !== 'object') {
        return result(false, 'MISSING_LOCAL_EVIDENCE');
      }
      const evidence = localEvidence.evidence || localEvidence;
      const verified = localEvidence.verified || null;
      if (!evidence || (evidence.kind !== 'S3_LOCAL_UNPUBLISHED_EVIDENCE'
        && evidence.kind !== 'S4_LOCAL_UNPUBLISHED_EVIDENCE'
        && evidence.kind !== 'S5_LOCAL_UNPUBLISHED_EVIDENCE')) {
        return result(false, 'EVIDENCE_MISMATCH', { reasons: ['WRONG_EVIDENCE_KIND'] });
      }
      if (evidence.remotePublication === true) {
        return result(false, 'REMOTE_PUBLICATION_CLAIM_FORBIDDEN');
      }
      if (!verified || verified.ok !== true || verified.code !== 'OK') {
        return result(false, 'LOCAL_EVIDENCE_NOT_VERIFIED');
      }
      if (evidence.kind === 'S5_LOCAL_UNPUBLISHED_EVIDENCE') {
        const { verifyLocalMutationEvidence } = await import('../../tecp-s5-runtime/src/localEvidence.js');
        const reverified = verifyLocalMutationEvidence(evidence);
        if (!reverified.ok) return result(false, reverified.code || 'LOCAL_EVIDENCE_NOT_VERIFIED');
      }
      if (evidence.scopeOk !== true) {
        return result(false, 'SCOPE_VIOLATION');
      }

      const next = cloneMutable(task);
      next.status = TASK_STATUSES.LOCAL_UNPUBLISHED_VERIFIED;
      next.localUnpublished = {
        completedAtMs: ts,
        completedBy: actorId,
        sessionId: sessionId || null,
        remotePublication: false,
        ownerAcceptance: false,
        evidenceKind: evidence.kind,
        verificationCode: verified.code,
        changedFiles: evidence.changedFiles || [],
        authorityClass: 'LOCAL_UNPUBLISHED_COMPLETION_NOT_REMOTE_VERIFY_OR_OWNER_ACCEPT',
      };
      if (next.lease) {
        const released = releaseWorkflowLease(next.lease);
        if (!released.ok) return result(false, released.code);
        next.lease = released.lease;
      }
      next.updatedAtMs = ts;
      return save(freezeTask(next), {
        eventId: randomUUID(),
        eventType: 'LOCAL_UNPUBLISHED_VERIFIED',
        actorId,
        atMs: ts,
        note: 'Local unpublished evidence verified; lease released; Owner acceptance still pending',
      });
    },

    async heartbeat({
      taskId,
      actorId,
      attempt,
      fencingToken,
      leaseKey,
      ttlMs,
      maxExpiresAtMs,
      nowMs,
    }) {
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      const task = await store.readTask(taskId);
      if (!task) return result(false, 'TASK_NOT_FOUND');
      if (![TASK_STATUSES.CLAIMED, TASK_STATUSES.PREPARED, TASK_STATUSES.RUNNING].includes(task.status)) {
        return result(false, 'INVALID_TRANSITION', { status: task.status });
      }
      if (task.actorId !== actorId) return result(false, 'ACTOR_MISMATCH');
      if (Number.isInteger(attempt) && attempt !== task.attempt) {
        return result(false, 'STALE_ATTEMPT');
      }
      if (!task.lease || task.lease.leaseKey !== (fencingToken || leaseKey)) {
        return result(false, 'FENCING_MISMATCH');
      }
      const renewed = renewWorkflowLease(task.lease, {
        nowMs: ts,
        ttlMs,
        maxExpiresAtMs,
      });
      if (!renewed.ok) return result(false, renewed.code);
      const next = cloneMutable(task);
      next.lease = renewed.lease;
      next.lastActivityAtMs = ts;
      next.updatedAtMs = ts;
      return save(freezeTask(next), {
        eventId: randomUUID(),
        eventType: 'LEASE_HEARTBEAT',
        actorId,
        atMs: ts,
      });
    },

    async recover({ taskId, actorId, nowMs, reason }) {
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      const task = await store.readTask(taskId);
      if (!task) return result(false, 'TASK_NOT_FOUND');
      if (isTerminalStatus(task.status)) {
        return result(false, 'ALREADY_TERMINAL', { status: task.status });
      }
      if (task.status === TASK_STATUSES.LOCAL_UNPUBLISHED_VERIFIED) {
        return result(false, 'LOCAL_UNPUBLISHED_COMPLETE', {
          status: task.status,
          note: 'Successful local unpublished completion is not a recovery case',
        });
      }

      const wasRunning = task.status === TASK_STATUSES.RUNNING
        || task.status === TASK_STATUSES.UNCERTAIN_RUNNING;
      const leaseExpired = task.lease
        ? validateWorkflowLease(task.lease, {
          taskId: task.taskId,
          actorId: task.actorId,
          attempt: task.attempt,
          nowMs: ts,
        }).expired
        : false;

      const recoveryCase = {
        recoveryCaseId: `rc:${task.taskId}:${task.attempt}:${ts}`,
        taskId: task.taskId,
        actorId: actorId || task.ownerActorId,
        governanceRevision: GOVERNANCE_REVISION,
        failureType: reason || (leaseExpired ? 'LEASE_EXPIRED' : 'MANUAL_RECOVER'),
        requiresTaskMutation: true,
        requiresLeaseMutation: true,
        requiresRuntimeObservation: wasRunning,
        requiresExternalSideEffect: false,
        requiresScopeExpansion: false,
        requiresConflictOverride: false,
      };
      const recovery = evaluateRecovery(recoveryCase);

      const next = cloneMutable(task);
      if (wasRunning || (task.status === TASK_STATUSES.RUNNING && leaseExpired)) {
        // NEVER silently reassign; mark uncertain / recovery-required
        next.status = TASK_STATUSES.UNCERTAIN_RUNNING;
      } else if (leaseExpired || task.status === TASK_STATUSES.CLAIMED
        || task.status === TASK_STATUSES.PREPARED) {
        next.status = TASK_STATUSES.RECOVERY_REQUIRED;
      } else {
        next.status = TASK_STATUSES.RECOVERY_REQUIRED;
      }
      next.recovery = {
        atMs: ts,
        reason: reason || null,
        decision: recovery.decision,
        reasons: recovery.reasons,
        note: wasRunning
          ? 'Expired/uncertain RUNNING must not be silently reassigned; Owner review required'
          : 'Claim/prepare recovery requires Owner review before re-claim',
      };
      if (reason) next.stopReason = reason;
      // Clear active lease binding without granting a new assignment
      if (next.lease && next.lease.status === 'ACTIVE') {
        const released = releaseWorkflowLease(next.lease);
        if (released.ok) next.lease = released.lease;
      }
      next.updatedAtMs = ts;

      if (recovery.decision === RECOVERY_DECISIONS.INVALID_RECOVERY_CASE) {
        return result(false, recovery.decision);
      }

      return save(freezeTask(next), {
        eventId: randomUUID(),
        eventType: 'RECOVERY_MARKED',
        actorId: actorId || task.ownerActorId,
        atMs: ts,
        note: next.recovery.note,
      });
    },

    async status({ taskId } = {}) {
      if (taskId) {
        const task = await store.readTask(taskId);
        if (!task) return result(false, 'TASK_NOT_FOUND');
        return result(true, 'OK', { task: freezeTask(task) });
      }
      const tasks = await loadAllTasks();
      return result(true, 'OK', { tasks });
    },

    async next({ nowMs } = {}) {
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      const tasks = await loadAllTasks();
      // Expire RUNNING/CLAIMED leases into recovery without silent reassignment
      for (const t of tasks) {
        if (!t.lease || t.lease.status !== 'ACTIVE') continue;
        if (![TASK_STATUSES.CLAIMED, TASK_STATUSES.PREPARED, TASK_STATUSES.RUNNING]
          .includes(t.status)) continue;
        const check = validateWorkflowLease(t.lease, {
          taskId: t.taskId,
          actorId: t.actorId,
          attempt: t.attempt,
          nowMs: ts,
        });
        if (check.expired) {
          await api.recover({
            taskId: t.taskId,
            actorId: t.ownerActorId,
            nowMs: ts,
            reason: 'LEASE_EXPIRED_ON_NEXT',
          });
        }
      }

      const refreshed = await loadAllTasks();
      const graph = buildGraph(refreshed);
      if (!graph.valid) {
        return result(false, 'INVALID_GRAPH', { reasons: graph.reasons });
      }

      const pending = refreshed
        .filter((t) => t.status === TASK_STATUSES.PENDING)
        .sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0)
          || a.createdAtMs - b.createdAtMs
          || a.taskId.localeCompare(b.taskId));

      const activeClaims = collectActiveFileClaims(refreshed);
      for (const candidate of pending) {
        const readiness = evaluateTaskReadiness(graph.graph, candidate.taskId);
        if (readiness.decision !== TASK_READINESS_DECISIONS.READY) continue;
        const proposed = fileClaimsForTask(candidate);
        const conflict = evaluateConflictSet([...activeClaims, ...proposed]);
        if (!conflict.valid) continue;
        if (conflict.verdict === CONFLICT_VERDICTS.BLOCKED
          || conflict.verdict === CONFLICT_VERDICTS.SERIALIZE) {
          continue;
        }
        return result(true, 'OK', { task: candidate });
      }
      return result(false, 'NO_ELIGIBLE_TASK');
    },

    async setPriority({ taskId, priority, actorId, nowMs } = {}) {
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      if (!Number.isInteger(priority) || priority < 0 || priority > 1000) {
        return result(false, 'INVALID_PRIORITY');
      }
      const task = await store.readTask(taskId);
      if (!task) return result(false, 'TASK_NOT_FOUND');
      if (isTerminalStatus(task.status)) return result(false, 'TASK_TERMINAL');
      const next = cloneMutable(task);
      next.priority = priority;
      next.lastActivityAtMs = ts;
      next.updatedAtMs = ts;
      return save(freezeTask(next), {
        eventId: randomUUID(),
        eventType: 'PRIORITY_SET',
        actorId: actorId || task.ownerActorId,
        atMs: ts,
        note: `priority=${priority}`,
      });
    },

    async bindExternalCorrelation({
      taskId,
      actorId,
      githubCorrelation,
      linearCorrelation,
      nowMs,
    } = {}) {
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      const task = await store.readTask(taskId);
      if (!task) return result(false, 'TASK_NOT_FOUND');
      const next = cloneMutable(task);
      if (githubCorrelation) {
        if (task.githubCorrelation && task.githubCorrelation.externalId
          && githubCorrelation.externalId
          && task.githubCorrelation.externalId !== githubCorrelation.externalId) {
          return result(false, 'GITHUB_CORRELATION_IMMUTABLE');
        }
        next.githubCorrelation = {
          ...githubCorrelation,
          boundTaskId: task.taskId,
          atMs: Number.isFinite(githubCorrelation.atMs) ? githubCorrelation.atMs : ts,
        };
      }
      if (linearCorrelation) {
        if (task.linearCorrelation && task.linearCorrelation.externalId
          && linearCorrelation.externalId
          && task.linearCorrelation.externalId !== linearCorrelation.externalId) {
          return result(false, 'LINEAR_CORRELATION_IMMUTABLE');
        }
        next.linearCorrelation = {
          ...linearCorrelation,
          boundTaskId: task.taskId,
          atMs: Number.isFinite(linearCorrelation.atMs) ? linearCorrelation.atMs : ts,
        };
      }
      // External issue state never overrides TECP execution state.
      next.status = task.status;
      next.lastActivityAtMs = ts;
      next.updatedAtMs = ts;
      return save(freezeTask(next), {
        eventId: randomUUID(),
        eventType: 'EXTERNAL_CORRELATION_BOUND',
        actorId: actorId || task.ownerActorId,
        atMs: ts,
        note: 'external records bound to internal task identity',
      });
    },

    async bindOwnerAuthorization({
      taskId,
      ownerDecision,
      executionGrant,
      nowMs,
    } = {}) {
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      const task = await store.readTask(taskId);
      if (!task) return result(false, 'TASK_NOT_FOUND');
      if (!ownerDecision || ownerDecision.ok !== true || !ownerDecision.decisionId) {
        return result(false, 'OWNER_DECISION_REQUIRED');
      }
      if (!executionGrant || executionGrant.valid !== true || !executionGrant.grantId) {
        return result(false, 'EXECUTION_GRANT_REQUIRED');
      }
      if (task.ownerAuthorization && task.ownerAuthorization.decisionId
        && task.ownerAuthorization.decisionId !== ownerDecision.decisionId) {
        return result(false, 'OWNER_AUTHORIZATION_IMMUTABLE');
      }
      const next = cloneMutable(task);
      next.pendingOwnerAuthorization = false;
      next.ownerAuthorization = {
        decisionId: ownerDecision.decisionId,
        grantId: executionGrant.grantId,
        ownerUserId: ownerDecision.ownerUserId || null,
        action: ownerDecision.action || 'AUTHORIZE_EXECUTION',
        boundAtMs: ts,
        mailboxReceiptIsNotExecutionAuthority: true,
      };
      next.lastActivityAtMs = ts;
      next.updatedAtMs = ts;
      return save(freezeTask(next), {
        eventId: randomUUID(),
        eventType: 'OWNER_EXECUTION_AUTHORIZED',
        actorId: task.ownerActorId,
        atMs: ts,
        note: 'Owner decision and grant bound; mailbox receipt alone is not execution authority',
      });
    },

    async acceptLocalUnpublishedVerified({
      taskId,
      actorId,
      ownerDecision,
      nowMs,
      acknowledgement,
    } = {}) {
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      if (!ownerDecision || ownerDecision.ok !== true) {
        return result(false, 'AUTHENTICATED_OWNER_DECISION_REQUIRED');
      }
      const task = await store.readTask(taskId);
      if (!task) return result(false, 'TASK_NOT_FOUND');
      if (task.status !== TASK_STATUSES.LOCAL_UNPUBLISHED_VERIFIED) {
        return result(false, 'INVALID_TRANSITION', { status: task.status });
      }
      if (!task.localUnpublished || task.localUnpublished.verificationCode !== 'OK') {
        return result(false, 'EVIDENCE_VERIFICATION_REQUIRED');
      }
      const next = cloneMutable(task);
      next.status = TASK_STATUSES.OWNER_ACCEPTED;
      next.ownerReview = {
        decision: 'ACCEPT',
        actorId: actorId || task.ownerActorId,
        atMs: ts,
        acknowledgement: acknowledgement || null,
        decisionId: ownerDecision.decisionId,
        ownerUserId: ownerDecision.ownerUserId || null,
        authorityClass: 'AUTHENTICATED_OWNER_DECISION',
        acceptancePath: 'AFTER_S5_LOCAL_UNPUBLISHED_VERIFIED',
        githubReviewIsNotOwnerAcceptance: true,
        mailboxCommentIsNotOwnerAcceptance: true,
      };
      next.lastActivityAtMs = ts;
      next.updatedAtMs = ts;
      return save(freezeTask(next), {
        eventId: randomUUID(),
        eventType: 'OWNER_ACCEPTED',
        actorId: actorId || task.ownerActorId,
        atMs: ts,
        note: 'Authenticated Owner acceptance after verified local unpublished evidence',
      });
    },

    async rejectLocalUnpublishedVerified({
      taskId,
      actorId,
      ownerDecision,
      nowMs,
      reason,
    } = {}) {
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      if (!ownerDecision || ownerDecision.ok !== true) {
        return result(false, 'AUTHENTICATED_OWNER_DECISION_REQUIRED');
      }
      const task = await store.readTask(taskId);
      if (!task) return result(false, 'TASK_NOT_FOUND');
      if (![
        TASK_STATUSES.LOCAL_UNPUBLISHED_VERIFIED,
        TASK_STATUSES.EVIDENCE_VERIFIED,
        TASK_STATUSES.FAILED,
        TASK_STATUSES.RECOVERY_REQUIRED,
        TASK_STATUSES.UNCERTAIN_RUNNING,
      ].includes(task.status)) {
        return result(false, 'INVALID_TRANSITION', { status: task.status });
      }
      const next = cloneMutable(task);
      next.status = TASK_STATUSES.OWNER_REJECTED;
      next.ownerReview = {
        decision: 'REJECT',
        actorId: actorId || task.ownerActorId,
        atMs: ts,
        reason: reason || null,
        decisionId: ownerDecision.decisionId,
        ownerUserId: ownerDecision.ownerUserId || null,
        authorityClass: 'AUTHENTICATED_OWNER_DECISION',
        githubReviewIsNotOwnerAcceptance: true,
        mailboxCommentIsNotOwnerAcceptance: true,
      };
      next.lastActivityAtMs = ts;
      next.updatedAtMs = ts;
      return save(freezeTask(next), {
        eventId: randomUUID(),
        eventType: 'OWNER_REJECTED',
        actorId: actorId || task.ownerActorId,
        atMs: ts,
        note: reason || null,
      });
    },

    async bindMailboxDelivery({ taskId, delivery, nowMs } = {}) {
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      const task = await store.readTask(taskId);
      if (!task) return result(false, 'TASK_NOT_FOUND');
      const next = cloneMutable(task);
      next.mailboxDelivery = delivery || null;
      next.lastActivityAtMs = ts;
      next.updatedAtMs = ts;
      return save(freezeTask(next), {
        eventId: randomUUID(),
        eventType: 'MAILBOX_RESULT_BOUND',
        actorId: task.ownerActorId,
        atMs: ts,
      });
    },

    async close() {
      await store.close();
    },
  };

  void RESOURCE_TYPES;
  void CLAIM_ACCESS_MODES;

  return api;
}

const S5_SLOT_PRINCIPALS = Object.freeze([
  'tecp-s5-1',
  'tecp-s5-2',
  'tecp-s5-3',
  'tecp-s5-4',
  'tecp-s5-5',
]);

function allowlistedMailboxAuthors(env = process.env) {
  const raw = typeof env.TECP_MAILBOX_ALLOWLISTED_AUTHORS === 'string'
    ? env.TECP_MAILBOX_ALLOWLISTED_AUTHORS
    : '';
  return raw.split(',').map((item) => item.trim()).filter(Boolean);
}

async function readJsonFile(file, fallback) {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch (err) {
    if (err && err.code === 'ENOENT') return fallback;
    throw err;
  }
}

async function writeJsonFile(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await fsp.rename(tmp, file);
}

function createDurableFixtureGithubTransport(dataDir) {
  const file = path.join(dataDir, 'fixture-github-issues.json');
  const flagsFile = path.join(dataDir, 'fixture-github-flags.json');
  return {
    kind: 'GITHUB_FIXTURE_TRANSPORT',
    async searchByMarker({ marker }) {
      const issues = await readJsonFile(file, []);
      const found = issues.find((issue) => issue.marker === marker);
      return found
        ? { found: true, externalId: found.externalId, url: found.url }
        : { found: false };
    },
    async createIssue({ marker, title }) {
      const flags = await readJsonFile(flagsFile, {});
      const issues = await readJsonFile(file, []);
      if (flags.failUnknownOnce) {
        flags.failUnknownOnce = false;
        issues.push({
          marker,
          title,
          externalId: `gh-unknown-${issues.length + 1}`,
          url: null,
        });
        await writeJsonFile(file, issues);
        await writeJsonFile(flagsFile, flags);
        return { outcome: 'UNKNOWN' };
      }
      const issue = {
        marker,
        title,
        externalId: `gh-${issues.length + 1}`,
        url: `https://github.example/issues/${issues.length + 1}`,
      };
      issues.push(issue);
      await writeJsonFile(file, issues);
      return issue;
    },
  };
}

function createDurableFixtureLinearTransport(dataDir) {
  const file = path.join(dataDir, 'fixture-linear-issues.json');
  const flagsFile = path.join(dataDir, 'fixture-linear-flags.json');
  return {
    kind: 'LINEAR_FIXTURE_TRANSPORT',
    async searchByMarker({ marker }) {
      const issues = await readJsonFile(file, []);
      const found = issues.find((issue) => issue.marker === marker);
      return found
        ? { found: true, externalId: found.externalId, url: found.url }
        : { found: false };
    },
    async createIssue({ marker, title }) {
      const flags = await readJsonFile(flagsFile, {});
      if (flags.failUnknownOnce) {
        flags.failUnknownOnce = false;
        await writeJsonFile(flagsFile, flags);
        return { outcome: 'UNKNOWN' };
      }
      const issues = await readJsonFile(file, []);
      const issue = {
        marker,
        title,
        externalId: `lin-${issues.length + 1}`,
        url: `https://linear.example/issue/${issues.length + 1}`,
      };
      issues.push(issue);
      await writeJsonFile(file, issues);
      return issue;
    },
  };
}

function heartbeatFile(dataDir, slot) {
  return path.join(dataDir, 'heartbeats', `slot-${slot}.json`);
}

function runtimeStateFile(dataDir, slot) {
  return path.join(dataDir, 'runtime', `slot-${slot}.json`);
}

async function resolveS5RuntimePaths(env = process.env) {
  if (env.TECP_S5_ISOLATED_TEST === '1') {
    const { s5RuntimePaths } = await import('../../tecp-s5-runtime/src/osPrincipal.js');
    return s5RuntimePaths();
  }
  try {
    const { s5RuntimePaths } = await import('../../tecp-s5-runtime/src/osPrincipal.js');
    return s5RuntimePaths();
  } catch {
    return null;
  }
}

function isUnknownBridgeTimeout(result) {
  return Boolean(result) && (result.note === 'bridge timeout' || result.code === 'BRIDGE_TIMEOUT_UNKNOWN');
}

function helperActuallyAbsent(result) {
  if (isUnknownBridgeTimeout(result)) return false;
  return !result || result.code === 'BRIDGE_HELPER_ABSENT';
}

async function loadMissionGrant(dataDir, env = process.env, { bridgeWriter = false } = {}) {
  if (env.TECP_S5_OFFLINE_FIXTURE !== '1' && bridgeWriter !== true) {
    const { createGithubMailboxBridge } = await import('./githubMailboxBridge.js');
    const bridge = createGithubMailboxBridge({ env });
    let facts = await bridge.verifyAuthority();
    if (isUnknownBridgeTimeout(facts)) {
      return { ok: false, code: 'BRIDGE_TIMEOUT_UNKNOWN', note: 'bridge timeout', facts };
    }
    if (helperActuallyAbsent(facts) && env.TECP_S5_ISOLATED_TEST === '1') {
      const { handleBridgeRequest } = await import('../../tecp-s5-runtime/src/externalBridgeBroker.js');
      facts = await handleBridgeRequest({
        peer: { uid: typeof process.getuid === 'function' ? process.getuid() : null },
        request: { op: 'VERIFY_AUTHORITY', requestId: randomUUID() },
      });
    }
    if (!facts || facts.ok !== true) {
      return { ok: false, code: (facts && facts.code) || 'EXECUTION_GRANT_REQUIRED' };
    }
    return {
      ok: true,
      valid: true,
      grantId: facts.grantId,
      tasks: (facts.taskIds || []).map((taskId) => ({ taskId })),
      maxConcurrentSessions: facts.maxConcurrentSessions,
      frozenManifestSha256: facts.frozenManifestSha256,
      signed: true,
    };
  }
  const candidates = [];
  const configured = typeof env.TECP_S5_MISSION_GRANT_PATH === 'string'
    ? env.TECP_S5_MISSION_GRANT_PATH.trim()
    : '';
  if (configured) candidates.push(configured);
  try {
    const paths = await resolveS5RuntimePaths(env);
    // Offline and disposable fixtures must not consult the live 0700 grant store.
    if (paths && paths.isolated === true && paths.grantPath) candidates.push(paths.grantPath);
  } catch (err) {
    if (env.TECP_S5_ISOLATED_TEST === '1') {
      return { ok: false, code: 'MISSING_RUNTIME_CONFIGURATION', message: err.message };
    }
  }
  candidates.push(path.join(dataDir, 'authority', 'mission-grant.json'));

  let loaded = null;
  let grantPath = null;
  for (const candidate of [...new Set(candidates)]) {
    if (!path.isAbsolute(candidate)) {
      return { ok: false, code: 'MISSING_OPERATIONAL_CONFIGURATION', note: 'grant path must be absolute' };
    }
    const value = await readJsonFile(candidate, null);
    if (value) {
      loaded = value;
      grantPath = candidate;
      break;
    }
  }
  if (!loaded) return { ok: false, code: 'EXECUTION_GRANT_REQUIRED' };

  if (loaded.claims && typeof loaded.signature === 'string' && loaded.signature.length > 0) {
    const { verifyS5MissionGrant } = await import('../../tecp-s5-runtime/src/missionGrant.js');
    const { loadJtiSetsOrDeny } = await import('../../tecp-s5-runtime/src/jtiLog.js');
    const jtis = loadJtiSetsOrDeny();
    if (!jtis.ok) return jtis;
    const verified = verifyS5MissionGrant(loaded, { allowReplay: true }, {
      consumedJtis: jtis.consumedJtis,
      revokedJtis: jtis.revokedJtis,
    });
    if (!verified.ok) {
      return {
        ok: false,
        code: verified.decision || verified.code || 'GRANT_VERIFICATION_FAILED',
        reasons: verified.reasons || [],
      };
    }
    return {
      ok: true,
      valid: true,
      grantId: verified.grant.jti,
      tasks: Array.isArray(verified.grant.tasks) ? verified.grant.tasks : [],
      maxConcurrentSessions: verified.grant.maxConcurrentSessions,
      path: grantPath,
      signed: true,
    };
  }

  if (env.TECP_S5_OFFLINE_FIXTURE === '1'
    && loaded.kind === 'TECP_S5_OFFLINE_FIXTURE_GRANT'
    && typeof loaded.grantId === 'string'
    && loaded.grantId.length > 0) {
    return {
      ok: true,
      valid: true,
      grantId: loaded.grantId,
      tasks: Array.isArray(loaded.tasks) ? loaded.tasks : [],
      maxConcurrentSessions: Number.isInteger(loaded.maxConcurrentSessions)
        ? loaded.maxConcurrentSessions
        : 5,
      path: grantPath,
      signed: false,
      offlineFixture: true,
    };
  }

  return { ok: false, code: 'GRANT_VERIFICATION_FAILED' };
}

function bindSlotTask(tasks, principalId, heartbeat) {
  const owned = (tasks || []).filter((task) => task.actorId === principalId);
  const active = owned.find((task) => ['CLAIMED', 'PREPARED', 'RUNNING'].includes(task.status));
  if (active) return active;
  if (heartbeat && heartbeat.taskId) {
    const matched = owned.find((task) => task.taskId === heartbeat.taskId)
      || (tasks || []).find((task) => task.taskId === heartbeat.taskId);
    if (matched) return matched;
  }
  return owned.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0))[0] || null;
}

function grantCoversTask(grant, task) {
  if (!grant || !task) return false;
  if (!Array.isArray(grant.tasks) || grant.tasks.length === 0) return true;
  return grant.tasks.some((row) => row && row.taskId === task.taskId);
}

function parseMailboxTaskSpec(body) {
  try {
    const parsed = JSON.parse(String(body || ''));
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

function createFixtureRuntime({ dataDir }) {
  return {
    kind: 'S5_OFFLINE_FIXTURE_RUNTIME',
    async dispatch({ manager, task, holdRunning = false, nowMs } = {}) {
      const listed = await manager.status({});
      const active = (listed.tasks || []).filter((row) => (
        ['CLAIMED', 'PREPARED', 'RUNNING'].includes(row.status)
      ));
      if (active.length >= 5) {
        return { ok: false, code: 'CAPACITY_EXCEEDED' };
      }
      const used = new Set(active.map((row) => row.actorId));
      const slotIndex = S5_SLOT_PRINCIPALS.findIndex((principal) => !used.has(principal));
      if (slotIndex < 0) return { ok: false, code: 'CAPACITY_EXCEEDED' };
      const actorId = S5_SLOT_PRINCIPALS[slotIndex];
      const slot = slotIndex + 1;
      const claimed = await manager.claim({ taskId: task.taskId, actorId, nowMs });
      if (!claimed.ok) return claimed;
      const prepared = await manager.prepare({ taskId: task.taskId, actorId, nowMs });
      if (!prepared.ok) return prepared;
      const started = await manager.ackRunning({ taskId: task.taskId, actorId, nowMs });
      if (!started.ok) return started;
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      const heartbeat = {
        taskId: task.taskId,
        slot,
        principalId: actorId,
        sessionId: `s5-session-${slot}`,
        atMs: ts,
        expiresAtMs: ts + 30_000,
        fencingToken: started.task.lease.leaseKey,
      };
      await writeJsonFile(heartbeatFile(dataDir, slot), heartbeat);
      await writeJsonFile(runtimeStateFile(dataDir, slot), {
        slot,
        principalId: actorId,
        taskId: task.taskId,
        pid: process.pid,
        processAlive: true,
        startedAtMs: ts,
        stopReason: null,
        recoveryStatus: null,
      });
      const beat = await manager.heartbeat({
        taskId: task.taskId,
        actorId,
        attempt: started.task.attempt,
        fencingToken: started.task.lease.leaseKey,
        leaseKey: started.task.lease.leaseKey,
        nowMs: ts,
      });
      if (!beat.ok) return beat;
      if (holdRunning) {
        return {
          ok: true,
          code: 'DISPATCHED_RUNNING',
          task: beat.task,
          slot,
          actorId,
          heartbeat,
        };
      }
      const { createHash } = await import('node:crypto');
      const { verifyLocalMutationEvidence } = await import('../../tecp-s5-runtime/src/localEvidence.js');
      const { logicalPathFromCanonical } = await import('../../tecp-s5-runtime/src/canonicalResources.js');
      const worktreePath = path.join(dataDir, 'fixture-work', `slot-${slot}`);
      await fsp.mkdir(worktreePath, { recursive: true, mode: 0o700 });
      const files = [];
      for (const entry of task.fileAllowlist || []) {
        const relative = logicalPathFromCanonical(entry) || entry;
        const abs = path.join(worktreePath, relative);
        await fsp.mkdir(path.dirname(abs), { recursive: true, mode: 0o700 });
        const body = `fixture-cursor ${task.taskId}\n`;
        await fsp.writeFile(abs, body, { mode: 0o600 });
        files.push({
          path: relative,
          sha256: createHash('sha256').update(body).digest('hex'),
        });
      }
      const evidence = {
        kind: 'S5_LOCAL_UNPUBLISHED_EVIDENCE',
        remotePublication: false,
        scopeOk: true,
        changedFiles: files.map((file) => file.path),
        outOfScope: [],
        files,
        sessionId: `s5-session-${slot}`,
        principalId: actorId,
        taskId: task.taskId,
        attempt: started.task.attempt,
        worktreePath,
      };
      const verified = verifyLocalMutationEvidence(evidence);
      if (!verified.ok) return verified;
      const completed = await manager.completeLocalUnpublished({
        taskId: task.taskId,
        actorId,
        sessionId: `s5-session-${slot}`,
        fencingToken: started.task.lease.leaseKey,
        leaseKey: started.task.lease.leaseKey,
        attempt: started.task.attempt,
        localEvidence: { evidence, verified },
        nowMs: ts,
      });
      if (!completed.ok) return completed;
      await writeJsonFile(runtimeStateFile(dataDir, slot), {
        slot,
        principalId: actorId,
        taskId: task.taskId,
        pid: process.pid,
        processAlive: false,
        startedAtMs: ts,
        endedAtMs: Date.now(),
        stopReason: null,
        recoveryStatus: null,
        evidenceVerified: verified.ok === true,
      });
      return {
        ok: true,
        code: 'DISPATCHED_FIXTURE_CURSOR',
        task: completed.task,
        slot,
        actorId,
        heartbeat,
        evidence: { evidence, verified },
      };
    },
    async projectSlots({ manager, nowMs } = {}) {
      const { measureSlotResources } = await import('../../tecp-s5-runtime/src/resourceMeter.js');
      const listed = await manager.status({});
      const tasks = listed.ok ? listed.tasks : [];
      const ts = Number.isFinite(nowMs) ? nowMs : Date.now();
      const slots = [];
      for (let slot = 1; slot <= 5; slot += 1) {
        const heartbeat = await readJsonFile(heartbeatFile(dataDir, slot), null);
        const runtime = await readJsonFile(runtimeStateFile(dataDir, slot), null);
        const principalId = S5_SLOT_PRINCIPALS[slot - 1];
        const bound = bindSlotTask(tasks, principalId, heartbeat);
        const observed = Boolean(heartbeat || runtime);
        const pid = runtime && runtime.processAlive === true ? runtime.pid : null;
        const resources = measureSlotResources({ slot, pid });
        slots.push(projectRuntimeSlotState({
          slot,
          principalId,
          sessionId: `s5-session-${slot}`,
          task: bound,
          heartbeat,
          nowMs: ts,
          resources,
          processAlive: runtime ? runtime.processAlive === true : null,
          runtimeObserved: observed,
        }));
      }
      return { ok: true, code: 'OK', slots, runtimeObserved: slots.some((slot) => slot.projection !== 'UNAVAILABLE') };
    },
    async controlledStop({ manager, taskId, nowMs } = {}) {
      const status = await manager.status({ taskId });
      if (!status.ok) return status;
      const runtimeEntries = [];
      for (let slot = 1; slot <= 5; slot += 1) {
        const runtime = await readJsonFile(runtimeStateFile(dataDir, slot), null);
        if (runtime && runtime.taskId === taskId) runtimeEntries.push({ slot, runtime });
      }
      for (const entry of runtimeEntries) {
        await writeJsonFile(runtimeStateFile(dataDir, entry.slot), {
          ...entry.runtime,
          processAlive: false,
          stopReason: 'S5_CONTROLLED_STOP',
          stoppedAtMs: Date.now(),
        });
        const heartbeat = await readJsonFile(heartbeatFile(dataDir, entry.slot), null);
        if (heartbeat) {
          await writeJsonFile(heartbeatFile(dataDir, entry.slot), {
            ...heartbeat,
            expiresAtMs: Date.now() - 1,
            stopped: true,
          });
        }
      }
      if (status.task.status === 'LOCAL_UNPUBLISHED_VERIFIED'
        || status.task.status === 'OWNER_ACCEPTED'
        || status.task.status === 'OWNER_REJECTED') {
        return {
          ok: false,
          code: 'CONTROLLED_STOP_NOT_APPLICABLE',
          status: status.task.status,
          note: 'Task is already terminal or locally complete; recover is a distinct operation',
        };
      }
      const recovered = await manager.recover({
        taskId,
        actorId: status.task.ownerActorId,
        reason: 'S5_CONTROLLED_STOP',
        nowMs,
      });
      return {
        ...recovered,
        runtimeTerminated: runtimeEntries.length > 0,
        operation: 'CONTROLLED_STOP',
        recoveryDistinct: true,
      };
    },
    async recover({ manager, taskId, reason, nowMs } = {}) {
      return manager.recover({
        taskId,
        actorId: 'owner-s5',
        reason: reason || 'OWNER_AUTHORIZED_RECOVERY',
        nowMs,
      });
    },
  };
}

async function invokeCoordinatorBoundary(request, env = process.env) {
  if (env.TECP_S5_ISOLATED_TEST === '1') {
    const { coordinatorHandle } = await import('../../tecp-s5-runtime/src/coordinator.js');
    return coordinatorHandle(request, { role: 'PROVISIONING' });
  }
  const paths = await resolveS5RuntimePaths(env);
  const socketPath = (typeof env.TECP_S5_SOCKET === 'string' && env.TECP_S5_SOCKET.trim())
    || (paths && paths.socketPath)
    || '';
  if (!socketPath || !existsSync(socketPath)) {
    return { ok: false, code: 'MISSING_RUNTIME_CONFIGURATION' };
  }
  try {
    const { brokerRequest } = await import('../../tecp-s5-runtime/src/brokerClient.js');
    return await brokerRequest(request, { socketPath });
  } catch (err) {
    return { ok: false, code: 'MISSING_RUNTIME_CONFIGURATION', message: err.message };
  }
}

function createCoordinatorRuntime({ dataDir, env }) {
  return {
    kind: 'S5_COORDINATOR_RUNTIME',
    async dispatch({ manager, task, holdRunning = false, nowMs, grant } = {}) {
      const requested = await invokeCoordinatorBoundary({
        op: 'requestDispatch',
        taskId: task.taskId,
      }, env);
      if (!requested.ok) return requested;
      return {
        ok: false,
        code: 'DISPATCH_REQUIRES_SLOT_SESSION',
        coordinatorDispatch: requested,
        note: 'Control Center records dispatch through the coordinator and does not impersonate a slot principal',
      };
    },
    async projectSlots() {
      return invokeCoordinatorBoundary({ op: 'projectSlots' }, env);
    },
    async controlledStop({ taskId }) {
      const stopped = await invokeCoordinatorBoundary({
        op: 'controlledStop',
        taskId,
        reason: 'S5_CONTROLLED_STOP',
      }, env);
      return {
        ...stopped,
        operation: stopped.operation || 'CONTROLLED_STOP',
        recoveryDistinct: true,
        runtimeBoundary: 'S5_COORDINATOR',
      };
    },
    async recover({ taskId, reason }) {
      return invokeCoordinatorBoundary({
        op: 'recoverExpired',
        taskId,
        reason: reason || 'OWNER_AUTHORIZED_RECOVERY',
      }, env);
    },
  };
}

async function resolveRuntime({ dataDir, env, injectedRuntime }) {
  if (injectedRuntime) return { ok: true, runtime: injectedRuntime };
  let paths = null;
  try {
    paths = await resolveS5RuntimePaths(env);
  } catch (err) {
    return { ok: false, code: 'MISSING_RUNTIME_CONFIGURATION', message: err.message };
  }
  const isolated = env.TECP_S5_ISOLATED_TEST === '1' && paths && paths.isolated === true;
  const socketPath = (typeof env.TECP_S5_SOCKET === 'string' && env.TECP_S5_SOCKET.trim())
    || (paths && paths.socketPath)
    || '';
  const brokerPresent = Boolean(socketPath && existsSync(socketPath));
  if (isolated) {
    if (paths && path.resolve(dataDir) !== path.resolve(paths.dataDir)) {
      return { ok: false, code: 'DATA_DIR_RUNTIME_MISMATCH' };
    }
    return { ok: true, runtime: createCoordinatorRuntime({ dataDir, env }) };
  }
  // Offline fixtures must not bind to a live broker socket on an installed host.
  if (env.TECP_S5_OFFLINE_FIXTURE === '1') {
    return { ok: true, runtime: createFixtureRuntime({ dataDir }) };
  }
  if (brokerPresent) {
    if (paths && path.resolve(dataDir) !== path.resolve(paths.dataDir)) {
      return { ok: false, code: 'DATA_DIR_RUNTIME_MISMATCH' };
    }
    return { ok: true, runtime: createCoordinatorRuntime({ dataDir, env }) };
  }
  return { ok: false, code: 'MISSING_RUNTIME_CONFIGURATION' };
}

export function createS5ProductOrchestrator({
  dataDir,
  env = process.env,
  githubTransport = null,
  linearTransport = null,
  runtime = null,
  bridgeWriter = false,
} = {}) {
  if (!dataDir) throw new Error('orchestrator requires dataDir');

  function liveControlCenterPath() {
    if (env.TECP_S5_OFFLINE_FIXTURE === '1' || bridgeWriter === true) return false;
    const resolved = path.resolve(dataDir);
    if (env.TECP_S5_ISOLATED_TEST === '1') {
      const root = typeof env.TECP_S5_TEST_ROOT === 'string' ? env.TECP_S5_TEST_ROOT.trim() : '';
      if (!root) return false;
      const resolvedRoot = path.resolve(root);
      const tmp = path.resolve(os.tmpdir());
      // Isolated fixtures may keep task-manager state outside TEST_ROOT, including
      // an unreadable history store, while still observing the isolated bridge.
      return resolvedRoot === tmp || resolvedRoot.startsWith(`${tmp}${path.sep}`);
    }
    // A disposable Control Center dataDir must not observe or dispatch through the live bridge.
    return resolved === path.resolve('/var/lib/tecp-s5/task-manager');
  }

  async function liveBridgeCall(op, payload = {}) {
    const { createGithubMailboxBridge } = await import('./githubMailboxBridge.js');
    const bridge = createGithubMailboxBridge({ env });
    const method = {
      VERIFY_AUTHORITY: 'verifyAuthority',
      OBSERVE: 'observe',
      CORRELATE: 'correlate',
      RECORD_OWNER_DECISION: 'recordOwnerDecision',
      DISPATCH_LAUNCH: 'dispatchLaunch',
      ACCEPT_RESULT: 'acceptResult',
      REJECT_RESULT: 'rejectResult',
      CONTROLLED_STOP: 'controlledStop',
      RECOVER_TASK: 'recoverTask',
      ARCHIVE_EVIDENCE: 'archiveEvidence',
      DELIVER_RESULT: 'publishResult',
      SET_PRIORITY: 'setPriority',
    }[op];
    let result = method ? await bridge[method](payload) : { ok: false, code: 'BRIDGE_OPERATION_UNKNOWN' };
    if (isUnknownBridgeTimeout(result)) {
      return { ...result, ok: false, code: 'BRIDGE_TIMEOUT_UNKNOWN', note: 'bridge timeout' };
    }
    const socketMissing = helperActuallyAbsent(result);
    if (socketMissing
      && env.TECP_S5_ISOLATED_TEST === '1'
      && String(env.TECP_S5_TEST_ROOT || '').startsWith('/tmp')) {
      const { handleBridgeRequest } = await import('../../tecp-s5-runtime/src/externalBridgeBroker.js');
      result = await handleBridgeRequest({
        peer: { uid: typeof process.getuid === 'function' ? process.getuid() : null },
        request: { op, requestId: randomUUID(), ...payload },
      });
    }
    return result || { ok: false, code: 'BRIDGE_HELPER_ABSENT' };
  }

  async function liveBridgeRequest(op, payload = {}) {
    let result = await bridgeRequest({ op, requestId: randomUUID(), ...payload });
    if (isUnknownBridgeTimeout(result)) {
      return { ...result, ok: false, code: 'BRIDGE_TIMEOUT_UNKNOWN', note: 'bridge timeout' };
    }
    const socketMissing = helperActuallyAbsent(result);
    if (socketMissing
      && env.TECP_S5_ISOLATED_TEST === '1'
      && String(env.TECP_S5_TEST_ROOT || '').startsWith('/tmp')) {
      const { handleBridgeRequest } = await import('../../tecp-s5-runtime/src/externalBridgeBroker.js');
      result = await handleBridgeRequest({
        peer: { uid: typeof process.getuid === 'function' ? process.getuid() : null },
        request: { op, requestId: randomUUID(), ...payload },
      });
    }
    return result || { ok: false, code: 'BRIDGE_HELPER_ABSENT' };
  }

  async function withManager(fn) {
    let manager = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      try {
        manager = await createTaskManager({ dataDir });
        break;
      } catch (err) {
        if (!err || err.code !== 'MANAGER_LOCK_HELD' || attempt === 39) throw err;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    try {
      return await fn(manager);
    } finally {
      await manager.close();
    }
  }

  function mailbox() {
    const authors = allowlistedMailboxAuthors(env);
    if (authors.length === 0) {
      const err = new Error('MAILBOX_AUTHOR_ALLOWLIST_UNCONFIGURED');
      err.code = 'MAILBOX_AUTHOR_ALLOWLIST_UNCONFIGURED';
      throw err;
    }
    return createChatgptGithubMailbox({
      dataDir,
      allowlistedAuthors: authors,
      publicTransport: env.TECP_MAILBOX_PRIVATE_TRANSPORT === '1' ? false : true,
    });
  }

  function adapters(operationalAuthority = null) {
    const offline = env.TECP_S5_OFFLINE_FIXTURE === '1';
    let gh = githubTransport;
    let ln = linearTransport;
    if (!gh || !ln) {
      if (offline) {
        gh = gh || createDurableFixtureGithubTransport(dataDir);
        ln = ln || createDurableFixtureLinearTransport(dataDir);
      } else if (bridgeWriter === true) {
        gh = {
          kind: 'GITHUB_LIVE_TRANSPORT',
          async searchByMarker(args) {
            const { handleBridgeRequest } = await import('../../tecp-s5-runtime/src/externalBridgeBroker.js');
            return handleBridgeRequest({
              peer: { uid: typeof process.getuid === 'function' ? process.getuid() : 0 },
              request: {
                op: 'GITHUB_SEARCH',
                requestId: randomUUID(),
                ...args,
                taskId: operationalAuthority && operationalAuthority.taskId,
                ownerDecisionId: operationalAuthority && operationalAuthority.ownerDecisionId,
                grantJti: operationalAuthority && operationalAuthority.grantId,
                mailboxRequestId: operationalAuthority && operationalAuthority.mailboxRequestId,
              },
            });
          },
          async createIssue(args) {
            const { handleBridgeRequest } = await import('../../tecp-s5-runtime/src/externalBridgeBroker.js');
            return handleBridgeRequest({
              peer: { uid: typeof process.getuid === 'function' ? process.getuid() : 0 },
              request: {
                op: 'GITHUB_CREATE',
                requestId: randomUUID(),
                ...args,
                taskId: operationalAuthority && operationalAuthority.taskId,
                ownerDecisionId: operationalAuthority && operationalAuthority.ownerDecisionId,
                grantJti: operationalAuthority && operationalAuthority.grantId,
                mailboxRequestId: operationalAuthority && operationalAuthority.mailboxRequestId,
              },
            });
          },
          async bindOriginatingIssue(args) {
            const { handleBridgeRequest } = await import('../../tecp-s5-runtime/src/externalBridgeBroker.js');
            return handleBridgeRequest({
              peer: { uid: typeof process.getuid === 'function' ? process.getuid() : 0 },
              request: {
                op: 'GITHUB_BIND_ORIGIN',
                requestId: randomUUID(),
                ...args,
                taskId: args.taskId || (operationalAuthority && operationalAuthority.taskId),
                ownerDecisionId: operationalAuthority && operationalAuthority.ownerDecisionId,
                grantJti: operationalAuthority && operationalAuthority.grantId,
                mailboxRequestId: operationalAuthority && operationalAuthority.mailboxRequestId,
                githubIssueId: args.githubIssueId || (operationalAuthority && operationalAuthority.githubIssueId),
              },
            });
          },
        };
        ln = {
          kind: 'LINEAR_LIVE_TRANSPORT',
          async searchByMarker(args) {
            const { handleBridgeRequest } = await import('../../tecp-s5-runtime/src/externalBridgeBroker.js');
            return handleBridgeRequest({
              peer: { uid: typeof process.getuid === 'function' ? process.getuid() : 0 },
              request: {
                op: 'LINEAR_SEARCH',
                requestId: randomUUID(),
                ...args,
                taskId: operationalAuthority && operationalAuthority.taskId,
                ownerDecisionId: operationalAuthority && operationalAuthority.ownerDecisionId,
                grantJti: operationalAuthority && operationalAuthority.grantId,
                mailboxRequestId: operationalAuthority && operationalAuthority.mailboxRequestId,
                teamId: operationalAuthority && operationalAuthority.linearTeamId,
                projectId: operationalAuthority && operationalAuthority.linearProjectId,
              },
            });
          },
          async createIssue(args) {
            const { handleBridgeRequest } = await import('../../tecp-s5-runtime/src/externalBridgeBroker.js');
            return handleBridgeRequest({
              peer: { uid: typeof process.getuid === 'function' ? process.getuid() : 0 },
              request: {
                op: 'LINEAR_CREATE',
                requestId: randomUUID(),
                ...args,
                taskId: operationalAuthority && operationalAuthority.taskId,
                ownerDecisionId: operationalAuthority && operationalAuthority.ownerDecisionId,
                grantJti: operationalAuthority && operationalAuthority.grantId,
                mailboxRequestId: operationalAuthority && operationalAuthority.mailboxRequestId,
                teamId: operationalAuthority && operationalAuthority.linearTeamId,
                projectId: operationalAuthority && operationalAuthority.linearProjectId,
              },
            });
          },
        };
      } else {
        // Product defaults construct live transports through the root bridge.
        // Injected transports are not the product path.
        gh = createGithubLiveTransport({ authority: operationalAuthority, env });
        ln = createLinearLiveTransport({ authority: operationalAuthority, env });
      }
    }
    if (!gh || !ln) {
      const err = new Error('MISSING_ADAPTER_TRANSPORT');
      err.code = 'MISSING_ADAPTER_TRANSPORT';
      throw err;
    }
    return {
      github: createGithubIssueAdapter({
        dataDir,
        transport: gh,
        liveWriteEnabled: false,
        operationalAuthority,
      }),
      linear: createLinearIssueAdapter({
        dataDir,
        transport: ln,
        liveWriteEnabled: false,
        operationalAuthority,
      }),
    };
  }

  async function recordOwnerDecision(ownerDecision, taskId) {
    if (!ownerDecision || !ownerDecision.decisionId) return;
    const record = `${JSON.stringify({
      ok: true,
      authorized: true,
      decisionId: ownerDecision.decisionId,
      action: ownerDecision.action || null,
      taskId: taskId || null,
      atMs: Date.now(),
    })}\n`;
    try {
      if (env.TECP_S5_OFFLINE_FIXTURE === '1') {
        const localLog = path.join(dataDir, 'authorization-decisions.jsonl');
        await fsp.appendFile(localLog, record);
        return;
      }
      const { s5RuntimePaths } = await import('../../tecp-s5-runtime/src/osPrincipal.js');
      const paths = s5RuntimePaths();
      if (!paths.isolated) {
        return;
      }
      // Isolated authority log is written only by the bridge RECORD path.
    } catch (err) {
      const error = new Error(err && err.message ? err.message : 'OWNER_DECISION_LOG_WRITE_FAILED');
      error.code = 'OWNER_DECISION_LOG_WRITE_FAILED';
      throw error;
    }
  }

  async function ingestMailboxRequest(input = {}) {
    const offline = env.TECP_S5_OFFLINE_FIXTURE === '1';
    if (!offline && input.fromRootPoll !== true) {
      return { ok: false, code: 'MAILBOX_INGEST_REQUIRES_ROOT_POLL' };
    }
    if (!offline && !input.githubIssueId) {
      return { ok: false, code: 'ORIGINATING_MAILBOX_RECEIPT_REQUIRED' };
    }
    let box;
    try {
      box = mailbox();
    } catch (err) {
      return { ok: false, code: err.code || 'MAILBOX_UNAVAILABLE' };
    }
    const submitted = await box.submit(input);
    if (!submitted.ok && submitted.code !== 'REPLAY_REJECTED') return submitted;
    const spec = parseMailboxTaskSpec(input.body);
    if (!spec || !spec.taskId || !spec.goal || !spec.baseSha || !Array.isArray(spec.fileAllowlist) || !spec.expectedResult) {
      return { ok: false, code: spec && !spec.expectedResult ? 'EXPECTED_RESULT_REQUIRED' : 'MAILBOX_TASK_SPEC_REQUIRED', request: submitted.request };
    }
    const { validateExpectedResult, buildSessionInstruction, writeSessionInstruction } = await import('../../tecp-s5-runtime/src/sessionInstruction.js');
    const expected = validateExpectedResult(spec.taskId, spec.expectedResult, spec.fileAllowlist);
    if (!expected.ok) return { ...expected, request: submitted.request };
    const { toLogicalAllowlist } = await import('../../tecp-s5-runtime/src/canonicalResources.js');
    const canonicalAllowlist = toLogicalAllowlist(spec.fileAllowlist);
    if (!canonicalAllowlist.ok) {
      return { ok: false, code: canonicalAllowlist.code || 'INVALID_FILE_ALLOWLIST', request: submitted.request };
    }
    return withManager(async (manager) => {
      const existing = await manager.status({ taskId: spec.taskId });
      if (existing.ok) {
        if (existing.task.mailboxRequestId && existing.task.mailboxRequestId !== input.requestId) {
          return { ok: false, code: 'TASK_MAILBOX_BINDING_CONFLICT', task: existing.task };
        }
        return {
          ok: submitted.ok,
          code: submitted.code === 'REPLAY_REJECTED' ? 'REPLAY_REJECTED' : 'CORRELATED_EXISTING_TASK',
          request: submitted.request,
          task: existing.task,
          executionAuthorized: false,
        };
      }
      const created = await manager.create({
        taskId: spec.taskId,
        ownerActorId: spec.ownerActorId || 'owner-s5',
        repository: spec.repository || 'sepehrraeisi/TitanGold',
        baseSha: spec.baseSha,
        goal: spec.goal,
        fileAllowlist: canonicalAllowlist.allowlist,
        dependsOnTaskIds: spec.dependsOnTaskIds || [],
        priority: Number.isInteger(spec.priority) ? spec.priority : 0,
        confidentialityClass: input.confidentialityClass || spec.confidentialityClass || 'PUBLIC_NON_SENSITIVE',
        mailboxRequestId: input.requestId,
      });
      if (!created.ok) return created;
      const { createHash } = await import('node:crypto');
      let grantJti = null;
      if (env.TECP_S5_OFFLINE_FIXTURE !== '1') {
        const { s5RuntimePaths } = await import('../../tecp-s5-runtime/src/osPrincipal.js');
        const paths = s5RuntimePaths();
        if (paths.isolated || bridgeWriter === true) {
          try {
            const grant = JSON.parse(await fsp.readFile(paths.grantPath, 'utf8'));
            grantJti = grant && grant.claims ? grant.claims.jti : null;
          } catch {
            grantJti = null;
          }
          const built = buildSessionInstruction({
            taskId: spec.taskId,
            goal: spec.goal,
            repository: spec.repository || 'sepehrraeisi/TitanGold',
            baseSha: spec.baseSha,
            fileAllowlist: canonicalAllowlist.allowlist,
            expectedResult: expected.expectedResult,
            mailboxBodySha256: createHash('sha256').update(String(input.body || ''), 'utf8').digest('hex'),
            grantJti,
          });
          if (!built.ok) return { ...built, request: submitted.request, task: created.task };
          const written = writeSessionInstruction(built.instruction, paths);
          if (!written.ok) return { ...written, request: submitted.request, task: created.task };
        }
      }
      return {
        ok: true,
        code: 'SUBMITTED_NOT_EXECUTABLE',
        request: submitted.request,
        task: created.task,
        executionAuthorized: false,
        pendingOwnerAuthorization: true,
      };
    });
  }

  async function buildLiveAuthority({ manager, taskId, ownerDecision }) {
    const status = await manager.status({ taskId });
    if (!status.ok) return status;
    const grant = await loadMissionGrant(dataDir, env, { bridgeWriter });
    if (!grant.ok) return grant;
    let box;
    try {
      box = mailbox();
    } catch (err) {
      return { ok: false, code: err.code || 'MAILBOX_UNAVAILABLE' };
    }
    if (!ownerDecision || ownerDecision.ok !== true) {
      return { ok: false, code: 'OWNER_DECISION_REQUIRED' };
    }
    const receipt = status.task.mailboxRequestId ? await box.load(status.task.mailboxRequestId) : null;
    if (!receipt || !receipt.githubIssueId || receipt.githubReceiptBound !== true) {
      return { ok: false, code: 'ORIGINATING_MAILBOX_RECEIPT_REQUIRED' };
    }
    const { s5RuntimePaths } = await import('../../tecp-s5-runtime/src/osPrincipal.js');
    const { requireLiveInstallationBaseline } = await import('../../tecp-s5-runtime/src/installationBaseline.js');
    const { hashFrozenManifest } = await import('../../tecp-s5-runtime/src/frozenManifest.js');
    const paths = s5RuntimePaths();
    const baseline = requireLiveInstallationBaseline(paths);
    let frozenHash = null;
    try {
      const freeze = JSON.parse(await fsp.readFile(paths.frozenManifestPath, 'utf8'));
      frozenHash = hashFrozenManifest(freeze);
    } catch {
      frozenHash = grant.frozenManifestSha256 || null;
    }
    const boundDecision = {
      ok: true,
      decisionId: status.task.ownerAuthorization && status.task.ownerAuthorization.decisionId,
    };
    return verifyOperationalAuthority({
      ownerDecision: boundDecision,
      grant,
      task: status.task,
      repository: status.task.repository || 'sepehrraeisi/TitanGold',
      linearTeamId: env.TECP_LINEAR_TEAM_ID || null,
      linearProjectId: env.TECP_LINEAR_PROJECT_ID || null,
      installationBaseline: baseline,
      frozenManifestSha256: frozenHash,
      mailboxReceipt: receipt,
      liveWriteEnabled: false,
      env,
    });
  }

  async function archiveBeforeCleanup(taskId, ownerDecision, sessionToken) {
    if (env.TECP_S5_OFFLINE_FIXTURE === '1') {
      return { ok: true, code: 'OFFLINE_FIXTURE_NO_LIVE_CUSTODY' };
    }
    if (!ownerDecision || ownerDecision.ok !== true) {
      return { ok: false, code: 'OWNER_DECISION_REQUIRED' };
    }
    if (liveControlCenterPath()) {
      return liveBridgeCall('ARCHIVE_EVIDENCE', {
        taskId,
        ownerDecision,
        ownerDecisionId: ownerDecision.decisionId,
        sessionToken: isolatedOwnerSessionToken(sessionToken),
      });
    }
    const grant = await loadMissionGrant(dataDir, env, { bridgeWriter });
    if (!grant.ok) return grant;
    const status = await withManager((manager) => manager.status({ taskId }));
    const boundDecisionId = status && status.ok && status.task && status.task.ownerAuthorization
      ? status.task.ownerAuthorization.decisionId
      : ownerDecision.decisionId;
    if (bridgeWriter === true) {
      const { handleBridgeRequest } = await import('../../tecp-s5-runtime/src/externalBridgeBroker.js');
      return handleBridgeRequest({
        peer: { uid: typeof process.getuid === 'function' ? process.getuid() : 0 },
        request: {
          op: 'ARCHIVE_EVIDENCE',
          taskId,
          ownerDecision,
          ownerDecisionId: boundDecisionId,
          grantJti: grant.grantId,
          sessionToken: isolatedOwnerSessionToken(sessionToken),
          requestId: randomUUID(),
        },
      });
    }
    const bridge = createGithubMailboxBridge({ env });
    return bridge.archiveEvidence({
      taskId,
      ownerDecision,
      ownerDecisionId: boundDecisionId,
      grantJti: grant.grantId,
      sessionToken: isolatedOwnerSessionToken(sessionToken),
    });
  }

  async function pollMailbox() {
    const bridge = createGithubMailboxBridge({ env });
    const polled = await bridge.pollMailbox();
    if (!polled || polled.ok !== true) {
      return { ok: false, code: (polled && polled.code) || 'BRIDGE_HELPER_ABSENT' };
    }
    const ingested = [];
    for (const issue of polled.issues || []) {
      if (liveControlCenterPath()) {
        const result = await bridge.ingestMailbox(issue);
        ingested.push(result);
        continue;
      }
      const result = await ingestMailboxRequest({
        requestId: issue.requestId,
        author: issue.author,
        body: issue.body,
        confidentialityClass: issue.confidentialityClass || 'PUBLIC_NON_SENSITIVE',
        edited: issue.edited === true,
        githubIssueId: issue.githubIssueId,
        githubIssueNumber: issue.githubIssueNumber,
        fromRootPoll: true,
      });
      ingested.push(result);
    }
    return {
      ok: true,
      code: 'MAILBOX_POLLED',
      issues: polled.issues || [],
      ingested,
      executionAuthorized: false,
      pollIsNotExecutionAuthority: true,
    };
  }

  async function correlateExternalIssues({ taskId, ownerDecision = null, sessionToken = null } = {}) {
    if (liveControlCenterPath()) {
      if (!ownerDecision || ownerDecision.ok !== true) {
        return { ok: false, code: 'OWNER_DECISION_REQUIRED' };
      }
      const grant = await loadMissionGrant(dataDir, env, { bridgeWriter });
      return liveBridgeCall('CORRELATE', {
        taskId,
        ownerDecision,
        ownerDecisionId: ownerDecision.decisionId,
        grantJti: grant.ok ? grant.grantId : null,
        sessionToken: isolatedOwnerSessionToken(sessionToken),
      });
    }
    return withManager(async (manager) => {
      const status = await manager.status({ taskId });
      if (!status.ok) return status;
      const offline = env.TECP_S5_OFFLINE_FIXTURE === '1';
      if (!offline) {
        if (!ownerDecision || ownerDecision.ok !== true) {
          return { ok: false, code: 'OWNER_DECISION_REQUIRED' };
        }
        if (status.task.pendingOwnerAuthorization === true || !status.task.ownerAuthorization) {
          return { ok: false, code: 'PENDING_OWNER_AUTHORIZATION' };
        }
      }
      let authority = null;
      if (!offline) {
        const verified = await buildLiveAuthority({ manager, taskId, ownerDecision });
        if (!verified.ok) return verified;
        authority = verified.authority;
      }
      let pair;
      try {
        pair = adapters(authority);
      } catch (err) {
        return { ok: false, code: err.code || 'MISSING_ADAPTER_TRANSPORT' };
      }
      const github = await pair.github.syncTaskIssue({ task: status.task });
      const linear = await pair.linear.syncTaskIssue({ task: status.task });
      if (github.ok && github.correlation) {
        await manager.bindExternalCorrelation({
          taskId,
          githubCorrelation: github.correlation,
        });
      }
      if (linear.ok && linear.correlation) {
        await manager.bindExternalCorrelation({
          taskId,
          linearCorrelation: linear.correlation,
        });
      }
      const refreshed = await manager.status({ taskId });
      return {
        ok: github.ok && linear.ok,
        code: github.ok && linear.ok ? 'CORRELATED' : (github.code || linear.code),
        github,
        linear,
        task: refreshed.task,
        externalStateOverridesTecp: false,
      };
    });
  }

  function isolatedOwnerSessionToken(explicit) {
    if (explicit) return explicit;
    if (env.TECP_S5_ISOLATED_TEST === '1' && String(env.TECP_S5_TEST_ROOT || '').startsWith('/tmp')) {
      return env.TECP_S5_OWNER_SESSION_TOKEN || null;
    }
    return null;
  }

  async function authorizeOwnerExecution({
    requestId,
    taskId,
    ownerDecision,
    sessionToken,
    nowMs,
  } = {}) {
    if (!ownerDecision || ownerDecision.ok !== true) {
      return { ok: false, code: 'OWNER_DECISION_REQUIRED' };
    }
    const grant = await loadMissionGrant(dataDir, env, { bridgeWriter });
    if (!grant.ok) return grant;
    if (liveControlCenterPath()) {
      if (ownerDecision.authorityClass !== 'AUTHENTICATED_OWNER_DECISION' || !ownerDecision.ownerUserId) {
        return { ok: false, code: 'AUTHENTICATED_OWNER_DECISION_REQUIRED' };
      }
      const recorded = await liveBridgeCall('RECORD_OWNER_DECISION', {
        taskId,
        ownerDecisionId: ownerDecision.decisionId,
        ownerDecision,
        grantJti: grant.grantId,
        mailboxRequestId: requestId,
        sessionToken: isolatedOwnerSessionToken(sessionToken),
      });
      if (!recorded || recorded.ok !== true) {
        return { ok: false, code: (recorded && recorded.code) || 'OWNER_DECISION_LOG_REQUIRED', recorded };
      }
      const observed = await liveBridgeCall('OBSERVE', {});
      const task = observed && observed.projection && Array.isArray(observed.projection.tasks)
        ? observed.projection.tasks.find((row) => row.taskId === taskId)
        : null;
      return {
        ok: true,
        code: 'EXECUTION_AUTHORIZED',
        task,
        grantId: grant.grantId,
      };
    }
    return withManager(async (manager) => {
      const status = await manager.status({ taskId });
      if (!status.ok) return status;
      if (!grantCoversTask(grant, status.task)) {
        return { ok: false, code: 'GRANT_TASK_MISMATCH' };
      }
      if (status.task.mailboxRequestId && requestId && status.task.mailboxRequestId !== requestId) {
        return { ok: false, code: 'MAILBOX_TASK_CORRELATION_MISMATCH' };
      }
      if (env.TECP_S5_OFFLINE_FIXTURE !== '1') {
        if (ownerDecision.authorityClass !== 'AUTHENTICATED_OWNER_DECISION' || !ownerDecision.ownerUserId) {
          return { ok: false, code: 'AUTHENTICATED_OWNER_DECISION_REQUIRED' };
        }
        await writeJsonFile(path.join(dataDir, 'owner-authorization-intents', `${taskId}.json`), {
          kind: 'S5_OWNER_AUTHORIZATION_INTENT',
          taskId,
          decisionId: ownerDecision.decisionId,
          ownerUserId: ownerDecision.ownerUserId,
          authorityClass: ownerDecision.authorityClass,
          action: ownerDecision.action || 'AUTHORIZE',
          requestedAtMs: Number.isFinite(nowMs) ? nowMs : Date.now(),
        });
        const bridge = createGithubMailboxBridge({ env });
        const ownerSessionToken = isolatedOwnerSessionToken(sessionToken);
        let recorded = await bridge.recordOwnerDecision({
          taskId,
          ownerDecisionId: ownerDecision.decisionId,
          ownerDecision,
          grantJti: grant.grantId,
          mailboxRequestId: requestId || status.task.mailboxRequestId,
          sessionToken: ownerSessionToken,
        });
        if (isUnknownBridgeTimeout(recorded)) {
          return { ok: false, code: 'BRIDGE_TIMEOUT_UNKNOWN', note: 'bridge timeout', recorded };
        }
        if (helperActuallyAbsent(recorded)
          && env.TECP_S5_ISOLATED_TEST === '1') {
          const { handleBridgeRequest } = await import('../../tecp-s5-runtime/src/externalBridgeBroker.js');
          recorded = await handleBridgeRequest({
            peer: { uid: typeof process.getuid === 'function' ? process.getuid() : null },
            request: {
              op: 'RECORD_OWNER_DECISION',
              taskId,
              ownerDecisionId: ownerDecision.decisionId,
              ownerDecision,
              grantJti: grant.grantId,
              mailboxRequestId: requestId || status.task.mailboxRequestId,
              sessionToken: ownerSessionToken,
              requestId: randomUUID(),
            },
          });
        }
        if (!recorded || recorded.ok !== true) {
          return {
            ok: false,
            code: (recorded && recorded.code) || 'OWNER_DECISION_LOG_REQUIRED',
            recorded,
          };
        }
      }
      const bound = await manager.bindOwnerAuthorization({
        taskId,
        ownerDecision,
        executionGrant: grant,
        nowMs,
      });
      if (!bound.ok) return bound;
      await recordOwnerDecision(ownerDecision, taskId);
      let box;
      try {
        box = mailbox();
      } catch (err) {
        return { ok: false, code: err.code || 'MAILBOX_UNAVAILABLE' };
      }
      const mailboxAuth = await box.authorizeExecution({
        requestId: requestId || status.task.mailboxRequestId,
        ownerDecision,
        executionGrant: grant,
      });
      if (!mailboxAuth.ok) return mailboxAuth;
      return {
        ok: true,
        code: 'EXECUTION_AUTHORIZED',
        task: bound.task,
        request: mailboxAuth.request,
        grantId: grant.grantId,
      };
    });
  }

  async function dispatchRuntime({
    taskId,
    ownerDecision,
    holdRunning = false,
    nowMs,
    sessionToken = null,
  } = {}) {
    if (!ownerDecision || ownerDecision.ok !== true) {
      return { ok: false, code: 'OWNER_DECISION_REQUIRED' };
    }
    const grant = await loadMissionGrant(dataDir, env, { bridgeWriter });
    if (!grant.ok) return grant;
    if (liveControlCenterPath()) {
      const launched = await liveBridgeCall('DISPATCH_LAUNCH', {
        taskId,
        ownerDecision,
        ownerDecisionId: ownerDecision.decisionId,
        grantJti: grant.grantId,
        sessionToken: isolatedOwnerSessionToken(sessionToken),
      });
      if (isUnknownBridgeTimeout(launched)) {
        const observed = await liveBridgeCall('OBSERVE', {});
        const durable = observed && Array.isArray(observed.launchRecords)
          ? observed.launchRecords.find((row) => row && row.taskId === taskId)
          : null;
        const projected = observed && observed.projection && Array.isArray(observed.projection.tasks)
          ? observed.projection.tasks.find((row) => row && row.taskId === taskId)
          : null;
        const inFlightStates = ['LAUNCH_ATTEMPTED', 'PROCESS_STARTED', 'SESSION_ESTABLISHED', 'RUNNING'];
        return {
          ok: false,
          code: 'BRIDGE_TIMEOUT_UNKNOWN',
          note: 'bridge timeout',
          launch: launched,
          reconciled: true,
          durableLaunchRecord: durable || null,
          inFlight: Boolean(
            (durable && inFlightStates.includes(durable.state))
            || (projected && ['RUNNING', 'CLAIMED', 'PREPARED', 'LOCAL_UNPUBLISHED_VERIFIED'].includes(projected.status))
          ),
          intentPreserved: true,
          taskMarkedSuccessful: false,
          sessionEstablished: false,
          providerSessionSuccessful: false,
        };
      }
      if (!launched || launched.ok !== true) {
        return {
          ok: false,
          code: (launched && launched.code) || 'BRIDGE_HELPER_ABSENT',
          launch: launched,
          intentPreserved: true,
          taskMarkedSuccessful: false,
          sessionEstablished: false,
          providerSessionSuccessful: false,
        };
      }
      return {
        ok: launched.code === 'SLOT_PROCESS_STARTED' || launched.code === 'DISPATCH_PROCESS_STARTED',
        code: launched.code === 'SLOT_PROCESS_STARTED' ? 'DISPATCH_PROCESS_STARTED' : launched.code,
        launch: launched,
        controlCenterDoesNotImpersonateSlot: true,
        sessionEstablished: false,
        providerSessionSuccessful: false,
      };
    }
    const resolved = await resolveRuntime({ dataDir, env, injectedRuntime: runtime });
    if (!resolved.ok) return resolved;
    const prepared = await withManager(async (manager) => {
      const status = await manager.status({ taskId });
      if (!status.ok) return status;
      if (status.task.pendingOwnerAuthorization === true || !status.task.ownerAuthorization) {
        return { ok: false, code: 'PENDING_OWNER_AUTHORIZATION' };
      }
      if (!grantCoversTask(grant, status.task)) {
        return { ok: false, code: 'GRANT_TASK_MISMATCH' };
      }
      if (status.task.status !== 'PENDING') {
        return { ok: false, code: 'INVALID_TRANSITION', status: status.task.status };
      }
      const listed = await manager.status({});
      const active = (listed.tasks || []).filter((row) => (
        ['CLAIMED', 'PREPARED', 'RUNNING'].includes(row.status)
      ));
      if (active.length >= (grant.maxConcurrentSessions || 5)) {
        return { ok: false, code: 'CAPACITY_EXCEEDED' };
      }
      return { ok: true, task: status.task };
    });
    if (!prepared.ok) return prepared;
    await writeJsonFile(path.join(dataDir, 'dispatch-intents', `${taskId}.json`), {
      kind: 'S5_DISPATCH_INTENT',
      taskId,
      grantId: grant.grantId,
      requestedAtMs: Number.isFinite(nowMs) ? nowMs : Date.now(),
      awaitingSlotSession: resolved.runtime.kind === 'S5_COORDINATOR_RUNTIME',
      slotPeerRequired: resolved.runtime.kind === 'S5_COORDINATOR_RUNTIME',
      controlCenterDoesNotImpersonateSlot: true,
    });
    if (resolved.runtime.kind === 'S5_COORDINATOR_RUNTIME') {
      const requested = await resolved.runtime.dispatch({
        task: prepared.task,
        holdRunning,
        nowMs,
        grant,
      });
      const claimed = await withManager((manager) => manager.status({ taskId }));
      const fencingToken = claimed && claimed.ok && claimed.task && claimed.task.lease
        ? claimed.task.lease.leaseKey
        : null;
      if (fencingToken) {
        await writeJsonFile(path.join(dataDir, 'dispatch-intents', `${taskId}.json`), {
          kind: 'S5_DISPATCH_INTENT',
          taskId,
          grantId: grant.grantId,
          requestedAtMs: Number.isFinite(nowMs) ? nowMs : Date.now(),
          awaitingSlotSession: true,
          slotPeerRequired: true,
          controlCenterDoesNotImpersonateSlot: true,
          fencingToken,
        });
      }
      const coordinatorOk = requested && (
        requested.ok === true
        || requested.code === 'DISPATCH_REQUIRES_SLOT_SESSION'
        || (requested.coordinatorDispatch && requested.coordinatorDispatch.ok === true)
        || requested.code === 'DISPATCH_REQUESTED_AWAITING_SLOT_SESSION'
      );
      if (!coordinatorOk && requested && requested.ok === false
        && requested.code !== 'DISPATCH_REQUIRES_SLOT_SESSION') {
        return requested;
      }
      const bridge = createGithubMailboxBridge({ env });
      const launched = await bridge.dispatchLaunch({
        taskId,
        ownerDecisionId: prepared.task.ownerAuthorization && prepared.task.ownerAuthorization.decisionId,
        grantJti: grant.grantId,
        mailboxRequestId: prepared.task.mailboxRequestId || null,
      });
      if (isUnknownBridgeTimeout(launched)) {
        const observed = await liveBridgeCall('OBSERVE', {});
        const durable = observed && Array.isArray(observed.launchRecords)
          ? observed.launchRecords.find((row) => row && row.taskId === taskId)
          : null;
        const projected = observed && observed.projection && Array.isArray(observed.projection.tasks)
          ? observed.projection.tasks.find((row) => row && row.taskId === taskId)
          : null;
        const inFlightStates = ['LAUNCH_ATTEMPTED', 'PROCESS_STARTED', 'SESSION_ESTABLISHED', 'RUNNING'];
        return {
          ok: false,
          code: 'BRIDGE_TIMEOUT_UNKNOWN',
          note: 'bridge timeout',
          coordinatorDispatch: requested.coordinatorDispatch || requested,
          launch: launched,
          reconciled: true,
          durableLaunchRecord: durable || null,
          inFlight: Boolean(
            (durable && inFlightStates.includes(durable.state))
            || (projected && ['RUNNING', 'CLAIMED', 'PREPARED', 'LOCAL_UNPUBLISHED_VERIFIED'].includes(projected.status))
          ),
          intentPreserved: true,
          taskMarkedSuccessful: false,
          sessionEstablished: false,
          providerSessionSuccessful: false,
        };
      }
      if (!launched || launched.ok !== true) {
        return {
          ok: false,
          code: (launched && launched.code) || 'BRIDGE_HELPER_ABSENT',
          coordinatorDispatch: requested.coordinatorDispatch || requested,
          launch: launched,
          intentPreserved: true,
          taskMarkedSuccessful: false,
          sessionEstablished: false,
          providerSessionSuccessful: false,
        };
      }
      if (launched.code !== 'SLOT_PROCESS_STARTED') {
        return {
          ok: false,
          code: launched.code || 'SLOT_PROCESS_NOT_STARTED',
          coordinatorDispatch: requested.coordinatorDispatch || requested,
          launch: launched,
          intentPreserved: true,
          taskMarkedSuccessful: false,
          sessionEstablished: false,
          providerSessionSuccessful: false,
        };
      }
      return {
        ok: true,
        code: 'DISPATCH_PROCESS_STARTED',
        coordinatorDispatch: requested.coordinatorDispatch || requested,
        launch: launched,
        controlCenterDoesNotImpersonateSlot: true,
        sessionEstablished: false,
        providerSessionSuccessful: false,
      };
    }
    return withManager((manager) => resolved.runtime.dispatch({
      manager,
      task: prepared.task,
      holdRunning,
      nowMs,
      grant,
    }));
  }

  async function setTaskPriority({ taskId, priority, ownerDecision, sessionToken } = {}) {
    if (liveControlCenterPath()) {
      if (!ownerDecision || ownerDecision.ok !== true) {
        return { ok: false, code: 'OWNER_DECISION_REQUIRED' };
      }
      const grant = await loadMissionGrant(dataDir, env, { bridgeWriter });
      return liveBridgeCall('SET_PRIORITY', {
        taskId,
        priority,
        ownerDecision,
        ownerDecisionId: ownerDecision.decisionId,
        grantJti: grant.ok ? grant.grantId : null,
        sessionToken: isolatedOwnerSessionToken(sessionToken),
      });
    }
    return withManager((manager) => manager.setPriority({
      taskId,
      priority,
      actorId: 'owner-s5',
    }));
  }

  async function observe({ nowMs } = {}) {
    if (liveControlCenterPath()) {
      const observed = await liveBridgeCall('OBSERVE', {});
      if (!observed || observed.ok !== true) {
        return {
          ok: true,
          code: (observed && observed.code) || 'OBSERVATION_UNAVAILABLE',
          note: observed && observed.note || null,
          projection: projectOpsState({ tasks: [], slots: [1, 2, 3, 4, 5].map((slot) => projectRuntimeSlotState({
            slot,
            principalId: S5_SLOT_PRINCIPALS[slot - 1],
            sessionId: `s5-session-${slot}`,
            task: null,
            runtimeObserved: false,
            nowMs,
          })) }),
          runtimeAvailable: false,
          liveBridgeEstablished: false,
        };
      }
      return { ...observed, liveBridgeEstablished: true };
    }
    const resolved = await resolveRuntime({ dataDir, env, injectedRuntime: runtime });
    let projected = null;
    if (resolved.ok && resolved.runtime.kind === 'S5_COORDINATOR_RUNTIME') {
      projected = await resolved.runtime.projectSlots({ nowMs });
    }
    return withManager(async (manager) => {
      const listed = await manager.status({});
      const tasks = listed.ok ? listed.tasks : [];
      let slots;
      if (!resolved.ok) {
        slots = [1, 2, 3, 4, 5].map((slot) => projectRuntimeSlotState({
          slot,
          principalId: S5_SLOT_PRINCIPALS[slot - 1],
          sessionId: `s5-session-${slot}`,
          task: bindSlotTask(tasks, S5_SLOT_PRINCIPALS[slot - 1], null),
          runtimeObserved: false,
          nowMs,
        }));
      } else if (resolved.runtime.kind === 'S5_COORDINATOR_RUNTIME') {
        if (!projected || projected.ok !== true || !Array.isArray(projected.slots) || projected.slots.length !== 5) {
          slots = [1, 2, 3, 4, 5].map((slot) => projectRuntimeSlotState({
            slot,
            principalId: S5_SLOT_PRINCIPALS[slot - 1],
            sessionId: `s5-session-${slot}`,
            task: bindSlotTask(tasks, S5_SLOT_PRINCIPALS[slot - 1], null),
            runtimeObserved: false,
            nowMs,
          }));
        } else {
          slots = projected.slots;
        }
      } else {
        const fixtureProjected = await resolved.runtime.projectSlots({ manager, nowMs });
        slots = fixtureProjected.slots || [];
      }
      return {
        ok: true,
        code: 'OK',
        projection: projectOpsState({ tasks, slots, nowMs }),
        runtimeAvailable: resolved.ok === true && Array.isArray(slots) && slots.length === 5
          && slots.some((slot) => slot.projection !== 'UNAVAILABLE'),
        liveBridgeEstablished: false,
      };
    });
  }

  const healthRefresh = sharedHealthRefreshCoordinator(dataDir);

  async function loadTasksForHealth() {
    try {
      return await withManager(async (manager) => {
        const listed = await manager.status({});
        return listed.ok ? listed.tasks : [];
      });
    } catch {
      return [];
    }
  }

  async function resolveHealthPaths() {
    try {
      return await resolveS5RuntimePaths(env);
    } catch {
      return null;
    }
  }

  function credentialCandidates(paths) {
    if (paths && paths.isolated) {
      return {
        github: path.join(paths.controlDir, 'github-issues.token'),
        linear: path.join(paths.controlDir, 'linear-api.key'),
        cursor: path.join(paths.controlDir, 'cursor-api.key'),
      };
    }
    if (env.TECP_S5_OFFLINE_FIXTURE === '1') {
      return {
        github: path.join(dataDir, 'control', 'github-issues.token'),
        linear: path.join(dataDir, 'control', 'linear-api.key'),
        cursor: path.join(dataDir, 'control', 'cursor-api.key'),
      };
    }
    return {
      github: '/etc/titangold-s5/github-issues.token',
      linear: '/etc/titangold-s5/linear-api.key',
      cursor: '/etc/titangold-s5/cursor-api.key',
    };
  }

  async function buildConnectionHealth({
    nowMs = Date.now(),
    persist = false,
    refreshTarget = 'ALL',
    timedOut = false,
    connectionId = null,
    skipObserve = false,
    liveBridgeEstablished = null,
  } = {}) {
    const observed = skipObserve
      ? {
        ok: false,
        code: timedOut ? 'HEALTH_REFRESH_TIMEOUT' : 'OBSERVATION_UNAVAILABLE',
        projection: projectOpsState({
          tasks: [],
          slots: [1, 2, 3, 4, 5].map((slot) => projectRuntimeSlotState({
            slot,
            principalId: S5_SLOT_PRINCIPALS[slot - 1],
            sessionId: `s5-session-${slot}`,
            task: null,
            runtimeObserved: false,
            nowMs,
          })),
        }),
        runtimeAvailable: false,
        liveBridgeEstablished: false,
      }
      : await observe({ nowMs });
    const livePath = liveControlCenterPath();
    const liveObservationOk = livePath
      ? observed && observed.liveBridgeEstablished === true
      : observed && observed.ok === true && observed.code !== 'OBSERVATION_UNAVAILABLE';
    const tasks = livePath
      ? ((observed && observed.projection && observed.projection.tasks) || [])
      : await loadTasksForHealth();
    const comms = collectTaskCommunicationEvidence(tasks);
    const paths = await resolveHealthPaths();
    const creds = credentialCandidates(paths);
    const runtimeInstalled = detectRuntimeInstalled({ paths, env });
    const observedCreds = observed && observed.credentialPresence ? observed.credentialPresence : null;
    const observedSockets = observed && observed.socketPresence ? observed.socketPresence : null;
    const observedProbe = observed && observed.probeEvidence ? observed.probeEvidence : null;
    const localProbe = livePath ? null : readProbeEvidence(dataDir);
    const probe = observedProbe || localProbe || {};
    const lastGithubCommunicationAtMs = [comms.lastGithubCommunicationAtMs, probe.githubAtMs]
      .filter((value) => Number.isFinite(value))
      .reduce((max, value) => (max == null || value > max ? value : max), null);
    const lastLinearCommunicationAtMs = [comms.lastLinearCommunicationAtMs, probe.linearAtMs]
      .filter((value) => Number.isFinite(value))
      .reduce((max, value) => (max == null || value > max ? value : max), null);
    const bridgeTimedOut = observed && (observed.note === 'bridge timeout' || observed.code === 'HEALTH_REFRESH_TIMEOUT');
    const observedHistory = livePath
      ? historyByIdFromRecords(observed && observed.connectionHealth && observed.connectionHealth.records)
      : readConnectionHistory(dataDir);
    const snapshot = {
      nowMs,
      lastCheckAtMs: nowMs,
      refreshTarget,
      timedOut: timedOut === true || bridgeTimedOut === true,
      configured: true,
      observationOk: liveObservationOk === true,
      observationCode: liveObservationOk === true ? 'OK' : ((observed && observed.code) || 'OBSERVATION_UNAVAILABLE'),
      liveBridgeEstablished: liveBridgeEstablished === true
        || (observed && observed.liveBridgeEstablished === true),
      runtimeAvailable: observed && observed.runtimeAvailable === true,
      mailboxAllowlistConfigured: String(env.TECP_MAILBOX_ALLOWLISTED_AUTHORS || '').trim().length > 0,
      ...comms,
      lastGithubCommunicationAtMs,
      lastLinearCommunicationAtMs,
      githubCredentialPresent: observedCreds
        ? observedCreds.github === true
        : filePresence(creds.github).present,
      linearCredentialPresent: observedCreds
        ? observedCreds.linear === true
        : filePresence(creds.linear).present,
      cursorCredentialPresent: observedCreds
        ? observedCreds.cursor === true
        : filePresence(creds.cursor).present,
      githubConfigured: Boolean(lastGithubCommunicationAtMs) || (observedCreds ? observedCreds.github === true : filePresence(creds.github).present),
      linearConfigured: Boolean(lastLinearCommunicationAtMs) || (observedCreds ? observedCreds.linear === true : filePresence(creds.linear).present),
      bridgeSocketPresent: observedSockets
        ? observedSockets.bridge === true
        : socketPresence(
          (paths && paths.bridgeSocketPath) || env.TECP_S5_BRIDGE_SOCKET || '',
        ).present,
      brokerSocketPresent: observedSockets
        ? observedSockets.broker === true
        : socketPresence(
          (paths && paths.socketPath) || env.TECP_S5_SOCKET || '',
        ).present,
      runtimeInstalled,
      slots: (observed && observed.projection && observed.projection.slots) || [],
      historyById: observedHistory,
    };
    const derived = deriveConnectionHealth(snapshot);
    if (persist && !livePath) {
      appendConnectionHistory(dataDir, derived);
      const historyById = readConnectionHistory(dataDir);
      derived.records = derived.records.map((item) => ({
        ...item,
        history: historyById[item.id] || item.history || [],
      }));
    } else if (persist && livePath) {
      derived.records = derived.records.map((item) => ({
        ...item,
        history: observedHistory[item.id] || item.history || [],
      }));
    }
    return {
      ok: true,
      configured: true,
      liveBridgeEstablished: snapshot.liveBridgeEstablished,
      runtimeAvailable: snapshot.runtimeAvailable,
      runtimeInstalled: snapshot.runtimeInstalled === true,
      health: filterHealthRecords(derived, connectionId),
      refreshReadOnly: true,
    };
  }

  async function observeConnectionHealth({ nowMs, connectionId, liveBridgeEstablished } = {}) {
    return buildConnectionHealth({
      nowMs,
      persist: false,
      connectionId,
      refreshTarget: connectionId || 'ALL',
      liveBridgeEstablished,
    });
  }

  async function refreshConnectionHealth({ nowMs, connectionId, liveBridgeEstablished } = {}) {
    const key = connectionId || 'ALL';
    try {
      return await healthRefresh.run(key, () => buildConnectionHealth({
        nowMs,
        persist: true,
        connectionId,
        refreshTarget: key,
        liveBridgeEstablished,
      }));
    } catch (err) {
      if (!err || err.code !== 'HEALTH_REFRESH_TIMEOUT') {
        throw err;
      }
      return buildConnectionHealth({
        nowMs: nowMs || Date.now(),
        persist: true,
        connectionId,
        refreshTarget: key,
        timedOut: true,
        skipObserve: true,
        liveBridgeEstablished: false,
      });
    }
  }

  async function reconnectConnection({
    connectionId,
    ownerDecision = null,
    nowMs,
  } = {}) {
    const health = await observeConnectionHealth({ nowMs, connectionId });
    const record = health.health && Array.isArray(health.health.records)
      ? health.health.records.find((item) => item.id === connectionId)
      : null;
    const evaluated = evaluateReconnect({
      connectionId,
      ownerAuthorized: Boolean(ownerDecision && ownerDecision.ok === true),
      runtimeInstalled: health.runtimeInstalled === true,
      credentialPresent: record
        ? record.state !== 'NOT_CONFIGURED'
        : false,
    });
    let outcome = evaluated;
    if (evaluated.probeRequired === true) {
      const probed = await probeIntegrationReconnect(connectionId, nowMs);
      outcome = probed.ok === true
        ? {
          ok: true,
          code: probed.code || 'ROOT_BRIDGE_REPROBE_OK',
          reconnectPerformed: true,
          readOnlyProbe: true,
          mutatedExternal: false,
          spent: false,
          diagnostic: 'Root-bridge read-only re-probe completed. GitHub and Linear were not mutated.',
        }
        : {
          ok: false,
          code: probed.code || 'ROOT_BRIDGE_REPROBE_FAILED',
          reconnectPerformed: false,
          readOnlyProbe: true,
          mutatedExternal: false,
          spent: false,
          diagnostic: probed.diagnostic || 'GitHub or Linear re-probe did not succeed. Reconnect is not reported as successful.',
        };
    }
    await refreshConnectionHealth({ nowMs, connectionId });
    const refreshed = await observeConnectionHealth({ nowMs });
    return {
      ...outcome,
      health: refreshed.health,
      refreshReadOnly: true,
    };
  }

  async function probeIntegrationReconnect(connectionId, nowMs = Date.now()) {
    if (connectionId !== 'github' && connectionId !== 'linear') {
      return { ok: false, code: 'HEALTH_REPROBE_UNSUPPORTED' };
    }
    if (liveControlCenterPath()) {
      const probed = await liveBridgeRequest('HEALTH_REPROBE', { connectionId });
      if (!probed || probed.ok !== true) {
        return {
          ok: false,
          code: (probed && probed.code) || 'ROOT_BRIDGE_REPROBE_FAILED',
          diagnostic: (probed && probed.diagnostic) || 'Root-bridge GitHub or Linear re-probe failed or was unavailable.',
        };
      }
      return probed;
    }
    if (env.TECP_S5_OFFLINE_FIXTURE === '1') {
      const paths = await resolveHealthPaths();
      const creds = credentialCandidates(paths);
      const present = filePresence(connectionId === 'github' ? creds.github : creds.linear).present === true;
      if (!present) {
        return {
          ok: false,
          code: connectionId === 'github' ? 'GITHUB_CREDENTIAL_CUSTODY_ABSENT' : 'LINEAR_CREDENTIAL_CUSTODY_ABSENT',
        };
      }
      const written = writeProbeEvidence(dataDir, connectionId, nowMs || Date.now());
      if (!written.ok) return written;
      return {
        ok: true,
        code: 'FIXTURE_REPROBE_OK',
        connectionId,
        probedAtMs: written.atMs,
        mutatedExternal: false,
        networkProbe: false,
      };
    }
    return {
      ok: false,
      code: 'ROOT_BRIDGE_REPROBE_UNAVAILABLE',
      diagnostic: 'GitHub and Linear reconnect require the root bridge. Stored timestamps are not a re-probe.',
    };
  }

  async function recordOwnerResultOnBridge({ taskId, ownerDecision, authorizeDecisionId, sessionToken }) {
    if (env.TECP_S5_OFFLINE_FIXTURE === '1') return { ok: true, code: 'OFFLINE_FIXTURE_NO_LIVE_RESULT_LOG' };
    if (!ownerDecision || ownerDecision.authorityClass !== 'AUTHENTICATED_OWNER_DECISION' || !ownerDecision.ownerUserId) {
      return { ok: false, code: 'AUTHENTICATED_OWNER_DECISION_REQUIRED' };
    }
    const grant = await loadMissionGrant(dataDir, env, { bridgeWriter });
    if (!grant.ok) return grant;
    await writeJsonFile(path.join(dataDir, 'owner-result-intents', `${taskId}.json`), {
      kind: 'S5_OWNER_RESULT_INTENT',
      taskId,
      decisionId: ownerDecision.decisionId,
      ownerUserId: ownerDecision.ownerUserId,
      authorityClass: ownerDecision.authorityClass,
      action: ownerDecision.action || 'ACCEPT',
      authorizeDecisionId: authorizeDecisionId || null,
      requestedAtMs: Date.now(),
    });
    const ownerSessionToken = isolatedOwnerSessionToken(sessionToken);
    let recorded = null;
    if (bridgeWriter === true) {
      const { handleBridgeRequest } = await import('../../tecp-s5-runtime/src/externalBridgeBroker.js');
      recorded = await handleBridgeRequest({
        peer: { uid: typeof process.getuid === 'function' ? process.getuid() : 0 },
        request: {
          op: 'RECORD_OWNER_RESULT',
          taskId,
          ownerDecisionId: ownerDecision.decisionId,
          authorizeDecisionId,
          ownerDecision,
          grantJti: grant.grantId,
          sessionToken: ownerSessionToken,
          requestId: randomUUID(),
        },
      });
    } else {
      const bridge = createGithubMailboxBridge({ env });
      recorded = await bridge.recordOwnerResult({
        taskId,
        ownerDecisionId: ownerDecision.decisionId,
        authorizeDecisionId,
        ownerDecision,
        grantJti: grant.grantId,
        sessionToken: ownerSessionToken,
      });
      if (isUnknownBridgeTimeout(recorded)) {
        return { ok: false, code: 'BRIDGE_TIMEOUT_UNKNOWN', note: 'bridge timeout', recorded };
      }
      if (helperActuallyAbsent(recorded)
        && env.TECP_S5_ISOLATED_TEST === '1') {
        const { handleBridgeRequest } = await import('../../tecp-s5-runtime/src/externalBridgeBroker.js');
        recorded = await handleBridgeRequest({
          peer: { uid: typeof process.getuid === 'function' ? process.getuid() : null },
          request: {
            op: 'RECORD_OWNER_RESULT',
            taskId,
            ownerDecisionId: ownerDecision.decisionId,
            authorizeDecisionId,
            ownerDecision,
            grantJti: grant.grantId,
            sessionToken: ownerSessionToken,
            requestId: randomUUID(),
          },
        });
      }
    }
    if (!recorded || recorded.ok !== true) {
      return { ok: false, code: (recorded && recorded.code) || 'OWNER_RESULT_LOG_REQUIRED', recorded };
    }
    return recorded;
  }

  async function acceptOwnerResult({ taskId, ownerDecision, acknowledgement, sessionToken, nowMs } = {}) {
    if (!ownerDecision || ownerDecision.ok !== true) {
      return { ok: false, code: 'OWNER_DECISION_REQUIRED' };
    }
    if (liveControlCenterPath()) {
      return liveBridgeCall('ACCEPT_RESULT', {
        taskId,
        ownerDecision: { ...ownerDecision, action: ownerDecision.action || 'ACCEPT' },
        ownerDecisionId: ownerDecision.decisionId,
        sessionToken: isolatedOwnerSessionToken(sessionToken),
        acknowledgement,
      });
    }
    const status = await withManager((manager) => manager.status({ taskId }));
    if (!status.ok) return status;
    const recorded = await recordOwnerResultOnBridge({
      taskId,
      ownerDecision: { ...ownerDecision, action: ownerDecision.action || 'ACCEPT' },
      authorizeDecisionId: status.task.ownerAuthorization && status.task.ownerAuthorization.decisionId,
      sessionToken,
    });
    if (!recorded.ok) return recorded;
    return withManager((manager) => manager.acceptLocalUnpublishedVerified({
      taskId,
      actorId: 'owner-s5',
      ownerDecision,
      acknowledgement,
      nowMs,
    }));
  }

  async function rejectOwnerResult({ taskId, ownerDecision, reason, sessionToken, nowMs } = {}) {
    if (!ownerDecision || ownerDecision.ok !== true) {
      return { ok: false, code: 'OWNER_DECISION_REQUIRED' };
    }
    if (liveControlCenterPath()) {
      return liveBridgeCall('REJECT_RESULT', {
        taskId,
        ownerDecision: { ...ownerDecision, action: 'REJECT' },
        ownerDecisionId: ownerDecision.decisionId,
        sessionToken: isolatedOwnerSessionToken(sessionToken),
        reason,
      });
    }
    const status = await withManager((manager) => manager.status({ taskId }));
    if (!status.ok) return status;
    const recorded = await recordOwnerResultOnBridge({
      taskId,
      ownerDecision: { ...ownerDecision, action: 'REJECT' },
      authorizeDecisionId: status.task.ownerAuthorization && status.task.ownerAuthorization.decisionId,
      sessionToken,
    });
    if (!recorded.ok) return recorded;
    return withManager((manager) => manager.rejectLocalUnpublishedVerified({
      taskId,
      actorId: 'owner-s5',
      ownerDecision,
      reason,
      nowMs,
    }));
  }

  async function deliverMailboxResult({
    requestId,
    taskId,
    deliveryId,
    ownerDecision = null,
    sessionToken = null,
  } = {}) {
    if (liveControlCenterPath()) {
      if (!ownerDecision || ownerDecision.ok !== true) {
        return { ok: false, code: 'OWNER_DECISION_REQUIRED' };
      }
      const observed = await liveBridgeCall('OBSERVE', {});
      const task = observed && observed.projection && Array.isArray(observed.projection.tasks)
        ? observed.projection.tasks.find((row) => row.taskId === taskId)
        : null;
      if (!task) return { ok: false, code: (observed && observed.code) || 'TASK_REQUIRED' };
      if (task.status === 'LOCAL_UNPUBLISHED_VERIFIED' || task.status === 'PENDING' || task.status === 'RUNNING') {
        return { ok: false, code: 'OWNER_DECISION_REQUIRED_BEFORE_COMPLETION_DELIVERY', status: task.status };
      }
      return liveBridgeCall('DELIVER_RESULT', {
        taskId,
        mailboxRequestId: requestId || null,
        ownerDecision,
        ownerDecisionId: ownerDecision.decisionId,
        githubIssueId: task.githubCorrelation && task.githubCorrelation.externalId,
        sessionToken: isolatedOwnerSessionToken(sessionToken),
        result: {
          taskId,
          status: task.status,
          completed: task.status === 'OWNER_ACCEPTED',
          failed: task.status === 'OWNER_REJECTED',
        },
      });
    }
    return withManager(async (manager) => {
      const status = await manager.status({ taskId });
      if (!status.ok) return status;
      const task = status.task;
      if (task.status === 'PENDING' || task.status === 'RUNNING' || task.status === 'CLAIMED'
        || task.status === 'PREPARED') {
        return { ok: false, code: 'PENDING_TASK_NOT_REPRESENTABLE_AS_COMPLETED', status: task.status };
      }
      if (task.mailboxRequestId && requestId && task.mailboxRequestId !== requestId) {
        return { ok: false, code: 'MAILBOX_TASK_CORRELATION_MISMATCH' };
      }
      const completed = task.status === 'OWNER_ACCEPTED';
      const rejected = task.status === 'OWNER_REJECTED';
      if (!completed && !rejected && task.status !== 'LOCAL_UNPUBLISHED_VERIFIED') {
        if (task.status === 'FAILED' || task.status === 'UNCERTAIN_RUNNING'
          || task.status === 'RECOVERY_REQUIRED') {
          return {
            ok: false,
            code: 'OWNER_DECISION_REQUIRED_BEFORE_COMPLETION_DELIVERY',
            status: task.status,
          };
        }
        return { ok: false, code: 'RESULT_NOT_READY', status: task.status };
      }
      if (task.status === 'LOCAL_UNPUBLISHED_VERIFIED') {
        return {
          ok: false,
          code: 'OWNER_DECISION_REQUIRED_BEFORE_COMPLETION_DELIVERY',
          status: task.status,
        };
      }
      const payload = {
        requestId: requestId || task.mailboxRequestId,
        taskId: task.taskId,
        status: task.status,
        completed,
        failed: rejected,
        summary: completed
          ? 'Owner accepted verified local unpublished evidence'
          : 'Owner rejected the task',
        githubCorrelation: task.githubCorrelation,
        linearCorrelation: task.linearCorrelation,
        evidencePresent: Boolean(task.localUnpublished || task.evidence),
        confidentialEvidencePublished: false,
      };
      let box;
      try {
        box = mailbox();
      } catch (err) {
        return { ok: false, code: err.code || 'MAILBOX_UNAVAILABLE' };
      }
      let publication = null;
      if (env.TECP_S5_OFFLINE_FIXTURE !== '1') {
        const receipt = await box.load(requestId || task.mailboxRequestId);
        const bridge = createGithubMailboxBridge({ env });
        publication = await bridge.publishResult({
          taskId: task.taskId,
          mailboxRequestId: requestId || task.mailboxRequestId,
          ownerDecisionId: task.ownerAuthorization && task.ownerAuthorization.decisionId,
          grantJti: task.executionGrantId || null,
          githubIssueId: receipt && receipt.githubIssueId,
          result: payload,
        });
        if (!publication || publication.ok !== true) {
          return {
            ok: false,
            code: (publication && publication.code) || 'BRIDGE_HELPER_ABSENT',
            publication,
          };
        }
        payload.githubPublication = {
          commentId: publication.commentId || null,
          originatingIssueId: receipt && receipt.githubIssueId,
        };
      }
      const delivered = await box.deliverResult({
        requestId: requestId || task.mailboxRequestId,
        result: payload,
        deliveryId: deliveryId || `delivery:${task.taskId}`,
      });
      if (delivered.ok) {
        await manager.bindMailboxDelivery({
          taskId: task.taskId,
          delivery: {
            deliveryId: delivered.request.deliveryId,
            status: delivered.request.status,
            code: delivered.code,
          },
        });
      }
      return delivered;
    });
  }

  async function controlledStop({ taskId, ownerDecision, nowMs, sessionToken = null } = {}) {
    if (!ownerDecision || ownerDecision.ok !== true) {
      return { ok: false, code: 'OWNER_DECISION_REQUIRED' };
    }
    if (liveControlCenterPath()) {
      return liveBridgeCall('CONTROLLED_STOP', {
        taskId,
        ownerDecision,
        ownerDecisionId: ownerDecision.decisionId,
        sessionToken: isolatedOwnerSessionToken(sessionToken),
      });
    }
    const resolved = await resolveRuntime({ dataDir, env, injectedRuntime: runtime });
    if (!resolved.ok) return resolved;
    if (resolved.runtime.kind === 'S5_COORDINATOR_RUNTIME') {
      return resolved.runtime.controlledStop({ taskId, nowMs });
    }
    return withManager((manager) => resolved.runtime.controlledStop({ manager, taskId, nowMs }));
  }

  async function recoverTask({ taskId, ownerDecision, reason, nowMs, sessionToken = null } = {}) {
    if (!ownerDecision || ownerDecision.ok !== true) {
      return { ok: false, code: 'OWNER_DECISION_REQUIRED' };
    }
    if (liveControlCenterPath()) {
      return liveBridgeCall('RECOVER_TASK', {
        taskId,
        ownerDecision,
        ownerDecisionId: ownerDecision.decisionId,
        sessionToken: isolatedOwnerSessionToken(sessionToken),
        reason: reason || 'OWNER_AUTHORIZED_RECOVERY',
      });
    }
    const resolved = await resolveRuntime({ dataDir, env, injectedRuntime: runtime });
    if (!resolved.ok) return resolved;
    if (resolved.runtime.kind === 'S5_COORDINATOR_RUNTIME') {
      return resolved.runtime.recover({
        taskId,
        reason: reason || 'OWNER_AUTHORIZED_RECOVERY',
        nowMs,
      });
    }
    return withManager((manager) => resolved.runtime.recover({
      manager,
      taskId,
      reason: reason || 'OWNER_AUTHORIZED_RECOVERY',
      nowMs,
    }));
  }

  return {
    ingestMailboxRequest,
    pollMailbox,
    setTaskPriority,
    correlateExternalIssues,
    authorizeOwnerExecution,
    dispatchRuntime,
    observe,
    observeConnectionHealth,
    refreshConnectionHealth,
    reconnectConnection,
    acceptOwnerResult,
    rejectOwnerResult,
    deliverMailboxResult,
    controlledStop,
    recoverTask: async (args) => {
      const archived = await archiveBeforeCleanup(
        args && args.taskId,
        args && args.ownerDecision,
        args && args.sessionToken,
      );
      if (!archived.ok && env.TECP_S5_OFFLINE_FIXTURE !== '1') {
        return archived;
      }
      return recoverTask(args);
    },
    archiveEvidence: async ({ taskId, ownerDecision, sessionToken } = {}) => (
      archiveBeforeCleanup(taskId, ownerDecision, sessionToken)
    ),
    rejectSameUidCliAsOwnerIdentity,
  };
}

export {
  TASK_STATUSES,
  GOVERNANCE_REVISION,
  normalizeAllowlistPath,
  openFileQueueStore,
  RECONCILIATION_DECISIONS,
  GOVERNANCE_ONLY_RULE02_PATH,
};
