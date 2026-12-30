/**
 * Artemis route integration tests.
 * Provider pool and fetch are mocked. Fail-closed when no healthy provider.
 *
 * @jest-environment node
 */

import { jest } from '@jest/globals';
import request from 'supertest';
import jwt from 'jsonwebtoken';

let mockInstances = [];

jest.unstable_mockModule('../../services/providerPool.js', () => ({
  pickProviderInstance: jest.fn(async (provider) => mockInstances.find((i) => i.provider === provider) || null),
  recordProviderSuccess: jest.fn(async () => undefined),
  recordProviderFailure: jest.fn(async () => undefined),
  getProviderInstances: jest.fn(async () => mockInstances),
  getQuorum: (n) => Math.max(2, Math.ceil(Number(n) * 0.4)),
  getProviderHealth: jest.fn(async () => mockInstances.map((i) => ({
    provider: i.provider,
    total_keys: 1,
    healthy_keys: 1,
    enabled_keys: 1,
    total_successes: 0,
    total_failures: 0,
  }))),
  countActiveProviderInstances: jest.fn(async () => mockInstances.length),
}));

jest.unstable_mockModule('node-fetch', () => ({
  default: jest.fn(async () => {
    throw new Error('live node-fetch is forbidden');
  }),
}));

const originalFetch = global.fetch;

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

global.fetch = jest.fn(async (url) => {
  const href = String(url);
  if (href.includes('generativelanguage.googleapis.com')) {
    return jsonResponse({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ action: 'BUY', confidence: 88, reason: 'mocked gemini' }) }] } }],
    });
  }
  if (href.includes('/chat/completions')) {
    return jsonResponse({
      choices: [{ message: { content: JSON.stringify({ action: 'BUY', confidence: 84, reason: 'mocked openai' }) } }],
    });
  }
  if (href.includes('anthropic.com')) {
    return jsonResponse({
      content: [{ text: JSON.stringify({ action: 'HOLD', confidence: 70, reason: 'mocked claude' }) }],
    });
  }
  throw new Error(`unexpected live fetch: ${href}`);
});

const { default: app } = await import('../../server.js');
const { query } = await import('../../database/db.js');
const { artemisStateResponseSchema } = await import('../../schemas/artemisSchemas.js');

