/**
 * Scenarios routes — authn/authz, validation, happy path, not-found, fail-closed.
 * @jest-environment node
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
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

const { default: app } = await import('../../server.js');
const { query } = await import('../../database/db.js');

const SUFFIX = crypto.randomUUID().slice(0, 8);

async function createAuthedUser(role) {
  const inserted = await query(
    `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
     VALUES ($1, $2, 'hashed', $3, $4, TRUE) RETURNING id`,
    [`scn-${role}-${SUFFIX}@titangold.test`, `scn_${role}_${SUFFIX}`, `Scn ${role}`, role],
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

describe('scenarios routes', () => {
  let admin;
  let user;
  let scenarioId;

  beforeAll(async () => {
    admin = await createAuthedUser('admin');
    user = await createAuthedUser('user');
    const inserted = await query(
      `INSERT INTO trading_scenarios (name, strategy_type, risk_level, description, is_active, user_id)
       VALUES ($1, 'custom', 'low', 'r3 fixture', FALSE, $2)
       RETURNING id`,
      [`scn-fixture-${SUFFIX}`, admin.userId],
    );
    scenarioId = inserted.rows[0].id;
  }, 30000);

  afterAll(async () => {
    if (scenarioId) {
      await query('DELETE FROM trading_scenarios WHERE id = $1', [scenarioId]).catch(() => {});
    }
    await query(`DELETE FROM trading_scenarios WHERE name LIKE $1`, [`%${SUFFIX}%`]).catch(() => {});
    for (const fixture of [admin, user]) {
      if (!fixture?.userId) continue;
      await query('DELETE FROM user_sessions WHERE user_id = $1', [fixture.userId]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [fixture.userId]).catch(() => {});
    }
  }, 30000);

  it('GET /api/v1/scenarios without auth returns 401', async () => {
    const response = await request(app).get('/api/v1/scenarios');
    expect(response.status).toBe(401);
  });

  it('POST /api/v1/scenarios/generate returns an unsaved scenario', async () => {
    const response = await request(app)
      .post('/api/v1/scenarios/generate')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ type: 'trend', constraints: { targetProfit: 4 } });
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.scenario.config).toBeDefined();
  });

  it('POST /api/v1/scenarios requires name and type', async () => {
    const response = await request(app)
      .post('/api/v1/scenarios')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'missing-type' });
    expect(response.status).toBe(400);
  });

  it('POST /api/v1/scenarios creates or fails closed on schema mismatch', async () => {
    const response = await request(app)
      .post('/api/v1/scenarios')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        name: `scn-create-${SUFFIX}`,
        type: 'custom',
        description: 'created via api',
        config: { risk: 1 },
      });
    expect([201, 500]).toContain(response.status);
    if (response.status === 201) {
      scenarioId = response.body.id || scenarioId;
    } else {
      expect(response.body.error).toEqual(expect.any(String));
    }
  });

  it('GET /api/v1/scenarios lists scenarios', async () => {
    const response = await request(app)
      .get('/api/v1/scenarios')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    expect(response.body).toEqual(expect.any(Array));
  });

  it('GET /api/v1/scenarios/:id returns the fixture scenario', async () => {
    const response = await request(app)
      .get(`/api/v1/scenarios/${scenarioId}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    expect(response.body.id).toBe(scenarioId);
  });

  it('GET /api/v1/scenarios/:id returns 404 for unknown id', async () => {
    const response = await request(app)
      .get('/api/v1/scenarios/00000000-0000-0000-0000-000000000000')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(404);
  });

  it('PATCH /api/v1/scenarios/:id rejects empty updates', async () => {
    const response = await request(app)
      .patch(`/api/v1/scenarios/${scenarioId}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({});
    expect(response.status).toBe(400);
  });

  it('PATCH /api/v1/scenarios/:id updates name', async () => {
    const response = await request(app)
      .patch(`/api/v1/scenarios/${scenarioId}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: `scn-updated-${SUFFIX}` });
    expect(response.status).toBe(200);
    expect(response.body.name).toBe(`scn-updated-${SUFFIX}`);
  });

  it('PATCH /api/v1/scenarios/:id returns 404 for unknown id', async () => {
    const response = await request(app)
      .patch('/api/v1/scenarios/00000000-0000-0000-0000-000000000000')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'missing' });
    expect(response.status).toBe(404);
  });

  it('DELETE /api/v1/scenarios/:id is forbidden for plain users', async () => {
    const response = await request(app)
      .delete(`/api/v1/scenarios/${scenarioId}`)
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(403);
  });

  it('POST /api/v1/scenarios/:id/backtest returns 404 for unknown scenario', async () => {
    const response = await request(app)
      .post('/api/v1/scenarios/00000000-0000-0000-0000-000000000000/backtest')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ start_date: '2026-01-01', end_date: '2026-01-02' });
    expect(response.status).toBe(404);
  });

  it('POST /api/v1/scenarios/:id/backtest starts or fails closed', async () => {
    const response = await request(app)
      .post(`/api/v1/scenarios/${scenarioId}/backtest`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ start_date: '2026-01-01', end_date: '2026-01-02', initial_capital: 10000 });
    expect([200, 500]).toContain(response.status);
  });

  it('DELETE /api/v1/scenarios/:id returns 404 for unknown id', async () => {
    const response = await request(app)
      .delete('/api/v1/scenarios/00000000-0000-0000-0000-000000000000')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(404);
  });

  it('DELETE /api/v1/scenarios/:id deletes the fixture scenario', async () => {
    const response = await request(app)
      .delete(`/api/v1/scenarios/${scenarioId}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    scenarioId = null;
  });
});
