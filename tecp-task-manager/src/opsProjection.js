/**
 * Truthful operational projection for Control Center and S5 runtime slots.
 * Success is never inferred from expired heartbeat or process disappearance.
 */

export const SLOT_PROJECTION_STATES = Object.freeze({
  IDLE: 'IDLE',
  HISTORICAL_STARTED: 'HISTORICAL_STARTED',
  ACTIVE_VERIFIED: 'ACTIVE_VERIFIED',
  STOPPED: 'STOPPED',
  FAILED: 'FAILED',
  UNCERTAIN: 'UNCERTAIN',
  COMPLETED: 'COMPLETED',
  UNAVAILABLE: 'UNAVAILABLE',
  UNKNOWN: 'UNKNOWN',
  STALE: 'STALE',
});

export function projectRuntimeSlotState({
  slot,
  principalId,
  sessionId,
  task,
  heartbeat,
  nowMs = Date.now(),
  resources = null,
  processAlive = null,
  runtimeObserved = null,
} = {}) {
  const base = {
    slot: slot ?? null,
    principalId: principalId || null,
    sessionId: sessionId || null,
    taskId: task ? task.taskId : null,
    taskStatus: task ? task.status : null,
    lastActivityAtMs: task ? (task.lastActivityAtMs || task.updatedAtMs) : (heartbeat && heartbeat.atMs) || null,
    durationMs: task && Number.isFinite(task.createdAtMs) ? Math.max(0, nowMs - task.createdAtMs) : null,
    stopReason: task ? (task.stopReason || (task.recovery && task.recovery.reason) || null) : null,
    githubCorrelation: task ? task.githubCorrelation || null : null,
    linearCorrelation: task ? task.linearCorrelation || null : null,
    resources: resources || { measurable: false, source: 'UNAVAILABLE' },
    inferredSuccessFromHeartbeatExpiry: false,
    inferredSuccessFromProcessDisappearance: false,
    slotAvailability: null,
    providerSessionState: 'NOT_ACTIVE',
    connectionHealthDistinct: true,
  };

  if (runtimeObserved === false) {
    return {
      ...base,
      projection: SLOT_PROJECTION_STATES.UNAVAILABLE,
      slotAvailability: SLOT_PROJECTION_STATES.UNAVAILABLE,
      providerSessionState: 'NOT_ACTIVE',
      note: 'Runtime information is absent; idle or successful state is not synthesized',
    };
  }
  if (!task) {
    if (heartbeat && Number.isFinite(heartbeat.expiresAtMs) && heartbeat.expiresAtMs <= nowMs) {
      return {
        ...base,
        projection: SLOT_PROJECTION_STATES.STALE,
        slotAvailability: SLOT_PROJECTION_STATES.STALE,
        providerSessionState: 'NOT_ACTIVE',
        note: 'Stale heartbeat without a bound task is historical, not idle success',
      };
    }
    if (runtimeObserved !== true && !heartbeat) {
      return {
        ...base,
        projection: SLOT_PROJECTION_STATES.UNAVAILABLE,
        slotAvailability: SLOT_PROJECTION_STATES.UNAVAILABLE,
        providerSessionState: 'NOT_ACTIVE',
        note: 'No runtime observation is available for this slot',
      };
    }
    return {
      ...base,
      projection: SLOT_PROJECTION_STATES.IDLE,
      slotAvailability: SLOT_PROJECTION_STATES.IDLE,
      providerSessionState: 'NOT_ACTIVE',
      idleIsNotProviderConnection: true,
    };
  }
  if (task.status === 'FAILED' || task.status === 'OWNER_REJECTED') {
    return {
      ...base,
      projection: SLOT_PROJECTION_STATES.FAILED,
      slotAvailability: SLOT_PROJECTION_STATES.FAILED,
      providerSessionState: 'NOT_ACTIVE',
    };
  }
  if (task.status === 'OWNER_ACCEPTED' || task.status === 'LOCAL_UNPUBLISHED_VERIFIED') {
    return {
      ...base,
      projection: SLOT_PROJECTION_STATES.COMPLETED,
      slotAvailability: SLOT_PROJECTION_STATES.COMPLETED,
      providerSessionState: 'NOT_ACTIVE',
    };
  }
  if (task.status === 'RECOVERY_REQUIRED' && task.recovery && /STOP/.test(String(task.recovery.reason || ''))) {
    return {
      ...base,
      projection: SLOT_PROJECTION_STATES.STOPPED,
      slotAvailability: SLOT_PROJECTION_STATES.STOPPED,
      providerSessionState: 'NOT_ACTIVE',
    };
  }
  if (task.status === 'UNCERTAIN_RUNNING' || task.status === 'RECOVERY_REQUIRED') {
    return {
      ...base,
      projection: SLOT_PROJECTION_STATES.UNCERTAIN,
      slotAvailability: SLOT_PROJECTION_STATES.UNCERTAIN,
      providerSessionState: 'UNKNOWN',
    };
  }

  const heartbeatFresh = heartbeat
    && Number.isFinite(heartbeat.expiresAtMs)
    && heartbeat.expiresAtMs > nowMs
    && heartbeat.taskId === task.taskId;
  const leaseActive = task.lease && task.lease.status === 'ACTIVE'
    && Number.isFinite(task.lease.expiresAtMs)
    && task.lease.expiresAtMs > nowMs;

  if (task.status === 'RUNNING' && heartbeatFresh && leaseActive && processAlive !== false) {
    return {
      ...base,
      projection: SLOT_PROJECTION_STATES.ACTIVE_VERIFIED,
      slotAvailability: SLOT_PROJECTION_STATES.ACTIVE_VERIFIED,
      providerSessionState: 'ACTIVE_VERIFIED',
    };
  }
  if (task.status === 'RUNNING' || task.status === 'PREPARED' || task.status === 'CLAIMED') {
    if (!heartbeatFresh || processAlive === false) {
      return {
        ...base,
        projection: SLOT_PROJECTION_STATES.UNCERTAIN,
        slotAvailability: SLOT_PROJECTION_STATES.UNCERTAIN,
        providerSessionState: 'UNKNOWN',
        note: 'Expired heartbeat or missing process is not treated as success or continued activity',
      };
    }
    return {
      ...base,
      projection: SLOT_PROJECTION_STATES.HISTORICAL_STARTED,
      slotAvailability: SLOT_PROJECTION_STATES.HISTORICAL_STARTED,
      providerSessionState: 'UNKNOWN',
    };
  }
  return {
    ...base,
    projection: SLOT_PROJECTION_STATES.HISTORICAL_STARTED,
    slotAvailability: SLOT_PROJECTION_STATES.HISTORICAL_STARTED,
    providerSessionState: 'UNKNOWN',
  };
}

