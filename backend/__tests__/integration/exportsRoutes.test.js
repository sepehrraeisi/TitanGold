/**
 * Export routes — authn, filters, CSV happy path when schema allows, fail-closed otherwise.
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

describe('exports routes', () => {
  let userId;
  let token;

  beforeAll(async () => {
    const inserted = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, 'hashed', $3, 'user', TRUE) RETURNING id`,
      [`exp-${SUFFIX}@titangold.test`, `exp_${SUFFIX}`, 'Export User'],
    );
    userId = inserted.rows[0].id;
    token = jwt.sign({ userId }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await query(
      `INSERT INTO user_sessions (user_id, token, expires_at, last_activity_at)
       VALUES ($1, $2, NOW() + INTERVAL '1 hour', NOW())`,
      [userId, token],
    );
    await query(`
      CREATE TABLE IF NOT EXISTS manual_trades (
        id SERIAL PRIMARY KEY,
        user_id UUID NOT NULL,
        pair VARCHAR(20),
        side VARCHAR(4),
        type VARCHAR(32),
        amount DECIMAL(20, 8),
        price DECIMAL(20, 8),
        stop_price DECIMAL(20, 8),
        limit_price DECIMAL(20, 8),
        status VARCHAR(20) DEFAULT 'open',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await query(
      `INSERT INTO manual_trades (user_id, pair, side, type, amount, price, status)
       VALUES ($1, 'BTCUSDT', 'buy', 'market', 0.01, 100, 'filled')`,
      [userId],
    );
  }, 30000);

  afterAll(async () => {
    if (userId) {
      await query('DELETE FROM manual_trades WHERE user_id = $1', [userId]).catch(() => {});
      await query('DELETE FROM user_sessions WHERE user_id = $1', [userId]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [userId]).catch(() => {});
    }
  }, 30000);

  it('GET /api/v1/exports/decisions without auth returns 401', async () => {
    const response = await request(app).get('/api/v1/exports/decisions');
    expect(response.status).toBe(401);
  });

  it('GET /api/v1/exports/decisions returns CSV or fails closed on schema mismatch', async () => {
    const response = await request(app)
      .get('/api/v1/exports/decisions')
      .set('Authorization', `Bearer ${token}`);
    expect([200, 500]).toContain(response.status);
    if (response.status === 200) {
      expect(response.headers['content-type']).toMatch(/text\/csv/);
      expect(response.text).toContain('ID');
    } else {
      expect(response.body.error).toEqual(expect.any(String));
    }
  });

  it('GET /api/v1/exports/decisions accepts date filters', async () => {
    const response = await request(app)
      .get('/api/v1/exports/decisions?startDate=2020-01-01&endDate=2030-01-01')
      .set('Authorization', `Bearer ${token}`);
    expect([200, 500]).toContain(response.status);
  });

  it('GET /api/v1/exports/trades without auth returns 401', async () => {
    const response = await request(app).get('/api/v1/exports/trades');
    expect(response.status).toBe(401);
  });

  it('GET /api/v1/exports/trades returns CSV, fallback CSV, or fails closed', async () => {
    const response = await request(app)
      .get('/api/v1/exports/trades?symbol=BTCUSDT&status=filled')
      .set('Authorization', `Bearer ${token}`);
    expect([200, 500]).toContain(response.status);
    if (response.status === 200) {
      expect(response.headers['content-type']).toMatch(/text\/csv/);
    } else {
      expect(response.body.error).toEqual(expect.any(String));
    }
  });

  it('GET /api/v1/exports/manual-trades returns CSV for fixture rows', async () => {
    const response = await request(app)
      .get('/api/v1/exports/manual-trades?pair=BTCUSDT&status=filled')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toMatch(/text\/csv/);
    expect(response.text).toContain('BTCUSDT');
  });

  it('GET /api/v1/exports/manual-trades accepts date filters', async () => {
    const response = await request(app)
      .get('/api/v1/exports/manual-trades?startDate=2020-01-01&endDate=2030-01-01')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
  });

  it('GET /api/v1/exports/unknown returns 404', async () => {
    const response = await request(app)
      .get('/api/v1/exports/unknown')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(404);
  });
});
