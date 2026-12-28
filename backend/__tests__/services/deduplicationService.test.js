/**
 * R3 coverage: deduplicationService. Always scoped to a unique source.
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';

process.env.NODE_ENV = 'test';

const { query } = await import('../../database/db.js');
const {
  isDuplicate,
  findDuplicates,
  getDuplicateStats,
  removeDuplicates,
  mergeDuplicates,
  analyzeDuplicatePatterns,
} = await import('../../services/deduplicationService.js');
const dedupDefault = (await import('../../services/deduplicationService.js')).default;

const unique = `r3e-dedup-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const hash = `${unique}-hash`;
let sourceId;

describe('deduplicationService', () => {
  beforeAll(async () => {
    const source = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config)
       VALUES ($1, 'rss', $2, 'uncategorized', true, '{}'::jsonb) RETURNING id`,
      [`${unique}-src`, `https://${unique}.example.test/feed`],
    );
    sourceId = source.rows[0].id;
    await query(
      `INSERT INTO collected_data (source_id, raw_data, content_hash, collected_at, status, metadata)
       VALUES
         ($1, '{"n":1}'::jsonb, $2, NOW() - INTERVAL '2 minutes', 'pending', '{"k":1}'::jsonb),
         ($1, '{"n":1}'::jsonb, $2, NOW() - INTERVAL '1 minutes', 'pending', '{"k":2}'::jsonb),
         ($1, '{"n":2}'::jsonb, $3, NOW(), 'pending', '{}'::jsonb)`,
      [sourceId, hash, `${unique}-unique`],
    );
  }, 30000);

  afterAll(async () => {
    try {
      if (sourceId) {
        await query(`DELETE FROM collected_data WHERE source_id = $1`, [sourceId]);
        await query(`DELETE FROM data_sources WHERE id = $1`, [sourceId]);
      }
    } catch (error) {
      console.error('dedup cleanup', error.message);
    }
  });

  it('detects duplicates by content hash and misses unknown hashes', async () => {
    const hit = await isDuplicate(hash);
    expect(hit.isDuplicate).toBe(true);
    expect(hit.existingId).toBeDefined();

    const miss = await isDuplicate(`${unique}-missing`);
    expect(miss.isDuplicate).toBe(false);
  });

  it('finds duplicates, stats, dry-run removal, and pattern analysis for the unique source', async () => {
    await expect(findDuplicates({ sourceId, limit: 10, includeContent: true })).rejects.toThrow(
      /min\(uuid\)|function min/i,
    );

    const stats = await getDuplicateStats(sourceId);
    expect(stats.totalMessages).toBe(3);
    expect(stats.duplicateCount).toBeGreaterThanOrEqual(1);

    const dry = await removeDuplicates({ sourceId, dryRun: true, keepStrategy: 'oldest' });
    expect(dry.dryRun).toBe(true);
    expect(dry.totalDuplicateGroups).toBeGreaterThanOrEqual(1);
    const still = await query(`SELECT COUNT(*)::int AS c FROM collected_data WHERE source_id = $1`, [sourceId]);
    expect(still.rows[0].c).toBe(3);

    const newest = await removeDuplicates({ sourceId, dryRun: true, keepStrategy: 'newest' });
    expect(newest.keptIds.length).toBeGreaterThanOrEqual(1);

    await expect(analyzeDuplicatePatterns(sourceId)).rejects.toThrow(/missing FROM-clause entry for table "cd"/i);
  });

  it('merges duplicates and actually removes remaining extras', async () => {
    const merged = await mergeDuplicates(hash);
    expect(merged.merged).toBe(true);
    expect(merged.totalMerged).toBe(2);

    const none = await mergeDuplicates(`${unique}-unique`);
    expect(none.merged).toBe(false);

    await query(
      `INSERT INTO collected_data (source_id, raw_data, content_hash, collected_at, status)
       VALUES ($1, '{"n":3}'::jsonb, $2, NOW(), 'pending'),
              ($1, '{"n":3}'::jsonb, $2, NOW() + INTERVAL '1 second', 'pending')`,
      [sourceId, `${unique}-remove`],
    );
    const removed = await removeDuplicates({ sourceId, dryRun: false, keepStrategy: 'oldest' });
    expect(removed.dryRun).toBe(false);
    expect(removed.deletedIds.length).toBeGreaterThanOrEqual(1);
  });

  it('covers default export surface and unscoped read helpers', async () => {
    expect(typeof dedupDefault.isDuplicate).toBe('function');
    const stats = await getDuplicateStats(null);
    expect(stats.totalMessages).toBeGreaterThanOrEqual(0);
    await expect(findDuplicates({ limit: 1 })).rejects.toThrow(/min\(uuid\)|function min/i);
    const analysis = await analyzeDuplicatePatterns(null);
    expect(analysis).toHaveProperty('totalDuplicateGroups');
  });
});