function sanitizePublic(value) {
  if (value == null) return null;
  if (typeof value === 'string') {
    return /token|api[_-]?key|private[_-]?key|authorization|bearer|ghp_|lin_api_/i.test(value)
      ? 'SANITIZED'
      : value;
  }
  return value;
}

function projectTaskEvidence(task) {
  const evidence = task.evidence && typeof task.evidence === 'object' ? task.evidence : null;
  const verification = task.verification && typeof task.verification === 'object' ? task.verification : null;
  return {
    present: Boolean(evidence),
    evidenceId: evidence ? sanitizePublic(evidence.evidenceId || null) : null,
    kind: evidence ? sanitizePublic(evidence.kind || null) : null,
    changedFiles: evidence && Array.isArray(evidence.changedFiles) ? evidence.changedFiles.slice(0, 20) : [],
    verificationResult: verification ? sanitizePublic(verification.decision || verification.result || verification.code || null) : null,
    independentlyVerified: Boolean(
      verification && String(verification.decision || verification.result || '').toUpperCase() === 'PASS',
    ),
  };
}

function projectLifecycle(task) {
  const trail = Array.isArray(task.auditTrail) ? task.auditTrail : [];
  return trail.slice(-12).map((event) => ({
    atMs: event && (event.atMs || event.timestampMs) || null,
    action: event && (event.action || event.eventType || event.type || event.code) || 'UNKNOWN',
    actorId: event && event.actorId || null,
    note: event && sanitizePublic(event.note || event.reason || null),
  }));
}

