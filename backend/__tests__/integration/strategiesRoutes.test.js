/**
 * Strategies routes — authn/authz, happy path, not-found, fail-closed.
 * AI generation is mocked via service fallback. Disposable strategies table fixture.
 * @jest-environment node
 */
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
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

jest.unstable_mockModule('../../services/ai.js', () => ({
  aiService: {
    askArtemis: jest.fn(async () => {
      throw new Error('AI disabled in tests');
    }),
  },
}));

const { default: app } = await import('../../server.js');
const { query } = await import('../../database/db.js');

const SUFFIX = crypto.randomUUID().slice(0, 8);

async function createAuthedUser(role) {
  const inserted = await query(
    `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
     VALUES ($1, $2, 'hashed', $3, $4, TRUE) RETURNING id`,
    [`stg-${role}-${SUFFIX}@titangold.test`, `stg_${role}_${SUFFIX}`, `Stg ${role}`, role],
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

describe('strategies routes', () => {
  let admin;
  let user;
  let strategyId;

  beforeAll(async () => {
    await query(`
      CREATE TABLE IF NOT EXISTS strategies (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name VARCHAR(255) NOT NULL,
        type VARCHAR(100) NOT NULL,
        agents INTEGER DEFAULT 0,
        status VARCHAR(50) DEFAULT 'inactive',
        roi NUMERIC DEFAULT 0,
        win_rate NUMERIC DEFAULT 0,
        trades INTEGER DEFAULT 0,
        sharpe NUMERIC DEFAULT 0,
        max_drawdown NUMERIC DEFAULT 0,
        rank VARCHAR(10) DEFAULT 'N',
        chart_data JSONB DEFAULT '[]'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    admin = await createAuthedUser('admin');
    user = await createAuthedUser('user');
  }, 30000);

  afterAll(async () => {
    for (const fixture of [admin, user]) {
      if (!fixture?.userId) continue;
      await query('DELETE FROM strategies WHERE user_id = $1', [fixture.userId]).catch(() => {});
      await query('DELETE FROM user_sessions WHERE user_id = $1', [fixture.userId]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [fixture.userId]).catch(() => {});
    }
  }, 30000);

  it('GET /api/v1/strategies without auth returns 401', async () => {
    const response = await request(app).get('/api/v1/strategies');
    expect(response.status).toBe(401);
  });

  it('GET /api/v1/strategies returns strategy list', async () => {
    const response = await request(app)
      .get('/api/v1/strategies')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    expect(response.body).toEqual(expect.any(Array));
  });

  it('POST /api/v1/strategies is forbidden for plain users', async () => {
    const response = await request(app)
      .post('/api/v1/strategies')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ name: 'Nope', type: 'Custom' });
    expect(response.status).toBe(403);
  });

  it('POST /api/v1/strategies creates a strategy', async () => {
    const response = await request(app)
      .post('/api/v1/strategies')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: `stg-${SUFFIX}`, type: 'Custom' });
    expect(response.status).toBe(201);
    expect(response.body).toEqual(expect.any(Array));
    const created = response.body.find((row) => row.name === `stg-${SUFFIX}`);
    expect(created).toBeDefined();
    strategyId = created.id;
  });

  it('PUT /api/v1/strategies/:strategyId updates a strategy', async () => {
    const response = await request(app)
      .put(`/api/v1/strategies/${strategyId}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: `stg-upd-${SUFFIX}`, type: 'Trend' });
    expect(response.status).toBe(200);
  });

  it('POST /api/v1/strategies/:strategyId/toggle flips status', async () => {
    const response = await request(app)
      .post(`/api/v1/strategies/${strategyId}/toggle`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
  });

  it('POST /api/v1/strategies/:strategyId/copy duplicates a strategy', async () => {
    const response = await request(app)
      .post(`/api/v1/strategies/${strategyId}/copy`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
  });

  it('POST /api/v1/strategies/:strategyId/toggle fails closed for unknown id', async () => {
    const response = await request(app)
      .post('/api/v1/strategies/00000000-0000-0000-0000-000000000000/toggle')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(500);
    expect(response.body.error).toEqual(expect.any(String));
  });

  it('POST /api/v1/strategies/ai-generate creates a fallback strategy without live AI', async () => {
    const response = await request(app)
      .post('/api/v1/strategies/ai-generate')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(201);
  });

  it('POST /api/v1/strategies/group-backtest returns pending placeholder', async () => {
    const response = await request(app)
      .post('/api/v1/strategies/group-backtest')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ strategyIds: [strategyId] });
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('pending');
  });

  it('POST /api/v1/strategies/optimize-all returns pending placeholder', async () => {
    const response = await request(app)
      .post('/api/v1/strategies/optimize-all')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('pending');
  });

  it('POST /api/v1/strategies/allocate-portfolio echoes allocations', async () => {
    const response = await request(app)
      .post('/api/v1/strategies/allocate-portfolio')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ allocations: { BTC: 50 } });
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('success');
  });

  it('GET /api/v1/strategies/export/all returns CSV', async () => {
    const response = await request(app)
      .get('/api/v1/strategies/export/all')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toMatch(/text\/csv/);
    expect(response.text).toContain('Name,Type,Status');
  });

  it('GET /api/v1/strategies/unknown-path returns 404', async () => {
    const response = await request(app)
      .get('/api/v1/strategies/unknown-path/extra')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(404);
  });
});
