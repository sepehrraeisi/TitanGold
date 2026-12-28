/**
 * Telegram analytics routes — authn/authz, validation, happy path, fail-closed.
 * TELEGRAM_READ_MODE=auth-role. Unique fixtures. No live Telegram.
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
process.env.TELEGRAM_READ_MODE = 'auth-role';

const { default: app } = await import('../../server.js');
const { query } = await import('../../database/db.js');

const SUFFIX = crypto.randomUUID().slice(0, 8);
const unique = `r3e-tg-rt-${SUFFIX}`;
let admin;
let trader;
let viewer;
let channelUuid;
let messageUuid;
let processedId;
let createdView = false;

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

async function ensurePipelineStatsView() {
  const existing = await query(`SELECT to_regclass('public.telegram_pipeline_stats') AS rel`);
  if (existing.rows[0].rel) return;
  await query(`
    CREATE OR REPLACE VIEW telegram_pipeline_stats AS
    SELECT
      COUNT(*) as total_messages,
      COUNT(*) FILTER (WHERE processing_status = 'completed') as processed_count,
      COUNT(*) FILTER (WHERE processing_status = 'pending') as pending_count,
      COUNT(*) FILTER (WHERE processing_status = 'failed') as failed_count,
      COUNT(*) FILTER (WHERE is_actionable = true) as actionable_count,
      COUNT(*) FILTER (WHERE signal_type IS NOT NULL) as signal_count,
      AVG(processing_duration_ms) as avg_processing_time_ms,
      COUNT(DISTINCT channel_id) as channels_with_data
    FROM processed_telegram_messages
    WHERE created_at > NOW() - INTERVAL '24 hours'
  `);
  createdView = true;
}

describe('telegram routes', () => {
  beforeAll(async () => {
    await ensurePipelineStatsView();
    admin = await createAuthedUser('admin');
    trader = await createAuthedUser('trader');
    viewer = await createAuthedUser('user');

    const channel = await query(
      `INSERT INTO telegram_channels (channel_id, username, title, is_active)
       VALUES ($1, $2, $3, true) RETURNING id`,
      [Number(`6${SUFFIX.replace(/\D/g, '1').slice(0, 8).padEnd(8, '1')}`), unique.replace(/-/g, '').slice(0, 20), `${unique} ch`],
    );
    channelUuid = channel.rows[0].id;

    const message = await query(
      `INSERT INTO telegram_messages (message_id, channel_id, message_text, telegram_created_at)
       VALUES ($1, $2, $3, NOW()) RETURNING id`,
      [Number(`5${SUFFIX.replace(/\D/g, '2').slice(0, 8).padEnd(8, '2')}`), channelUuid, `${unique} body`],
    );
    messageUuid = message.rows[0].id;

    const processed = await query(
      `INSERT INTO processed_telegram_messages
         (raw_message_id, channel_id, cleaned_text, sentiment, importance_level, processing_status, is_actionable)
       VALUES ($1, $2, $3, 'neutral', 'high', 'completed', true)
       RETURNING id`,
      [messageUuid, channelUuid, `${unique} cleaned`],
    );
    processedId = processed.rows[0].id;

    await query(
      `INSERT INTO telegram_news_events
         (processed_message_id, primary_category, market_impact_level, event_urgency, regions, countries, is_breaking)
       VALUES ($1, 'GEOPOLITICAL', 'high', 'high', ARRAY['MIDDLE_EAST'], ARRAY['Iran'], true)`,
      [processedId],
    );

    await query(
      `INSERT INTO telegram_agent_impacts
         (processed_message_id, agent_key, agent_name, impact_score, requires_action, priority_level)
       VALUES ($1, 'sentiment', 'Sentiment', 0.91, true, 'high')`,
      [processedId],
    );
  }, 40000);

  afterAll(async () => {
    try {
      if (processedId) {
        await query(`DELETE FROM telegram_agent_impacts WHERE processed_message_id = $1`, [processedId]);
        await query(`DELETE FROM telegram_news_events WHERE processed_message_id = $1`, [processedId]);
        await query(`DELETE FROM processed_telegram_messages WHERE id = $1`, [processedId]);
      }
      if (messageUuid) await query(`DELETE FROM telegram_messages WHERE id = $1`, [messageUuid]);
      if (channelUuid) await query(`DELETE FROM telegram_channels WHERE id = $1`, [channelUuid]);
      for (const fixture of [admin, trader, viewer]) {
        if (!fixture?.userId) continue;
        await query(`DELETE FROM user_sessions WHERE user_id = $1`, [fixture.userId]);
        await query(`DELETE FROM users WHERE id = $1`, [fixture.userId]);
      }
    } catch (error) {
      console.error('telegram routes cleanup', error.message);
    }
  });

  it('rejects unauthenticated reads under auth-role and forbids user role', async () => {
    expect((await request(app).get('/api/v1/telegram/health')).status).toBe(401);
    expect((await request(app).get('/api/v1/telegram/agents/summary')).status).toBe(401);
    const forbidden = await request(app)
      .get('/api/v1/telegram/health')
      .set('Authorization', `Bearer ${viewer.token}`);
    expect(forbidden.status).toBe(403);
  });

  it('returns health, summary, feeds, news, events, categories, and stats for trader/admin', async () => {
    const health = await request(app)
      .get('/api/v1/telegram/health')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('healthy');

    const summary = await request(app)
      .get('/api/v1/telegram/agents/summary?timeRange=12')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(summary.status).toBe(200);
    expect(Array.isArray(summary.body.agents)).toBe(true);

    const summary24 = await request(app)
      .get('/api/v1/telegram/agents/summary?timeRange=24')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(summary24.status).toBe(200);

    const feed = await request(app)
      .get('/api/v1/telegram/agents/sentiment/feed?limit=5&minImpact=0.1&requiresAction=true&timeRange=48')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(feed.status).toBe(200);
    expect(feed.body.agent).toBe('sentiment');

    const emptyFeed = await request(app)
      .get('/api/v1/telegram/agents/risk/feed?requiresAction=false&priority=low')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(emptyFeed.status).toBe(200);

    const news = await request(app)
      .get('/api/v1/telegram/breaking-news?categories=GEOPOLITICAL&severity=high&minImpact=0.5&limit=5')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(news.status).toBe(200);

    const geo = await request(app)
      .get('/api/v1/telegram/events/geographic-summary?categories=GEOPOLITICAL&timeRange=48')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(geo.status).toBe(200);

    const recent = await request(app)
      .get('/api/v1/telegram/events/recent?categories=GEOPOLITICAL')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(recent.status).toBe(200);

    const cats = await request(app)
      .get('/api/v1/telegram/categories/summary?timeRange=24')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(cats.status).toBe(200);

    const timeline = await request(app)
      .get('/api/v1/telegram/categories/GEOPOLITICAL/timeline?interval=hour&timeRange=24')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(timeline.status).toBe(500);
    expect(timeline.body.success).toBe(false);

    const timelineDay = await request(app)
      .get('/api/v1/telegram/categories/GEOPOLITICAL/timeline?interval=day')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(timelineDay.status).toBe(500);

    const stats = await request(app)
      .get('/api/v1/telegram/stats/real-time')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(stats.status).toBe(200);
    expect(stats.body.success).toBe(true);
  });

  it('validates agent keys, intervals, and mark-processed payloads', async () => {
    const badAgent = await request(app)
      .get('/api/v1/telegram/agents/not-an-agent/feed')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(badAgent.status).toBe(400);

    const badInterval = await request(app)
      .get('/api/v1/telegram/categories/GEOPOLITICAL/timeline?interval=week')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(badInterval.status).toBe(400);

    expect((await request(app).post('/api/v1/telegram/agents/sentiment/mark-processed').send({ message_ids: [processedId] })).status).toBe(401);

    const empty = await request(app)
      .post('/api/v1/telegram/agents/sentiment/mark-processed')
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ message_ids: [] });
    expect(empty.status).toBe(400);

    const marked = await request(app)
      .post('/api/v1/telegram/agents/sentiment/mark-processed')
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ message_ids: [processedId] });
    expect(marked.status).toBe(200);
    expect(marked.body.marked_count).toBeGreaterThanOrEqual(1);
  });

  it('fails closed on malformed mark-processed ids', async () => {
    const bad = await request(app)
      .post('/api/v1/telegram/agents/sentiment/mark-processed')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ message_ids: ['not-a-uuid'] });
    expect(bad.status).toBe(500);
    expect(bad.body.success).toBe(false);
  });
});