export const S6_ACCEPTANCE_REQUIREMENTS = Object.freeze([
  'AUTOMATIC_RESULT_DISCOVERY',
  'AUTHORIZED_CHATGPT_OR_APPROVED_REASONING_RUNTIME_ACTIVATION',
  'DURABLE_PROCESSING_CHECKPOINTS',
  'DEDUPLICATION_AND_RECOVERY',
  'AUTOMATIC_REVIEW_AND_FOLLOW_UP_INSTRUCTION_DELIVERY',
  'SERVER_SIDE_EXECUTION_WITHOUT_OWNER_PERSONAL_COMPUTER',
  'NO_MANUAL_CHATGPT_TO_CURSOR_COPY_PASTE',
  'NO_UNAPPROVED_PAID_SERVICE_OR_SPENDING',
]);

function blockedDependencyReason(task, tasks) {
  const deps = Array.isArray(task && task.dependsOnTaskIds) ? task.dependsOnTaskIds : [];
  if (!deps.length) return null;
  const byId = new Map(tasks.map((item) => [item.taskId, item]));
  const blocking = deps.filter((depId) => {
    const prerequisite = byId.get(depId);
    return !prerequisite || prerequisite.status !== 'OWNER_ACCEPTED';
  });
  if (!blocking.length) return null;
  return `Blocked until dependencies complete: ${blocking.join(', ')}`;
}

