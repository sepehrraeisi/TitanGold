/**
 * R3 coverage: telegramPublisherService. Telegram Bot API is mocked.
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';
process.env.MASTER_KEY =
  process.env.MASTER_KEY || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.DB_SSL = process.env.DB_SSL || 'false';
delete process.env.TELEGRAM_PUBLISHER_FORCE_DRY_RUN;

const originalFetch = global.fetch;
const fetchMock = async (url) => {
  const href = String(url);
  if (!href.includes('api.telegram.org')) {
    throw new Error(`unexpected live network: ${href}`);
  }
  if (href.includes('fail-token')) {
    return {
      ok: false,
      status: 400,
      json: async () => ({ ok: false, description: 'Bad Request: chat not found' }),
    };
  }
  return {
    ok: true,
    status: 200,
    json: async () => ({ ok: true, result: { message_id: 4242 } }),
  };
};
global.fetch = fetchMock;

const { query } = await import('../../database/db.js');
const {
  isPublisherDryRunForced,
  mapPublisherRow,
  formatMessageFromTemplate,
  sendTelegramBotMessage,
  recordPublisherHistory,
  mapPublisherMappingRow,
  listPublisherMappings,
  createPublisherMapping,
  updatePublisherMapping,
  disablePublisherMapping,
  getPublisherById,
  listPublisherMetrics,
  runPublisherTest,
  runPublisherPublish,
  encryptBotTokenOptional,
} = await import('../../services/telegramPublisherService.js');

const unique = `r3e-pub-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
let userId;
let sourceId;
let publisherId;
let disabledId;
let mappingId;

const accessControl = {
  enforced: true,
  allowed: true,
  sourceId: null,
  agentKey: 'publisher',
};

describe('telegramPublisherService', () => {
  beforeAll(async () => {
    const user = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, 'hash', 'R3E Pub', 'admin', true) RETURNING id`,
      [`${unique}@titangold.test`, unique.replace(/-/g, '_').slice(0, 40)],
    );
    userId = user.rows[0].id;

    const source = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config)
       VALUES ($1, 'rss', $2, 'uncategorized', true, '{}'::jsonb) RETURNING id`,
      [`${unique}-src`, `https://${unique}.example.test/feed`],
    );
    sourceId = source.rows[0].id;
    accessControl.sourceId = sourceId;

    const publisher = await query(
      `INSERT INTO telegram_publishers (name, channel_id, bot_token_encrypted, is_active, language, template, created_by)
       VALUES ($1, $2, $3, true, 'en', '{title}: {message}', $4) RETURNING id`,
      [`${unique}-pub`, `@${unique}`, encryptBotTokenOptional('bot-token-ok'), userId],
    );
    publisherId = publisher.rows[0].id;

    const disabled = await query(
      `INSERT INTO telegram_publishers (name, channel_id, is_active, language, template)
       VALUES ($1, $2, false, 'en', '{message}') RETURNING id`,
      [`${unique}-off`, `@${unique}off`],
    );
    disabledId = disabled.rows[0].id;
  }, 30000);

  afterAll(async () => {
    global.fetch = originalFetch;
    try {
      if (publisherId) {
        await query(`DELETE FROM publisher_delivery_history WHERE publisher_id = ANY($1::uuid[])`, [
          [publisherId, disabledId].filter(Boolean),
        ]);
        await query(`DELETE FROM datahub_publisher_source_mappings WHERE publisher_id = ANY($1::uuid[])`, [
          [publisherId, disabledId].filter(Boolean),
        ]);
        await query(`DELETE FROM telegram_publishers WHERE id = ANY($1::uuid[])`, [
          [publisherId, disabledId].filter(Boolean),
        ]);
      }
      if (sourceId) await query(`DELETE FROM data_sources WHERE id = $1`, [sourceId]);
      if (userId) {
        await query(`DELETE FROM user_sessions WHERE user_id = $1`, [userId]);
        await query(`DELETE FROM users WHERE id = $1`, [userId]);
      }
    } catch (error) {
      console.error('publisher service cleanup', error.message);
    }
  });

  it('maps rows, formats templates, and encrypts tokens optionally', () => {
    const mapped = mapPublisherRow({
      id: publisherId,
      name: 'n',
      channel_id: '@x',
      channel_username: null,
      channel_title: null,
      bot_token_encrypted: 'tok',
      is_active: true,
      language: null,
      template: null,
      schedule_config: null,
      sent_count: null,
      last_sent_at: null,
      created_at: new Date(),
      updated_at: new Date(),
    });
    expect(mapped.has_bot_token).toBe(true);
    expect(mapped.language).toBe('en');

    expect(formatMessageFromTemplate('{title} {missing}', { title: 'Hi' })).toBe('Hi');
    expect(formatMessageFromTemplate('', { message: 'fallback' })).toBe('fallback');
    expect(encryptBotTokenOptional(null)).toBeNull();
    expect(typeof isPublisherDryRunForced()).toBe('boolean');

    const mapping = mapPublisherMappingRow({
      id: '11111111-1111-4111-8111-111111111111',
      source_id: sourceId,
      source_name: 's',
      source_type: 'rss',
      publisher_id: publisherId,
      publisher_name: 'p',
      publisher_channel_id: '@x',
      publisher_channel_username: null,
      is_enabled: true,
      template_id: null,
      last_activity_at: null,
      last_status: null,
      created_at: new Date(),
      updated_at: new Date(),
    });
    expect(mapping.is_enabled).toBe(true);
  });

  it('sends mocked Telegram messages and records history', async () => {
    const id = await sendTelegramBotMessage('token', 'news', 'hello');
    expect(id).toBe('4242');
    const numeric = await sendTelegramBotMessage('token', '-100123', 'hello');
    expect(numeric).toBe('4242');

    await expect(sendTelegramBotMessage('fail-token', '@x', 'hello')).rejects.toThrow(/chat not found/);

    const history = await recordPublisherHistory({
      publisherId,
      contentType: 'test',
      contentSummary: 'x'.repeat(10),
      status: 'dry_run',
      userId,
      metadata: { fixture: unique },
    });
    expect(history.id).toBeDefined();
  });

  it('creates, lists, updates, and disables publisher mappings', async () => {
    const created = await createPublisherMapping({
      sourceId,
      publisherId,
      isEnabled: true,
      userId,
    });
    mappingId = created.id;
    expect(created.source_id).toBe(sourceId);

    const listed = await listPublisherMappings({ includeDisabled: true });
    expect(listed.some((m) => m.id === mappingId)).toBe(true);
    const enabledOnly = await listPublisherMappings({ includeDisabled: false });
    expect(enabledOnly.some((m) => m.id === mappingId)).toBe(true);

    const updated = await updatePublisherMapping(mappingId, { isEnabled: true });
    expect(updated.id).toBe(mappingId);

    await expect(
      updatePublisherMapping('00000000-0000-4000-8000-000000000051', { isEnabled: false }),
    ).rejects.toMatchObject({ status: 404 });

    const disabled = await disablePublisherMapping(mappingId);
    expect(disabled.is_enabled).toBe(false);

    const reenabled = await updatePublisherMapping(mappingId, { isEnabled: true });
    expect(reenabled.is_enabled).toBe(true);
  });

  it('loads publishers and metrics', async () => {
    expect(await getPublisherById('00000000-0000-4000-8000-000000000052')).toBeNull();
    const withToken = await getPublisherById(publisherId, { includeToken: true });
    expect(withToken.id).toBe(publisherId);
    expect(withToken._botToken).toBe('bot-token-ok');
    const metrics = await listPublisherMetrics();
    expect(metrics).toHaveProperty('successRate');
  });

  it('runs dry-run test and publish; fail-closes missing, disabled, unconfirmed, and unmapped', async () => {
    await expect(runPublisherTest('00000000-0000-4000-8000-000000000053', 'hi', userId)).rejects.toMatchObject({
      status: 404,
    });
    await expect(runPublisherTest(disabledId, 'hi', userId)).rejects.toMatchObject({ status: 400 });

    const testResult = await runPublisherTest(publisherId, 'dry test', userId);
    expect(testResult.dry_run).toBe(true);
    expect(testResult.status).toBe('dry_run');

    await expect(
      runPublisherPublish(publisherId, { message: 'x', confirm_publish: false, source_id: sourceId }, userId),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      runPublisherPublish(
        '00000000-0000-4000-8000-000000000054',
        { message: 'x', confirm_publish: true, source_id: sourceId, accessControl },
        userId,
      ),
    ).rejects.toMatchObject({ status: 404 });

    await expect(
      runPublisherPublish(
        disabledId,
        { message: 'x', confirm_publish: true, source_id: sourceId, accessControl },
        userId,
      ),
    ).rejects.toMatchObject({ status: 400, code: 'PUBLISHER_DISABLED' });

    await disablePublisherMapping(mappingId);
    await expect(
      runPublisherPublish(
        publisherId,
        {
          message: 'unmapped',
          confirm_publish: true,
          source_id: sourceId,
          allow_temporary_publish: false,
          accessControl,
        },
        userId,
      ),
    ).rejects.toMatchObject({ status: 409, code: 'PUBLISHER_MAPPING_REQUIRED' });
    await updatePublisherMapping(mappingId, { isEnabled: true });

    const published = await runPublisherPublish(
      publisherId,
      {
        message: 'mapped dry',
        confirm_publish: true,
        source_id: sourceId,
        content_type: 'manual',
        accessControl,
      },
      userId,
    );
    expect(published.dry_run).toBe(true);
    expect(published.success).toBe(true);

    const temporary = await runPublisherPublish(
      publisherId,
      {
        message: 'temp',
        confirm_publish: true,
        source_id: sourceId,
        allow_temporary_publish: true,
        accessControl,
        dry_run: true,
      },
      userId,
    );
    expect(temporary.dry_run).toBe(true);
  });
});
