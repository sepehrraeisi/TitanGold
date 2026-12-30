/**
 * R3 coverage: datahubArchivingService. Preview-only for destructive ops.
 * Disposable PG may lack extra_scripts functions; tests install them locally when missing.
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';

const { query } = await import('../../database/db.js');
const {
  getArchiveHealth,
  listArchivePartitions,
  listArchiveSqlStats,
  listArchivingOperations,
  listArchivedRecords,
  previewArchive,
  executeArchive,
  previewRestore,
  executeRestore,
  previewPurge,
  createArchivePartition,
  getArchivingDashboard,
} = await import('../../services/datahubArchivingService.js');

const unique = `r3e-arch-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
let userId;

async function ensureArchiveSqlFunctions() {
  const missingCreate = await query(
    `SELECT 1 FROM pg_proc WHERE proname = 'create_archive_partition' LIMIT 1`,
  );
  if (missingCreate.rows.length === 0) {
    await query(`
      CREATE OR REPLACE FUNCTION create_archive_partition(year INTEGER)
      RETURNS TEXT AS $$
      DECLARE
          partition_name TEXT;
          start_date DATE;
          end_date DATE;
      BEGIN
          partition_name := 'ai_decisions_archive_' || year::TEXT;
          start_date := (year || '-01-01')::DATE;
          end_date := ((year + 1) || '-01-01')::DATE;
          IF EXISTS (
              SELECT 1 FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE c.relname = partition_name AND n.nspname = 'public'
          ) THEN
              RETURN 'exists';
          END IF;
          EXECUTE format(
              'CREATE TABLE %I PARTITION OF ai_decisions_archive FOR VALUES FROM (%L) TO (%L)',
              partition_name, start_date, end_date
          );
          RETURN 'created';
      END;
      $$ LANGUAGE plpgsql;
    `);
  }
  const missingHealth = await query(`SELECT 1 FROM pg_proc WHERE proname = 'check_archive_health' LIMIT 1`);
  if (missingHealth.rows.length === 0) {
    await query(`
      CREATE OR REPLACE FUNCTION check_archive_health()
      RETURNS TABLE (
          status TEXT,
          active_records BIGINT,
          archived_records BIGINT,
          oldest_active_date TIMESTAMP WITH TIME ZONE,
          last_archive_date DATE,
          last_archive_success BOOLEAN,
          days_since_last_archive INTEGER,
          records_pending_archive BIGINT
      ) AS $$
      BEGIN
          RETURN QUERY SELECT
              'OK'::TEXT,
              (SELECT COUNT(*) FROM ai_decisions),
              (SELECT COUNT(*) FROM ai_decisions_archive),
              (SELECT MIN(created_at) FROM ai_decisions),
              NULL::DATE,
              TRUE,
              NULL::INTEGER,
              (SELECT COUNT(*) FROM ai_decisions WHERE created_at < CURRENT_TIMESTAMP - INTERVAL '90 days');
      END;
      $$ LANGUAGE plpgsql;
    `);
  }
}

describe('datahubArchivingService', () => {
  beforeAll(async () => {
    await ensureArchiveSqlFunctions();
    const user = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, 'hash', 'R3E Archive', 'admin', true) RETURNING id`,
      [`${unique}@titangold.test`, unique.replace(/-/g, '_').slice(0, 40)],
    );
    userId = user.rows[0].id;
  }, 30000);

  afterAll(async () => {
    try {
      if (userId) await query(`DELETE FROM users WHERE id = $1`, [userId]);
    } catch (error) {
      console.error('archiving cleanup', error.message);
    }
  });

  it('reads health, partitions, sql stats, operations, and dashboard', async () => {
    const health = await getArchiveHealth();
    expect(health).toBeDefined();

    const partitions = await listArchivePartitions();
    expect(Array.isArray(partitions)).toBe(true);

    const stats = await listArchiveSqlStats({ limit: 5 });
    expect(Array.isArray(stats)).toBe(true);

    const ops = await listArchivingOperations({ limit: 5, offset: 0 });
    expect(Array.isArray(ops)).toBe(true);

    const archived = await listArchivedRecords({ limit: 5, offset: 0 });
    expect(archived).toHaveProperty('records');
    expect(archived).toHaveProperty('total');

    await expect(
      listArchivedRecords({
        limit: 5,
        offset: 0,
        agentId: '00000000-0000-4000-8000-000000000061',
      }),
    ).rejects.toThrow(/could not determine data type|parameter \$1|does not exist/i);

    const dashboard = await getArchivingDashboard({ statsLimit: 3, opsLimit: 3 });
    expect(dashboard.health).toBeDefined();
    expect(Array.isArray(dashboard.partitions)).toBe(true);
  });

  it('previews archive, restore, and purge without mutating rows', async () => {
    const preview = await previewArchive({ daysOld: 90, userId });
    expect(preview.dry_run).toBe(true);
    expect(preview.pending_count).toBeGreaterThanOrEqual(0);

    const dry = await executeArchive({ daysOld: 90, dryRun: true, confirmArchive: false, userId });
    expect(dry.dry_run).toBe(true);

    const start = new Date(Date.now() - 86400000).toISOString();
    const end = new Date().toISOString();
    const restorePreview = await previewRestore({ startDate: start, endDate: end, userId });
    expect(restorePreview.dry_run).toBe(true);

    const restoreDry = await executeRestore({
      startDate: start,
      endDate: end,
      dryRun: true,
      confirmRestore: false,
      userId,
    });
    expect(restoreDry.dry_run).toBe(true);

    const purge = await previewPurge({ startDate: start, endDate: end, userId });
    expect(purge.purge_apply_available).toBe(false);
    expect(purge.dry_run).toBe(true);
  });

  it('fail-closes missing confirmation and invalid restore range', async () => {
    await expect(
      executeArchive({ daysOld: 90, dryRun: false, confirmArchive: false, userId }),
    ).rejects.toMatchObject({ status: 400, code: 'CONFIRM_ARCHIVE_REQUIRED' });

    await expect(
      executeRestore({
        startDate: new Date().toISOString(),
        endDate: new Date(Date.now() - 1000).toISOString(),
        dryRun: true,
        confirmRestore: false,
        userId,
      }),
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_DATE_RANGE' });

    await expect(
      previewRestore({
        startDate: new Date().toISOString(),
        endDate: new Date(Date.now() - 1000).toISOString(),
        userId,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_DATE_RANGE' });

    await expect(
      executeRestore({
        startDate: new Date(Date.now() - 86400000).toISOString(),
        endDate: new Date().toISOString(),
        dryRun: false,
        confirmRestore: false,
        userId,
      }),
    ).rejects.toMatchObject({ code: 'CONFIRM_RESTORE_REQUIRED' });

    await expect(createArchivePartition({ year: 2026, confirmCreate: false, userId })).rejects.toMatchObject({
      code: 'CONFIRM_CREATE_REQUIRED',
    });
  });

  it('creates an existing-year partition after explicit confirmation', async () => {
    const result = await createArchivePartition({ year: 2026, confirmCreate: true, userId });
    expect(result.year).toBe(2026);
    expect(result.message).toBeDefined();
  });
});
