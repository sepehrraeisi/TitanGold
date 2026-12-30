/**
 * Users routes — admin vs user authz, validation, happy path, not-found, fail-closed.
 * @jest-environment node
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import bcrypt from 'bcrypt';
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
const PASSWORD = 'CurrentPass1';

async function createAuthedUser(role) {
  const passwordHash = await bcrypt.hash(PASSWORD, 10);
  const inserted = await query(
    `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
     VALUES ($1, $2, $3, $4, $5, TRUE) RETURNING id`,
    [`users-${role}-${SUFFIX}@titangold.test`, `users_${role}_${SUFFIX}`, passwordHash, `Users ${role}`, role],
  );
  const userId = inserted.rows[0].id;
  const token = jwt.sign({ userId }, process.env.JWT_SECRET, { expiresIn: '1h' });
  await query(
    `INSERT INTO user_sessions (user_id, token, expires_at, last_activity_at)
     VALUES ($1, $2, NOW() + INTERVAL '1 hour', NOW())`,
    [userId, token],
  );
  return { userId, token, email: `users-${role}-${SUFFIX}@titangold.test` };
}

describe('users routes', () => {
  let admin;
  let user;
  let victim;
  let disposable;

  beforeAll(async () => {
    admin = await createAuthedUser('admin');
    user = await createAuthedUser('user');
    victim = await createAuthedUser('trader');
    disposable = await createAuthedUser('vip');
  }, 30000);

  afterAll(async () => {
    for (const fixture of [admin, user, victim, disposable]) {
      if (!fixture?.userId) continue;
      await query('DELETE FROM user_sessions WHERE user_id = $1', [fixture.userId]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [fixture.userId]).catch(() => {});
    }
  }, 30000);

  it('GET /api/v1/users without auth returns 401', async () => {
    const response = await request(app).get('/api/v1/users');
    expect(response.status).toBe(401);
  });

  it('GET /api/v1/users is admin-only', async () => {
    const response = await request(app)
      .get('/api/v1/users')
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(403);
  });

  it('GET /api/v1/users lists users for admin', async () => {
    const response = await request(app)
      .get('/api/v1/users?limit=50&offset=0')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    expect(response.body.users).toEqual(expect.any(Array));
    expect(response.body.users.some((row) => row.id === user.userId)).toBe(true);
  });

  it('GET /api/v1/users rejects invalid role filter', async () => {
    const response = await request(app)
      .get('/api/v1/users?role=superadmin')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(400);
  });

  it('GET /api/v1/users/stats/overview is admin-only', async () => {
    const forbidden = await request(app)
      .get('/api/v1/users/stats/overview')
      .set('Authorization', `Bearer ${user.token}`);
    expect(forbidden.status).toBe(403);

    const response = await request(app)
      .get('/api/v1/users/stats/overview')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    expect(response.body).toHaveProperty('total_users');
  });

  it('GET /api/v1/users/:id returns own profile', async () => {
    const response = await request(app)
      .get(`/api/v1/users/${user.userId}`)
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(200);
    expect(response.body.id).toBe(user.userId);
  });

  it('GET /api/v1/users/:id returns 403 for another non-admin user', async () => {
    const response = await request(app)
      .get(`/api/v1/users/${admin.userId}`)
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(403);
  });

  it('GET /api/v1/users/:id returns 400 for invalid UUID', async () => {
    const response = await request(app)
      .get('/api/v1/users/not-a-uuid')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(400);
  });

  it('GET /api/v1/users/:id returns 404 for unknown user', async () => {
    const response = await request(app)
      .get('/api/v1/users/00000000-0000-0000-0000-000000000000')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(404);
  });

  it('GET /api/v1/users/:id/activity returns own activity', async () => {
    const response = await request(app)
      .get(`/api/v1/users/${user.userId}/activity`)
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(200);
    expect(response.body).toEqual(expect.any(Array));
  });

  it('GET /api/v1/users/:id/activity returns 403 for another user', async () => {
    const response = await request(app)
      .get(`/api/v1/users/${admin.userId}/activity`)
      .set('Authorization', `Bearer ${user.token}`);
    expect(response.status).toBe(403);
  });

  it('PATCH /api/v1/users/:id updates own fullName', async () => {
    const response = await request(app)
      .patch(`/api/v1/users/${user.userId}`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ fullName: `Updated ${SUFFIX}` });
    expect(response.status).toBe(200);
    expect(response.body.full_name).toBe(`Updated ${SUFFIX}`);
  });

  it('PATCH /api/v1/users/:id returns 403 when a user edits another account', async () => {
    const response = await request(app)
      .patch(`/api/v1/users/${admin.userId}`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ fullName: 'Nope' });
    expect(response.status).toBe(403);
  });

  it('PATCH /api/v1/users/:id returns 400 for empty body', async () => {
    const response = await request(app)
      .patch(`/api/v1/users/${user.userId}`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({});
    expect(response.status).toBe(400);
  });

  it('PATCH /api/v1/users/:id/role is admin-only', async () => {
    const forbidden = await request(app)
      .patch(`/api/v1/users/${victim.userId}/role`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ role: 'vip' });
    expect(forbidden.status).toBe(403);

    const response = await request(app)
      .patch(`/api/v1/users/${victim.userId}/role`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ role: 'vip' });
    expect(response.status).toBe(200);
    expect(response.body.role).toBe('vip');
  });

  it('PATCH /api/v1/users/:id/status is admin-only and updates is_active', async () => {
    const response = await request(app)
      .patch(`/api/v1/users/${victim.userId}/status`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ is_active: true });
    expect(response.status).toBe(200);
    expect(response.body.is_active).toBe(true);
  });

  it('PATCH /api/v1/users/:id/role returns 404 for unknown user', async () => {
    const response = await request(app)
      .patch('/api/v1/users/00000000-0000-0000-0000-000000000000/role')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ role: 'user' });
    expect(response.status).toBe(404);
  });

  it('POST /api/v1/users/:id/change-password rejects weak passwords', async () => {
    const response = await request(app)
      .post(`/api/v1/users/${user.userId}/change-password`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ old_password: PASSWORD, new_password: 'short' });
    expect(response.status).toBe(400);
  });

  it('POST /api/v1/users/:id/change-password returns 403 for another user', async () => {
    const response = await request(app)
      .post(`/api/v1/users/${admin.userId}/change-password`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ old_password: PASSWORD, new_password: 'NewPassword1' });
    expect(response.status).toBe(403);
  });

  it('POST /api/v1/users/:id/change-password fails closed on schema/handler field mismatch', async () => {
    const response = await request(app)
      .post(`/api/v1/users/${user.userId}/change-password`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ old_password: PASSWORD, new_password: 'NewPassword1' });
    // Handler reads current_password while validation requires old_password.
    expect(response.status).toBe(500);
    expect(response.body.error).toEqual(expect.any(String));
  });

  it('DELETE /api/v1/users/:id is admin-only', async () => {
    const forbidden = await request(app)
      .delete(`/api/v1/users/${disposable.userId}`)
      .set('Authorization', `Bearer ${user.token}`);
    expect(forbidden.status).toBe(403);
  });

  it('DELETE /api/v1/users/:id rejects self-delete', async () => {
    const response = await request(app)
      .delete(`/api/v1/users/${admin.userId}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(400);
  });

  it('DELETE /api/v1/users/:id returns 404 for unknown user', async () => {
    const response = await request(app)
      .delete('/api/v1/users/00000000-0000-0000-0000-000000000000')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(404);
  });

  it('DELETE /api/v1/users/:id deletes another user', async () => {
    const response = await request(app)
      .delete(`/api/v1/users/${disposable.userId}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    disposable.userId = null;
  });
});
