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
import { createTaskManager } from '../../tecp-task-manager/src/taskManager.js';
import { projectOpsState, projectRuntimeSlotState } from '../../tecp-task-manager/src/opsProjection.js';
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
    requiredRole: 'Admin',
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

async function withManager(fn) {
  const configured = configuredDataDir();
  if (!configured.ok) {
    const err = new Error(configured.code);
    err.code = configured.code;
    throw err;
  }
  const manager = await createTaskManager({ dataDir: configured.dataDir });
  try {
    return await fn(manager, configured.dataDir);
  } finally {
    await manager.close();
  }
}

function fiveIdleSlots() {
  return [1, 2, 3, 4, 5].map((slot) => projectRuntimeSlotState({
    slot,
    principalId: `tecp-s5-${slot}`,
    sessionId: `s5-session-${slot}`,
    task: null,
  }));
}

router.use(authenticate);
router.use(requireValidSession);

router.get('/observation', async (req, res) => {
  const configured = configuredDataDir();
  if (!configured.ok) {
    return res.json({
      ok: true,
      configured: false,
      code: configured.code,
      projection: projectOpsState({ tasks: [], slots: fiveIdleSlots() }),
      managementAvailable: false,
      ownerIdentity: resolveOwnerIdentityBinding(process.env).code,
      liveBridgeEstablished: false,
    });
  }
  try {
    const projection = await withManager(async (manager) => {
      const listed = await manager.status({});
      const tasks = listed.ok ? listed.tasks : [];
      const slots = fiveIdleSlots().map((slot) => {
        const bound = tasks.find((task) => task.actorId === slot.principalId) || null;
        return projectRuntimeSlotState({
          slot: slot.slot,
          principalId: slot.principalId,
          sessionId: slot.sessionId,
          task: bound,
        });
      });
      return projectOpsState({ tasks, slots });
    });
    return res.json({
      ok: true,
      configured: true,
      projection,
      managementAvailable: resolveOwnerIdentityBinding(process.env).ok === true,
      liveBridgeEstablished: false,
    });
  } catch (err) {
    return res.status(500).json({ ok: false, code: err.code || 'OBSERVATION_FAILED' });
  }
});

router.post('/manage/tasks', requireOwnerManagement, async (req, res) => {
  const body = req.body || {};
  if (body.command || body.shell || body.path || body.file) {
    return res.status(400).json({ ok: false, code: 'ARBITRARY_EXECUTION_OR_PATH_FORBIDDEN' });
  }
  try {
    const created = await withManager((manager) => manager.create({
      taskId: body.taskId,
      ownerActorId: body.ownerActorId || 'owner-s5',
      repository: body.repository || 'sepehrraeisi/TitanGold',
      baseSha: body.baseSha,
      goal: body.goal,
      fileAllowlist: body.fileAllowlist,
      dependsOnTaskIds: body.dependsOnTaskIds || [],
      priority: Number.isInteger(body.priority) ? body.priority : 0,
      confidentialityClass: body.confidentialityClass || 'PUBLIC_NON_SENSITIVE',
    }));
    return res.status(created.ok ? 200 : 400).json(created);
  } catch (err) {
    return res.status(503).json({ ok: false, code: err.code || 'MANAGEMENT_UNAVAILABLE' });
  }
});

router.post('/manage/priority', requireOwnerManagement, async (req, res) => {
  try {
    const updated = await withManager((manager) => manager.setPriority({
      taskId: req.body?.taskId,
      priority: Number(req.body?.priority),
      actorId: 'owner-s5',
    }));
    return res.status(updated.ok ? 200 : 400).json(updated);
  } catch (err) {
    return res.status(503).json({ ok: false, code: err.code || 'MANAGEMENT_UNAVAILABLE' });
  }
});

router.post('/manage/stop', requireOwnerManagement, async (req, res) => {
  try {
    const stopped = await withManager((manager) => manager.recover({
      taskId: req.body?.taskId,
      actorId: 'owner-s5',
      reason: 'CONTROLLED_STOP',
    }));
    return res.status(stopped.ok ? 200 : 400).json(stopped);
  } catch (err) {
    return res.status(503).json({ ok: false, code: err.code || 'MANAGEMENT_UNAVAILABLE' });
  }
});

router.post('/manage/recover', requireOwnerManagement, async (req, res) => {
  try {
    const recovered = await withManager((manager) => manager.recover({
      taskId: req.body?.taskId,
      actorId: 'owner-s5',
      reason: req.body?.reason || 'OWNER_AUTHORIZED_RECOVERY',
    }));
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
