/**
 * Arbitrage core analytical routes — authn/authz, no execution.
 * @jest-environment node
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';
process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://postgres@127.0.0.1:25435/titangold_test?sslmode=disable';
process.env.REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:26381';
process.env.DB_SSL = 'false';

const mockRunAgent = jest.fn();

const registryFns = {
  runAgent: mockRunAgent,
  getAgentService: jest.fn(),
  getAgentDetails: jest.fn(),
  executeAgentCommand: jest.fn(),
  getAgentDefaultConfig: jest.fn(),
  listAgentKeys: jest.fn(() => ['arbitrage']),
  hasAgent: jest.fn((key) => key === 'arbitrage'),
  prewarmAgents: jest.fn(async () => {}),
  checkAgentHealth: jest.fn(async () => ({ status: 'healthy' })),
  checkAllAgentsHealth: jest.fn(async () => ({})),
  getAgentHealthStatus: jest.fn(() => null),
  getAllAgentHealthStatus: jest.fn(() => ({})),
  isAgentHealthy: jest.fn(() => true),
  getHealthSummary: jest.fn(() => ({})),
  startPeriodicHealthChecks: jest.fn(),
  stopPeriodicHealthChecks: jest.fn(),
  disableUnhealthyAgent: jest.fn(),
  enableAgent: jest.fn(),
  getAgentVersion: jest.fn(),
  bumpAgentVersion: jest.fn(),
  incrementAgentVersion: jest.fn(),
  getAgentVersionHistory: jest.fn(),
  rollbackAgentVersion: jest.fn(),
  getDecisionsByVersion: jest.fn(),
  getAllAgentVersions: jest.fn(),
  recordDecisionVersion: jest.fn(),
};

jest.unstable_mockModule('../../services/agents/registry.js', () => ({
  ...registryFns,
  default: { ...registryFns },
}));

const { default: app } = await import('../../server.js');
const { query } = await import('../../database/db.js');

const SUFFIX = crypto.randomUUID().slice(0, 8);
let admin;
let trader;
let viewer;
let agentId;
let createdAgent = false;
let previousAgent = null;
let runId;

async function createAuthedUser(role) {
  const inserted = await query(
    `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
     VALUES ($1, $2, 'hashed', $3, $4, TRUE) RETURNING id`,
    [`arb-rt-${role}-${SUFFIX}@titangold.test`, `arb_rt_${role}_${SUFFIX}`, `Arb ${role}`, role],
  );
  const userId = inserted.rows[0].id;
  const token = jwt.sign({ userId }, process.env.JWT_SECRET, { expiresIn: '1h' });
  await query(
    `INSERT INTO user_sessions (user_id, token, expires_at, last_activity_at)
     VALUES ($1, $2, NOW() + INTERVAL '1 hour', NOW())`,
    [userId, token],
  );
  return { userId, token };
}

describe('arbitrage core routes', () => {
  beforeAll(async () => {
    admin = await createAuthedUser('admin');
    trader = await createAuthedUser('trader');
    viewer = await createAuthedUser('user');

    const existing = await query(`SELECT * FROM ai_agents WHERE agent_key = 'arbitrage' LIMIT 1`);
    if (existing.rows[0]) {
      previousAgent = existing.rows[0];
      agentId = existing.rows[0].id;
    } else {
      const inserted = await query(
        `INSERT INTO ai_agents (agent_key, name, type, status, config, is_enabled)
         VALUES ('arbitrage', 'Arb Route Fixture', 'arbitrage', 'active', $1::jsonb, TRUE)
         RETURNING id`,
        [JSON.stringify({ symbols: ['BTCUSDT'], settingsVersion: 1, monitoringState: 'active' })],
      );
      agentId = inserted.rows[0].id;
      createdAgent = true;
    }

    const decision = await query(
      `INSERT INTO ai_decisions (agent_id, user_id, decision_type, confidence, input_data, output_data, execution_time_ms, was_successful)
       VALUES ($1, $2, 'arbitrage_scan', 0.6, $3::jsonb, $4::jsonb, 25, TRUE)
       RETURNING id`,
      [
        agentId,
        admin.userId,
        JSON.stringify({ trigger: 'manual', config: { symbols: ['BTCUSDT'] } }),
        JSON.stringify({
          trigger: 'manual',
          candidates: [{ id: 'c1', symbol: 'BTCUSDT', spreadPct: 0.3, lifecycle: 'qualified' }],
          rejectedCandidates: [{ id: 'c2', symbol: 'ETHUSDT', rejectionReason: 'BELOW_MIN_PROFIT' }],
        }),
      ],
    );
    runId = decision.rows[0].id;
  }, 30000);

  afterAll(async () => {
    if (runId) {
      await query('DELETE FROM ai_decisions WHERE id = $1', [runId]).catch(() => {});
    }
    if (agentId) {
      await query(
        `DELETE FROM ai_decisions WHERE agent_id = $1 AND user_id = ANY($2::uuid[])`,
        [agentId, [admin?.userId, trader?.userId, viewer?.userId].filter(Boolean)],
      ).catch(() => {});
    }
    if (createdAgent && agentId) {
      await query('DELETE FROM ai_agents WHERE id = $1', [agentId]).catch(() => {});
    } else if (previousAgent) {
      await query(`UPDATE ai_agents SET config = $2::jsonb, status = $3 WHERE id = $1`, [
        previousAgent.id,
        JSON.stringify(previousAgent.config || {}),
        previousAgent.status,
      ]).catch(() => {});
    }
    for (const fixture of [admin, trader, viewer]) {
      if (!fixture?.userId) continue;
      await query('DELETE FROM user_sessions WHERE user_id = $1', [fixture.userId]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [fixture.userId]).catch(() => {});
    }
  });

  beforeEach(() => {
    mockRunAgent.mockResolvedValue({
      decision_type: 'arbitrage_scan',
      confidence: 0.5,
      candidates: [],
      rejectedCandidates: [],
    });
  });

  const base = () => `/api/v1/ai-agents/${agentId}/arbitrage`;

  it('returns 401 without a token and 400 for an invalid agent id', async () => {
    expect((await request(app).get(`${base()}/overview`)).status).toBe(401);
    const invalid = await request(app)
      .get('/api/v1/ai-agents/not-a-uuid/arbitrage/overview')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(invalid.status).toBe(400);
  });

  it('returns 404 for a missing arbitrage agent', async () => {
    const missing = await request(app)
      .get(`/api/v1/ai-agents/${crypto.randomUUID()}/arbitrage/overview`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(missing.status).toBe(404);
  });

  it('lets a viewer read overview, candidates, runs, detail, comparison, integrations, settings, and profit-risk', async () => {
    const auth = { Authorization: `Bearer ${viewer.token}` };
    const overview = await request(app).get(`${base()}/overview`).set(auth);
    expect(overview.status).toBe(200);
    expect(overview.body.ok).toBe(true);
    expect(overview.body.overview.product.executionSupported).toBe(false);

    const candidates = await request(app).get(`${base()}/candidates`).set(auth);
    expect(candidates.status).toBe(200);
    expect(Array.isArray(candidates.body.items)).toBe(true);

    const runs = await request(app).get(`${base()}/runs`).set(auth);
    expect(runs.status).toBe(200);

    const detail = await request(app).get(`${base()}/runs/${runId}`).set(auth);
    expect(detail.status).toBe(200);
    expect(detail.body.scanRun.runId).toBe(runId);

    const badDetail = await request(app).get(`${base()}/runs/not-a-uuid`).set(auth);
    expect(badDetail.status).toBe(400);

    const missingRun = await request(app).get(`${base()}/runs/${crypto.randomUUID()}`).set(auth);
    expect(missingRun.status).toBe(404);

    const compare = await request(app).get(`${base()}/runs/${runId}/compare`).set(auth);
    expect(compare.status).toBe(200);

    const integrations = await request(app).get(`${base()}/integrations`).set(auth);
    expect(integrations.status).toBe(200);
    expect(integrations.body.integrations.executionSupported).toBe(false);

    const settings = await request(app).get(`${base()}/settings`).set(auth);
    expect(settings.status).toBe(200);

    const profit = await request(app).get(`${base()}/profit-risk?runId=${runId}`).set(auth);
    expect(profit.status).toBe(200);
    expect(profit.body.analytics.executionSupported).toBe(false);

    const badProfit = await request(app).get(`${base()}/profit-risk?runId=bad`).set(auth);
    expect(badProfit.status).toBe(400);
  });

  it('forbids trader/viewer settings writes and allows admin updates with conflict/validation paths', async () => {
    const forbidden = await request(app)
      .put(`${base()}/settings`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ monitoredSymbols: ['BTCUSDT'], expectedVersion: 1 });
    expect(forbidden.status).toBe(403);

    const current = await request(app)
      .get(`${base()}/settings`)
      .set('Authorization', `Bearer ${admin.token}`);
    const version = current.body.settings.version || 1;

    const updated = await request(app)
      .put(`${base()}/settings`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        monitoredSymbols: ['BTCUSDT', 'ETHUSDT'],
        minimumNetSpreadBps: 30,
        assumedFeesBps: 10,
        assumedSlippageBps: 10,
        expectedVersion: version,
      });
    expect(updated.status).toBe(200);

    const conflict = await request(app)
      .put(`${base()}/settings`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ monitoredSymbols: ['BTCUSDT'], expectedVersion: 1 });
    expect(conflict.status).toBe(409);

    const invalid = await request(app)
      .put(`${base()}/settings`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ apiSecret: 'nope', monitoredSymbols: ['BTCUSDT'] });
    expect(invalid.status).toBe(400);
  });

  it('requires confirmation for scans, forbids viewers, and runs a mocked analytical scan', async () => {
    const unconfirmed = await request(app)
      .post(`${base()}/scan`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({});
    expect(unconfirmed.status).toBe(409);

    const viewerScan = await request(app)
      .post(`${base()}/scan`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ confirm: true });
    expect(viewerScan.status).toBe(403);

    const scanned = await request(app)
      .post(`${base()}/scan`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ confirm: true });
    expect(scanned.status).toBe(200);
    expect(scanned.body.execution?.side_effects_suppressed).toBe(true);
    expect(mockRunAgent).toHaveBeenCalled();
  });

  it('updates monitoring state for admin and rejects invalid payloads', async () => {
    const missing = await request(app)
      .post(`${base()}/monitoring-state`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({});
    expect(missing.status).toBe(400);

    const invalid = await request(app)
      .post(`${base()}/monitoring-state`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ monitoringState: 'nope' });
    expect(invalid.status).toBe(400);

    const paused = await request(app)
      .post(`${base()}/monitoring-state`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ monitoringState: 'paused' });
    expect(paused.status).toBe(200);

    const resumed = await request(app)
      .post(`${base()}/monitoring-state`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ monitoringState: 'active' });
    expect(resumed.status).toBe(200);
  });
});
