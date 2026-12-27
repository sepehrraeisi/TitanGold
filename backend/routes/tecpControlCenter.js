/**
 * Owner Control Center routes.
 * Observation is read-only. Management requires authenticated session,
 * role authorization, session validity, and immutable Owner identity binding.
 * No arbitrary command execution, unrestricted filesystem access, runtime
 * credentials, or direct privileged store mutation.
 */

import express from 'express';
import path from 'node:path';
import { authenticate } from '../middleware/auth.js';
import { query } from '../database/db.js';
import { createS5ProductOrchestrator } from '../../tecp-task-manager/src/taskManager.js';
import { projectOpsState, projectRuntimeSlotState } from '../../tecp-task-manager/src/opsProjection.js';
import { deriveConnectionHealth } from '../../tecp-task-manager/src/connectionHealth.js';
import {
  authorizeOwnerDecision,
  resolveOwnerIdentityBinding,
} from '../../tecp-task-manager/src/ownerDecision.js';

const router = express.Router();

const FORBIDDEN_DATA_PREFIXES = Object.freeze([
  '/var/lib/tecp-s4',
  '/var/lib/tecp-s4-control',
  '/etc/titangold-s4',
  '/home/ubuntu/webapp/TitanGold',
]);

function configuredDataDir() {
  const raw = process.env.TECP_S5_TASK_MANAGER_DATA_DIR || process.env.TECP_TASK_MANAGER_DATA_DIR || '';
  if (!raw || !path.isAbsolute(raw) || raw.includes('\0') || raw.split(path.sep).includes('..')) {
    return { ok: false, code: 'TECP_DATA_DIR_UNCONFIGURED' };
  }
  const resolved = path.resolve(raw);
  for (const prefix of FORBIDDEN_DATA_PREFIXES) {
    if (resolved === prefix || resolved.startsWith(`${prefix}/`)) {
      return { ok: false, code: 'TECP_DATA_DIR_FORBIDDEN' };
    }
  }
  return { ok: true, dataDir: resolved };
}

async function requireValidSession(req, res, next) {
  try {
    const token = req.token;
    if (!token) {
      return res.status(401).json({ error: 'No token provided', code: 'UNAUTHENTICATED' });
    }
    const sessionResult = await query(
      'SELECT token FROM user_sessions WHERE token = $1 AND expires_at > NOW() LIMIT 1',
      [token],
    );
    if (!sessionResult.rows.length) {
      return res.status(401).json({ error: 'Session invalid', code: 'SESSION_INVALID' });
    }
    return next();
  } catch {
    return res.status(503).json({
      error: 'Identity verification temporarily unavailable',
      code: 'AUTH_DB_UNAVAILABLE',
    });
  }
}

function requireOwnerManagement(req, res, next) {
  const binding = resolveOwnerIdentityBinding(process.env);
  const decision = authorizeOwnerDecision({
    authenticatedUser: req.user,
    sessionValid: true,
    requiredRole: 'admin',
    ownerBinding: binding,
    decision: {
      decisionId: req.body?.decisionId || `cc-${Date.now()}`,
      action: req.body?.action || req.path,
    },
  });
  if (!decision.ok) {
    const status = decision.code === 'OWNER_IDENTITY_UNRESOLVED' ? 503 : 403;
    return res.status(status).json({ error: decision.code, code: decision.code });
  }
  req.ownerDecision = decision;
  return next();
}

function fiveUnavailableSlots() {
  return [1, 2, 3, 4, 5].map((slot) => projectRuntimeSlotState({
    slot,
    principalId: `tecp-s5-${slot}`,
    sessionId: `s5-session-${slot}`,
    task: null,
    runtimeObserved: false,
  }));
}

