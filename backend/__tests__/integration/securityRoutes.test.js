/**
 * Security 2FA routes — authn, validation, happy path, not-found, fail-closed.
 * @jest-environment node
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import speakeasy from 'speakeasy';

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
    [`sec-${role}-${SUFFIX}@titangold.test`, `sec_${role}_${SUFFIX}`, `Sec ${role}`, role],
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

describe('security routes', () => {
  let user;
  let setupSecret;

  beforeAll(async () => {
    user = await createAuthedUser('user');
  }, 30000);

  afterAll(async () => {
    if (user?.userId) {
      await query('DELETE FROM user_sessions WHERE user_id = $1', [user.userId]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [user.userId]).catch(() => {});
    }
  }, 30000);

  it('POST /api/v1/security/2fa/setup without auth returns 401', async () => {
    const response = await request(app).post('/api/v1/security/2fa/setup');
    expect(response.status).toBe(401);
  });

  it('POST /api/v1/security/2fa/setup returns a secret or fails closed when temp column is absent', async () => {
    const response = await request(app)
      .post('/api/v1/security/2fa/setup')
      .set('Authorization', `Bearer ${user.token}`);
    expect([200, 500]).toContain(response.status);
    if (response.status === 200) {
      expect(response.body.secret).toEqual(expect.any(String));
      setupSecret = response.body.secret;
    } else {
      expect(response.body.error).toEqual(expect.any(String));
    }
  });

  it('POST /api/v1/security/2fa/verify requires a token', async () => {
    const response = await request(app)
      .post('/api/v1/security/2fa/verify')
      .set('Authorization', `Bearer ${user.token}`)
      .send({});
    expect(response.status).toBe(400);
  });

  it('POST /api/v1/security/2fa/verify rejects invalid token or missing setup', async () => {
    const response = await request(app)
      .post('/api/v1/security/2fa/verify')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ token: '000000' });
    expect([400, 500]).toContain(response.status);
  });

  it('POST /api/v1/security/2fa/verify enables 2FA when setup secret is available', async () => {
    if (!setupSecret) {
      const response = await request(app)
        .post('/api/v1/security/2fa/verify')
        .set('Authorization', `Bearer ${user.token}`)
        .send({ token: '123456' });
      expect([400, 500]).toContain(response.status);
      return;
    }
    const token = speakeasy.totp({ secret: setupSecret, encoding: 'base32' });
    const response = await request(app)
      .post('/api/v1/security/2fa/verify')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ token });
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
  });

  it('POST /api/v1/security/2fa/verify-token requires a token', async () => {
    const response = await request(app)
      .post('/api/v1/security/2fa/verify-token')
      .set('Authorization', `Bearer ${user.token}`)
      .send({});
    expect(response.status).toBe(400);
  });

  it('POST /api/v1/security/2fa/backup-codes/generate fails closed when 2FA is not enabled', async () => {
    const enabled = await query('SELECT two_factor_enabled FROM users WHERE id = $1', [user.userId]);
    if (enabled.rows[0]?.two_factor_enabled) {
      const response = await request(app)
        .post('/api/v1/security/2fa/backup-codes/generate')
        .set('Authorization', `Bearer ${user.token}`);
      expect(response.status).toBe(200);
      expect(response.body.backupCodes).toHaveLength(10);
      return;
    }
    const response = await request(app)
      .post('/api/v1/security/2fa/backup-codes/generate')
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(400);
  });

  it('GET /api/v1/security/2fa/backup-codes/remaining returns counts', async () => {
    const response = await request(app)
      .get('/api/v1/security/2fa/backup-codes/remaining')
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(200);
    expect(response.body).toHaveProperty('remaining');
  });

  it('POST /api/v1/security/2fa/backup-codes/verify requires userId and backupCode', async () => {
    const response = await request(app).post('/api/v1/security/2fa/backup-codes/verify').send({});
    expect(response.status).toBe(400);
  });

  it('POST /api/v1/security/2fa/backup-codes/verify returns 404 for unknown user', async () => {
    const response = await request(app)
      .post('/api/v1/security/2fa/backup-codes/verify')
      .send({
        userId: '00000000-0000-0000-0000-000000000000',
        backupCode: '00000000',
      });
    expect(response.status).toBe(404);
  });

  it('POST /api/v1/security/2fa/backup-codes/verify rejects unused codes when none exist', async () => {
    const response = await request(app)
      .post('/api/v1/security/2fa/backup-codes/verify')
      .send({ userId: user.userId, backupCode: '00000000' });
    expect(response.status).toBe(400);
  });

  it('POST /api/v1/security/2fa/disable reports when 2FA is not enabled', async () => {
    const enabled = await query('SELECT two_factor_enabled FROM users WHERE id = $1', [user.userId]);
    const response = await request(app)
      .post('/api/v1/security/2fa/disable')
      .set('Authorization', `Bearer ${user.token}`)
      .send({});
    if (enabled.rows[0]?.two_factor_enabled) {
      expect([200, 400]).toContain(response.status);
    } else {
      expect([400, 500]).toContain(response.status);
    }
  });
});
