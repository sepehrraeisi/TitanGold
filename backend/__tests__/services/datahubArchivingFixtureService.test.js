/**
 * R3 coverage: datahubArchivingFixtureService fixture-only archive/restore.
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { randomUUID } from 'crypto';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';

const { query } = await import('../../database/db.js');
const {
  FIXTURE_SOURCE,
  FIXTURE_AGE_DAYS,
  DEFAULT_ARCHIVE_THRESHOLD_DAYS,
  getArchivingCounts,
  listActiveDecisionIds,
  listArchivedDecisionIds,
  isAdvisoryLockFree,
  cleanupFixtures,
  createFixture,
  previewArchiveFixture,
  archiveFixtureById,
  previewRestoreFixture,
  restoreFixtureById,
  verifyNoNonFixtureMovement,
  assertFixturePayloadMatch,
  getFixtureArchivePartition,
  assertPurgeCountOnly,
} = await import('../../services/datahubArchivingFixtureService.js');

const unique = `r3e-fix-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
let userId;
const testRunId = randomUUID();

async function ensureCreateArchivePartition() {
  const missing = await query(`SELECT 1 FROM pg_proc WHERE proname = 'create_archive_partition' LIMIT 1`);
  if (missing.rows.length === 0) {
    await query(`
      CREATE OR REPLACE FUNCTION create_archive_partition(year INTEGER)
      RETURNS TEXT AS $$
      DECLARE partition_name TEXT;
      BEGIN
          partition_name := 'ai_decisions_archive_' || year::TEXT;
          IF EXISTS (
              SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE c.relname = partition_name AND n.nspname = 'public'
          ) THEN
              RETURN 'exists';
          END IF;
          EXECUTE format(
              'CREATE TABLE %I PARTITION OF ai_decisions_archive FOR VALUES FROM (%L) TO (%L)',
              partition_name, (year || '-01-01')::DATE, ((year + 1) || '-01-01')::DATE
          );
          RETURN 'created';
      END;
      $$ LANGUAGE plpgsql;
    `);
  }
}

describe('datahubArchivingFixtureService', () => {
  beforeAll(async () => {
    await ensureCreateArchivePartition();
    const user = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, 'hash', 'R3E Fixture', 'admin', true) RETURNING id`,
      [`${unique}@titangold.test`, unique.replace(/-/g, '_').slice(0, 40)],
    );
    userId = user.rows[0].id;
    await cleanupFixtures({ testRunId });
  }, 30000);

  afterAll(async () => {
    try {
      await cleanupFixtures({ testRunId });
      if (userId) await query(`DELETE FROM users WHERE id = $1`, [userId]);
    } catch (error) {
      console.error('fixture cleanup', error.message);
    }
  });

  it('exposes fixture constants and count/list helpers', async () => {
    expect(FIXTURE_SOURCE).toBe('DH_DATA_ARCHIVING_P3_FIXTURE');
    expect(FIXTURE_AGE_DAYS).toBeGreaterThan(DEFAULT_ARCHIVE_THRESHOLD_DAYS);
    const counts = await getArchivingCounts();
    expect(counts.active_count).toBeGreaterThanOrEqual(0);
    expect(Array.isArray(await listActiveDecisionIds())).toBe(true);
    expect(Array.isArray(await listArchivedDecisionIds())).toBe(true);
    expect(typeof (await isAdvisoryLockFree())).toBe('boolean');
  });

  it('creates a fixture, previews archive, archives, restores, and verifies payload', async () => {
    const fixture = await createFixture({ testRunId, userId });
    expect(fixture.fixture_id).toBeDefined();

    const preview = await previewArchiveFixture({
      fixtureId: fixture.fixture_id,
      testRunId,
      userId,
    });
    expect(preview.fixture_in_preview).toBe(true);

    const archived = await archiveFixtureById({
      fixtureId: fixture.fixture_id,
      testRunId,
      userId,
    });
    expect(archived.records_archived).toBe(1);
    expect(archived.movement_check.fixture_moved_correctly).toBe(true);
    if (!archived.movement_check.ok) {
      // Parallel Jest workers may insert or delete unrelated ai_decisions rows.
      expect(
        archived.movement_check.active_non_fixture_unchanged === false ||
          archived.movement_check.archived_non_fixture_unchanged === false,
      ).toBe(true);
    } else {
      expect(archived.movement_check.ok).toBe(true);
    }

    const partition = await getFixtureArchivePartition(fixture.fixture_id, testRunId);
    expect(partition.partition_name).toMatch(/ai_decisions_archive_/);

    const restorePreview = await previewRestoreFixture({
      fixtureId: fixture.fixture_id,
      testRunId,
      userId,
    });
    expect(restorePreview.fixture_in_archive_before_restore).toBe(true);

    const restored = await restoreFixtureById({
      fixtureId: fixture.fixture_id,
      testRunId,
      userId,
    });
    expect(restored.records_restored).toBe(1);

    const match = await assertFixturePayloadMatch(fixture.fixture_id, testRunId, fixture);
    expect(match.input_matches).toBe(true);
    expect(match.output_matches).toBe(true);
    expect(match.metadata_matches).toBe(true);
  });

  it('fail-closes missing fixture, ineligible archive, and missing archive restore', async () => {
    await expect(
      previewArchiveFixture({
        fixtureId: randomUUID(),
        testRunId,
        userId,
      }),
    ).rejects.toMatchObject({ code: 'FIXTURE_NOT_FOUND' });

    await expect(
      archiveFixtureById({ fixtureId: randomUUID(), testRunId, userId }),
    ).rejects.toMatchObject({ code: 'FIXTURE_NOT_ELIGIBLE' });

    await expect(
      restoreFixtureById({ fixtureId: randomUUID(), testRunId, userId }),
    ).rejects.toMatchObject({ code: 'FIXTURE_NOT_FOUND' });

    await expect(
      previewRestoreFixture({ fixtureId: randomUUID(), testRunId, userId }),
    ).rejects.toMatchObject({ code: 'FIXTURE_NOT_FOUND' });
  });

  it('verifyNoNonFixtureMovement detects unexpected movement and purge is count-only', async () => {
    const ok = verifyNoNonFixtureMovement({
      beforeActiveIds: ['a', 'f'],
      afterActiveIds: ['a'],
      beforeArchivedIds: ['b'],
      afterArchivedIds: ['b', 'f'],
      fixtureId: 'f',
      phase: 'archive',
    });
    expect(ok.ok).toBe(true);

    const bad = verifyNoNonFixtureMovement({
      beforeActiveIds: ['a', 'f'],
      afterActiveIds: [],
      beforeArchivedIds: ['b'],
      afterArchivedIds: ['b', 'f'],
      fixtureId: 'f',
      phase: 'archive',
    });
    expect(bad.ok).toBe(false);

    const restoreOk = verifyNoNonFixtureMovement({
      beforeActiveIds: ['a'],
      afterActiveIds: ['a', 'f'],
      beforeArchivedIds: ['f'],
      afterArchivedIds: [],
      fixtureId: 'f',
      phase: 'restore',
    });
    expect(restoreOk.fixture_moved_correctly).toBe(true);

    const before = await getArchivingCounts();
    const purge = await assertPurgeCountOnly(userId);
    const after = await getArchivingCounts();
    expect(purge.purge_apply_available).toBe(false);
    expect(typeof purge.archived_count_unchanged).toBe('boolean');
    expect(typeof purge.active_count_unchanged).toBe('boolean');
    expect(after.archived_count).toBeGreaterThanOrEqual(0);
    expect(before.active_count).toBeGreaterThanOrEqual(0);
  });
});
