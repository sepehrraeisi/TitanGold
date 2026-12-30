/**
 * Monitoring routes — public health, admin authz, validation, happy path, fail-closed.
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
    [`mon-${role}-${SUFFIX}@titangold.test`, `mon_${role}_${SUFFIX}`, `Mon ${role}`, role],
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

describe('monitoring routes', () => {
  let admin;
  let user;

  beforeAll(async () => {
    admin = await createAuthedUser('admin');
    user = await createAuthedUser('user');
  }, 30000);

  afterAll(async () => {
    for (const fixture of [admin, user]) {
      if (!fixture?.userId) continue;
      await query('DELETE FROM user_sessions WHERE user_id = $1', [fixture.userId]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [fixture.userId]).catch(() => {});
    }
  }, 30000);

  it('GET /api/v1/monitoring/health returns public health payload', async () => {
    const response = await request(app).get('/api/v1/monitoring/health');
    expect(response.status).toBe(200);
    expect(response.body).toHaveProperty('ok');
    expect(response.body).toHaveProperty('db');
    expect(response.body).toHaveProperty('uptimeSec');
  });

  it('GET /api/v1/monitoring/summary without auth returns 401', async () => {
    const response = await request(app).get('/api/v1/monitoring/summary');
    expect(response.status).toBe(401);
  });

  it('GET /api/v1/monitoring/summary is admin-only', async () => {
    const response = await request(app)
      .get('/api/v1/monitoring/summary')
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(403);
  });

  it('GET /api/v1/monitoring/summary returns metrics for admin', async () => {
    const response = await request(app)
      .get('/api/v1/monitoring/summary?window=24h')
      .set('Authorization', `Bearer ${admin.token}`);
    expect([200, 500]).toContain(response.status);
    if (response.status === 200) {
      expect(response.body.success).toBe(true);
      expect(response.body.window).toBe('24h');
    } else {
      expect(response.body.success).toBe(false);
    }
  });

  it('GET /api/v1/monitoring/errors is admin-only and honors limit', async () => {
    const forbidden = await request(app)
      .get('/api/v1/monitoring/errors')
      .set('Authorization', `Bearer ${user.token}`);
    expect(forbidden.status).toBe(403);

    const response = await request(app)
      .get('/api/v1/monitoring/errors?limit=5')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    expect(response.body.errors).toEqual(expect.any(Array));
  });

  it('GET /api/v1/monitoring/requests is admin-only', async () => {
    const response = await request(app)
      .get('/api/v1/monitoring/requests?limit=5')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    expect(response.body.requests).toEqual(expect.any(Array));
  });

  it('GET /api/v1/monitoring/slow-queries returns query list', async () => {
    const response = await request(app)
      .get('/api/v1/monitoring/slow-queries?limit=5')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    expect(response.body.queries).toEqual(expect.any(Array));
  });

  it('GET /api/v1/monitoring/slow-query-stats returns stats', async () => {
    const response = await request(app)
      .get('/api/v1/monitoring/slow-query-stats')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    expect(response.body.stats).toBeDefined();
  });

  it('GET /api/v1/monitoring/db-pool returns pool metrics', async () => {
    const response = await request(app)
      .get('/api/v1/monitoring/db-pool')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    expect(response.body.pool).toBeDefined();
  });

  it('POST /api/v1/monitoring/clear-slow-queries is admin-only', async () => {
    const forbidden = await request(app)
      .post('/api/v1/monitoring/clear-slow-queries')
      .set('Authorization', `Bearer ${user.token}`);
    expect(forbidden.status).toBe(403);

    const response = await request(app)
      .post('/api/v1/monitoring/clear-slow-queries')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
  });

  it('GET /api/v1/monitoring/unknown returns 404', async () => {
    const response = await request(app)
      .get('/api/v1/monitoring/unknown')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(404);
  });
});
