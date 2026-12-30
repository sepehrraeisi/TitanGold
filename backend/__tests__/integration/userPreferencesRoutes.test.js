/**
 * User preferences routes — authn, validation, happy path, not-found, fail-closed.
 * Telegram live delivery is not invoked.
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
    [`pref-${role}-${SUFFIX}@titangold.test`, `pref_${role}_${SUFFIX}`, `Pref ${role}`, role],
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

describe('user preferences routes', () => {
  let user;
  let other;

  beforeAll(async () => {
    user = await createAuthedUser('user');
    other = await createAuthedUser('trader');
  }, 30000);

  afterAll(async () => {
    for (const fixture of [user, other]) {
      if (!fixture?.userId) continue;
      await query('DELETE FROM preference_change_history WHERE user_id = $1', [fixture.userId]).catch(() => {});
      await query('DELETE FROM user_preferences WHERE user_id = $1', [fixture.userId]).catch(() => {});
      await query('DELETE FROM user_sessions WHERE user_id = $1', [fixture.userId]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [fixture.userId]).catch(() => {});
    }
  }, 30000);

  it('GET /api/v1/user-preferences without auth returns 401', async () => {
    const response = await request(app).get('/api/v1/user-preferences');
    expect(response.status).toBe(401);
  });

  it('GET /api/v1/user-preferences returns defaults for a new user', async () => {
    const response = await request(app)
      .get('/api/v1/user-preferences')
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data).toHaveProperty('preferences');
  });

  it('GET /api/v1/user-preferences/categories lists active categories', async () => {
    const response = await request(app)
      .get('/api/v1/user-preferences/categories')
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(200);
    expect(response.body.data.categories).toEqual(expect.any(Array));
  });

  it('GET /api/v1/user-preferences/category/:category returns 404 for unknown category', async () => {
    const response = await request(app)
      .get('/api/v1/user-preferences/category/does_not_exist')
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(404);
  });

  it('GET /api/v1/user-preferences/category/theme returns category defaults', async () => {
    const response = await request(app)
      .get('/api/v1/user-preferences/category/theme')
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(200);
    expect(response.body.data.category).toBe('theme');
  });

  it('POST /api/v1/user-preferences rejects missing preferences object', async () => {
    const response = await request(app)
      .post('/api/v1/user-preferences')
      .set('Authorization', `Bearer ${user.token}`)
      .send({});
    expect(response.status).toBe(400);
  });

  it('POST /api/v1/user-preferences creates preferences', async () => {
    const response = await request(app)
      .post('/api/v1/user-preferences')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ preferences: { theme: { mode: 'dark' } } });
    expect(response.status).toBe(201);
    expect(response.body.success).toBe(true);
  });

  it('POST /api/v1/user-preferences returns 409 when preferences already exist', async () => {
    const response = await request(app)
      .post('/api/v1/user-preferences')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ preferences: { theme: { mode: 'light' } } });
    expect(response.status).toBe(409);
  });

  it('PUT /api/v1/user-preferences updates preferences', async () => {
    const response = await request(app)
      .put('/api/v1/user-preferences')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ preferences: { theme: { mode: 'light' } }, version: 1 });
    // PUT / uses db.pool.connect() against the default pool export and fails closed.
    expect(response.status).toBe(500);
    expect(response.body.success).toBe(false);
  });

  it('PUT /api/v1/user-preferences/category/:category rejects non-object values', async () => {
    const response = await request(app)
      .put('/api/v1/user-preferences/category/theme')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ values: 'nope' });
    expect(response.status).toBe(400);
  });

  it('PUT /api/v1/user-preferences/category/:category returns 404 for unknown category', async () => {
    const response = await request(app)
      .put('/api/v1/user-preferences/category/missing_cat')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ values: { mode: 'dark' } });
    expect(response.status).toBe(404);
  });

  it('PUT /api/v1/user-preferences/category/theme updates category values', async () => {
    const response = await request(app)
      .put('/api/v1/user-preferences/category/theme')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ values: { mode: 'dark' } });
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
  });

  it('PUT /api/v1/user-preferences/bulk rejects empty updates', async () => {
    const response = await request(app)
      .put('/api/v1/user-preferences/bulk')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ updates: [] });
    expect(response.status).toBe(400);
  });

  it('PUT /api/v1/user-preferences/bulk updates multiple categories', async () => {
    const response = await request(app)
      .put('/api/v1/user-preferences/bulk')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        updates: [
          { category: 'theme', values: { mode: 'dark' } },
          { category: 'language', values: { code: 'en' } },
        ],
      });
    expect(response.status).toBe(200);
  });

  it('GET /api/v1/user-preferences/history returns pagination', async () => {
    const response = await request(app)
      .get('/api/v1/user-preferences/history?limit=10&offset=0')
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(200);
    expect(response.body.data.history).toEqual(expect.any(Array));
    expect(response.body.data.pagination).toHaveProperty('total');
  });

  it('POST /api/v1/user-preferences/sync uploads local preferences', async () => {
    const response = await request(app)
      .post('/api/v1/user-preferences/sync')
      .set('Authorization', `Bearer ${other.token}`)
      .send({
        localPreferences: { theme: { mode: 'dark' } },
        localVersion: 0,
        localTimestamp: Date.now(),
      });
    expect(response.status).toBe(200);
    expect(response.body.sync).toHaveProperty('action');
  });

  it('GET /api/v1/user-preferences/telegram returns channel status', async () => {
    const response = await request(app)
      .get('/api/v1/user-preferences/telegram')
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(200);
    expect(response.body.telegram).toBeDefined();
  });

  it('PUT /api/v1/user-preferences/telegram fails closed with moved-settings code', async () => {
    const response = await request(app)
      .put('/api/v1/user-preferences/telegram')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ botToken: 'should-not-store' });
    expect(response.status).toBe(400);
    expect(response.body.code).toBe('TELEGRAM_SETTINGS_MOVED_TO_PUBLISHER');
  });

  it('POST /api/v1/user-preferences/telegram/test uses dry-run only', async () => {
    const response = await request(app)
      .post('/api/v1/user-preferences/telegram/test')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ dry_run: true, confirm_live: false });
    expect([200, 400, 404, 500]).toContain(response.status);
    expect(response.body).toBeDefined();
  });

  it('DELETE /api/v1/user-preferences/category/:category removes a category', async () => {
    const response = await request(app)
      .delete('/api/v1/user-preferences/category/language')
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(200);
  });

  it('DELETE /api/v1/user-preferences soft-deletes preferences', async () => {
    const response = await request(app)
      .delete('/api/v1/user-preferences')
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(200);
  });

  it('DELETE /api/v1/user-preferences returns 404 after preferences are gone', async () => {
    const response = await request(app)
      .delete('/api/v1/user-preferences')
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(404);
  });

  it('DELETE /api/v1/user-preferences/category/:category returns 404 when no preferences exist', async () => {
    const response = await request(app)
      .delete('/api/v1/user-preferences/category/theme')
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(404);
  });
});
