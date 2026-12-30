/**
 * Telegram publisher routes — authn/authz, validation, dry-run, not-found.
 * Telegram Bot API is mocked. Runtime mode stays dry_run.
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
process.env.MASTER_KEY =
  process.env.MASTER_KEY || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const originalFetch = global.fetch;
global.fetch = async (url) => {
  const href = String(url);
  if (href.includes('api.telegram.org')) {
    throw new Error('live Telegram is forbidden in publisher route tests');
  }
  if (typeof originalFetch === 'function') return originalFetch(url);
  throw new Error(`unexpected fetch ${href}`);
};

const { default: app } = await import('../../server.js');
const { query } = await import('../../database/db.js');

const SUFFIX = crypto.randomUUID().slice(0, 8);
const unique = `r3e-pub-rt-${SUFFIX}`;
const BASE = '/api/v1/data-hub/telegram-publishers';
let admin;
let trader;
let viewer;
let sourceId;
let publisherId;
let mappingId;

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

describe('telegram publisher routes', () => {
  beforeAll(async () => {
    admin = await createAuthedUser('admin');
    trader = await createAuthedUser('trader');
    viewer = await createAuthedUser('user');
    const source = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config)
       VALUES ($1, 'rss', $2, 'uncategorized', true, '{}'::jsonb) RETURNING id`,
      [`${unique}-src`, `https://${unique}.example.test/feed`],
    );
    sourceId = source.rows[0].id;
  }, 40000);

  afterAll(async () => {
    global.fetch = originalFetch;
    try {
      if (publisherId) {
        await query(`DELETE FROM publisher_delivery_history WHERE publisher_id = $1`, [publisherId]);
        await query(`DELETE FROM datahub_publisher_source_mappings WHERE publisher_id = $1`, [publisherId]);
        await query(`DELETE FROM telegram_publishers WHERE id = $1`, [publisherId]);
      }
      await query(`DELETE FROM telegram_publishers WHERE name LIKE $1`, [`${unique}%`]);
      if (sourceId) await query(`DELETE FROM data_sources WHERE id = $1`, [sourceId]);
      for (const fixture of [admin, trader, viewer]) {
        if (!fixture?.userId) continue;
        await query(`DELETE FROM user_sessions WHERE user_id = $1`, [fixture.userId]);
        await query(`DELETE FROM users WHERE id = $1`, [fixture.userId]);
      }
    } catch (error) {
      console.error('publisher routes cleanup', error.message);
    }
  });

  it('rejects unauthenticated reads and forbids user writes', async () => {
    expect((await request(app).get(BASE)).status).toBe(401);
    const forbidden = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ name: `${unique}-nope`, channel_id: '@x' });
    expect(forbidden.status).toBe(403);
  });

  it('creates, lists, updates, tests, maps, publishes dry-run, and reads history', async () => {
    const invalid = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ name: '' });
    expect(invalid.status).toBe(400);

    const created = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({
        name: `${unique}-pub`,
        channel_id: `@${unique}`,
        bot_token: 'fixture-token',
        template: '{message}',
      });
    expect(created.status).toBe(201);
    publisherId = created.body.id;
    expect(created.body.has_bot_token).toBe(true);

    const listed = await request(app).get(BASE).set('Authorization', `Bearer ${viewer.token}`);
    expect(listed.status).toBe(200);
    expect(listed.body.publishers.some((p) => p.id === publisherId)).toBe(true);

    const runtime = await request(app)
      .get(`${BASE}/runtime-mode`)
      .set('Authorization', `Bearer ${viewer.token}`);
    expect(runtime.status).toBe(200);
    expect(runtime.body.configuredMode).toBeDefined();

    const traderMode = await request(app)
      .put(`${BASE}/runtime-mode`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({
        mode: 'dry_run',
        confirm_runtime_mode_change: true,
        reason: 'keep dry run for tests',
      });
    expect(traderMode.status).toBe(403);

    const badMode = await request(app)
      .put(`${BASE}/runtime-mode`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ mode: 'live', confirm_runtime_mode_change: true, reason: 'attempt live' });
    expect(badMode.status).toBe(400);

    const keepDry = await request(app)
      .put(`${BASE}/runtime-mode`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        mode: 'dry_run',
        confirm_runtime_mode_change: true,
        reason: 'restore safest dry-run mode',
      });
    expect(keepDry.status).toBe(200);

    const audit = await request(app)
      .get(`${BASE}/runtime-mode/audit`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(audit.status).toBe(200);

    const viewerAudit = await request(app)
      .get(`${BASE}/runtime-mode/audit`)
      .set('Authorization', `Bearer ${viewer.token}`);
    expect(viewerAudit.status).toBe(403);

    const updated = await request(app)
      .put(`${BASE}/${publisherId}`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ name: `${unique}-pub-2`, template: 'T: {message}' });
    expect(updated.status).toBe(200);
    expect(updated.body.name).toBe(`${unique}-pub-2`);

    const missingUpdate = await request(app)
      .put(`${BASE}/00000000-0000-4000-8000-000000000081`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ name: 'missing' });
    expect(missingUpdate.status).toBe(404);

    const badId = await request(app)
      .put(`${BASE}/not-a-uuid`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ name: 'x' });
    expect(badId.status).toBe(400);

    const testSend = await request(app)
      .post(`${BASE}/${publisherId}/test`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ message: 'dry test' });
    expect(testSend.status).toBe(200);
    expect(testSend.body.dry_run).toBe(true);

    const mapping = await request(app)
      .post(`${BASE}/mappings`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ source_id: sourceId, publisher_id: publisherId, is_enabled: true });
    expect(mapping.status).toBe(201);
    mappingId = mapping.body.id;

    const mappings = await request(app)
      .get(`${BASE}/mappings`)
      .set('Authorization', `Bearer ${viewer.token}`);
    expect(mappings.status).toBe(200);

    const mappingUpdate = await request(app)
      .put(`${BASE}/mappings/${mappingId}`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ is_enabled: true });
    expect(mappingUpdate.status).toBe(200);

    const unconfirmed = await request(app)
      .post(`${BASE}/${publisherId}/publish`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({
        message: 'no confirm',
        confirm_publish: false,
        source_id: sourceId,
      });
    expect(unconfirmed.status).toBe(400);

    const published = await request(app)
      .post(`${BASE}/${publisherId}/publish`)
      .set('Authorization', `Bearer ${trader.token}`)
      .send({
        message: 'dry publish',
        confirm_publish: true,
        source_id: sourceId,
      });
    expect(published.status).toBe(200);
    expect(published.body.dry_run).toBe(true);

    const history = await request(app)
      .get(`${BASE}/${publisherId}/history?limit=10&offset=0`)
      .set('Authorization', `Bearer ${viewer.token}`);
    expect(history.status).toBe(200);
    expect(history.body.data.length).toBeGreaterThanOrEqual(1);

    const missingHistory = await request(app)
      .get(`${BASE}/00000000-0000-4000-8000-000000000082/history`)
      .set('Authorization', `Bearer ${viewer.token}`);
    expect(missingHistory.status).toBe(404);

    const disabledMapping = await request(app)
      .delete(`${BASE}/mappings/${mappingId}`)
      .set('Authorization', `Bearer ${trader.token}`);
    expect(disabledMapping.status).toBe(200);
    expect(disabledMapping.body.is_enabled).toBe(false);
  });

  it('disables a publisher and 404s a missing disable', async () => {
    const missing = await request(app)
      .delete(`${BASE}/00000000-0000-4000-8000-000000000083`)
      .set('Authorization', `Bearer ${trader.token}`);
    expect(missing.status).toBe(404);

    const disabled = await request(app)
      .delete(`${BASE}/${publisherId}`)
      .set('Authorization', `Bearer ${trader.token}`);
    expect(disabled.status).toBe(200);

    const again = await request(app)
      .delete(`${BASE}/${publisherId}`)
      .set('Authorization', `Bearer ${trader.token}`);
    expect(again.status).toBe(200);
    expect(again.body.message).toMatch(/already disabled/i);
  });
});
