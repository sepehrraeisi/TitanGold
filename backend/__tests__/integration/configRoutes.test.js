/**
 * Config routes — authn/authz, validation, happy path, not-found, fail-closed.
 * Provider test calls use mocked fetch. No live network.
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
process.env.MASTER_KEY =
  process.env.MASTER_KEY || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const originalFetch = global.fetch;
global.fetch = jest.fn(async () => ({
  ok: true,
  status: 200,
  text: async () => '{"status":"ok"}',
  json: async () => ({ status: 'ok' }),
}));

const { default: app } = await import('../../server.js');
const { query } = await import('../../database/db.js');

const SUFFIX = crypto.randomUUID().slice(0, 8);

async function createAuthedUser(role) {
  const inserted = await query(
    `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
     VALUES ($1, $2, 'hashed', $3, $4, TRUE) RETURNING id`,
    [`cfg-${role}-${SUFFIX}@titangold.test`, `cfg_${role}_${SUFFIX}`, `Config ${role}`, role],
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

describe('config routes', () => {
  let admin;
  let user;
  let integrationId;

  beforeAll(async () => {
    admin = await createAuthedUser('admin');
    user = await createAuthedUser('user');
  }, 30000);

  afterAll(async () => {
    global.fetch = originalFetch;
    if (integrationId) {
      await query('DELETE FROM api_integration_runtime WHERE integration_id = $1', [integrationId]).catch(() => {});
      await query('DELETE FROM api_integrations WHERE id = $1', [integrationId]).catch(() => {});
    }
    for (const fixture of [admin, user]) {
      if (!fixture?.userId) continue;
      await query('DELETE FROM api_integrations WHERE created_by = $1', [fixture.userId]).catch(() => {});
      await query('DELETE FROM user_sessions WHERE user_id = $1', [fixture.userId]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [fixture.userId]).catch(() => {});
    }
  }, 30000);

  it('GET /api/v1/config/integrations without auth returns 401', async () => {
    const response = await request(app).get('/api/v1/config/integrations');
    expect(response.status).toBe(401);
  });

  it('POST /api/v1/config/integrations rejects missing fields', async () => {
    const response = await request(app)
      .post('/api/v1/config/integrations')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ provider: 'openai' });
    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
  });

  it('POST /api/v1/config/integrations rejects invalid provider', async () => {
    const response = await request(app)
      .post('/api/v1/config/integrations')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ provider: 'not-a-provider', name: 'x', api_key: 'k' });
    expect(response.status).toBe(400);
  });

  it('POST /api/v1/config/integrations creates an integration', async () => {
    const response = await request(app)
      .post('/api/v1/config/integrations')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        provider: 'openai',
        name: `cfg-int-${SUFFIX}`,
        api_key: 'sk-test-key-1234',
        model: 'gpt-4o-mini',
        weight: 1,
      });
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.integration_id).toEqual(expect.any(String));
    integrationId = response.body.integration_id;
  });

  it('GET /api/v1/config/integrations lists the created integration with masked key', async () => {
    const response = await request(app)
      .get('/api/v1/config/integrations')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    const row = response.body.integrations.find((item) => item.id === integrationId);
    expect(row).toBeDefined();
    expect(row.api_key_masked).toEqual(expect.any(String));
    expect(JSON.stringify(row)).not.toContain('sk-test-key-1234');
  });

  it('PATCH /api/v1/config/integrations/:id with no fields returns 400', async () => {
    const response = await request(app)
      .patch(`/api/v1/config/integrations/${integrationId}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({});
    expect(response.status).toBe(400);
  });

  it('PATCH /api/v1/config/integrations/:id updates owned integration', async () => {
    const response = await request(app)
      .patch(`/api/v1/config/integrations/${integrationId}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: `cfg-int-updated-${SUFFIX}`, enabled: true });
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
  });

  it('PATCH /api/v1/config/integrations/:id returns 404 for another user', async () => {
    const response = await request(app)
      .patch(`/api/v1/config/integrations/${integrationId}`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ name: 'stolen' });
    expect(response.status).toBe(404);
  });

  it('POST /api/v1/config/integrations/:id/test returns 404 when missing', async () => {
    const response = await request(app)
      .post('/api/v1/config/integrations/00000000-0000-0000-0000-000000000000/test')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(404);
  });

  it('POST /api/v1/config/integrations/:id/test uses mocked provider fetch', async () => {
    const response = await request(app)
      .post(`/api/v1/config/integrations/${integrationId}/test`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    expect(response.body).toHaveProperty('healthy');
    expect(response.body.provider).toBe('openai');
  });

  it('POST /api/v1/config/integrations/:id/disable succeeds for owner', async () => {
    const response = await request(app)
      .post(`/api/v1/config/integrations/${integrationId}/disable`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
  });

  it('POST /api/v1/config/integrations/:id/reset-runtime succeeds for owner', async () => {
    const response = await request(app)
      .post(`/api/v1/config/integrations/${integrationId}/reset-runtime`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
  });

  it('POST /api/v1/config/integrations/:id/disable returns 404 for unknown id', async () => {
    const response = await request(app)
      .post('/api/v1/config/integrations/00000000-0000-0000-0000-000000000000/disable')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(404);
  });

  it('GET /api/v1/config/artemis returns config payload', async () => {
    const response = await request(app)
      .get('/api/v1/config/artemis')
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.config).toBeDefined();
  });

  it('PUT /api/v1/config/artemis is admin-only', async () => {
    const response = await request(app)
      .put('/api/v1/config/artemis')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ strategy: 'majority' });
    expect(response.status).toBe(403);
  });

  it('PUT /api/v1/config/artemis rejects invalid strategy', async () => {
    const response = await request(app)
      .put('/api/v1/config/artemis')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ strategy: 'not-valid' });
    expect(response.status).toBe(400);
    expect(response.body.errors).toEqual(expect.any(Array));
  });

  it('PUT /api/v1/config/artemis updates admin config', async () => {
    const response = await request(app)
      .put('/api/v1/config/artemis')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        strategy: 'mixture_of_experts',
        quorum: { type: 'percent', value: 40, min: 2 },
        timeoutMs: 12000,
        maxRetries: 2,
        maxConcurrency: 6,
        providersToUse: ['openai'],
      });
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
  });

  it('GET /api/v1/config/security returns config payload', async () => {
    const response = await request(app)
      .get('/api/v1/config/security')
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(200);
    expect(response.body.config).toBeDefined();
  });

  it('PUT /api/v1/config/security is admin-only', async () => {
    const response = await request(app)
      .put('/api/v1/config/security')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ jwtExpiryHours: 24 });
    expect(response.status).toBe(403);
  });

  it('PUT /api/v1/config/security rejects invalid jwtExpiryHours', async () => {
    const response = await request(app)
      .put('/api/v1/config/security')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ jwtExpiryHours: 0 });
    expect(response.status).toBe(400);
  });

  it('PUT /api/v1/config/security updates admin config', async () => {
    const response = await request(app)
      .put('/api/v1/config/security')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        allowEmailLogin: true,
        jwtExpiryHours: 24,
        maxLoginAttempts: 10,
        lockoutMinutes: 15,
      });
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
  });

  it('POST integration test fails closed when stored ciphertext cannot be decrypted', async () => {
    const inserted = await query(
      `INSERT INTO api_integrations (provider, name, api_key_encrypted, created_by)
       VALUES ('openai', $1, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbb:cccccccccccccccccccccccccccccccc', $2)
       RETURNING id`,
      [`cfg-bad-${SUFFIX}`, admin.userId],
    );
    const badId = inserted.rows[0].id;
    const response = await request(app)
      .post(`/api/v1/config/integrations/${badId}/test`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(500);
    expect(response.body.success).toBe(false);
    expect(response.body.error).toMatch(/decrypt/i);
    await query('DELETE FROM api_integrations WHERE id = $1', [badId]).catch(() => {});
  });
});