function requireOwnerSession(req, res, next) {
  const binding = resolveOwnerIdentityBinding(process.env);
  const decision = authorizeOwnerDecision({
    authenticatedUser: req.user,
    sessionValid: true,
    requiredRole: 'admin',
    ownerBinding: binding,
    decision: {
      decisionId: 'session-owner',
      action: 'SESSION_VERIFY',
    },
  });
  if (!decision.ok) {
    const status = decision.code === 'OWNER_IDENTITY_UNRESOLVED' ? 503 : 403;
    return res.status(status).json({ error: decision.code, code: decision.code });
  }
  req.ownerDecision = decision;
  return next();
}

function orchestratorFor(dataDir) {
  return createS5ProductOrchestrator({ dataDir, env: process.env });
}

function rejectForbiddenFields(body, res) {
  if (body && (body.command || body.shell || body.path || body.file || body.credential)) {
    res.status(400).json({ ok: false, code: 'ARBITRARY_EXECUTION_OR_PATH_FORBIDDEN' });
    return true;
  }
  return false;
}

router.use(authenticate);
router.use(requireValidSession);

router.get('/session/owner', requireOwnerSession, async (req, res) => {
  return res.json({
    ok: true,
    ownerUserId: req.ownerDecision.ownerUserId,
    role: req.user && req.user.role,
    sessionValid: true,
    authorityClass: 'AUTHENTICATED_OWNER_DECISION',
  });
});

function unconfiguredHealth(code) {
  return deriveConnectionHealth({
    nowMs: Date.now(),
    configured: false,
    configurationCode: code,
    observationOk: false,
    runtimeInstalled: false,
    mailboxAllowlistConfigured: String(process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS || '').trim().length > 0,
    slots: fiveUnavailableSlots(),
  });
}

router.get('/health', async (req, res) => {
  const configured = configuredDataDir();
  if (!configured.ok) {
    return res.json({
      ok: true,
      configured: false,
      code: configured.code,
      health: unconfiguredHealth(configured.code),
      refreshReadOnly: true,
    });
  }
  try {
    const observed = await orchestratorFor(configured.dataDir).observeConnectionHealth({
      connectionId: typeof req.query?.connectionId === 'string' ? req.query.connectionId : null,
    });
    return res.json({
      ok: true,
      configured: true,
      health: observed.health,
      liveBridgeEstablished: observed.liveBridgeEstablished === true,
      runtimeAvailable: observed.runtimeAvailable === true,
      refreshReadOnly: true,
    });
  } catch (err) {
    return res.status(500).json({ ok: false, code: err.code || 'HEALTH_OBSERVATION_FAILED' });
  }
});

router.post('/health/refresh', async (req, res) => {
  if (rejectForbiddenFields(req.body || {}, res)) return;
  const configured = configuredDataDir();
  if (!configured.ok) {
    return res.json({
      ok: true,
      configured: false,
      code: configured.code,
      health: unconfiguredHealth(configured.code),
      refreshReadOnly: true,
      createdTask: false,
      dispatched: false,
      mutatedExternal: false,
      spent: false,
    });
  }
  try {
    const refreshed = await orchestratorFor(configured.dataDir).refreshConnectionHealth({
      connectionId: req.body?.connectionId || null,
    });
    return res.json({
      ok: true,
      configured: true,
      health: refreshed.health,
      refreshReadOnly: true,
      createdTask: false,
      dispatched: false,
      mutatedExternal: false,
      spent: false,
    });
  } catch (err) {
    return res.status(503).json({ ok: false, code: err.code || 'HEALTH_REFRESH_UNAVAILABLE' });
  }
});

router.post('/health/reconnect', requireOwnerManagement, async (req, res) => {
  if (rejectForbiddenFields(req.body || {}, res)) return;
  const configured = configuredDataDir();
  if (!configured.ok) {
    return res.status(503).json({ ok: false, code: configured.code, reconnectPerformed: false });
  }
  try {
    const result = await orchestratorFor(configured.dataDir).reconnectConnection({
      connectionId: req.body?.connectionId,
      ownerDecision: req.ownerDecision,
    });
    return res.status(result.ok ? 200 : 409).json({
      ...result,
      refreshReadOnly: true,
      createdTask: false,
      dispatched: false,
      mutatedExternal: false,
      spent: false,
    });
  } catch (err) {
    return res.status(503).json({
      ok: false,
      code: err.code || 'HEALTH_RECONNECT_UNAVAILABLE',
      reconnectPerformed: false,
    });
  }
});

