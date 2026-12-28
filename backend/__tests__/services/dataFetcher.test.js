/**
 * R3 coverage: dataFetcher. Fetchers and Telegram network are mocked.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';
process.env.MASTER_KEY =
  process.env.MASTER_KEY || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.DB_SSL = process.env.DB_SSL || 'false';

const fetchFromApi = jest.fn();
const fetchFromRss = jest.fn();
const fetchFromTelegram = jest.fn();
const fetchFromWeb = jest.fn();
const processWebhookData = jest.fn();

jest.unstable_mockModule('../../services/fetchers/apiFetcher.js', () => ({ fetchFromApi }));
jest.unstable_mockModule('../../services/fetchers/rssFetcher.js', () => ({ fetchFromRss }));
jest.unstable_mockModule('../../services/fetchers/telegramFetcher.js', () => ({ fetchFromTelegram }));
jest.unstable_mockModule('../../services/fetchers/webCrawlerFetcher.js', () => ({ fetchFromWeb }));
jest.unstable_mockModule('../../services/fetchers/webhookFetcher.js', () => ({ processWebhookData }));

const { query } = await import('../../database/db.js');
const { DataFetcherService, dataFetcherService } = await import('../../services/dataFetcher.js');
const { encryptSecret } = await import('../../utils/crypto.js');

const unique = `r3e-fetch-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const channelUsername = unique.replace(/[^a-z0-9]/g, '').slice(0, 20);
const sourceIds = [];
let rssId;
let inactiveId;
let telegramCollectorId;
let telegramBareId;
let telegramInactiveChannelId;
let telegramBotId;
let channelUuid;
let inactiveChannelUuid;

describe('dataFetcher', () => {
  beforeAll(async () => {
    const rss = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config, refresh_interval)
       VALUES ($1, 'rss', $2, 'uncategorized', true, '{}'::jsonb, 30) RETURNING id`,
      [`${unique}-rss`, `https://${unique}.example.test/feed`],
    );
    rssId = rss.rows[0].id;
    sourceIds.push(rssId);

    const inactive = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config)
       VALUES ($1, 'api', $2, 'uncategorized', false, '{}'::jsonb) RETURNING id`,
      [`${unique}-off`, `https://${unique}-off.example.test/`],
    );
    inactiveId = inactive.rows[0].id;
    sourceIds.push(inactiveId);

    const channel = await query(
      `INSERT INTO telegram_channels (channel_id, username, title, is_active)
       VALUES ($1, $2, $3, true) RETURNING id`,
      [Number(`9${String(Date.now()).slice(-8)}`), channelUsername, `${unique} channel`],
    );
    channelUuid = channel.rows[0].id;

    const inactiveChannel = await query(
      `INSERT INTO telegram_channels (channel_id, username, title, is_active)
       VALUES ($1, $2, $3, false) RETURNING id`,
      [Number(`8${String(Date.now()).slice(-8)}`), `${channelUsername}x`, `${unique} inactive`],
    );
    inactiveChannelUuid = inactiveChannel.rows[0].id;

    const tg = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config, refresh_interval)
       VALUES ($1, 'telegram', $2, 'uncategorized', true, $3::jsonb, 20) RETURNING id`,
      [`${unique}-tg`, `https://t.me/${channelUsername}`, JSON.stringify({ channelUsername })],
    );
    telegramCollectorId = tg.rows[0].id;
    sourceIds.push(telegramCollectorId);

    const bare = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config)
       VALUES ($1, 'telegram', $2, 'uncategorized', true, '{}'::jsonb) RETURNING id`,
      [`${unique}-bare`, `https://t.me/bare${unique.slice(-6)}`],
    );
    telegramBareId = bare.rows[0].id;
    sourceIds.push(telegramBareId);

    const inactiveLinked = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config)
       VALUES ($1, 'telegram', $2, 'uncategorized', true, $3::jsonb) RETURNING id`,
      [
        `${unique}-tg-off`,
        `https://t.me/${channelUsername}x`,
        JSON.stringify({ channelUsername: `${channelUsername}x` }),
      ],
    );
    telegramInactiveChannelId = inactiveLinked.rows[0].id;
    sourceIds.push(telegramInactiveChannelId);

    const bot = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config, credentials)
       VALUES ($1, 'telegram', $2, 'uncategorized', true, $3::jsonb, $4::jsonb) RETURNING id`,
      [
        `${unique}-bot`,
        `https://t.me/bot${channelUsername}`,
        JSON.stringify({ channelId: '12345', botToken: 'bot-token-fixture' }),
        JSON.stringify({ botToken: 'bot-token-fixture' }),
      ],
    );
    telegramBotId = bot.rows[0].id;
    sourceIds.push(telegramBotId);
  }, 30000);

  afterAll(async () => {
    try {
      if (sourceIds.length) {
        await query(`DELETE FROM collected_data WHERE source_id = ANY($1::uuid[])`, [sourceIds]);
        await query(`DELETE FROM data_hub_logs WHERE source_id = ANY($1::uuid[])`, [sourceIds]);
        await query(`DELETE FROM data_sources WHERE id = ANY($1::uuid[])`, [sourceIds]);
      }
      if (channelUuid) await query(`DELETE FROM telegram_channels WHERE id = $1`, [channelUuid]);
      if (inactiveChannelUuid) {
        await query(`DELETE FROM telegram_channels WHERE id = $1`, [inactiveChannelUuid]);
      }
    } catch (error) {
      console.error('fetcher cleanup', error.message);
    }
  });

  beforeEach(() => {
    fetchFromApi.mockReset();
    fetchFromRss.mockReset();
    fetchFromTelegram.mockReset();
    fetchFromWeb.mockReset();
    processWebhookData.mockReset();
  });

  it('hashes content consistently and exposes the singleton', () => {
    const svc = new DataFetcherService();
    expect(svc.generateHash({ a: 1 })).toBe(svc.generateHash({ a: 1 }));
    expect(svc.generateHash('x')).not.toBe(svc.generateHash('y'));
    expect(dataFetcherService).toBeInstanceOf(DataFetcherService);
  });

  it('decrypts encrypted credential envelopes and ignores invalid payloads', () => {
    const svc = new DataFetcherService();
    const encrypted = encryptSecret(JSON.stringify({ apiKey: 'secret' }));
    const asString = { id: rssId, credentials: JSON.stringify({ encrypted }) };
    svc.decryptSourceCredentials(asString);
    expect(asString.credentials.apiKey).toBe('secret');

    const asObject = { id: rssId, credentials: { encrypted } };
    svc.decryptSourceCredentials(asObject);
    expect(asObject.credentials.apiKey).toBe('secret');

    const bad = { id: rssId, credentials: '{nope' };
    svc.decryptSourceCredentials(bad);
    expect(bad.credentials).toBe('{nope');

    const badEnvelope = { id: rssId, credentials: { encrypted: 'aa:bb:cc' } };
    svc.decryptSourceCredentials(badEnvelope);
  });

  it('delegates fetchRawData by type and rejects unknown types', async () => {
    const svc = new DataFetcherService();
    fetchFromApi.mockResolvedValue([{ id: 1 }]);
    fetchFromRss.mockResolvedValue([{ id: 2 }]);
    fetchFromTelegram.mockResolvedValue([{ id: 3 }]);
    fetchFromWeb.mockResolvedValue([{ id: 4 }]);
    expect(await svc.fetchRawData({ type: 'api' })).toEqual([{ id: 1 }]);
    expect(await svc.fetchRawData({ type: 'rss' })).toEqual([{ id: 2 }]);
    expect(await svc.fetchRawData({ type: 'telegram' })).toEqual([{ id: 3 }]);
    expect(await svc.fetchRawData({ type: 'web' })).toEqual([{ id: 4 }]);
    await expect(svc.fetchRawData({ type: 'ftp' })).rejects.toThrow('Unsupported source type');
  });

  it('saves new items, skips duplicates, and accepts a non-array payload', async () => {
    const svc = new DataFetcherService();
    const first = await svc.saveFetchedData(
      { id: rssId, url: `https://${unique}.example.test/feed`, type: 'rss' },
      [{ title: `${unique}-item`, content: 'hello' }],
    );
    expect(first.newItems).toBe(1);

    const dup = await svc.saveFetchedData(rssId, [{ title: `${unique}-item`, content: 'hello' }]);
    expect(dup.newItems).toBe(0);

    const single = await svc.saveFetchedData(rssId, { title: `${unique}-single`, content: 'one' });
    expect(single.newItems).toBe(1);
  });

  it('fetches an active RSS source and records success; inactive sources are skipped', async () => {
    fetchFromRss.mockResolvedValue([{ title: `${unique}-live`, content: 'body' }]);
    const ok = await dataFetcherService.fetchSource(rssId);
    expect(ok.success).toBe(true);
    expect(ok.newItems).toBeGreaterThanOrEqual(1);

    const skipped = await dataFetcherService.fetchSource(inactiveId);
    expect(skipped).toEqual({ success: false, reason: 'inactive' });

    const missing = await dataFetcherService.fetchSource('00000000-0000-4000-8000-000000000041');
    expect(missing.success).toBe(false);
  });

  it('skips bot-pull for collector-linked telegram sources', async () => {
    const result = await dataFetcherService.fetchSource(telegramCollectorId);
    expect(result.success).toBe(true);
    expect(result.skipped).toBe(true);
    expect(result.reason).toBe('collector_ingestion');
    expect(fetchFromTelegram).not.toHaveBeenCalled();
  });

  it('records fetch errors when the mocked fetcher throws', async () => {
    fetchFromRss.mockRejectedValue(new Error('rss down'));
    const result = await dataFetcherService.fetchSource(rssId);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/rss down/);
  });

  it('tests connections, missing sources, and telegram collector validation', async () => {
    fetchFromRss.mockResolvedValue([{ a: 1 }, { a: 2 }, { a: 3 }, { a: 4 }]);
    const ok = await dataFetcherService.testConnection({ type: 'rss', url: 'https://example.test' });
    expect(ok.success).toBe(true);
    expect(ok.data).toHaveLength(3);

    fetchFromApi.mockRejectedValue(new Error('nope'));
    const fail = await dataFetcherService.testConnection({ type: 'api' });
    expect(fail.success).toBe(false);

    const missing = await dataFetcherService.testConnectionById('00000000-0000-4000-8000-000000000042');
    expect(missing.message).toMatch(/not found/);

    const collector = await dataFetcherService.testConnectionById(telegramCollectorId);
    expect(collector.success).toBe(true);
    expect(collector.mode).toBe('collector');

    const bare = await dataFetcherService.testConnectionById(telegramBareId);
    expect(bare.success).toBe(false);

    const inactiveChannel = await dataFetcherService.testConnectionById(telegramInactiveChannelId);
    expect(inactiveChannel.success).toBe(false);
    expect(inactiveChannel.message).toMatch(/inactive/i);

    fetchFromTelegram.mockResolvedValue([{ message: 'bot' }]);
    const bot = await dataFetcherService.testConnectionById(telegramBotId);
    expect(bot.success).toBe(true);
    expect(bot.mode).toBe('bot');

    const rssTest = await dataFetcherService.testConnectionById(rssId);
    expect(rssTest.success).toBe(true);
  });

  it('handles webhook payloads and missing webhook sources', async () => {
    processWebhookData.mockResolvedValue([{ title: `${unique}-hook`, content: 'hook' }]);
    const ok = await dataFetcherService.handleWebhook(rssId, { hello: true });
    expect(ok.success).toBe(true);

    const missing = await dataFetcherService.handleWebhook(
      '00000000-0000-4000-8000-000000000043',
      {},
    );
    expect(missing.success).toBe(false);
  });
});
