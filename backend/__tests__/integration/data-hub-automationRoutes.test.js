/**
 * Data Hub automation routes — authn/authz, validation, dry-run, not-found.
 * Does not dispatch the shared pending queue globally.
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
const unique = `r3e-auto-rt-${SUFFIX}`;
const BASE = '/api/v1/data-hub/automation';
let admin;
let trader;
let viewer;
let publisherId;
let sourceId;
let topicId;
let queueId;
const topicIds = [];

async function createAuthedUser(role) {
  const inserted = await query(
    `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
     VALUES ($1, $2, 'hashed', $3, $4, TRUE) RETURNING id`,
    [`${unique}-${role}@titangold.test`, `${unique.replace(/-/g, '_')}_${role}`.slice(0, 40), `R3E ${role}`, role],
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

describe('data-hub automation routes', () => {
  beforeAll(async () => {
    admin = await createAuthedUser('admin');
    trader = await createAuthedUser('trader');
    viewer = await createAuthedUser('user');

    const publisher = await query(
      `INSERT INTO telegram_publishers (name, channel_id, is_active, language, template)
       VALUES ($1, $2, true, 'en', '{message}') RETURNING id`,
      [`${unique}-pub`, `@${unique}`],
    );
    publisherId = publisher.rows[0].id;

    const source = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config)
       VALUES ($1, 'rss', $2, 'uncategorized', true, '{}'::jsonb) RETURNING id`,
      [`${unique}-src`, `https://${unique}.example.test/feed`],
    );
    sourceId = source.rows[0].id;
  }, 40000);

  afterAll(async () => {
    try {
      if (topicIds.length) {
        await query(`DELETE FROM datahub_automation_executions WHERE topic_id = ANY($1::uuid[])`, [topicIds]);
        await query(`DELETE FROM datahub_automation_queue WHERE topic_id = ANY($1::uuid[])`, [topicIds]);
        await query(`DELETE FROM datahub_automation_topics WHERE id = ANY($1::uuid[])`, [topicIds]);
      }
      if (publisherId) {
        await query(`DELETE FROM datahub_publisher_source_mappings WHERE publisher_id = $1`, [publisherId]);
        await query(`DELETE FROM publisher_delivery_history WHERE publisher_id = $1`, [publisherId]);
        await query(`DELETE FROM telegram_publishers WHERE id = $1`, [publisherId]);
      }
      if (sourceId) {
        await query(`DELETE FROM collected_data WHERE source_id = $1`, [sourceId]);
        await query(`DELETE FROM data_sources WHERE id = $1`, [sourceId]);
      }
      for (const fixture of [admin, trader, viewer]) {
        if (!fixture?.userId) continue;
        await query(`DELETE FROM user_sessions WHERE user_id = $1`, [fixture.userId]);
        await query(`DELETE FROM users WHERE id = $1`, [fixture.userId]);
      }
    } catch (error) {
      console.error('automation routes cleanup', error.message);
    }
  });

  it('rejects unauthenticated reads and forbids user writes', async () => {
    expect((await request(app).get(`${BASE}/overview`)).status).toBe(401);
    const forbidden = await request(app)
      .post(`${BASE}/topics`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ name: `${unique}-nope`, agentId: 'sentiment' });
    expect(forbidden.status).toBe(403);
  });

  it('lists overview/topics/schedule/queue/executions for authenticated users', async () => {
    const overview = await request(app)
      .get(`${BASE}/overview`)
      .set('Authorization', `Bearer ${viewer.token}`);
    expect(overview.status).toBe(200);

    const topics = await request(app)
      .get(`${BASE}/topics`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(topics.status).toBe(200);
    expect(Array.isArray(topics.body.topics)).toBe(true);

    const schedule = await request(app)
      .get(`${BASE}/schedule`)
      .set('Authorization', `Bearer ${trader.token}`);
    expect(schedule.status).toBe(200);

    const queue = await request(app)
      .get(`${BASE}/queue?status=pending&limit=5`)
      .set('Authorization', `Bearer ${trader.token}`);
    expect(queue.status).toBe(200);

    const executions = await request(app)
      .get(`${BASE}/executions?limit=5&offset=0`)
      .set('Authorization', `Bearer ${trader.token}`);
    expect(executions.status).toBe(200);
  });

  it('creates, validates, updates, test-runs, and deletes topics with fail-closed gates', async () => {
    const invalid = await request(app)
      .post(`${BASE}/topics`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ agentId: 'sentiment' });
    expect(invalid.status).toBe(400);

    const created = await request(app)
      .post(`${BASE}/topics`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({
        name: `${unique}-topic`,
        agentId: 'sentiment',
        publisherTargets: [publisherId],
        enabled: true,
        priority: 'high',
      });
    expect(created.status).toBe(201);
    topicId = created.body.topic.id;
    topicIds.push(topicId);

    const missingPub = await request(app)
      .post(`${BASE}/topics`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({
        name: `${unique}-bad`,
        agentId: 'sentiment',
        publisherTargets: ['00000000-0000-4000-8000-000000000091'],
      });
    expect(missingPub.status).toBeGreaterThanOrEqual(400);

    const validated = await request(app)
      .post(`${BASE}/topics/${topicId}/validate`)
      .set('Authorization', `Bearer ${trader.token}`);
    expect(validated.status).toBe(200);

    const missingValidate = await request(app)
      .post(`${BASE}/topics/00000000-0000-4000-8000-000000000092/validate`)
      .set('Authorization', `Bearer ${trader.token}`);
    expect(missingValidate.status).toBe(404);

    const updated = await request(app)
      .put(`${BASE}/topics/${topicId}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: `${unique}-topic-2` });
    expect(updated.status).toBe(200);

    const missingUpdate = await request(app)
      .put(`${BASE}/topics/00000000-0000-4000-8000-000000000093`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ name: 'x' });
    expect(missingUpdate.status).toBe(404);

    const liveTest = await request(app)
      .post(`${BASE}/test-run`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ topic_id: topicId, dry_run: false, confirm_live: false });
    expect(liveTest.status).toBe(400);
    expect(liveTest.body.code).toBe('LIVE_CONFIRMATION_REQUIRED');

    const dryTest = await request(app)
      .post(`${BASE}/test-run`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ topic_id: topicId, dry_run: true });
    expect(dryTest.status).toBe(200);

    const scheduleWriteForbidden = await request(app)
      .put(`${BASE}/schedule`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ intervalMinutes: 15 });
    expect(scheduleWriteForbidden.status).toBe(403);

    const badSchedule = await request(app)
      .put(`${BASE}/schedule`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ intervalMinutes: 0 });
    expect(badSchedule.status).toBe(400);
  });

  it('dispatches a unique queue item dry-run and fail-closes live, missing, and retry paths', async () => {
    const record = await query(
      `INSERT INTO collected_data (source_id, raw_data, normalized_data, status, metadata, processed_at, collected_at)
       VALUES ($1, $2::jsonb, $3::jsonb, 'processed', '{}'::jsonb, NOW(), NOW()) RETURNING id`,
      [
        sourceId,
        JSON.stringify({ title: `${unique} title` }),
        JSON.stringify({ title: `${unique} title`, content: `${unique} body` }),
      ],
    );
    const queued = await query(
      `INSERT INTO datahub_automation_queue
         (topic_id, publisher_id, record_id, agent_id, status, priority, payload_preview)
       VALUES ($1, $2, $3, 'sentiment', 'pending', 2, $4)
       RETURNING id`,
      [topicId, publisherId, record.rows[0].id, `${unique} preview`],
    );
    queueId = queued.rows[0].id;

    const liveDispatch = await request(app)
      .post(`${BASE}/queue/${queueId}/dispatch`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ dry_run: false, confirm_live: false });
    expect(liveDispatch.status).toBe(400);

    const missingItem = await request(app)
      .post(`${BASE}/queue/00000000-0000-4000-8000-000000000094/dispatch`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ dry_run: true });
    expect(missingItem.status).toBe(404);

    const dispatched = await request(app)
      .post(`${BASE}/queue/${queueId}/dispatch`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ dry_run: true });
    expect(dispatched.status).toBe(200);

    const failTarget = await query(
      `INSERT INTO datahub_automation_queue
         (topic_id, publisher_id, record_id, agent_id, status, priority, payload_preview)
       VALUES ($1, $2, $3, 'sentiment', 'pending', 2, $4)
       RETURNING id`,
      [topicId, publisherId, record.rows[0].id, `${unique} fail`],
    );
    const failed = await request(app)
      .patch(`${BASE}/queue/${failTarget.rows[0].id}`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ error_message: 'manual fail' });
    expect(failed.status).toBe(200);

    const missingFail = await request(app)
      .patch(`${BASE}/queue/00000000-0000-4000-8000-000000000095`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ error_message: 'x' });
    expect(missingFail.status).toBe(404);

    const retryMissing = await request(app)
      .post(`${BASE}/executions/00000000-0000-4000-8000-000000000096/retry`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ dry_run: true });
    expect(retryMissing.status).toBe(404);

    const liveQueue = await request(app)
      .post(`${BASE}/queue/dispatch`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ dry_run: false, confirm_live: false });
    expect(liveQueue.status).toBe(400);

    const deleted = await request(app)
      .delete(`${BASE}/topics/${topicId}`)
      .set('Authorization', `Bearer ${trader.token}`);
    expect(deleted.status).toBe(200);

    const missingDelete = await request(app)
      .delete(`${BASE}/topics/${topicId}`)
      .set('Authorization', `Bearer ${trader.token}`);
    expect(missingDelete.status).toBe(404);
  });
});
