/**
 * Username/password login integration — disposable DB user, no token injection.
 * @jest-environment node
 */
import { describe, expect, it, beforeAll, afterAll } from '@jest/globals';
import request from 'supertest';
import bcrypt from 'bcrypt';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import dotenv from 'dotenv';
import app from '../../server.js';
import { query } from '../../database/db.js';

dotenv.config();

const FIXTURE_EMAIL = 'auth-login-fixture@titangold.test';
const FIXTURE_USERNAME = 'auth_login_fixture';

/** @type {string|null} */
let fixtureUserId = null;
/** @type {string} */
let fixturePassword = '';

describe('Auth login integration', () => {
  const savedEnv = {};

  beforeAll(async () => {
    for (const key of ['JWT_SECRET', 'TITAN_DEPLOY_ENV', 'CORS_ALLOWED_ORIGINS']) {
      savedEnv[key] = process.env[key];
    }
    if (!process.env.JWT_SECRET) {
      process.env.JWT_SECRET = 'test-jwt-secret';
    }
    process.env.TITAN_DEPLOY_ENV = 'staging';
    process.env.CORS_ALLOWED_ORIGINS =
      'http://127.0.0.1:3010,http://localhost:3010,http://localhost:3000';
    fixturePassword = `fixture-${crypto.randomUUID()}`;
    const passwordHash = await bcrypt.hash(fixturePassword, 10);
    const result = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, $3, $4, 'user', TRUE)
       ON CONFLICT (email) DO UPDATE
         SET username = EXCLUDED.username,
             password_hash = EXCLUDED.password_hash,
             is_active = TRUE
       RETURNING id`,
      [FIXTURE_EMAIL, FIXTURE_USERNAME, passwordHash, 'Auth Login Fixture'],
    );
    fixtureUserId = result.rows[0].id;
  }, 30000);

  afterAll(async () => {
    if (fixtureUserId) {
      await query('DELETE FROM user_sessions WHERE user_id = $1', [fixtureUserId]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [fixtureUserId]).catch(() => {});
    }
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }, 30000);

  it('valid disposable user login succeeds', async () => {
    const response = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', 'http://127.0.0.1:3010')
      .send({ username: FIXTURE_USERNAME, password: fixturePassword });

    expect(response.status).toBe(200);
    expect(response.body.token).toEqual(expect.any(String));
    expect(response.body.user.username).toBe(FIXTURE_USERNAME);
    expect(response.body.user.password_hash).toBeUndefined();
  });

  it('wrong password fails with generic error', async () => {
    const response = await request(app)
      .post('/api/v1/auth/login')
      .send({ username: FIXTURE_USERNAME, password: 'wrong-password' });

    expect(response.status).toBe(401);
    expect(response.body.error).toBe('Invalid credentials');
    expect(JSON.stringify(response.body)).not.toMatch(/password_mismatch|user_not_found/);
  });

  it('unknown user fails with generic error', async () => {
    const response = await request(app)
      .post('/api/v1/auth/login')
      .send({ username: 'no_such_user_fixture', password: 'anything' });

    expect(response.status).toBe(401);
    expect(response.body.error).toBe('Invalid credentials');
  });

  it('disabled user fails with generic error', async () => {
    await query('UPDATE users SET is_active = FALSE WHERE id = $1', [fixtureUserId]);
    try {
      const response = await request(app)
        .post('/api/v1/auth/login')
        .send({ username: FIXTURE_USERNAME, password: fixturePassword });

      expect(response.status).toBe(401);
      expect(response.body.error).toBe('Invalid credentials');
    } finally {
      await query('UPDATE users SET is_active = TRUE WHERE id = $1', [fixtureUserId]);
    }
  });

  it('does not leak internal failure reasons publicly', async () => {
    const response = await request(app)
      .post('/api/v1/auth/login')
      .send({ username: '__missing_user__', password: 'x' });

    expect(response.status).toBe(401);
    const body = JSON.stringify(response.body);
    expect(body).not.toMatch(/user_not_found|account_disabled|unsupported_hash/);
  });

  it('same-second dual login issues distinct tokens and both sessions authenticate', async () => {
    const first = await request(app)
      .post('/api/v1/auth/login')
      .send({ username: FIXTURE_USERNAME, password: fixturePassword });
    const second = await request(app)
      .post('/api/v1/auth/login')
      .send({ username: FIXTURE_USERNAME, password: fixturePassword });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.body.token).not.toBe(second.body.token);
    expect(first.body.refreshToken).not.toBe(second.body.refreshToken);
    expect(jwt.decode(first.body.token).jti).toEqual(expect.any(String));
    expect(jwt.decode(second.body.token).jti).toEqual(expect.any(String));
    expect(jwt.decode(first.body.token).jti).not.toBe(jwt.decode(second.body.token).jti);
    expect(jwt.decode(first.body.token).sid).toEqual(expect.any(String));
    expect(jwt.decode(second.body.token).sid).not.toBe(jwt.decode(first.body.token).sid);

    const meFirst = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${first.body.token}`);
    const meSecond = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${second.body.token}`);
    expect(meFirst.status).toBe(200);
    expect(meSecond.status).toBe(200);
  });

  it('logout invalidates only the presented session', async () => {
    const first = await request(app)
      .post('/api/v1/auth/login')
      .send({ username: FIXTURE_USERNAME, password: fixturePassword });
    const second = await request(app)
      .post('/api/v1/auth/login')
      .send({ username: FIXTURE_USERNAME, password: fixturePassword });

    const logout = await request(app)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${first.body.token}`);
    expect(logout.status).toBe(200);

    const revoked = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${first.body.token}`);
    expect(revoked.status).toBe(401);
    expect(revoked.body.code).toBe('SESSION_INVALID');

    const remaining = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${second.body.token}`);
    expect(remaining.status).toBe(200);
  });

  it('refresh rotates credentials, rejects replay, and cannot resurrect a logged-out session', async () => {
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ username: FIXTURE_USERNAME, password: fixturePassword });
    expect(login.status).toBe(200);

    const refreshed = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: login.body.refreshToken });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.token).not.toBe(login.body.token);
    expect(refreshed.body.refreshToken).not.toBe(login.body.refreshToken);

    const replay = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: login.body.refreshToken });
    expect(replay.status).toBe(401);

    const oldAccess = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${login.body.token}`);
    expect(oldAccess.status).toBe(401);

    const newAccess = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${refreshed.body.token}`);
    expect(newAccess.status).toBe(200);

    await request(app)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${refreshed.body.token}`);

    const afterLogout = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: refreshed.body.refreshToken });
    expect(afterLogout.status).toBe(401);
  });

  it('refresh against an expired session fails closed', async () => {
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ username: FIXTURE_USERNAME, password: fixturePassword });
    expect(login.status).toBe(200);

    await query(
      `UPDATE user_sessions SET expires_at = NOW() - INTERVAL '1 minute' WHERE token = $1`,
      [login.body.token],
    );

    const expiredAccess = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${login.body.token}`);
    expect(expiredAccess.status).toBe(401);
    expect(expiredAccess.body.code).toBe('SESSION_INVALID');

    const expiredRefresh = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: login.body.refreshToken });
    expect(expiredRefresh.status).toBe(401);
  });

  it('concurrent refresh and logout cannot leave a usable session', async () => {
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ username: FIXTURE_USERNAME, password: fixturePassword });
    expect(login.status).toBe(200);

    const [refresh, logout] = await Promise.all([
      request(app)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: login.body.refreshToken }),
      request(app)
        .post('/api/v1/auth/logout')
        .set('Authorization', `Bearer ${login.body.token}`),
    ]);

    expect([200, 401]).toContain(refresh.status);
    expect([200, 401]).toContain(logout.status);

    const originalAccess = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${login.body.token}`);
    expect(originalAccess.status).toBe(401);

    if (refresh.status === 200) {
      const rotatedAccess = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${refresh.body.token}`);
      expect(rotatedAccess.status).toBe(401);

      const rotatedRefresh = await request(app)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: refresh.body.refreshToken });
      expect(rotatedRefresh.status).toBe(401);
    }

    const replayOriginalRefresh = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: login.body.refreshToken });
    expect(replayOriginalRefresh.status).toBe(401);
  });
});
