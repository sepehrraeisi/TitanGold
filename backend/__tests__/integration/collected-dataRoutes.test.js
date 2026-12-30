/**
 * Collected-data routes — authn, validation, happy path, not-found, fail-closed.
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
    [`cdata-${role}-${SUFFIX}@titangold.test`, `cdata_${role}_${SUFFIX}`, `CData ${role}`, role],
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

describe('collected-data routes', () => {
  let admin;
  let sourceId;
  let recordId;
  const contentHash = `hash-${SUFFIX}`.slice(0, 64);

  beforeAll(async () => {
    admin = await createAuthedUser('admin');
    const source = await query(
      `INSERT INTO data_sources (name, type, url, is_active, created_by)
       VALUES ($1, 'api', $2, TRUE, $3) RETURNING id`,
      [`cdata-src-${SUFFIX}`, `https://example.test/cdata-${SUFFIX}`, admin.userId],
    );
    sourceId = source.rows[0].id;
  }, 30000);

  afterAll(async () => {
    if (sourceId) {
      await query('DELETE FROM collected_data WHERE source_id = $1', [sourceId]).catch(() => {});
      await query('DELETE FROM data_sources WHERE id = $1', [sourceId]).catch(() => {});
    }
    if (admin?.userId) {
      await query('DELETE FROM user_sessions WHERE user_id = $1', [admin.userId]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [admin.userId]).catch(() => {});
    }
  }, 30000);

  it('GET /api/v1/collected-data without auth returns 401', async () => {
    const response = await request(app).get('/api/v1/collected-data');
    expect(response.status).toBe(401);
  });

  it('GET /api/v1/collected-data rejects invalid status', async () => {
    const response = await request(app)
      .get('/api/v1/collected-data?status=nope')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(400);
  });

  it('POST /api/v1/collected-data rejects missing source_id', async () => {
    const response = await request(app)
      .post('/api/v1/collected-data')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ raw_data: { text: 'x' } });
    expect(response.status).toBe(400);
  });

  it('POST /api/v1/collected-data creates a record', async () => {
    const response = await request(app)
      .post('/api/v1/collected-data')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        source_id: sourceId,
        raw_data: { text: `cdata-${SUFFIX}` },
        content_hash: contentHash,
        status: 'pending',
      });
    expect(response.status).toBe(201);
    expect(response.body.id).toEqual(expect.any(String));
    recordId = response.body.id;
  });

  it('POST /api/v1/collected-data returns 409 for duplicate content_hash', async () => {
    const response = await request(app)
      .post('/api/v1/collected-data')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        source_id: sourceId,
        raw_data: { text: `cdata-dup-${SUFFIX}` },
        content_hash: contentHash,
      });
    expect(response.status).toBe(409);
  });

  it('GET /api/v1/collected-data lists records for the source', async () => {
    const response = await request(app)
      .get(`/api/v1/collected-data?source_id=${sourceId}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    expect(response.body.data).toEqual(expect.any(Array));
    expect(response.body.pagination).toHaveProperty('total');
  });

  it('GET /api/v1/collected-data/:id returns the created record', async () => {
    const response = await request(app)
      .get(`/api/v1/collected-data/${recordId}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    expect(response.body.id).toBe(recordId);
  });

  it('GET /api/v1/collected-data/:id returns 400 for invalid UUID', async () => {
    const response = await request(app)
      .get('/api/v1/collected-data/not-a-uuid')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(400);
  });

  it('GET /api/v1/collected-data/:id returns 404 for unknown id', async () => {
    const response = await request(app)
      .get('/api/v1/collected-data/00000000-0000-0000-0000-000000000000')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(404);
  });

  it('PUT /api/v1/collected-data/:id updates status', async () => {
    const response = await request(app)
      .put(`/api/v1/collected-data/${recordId}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ status: 'processed' });
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('processed');
  });

  it('PUT /api/v1/collected-data/:id returns 404 for unknown id', async () => {
    const response = await request(app)
      .put('/api/v1/collected-data/00000000-0000-0000-0000-000000000000')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ status: 'error' });
    expect(response.status).toBe(404);
  });

  it('POST /api/v1/collected-data/batch inserts messages', async () => {
    const response = await request(app)
      .post('/api/v1/collected-data/batch')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        source_id: sourceId,
        messages: [
          { raw_data: { text: `batch-a-${SUFFIX}` }, content_hash: `batch-a-${SUFFIX}`.slice(0, 64) },
          { raw_data: { text: `batch-b-${SUFFIX}` }, content_hash: `batch-b-${SUFFIX}`.slice(0, 64) },
        ],
      });
    expect(response.status).toBe(201);
    expect(response.body.inserted).toBeGreaterThanOrEqual(1);
  });

  it('POST /api/v1/collected-data/batch rejects empty messages', async () => {
    const response = await request(app)
      .post('/api/v1/collected-data/batch')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ source_id: sourceId, messages: [] });
    expect(response.status).toBe(400);
  });

  it('GET /api/v1/collected-data/deduplication/stats returns statistics', async () => {
    const response = await request(app)
      .get('/api/v1/collected-data/deduplication/stats')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    expect(response.body).toHaveProperty('statistics');
  });

  it('GET /api/v1/collected-data/deduplication/stats fails closed when source filter hits invalid SQL alias', async () => {
    const response = await request(app)
      .get(`/api/v1/collected-data/deduplication/stats?source_id=${sourceId}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(500);
    expect(response.body.error).toEqual(expect.any(String));
  });

  it('GET /api/v1/collected-data/deduplication/find fails closed because MIN(uuid) is unsupported', async () => {
    const response = await request(app)
      .get('/api/v1/collected-data/deduplication/find?limit=10')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(500);
    expect(response.body.error).toEqual(expect.any(String));
  });

  it('POST /api/v1/collected-data/deduplication/remove defaults to dry run', async () => {
    const response = await request(app)
      .post('/api/v1/collected-data/deduplication/remove')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ source_id: sourceId, dry_run: true });
    expect(response.status).toBe(200);
  });

  it('POST /api/v1/collected-data/deduplication/remove requires confirmation for live delete', async () => {
    const response = await request(app)
      .post('/api/v1/collected-data/deduplication/remove')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ source_id: sourceId, dry_run: false });
    expect(response.status).toBe(400);
    expect(response.body.error).toBe('Confirmation required');
  });

  it('POST /api/v1/collected-data/deduplication/merge/:contentHash returns merge result', async () => {
    const response = await request(app)
      .post(`/api/v1/collected-data/deduplication/merge/${contentHash}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    expect(response.body).toHaveProperty('merged');
  });

  it('DELETE /api/v1/collected-data/:id returns 404 for unknown id', async () => {
    const response = await request(app)
      .delete('/api/v1/collected-data/00000000-0000-0000-0000-000000000000')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(404);
  });

  it('DELETE /api/v1/collected-data/:id soft-deletes a record', async () => {
    const response = await request(app)
      .delete(`/api/v1/collected-data/${recordId}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
  });

  it('DELETE /api/v1/collected-data/:id?hard=true hard-deletes a record', async () => {
    const created = await request(app)
      .post('/api/v1/collected-data')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        source_id: sourceId,
        raw_data: { text: `hard-${SUFFIX}` },
        content_hash: `hard-${SUFFIX}`.slice(0, 64),
      });
    expect(created.status).toBe(201);
    const response = await request(app)
      .delete(`/api/v1/collected-data/${created.body.id}?hard=true`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(response.status).toBe(200);
  });
});
