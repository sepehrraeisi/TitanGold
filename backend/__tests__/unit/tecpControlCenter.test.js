/**
 * @jest-environment node
 */
import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals';
import express from 'express';
import http from 'node:http';
import net from 'node:net';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const mockQuery = jest.fn();

jest.unstable_mockModule('../../database/db.js', () => ({
  query: mockQuery,
}));

jest.unstable_mockModule('../../middleware/auth.js', () => ({
  authenticate: (req, res, next) => {
    const header = req.headers.authorization || '';
    if (!header.startsWith('Bearer ')) {
      return res.status(401).json({ code: 'UNAUTHENTICATED' });
    }
    req.token = header.slice(7);
    req.user = JSON.parse(Buffer.from(req.token, 'base64url').toString('utf8'));
    return next();
  },
}));

const { default: tecpControlCenterRouter } = await import('../../routes/tecpControlCenter.js');
const { createTaskManager, createS5ProductOrchestrator } = await import('../../../tecp-task-manager/src/taskManager.js');
const { makeIsolatedRoot, freezeAndSign, logical } = await import('../../../tecp-s5-runtime/test/fixture.mjs');
const { writeInstallationBaseline, installationBaselinePath } = await import('../../../tecp-s5-runtime/src/installationBaseline.js');
const { s5RuntimePaths } = await import('../../../tecp-s5-runtime/src/osPrincipal.js');

const liveChildren = new Set();
const liveSockets = new Set();
const tempRoots = new Set();

function tokenFor(user) {
  return Buffer.from(JSON.stringify(user), 'utf8').toString('base64url');
}

async function fetchBound(url, options = {}, timeoutMs = 8000) {
  return fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
}

function trackChild(child) {
  if (!child) return child;
  liveChildren.add(child);
  child.once('close', () => liveChildren.delete(child));
  return child;
}

function trackTempRoot(root) {
  if (root) tempRoots.add(root);
  return root;
}

function childPids(pid) {
  if (!pid) return [];
  const listed = spawnSync('ps', ['-o', 'pid=', '--ppid', String(pid)], { encoding: 'utf8' });
  return String(listed.stdout || '').trim().split(/\s+/).filter(Boolean).map((value) => Number(value));
}

function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (!err || err.code === 'ESRCH') return false;
    try {
      execFileSync('sudo', ['-n', 'kill', '-0', String(pid)], { timeout: 3000 });
      return true;
    } catch {
      return false;
    }
  }
}

function killPidTree(pid, signal = 'SIGTERM') {
  if (!pid) return;
  for (const childPid of childPids(pid)) killPidTree(childPid, signal);
  try { process.kill(pid, signal); } catch { /* already exited or unprivileged */ }
  if (!pidAlive(pid)) return;
  try {
    execFileSync('sudo', ['-n', 'kill', `-${signal === 'SIGKILL' ? 'KILL' : 'TERM'}`, String(pid)], { timeout: 3000 });
  } catch {
    // GitHub runners and non-root children do not need sudo.
  }
}

function killChildProcess(child, signal = 'SIGTERM') {
  if (!child) return;
  try { child.kill(signal); } catch { /* already exited or unprivileged */ }
  killPidTree(child.pid, signal);
}

function reapIsolatedRootProcesses(root, signal = 'SIGTERM') {
  if (!root) return;
  const listed = spawnSync('ps', ['-eo', 'pid=,cmd='], { encoding: 'utf8' });
  for (const line of String(listed.stdout || '').split('\n')) {
    if (!line.includes(root)) continue;
    const pid = Number(line.trim().split(/\s+/)[0]);
    if (!pid || pid === process.pid) continue;
    killPidTree(pid, signal);
  }
}

function waitForRootSocket(socketPath, timeoutMs = 4000) {
  const script = [
    'import os, stat, sys, time',
    'path = sys.argv[1]',
    'deadline = time.time() + float(sys.argv[2])',
    'while time.time() < deadline:',
    '    try:',
    '        if stat.S_ISSOCK(os.stat(path).st_mode):',
    '            sys.exit(0)',
    '    except FileNotFoundError:',
    '        pass',
    '    time.sleep(0.05)',
    'sys.exit(1)',
  ].join('\n');
  const result = spawnSync(
    'sudo',
    ['-n', 'python3', '-c', script, socketPath, String(timeoutMs / 1000)],
    { timeout: timeoutMs + 1000 },
  );
  return result.status === 0;
}

async function waitUntil(predicate, { attempts = 100, intervalMs = 20 } = {}) {
  for (let i = 0; i < attempts; i += 1) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return Boolean(await predicate());
}

async function waitForChildClose(child, timeoutMs = 2000) {
  if (!child || child.exitCode != null || child.signalCode != null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      killChildProcess(child, 'SIGKILL');
      resolve();
    }, timeoutMs);
    child.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function socketAccepting(socketPath) {
  if (!socketPath) return false;
  return new Promise((resolve) => {
    const socket = net.createConnection(socketPath);
    const finish = (ok) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(250, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

async function runNodeCli(args, env, timeoutMs = 10000) {
  const childEnv = { ...env };
  delete childEnv.NODE_OPTIONS;
  const child = trackChild(spawn(process.execPath, args, {
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  }));
  let stdout = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  const closed = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      killChildProcess(child, 'SIGKILL');
      resolve(null);
    }, timeoutMs);
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
    child.once('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
  });
  if (closed == null) {
    await waitForChildClose(child, 1000);
    return { code: child.exitCode, stdout };
  }
  return { code: closed, stdout };
}

async function closeHttpServer(server) {
  if (typeof server.closeIdleConnections === 'function') {
    server.closeIdleConnections();
  }
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      resolve();
    }, 1000);
    server.close(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function reapTrackedChildren() {
  liveSockets.clear();
  const children = [...liveChildren];
  for (const child of children) killChildProcess(child, 'SIGTERM');
  await Promise.all(children.map((child) => waitForChildClose(child, 2000)));
  liveChildren.clear();
}

async function removeTrackedTempRoots() {
  const roots = [...tempRoots];
  tempRoots.clear();
  for (const root of roots) {
    try {
      await fsp.rm(root, { recursive: true, force: true });
    } catch {
      try {
        execFileSync('chmod', ['-R', 'u+rwX', root], { timeout: 15_000 });
      } catch {
        // Containment may already have restored or removed the isolated tree.
      }
      try {
        await fsp.rm(root, { recursive: true, force: true });
      } catch {
        try {
          execFileSync('sudo', ['-n', 'rm', '-rf', root], { timeout: 15_000 });
        } catch {
          // Isolated root may already be gone.
        }
      }
    }
  }
}

async function withServer(fn) {
  const app = express();
  app.use(express.json());
  app.use('/tecp', tecpControlCenterRouter);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await closeHttpServer(server);
  }
}

