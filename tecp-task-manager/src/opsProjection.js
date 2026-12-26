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
  };

  if (runtimeObserved === false) {
    return {
      ...base,
      projection: SLOT_PROJECTION_STATES.UNAVAILABLE,
      note: 'Runtime information is absent; idle or successful state is not synthesized',
    };
  }
  if (!task) {
    if (heartbeat && Number.isFinite(heartbeat.expiresAtMs) && heartbeat.expiresAtMs <= nowMs) {
      return {
        ...base,
        projection: SLOT_PROJECTION_STATES.STALE,
        note: 'Stale heartbeat without a bound task is historical, not idle success',
      };
    }
    if (runtimeObserved !== true && !heartbeat) {
      return {
        ...base,
        projection: SLOT_PROJECTION_STATES.UNAVAILABLE,
        note: 'No runtime observation is available for this slot',
      };
    }
    return { ...base, projection: SLOT_PROJECTION_STATES.IDLE };
  }
  if (task.status === 'FAILED' || task.status === 'OWNER_REJECTED') {
    return { ...base, projection: SLOT_PROJECTION_STATES.FAILED };
  }
  if (task.status === 'OWNER_ACCEPTED' || task.status === 'LOCAL_UNPUBLISHED_VERIFIED') {
    return { ...base, projection: SLOT_PROJECTION_STATES.COMPLETED };
  }
  if (task.status === 'RECOVERY_REQUIRED' && task.recovery && /STOP/.test(String(task.recovery.reason || ''))) {
    return { ...base, projection: SLOT_PROJECTION_STATES.STOPPED };
  }
  if (task.status === 'UNCERTAIN_RUNNING' || task.status === 'RECOVERY_REQUIRED') {
    return { ...base, projection: SLOT_PROJECTION_STATES.UNCERTAIN };
  }

  const heartbeatFresh = heartbeat
    && Number.isFinite(heartbeat.expiresAtMs)
    && heartbeat.expiresAtMs > nowMs
    && heartbeat.taskId === task.taskId;
  const leaseActive = task.lease && task.lease.status === 'ACTIVE'
    && Number.isFinite(task.lease.expiresAtMs)
    && task.lease.expiresAtMs > nowMs;

  if (task.status === 'RUNNING' && heartbeatFresh && leaseActive && processAlive !== false) {
    return { ...base, projection: SLOT_PROJECTION_STATES.ACTIVE_VERIFIED };
  }
  if (task.status === 'RUNNING' || task.status === 'PREPARED' || task.status === 'CLAIMED') {
    if (!heartbeatFresh || processAlive === false) {
      return {
        ...base,
        projection: SLOT_PROJECTION_STATES.UNCERTAIN,
        note: 'Expired heartbeat or missing process is not treated as success or continued activity',
      };
    }
    return { ...base, projection: SLOT_PROJECTION_STATES.HISTORICAL_STARTED };
  }
  return { ...base, projection: SLOT_PROJECTION_STATES.HISTORICAL_STARTED };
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
    })),
    tasks: tasks.map((task) => ({
      taskId: task.taskId,
      status: task.status,
      priority: task.priority || 0,
      dependsOnTaskIds: task.dependsOnTaskIds || [],
      actorId: task.actorId,
      lastActivityAtMs: task.lastActivityAtMs || task.updatedAtMs,
      durationMs: Number.isFinite(task.createdAtMs) ? Math.max(0, nowMs - task.createdAtMs) : null,
      stopReason: task.stopReason || (task.recovery && task.recovery.reason) || null,
      githubCorrelation: task.githubCorrelation || null,
      linearCorrelation: task.linearCorrelation || null,
      evidence: task.evidence ? { present: true } : { present: false },
    })),
    slots,
    fiveSlotCapacity: 5,
    liveBridgeEstablished: false,
  };
}