router.get('/observation', async (req, res) => {
  const configured = configuredDataDir();
  if (!configured.ok) {
    return res.json({
      ok: true,
      configured: false,
      code: configured.code,
      projection: projectOpsState({ tasks: [], slots: fiveUnavailableSlots() }),
      managementAvailable: false,
      ownerIdentity: resolveOwnerIdentityBinding(process.env).code,
      liveBridgeEstablished: false,
      runtimeAvailable: false,
    });
  }
  try {
    const observed = await orchestratorFor(configured.dataDir).observe();
    return res.json({
      ok: true,
      configured: true,
      projection: observed.projection,
      managementAvailable: authorizeOwnerDecision({
        authenticatedUser: req.user,
        sessionValid: true,
        requiredRole: 'admin',
        ownerBinding: resolveOwnerIdentityBinding(process.env),
        decision: {
          decisionId: 'observation-management',
          action: 'SESSION_VERIFY',
        },
      }).ok === true,
      liveBridgeEstablished: observed.liveBridgeEstablished === true,
      runtimeAvailable: observed.runtimeAvailable === true,
    });
  } catch (err) {
    return res.status(500).json({ ok: false, code: err.code || 'OBSERVATION_FAILED' });
  }
});

router.post('/mailbox/poll', requireOwnerManagement, async (req, res) => {
  if (rejectForbiddenFields(req.body || {}, res)) return;
  const configured = configuredDataDir();
  if (!configured.ok) {
    return res.status(503).json({ ok: false, code: configured.code });
  }
  try {
    const polled = await orchestratorFor(configured.dataDir).pollMailbox();
    return res.status(polled.ok ? 200 : 400).json({
      ...polled,
      pollIsNotExecutionAuthority: true,
    });
  } catch (err) {
    return res.status(503).json({ ok: false, code: err.code || 'MAILBOX_POLL_UNAVAILABLE' });
  }
});

router.post('/mailbox/ingest', requireOwnerManagement, async (req, res) => {
  const body = req.body || {};
  if (rejectForbiddenFields(body, res)) return;
  const configured = configuredDataDir();
  if (!configured.ok) {
    return res.status(503).json({ ok: false, code: configured.code });
  }
  try {
    if (process.env.TECP_S5_OFFLINE_FIXTURE !== '1') {
      return res.status(400).json({
        ok: false,
        code: 'MAILBOX_INGEST_REQUIRES_ROOT_POLL',
        mailboxReceiptIsExecutionAuthority: false,
      });
    }
    const ingested = await orchestratorFor(configured.dataDir).ingestMailboxRequest({
      requestId: body.requestId,
      author: body.author,
      body: typeof body.body === 'string' ? body.body : JSON.stringify(body.taskSpec || body.body || {}),
      confidentialityClass: body.confidentialityClass || 'PUBLIC_NON_SENSITIVE',
      edited: body.edited === true,
      commentAuthor: body.commentAuthor || null,
      fromRootPoll: false,
    });
    return res.status(ingested.ok ? 200 : 400).json({
      ...ingested,
      mailboxReceiptIsExecutionAuthority: false,
    });
  } catch (err) {
    return res.status(503).json({ ok: false, code: err.code || 'MAILBOX_INGEST_UNAVAILABLE' });
  }
});

