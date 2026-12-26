/**
 * @jest-environment node
 */
import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals';
import express from 'express';
import http from 'node:http';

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

function tokenFor(user) {
  return Buffer.from(JSON.stringify(user), 'utf8').toString('base64url');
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
    await new Promise((resolve) => server.close(resolve));
  }
}

describe('TECP Control Center security boundary', () => {
  const originalOwner = process.env.TECP_OWNER_USER_ID;
  const originalDir = process.env.TECP_S5_TASK_MANAGER_DATA_DIR;

  beforeEach(() => {
    mockQuery.mockReset();
    mockQuery.mockResolvedValue({ rows: [{ token: 'ok' }] });
    delete process.env.TECP_OWNER_USER_ID;
    delete process.env.TECP_S5_TASK_MANAGER_DATA_DIR;
    delete process.env.TECP_TASK_MANAGER_DATA_DIR;
  });

  afterEach(() => {
    if (originalOwner === undefined) delete process.env.TECP_OWNER_USER_ID;
    else process.env.TECP_OWNER_USER_ID = originalOwner;
    if (originalDir === undefined) delete process.env.TECP_S5_TASK_MANAGER_DATA_DIR;
    else process.env.TECP_S5_TASK_MANAGER_DATA_DIR = originalDir;
  });

  it('requires authentication for observation', async () => {
    await withServer(async (base) => {
      const res = await fetch(`${base}/tecp/observation`);
      expect(res.status).toBe(401);
    });
  });

  it('allows read-only observation for an authenticated valid session', async () => {
    await withServer(async (base) => {
      const res = await fetch(`${base}/tecp/observation`, {
        headers: { Authorization: `Bearer ${tokenFor({ id: 'viewer-1', role: 'Viewer' })}` },
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.projection.fiveSlotCapacity).toBe(5);
      expect(body.liveBridgeEstablished).toBe(false);
    });
  });

  it('fail-closes management when Owner identity is unresolved', async () => {
    await withServer(async (base) => {
      const res = await fetch(`${base}/tecp/manage/tasks`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenFor({ id: 'admin-1', role: 'Admin' })}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'CREATE', decisionId: 'd1' }),
      });
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.code).toBe('OWNER_IDENTITY_UNRESOLVED');
    });
  });

  it('rejects Admin role without Owner identity binding', async () => {
    process.env.TECP_OWNER_USER_ID = 'owner-42';
    await withServer(async (base) => {
      const res = await fetch(`${base}/tecp/manage/stop`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenFor({ id: 'admin-1', role: 'Admin' })}`,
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
      const res = await fetch(`${base}/tecp/manage/tasks`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenFor({ id: 'owner-42', role: 'Admin' })}`,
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

  it('rejects invalid sessions', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    await withServer(async (base) => {
      const res = await fetch(`${base}/tecp/observation`, {
        headers: { Authorization: `Bearer ${tokenFor({ id: 'owner-42', role: 'Admin' })}` },
      });
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.code).toBe('SESSION_INVALID');
    });
  });
});