export function projectOpsState({ tasks = [], slots = [], nowMs = Date.now() } = {}) {
  const queue = tasks
    .filter((task) => task.status === 'PENDING')
    .sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0)
      || a.createdAtMs - b.createdAtMs);
  return {
    generatedAtMs: nowMs,
    queue: queue.map((task) => ({
      taskId: task.taskId,
      priority: task.priority || 0,
      dependsOnTaskIds: task.dependsOnTaskIds || [],
      goal: task.goal,
      blockedReason: blockedDependencyReason(task, tasks),
    })),
    tasks: tasks.map((task) => ({
      taskId: task.taskId,
      status: task.status,
      priority: task.priority || 0,
      dependsOnTaskIds: task.dependsOnTaskIds || [],
      blockedReason: blockedDependencyReason(task, tasks),
      actorId: task.actorId,
      attempt: Number.isInteger(task.attempt) ? task.attempt : null,
      createdAtMs: Number.isFinite(task.createdAtMs) ? task.createdAtMs : null,
      lastActivityAtMs: task.lastActivityAtMs || task.updatedAtMs,
      durationMs: Number.isFinite(task.createdAtMs) ? Math.max(0, nowMs - task.createdAtMs) : null,
      stopReason: task.stopReason || (task.recovery && task.recovery.reason) || null,
      githubCorrelation: task.githubCorrelation || null,
      linearCorrelation: task.linearCorrelation || null,
      mailboxRequestId: task.mailboxRequestId || null,
      pendingOwnerAuthorization: task.pendingOwnerAuthorization === true,
      ownerAuthorization: task.ownerAuthorization
        ? { decisionId: task.ownerAuthorization.decisionId || null, atMs: task.ownerAuthorization.atMs || null }
        : null,
      ownerReview: task.ownerReview
        ? { decision: task.ownerReview.decision || task.ownerReview.action || null, atMs: task.ownerReview.atMs || null }
        : null,
      recovery: task.recovery
        ? { reason: sanitizePublic(task.recovery.reason || null), atMs: task.recovery.atMs || null }
        : null,
      mailboxDelivery: task.mailboxDelivery
        ? {
          status: task.mailboxDelivery.status || (task.mailboxDelivery.deliveredAtMs ? 'DELIVERED' : 'UNKNOWN'),
          deliveredAtMs: task.mailboxDelivery.deliveredAtMs || task.mailboxDelivery.atMs || null,
        }
        : { status: 'NOT_DELIVERED', deliveredAtMs: null },
      evidence: projectTaskEvidence(task),
      lifecycle: projectLifecycle(task),
      archiveStatus: task.localUnpublished ? 'LOCAL_UNPUBLISHED' : (task.evidence ? 'EVIDENCE_PRESENT' : 'NONE'),
    })),
    slots: slots.map((slot) => ({
      ...slot,
      slotAvailability: slot.slotAvailability || slot.projection || 'UNKNOWN',
      providerSessionState: slot.providerSessionState
        || (slot.projection === 'ACTIVE_VERIFIED' ? 'ACTIVE_VERIFIED' : 'NOT_ACTIVE'),
    })),
    executionMonitor: tasks.map((task) => ({
      taskId: task.taskId,
      status: task.status,
      attempt: Number.isInteger(task.attempt) ? task.attempt : null,
      actorId: task.actorId || null,
      slot: (slots.find((slot) => slot && slot.taskId === task.taskId) || {}).slot || null,
      providerSessionState: ((slots.find((slot) => slot && slot.taskId === task.taskId) || {}).providerSessionState)
        || 'NOT_ACTIVE',
      lastActivityAtMs: task.lastActivityAtMs || task.updatedAtMs || null,
      durationMs: Number.isFinite(task.createdAtMs) ? Math.max(0, nowMs - task.createdAtMs) : null,
      stopReason: task.stopReason || (task.recovery && task.recovery.reason) || null,
      recoveryRequired: task.status === 'RECOVERY_REQUIRED' || task.status === 'UNCERTAIN_RUNNING',
      simulatedProgress: false,
      lifecycle: projectLifecycle(task),
    })),
    ownerApprovals: tasks
      .filter((task) => task.pendingOwnerAuthorization === true
        || task.status === 'LOCAL_UNPUBLISHED_VERIFIED'
        || task.status === 'PENDING')
      .map((task) => ({
        taskId: task.taskId,
        status: task.status,
        pendingOwnerAuthorization: task.pendingOwnerAuthorization === true,
        awaitingResultDecision: task.status === 'LOCAL_UNPUBLISHED_VERIFIED',
        mailboxRequestId: task.mailboxRequestId || null,
        evidencePresent: Boolean(task.evidence),
        ownerAuthorization: task.ownerAuthorization
          ? { decisionId: task.ownerAuthorization.decisionId || null, atMs: task.ownerAuthorization.atMs || null }
          : null,
        ownerReview: task.ownerReview
          ? { decision: task.ownerReview.decision || task.ownerReview.action || null, atMs: task.ownerReview.atMs || null }
          : null,
        blockedReason: blockedDependencyReason(task, tasks),
      })),
    reports: tasks.map((task) => ({
      taskId: task.taskId,
      status: task.status,
      evidence: projectTaskEvidence(task),
      githubCorrelation: task.githubCorrelation || null,
      linearCorrelation: task.linearCorrelation || null,
      deliveryStatus: task.mailboxDelivery
        ? (task.mailboxDelivery.status || 'DELIVERED')
        : 'NOT_DELIVERED',
      archiveStatus: task.localUnpublished ? 'LOCAL_UNPUBLISHED' : (task.evidence ? 'EVIDENCE_PRESENT' : 'NONE'),
      recoveryStatus: task.recovery ? (task.recovery.reason || 'RECOVERY_RECORDED') : 'NONE',
    })),
    fiveSlotCapacity: 5,
    liveBridgeEstablished: false,
    chatgptMailboxIsPersistentSession: false,
    s6AcceptanceRequirements: S6_ACCEPTANCE_REQUIREMENTS,
    s6Implemented: false,
  };
}
