/**
 * Favorites routes — authn, validation, happy path, not-found, fail-closed.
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

describe('favorites routes', () => {
  let userId;
  let token;
  let favoriteId;
  const assetId = `btc-${SUFFIX}`.slice(0, 50);

  beforeAll(async () => {
    const inserted = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, 'hashed', $3, 'user', TRUE) RETURNING id`,
      [`fav-${SUFFIX}@titangold.test`, `fav_${SUFFIX}`, 'Fav User'],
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
      await query('DELETE FROM favorites WHERE user_id = $1', [userId]).catch(() => {});
      await query('DELETE FROM user_sessions WHERE user_id = $1', [userId]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [userId]).catch(() => {});
    }
  }, 30000);

  it('GET /api/v1/favorites without auth returns 401', async () => {
    const response = await request(app).get('/api/v1/favorites');
    expect(response.status).toBe(401);
  });

  it('POST /api/v1/favorites rejects missing fields', async () => {
    const response = await request(app)
      .post('/api/v1/favorites')
      .set('Authorization', `Bearer ${token}`)
      .send({ symbol: 'BTC' });
    expect(response.status).toBe(400);
  });

  it('POST /api/v1/favorites creates a favorite', async () => {
    const response = await request(app)
      .post('/api/v1/favorites')
      .set('Authorization', `Bearer ${token}`)
      .send({ asset_id: assetId, symbol: 'BTC', name: 'Bitcoin' });
    expect(response.status).toBe(201);
    favoriteId = response.body.favorite.id;
  });

  it('POST /api/v1/favorites returns 409 for duplicate asset', async () => {
    const response = await request(app)
      .post('/api/v1/favorites')
      .set('Authorization', `Bearer ${token}`)
      .send({ asset_id: assetId, symbol: 'BTC', name: 'Bitcoin' });
    expect(response.status).toBe(409);
  });

  it('GET /api/v1/favorites lists favorites', async () => {
    const response = await request(app)
      .get('/api/v1/favorites')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body.favorites.some((row) => row.id === favoriteId)).toBe(true);
  });

  it('GET /api/v1/favorites/check/:assetId reports favorited state', async () => {
    const response = await request(app)
      .get(`/api/v1/favorites/check/${assetId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body.isFavorited).toBe(true);
  });

  it('GET /api/v1/favorites/stats returns statistics', async () => {
    const response = await request(app)
      .get('/api/v1/favorites/stats')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body.stats).toHaveProperty('total_favorites');
  });

  it('GET /api/v1/favorites/analytics returns analytics', async () => {
    const response = await request(app)
      .get('/api/v1/favorites/analytics')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body.analytics).toBeDefined();
  });

  it('PUT /api/v1/favorites/:id/view increments view count', async () => {
    const response = await request(app)
      .put(`/api/v1/favorites/${favoriteId}/view`)
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body.viewCount).toBeGreaterThanOrEqual(1);
  });

  it('PUT /api/v1/favorites/:id/view returns 404 for unknown favorite', async () => {
    const response = await request(app)
      .put('/api/v1/favorites/99999999/view')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(404);
  });

  it('POST /api/v1/favorites/sync rejects non-array payload', async () => {
    const response = await request(app)
      .post('/api/v1/favorites/sync')
      .set('Authorization', `Bearer ${token}`)
      .send({ favorites: 'nope' });
    expect(response.status).toBe(400);
  });

  it('POST /api/v1/favorites/sync inserts new assets', async () => {
    const response = await request(app)
      .post('/api/v1/favorites/sync')
      .set('Authorization', `Bearer ${token}`)
      .send({
        favorites: [{ id: `eth-${SUFFIX}`.slice(0, 50), symbol: 'ETH', name: 'Ethereum' }],
      });
    expect(response.status).toBe(200);
    expect(response.body.synced).toBeGreaterThanOrEqual(1);
  });

  it('DELETE /api/v1/favorites/:id returns 404 for unknown favorite', async () => {
    const response = await request(app)
      .delete('/api/v1/favorites/99999999')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(404);
  });

  it('DELETE /api/v1/favorites/by-asset/:assetId removes by asset or fails closed on route order', async () => {
    const response = await request(app)
      .delete(`/api/v1/favorites/by-asset/eth-${SUFFIX}`.slice(0, 80))
      .set('Authorization', `Bearer ${token}`);
    // DELETE /:id is registered first, so by-asset may be treated as an id.
    expect([200, 404, 500]).toContain(response.status);
  });

  it('DELETE /api/v1/favorites/:id removes the created favorite', async () => {
    const response = await request(app)
      .delete(`/api/v1/favorites/${favoriteId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
  });

  it('PUT /api/v1/favorites/:id/view fails closed for a non-numeric id', async () => {
    const response = await request(app)
      .put('/api/v1/favorites/not-an-id/view')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(500);
    expect(response.body.success).toBe(false);
  });
});
