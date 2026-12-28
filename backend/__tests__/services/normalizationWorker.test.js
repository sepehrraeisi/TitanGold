/**
 * R3 coverage: services/normalizationWorker (NOT the protected unit test).
 * Mocked DB/transaction so shared pending rows are never selected.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

process.env.NODE_ENV = 'test';

const mockQuery = jest.fn();
const mockTransaction = jest.fn();
const mockHeartbeat = jest.fn(async () => {});

jest.unstable_mockModule('../../database/db.js', () => ({
  query: mockQuery,
  transaction: mockTransaction,
  default: { query: mockQuery, connect: jest.fn() },
}));

jest.unstable_mockModule('../../services/pipelineSchedulerRuntime.js', () => ({
  recordPipelineJobHeartbeat: mockHeartbeat,
}));

const {
  NORMALIZATION_DEFAULT_BATCH,
  NORMALIZATION_SUB_BATCH,
  NORMALIZATION_WORKER_VERSION,
  getNormalizationBacklogStats,
  getNormalizationWorkerStats,
  processNormalizationBatch,
} = await import('../../services/normalizationWorker.js');

function validRaw() {
  return {
    title: 'Market update headline for normalization',
    description: 'Content body '.repeat(12),
    pubDate: '2026-06-01T10:00:00.000Z',
    link: 'https://example.test/item',
  };
}

function pendingRow(overrides = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    source_id: '22222222-2222-4222-8222-222222222222',
    raw_data: validRaw(),
    metadata: {},
    status: 'pending',
    collected_at: new Date().toISOString(),
    source_type: 'rss',
    source_category: 'news',
    source_name: 'RSS',
    priority: 5,
    is_active: true,
    last_status: 'success',
    source_error_count: 0,
    ...overrides,
  };
}

function clientStub() {
  return jest.fn(async (sql) => {
    if (String(sql).includes('SAVEPOINT') || String(sql).includes('RELEASE') || String(sql).includes('ROLLBACK')) {
      return { rows: [] };
    }
    return { rows: [] };
  });
}

describe('normalizationWorker service', () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockTransaction.mockReset();
    mockHeartbeat.mockReset();
    mockHeartbeat.mockResolvedValue(undefined);
  });

  it('exports batch constants', () => {
    expect(NORMALIZATION_DEFAULT_BATCH).toBe(150);
    expect(NORMALIZATION_SUB_BATCH).toBe(25);
    expect(NORMALIZATION_WORKER_VERSION).toMatch(/dh-norm-worker/);
    expect(getNormalizationWorkerStats()).toBeNull();
  });

  it('returns backlog stats from collected_data', async () => {
    mockQuery.mockResolvedValueOnce({
      rows: [{ pending: 2, processed: 3, errors: 1, processed_with_norm: 3 }],
    });
    const stats = await getNormalizationBacklogStats();
    expect(stats.pending).toBe(2);
  });

  it('returns empty backlog stats when the query yields no row', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const stats = await getNormalizationBacklogStats();
    expect(stats.pending).toBe(0);
  });

  it('skips when advisory lock is not acquired', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ acquired: false }] });
    const summary = await processNormalizationBatch(5);
    expect(summary.skipped_run).toBe(true);
    expect(summary.skip_reason).toBe('advisory_lock');
  });

  it('returns empty selection without processing rows', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ acquired: true }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ pending: 0, processed: 0, errors: 0 }] })
      .mockResolvedValueOnce({ rows: [] });
    const summary = await processNormalizationBatch(5);
    expect(summary.selected).toBe(0);
    expect(summary.processed).toBe(0);
    expect(getNormalizationWorkerStats().selected).toBe(0);
  });

  it('processes a valid row, marks invalid raw_data, and records heartbeat', async () => {
    mockTransaction.mockImplementation(async (cb) => cb({ query: clientStub() }));

    mockQuery
      .mockResolvedValueOnce({ rows: [{ acquired: true }] })
      .mockResolvedValueOnce({
        rows: [
          pendingRow(),
          pendingRow({
            id: '33333333-3333-4333-8333-333333333333',
            raw_data: null,
          }),
        ],
      })
      .mockResolvedValueOnce({ rows: [{ pending: 0, processed: 1, errors: 1 }] })
      .mockResolvedValueOnce({ rows: [] });

    const summary = await processNormalizationBatch(10);
    expect(summary.selected).toBe(2);
    expect(summary.processed + summary.errors).toBe(2);
    expect(mockHeartbeat).toHaveBeenCalled();
  });

  it('parses string JSON raw_data and collector metadata modes', async () => {
    mockTransaction.mockImplementation(async (cb) => cb({ query: clientStub() }));
    mockQuery
      .mockResolvedValueOnce({ rows: [{ acquired: true }] })
      .mockResolvedValueOnce({
        rows: [
          pendingRow({
            raw_data: JSON.stringify(validRaw()),
            metadata: JSON.stringify({ pipeline_version: 1 }),
            source_type: 'telegram',
          }),
          pendingRow({
            id: '44444444-4444-4444-8444-444444444444',
            metadata: { crawler_ingest: true },
          }),
          pendingRow({
            id: '55555555-5555-4555-8555-555555555555',
            metadata: { ingestion_mode: 'fetch' },
          }),
          pendingRow({
            id: '66666666-6666-4666-8666-666666666666',
            raw_data: '{not-json',
          }),
        ],
      })
      .mockResolvedValueOnce({ rows: [{ pending: 0, processed: 3, errors: 1 }] })
      .mockResolvedValueOnce({ rows: [] });

    const summary = await processNormalizationBatch(10);
    expect(summary.selected).toBe(4);
  });

  it('skips a concurrent in-memory run', async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    mockTransaction.mockImplementation(async (cb) => {
      await gate;
      return cb({ query: clientStub() });
    });
    mockQuery.mockImplementation(async (sql) => {
      const text = String(sql);
      if (text.includes('pg_try_advisory_lock')) return { rows: [{ acquired: true }] };
      if (text.includes('pg_advisory_unlock')) return { rows: [] };
      if (text.includes('FROM collected_data cd')) return { rows: [pendingRow()] };
      if (text.includes('COUNT(*) FILTER')) return { rows: [{ pending: 0, processed: 1, errors: 0 }] };
      return { rows: [] };
    });

    const first = processNormalizationBatch(1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = await processNormalizationBatch(1);
    expect(second.skipped_run).toBe(true);
    expect(second.skip_reason).toBe('in_memory_lock');
    release();
    await first;
  });

  it('rethrows query failures after unlocking', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ acquired: true }] })
      .mockRejectedValueOnce(new Error('select failed'))
      .mockResolvedValueOnce({ rows: [] });
    await expect(processNormalizationBatch(3)).rejects.toThrow('select failed');
  });
});
