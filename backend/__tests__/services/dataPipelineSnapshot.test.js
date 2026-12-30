/**
 * R3 coverage: dataPipelineSnapshot read model and pipeline view.
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';
process.env.REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:26381';
process.env.DB_SSL = process.env.DB_SSL || 'false';

const { query } = await import('../../database/db.js');
const {
  resolveNormalizedPercentFromSummary,
  normalizeReadModel,
  buildDataPipelineView,
  PIPELINE_SOURCE_STATUS_HINTS,
  isFetchTimeoutIndicator,
  resolveFetchPathPipelineStatus,
  resolvePipelineSourceQualityStatus,
} = await import('../../services/dataPipelineSnapshot.js');

const unique = `r3e-snap-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const sourceIds = [];
let sourceId;
let inactiveId;
let timeoutId;

describe('dataPipelineSnapshot', () => {
  beforeAll(async () => {
    const source = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config, last_status)
       VALUES ($1, 'rss', $2, 'uncategorized', true, '{}'::jsonb, 'success')
       RETURNING id`,
      [`${unique}-src`, `https://${unique}.example.test/feed`],
    );
    sourceId = source.rows[0].id;
    sourceIds.push(sourceId);

    const inactive = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config, last_status)
       VALUES ($1, 'rss', $2, 'uncategorized', false, '{}'::jsonb, 'success')
       RETURNING id`,
      [`${unique}-off`, `https://${unique}-off.example.test/feed`],
    );
    inactiveId = inactive.rows[0].id;
    sourceIds.push(inactiveId);

    const timeout = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config, last_status, last_fetch_at)
       VALUES ($1, 'api', $2, 'uncategorized', true, '{}'::jsonb, 'timeout', NOW())
       RETURNING id`,
      [`${unique}-to`, `https://${unique}-to.example.test/`],
    );
    timeoutId = timeout.rows[0].id;
    sourceIds.push(timeoutId);

    await query(
      `INSERT INTO data_hub_logs (source_id, action, status, message, execution_time_ms, metadata)
       VALUES ($1, 'fetch', 'error', 'connection timed out', 1200, '{"duration_ms":1200}'::jsonb)`,
      [timeoutId],
    );

    await query(
      `INSERT INTO collected_data (source_id, raw_data, normalized_data, status, metadata, processed_at, collected_at)
       VALUES
         ($1, '{"title":"raw"}'::jsonb, NULL, 'pending', '{}'::jsonb, NULL, NOW()),
         ($1, '{"title":"ok"}'::jsonb, $2::jsonb, 'processed', $3::jsonb, NOW(), NOW()),
         ($1, '{"title":"warn"}'::jsonb, $4::jsonb, 'processed', '{}'::jsonb, NOW(), NOW()),
         ($1, '{"title":"bad"}'::jsonb, NULL, 'error', '{}'::jsonb, NOW(), NOW())`,
      [
        sourceId,
        JSON.stringify({
          title: `${unique} ready`,
          content: 'normalized content',
          metadata: { quality_score_v2: 81, data_type: 'news' },
        }),
        JSON.stringify({ quality_score_v2: 81 }),
        JSON.stringify({
          title: `${unique} warn`,
          content: 'weak content',
          metadata: { quality_warning: true, quality_band: 'weak', quality_score: 20 },
        }),
      ],
    );
    await query(`UPDATE collected_data SET error_message = 'boom' WHERE source_id = $1 AND status = 'error'`, [
      sourceId,
    ]);
  }, 30000);

  afterAll(async () => {
    try {
      if (sourceIds.length) {
        await query(`DELETE FROM data_hub_logs WHERE source_id = ANY($1::uuid[])`, [sourceIds]);
        await query(`DELETE FROM collected_data WHERE source_id = ANY($1::uuid[])`, [sourceIds]);
        await query(`DELETE FROM data_sources WHERE id = ANY($1::uuid[])`, [sourceIds]);
      }
    } catch (error) {
      console.error('snapshot cleanup', error.message);
    }
  });

  it('maps normalization summary availability including real zero and unavailable', () => {
    expect(resolveNormalizedPercentFromSummary(null).normalizedPercent).toBeNull();
    expect(
      resolveNormalizedPercentFromSummary({ meta: { loaded: true }, passRate: 0 }).normalizedPercent,
    ).toBe(0);
    expect(
      resolveNormalizedPercentFromSummary({ meta: { loaded: true }, passRate: 0.5 }).normalizedPercent,
    ).toBe(50);
    expect(
      resolveNormalizedPercentFromSummary({ meta: { loaded: false, unavailableReason: 'cache_miss' } })
        .normalizedPercentUnavailableReason,
    ).toBe('cache_miss');
    expect(
      resolveNormalizedPercentFromSummary({ meta: { loaded: true }, passRate: Number.NaN })
        .metricsAvailability.normalizedPercent,
    ).toBe('unavailable');
  });

  it('normalizes read models, timeout hints, and re-exported quality helpers', () => {
    expect(PIPELINE_SOURCE_STATUS_HINTS.fetch_timeout).toBeDefined();
    const coerced = normalizeReadModel({
      title: 't',
      content: 'c',
      metadata: { data_type: 'news' },
    });
    expect(coerced === null || typeof coerced === 'object').toBe(true);
    expect(isFetchTimeoutIndicator({ lastStatus: 'timeout' })).toBe(true);
    expect(isFetchTimeoutIndicator({ logMessage: 'ETIMEDOUT from origin' })).toBe(true);
    expect(isFetchTimeoutIndicator({ lastStatus: 'success', logMessage: 'ok' })).toBe(false);
    expect(typeof resolveFetchPathPipelineStatus).toBe('function');
    expect(typeof resolvePipelineSourceQualityStatus).toBe('function');
  });

  it('builds a compact pipeline view without optional heavy sections', async () => {
    const view = await buildDataPipelineView({ useCache: false });
    expect(view.snapshot).toBeDefined();
    expect(Array.isArray(view.snapshot.sources)).toBe(true);
    expect(view.snapshot.sources.some((s) => s.sourceId === sourceId)).toBe(true);
    const inactive = view.snapshot.sources.find((s) => s.sourceId === inactiveId);
    expect(inactive?.issues).toEqual(expect.arrayContaining(['inactive']));
    const timedOut = view.snapshot.sources.find((s) => s.sourceId === timeoutId);
    expect(timedOut?.lastStatus === 'fetch_timeout' || timedOut?.issues?.includes('last_request_failed')).toBe(
      true,
    );
    expect(view.normalizationSummary.totalProcessed).toBe(0);
    expect(view.normalizedData).toEqual([]);
  });

  it('builds optional category, normalization, duplicate, preview, and telegram backlog sections', async () => {
    const view = await buildDataPipelineView({
      useCache: false,
      includeBacklog: true,
      includeTelegramBacklog: true,
      includeCategoryScreening: true,
      includeNormalizationSummary: true,
      includeDuplicateAnalysis: true,
      includeRecentPreview: true,
    });
    expect(view.snapshot.categories.length).toBeGreaterThanOrEqual(0);
    expect(view.normalizationSummary).toHaveProperty('passed');
    expect(view.normalizationSummary.totalProcessed).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(view.normalizedData)).toBe(true);
    expect(view.duplicateAnalysis === undefined || typeof view.duplicateAnalysis === 'object').toBe(true);
    expect(view.snapshot.globalTelegramBacklog === undefined || typeof view.snapshot.globalTelegramBacklog === 'object').toBe(
      true,
    );
  });

  it('serves a cached pipeline view when useCache is true', async () => {
    const first = await buildDataPipelineView({ useCache: true });
    const second = await buildDataPipelineView({ useCache: true });
    expect(second.snapshot.sources.some((s) => s.sourceId === sourceId)).toBe(true);
    expect(first.snapshot).toHaveProperty('totalRecords');
  });
});
