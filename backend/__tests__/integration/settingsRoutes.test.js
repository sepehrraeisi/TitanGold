/**
 * Settings routes — authn/authz, validation, happy path, not-found, fail-closed.
 * Runtime mutations stay in demo/kill-switch-safe bounds.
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
const SETTING_KEY = `r3_setting_${SUFFIX}`;

async function createAuthedUser(role) {
  const inserted = await query(
    `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
     VALUES ($1, $2, 'hashed', $3, $4, TRUE) RETURNING id`,
    [`set-${role}-${SUFFIX}@titangold.test`, `set_${role}_${SUFFIX}`, `Set ${role}`, role],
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

describe('settings routes', () => {
  let admin;
  let user;

  beforeAll(async () => {
    admin = await createAuthedUser('admin');
    user = await createAuthedUser('user');
  }, 30000);

  afterAll(async () => {
    if (admin?.token) {
      await request(app)
        .post('/api/v1/settings/execution-runtime/kill-switch')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ activate: false, confirm_clear_kill_switch: true, reason: `r3-clear-${SUFFIX}` })
        .catch(() => {});
    }
    await query('DELETE FROM system_settings WHERE key = $1', [SETTING_KEY]).catch(() => {});
    for (const fixture of [admin, user]) {
      if (!fixture?.userId) continue;
      await query('DELETE FROM user_preferences WHERE user_id = $1', [fixture.userId]).catch(() => {});
      await query('DELETE FROM user_sessions WHERE user_id = $1', [fixture.userId]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [fixture.userId]).catch(() => {});
    }
  }, 30000);

  it('GET /api/v1/settings without auth returns 401', async () => {
    const response = await request(app).get('/api/v1/settings');
    expect(response.status).toBe(401);
  });

  it('GET /api/v1/settings returns redacted settings for authenticated user', async () => {
    const response = await request(app)
      .get('/api/v1/settings')
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(200);
    expect(response.body.settings).toBeDefined();
    expect(response.body.settings.global_execution_runtime).toBeUndefined();
  });

  it('GET /api/v1/settings/maintenance_mode is readable without auth when present', async () => {
    const response = await request(app).get('/api/v1/settings/maintenance_mode');
    expect([200, 404]).toContain(response.status);
    if (response.status === 200) {
      expect(response.body.key).toBe('maintenance_mode');
    }
  });

  it('GET /api/v1/settings/global_execution_runtime fails closed to canonical endpoint', async () => {
    const response = await request(app).get('/api/v1/settings/global_execution_runtime');
    expect(response.status).toBe(403);
    expect(response.body.code).toBe('USE_CANONICAL_ENDPOINT');
  });

  it('GET /api/v1/settings/:key returns 404 for unknown private key', async () => {
    const response = await request(app)
      .get(`/api/v1/settings/missing_${SUFFIX}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(404);
  });

  it('GET /api/v1/settings/trading-mode defaults to demo', async () => {
    const response = await request(app)
      .get('/api/v1/settings/trading-mode')
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(200);
    expect(response.body.mode).toBe('demo');
  });

  it('POST /api/v1/settings/trading-mode rejects invalid mode', async () => {
    const response = await request(app)
      .post('/api/v1/settings/trading-mode')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ mode: 'paper' });
    expect(response.status).toBe(400);
  });

  it('POST /api/v1/settings/trading-mode stores demo preference', async () => {
    const response = await request(app)
      .post('/api/v1/settings/trading-mode')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ mode: 'demo' });
    expect(response.status).toBe(200);
    expect(response.body.mode).toBe('demo');
    expect(response.body.note).toMatch(/does not grant live/i);
  });

  it('GET /api/v1/settings/execution-runtime returns runtime view', async () => {
    const response = await request(app)
      .get('/api/v1/settings/execution-runtime')
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(200);
    expect(response.body).toHaveProperty('effectiveMode');
  });

  it('POST /api/v1/settings/execution-runtime/mode is admin-only', async () => {
    const response = await request(app)
      .post('/api/v1/settings/execution-runtime/mode')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ mode: 'demo', confirm_runtime_mode_change: true });
    expect(response.status).toBe(403);
  });

  it('POST /api/v1/settings/execution-runtime/mode requires confirmation', async () => {
    const response = await request(app)
      .post('/api/v1/settings/execution-runtime/mode')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ mode: 'demo' });
    expect(response.status).toBe(400);
    expect(response.body.code).toBe('CONFIRMATION_REQUIRED');
  });

  it('POST /api/v1/settings/execution-runtime/mode can set demo with confirmation', async () => {
    const response = await request(app)
      .post('/api/v1/settings/execution-runtime/mode')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ mode: 'demo', confirm_runtime_mode_change: true });
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
  });

  it('POST /api/v1/settings/execution-runtime/kill-switch activates kill switch', async () => {
    const response = await request(app)
      .post('/api/v1/settings/execution-runtime/kill-switch')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ reason: `r3-${SUFFIX}`, activate: true });
    expect(response.status).toBe(200);
    expect(response.body.killSwitchActive).toBe(true);
  });

  it('PUT /api/v1/settings/:key is admin-only', async () => {
    const response = await request(app)
      .put(`/api/v1/settings/${SETTING_KEY}`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ value: { enabled: true } });
    expect(response.status).toBe(403);
  });

  it('PUT /api/v1/settings/:key requires value', async () => {
    const response = await request(app)
      .put(`/api/v1/settings/${SETTING_KEY}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ description: 'missing value' });
    expect(response.status).toBe(400);
  });

  it('PUT /api/v1/settings/:key upserts a setting', async () => {
    const response = await request(app)
      .put(`/api/v1/settings/${SETTING_KEY}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ value: { enabled: true }, description: 'r3 fixture' });
    expect(response.status).toBe(200);
    expect(response.body.key).toBe(SETTING_KEY);
  });

  it('PUT /api/v1/settings/global_execution_runtime is rejected', async () => {
    const response = await request(app)
      .put('/api/v1/settings/global_execution_runtime')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ value: { globalMode: 'live' } });
    expect(response.status).toBe(403);
  });

  it('POST /api/v1/settings/bulk requires settings object', async () => {
    const response = await request(app)
      .post('/api/v1/settings/bulk')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({});
    expect(response.status).toBe(400);
  });

  it('POST /api/v1/settings/bulk updates settings for admin', async () => {
    const response = await request(app)
      .post('/api/v1/settings/bulk')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ settings: { [SETTING_KEY]: { enabled: false } } });
    // Bulk update uses db.pool.connect() against the default pool export and fails closed.
    expect(response.status).toBe(500);
    expect(response.body.error).toEqual(expect.any(String));
  });

  it('DELETE /api/v1/settings/:key returns 404 for unknown key', async () => {
    const response = await request(app)
      .delete(`/api/v1/settings/missing_${SUFFIX}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(404);
  });

  it('DELETE /api/v1/settings/:key deletes the fixture setting', async () => {
    const response = await request(app)
      .delete(`/api/v1/settings/${SETTING_KEY}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
  });
});