router.post('/manage/tasks', requireOwnerManagement, async (req, res) => {
  const body = req.body || {};
  if (rejectForbiddenFields(body, res)) return;
  const configured = configuredDataDir();
  if (!configured.ok) {
    return res.status(503).json({ ok: false, code: configured.code });
  }
  try {
    if (process.env.TECP_S5_OFFLINE_FIXTURE !== '1') {
      return res.status(400).json({
        ok: false,
        code: 'MAILBOX_INGEST_REQUIRES_ROOT_POLL',
      });
    }
    const created = await orchestratorFor(configured.dataDir).ingestMailboxRequest({
      requestId: body.requestId || `cc-${body.taskId}`,
      author: body.author
        || process.env.TECP_MAILBOX_DEFAULT_AUTHOR
        || String(process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS || '').split(',')[0].trim(),
      body: JSON.stringify({
        taskId: body.taskId,
        ownerActorId: body.ownerActorId || 'owner-s5',
        repository: body.repository || 'sepehrraeisi/TitanGold',
        baseSha: body.baseSha,
        goal: body.goal,
        fileAllowlist: body.fileAllowlist,
        dependsOnTaskIds: body.dependsOnTaskIds || [],
        priority: Number.isInteger(body.priority) ? body.priority : 0,
        confidentialityClass: body.confidentialityClass || 'PUBLIC_NON_SENSITIVE',
      }),
      confidentialityClass: body.confidentialityClass || 'PUBLIC_NON_SENSITIVE',
      fromRootPoll: false,
    });
    return res.status(created.ok ? 200 : 400).json(created);
  } catch (err) {
    return res.status(503).json({ ok: false, code: err.code || 'MANAGEMENT_UNAVAILABLE' });
  }
});

router.post('/manage/priority', requireOwnerManagement, async (req, res) => {
  const configured = configuredDataDir();
  if (!configured.ok) {
    return res.status(503).json({ ok: false, code: configured.code });
  }
  try {
    const updated = await orchestratorFor(configured.dataDir).setTaskPriority({
      taskId: req.body?.taskId,
      priority: Number(req.body?.priority),
      ownerDecision: req.ownerDecision,
      sessionToken: req.token,
    });
    return res.status(updated.ok ? 200 : 400).json(updated);
  } catch (err) {
    return res.status(503).json({ ok: false, code: err.code || 'MANAGEMENT_UNAVAILABLE' });
  }
});

router.post('/manage/authorize', requireOwnerManagement, async (req, res) => {
  const configured = configuredDataDir();
  if (!configured.ok) {
    return res.status(503).json({ ok: false, code: configured.code });
  }
  try {
    const authorized = await orchestratorFor(configured.dataDir).authorizeOwnerExecution({
      requestId: req.body?.requestId,
      taskId: req.body?.taskId,
      ownerDecision: req.ownerDecision,
      sessionToken: req.token,
    });
    return res.status(authorized.ok ? 200 : 400).json(authorized);
  } catch (err) {
    return res.status(503).json({ ok: false, code: err.code || 'MANAGEMENT_UNAVAILABLE' });
  }
});

router.post('/manage/correlate', requireOwnerManagement, async (req, res) => {
  const configured = configuredDataDir();
  if (!configured.ok) {
    return res.status(503).json({ ok: false, code: configured.code });
  }
  try {
    const correlated = await orchestratorFor(configured.dataDir).correlateExternalIssues({
      taskId: req.body?.taskId,
      ownerDecision: req.ownerDecision,
      sessionToken: req.token,
    });
    return res.status(correlated.ok ? 200 : 400).json(correlated);
  } catch (err) {
    return res.status(503).json({ ok: false, code: err.code || 'MANAGEMENT_UNAVAILABLE' });
  }
});

router.post('/manage/dispatch', requireOwnerManagement, async (req, res) => {
  const body = req.body || {};
  if (rejectForbiddenFields(body, res)) return;
  const configured = configuredDataDir();
  if (!configured.ok) {
    return res.status(503).json({ ok: false, code: configured.code });
  }
  try {
    const dispatched = await orchestratorFor(configured.dataDir).dispatchRuntime({
      taskId: body.taskId,
      ownerDecision: req.ownerDecision,
      holdRunning: body.holdRunning === true,
      sessionToken: req.token,
    });
    return res.status(dispatched.ok ? 200 : 400).json(dispatched);
  } catch (err) {
    return res.status(503).json({ ok: false, code: err.code || 'MANAGEMENT_UNAVAILABLE' });
  }
});

