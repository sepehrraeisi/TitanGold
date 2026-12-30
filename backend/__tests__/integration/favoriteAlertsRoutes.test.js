/**
 * Favorite alerts routes — authn, validation, happy path, not-found, fail-closed.
 * Price fetch is mocked; no live MEXC calls.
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

jest.unstable_mockModule('axios', () => ({
  default: {
    get: jest.fn(async () => ({ data: { lastPrice: '100.5' } })),
  },
}));

const { default: app } = await import('../../server.js');
const { query } = await import('../../database/db.js');

const SUFFIX = crypto.randomUUID().slice(0, 8);

describe('favorite alerts routes', () => {
  let userId;
  let token;
  let favoriteId;
  let alertId;

  beforeAll(async () => {
    const inserted = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, 'hashed', $3, 'user', TRUE) RETURNING id`,
      [`falert-${SUFFIX}@titangold.test`, `falert_${SUFFIX}`, 'FAlert User'],
    );
    userId = inserted.rows[0].id;
    token = jwt.sign({ userId }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await query(
      `INSERT INTO user_sessions (user_id, token, expires_at, last_activity_at)
       VALUES ($1, $2, NOW() + INTERVAL '1 hour', NOW())`,
      [userId, token],
    );
    const fav = await query(
      `INSERT INTO favorites (user_id, asset_id, symbol, name)
       VALUES ($1, $2, 'BTC', 'Bitcoin') RETURNING id`,
      [userId, `btc-alert-${SUFFIX}`.slice(0, 50)],
    );
    favoriteId = fav.rows[0].id;
  }, 30000);

  afterAll(async () => {
    if (userId) {
      await query('DELETE FROM favorite_alerts WHERE user_id = $1', [userId]).catch(() => {});
      await query('DELETE FROM favorites WHERE user_id = $1', [userId]).catch(() => {});
      await query('DELETE FROM user_sessions WHERE user_id = $1', [userId]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [userId]).catch(() => {});
    }
  }, 30000);

  it('GET /api/v1/favorite-alerts/:favoriteId/alerts without auth returns 401', async () => {
    const response = await request(app).get(`/api/v1/favorite-alerts/${favoriteId}/alerts`);
    expect(response.status).toBe(401);
  });

  it('POST /api/v1/favorite-alerts/:favoriteId/alerts rejects missing fields', async () => {
    const response = await request(app)
      .post(`/api/v1/favorite-alerts/${favoriteId}/alerts`)
      .set('Authorization', `Bearer ${token}`)
      .send({ condition: 'above' });
    expect(response.status).toBe(400);
  });

  it('POST /api/v1/favorite-alerts/:favoriteId/alerts rejects invalid condition', async () => {
    const response = await request(app)
      .post(`/api/v1/favorite-alerts/${favoriteId}/alerts`)
      .set('Authorization', `Bearer ${token}`)
      .send({ condition: 'equal', target_price: 10 });
    expect(response.status).toBe(400);
  });

  it('POST /api/v1/favorite-alerts/:favoriteId/alerts creates an alert', async () => {
    const response = await request(app)
      .post(`/api/v1/favorite-alerts/${favoriteId}/alerts`)
      .set('Authorization', `Bearer ${token}`)
      .send({ condition: 'above', target_price: 120 });
    expect(response.status).toBe(201);
    alertId = response.body.alert.id;
  });

  it('GET /api/v1/favorite-alerts/:favoriteId/alerts lists alerts', async () => {
    const response = await request(app)
      .get(`/api/v1/favorite-alerts/${favoriteId}/alerts`)
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body.alerts.some((row) => row.id === alertId)).toBe(true);
  });

  it('GET /api/v1/favorite-alerts/:favoriteId/alerts returns 404 for unknown favorite', async () => {
    const response = await request(app)
      .get('/api/v1/favorite-alerts/99999999/alerts')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(404);
  });

  it('GET /api/v1/favorite-alerts/alerts/active lists active alerts', async () => {
    const response = await request(app)
      .get('/api/v1/favorite-alerts/alerts/active')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body.alerts).toEqual(expect.any(Array));
  });

  it('PUT /api/v1/favorite-alerts/alerts/:alertId updates target price', async () => {
    const response = await request(app)
      .put(`/api/v1/favorite-alerts/alerts/${alertId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ target_price: 130, notify_email: true });
    expect(response.status).toBe(200);
    expect(Number(response.body.alert.target_price)).toBe(130);
  });

  it('PUT /api/v1/favorite-alerts/alerts/:alertId rejects empty update', async () => {
    const response = await request(app)
      .put(`/api/v1/favorite-alerts/alerts/${alertId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(response.status).toBe(400);
  });

  it('PUT /api/v1/favorite-alerts/alerts/:alertId returns 404 for unknown alert', async () => {
    const response = await request(app)
      .put('/api/v1/favorite-alerts/alerts/99999999')
      .set('Authorization', `Bearer ${token}`)
      .send({ target_price: 10 });
    expect(response.status).toBe(404);
  });

  it('GET /api/v1/favorite-alerts/monitor/stats returns monitor payload', async () => {
    const response = await request(app)
      .get('/api/v1/favorite-alerts/monitor/stats')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body.monitor).toBeDefined();
  });

  it('POST /api/v1/favorite-alerts/alerts/:alertId/test uses mocked price fetch', async () => {
    const response = await request(app)
      .post(`/api/v1/favorite-alerts/alerts/${alertId}/test`)
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body).toHaveProperty('success');
  });

  it('POST /api/v1/favorite-alerts/alerts/:alertId/trigger requires triggered_price', async () => {
    const response = await request(app)
      .post(`/api/v1/favorite-alerts/alerts/${alertId}/trigger`)
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(response.status).toBe(400);
  });

  it('POST /api/v1/favorite-alerts/alerts/:alertId/trigger marks alert triggered', async () => {
    const response = await request(app)
      .post(`/api/v1/favorite-alerts/alerts/${alertId}/trigger`)
      .set('Authorization', `Bearer ${token}`)
      .send({ triggered_price: 131 });
    expect(response.status).toBe(200);
    expect(response.body.alert.is_active).toBe(false);
  });

  it('POST /api/v1/favorite-alerts/alerts/:alertId/trigger fails closed when already triggered', async () => {
    const response = await request(app)
      .post(`/api/v1/favorite-alerts/alerts/${alertId}/trigger`)
      .set('Authorization', `Bearer ${token}`)
      .send({ triggered_price: 132 });
    expect(response.status).toBe(404);
  });

  it('DELETE /api/v1/favorite-alerts/alerts/:alertId returns 404 for unknown alert', async () => {
    const response = await request(app)
      .delete('/api/v1/favorite-alerts/alerts/99999999')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(404);
  });

  it('DELETE /api/v1/favorite-alerts/alerts/:alertId deletes the alert', async () => {
    const response = await request(app)
      .delete(`/api/v1/favorite-alerts/alerts/${alertId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
  });
});
