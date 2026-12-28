/**
 * Profile routes — authn, validation, happy path, not-found, fail-closed.
 * @jest-environment node
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import bcrypt from 'bcrypt';
import crypto from 'crypto';
import fs from 'fs';
import jwt from 'jsonwebtoken';
import path from 'path';
import request from 'supertest';
import { fileURLToPath } from 'url';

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
const PASSWORD = 'ProfilePass1';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

describe('profile routes', () => {
  let userId;
  let token;
  let uploadedAvatarPath;

  beforeAll(async () => {
    const passwordHash = await bcrypt.hash(PASSWORD, 10);
    const inserted = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, $3, $4, 'user', TRUE) RETURNING id`,
      [`profile-${SUFFIX}@titangold.test`, `profile_${SUFFIX}`, passwordHash, 'Profile User'],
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
    if (uploadedAvatarPath && fs.existsSync(uploadedAvatarPath)) {
      fs.unlinkSync(uploadedAvatarPath);
    }
    if (userId) {
      await query('DELETE FROM user_sessions WHERE user_id = $1', [userId]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [userId]).catch(() => {});
    }
  }, 30000);

  it('GET /api/v1/profile/details without auth returns 401', async () => {
    const response = await request(app).get('/api/v1/profile/details');
    expect(response.status).toBe(401);
  });

  it('GET /api/v1/profile/details returns profile payload', async () => {
    const response = await request(app)
      .get('/api/v1/profile/details')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body.profile.email).toBe(`profile-${SUFFIX}@titangold.test`);
    expect(response.body.metrics).toEqual(expect.any(Array));
  });

  it('PUT /api/v1/profile/details rejects invalid email', async () => {
    const response = await request(app)
      .put('/api/v1/profile/details')
      .set('Authorization', `Bearer ${token}`)
      .send({ email: 'not-an-email' });
    expect(response.status).toBe(400);
  });

  it('PUT /api/v1/profile/details updates profile fields', async () => {
    const response = await request(app)
      .put('/api/v1/profile/details')
      .set('Authorization', `Bearer ${token}`)
      .send({
        fullName: `Profile ${SUFFIX}`,
        jobTitle: 'Analyst',
        timezone: 'UTC',
        location: 'Lab',
      });
    expect(response.status).toBe(200);
    expect(response.body.profile.fullName).toBe(`Profile ${SUFFIX}`);
  });

  it('PUT /api/v1/profile/communications rejects unknown keys', async () => {
    const response = await request(app)
      .put('/api/v1/profile/communications')
      .set('Authorization', `Bearer ${token}`)
      .send({ unknownPref: true });
    expect(response.status).toBe(400);
  });

  it('PUT /api/v1/profile/communications updates allowed keys', async () => {
    const response = await request(app)
      .put('/api/v1/profile/communications')
      .set('Authorization', `Bearer ${token}`)
      .send({ emailReports: false, weeklyDigest: true });
    expect(response.status).toBe(200);
    expect(response.body.communications.emailReports).toBe(false);
  });

  it('POST /api/v1/profile/change-password requires both passwords', async () => {
    const response = await request(app)
      .post('/api/v1/profile/change-password')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: PASSWORD });
    expect(response.status).toBe(400);
  });

  it('POST /api/v1/profile/change-password rejects short new password', async () => {
    const response = await request(app)
      .post('/api/v1/profile/change-password')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: PASSWORD, newPassword: '123' });
    expect(response.status).toBe(400);
  });

  it('POST /api/v1/profile/change-password fails closed on wrong current password', async () => {
    const response = await request(app)
      .post('/api/v1/profile/change-password')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: 'WrongPass1', newPassword: 'NextPass1' });
    expect(response.status).toBe(401);
  });

  it('POST /api/v1/profile/change-password updates password', async () => {
    const response = await request(app)
      .post('/api/v1/profile/change-password')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: PASSWORD, newPassword: 'NextPass1' });
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
  });

  it('POST /api/v1/profile/avatar returns 400 when no file is uploaded', async () => {
    const response = await request(app)
      .post('/api/v1/profile/avatar')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(400);
  });

  it('POST /api/v1/profile/avatar uploads an image', async () => {
    const response = await request(app)
      .post('/api/v1/profile/avatar')
      .set('Authorization', `Bearer ${token}`)
      .attach('avatar', PNG_1X1, { filename: 'avatar.png', contentType: 'image/png' });
    expect(response.status).toBe(200);
    expect(response.body.avatarUrl).toMatch(/^\/uploads\/avatars\//);
    uploadedAvatarPath = path.join(__dirname, '..', '..', response.body.avatarUrl.replace(/^\//, ''));
  });

  it('GET /api/v1/profile/missing returns 404', async () => {
    const response = await request(app)
      .get('/api/v1/profile/missing')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(404);
  });
});