router.post('/manage/accept', requireOwnerManagement, async (req, res) => {
  const configured = configuredDataDir();
  if (!configured.ok) {
    return res.status(503).json({ ok: false, code: configured.code });
  }
  try {
    const accepted = await orchestratorFor(configured.dataDir).acceptOwnerResult({
      taskId: req.body?.taskId,
      ownerDecision: req.ownerDecision,
      acknowledgement: req.body?.note || null,
      sessionToken: req.token,
    });
    return res.status(accepted.ok ? 200 : 400).json(accepted);
  } catch (err) {
    return res.status(503).json({ ok: false, code: err.code || 'MANAGEMENT_UNAVAILABLE' });
  }
});

router.post('/manage/reject', requireOwnerManagement, async (req, res) => {
  const configured = configuredDataDir();
  if (!configured.ok) {
    return res.status(503).json({ ok: false, code: configured.code });
  }
  try {
    const rejected = await orchestratorFor(configured.dataDir).rejectOwnerResult({
      taskId: req.body?.taskId,
      ownerDecision: req.ownerDecision,
      reason: req.body?.reason || null,
      sessionToken: req.token,
    });
    return res.status(rejected.ok ? 200 : 400).json(rejected);
  } catch (err) {
    return res.status(503).json({ ok: false, code: err.code || 'MANAGEMENT_UNAVAILABLE' });
  }
});

router.post('/manage/deliver', requireOwnerManagement, async (req, res) => {
  const configured = configuredDataDir();
  if (!configured.ok) {
    return res.status(503).json({ ok: false, code: configured.code });
  }
  try {
    const delivered = await orchestratorFor(configured.dataDir).deliverMailboxResult({
      requestId: req.body?.requestId,
      taskId: req.body?.taskId,
      deliveryId: req.body?.deliveryId || null,
      ownerDecision: req.ownerDecision,
      sessionToken: req.token,
    });
    return res.status(delivered.ok ? 200 : 400).json(delivered);
  } catch (err) {
    return res.status(503).json({ ok: false, code: err.code || 'MANAGEMENT_UNAVAILABLE' });
  }
});

router.post('/manage/stop', requireOwnerManagement, async (req, res) => {
  const configured = configuredDataDir();
  if (!configured.ok) {
    return res.status(503).json({ ok: false, code: configured.code });
  }
  try {
    const stopped = await orchestratorFor(configured.dataDir).controlledStop({
      taskId: req.body?.taskId,
      ownerDecision: req.ownerDecision,
      sessionToken: req.token,
    });
    return res.status(stopped.ok ? 200 : 400).json(stopped);
  } catch (err) {
    return res.status(503).json({ ok: false, code: err.code || 'MANAGEMENT_UNAVAILABLE' });
  }
});

router.post('/manage/recover', requireOwnerManagement, async (req, res) => {
  const configured = configuredDataDir();
  if (!configured.ok) {
    return res.status(503).json({ ok: false, code: configured.code });
  }
  try {
    const recovered = await orchestratorFor(configured.dataDir).recoverTask({
      taskId: req.body?.taskId,
      ownerDecision: req.ownerDecision,
      reason: req.body?.reason || 'OWNER_AUTHORIZED_RECOVERY',
      sessionToken: req.token,
    });
    return res.status(recovered.ok ? 200 : 400).json(recovered);
  } catch (err) {
    return res.status(503).json({ ok: false, code: err.code || 'MANAGEMENT_UNAVAILABLE' });
  }
});

router.all('*', (req, res) => {
  res.status(404).json({ ok: false, code: 'UNKNOWN_CONTROL_CENTER_ROUTE' });
});

export {
  configuredDataDir,
  resolveOwnerIdentityBinding,
};
export default router;
