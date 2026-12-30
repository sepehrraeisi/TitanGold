/**
 * Analytics routes — authn, happy path, not-found, fail-closed stable shape.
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

describe('analytics routes', () => {
  let userId;
  let token;

  beforeAll(async () => {
    const inserted = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, 'hashed', $3, 'user', TRUE) RETURNING id`,
      [`an-${SUFFIX}@titangold.test`, `an_${SUFFIX}`, 'Analytics User'],
    );
    userId = inserted.rows[0].id;
    token = jwt.sign({ userId }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await query(
      `INSERT INTO user_sessions (user_id, token, expires_at, last_activity_at)
       VALUES ($1, $2, NOW() + INTERVAL '1 hour', NOW())`,
      [userId, token],
    );
  }, 30000);

  afterAll(async () => {
    if (userId) {
      await query('DELETE FROM user_sessions WHERE user_id = $1', [userId]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [userId]).catch(() => {});
    }
  }, 30000);

  it('GET /api/v1/analytics/overview without auth returns 401', async () => {
    const response = await request(app).get('/api/v1/analytics/overview');
    expect(response.status).toBe(401);
  });

  it('GET /api/v1/analytics/overview returns a stable overview shape', async () => {
    const response = await request(app)
      .get('/api/v1/analytics/overview')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body.realtime).toHaveProperty('decisionRate');
    expect(response.body.performance).toHaveProperty('totalDecisions');
    expect(response.body.resourceUsage).toHaveProperty('cpu');
    expect(response.body.agentMatrix).toEqual(expect.any(Array));
    expect(response.body.lastUpdated).toEqual(expect.any(String));
  });

  it('GET /api/v1/analytics/overview ignores unused query params and still returns zeros-safe numbers', async () => {
    const response = await request(app)
      .get('/api/v1/analytics/overview?window=invalid')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(typeof response.body.realtime.successRate).toBe('number');
  });

  it('GET /api/v1/analytics/missing returns 404', async () => {
    const response = await request(app)
      .get('/api/v1/analytics/missing')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(404);
  });

  it('GET /api/v1/analytics/overview fails closed with invalid token', async () => {
    const response = await request(app)
      .get('/api/v1/analytics/overview')
      .set('Authorization', 'Bearer not-a-valid-jwt');
    expect(response.status).toBe(401);
  });
});
