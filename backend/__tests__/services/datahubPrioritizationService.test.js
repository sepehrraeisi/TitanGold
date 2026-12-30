/**
 * R3 coverage: datahubPrioritizationService.
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';

const { query } = await import('../../database/db.js');
const {
  getPrioritizationSettings,
  updatePrioritizationSettings,
  previewPrioritization,
  listPrioritizationSources,
  applyPrioritization,
  setSourceOverride,
  listPrioritizationRuns,
  tierFromScore,
  computeScoresForSource,
  normalizeThresholds,
} = await import('../../services/datahubPrioritizationService.js');
const { DEFAULT_FACTOR_WEIGHTS, DEFAULT_TIER_MINIMUMS } = await import(
  '../../utils/prioritizationScoring.js'
);

const unique = `r3e-prio-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
let userId;
let sourceId;
let originalSettings;

describe('datahubPrioritizationService', () => {
  beforeAll(async () => {
    originalSettings = await getPrioritizationSettings();
    const user = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, 'hash', 'R3E Prio', 'admin', true) RETURNING id`,
      [`${unique}@titangold.test`, unique.replace(/-/g, '_').slice(0, 40)],
    );
    userId = user.rows[0].id;
    const source = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config, fetch_count, error_count, last_status, health_status)
       VALUES ($1, 'rss', $2, 'uncategorized', true, '{}'::jsonb, 10, 1, 'success', 'healthy')
       RETURNING id`,
      [`${unique}-src`, `https://${unique}.example.test/feed`],
    );
    sourceId = source.rows[0].id;
  }, 30000);

  afterAll(async () => {
    try {
      if (sourceId) {
        await query(`DELETE FROM datahub_source_priorities WHERE source_id = $1`, [sourceId]);
        await query(`DELETE FROM data_sources WHERE id = $1`, [sourceId]);
      }
      if (originalSettings) {
        await updatePrioritizationSettings(
          {
            is_enabled: originalSettings.is_enabled,
            factor_weights: originalSettings.factor_weights,
            tier_thresholds: originalSettings.tier_thresholds,
          },
          userId,
        );
      }
      if (userId) await query(`DELETE FROM users WHERE id = $1`, [userId]);
    } catch (error) {
      console.error('prioritization cleanup', error.message);
    }
  });

  it('re-exports scoring helpers', () => {
    expect(typeof tierFromScore).toBe('function');
    expect(typeof computeScoresForSource).toBe('function');
    expect(normalizeThresholds(DEFAULT_TIER_MINIMUMS).low).toBeDefined();
  });

  it('reads settings and rejects invalid weight sums', async () => {
    const settings = await getPrioritizationSettings();
    expect(settings.factor_weights).toBeDefined();

    await expect(
      updatePrioritizationSettings(
        {
          is_enabled: true,
          factor_weights: { reliability: 1 },
          tier_thresholds: DEFAULT_TIER_MINIMUMS,
        },
        userId,
      ),
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_WEIGHTS' });
  });

  it('fail-closes preview and apply when disabled or unconfirmed', async () => {
    await updatePrioritizationSettings(
      {
        is_enabled: false,
        factor_weights: DEFAULT_FACTOR_WEIGHTS,
        tier_thresholds: DEFAULT_TIER_MINIMUMS,
      },
      userId,
    );
    await expect(previewPrioritization(userId)).rejects.toMatchObject({
      code: 'PRIORITIZATION_DISABLED',
    });
    await expect(applyPrioritization({ userId, confirmApply: true })).rejects.toMatchObject({
      code: 'PRIORITIZATION_DISABLED',
    });
    await expect(applyPrioritization({ userId, confirmApply: false })).rejects.toMatchObject({
      code: 'CONFIRM_APPLY_REQUIRED',
    });
  });

  it('previews, lists, overrides, applies selected source, and lists runs', async () => {
    await updatePrioritizationSettings(
      {
        is_enabled: true,
        factor_weights: DEFAULT_FACTOR_WEIGHTS,
        tier_thresholds: DEFAULT_TIER_MINIMUMS,
      },
      userId,
    );

    const preview = await previewPrioritization(userId);
    expect(preview.run.id).toBeDefined();
    expect(preview.sources.some((s) => s.source_id === sourceId)).toBe(true);

    const listed = await listPrioritizationSources();
    expect(listed.some((s) => s.source_id === sourceId)).toBe(true);

    const override = await setSourceOverride(
      sourceId,
      { override_score: 88, override_note: 'fixture' },
      userId,
    );
    expect(override.override_score).toBe(88);

    await expect(
      setSourceOverride('00000000-0000-4000-8000-000000000051', { override_score: 1 }, userId),
    ).rejects.toMatchObject({ code: 'SOURCE_NOT_FOUND' });

    const applied = await applyPrioritization({
      userId,
      confirmApply: true,
      sourceIds: [sourceId],
    });
    expect(applied.applied).toBeGreaterThanOrEqual(1);

    const runs = await listPrioritizationRuns({ limit: 5, offset: 0 });
    expect(runs.length).toBeGreaterThan(0);
  });
});
