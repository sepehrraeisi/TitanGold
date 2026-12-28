/**
 * Autopilot route integration tests. Admin-only, fail-closed for other roles.
 *
 * @jest-environment node
 */

import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../../server.js';
import { query } from '../../database/db.js';

describe('Autopilot routes', () => {
  const unique = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  let adminId;
  let traderId;
  let adminToken;
  let traderToken;
  let agentId;
  let suggestionId;
  const agentKey = `r3_ap_rt_${unique}`.slice(0, 50);

  async function createUser(role, suffix) {
    const email = `r3-autopilot-${suffix}-${unique}@titangold.test`;
    const result = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, $3, $4, $5, true)
       RETURNING id`,
      [email, `r3_ap_${suffix}_${unique}`.slice(0, 40), 'hash', `R3 Autopilot ${suffix}`, role],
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

    const agent = await query(
      `INSERT INTO ai_agents (agent_key, name, type, status, config, is_enabled)
       VALUES ($1, $2, 'technical', 'active', $3::jsonb, true)
       RETURNING id`,
      [agentKey, `R3 AP Route ${unique}`, JSON.stringify({ confidence_threshold: 70 })],
    );
    agentId = agent.rows[0].id;
  });

  afterAll(async () => {
    if (agentId) {
      await query('DELETE FROM autopilot_actions WHERE agent_id = $1', [agentId]);
      await query('DELETE FROM ai_learning_events WHERE agent_id = $1', [agentId]);
      await query('DELETE FROM ai_agents WHERE id = $1', [agentId]);
    }
    const ids = [adminId, traderId].filter(Boolean);
    if (ids.length) {
      await query('DELETE FROM user_sessions WHERE user_id = ANY($1::uuid[])', [ids]);
    }
    await query(
      `UPDATE artemis_state
       SET autopilot_enabled = false, autopilot_fail_count = 0, updated_at = NOW()
       WHERE id = (SELECT id FROM artemis_state ORDER BY created_at DESC LIMIT 1)`,
    );
  });

  test('rejects missing tokens with 401 and non-admin roles with 403', async () => {
    await request(app).get('/api/v1/autopilot/status').expect(401);

    const forbidden = await request(app)
      .get('/api/v1/autopilot/status')
      .set('Authorization', `Bearer ${traderToken}`);
    expect(forbidden.status).toBe(403);
  });

  test('GET /status returns autopilot state for admin', async () => {
    const res = await request(app)
      .get('/api/v1/autopilot/status')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('enabled');
    expect(res.body).toHaveProperty('fail_count');
  });

  test('POST /enable and /disable toggle autopilot', async () => {
    const enabled = await request(app)
      .post('/api/v1/autopilot/enable')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(enabled.status).toBe(200);
    expect(enabled.body.success).toBe(true);

    const disabled = await request(app)
      .post('/api/v1/autopilot/disable')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(disabled.status).toBe(200);
    expect(disabled.body.message).toMatch(/disabled/i);
  });

  test('POST /enable fail-closes when the circuit breaker is open', async () => {
    await query(
      `UPDATE artemis_state
       SET autopilot_fail_count = 3
       WHERE id = (SELECT id FROM artemis_state ORDER BY created_at DESC LIMIT 1)`,
    );
    const res = await request(app)
      .post('/api/v1/autopilot/enable')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('CIRCUIT_BREAKER');

    await query(
      `UPDATE artemis_state
       SET autopilot_fail_count = 0
       WHERE id = (SELECT id FROM artemis_state ORDER BY created_at DESC LIMIT 1)`,
    );
  });

  test('GET /suggestions lists rows and supports filters', async () => {
    const inserted = await query(
      `INSERT INTO autopilot_actions (action_type, status, agent_id, new_config, reason, confidence, suggested_at)
       VALUES ('enhance', 'pending', $1, $2::jsonb, 'r3 route', 80, NOW())
       RETURNING id`,
      [agentId, JSON.stringify({ confidence_threshold: 75 })],
    );
    suggestionId = inserted.rows[0].id;

    const all = await request(app)
      .get('/api/v1/autopilot/suggestions')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(all.status).toBe(200);
    expect(all.body.count).toBeGreaterThanOrEqual(1);

    const filtered = await request(app)
      .get(`/api/v1/autopilot/suggestions?status=pending&agent_id=${agentId}&limit=10`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(filtered.status).toBe(200);
    expect(filtered.body.suggestions.some((row) => row.id === suggestionId)).toBe(true);
  });

  test('approve, reject, and rollback suggestion lifecycle', async () => {
    const missing = await request(app)
      .post('/api/v1/autopilot/suggestions/00000000-0000-0000-0000-000000000000/approve')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(missing.status).toBe(404);

    const approved = await request(app)
      .post(`/api/v1/autopilot/suggestions/${suggestionId}/approve`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(approved.status).toBe(200);
    expect(approved.body.success).toBe(true);

    const again = await request(app)
      .post(`/api/v1/autopilot/suggestions/${suggestionId}/approve`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(again.status).toBe(400);

    const rolled = await request(app)
      .post(`/api/v1/autopilot/suggestions/${suggestionId}/rollback`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(rolled.status).toBe(200);

    const rollbackAgain = await request(app)
      .post(`/api/v1/autopilot/suggestions/${suggestionId}/rollback`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(rollbackAgain.status).toBe(400);

    const rollbackMissing = await request(app)
      .post('/api/v1/autopilot/suggestions/00000000-0000-0000-0000-000000000000/rollback')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(rollbackMissing.status).toBe(404);

    const pending = await query(
      `INSERT INTO autopilot_actions (action_type, status, agent_id, new_config, reason, confidence)
       VALUES ('pause', 'pending', $1, $2::jsonb, 'reject me', 70)
       RETURNING id`,
      [agentId, JSON.stringify({ is_enabled: false })],
    );
    const rejected = await request(app)
      .post(`/api/v1/autopilot/suggestions/${pending.rows[0].id}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'manual override' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.success).toBe(true);
  });

  test('POST /run-once executes a cycle and fail-closes on circuit breaker', async () => {
    const ran = await request(app)
      .post('/api/v1/autopilot/run-once')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ hours_window: 24 });
    expect(ran.status).toBe(200);
    expect(ran.body.success).toBe(true);
    expect(ran.body).toHaveProperty('summary');

    await query(
      `UPDATE artemis_state
       SET autopilot_fail_count = 4
       WHERE id = (SELECT id FROM artemis_state ORDER BY created_at DESC LIMIT 1)`,
    );
    const blocked = await request(app)
      .post('/api/v1/autopilot/run-once')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(blocked.status).toBe(400);
    expect(blocked.body.code).toBe('CIRCUIT_BREAKER');
  });
});