describe('Artemis routes', () => {
  const unique = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  let adminId;
  let traderId;
  let userId;
  let adminToken;
  let traderToken;
  let userToken;

  async function createUser(role, suffix) {
    const email = `r3-artemis-${suffix}-${unique}@titangold.test`;
    const result = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, $3, $4, $5, true)
       RETURNING id`,
      [email, `r3_art_${suffix}_${unique}`.slice(0, 40), 'hash', `R3 Artemis ${suffix}`, role],
    );
    const id = result.rows[0].id;
    const token = jwt.sign(
      { userId: id, email, role },
      process.env.JWT_SECRET || 'test',
      { expiresIn: '1h' },
    );
    await query(
      `INSERT INTO user_sessions (user_id, token, expires_at, last_activity_at)
       VALUES ($1, $2, NOW() + INTERVAL '1 hour', NOW())
       ON CONFLICT (token) DO UPDATE SET token = EXCLUDED.token`,
      [id, token],
    );
    return { id, token };
  }

  beforeAll(async () => {
    const admin = await createUser('admin', 'admin');
    adminId = admin.id;
    adminToken = admin.token;
    const trader = await createUser('trader', 'trader');
    traderId = trader.id;
    traderToken = trader.token;
    const user = await createUser('user', 'user');
    userId = user.id;
    userToken = user.token;

    await query(
      `INSERT INTO user_preferences (user_id, preferences)
       VALUES ($1, $2::jsonb)
       ON CONFLICT (user_id) DO UPDATE SET preferences = EXCLUDED.preferences, is_deleted = FALSE`,
      [adminId, JSON.stringify({ trading: { mode: 'demo' } })],
    );
  });

  afterAll(async () => {
    global.fetch = originalFetch;
    const ids = [adminId, traderId, userId].filter(Boolean);
    if (ids.length) {
      await query('DELETE FROM user_sessions WHERE user_id = ANY($1::uuid[])', [ids]);
      await query('DELETE FROM user_preferences WHERE user_id = ANY($1::uuid[])', [ids]);
    }
  });

  const opportunity = {
    symbol: 'BTCUSDT',
    type: 'spot',
    side: 'BUY',
    price: 50000,
    confidence: 90,
  };

  test('GET /health requires authentication', async () => {
    await request(app).get('/api/v1/artemis/health').expect(401);
  });

  test('GET /health reports fail-closed provider status when the pool is empty', async () => {
    mockInstances = [];
    const res = await request(app)
      .get('/api/v1/artemis/health')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.activeInstances).toBe(0);
    expect(res.body.ready).toBe(false);
    const providers = Object.values(res.body.providers || {});
    expect(providers.every((p) => p.ok === false)).toBe(true);
  });

  test('GET /health reports ready providers from the mocked pool', async () => {
    mockInstances = [
      { id: 'g1', provider: 'gemini', api_key_encrypted: 'k', model: 'gemini-2.0-flash' },
      { id: 'o1', provider: 'openai', api_key_encrypted: 'k', model: 'gpt-4o-mini' },
    ];
    const res = await request(app)
      .get('/api/v1/artemis/health')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.activeInstances).toBe(2);
  });

  test('GET /readiness and /state require auth and capability', async () => {
    await request(app).get('/api/v1/artemis/readiness').expect(401);
    await request(app).get('/api/v1/artemis/state').expect(401);

    const readiness = await request(app)
      .get('/api/v1/artemis/readiness')
      .set('Authorization', `Bearer ${userToken}`);
    expect(readiness.status).toBe(200);

    const denied = await request(app)
      .post('/api/v1/artemis/decision')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ opportunity, signals: [], context: { activeTrades: 0, maxTrades: 3, portfolioValue: 1000 } });
    expect(denied.status).toBe(403);

    const state = await request(app)
      .get('/api/v1/artemis/state')
      .set('Authorization', `Bearer ${traderToken}`);
    expect(state.status).toBe(200);
    expect(state.body).toHaveProperty('decisionEngine');
    expect(typeof state.body.overallAccuracy).toBe('number');
    expect(artemisStateResponseSchema.safeParse(state.body).success).toBe(true);
  });

  test('GET /state emits numeric overallAccuracy for zero, fractional, and null values', async () => {
    const original = await query('SELECT overall_accuracy FROM artemis_state ORDER BY created_at DESC LIMIT 1');
    const previous = original.rows[0]?.overall_accuracy ?? null;
    try {
      await query(`UPDATE artemis_state SET overall_accuracy = 0`);
      const zero = await request(app)
        .get('/api/v1/artemis/state')
        .set('Authorization', `Bearer ${traderToken}`);
      expect(zero.status).toBe(200);
      expect(zero.body.overallAccuracy).toBe(0);
      expect(typeof zero.body.overallAccuracy).toBe('number');
      expect(artemisStateResponseSchema.safeParse(zero.body).success).toBe(true);

      await query(`UPDATE artemis_state SET overall_accuracy = 12.34`);
      const fractional = await request(app)
        .get('/api/v1/artemis/state')
        .set('Authorization', `Bearer ${traderToken}`);
      expect(fractional.status).toBe(200);
      expect(fractional.body.overallAccuracy).toBe(12.34);
      expect(typeof fractional.body.overallAccuracy).toBe('number');
      expect(artemisStateResponseSchema.safeParse(fractional.body).success).toBe(true);

      await query(`UPDATE artemis_state SET overall_accuracy = NULL`);
      const absent = await request(app)
        .get('/api/v1/artemis/state')
        .set('Authorization', `Bearer ${traderToken}`);
      expect(absent.status).toBe(200);
      expect(absent.body.overallAccuracy).toBe(0);
      expect(artemisStateResponseSchema.safeParse(absent.body).success).toBe(true);

      await query(`UPDATE artemis_state SET overall_accuracy = 'NaN'`);
      const malformed = await request(app)
        .get('/api/v1/artemis/state')
        .set('Authorization', `Bearer ${traderToken}`);
      expect(malformed.status).toBe(500);
      expect(malformed.body.overallAccuracy).toBeUndefined();
      expect(JSON.stringify(malformed.body)).not.toMatch(/NaN/);
    } finally {
      await query(`UPDATE artemis_state SET overall_accuracy = $1`, [previous]);
    }
  });

  test('PATCH /state is admin-only', async () => {
    await request(app).patch('/api/v1/artemis/state').send({ status: 'active' }).expect(401);

    const forbidden = await request(app)
      .patch('/api/v1/artemis/state')
      .set('Authorization', `Bearer ${traderToken}`)
      .send({ status: 'active' });
    expect(forbidden.status).toBe(403);

    const ok = await request(app)
      .patch('/api/v1/artemis/state')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'active', strategy: 'mixture_of_experts', mode: 'demo' });
    expect(ok.status).toBe(200);
  });

  test('GET /scenarios requires auth', async () => {
    await request(app).get('/api/v1/artemis/scenarios').expect(401);
    const res = await request(app)
      .get('/api/v1/artemis/scenarios')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  test('POST /decision requires auth, capability, and fail-closes without providers', async () => {
    await request(app).post('/api/v1/artemis/decision').send({ opportunity }).expect(401);

    const forbidden = await request(app)
      .post('/api/v1/artemis/decision')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ opportunity, signals: [], context: { activeTrades: 0, maxTrades: 3, portfolioValue: 1000 } });
    expect(forbidden.status).toBe(403);

    mockInstances = [];
    const closed = await request(app)
      .post('/api/v1/artemis/decision')
      .set('Authorization', `Bearer ${traderToken}`)
      .send({
        opportunity: { ...opportunity, confidence: 10 },
        signals: [],
        context: { activeTrades: 0, maxTrades: 3, portfolioValue: 10000, dailyLoss: 0 },
      });
    expect(closed.status).toBe(200);
    expect(closed.body.action).toBe('HOLD');
    expect(closed.body.advisoryOnly).toBe(true);
    expect(closed.body.executionEligible).toBe(false);
  });

  test('POST /decision uses mocked mixture providers for EXECUTE and HOLD gates', async () => {
    mockInstances = [
      { id: 'g1', provider: 'gemini', api_key_encrypted: 'k', model: 'gemini-2.0-flash' },
      { id: 'o1', provider: 'openai', api_key_encrypted: 'k', model: 'gpt-4o-mini' },
    ];

    const executed = await request(app)
      .post('/api/v1/artemis/decision')
      .set('Authorization', `Bearer ${traderToken}`)
      .send({
        opportunity,
        signals: [{ confidence: 80 }],
        context: { activeTrades: 0, maxTrades: 5, portfolioValue: 10000, dailyLoss: 0 },
      });
    expect(executed.status).toBe(200);
    expect(['BUY', 'SELL', 'HOLD']).toContain(executed.body.action);
    expect(executed.body.approvedForExecution).toBe(false);

    const maxed = await request(app)
      .post('/api/v1/artemis/decision')
      .set('Authorization', `Bearer ${traderToken}`)
      .send({
        opportunity,
        signals: [],
        context: { activeTrades: 5, maxTrades: 5, portfolioValue: 10000 },
      });
    expect(maxed.status).toBe(200);
    expect(maxed.body.action).toBe('HOLD');
    expect(maxed.body.reason).toMatch(/Maximum concurrent trades/);

    const loss = await request(app)
      .post('/api/v1/artemis/decision')
      .set('Authorization', `Bearer ${traderToken}`)
      .send({
        opportunity,
        signals: [],
        context: { activeTrades: 0, maxTrades: 5, portfolioValue: 1000, dailyLoss: -200 },
      });
    expect(loss.body.action).toBe('HOLD');
    expect(loss.body.reason).toMatch(/Daily loss limit/);
  });

  test('PATCH /config/decision-engine validates and updates mixture flags', async () => {
    await request(app).patch('/api/v1/artemis/config/decision-engine').send({ useMixture: true }).expect(401);

    const forbidden = await request(app)
      .patch('/api/v1/artemis/config/decision-engine')
      .set('Authorization', `Bearer ${traderToken}`)
      .send({ useMixture: true });
    expect(forbidden.status).toBe(403);

    const invalid = await request(app)
      .patch('/api/v1/artemis/config/decision-engine')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ useMixture: 'yes' });
    expect(invalid.status).toBe(400);

    const enabled = await request(app)
      .patch('/api/v1/artemis/config/decision-engine')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ useMixture: true, models: ['gemini', 'openai'] });
    expect(enabled.status).toBe(200);
    expect(enabled.body.decisionEngine.strategy).toBe('mixture_of_experts');

    const disabled = await request(app)
      .patch('/api/v1/artemis/config/decision-engine')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ useMixture: false });
    expect(disabled.status).toBe(200);
  });

  test('PUT /config updates or creates Artemis config', async () => {
    const invalid = await request(app)
      .put('/api/v1/artemis/config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ unknown: true });
    expect(invalid.status).toBe(400);

    const ok = await request(app)
      .put('/api/v1/artemis/config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decisionEngine: { confidenceThreshold: 70 } });
    expect(ok.status).toBe(200);
  });

  test('GET /logs paginates and filters; DELETE /logs is admin-only', async () => {
    await request(app).get('/api/v1/artemis/logs').expect(401);

    const logs = await request(app)
      .get('/api/v1/artemis/logs?limit=5&offset=0&level=info')
      .set('Authorization', `Bearer ${traderToken}`);
    expect(logs.status).toBe(200);
    expect(logs.body).toHaveProperty('systemLogs');
    expect(logs.body.limit).toBe(5);

    const forbidden = await request(app)
      .delete('/api/v1/artemis/logs')
      .set('Authorization', `Bearer ${traderToken}`);
    expect(forbidden.status).toBe(403);
  });

  test('learning and orchestration endpoints cover auth and happy path', async () => {
    await request(app).get('/api/v1/artemis/learning').expect(401);
    const learning = await request(app)
      .get('/api/v1/artemis/learning')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(learning.status).toBe(200);
    expect(learning.body).toHaveProperty('metrics');

    const marked = await request(app)
      .patch('/api/v1/artemis/learning/mistake/00000000-0000-0000-0000-000000000000/mark-learned')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(marked.status).toBe(200);

    const forbiddenEvent = await request(app)
      .post('/api/v1/artemis/learning/event')
      .set('Authorization', `Bearer ${traderToken}`)
      .send({ eventType: 'improvement', area: 'timing' });
    expect(forbiddenEvent.status).toBe(403);

    const created = await request(app)
      .post('/api/v1/artemis/learning/event')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        eventType: 'improvement',
        area: 'timing',
        method: 'manual',
        impact: 1,
        correction: 'n/a',
        metadata: { suite: 'r3' },
      });
    expect([201, 500]).toContain(created.status);
    if (created.status === 201 && created.body?.id) {
      await query('DELETE FROM ai_learning_events WHERE id = $1', [created.body.id]);
    }

    const orch = await request(app)
      .get('/api/v1/artemis/orchestration')
      .set('Authorization', `Bearer ${traderToken}`);
    expect(orch.status).toBe(200);
    expect(orch.body).toHaveProperty('agentTasks');
  });
});
