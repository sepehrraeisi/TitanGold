/**
 * R3 coverage: telegramCollectorSourceStatus helpers and batch enrichment.
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';

process.env.NODE_ENV = 'test';
process.env.DB_SSL = process.env.DB_SSL || 'false';

const { query } = await import('../../database/db.js');
const {
  parseSourceConfig,
  hasTelegramBotToken,
  telegramChannelKeys,
  batchTelegramCollectorEnrichment,
  resolveCollectorOperationalStatus,
  mapCollectorOperationalToPipelineStatus,
  applyTelegramListEnrichment,
} = await import('../../services/telegramCollectorSourceStatus.js');

const unique = `r3e-tgstat-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const username = unique.replace(/[^a-z0-9]/g, '').slice(0, 20);
const sourceIds = [];
let channelUuid;
let collectorSourceId;
let botSourceId;
let bareSourceId;
let rssId;

describe('telegramCollectorSourceStatus', () => {
  beforeAll(async () => {
    const channel = await query(
      `INSERT INTO telegram_channels (channel_id, username, title, is_active)
       VALUES ($1, $2, $3, true) RETURNING id`,
      [Number(`7${String(Date.now()).slice(-8)}`), username, `${unique} channel`],
    );
    channelUuid = channel.rows[0].id;

    const collector = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config, last_status)
       VALUES ($1, 'telegram', $2, 'uncategorized', true, $3::jsonb, 'success') RETURNING id`,
      [`${unique}-collector`, `https://t.me/${username}`, JSON.stringify({ channelUsername: `@${username}` })],
    );
    collectorSourceId = collector.rows[0].id;
    sourceIds.push(collectorSourceId);

    const bot = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config, credentials)
       VALUES ($1, 'telegram', $2, 'uncategorized', true, '{}'::jsonb, '{"botToken":"tok"}'::jsonb)
       RETURNING id`,
      [`${unique}-bot`, `https://t.me/bot${username}`],
    );
    botSourceId = bot.rows[0].id;
    sourceIds.push(botSourceId);

    const bare = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config)
       VALUES ($1, 'telegram', $2, 'uncategorized', true, '{}'::jsonb) RETURNING id`,
      [`${unique}-bare`, `https://t.me/bare${username}`],
    );
    bareSourceId = bare.rows[0].id;
    sourceIds.push(bareSourceId);

    const rss = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config)
       VALUES ($1, 'rss', $2, 'uncategorized', true, '{}'::jsonb) RETURNING id`,
      [`${unique}-rss`, `https://${unique}.example.test/feed`],
    );
    rssId = rss.rows[0].id;
    sourceIds.push(rssId);

    await query(
      `INSERT INTO telegram_messages (message_id, channel_id, message_text, telegram_created_at)
       VALUES ($1, $2, $3, NOW())`,
      [Date.now() % 1000000, channelUuid, `${unique} msg`],
    );
  }, 30000);

  afterAll(async () => {
    try {
      if (channelUuid) {
        await query(`DELETE FROM telegram_messages WHERE channel_id = $1`, [channelUuid]);
        await query(`DELETE FROM telegram_channels WHERE id = $1`, [channelUuid]);
      }
      if (sourceIds.length) {
        await query(`DELETE FROM collected_data WHERE source_id = ANY($1::uuid[])`, [sourceIds]);
        await query(`DELETE FROM data_sources WHERE id = ANY($1::uuid[])`, [sourceIds]);
      }
    } catch (error) {
      console.error('collector status cleanup', error.message);
    }
  });

  it('parses config and detects bot tokens and channel keys', () => {
    expect(parseSourceConfig({ config: '{"channelId":1}' }).channelId).toBe(1);
    expect(parseSourceConfig({ config: '{bad' })).toEqual({});
    expect(parseSourceConfig({})).toEqual({});
    expect(hasTelegramBotToken({ credentials: { botToken: 'x' } })).toBe(true);
    expect(hasTelegramBotToken({ config: { botToken: 'y' } })).toBe(true);
    expect(hasTelegramBotToken({ config: {} })).toBe(false);
    expect(telegramChannelKeys({ config: { channelId: 9, channelUsername: '@news' } })).toEqual({
      channelId: '9',
      channelUsername: 'news',
    });
  });

  it('maps operational status and pipeline lastStatus', () => {
    expect(mapCollectorOperationalToPipelineStatus('active')).toBe('collector_active');
    expect(mapCollectorOperationalToPipelineStatus('pending')).toBe('collector_pending');
    expect(mapCollectorOperationalToPipelineStatus('linked')).toBe('collector_linked');
    expect(mapCollectorOperationalToPipelineStatus('error')).toBe('collector_error');
    expect(mapCollectorOperationalToPipelineStatus('other')).toBeNull();

    expect(resolveCollectorOperationalStatus({ type: 'rss' }, {})).toBeNull();
    expect(
      resolveCollectorOperationalStatus(
        { type: 'telegram', credentials: { botToken: 'x' }, config: {} },
        {},
      ),
    ).toBeNull();
    expect(resolveCollectorOperationalStatus({ type: 'telegram', config: {} }, {})).toBe('error');
    expect(
      resolveCollectorOperationalStatus(
        { type: 'telegram', config: { channelUsername: 'x' } },
        { collector_registered: false },
      ),
    ).toBe('error');
    expect(
      resolveCollectorOperationalStatus(
        { type: 'telegram', config: { channelUsername: 'x' } },
        { collector_registered: true, collector_active: true, collected_count: 2, message_count: 0 },
      ),
    ).toBe('active');
    expect(
      resolveCollectorOperationalStatus(
        { type: 'telegram', config: { channelUsername: 'x' } },
        { collector_registered: true, collector_active: true, collected_count: 0, message_count: 3 },
      ),
    ).toBe('pending');
    expect(
      resolveCollectorOperationalStatus(
        { type: 'telegram', config: { channelUsername: 'x' } },
        { collector_registered: true, collector_active: true, collected_count: 0, message_count: 0 },
      ),
    ).toBe('linked');
  });

  it('applies list enrichment only for telegram rows', () => {
    const rss = { type: 'rss', last_status: 'success' };
    expect(applyTelegramListEnrichment(rss, { ingestion_mode: 'collector' })).toBe(rss);
    expect(applyTelegramListEnrichment({ type: 'telegram' }, null).type).toBe('telegram');

    const bot = applyTelegramListEnrichment(
      { type: 'telegram', credentials: { botToken: 'x' }, config: {}, last_status: 'error' },
      { ingestion_mode: 'bot' },
    );
    expect(bot.telegram_ingestion_mode).toBe('bot');
    expect(bot.operational_status).toBeUndefined();

    const collector = applyTelegramListEnrichment(
      {
        type: 'telegram',
        config: { channelUsername: username },
        last_status: 'error',
      },
      {
        ingestion_mode: 'collector',
        collector_registered: true,
        collector_active: true,
        collected_count: 0,
        message_count: 1,
        latest_message_at: new Date().toISOString(),
      },
    );
    expect(collector.telegram_ingestion_mode).toBe('collector');
    expect(collector.operational_status).toBe('pending');
    expect(collector.suppress_last_error).toBe(true);
    expect(collector.success_rate_display).toBe('na');
    expect(collector.collector_last_activity_at).toBeDefined();

    const collectedOnly = applyTelegramListEnrichment(
      { type: 'telegram', config: { channelUsername: username }, last_status: 'success' },
      {
        ingestion_mode: 'collector',
        collector_registered: true,
        collector_active: true,
        collected_count: 1,
        message_count: 0,
        latest_collected_at: new Date().toISOString(),
      },
    );
    expect(collectedOnly.operational_status).toBe('active');
    expect(collectedOnly.collector_last_activity_at).toBeDefined();
  });

  it('batch-enriches telegram sources and ignores non-telegram rows', async () => {
    const empty = await batchTelegramCollectorEnrichment([{ id: rssId, type: 'rss' }]);
    expect(empty.size).toBe(0);

    const rows = await query(`SELECT id, type, config, credentials, last_status FROM data_sources WHERE id = ANY($1::uuid[])`, [
      sourceIds,
    ]);
    const map = await batchTelegramCollectorEnrichment(rows.rows, {
      includeMessageStats: true,
      includeCollectedStats: true,
    });
    expect(map.get(collectorSourceId).ingestion_mode).toBe('collector');
    expect(map.get(collectorSourceId).collector_registered).toBe(true);
    expect(map.get(collectorSourceId).message_count).toBeGreaterThanOrEqual(1);
    expect(map.get(botSourceId).ingestion_mode).toBe('bot');
    expect(map.get(bareSourceId).ingestion_mode).toBeNull();

    const noStats = await batchTelegramCollectorEnrichment(rows.rows, {
      includeMessageStats: false,
      includeCollectedStats: false,
    });
    expect(noStats.get(collectorSourceId).collected_count).toBe(0);
  });
});