describe('TECP Control Center security boundary', () => {
  const originalOwner = process.env.TECP_OWNER_USER_ID;
  const originalDir = process.env.TECP_S5_TASK_MANAGER_DATA_DIR;
  const originalIsolated = process.env.TECP_S5_ISOLATED_TEST;
  const originalRoot = process.env.TECP_S5_TEST_ROOT;
  const originalBaseline = process.env.TECP_S5_TEST_BASELINE_SHA;

  function restoreControlCenterEnv() {
    if (originalOwner === undefined) delete process.env.TECP_OWNER_USER_ID;
    else process.env.TECP_OWNER_USER_ID = originalOwner;
    if (originalDir === undefined) delete process.env.TECP_S5_TASK_MANAGER_DATA_DIR;
    else process.env.TECP_S5_TASK_MANAGER_DATA_DIR = originalDir;
    if (originalIsolated === undefined) delete process.env.TECP_S5_ISOLATED_TEST;
    else process.env.TECP_S5_ISOLATED_TEST = originalIsolated;
    if (originalRoot === undefined) delete process.env.TECP_S5_TEST_ROOT;
    else process.env.TECP_S5_TEST_ROOT = originalRoot;
    if (originalBaseline === undefined) delete process.env.TECP_S5_TEST_BASELINE_SHA;
    else process.env.TECP_S5_TEST_BASELINE_SHA = originalBaseline;
    delete process.env.TECP_TASK_MANAGER_DATA_DIR;
    delete process.env.TECP_S5_OWNER_SESSION_VERIFY_URL;
    delete process.env.TECP_S5_BRIDGE_SOCKET;
    delete process.env.TECP_S5_BRIDGE_HANDLER;
    delete process.env.TECP_LINEAR_TEAM_ID;
    delete process.env.TECP_LINEAR_PROJECT_ID;
    delete process.env.TECP_S5_GITHUB_API_BASE;
    delete process.env.TECP_S5_LINEAR_API_BASE;
    delete process.env.TECP_S5_OFFLINE_FIXTURE;
    delete process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS;
    delete process.env.TECP_MAILBOX_DEFAULT_AUTHOR;
  }

  beforeEach(() => {
    mockQuery.mockReset();
    mockQuery.mockResolvedValue({ rows: [{ token: 'ok' }] });
    restoreControlCenterEnv();
    delete process.env.TECP_OWNER_USER_ID;
    delete process.env.TECP_S5_TASK_MANAGER_DATA_DIR;
  });

  afterEach(async () => {
    await reapTrackedChildren();
    restoreControlCenterEnv();
    await removeTrackedTempRoots();
  });

  it('requires authentication for observation', async () => {
    await withServer(async (base) => {
      const res = await fetchBound(`${base}/tecp/observation`);
      expect(res.status).toBe(401);
    });
  });

  it('allows read-only observation for an authenticated valid session', async () => {
    await withServer(async (base) => {
      const res = await fetchBound(`${base}/tecp/observation`, {
        headers: { Authorization: `Bearer ${tokenFor({ id: 'viewer-1', role: 'Viewer' })}` },
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.projection.fiveSlotCapacity).toBe(5);
      expect(body.liveBridgeEstablished).toBe(false);
      expect(body.managementAvailable).toBe(false);
    });
  });

  it('fail-closes management when Owner identity is unresolved', async () => {
    await withServer(async (base) => {
      const res = await fetchBound(`${base}/tecp/manage/tasks`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenFor({ id: 'admin-1', role: 'admin' })}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'CREATE', decisionId: 'd1' }),
      });
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.code).toBe('OWNER_IDENTITY_UNRESOLVED');
    });
  });

  it('returns application role admin for the bound Owner session', async () => {
    process.env.TECP_OWNER_USER_ID = 'owner-42';
    await withServer(async (base) => {
      const res = await fetchBound(`${base}/tecp/session/owner`, {
        headers: { Authorization: `Bearer ${tokenFor({ id: 'owner-42', role: 'admin' })}` },
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.role).toBe('admin');
      expect(body.ownerUserId).toBe('owner-42');
    });
  });

  it('rejects display role Admin even for the bound Owner id', async () => {
    process.env.TECP_OWNER_USER_ID = 'owner-42';
    await withServer(async (base) => {
      const res = await fetchBound(`${base}/tecp/session/owner`, {
        headers: { Authorization: `Bearer ${tokenFor({ id: 'owner-42', role: 'Admin' })}` },
      });
      expect(res.status).toBe(403);
      expect((await res.json()).code).toBe('INSUFFICIENT_PERMISSIONS');
    });
  });

  it('rejects Admin role without Owner identity binding', async () => {
    process.env.TECP_OWNER_USER_ID = 'owner-42';
    await withServer(async (base) => {
      const res = await fetchBound(`${base}/tecp/manage/stop`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenFor({ id: 'admin-1', role: 'admin' })}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'STOP', decisionId: 'd2', taskId: 't1' }),
      });
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.code).toBe('ADMIN_ROLE_ALONE_INSUFFICIENT');
    });
  });

  it('rejects arbitrary command or path fields', async () => {
    process.env.TECP_OWNER_USER_ID = 'owner-42';
    process.env.TECP_S5_TASK_MANAGER_DATA_DIR = '/tmp/tecp-s5-cc-test-unused';
    await withServer(async (base) => {
      const res = await fetchBound(`${base}/tecp/manage/tasks`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenFor({ id: 'owner-42', role: 'admin' })}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          action: 'CREATE',
          decisionId: 'd3',
          command: 'rm -rf /',
          path: '/etc/passwd',
        }),
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.code).toBe('ARBITRARY_EXECUTION_OR_PATH_FORBIDDEN');
    });
  });

  it('runs the connected offline product workflow through Control Center entrypoints', async () => {
    const dir = trackTempRoot(await fsp.mkdtemp(path.join(os.tmpdir(), 'tecp-s5-cc-')));
    process.env.TECP_OWNER_USER_ID = 'owner-42';
    process.env.TECP_S5_TASK_MANAGER_DATA_DIR = dir;
    process.env.TECP_S5_OFFLINE_FIXTURE = '1';
    process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS = 'sepehrraeisi';
    process.env.TECP_MAILBOX_DEFAULT_AUTHOR = 'sepehrraeisi';
    const owner = tokenFor({ id: 'owner-42', role: 'admin' });
    const admin = tokenFor({ id: 'admin-1', role: 'admin' });
    const spec = {
      taskId: 's5-wf-1',
      goal: 'connected offline workflow',
      baseSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      fileAllowlist: ['s5-ops/e2e-001.txt'],
      expectedResult: { kind: 'NON_EMPTY_FILE_MUTATION', path: 's5-ops/e2e-001.txt' },
      repository: 'sepehrraeisi/TitanGold',
      ownerActorId: 'owner-s5',
    };
    try {
      await withServer(async (base) => {
        const ingest = await fetchBound(`${base}/tecp/mailbox/ingest`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestId: 'req-wf-1',
            author: 'sepehrraeisi',
            body: JSON.stringify(spec),
          }),
        }, 20000);
        expect(ingest.status).toBe(200);
        const ingested = await ingest.json();
        expect(ingested.ok).toBe(true);
        expect(ingested.task.taskId).toBe('s5-wf-1');
        expect(ingested.task.mailboxRequestId).toBe('req-wf-1');
        expect(ingested.task.pendingOwnerAuthorization).toBe(true);
        expect(ingested.executionAuthorized).toBe(false);
        expect(ingested.mailboxReceiptIsExecutionAuthority).toBe(false);
        const claimManager = await createTaskManager({ dataDir: dir });
        try {
          const prematureClaim = await claimManager.claim({ taskId: 's5-wf-1', actorId: 'tecp-s5-1' });
          expect(prematureClaim.ok).toBe(false);
          expect(prematureClaim.code).toBe('PENDING_OWNER_AUTHORIZATION');
        } finally {
          await claimManager.close();
        }

        const premature = await fetchBound(`${base}/tecp/manage/dispatch`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'DISPATCH', decisionId: 'd-pre', taskId: 's5-wf-1' }),
        }, 20000);
        const prematureBody = await premature.json();
        expect(premature.status).toBe(400);
        expect(prematureBody.code).toBe('EXECUTION_GRANT_REQUIRED');

        await fsp.mkdir(path.join(dir, 'authority'), { recursive: true });
        await fsp.writeFile(path.join(dir, 'authority', 'mission-grant.json'), JSON.stringify({
          kind: 'TECP_S5_OFFLINE_FIXTURE_GRANT',
          grantId: 'g-offline-1',
          tasks: [{ taskId: 's5-wf-1' }, { taskId: 's5-wf-stop' }, { taskId: 's5-wf-cli' }],
          maxConcurrentSessions: 5,
        }));

        const unauthorized = await fetchBound(`${base}/tecp/manage/authorize`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${admin}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'AUTHORIZE',
            decisionId: 'd-admin',
            requestId: 'req-wf-1',
            taskId: 's5-wf-1',
          }),
        }, 20000);
        expect(unauthorized.status).toBe(403);
        expect((await unauthorized.json()).code).toBe('ADMIN_ROLE_ALONE_INSUFFICIENT');

        const pendingDispatch = await fetchBound(`${base}/tecp/manage/dispatch`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'DISPATCH', decisionId: 'd-pending', taskId: 's5-wf-1' }),
        }, 20000);
        expect(pendingDispatch.status).toBe(400);
        expect((await pendingDispatch.json()).code).toBe('PENDING_OWNER_AUTHORIZATION');

        const authorized = await fetchBound(`${base}/tecp/manage/authorize`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'AUTHORIZE',
            decisionId: 'd-auth-1',
            requestId: 'req-wf-1',
            taskId: 's5-wf-1',
          }),
        }, 20000);
        expect(authorized.status).toBe(200);
        expect((await authorized.json()).code).toBe('EXECUTION_AUTHORIZED');
        const authorizedClaimManager = await createTaskManager({ dataDir: dir });
        try {
          const claimBeforeDispatch = await authorizedClaimManager.claim({
            taskId: 's5-wf-1',
            actorId: 'tecp-s5-1',
          });
          expect(claimBeforeDispatch.ok).toBe(false);
          expect(claimBeforeDispatch.code).toBe('DISPATCH_INTENT_REQUIRED');
        } finally {
          await authorizedClaimManager.close();
        }

        await fsp.writeFile(path.join(dir, 'fixture-github-flags.json'), JSON.stringify({ failUnknownOnce: true }));
        const unknownCorrelate = await fetchBound(`${base}/tecp/manage/correlate`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'CORRELATE', decisionId: 'd-corr-u', taskId: 's5-wf-1' }),
        }, 20000);
        expect(unknownCorrelate.status).toBe(400);
        expect((await unknownCorrelate.json()).github.code).toBe('UNKNOWN_OUTCOME');

        const correlated = await fetchBound(`${base}/tecp/manage/correlate`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'CORRELATE', decisionId: 'd-corr-1', taskId: 's5-wf-1' }),
        }, 20000);
        expect(correlated.status).toBe(200);
        const correlation = await correlated.json();
        expect(correlation.ok).toBe(true);
        expect(correlation.task.githubCorrelation.externalId).toBeTruthy();
        expect(correlation.task.linearCorrelation.externalId).toBeTruthy();
        expect(correlation.externalStateOverridesTecp).toBe(false);

        const dispatched = await fetchBound(`${base}/tecp/manage/dispatch`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'DISPATCH', decisionId: 'd-disp-1', taskId: 's5-wf-1' }),
        }, 20000);
        expect(dispatched.status).toBe(200);
        const dispatchBody = await dispatched.json();
        expect(dispatchBody.ok).toBe(true);
        expect(dispatchBody.task.status).toBe('LOCAL_UNPUBLISHED_VERIFIED');

        const observed = await fetchBound(`${base}/tecp/observation`, {
          headers: { Authorization: `Bearer ${owner}` },
        }, 20000);
        expect(observed.status).toBe(200);
        const observation = await observed.json();
        expect(observation.runtimeAvailable).toBe(true);
        expect(observation.projection.slots).toHaveLength(5);
        expect(observation.projection.slots[0].resources).toBeTruthy();
        expect(observation.projection.slots[0].resources.source).not.toBe('FIXTURE_RUNTIME');
        expect(['COMPLETED', 'HISTORICAL_STARTED', 'IDLE', 'UNAVAILABLE', 'UNKNOWN']).toContain(
          observation.projection.slots[0].projection,
        );
        const bound = observation.projection.tasks.find((task) => task.taskId === 's5-wf-1');
        expect(bound.status).toBe('LOCAL_UNPUBLISHED_VERIFIED');
        expect(bound.githubCorrelation.externalId).toBeTruthy();

        const pendingDeliver = await fetchBound(`${base}/tecp/manage/deliver`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'DELIVER',
            decisionId: 'd-del-pending',
            requestId: 'req-wf-1',
            taskId: 's5-wf-1',
          }),
        }, 20000);
        expect(pendingDeliver.status).toBe(400);
        expect((await pendingDeliver.json()).code).toBe('OWNER_DECISION_REQUIRED_BEFORE_COMPLETION_DELIVERY');

        const accepted = await fetchBound(`${base}/tecp/manage/accept`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'ACCEPT', decisionId: 'd-acc-1', taskId: 's5-wf-1' }),
        }, 20000);
        expect(accepted.status).toBe(200);
        expect((await accepted.json()).task.status).toBe('OWNER_ACCEPTED');

        const delivered = await fetchBound(`${base}/tecp/manage/deliver`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'DELIVER',
            decisionId: 'd-del-1',
            requestId: 'req-wf-1',
            taskId: 's5-wf-1',
            deliveryId: 'delivery-wf-1',
          }),
        }, 20000);
        expect(delivered.status).toBe(200);
        const delivery = await delivered.json();
        expect(delivery.ok).toBe(true);
        expect(delivery.request.result.completed).toBe(true);
        expect(delivery.request.result.confidentialEvidencePublished).toBe(false);

        const replayDeliver = await fetchBound(`${base}/tecp/manage/deliver`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'DELIVER',
            decisionId: 'd-del-2',
            requestId: 'req-wf-1',
            taskId: 's5-wf-1',
            deliveryId: 'delivery-wf-1',
          }),
        }, 20000);
        expect(replayDeliver.status).toBe(200);
        expect((await replayDeliver.json()).code).toBe('IDEMPOTENT_DELIVERY_REPLAY');

        const duplicate = await fetchBound(`${base}/tecp/mailbox/ingest`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestId: 'req-wf-1',
            author: 'sepehrraeisi',
            body: JSON.stringify(spec),
          }),
        }, 20000);
        expect(duplicate.status).toBe(400);
        expect((await duplicate.json()).code).toBe('REPLAY_REJECTED');

        const stopSpec = { ...spec, taskId: 's5-wf-stop', goal: 'controlled stop path' };
        const stopIngest = await fetchBound(`${base}/tecp/mailbox/ingest`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestId: 'req-wf-stop',
            author: 'sepehrraeisi',
            body: JSON.stringify(stopSpec),
          }),
        }, 20000);
        expect(stopIngest.status).toBe(200);
        await fetchBound(`${base}/tecp/manage/authorize`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'AUTHORIZE',
            decisionId: 'd-auth-stop',
            requestId: 'req-wf-stop',
            taskId: 's5-wf-stop',
          }),
        }, 20000);
        const held = await fetchBound(`${base}/tecp/manage/dispatch`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'DISPATCH',
            decisionId: 'd-disp-stop',
            taskId: 's5-wf-stop',
            holdRunning: true,
          }),
        }, 20000);
        expect(held.status).toBe(200);
        const heldBody = await held.json();
        expect(heldBody.task.status).toBe('RUNNING');
        const runningObs = await fetchBound(`${base}/tecp/observation`, {
          headers: { Authorization: `Bearer ${owner}` },
        }, 20000);
        const runningProjection = await runningObs.json();
        const activeSlot = runningProjection.projection.slots.find((slot) => slot.taskId === 's5-wf-stop');
        expect(activeSlot).toBeTruthy();
        expect(['ACTIVE_VERIFIED', 'HISTORICAL_STARTED', 'UNCERTAIN']).toContain(activeSlot.projection);

        const stopped = await fetchBound(`${base}/tecp/manage/stop`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'STOP', decisionId: 'd-stop-1', taskId: 's5-wf-stop' }),
        }, 20000);
        expect(stopped.status).toBe(200);
        const stoppedBody = await stopped.json();
        expect(stoppedBody.operation).toBe('CONTROLLED_STOP');
        expect(stoppedBody.recoveryDistinct).toBe(true);

        const recovered = await fetchBound(`${base}/tecp/manage/recover`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'RECOVER',
            decisionId: 'd-rec-1',
            taskId: 's5-wf-stop',
            reason: 'OWNER_AUTHORIZED_RECOVERY',
          }),
        }, 20000);
        expect([200, 400]).toContain(recovered.status);

        const outOfScope = await fetchBound(`${base}/tecp/mailbox/ingest`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestId: 'req-bad-author',
            author: 'intruder',
            body: JSON.stringify({ ...spec, taskId: 's5-wf-bad' }),
          }),
        }, 20000);
        expect(outOfScope.status).toBe(400);
        expect((await outOfScope.json()).code).toBe('UNAUTHORIZED_AUTHOR');
      });

      const cli = path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        '../../../tecp-task-manager/src/cli.js',
      );
      const cliSpec = { ...spec, taskId: 's5-wf-cli', goal: 'cli mailbox ingest' };
      const cliResult = await runNodeCli([
        cli,
        'mailbox-submit',
        '--data-dir', dir,
        '--json',
        '--request-id', 'req-wf-cli',
        '--author', 'sepehrraeisi',
        '--body', JSON.stringify(cliSpec),
      ], {
        ...process.env,
        TECP_TASK_MANAGER_DATA_DIR: dir,
        TECP_S5_OFFLINE_FIXTURE: '1',
        TECP_MAILBOX_ALLOWLISTED_AUTHORS: 'sepehrraeisi',
      });
      expect(cliResult.code).toBe(0);
      const cliPayload = JSON.parse(cliResult.stdout);
      expect(cliPayload.ok).toBe(true);
      expect(cliPayload.task.pendingOwnerAuthorization).toBe(true);

      const cliOwner = await runNodeCli([
        cli,
        'owner-accept',
        '--data-dir', dir,
        '--json',
        '--task-id', 's5-wf-cli',
      ], { ...process.env, TECP_TASK_MANAGER_DATA_DIR: dir });
      expect(cliOwner.code).toBe(1);
      expect(JSON.parse(cliOwner.stdout).code).toBe('SAME_UID_CLI_IS_NOT_AUTHENTICATED_OWNER_IDENTITY');
    } finally {
      delete process.env.TECP_S5_OFFLINE_FIXTURE;
      delete process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS;
      delete process.env.TECP_MAILBOX_DEFAULT_AUTHOR;
      await fsp.rm(dir, { recursive: true, force: true });
    }
  }, 30000);

  it('fail-closes dispatch when runtime configuration is absent', async () => {
    const dir = trackTempRoot(await fsp.mkdtemp(path.join(os.tmpdir(), 'tecp-s5-cc-miss-')));
    process.env.TECP_OWNER_USER_ID = 'owner-42';
    process.env.TECP_S5_TASK_MANAGER_DATA_DIR = dir;
    process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS = 'sepehrraeisi';
    // Isolated socket boundary keeps grant verification off the live S5 bridge.
    process.env.TECP_S5_ISOLATED_TEST = '1';
    process.env.TECP_S5_TEST_ROOT = dir;
    delete process.env.TECP_S5_BRIDGE_SOCKET;
    delete process.env.TECP_S5_OFFLINE_FIXTURE;
    const owner = tokenFor({ id: 'owner-42', role: 'admin' });
    try {
      await fsp.mkdir(path.join(dir, 'authority'), { recursive: true });
      await fsp.writeFile(path.join(dir, 'authority', 'mission-grant.json'), JSON.stringify({
        valid: true,
        grantId: 'g-offline-missing-runtime',
        tasks: [{ taskId: 's5-miss-1' }],
      }));
      await withServer(async (base) => {
        const deniedIngest = await fetchBound(`${base}/tecp/mailbox/ingest`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestId: 'req-miss-1',
            author: 'sepehrraeisi',
            body: JSON.stringify({
              taskId: 's5-miss-1',
              goal: 'missing runtime',
              baseSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
              fileAllowlist: ['s5-ops/e2e-001.txt'],
      expectedResult: { kind: 'NON_EMPTY_FILE_MUTATION', path: 's5-ops/e2e-001.txt' },
            }),
            githubIssueId: '9001',
          }),
        }, 20000);
        expect(deniedIngest.status).toBe(400);
        expect((await deniedIngest.json()).code).toBe('MAILBOX_INGEST_REQUIRES_ROOT_POLL');
        const seeded = await createS5ProductOrchestrator({ dataDir: dir }).ingestMailboxRequest({
          requestId: 'req-miss-1',
          author: 'sepehrraeisi',
          body: JSON.stringify({
            taskId: 's5-miss-1',
            goal: 'missing runtime',
            baseSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            fileAllowlist: ['s5-ops/e2e-001.txt'],
      expectedResult: { kind: 'NON_EMPTY_FILE_MUTATION', path: 's5-ops/e2e-001.txt' },
          }),
          githubIssueId: '9001',
          githubIssueNumber: 11,
          fromRootPoll: true,
        });
        expect(seeded.ok).toBe(true);
        const authorized = await fetchBound(`${base}/tecp/manage/authorize`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'AUTHORIZE',
            decisionId: 'd-miss',
            requestId: 'req-miss-1',
            taskId: 's5-miss-1',
          }),
        }, 20000);
        expect(authorized.status).toBe(400);
        expect((await authorized.json()).ok).toBe(false);
        const dispatched = await fetchBound(`${base}/tecp/manage/dispatch`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'DISPATCH', decisionId: 'd-miss-d', taskId: 's5-miss-1' }),
        }, 20000);
        expect(dispatched.status).toBe(400);
        expect([
          'GRANT_VERIFICATION_FAILED',
          'PENDING_OWNER_AUTHORIZATION',
          'MISSING_RUNTIME_CONFIGURATION',
          'BRIDGE_HELPER_ABSENT',
          'EXECUTION_GRANT_REQUIRED',
          'INSTALLATION_BASELINE_MISSING',
          'DATA_DIR_RUNTIME_MISMATCH',
        ]).toContain((await dispatched.json()).code);
        // Drop the isolated coordinator path so observation reports missing runtime.
        delete process.env.TECP_S5_ISOLATED_TEST;
        delete process.env.TECP_S5_TEST_ROOT;
        delete process.env.TECP_S5_BRIDGE_SOCKET;
        const observation = await fetchBound(`${base}/tecp/observation`, {
          headers: { Authorization: `Bearer ${owner}` },
        }, 20000);
        const body = await observation.json();
        expect(body.projection.slots[0].projection).toBe('UNAVAILABLE');
        expect(body.runtimeAvailable).toBe(false);
        expect(body.liveBridgeEstablished).toBe(false);
      });
    } finally {
      delete process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS;
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('observes and stops through the isolated S5 coordinator boundary', async () => {
    const originalIsolated = process.env.TECP_S5_ISOLATED_TEST;
    const originalRoot = process.env.TECP_S5_TEST_ROOT;
    const originalBaseline = process.env.TECP_S5_TEST_BASELINE_SHA;
    const fixture = makeIsolatedRoot();
    trackTempRoot(fixture.root);
    const spec = {
      taskId: 's5-iso-1',
      goal: 'isolated coordinator observation',
      baseSha: fixture.baseline,
      fileAllowlist: ['s5-ops/e2e-001.txt'],
      expectedResult: { kind: 'NON_EMPTY_FILE_MUTATION', path: 's5-ops/e2e-001.txt' },
      repository: 'sepehrraeisi/TitanGold',
      ownerActorId: 'owner-s5',
    };
    writeInstallationBaseline({
      filePath: installationBaselinePath(s5RuntimePaths()),
      sourceCommitSha: fixture.baseline,
      sourceTreeDigest: 'c'.repeat(64),
    });
    freezeAndSign(fixture, [{ taskId: spec.taskId, fileAllowlist: [logical('s5-ops/e2e-001.txt')] }]);
    await fsp.writeFile(path.join(fixture.root, 'control', 'github-issues.token'), 'isolated-github-token\n');
    await fsp.writeFile(path.join(fixture.root, 'control', 'linear-api.key'), 'isolated-linear-key\n');
    const mock = http.createServer((req, res) => {
      if (String(req.url || '').startsWith('/repos/sepehrraeisi/TitanGold/issues') && req.method === 'GET') {
        const issue = {
          id: 9001,
          number: 11,
          body: JSON.stringify(spec),
          title: 'public task',
          user: { login: 'sepehrraeisi' },
          created_at: '2026-12-26T00:00:00Z',
          updated_at: '2026-12-26T00:00:00Z',
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (/\/issues\/\d+(?:\?|$)/.test(String(req.url))) {
          res.end(JSON.stringify(issue));
          return;
        }
        res.end(JSON.stringify([issue]));
        return;
      }
      if (String(req.url || '').includes('/comments') && req.method === 'POST') {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 1 }));
        return;
      }
      if (req.url === '/graphql' && req.method === 'POST') {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          if (String(parsed.query || '').includes('searchIssues')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ data: { searchIssues: { nodes: [] } } }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            data: { issueCreate: { success: true, issue: { id: 'lin-1', url: 'https://linear.example/1' } } },
          }));
        });
        return;
      }
      res.writeHead(404);
      res.end('{}');
    });
    await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
    const mockPort = mock.address().port;
    process.env.TECP_OWNER_USER_ID = 'owner-42';
    process.env.TECP_S5_TASK_MANAGER_DATA_DIR = path.join(fixture.root, 'task-manager');
    process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS = 'sepehrraeisi';
    process.env.TECP_S5_BRIDGE_SOCKET = path.join(fixture.root, 'bridge.sock');
    process.env.TECP_S5_BRIDGE_HANDLER = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../../tecp-s5-runtime/src/externalBridgeBroker.js',
    );
    process.env.TECP_LINEAR_TEAM_ID = 'team-1';
    process.env.TECP_LINEAR_PROJECT_ID = 'project-1';
    process.env.TECP_S5_GITHUB_API_BASE = `http://127.0.0.1:${mockPort}`;
    process.env.TECP_S5_LINEAR_API_BASE = `http://127.0.0.1:${mockPort}`;
    delete process.env.TECP_S5_OFFLINE_FIXTURE;
    execFileSync('chmod', ['0755', path.join(fixture.root, 'wrapper', 'tecp-s5-exec')]);
    const sudoOk = spawnSync('sudo', ['-n', 'true']).status === 0;
    const callerUid = typeof process.getuid === 'function' ? process.getuid() : null;
    // Live root bridge PEERCRED and the 0660 root:<uid-1000-group> socket admit only
    // UID 0/1000. GitHub Actions runners are a different non-root identity, so root
    // custody is exercised only when this Control Center process is UID 1000.
    const rootCustody = sudoOk && callerUid === 1000;
    if (rootCustody) {
      execFileSync('sudo', ['-n', 'chown', '-R', 'root:root', fixture.root]);
      execFileSync('sudo', [
        '-n', 'chmod', '0711', fixture.root,
      ]);
      execFileSync('sudo', [
        '-n', 'chmod', '0700',
        path.join(fixture.root, 'authority'),
        path.join(fixture.root, 'control'),
        path.join(fixture.root, 'task-manager'),
      ]);
      execFileSync('sudo', ['-n', 'chmod', '0600', path.join(fixture.root, 'authority', 'mission-grant.json')]);
      execFileSync('sudo', ['-n', 'chmod', '0755', path.join(fixture.root, 'wrapper', 'tecp-s5-exec')]);
      await expect(fsp.readdir(path.join(fixture.root, 'task-manager'))).rejects.toThrow();
    }
    const owner = tokenFor({ id: 'owner-42', role: 'admin' });
    try {
      await withServer(async (base) => {
        process.env.TECP_S5_OWNER_SESSION_VERIFY_URL = `${base}/tecp/session/owner`;
        const bridgePath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../tecp-s5-runtime/bin/tecp-s5-bridge');
        const bridgeEnv = {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          TECP_S5_ISOLATED_TEST: process.env.TECP_S5_ISOLATED_TEST,
          TECP_S5_TEST_ROOT: process.env.TECP_S5_TEST_ROOT,
          TECP_S5_TEST_BASELINE_SHA: process.env.TECP_S5_TEST_BASELINE_SHA,
          TECP_S5_BRIDGE_SOCKET: process.env.TECP_S5_BRIDGE_SOCKET,
          TECP_S5_BRIDGE_HANDLER: process.env.TECP_S5_BRIDGE_HANDLER,
          TECP_S5_TASK_MANAGER_DATA_DIR: process.env.TECP_S5_TASK_MANAGER_DATA_DIR,
          TECP_S5_NODE: process.execPath,
          TECP_S5_GITHUB_API_BASE: process.env.TECP_S5_GITHUB_API_BASE,
          TECP_S5_LINEAR_API_BASE: process.env.TECP_S5_LINEAR_API_BASE,
          TECP_S5_OWNER_SESSION_VERIFY_URL: process.env.TECP_S5_OWNER_SESSION_VERIFY_URL,
          TECP_MAILBOX_ALLOWLISTED_AUTHORS: process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS,
          TECP_OWNER_USER_ID: process.env.TECP_OWNER_USER_ID,
          TECP_LINEAR_TEAM_ID: process.env.TECP_LINEAR_TEAM_ID,
          TECP_LINEAR_PROJECT_ID: process.env.TECP_LINEAR_PROJECT_ID,
        };
        liveSockets.add(process.env.TECP_S5_BRIDGE_SOCKET);
        const isolatedBridgeEnv = { ...process.env, ...bridgeEnv };
        delete isolatedBridgeEnv.NODE_OPTIONS;
        const bridge = trackChild(rootCustody
          ? spawn('sudo', ['-n', 'env', '-u', 'NODE_OPTIONS', ...Object.entries(bridgeEnv).filter(([, value]) => value != null).map(([key, value]) => `${key}=${value}`), 'python3', bridgePath], { stdio: ['ignore', 'pipe', 'pipe'] })
          : spawn('python3', [bridgePath], { env: isolatedBridgeEnv, stdio: ['ignore', 'pipe', 'pipe'] }));
        const socketReady = rootCustody
          ? waitForRootSocket(process.env.TECP_S5_BRIDGE_SOCKET)
          : await waitUntil(async () => {
            const exists = await fsp.access(process.env.TECP_S5_BRIDGE_SOCKET).then(() => true).catch(() => false);
            return exists && await socketAccepting(process.env.TECP_S5_BRIDGE_SOCKET);
          }, { attempts: 80, intervalMs: 50 });
        expect(socketReady).toBe(true);
        expect(await fsp.access(process.env.TECP_S5_BRIDGE_SOCKET).then(() => true).catch(() => false)).toBe(true);
        try {
        const ingest = await fetchBound(`${base}/tecp/mailbox/ingest`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestId: 'req-iso-1',
            author: 'sepehrraeisi',
            body: JSON.stringify(spec),
            githubIssueId: 'forged',
          }),
        }, 20000);
        expect(ingest.status).toBe(400);
        expect((await ingest.json()).code).toBe('MAILBOX_INGEST_REQUIRES_ROOT_POLL');
        const polled = await fetchBound(`${base}/tecp/mailbox/poll`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        }, 20000);
        expect(polled.status).toBe(200);
        const pollBody = await polled.json();
        expect(pollBody.ok).toBe(true);
        expect(pollBody.ingested[0].task.taskId).toBe('s5-iso-1');
        const authorized = await fetchBound(`${base}/tecp/manage/authorize`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'AUTHORIZE',
            decisionId: 'd-iso-auth',
            requestId: 'gh-11',
            taskId: 's5-iso-1',
          }),
        }, 20000);
        expect(authorized.status).toBe(200);
        const observation = await fetchBound(`${base}/tecp/observation`, {
          headers: { Authorization: `Bearer ${owner}` },
        }, 20000);
        expect(observation.status).toBe(200);
        const observed = await observation.json();
        expect(observed.runtimeAvailable).toBe(true);
        expect(observed.projection.slots).toHaveLength(5);
        expect(observed.projection.slots.every((slot) => slot.resources)).toBe(true);
        expect(observed.projection.slots[0].projection).not.toBe('COMPLETED');

        const correlated = await fetchBound(`${base}/tecp/manage/correlate`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'CORRELATE', decisionId: 'd-iso-c', taskId: 's5-iso-1' }),
        }, 20000);
        expect(correlated.status).toBe(200);
        expect((await correlated.json()).ok).toBe(true);

        const prioritized = await fetchBound(`${base}/tecp/manage/priority`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'SET_PRIORITY', decisionId: 'd-iso-p', taskId: 's5-iso-1', priority: 4 }),
        }, 20000);
        expect(prioritized.status).toBe(200);

        const dispatched = await fetchBound(`${base}/tecp/manage/dispatch`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'DISPATCH', decisionId: 'd-iso-d', taskId: 's5-iso-1' }),
        }, 20000);
        const dispatchBody = await dispatched.json();
        expect(dispatchBody.code).not.toBe('DISPATCH_REQUIRES_SLOT_SESSION');
        expect(dispatchBody.launch.invocationBoundaryReached).toBe(true);
        expect(dispatchBody.launch.sessionEstablished).toBe(false);
        expect(dispatchBody.launch.providerSessionSuccessful).toBe(false);
        expect(dispatchBody.launch.argv).toEqual(expect.arrayContaining(['run-session', '--operational', 'true']));
        expect(['SLOT_PROCESS_EXITED', 'SLOT_PROCESS_STARTED', 'DISPATCH_PROCESS_STARTED']).toContain(dispatchBody.launch.code);

        const delivered = await fetchBound(`${base}/tecp/manage/deliver`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'DELIVER', decisionId: 'd-iso-del', taskId: 's5-iso-1', requestId: 'gh-11' }),
        }, 20000);
        expect(delivered.status).toBe(400);
        expect((await delivered.json()).ok).toBe(false);

        const stopped = await fetchBound(`${base}/tecp/manage/stop`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'STOP', decisionId: 'd-iso-stop', taskId: 's5-iso-1' }),
        }, 20000);
        expect(stopped.status).toBe(200);
        const stoppedBody = await stopped.json();
        expect(stoppedBody.operation).toBe('CONTROLLED_STOP');
        expect(stoppedBody.runtimeBoundary).toBe('S5_COORDINATOR');
        expect(stoppedBody.recoveryDistinct).toBe(true);

        const recovered = await fetchBound(`${base}/tecp/manage/recover`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'RECOVER', decisionId: 'd-iso-r', taskId: 's5-iso-1', reason: 'ISO_RECOVER' }),
        }, 20000);
        expect([200, 400]).toContain(recovered.status);
        } finally {
          killChildProcess(bridge, 'SIGTERM');
          await waitForChildClose(bridge, 2000);
          reapIsolatedRootProcesses(fixture.root, 'SIGKILL');
          liveSockets.delete(process.env.TECP_S5_BRIDGE_SOCKET);
        }
      });
    } finally {
      try { await closeHttpServer(mock); } catch { /* already closed */ }
      delete process.env.TECP_S5_OWNER_SESSION_VERIFY_URL;
      delete process.env.TECP_S5_BRIDGE_SOCKET;
      delete process.env.TECP_S5_BRIDGE_HANDLER;
      delete process.env.TECP_LINEAR_TEAM_ID;
      delete process.env.TECP_LINEAR_PROJECT_ID;
      delete process.env.TECP_S5_GITHUB_API_BASE;
      delete process.env.TECP_S5_LINEAR_API_BASE;
      if (originalIsolated === undefined) delete process.env.TECP_S5_ISOLATED_TEST;
      else process.env.TECP_S5_ISOLATED_TEST = originalIsolated;
      if (originalRoot === undefined) delete process.env.TECP_S5_TEST_ROOT;
      else process.env.TECP_S5_TEST_ROOT = originalRoot;
      if (originalBaseline === undefined) delete process.env.TECP_S5_TEST_BASELINE_SHA;
      else process.env.TECP_S5_TEST_BASELINE_SHA = originalBaseline;
      delete process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS;
      delete process.env.TECP_S5_OFFLINE_FIXTURE;
      try {
        if (rootCustody) execFileSync('sudo', ['-n', 'rm', '-rf', fixture.root], { timeout: 15_000 });
        else await fsp.rm(fixture.root, { recursive: true, force: true });
      } catch {
        try {
          execFileSync('chmod', ['-R', 'u+rwX', fixture.root], { timeout: 15_000 });
        } catch {
          // Containment may already have restored or removed the isolated tree.
        }
        await fsp.rm(fixture.root, { recursive: true, force: true });
      }
    }
  }, 60000);

  it('never loads GitHub, Linear, or Cursor credentials in the Control Center backend', async () => {
    const source = await fsp.readFile(
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../routes/tecpControlCenter.js'),
      'utf8',
    );
    expect(source).not.toMatch(/github-issues\.token|linear-api\.key|cursor-api\.key/);
    expect(source).not.toMatch(/readRootCredential|GITHUB_TOKEN|LINEAR_API_KEY/);
    const dir = trackTempRoot(await fsp.mkdtemp(path.join(os.tmpdir(), 'tecp-s5-cc-cred-')));
    process.env.TECP_OWNER_USER_ID = 'owner-42';
    process.env.TECP_S5_TASK_MANAGER_DATA_DIR = dir;
    const owner = tokenFor({ id: 'owner-42', role: 'admin' });
    try {
      await withServer(async (base) => {
        const res = await fetchBound(`${base}/tecp/mailbox/poll`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ credential: '/etc/titangold-s5/github-issues.token' }),
        });
        expect(res.status).toBe(400);
        expect((await res.json()).code).toBe('ARBITRARY_EXECUTION_OR_PATH_FORBIDDEN');
      });
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('requires authentication for connection health and keeps refresh read-only', async () => {
    await withServer(async (base) => {
      const unauth = await fetchBound(`${base}/tecp/health`);
      expect(unauth.status).toBe(401);
    });
    const dir = trackTempRoot(await fsp.mkdtemp(path.join(os.tmpdir(), 'tecp-s5-health-')));
    process.env.TECP_S5_TASK_MANAGER_DATA_DIR = dir;
    process.env.TECP_S5_OFFLINE_FIXTURE = '1';
    process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS = 'sepehrraeisi';
    try {
      await withServer(async (base) => {
        const viewer = tokenFor({ id: 'viewer-1', role: 'Viewer' });
        const health = await fetchBound(`${base}/tecp/health`, {
          headers: { Authorization: `Bearer ${viewer}` },
        });
        expect(health.status).toBe(200);
        const body = await health.json();
        expect(body.ok).toBe(true);
        expect(body.refreshReadOnly).toBe(true);
        expect(body.health.records.length).toBe(12);
        const mailbox = body.health.records.find((item) => item.id === 'chatgpt-mailbox');
        expect(mailbox.details.persistentChatgptSession).toBe(false);
        const slot = body.health.records.find((item) => item.id === 'cursor-slot-1');
        expect(slot.details.providerSessionState).not.toBe('ACTIVE_VERIFIED');
        const serialized = JSON.stringify(body);
        expect(serialized.includes('ghp_')).toBe(false);
        expect(serialized.includes('lin_api_')).toBe(false);

        const refreshed = await fetchBound(`${base}/tecp/health/refresh`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${viewer}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        expect(refreshed.status).toBe(200);
        const refreshedBody = await refreshed.json();
        expect(refreshedBody.refreshReadOnly).toBe(true);
        expect(refreshedBody.createdTask).toBe(false);
        expect(refreshedBody.dispatched).toBe(false);
        expect(refreshedBody.mutatedExternal).toBe(false);
        expect(refreshedBody.spent).toBe(false);
        expect(refreshedBody.health.records[0].history.length).toBeGreaterThan(0);

        const one = await fetchBound(`${base}/tecp/health/refresh`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${viewer}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ connectionId: 'tecp-core' }),
        });
        expect(one.status).toBe(200);
        expect((await one.json()).health.records).toHaveLength(1);
      });
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('fail-closes reconnect without Owner identity and never fabricates success', async () => {
    process.env.TECP_OWNER_USER_ID = 'owner-42';
    const dir = trackTempRoot(await fsp.mkdtemp(path.join(os.tmpdir(), 'tecp-s5-reconn-')));
    process.env.TECP_S5_TASK_MANAGER_DATA_DIR = dir;
    process.env.TECP_S5_OFFLINE_FIXTURE = '1';
    try {
      await withServer(async (base) => {
        const admin = await fetchBound(`${base}/tecp/health/reconnect`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokenFor({ id: 'admin-1', role: 'admin' })}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ connectionId: 'github', action: 'RECONNECT', decisionId: 'r1' }),
        });
        expect(admin.status).toBe(403);

        const owner = await fetchBound(`${base}/tecp/health/reconnect`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokenFor({ id: 'owner-42', role: 'admin' })}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ connectionId: 'chatgpt-mailbox', action: 'RECONNECT', decisionId: 'r2' }),
        });
        expect(owner.status).toBe(409);
        const body = await owner.json();
        expect(body.reconnectPerformed).toBe(false);
        expect(body.code).toBe('MAILBOX_EVIDENCE_REFRESH_ONLY');
        expect(body.spent).toBe(false);
        expect(body.health.records).toHaveLength(12);

        const github = await fetchBound(`${base}/tecp/health/reconnect`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokenFor({ id: 'owner-42', role: 'admin' })}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ connectionId: 'github', action: 'RECONNECT', decisionId: 'r3' }),
        });
        expect(github.status).toBe(409);
        const githubBody = await github.json();
        expect(githubBody.reconnectPerformed).toBe(false);
        expect(githubBody.code).not.toBe('REPROBE_EXISTING_EVIDENCE_ONLY');
        expect(['GITHUB_CREDENTIAL_CUSTODY_ABSENT', 'ROOT_BRIDGE_REPROBE_UNAVAILABLE', 'ROOT_BRIDGE_REPROBE_FAILED', 'BRIDGE_HELPER_ABSENT']).toContain(githubBody.code);
        expect(githubBody.health.records).toHaveLength(12);
      });
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('sets managementAvailable only for the current bound Owner session', async () => {
    process.env.TECP_OWNER_USER_ID = 'owner-42';
    const dir = trackTempRoot(await fsp.mkdtemp(path.join(os.tmpdir(), 'tecp-s5-mgmt-')));
    process.env.TECP_S5_TASK_MANAGER_DATA_DIR = dir;
    process.env.TECP_S5_OFFLINE_FIXTURE = '1';
    try {
      await withServer(async (base) => {
        const owner = await fetchBound(`${base}/tecp/observation`, {
          headers: { Authorization: `Bearer ${tokenFor({ id: 'owner-42', role: 'admin' })}` },
        });
        expect(owner.status).toBe(200);
        expect((await owner.json()).managementAvailable).toBe(true);
        const nonOwner = await fetchBound(`${base}/tecp/observation`, {
          headers: { Authorization: `Bearer ${tokenFor({ id: '00cfd3f0-4fe7-4da0-bc53-548c72565860', role: 'user' })}` },
        });
        expect(nonOwner.status).toBe(200);
        expect((await nonOwner.json()).managementAvailable).toBe(false);
      });
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('denies Non-Owner mailbox poll and ingest independently of UI visibility', async () => {
    process.env.TECP_OWNER_USER_ID = 'owner-42';
    const dir = trackTempRoot(await fsp.mkdtemp(path.join(os.tmpdir(), 'tecp-s5-poll-')));
    process.env.TECP_S5_TASK_MANAGER_DATA_DIR = dir;
    process.env.TECP_S5_OFFLINE_FIXTURE = '1';
    try {
      await withServer(async (base) => {
        const nonOwner = tokenFor({ id: '00cfd3f0-4fe7-4da0-bc53-548c72565860', role: 'user' });
        const poll = await fetchBound(`${base}/tecp/mailbox/poll`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${nonOwner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        expect(poll.status).toBe(403);
        expect((await poll.json()).code).toBe('INSUFFICIENT_PERMISSIONS');
        const ingest = await fetchBound(`${base}/tecp/mailbox/ingest`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${nonOwner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ requestId: 'r1', author: 'sepehrraeisi', body: '{}' }),
        });
        expect(ingest.status).toBe(403);
        expect((await ingest.json()).code).toBe('INSUFFICIENT_PERMISSIONS');
        const observation = await fetchBound(`${base}/tecp/observation`, {
          headers: { Authorization: `Bearer ${nonOwner}` },
        });
        expect(observation.status).toBe(200);
        const refresh = await fetchBound(`${base}/tecp/health/refresh`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${nonOwner}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        expect(refresh.status).toBe(200);
      });
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects invalid sessions', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    await withServer(async (base) => {
      const res = await fetchBound(`${base}/tecp/observation`, {
        headers: { Authorization: `Bearer ${tokenFor({ id: 'owner-42', role: 'admin' })}` },
      });
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.code).toBe('SESSION_INVALID');
    });
  });

  it('returns 401 on TECP observation, health, owner, manage, poll, ingest, and reconnect without a real token', async () => {
    await withServer(async (base) => {
      const routes = [
        ['GET', '/tecp/observation'],
        ['GET', '/tecp/health'],
        ['GET', '/tecp/session/owner'],
        ['POST', '/tecp/manage/tasks'],
        ['POST', '/tecp/manage/authorize'],
        ['POST', '/tecp/mailbox/poll'],
        ['POST', '/tecp/mailbox/ingest'],
        ['POST', '/tecp/health/reconnect'],
        ['POST', '/tecp/health/refresh'],
      ];
      for (const [method, route] of routes) {
        const res = await fetchBound(`${base}${route}`, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: method === 'POST' ? JSON.stringify({}) : undefined,
        });
        expect(res.status).toBe(401);
      }
    });
  });

  it('denies Non-Owner Owner-session confirmation and management operations while observation and refresh remain available', async () => {
    process.env.TECP_OWNER_USER_ID = 'owner-42';
    const dir = trackTempRoot(await fsp.mkdtemp(path.join(os.tmpdir(), 'tecp-s5-nonowner-matrix-')));
    process.env.TECP_S5_TASK_MANAGER_DATA_DIR = dir;
    process.env.TECP_S5_OFFLINE_FIXTURE = '1';
    try {
      await withServer(async (base) => {
        const nonOwner = tokenFor({ id: '00cfd3f0-4fe7-4da0-bc53-548c72565860', role: 'user' });
        const headers = { Authorization: `Bearer ${nonOwner}`, 'Content-Type': 'application/json' };
        const ownerSession = await fetchBound(`${base}/tecp/session/owner`, { headers });
        expect(ownerSession.status).toBe(403);
        const denied = [
          ['/tecp/manage/tasks', { action: 'CREATE', decisionId: 'n1', goal: 'denied' }],
          ['/tecp/manage/authorize', { action: 'AUTHORIZE', decisionId: 'n2', taskId: 't1' }],
          ['/tecp/manage/dispatch', { action: 'DISPATCH', decisionId: 'n3', taskId: 't1' }],
          ['/tecp/manage/accept', { action: 'ACCEPT', decisionId: 'n4', taskId: 't1' }],
          ['/tecp/manage/reject', { action: 'REJECT', decisionId: 'n5', taskId: 't1' }],
          ['/tecp/health/reconnect', { connectionId: 'github', action: 'RECONNECT', decisionId: 'n6' }],
          ['/tecp/mailbox/poll', {}],
          ['/tecp/mailbox/ingest', { requestId: 'n7', author: 'sepehrraeisi', body: '{}' }],
        ];
        for (const [route, body] of denied) {
          const res = await fetchBound(`${base}${route}`, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
          });
          expect(res.status).toBe(403);
        }
        const observation = await fetchBound(`${base}/tecp/observation`, { headers });
        expect(observation.status).toBe(200);
        expect((await observation.json()).managementAvailable).toBe(false);
        const refresh = await fetchBound(`${base}/tecp/health/refresh`, {
          method: 'POST',
          headers,
          body: JSON.stringify({}),
        });
        expect(refresh.status).toBe(200);
      });
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});
