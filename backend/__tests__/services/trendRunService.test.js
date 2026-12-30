/**
 * Trend run service — mocked DB/registry/runtime, no live network.
 * @jest-environment node
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockQuery = jest.fn();
const mockRunAgent = jest.fn();
const mockSchedulerStatus = jest.fn();
const mockRuntimeState = jest.fn();
const mockRedisAvailable = jest.fn();
const mockWriteExecutionAudit = jest.fn();
const mockGetHealthStatus = jest.fn();

jest.unstable_mockModule('../../database/db.js', () => ({
  query: mockQuery,
}));
jest.unstable_mockModule('../../services/agents/registry.js', () => ({
  default: { runAgent: mockRunAgent },
}));
jest.unstable_mockModule('../../services/analyticalSchedulerStatus.js', () => ({
  readAnalyticalSchedulerStatus: mockSchedulerStatus,
}));
jest.unstable_mockModule('../../services/runtimeExecutionStateService.js', () => ({
  getRuntimeExecutionState: mockRuntimeState,
}));
jest.unstable_mockModule('../../utils/redis.js', () => ({
  isRedisAvailable: mockRedisAvailable,
}));
jest.unstable_mockModule('../../services/agentExecutionService.js', () => ({
  writeExecutionAudit: mockWriteExecutionAudit,
}));
jest.unstable_mockModule('../../services/exchanges/ExchangeFactory.js', () => ({
  exchangeFactory: { getHealthStatus: mockGetHealthStatus },
}));

const {
  executeTrendAnalysis,
  getTrendIntegrations,
  getTrendOverview,
  getTrendRunDetail,
  getTrendRuns,
  getTrendSettings,
  loadTrendAgent,
  updateTrendSettings,
} = await import('../../services/trendRunService.js');

const trendAgent = {
  id: 'agent-1',
  agent_key: 'trend',
  name: 'Trend',
  config: { version: 2, symbol: 'BTC/USDT', timeframe: '1h' },
  metadata: { last_run_at: '2026-08-06T00:00:00.000Z', last_run_id: 'run-1' },
};

const bullishOutput = {
  symbol: 'BTC/USDT',
  timeframe: '1h',
  timestamp: '2026-08-06T00:00:00.000Z',
  last_candle_timestamp: '2026-08-06T00:00:00.000Z',
  trend: { direction: 'up', strength: 'moderate', confidence: 80 },
  adx: { value: 26, di_plus: 20, di_minus: 10, strength: 'moderate' },
};

describe('trendRunService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSchedulerStatus.mockResolvedValue({ status: { status: 'online', allowlist: ['arbitrage'] } });
    mockRuntimeState.mockResolvedValue({ globalMode: 'demo', killSwitchActive: true });
    mockRedisAvailable.mockResolvedValue(true);
    mockWriteExecutionAudit.mockResolvedValue(undefined);
    mockGetHealthStatus.mockResolvedValue({ status: 'healthy' });
  });

  it('loads trend and trend_detection agents and rejects misses or other keys', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    expect(await loadTrendAgent('missing')).toBeNull();

    mockQuery.mockResolvedValueOnce({ rows: [{ ...trendAgent, agent_key: 'arbitrage' }] });
    expect(await loadTrendAgent('agent-1')).toBeNull();

    mockQuery.mockResolvedValueOnce({ rows: [trendAgent] });
    expect(await loadTrendAgent('agent-1')).toMatchObject({ agent_key: 'trend' });

    mockQuery.mockResolvedValueOnce({ rows: [{ ...trendAgent, agent_key: 'trend_detection' }] });
    expect(await loadTrendAgent('agent-1')).toMatchObject({ agent_key: 'trend_detection' });
  });

  it('returns overview snapshots with and without prior comparable runs', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    expect(await getTrendOverview('missing')).toBeNull();

    mockQuery
      .mockResolvedValueOnce({ rows: [trendAgent] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ c: 0 }] });
    const empty = await getTrendOverview('agent-1', {
      scheduler: { status: 'offline' },
      runtime: { globalMode: 'demo', killSwitchActive: false },
    });
    expect(empty.latestRun).toBeNull();
    expect(empty.productIdentity.liveCapable).toBe(false);

    mockQuery
      .mockResolvedValueOnce({
        rows: [{ ...trendAgent, metadata: JSON.stringify({ last_run_id: 'run-2' }) }],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'run-2',
            created_at: '2026-08-06T01:00:00.000Z',
            execution_time_ms: 12,
            output_data: JSON.stringify({ ...bullishOutput, multiTimeframe: [{ timeframe: '4h' }] }),
            input_data: JSON.stringify({ symbol: 'BTC/USDT', timeframe: '1h', compareTimeframes: ['4h'] }),
            was_successful: true,
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'run-1',
            created_at: '2026-08-06T00:00:00.000Z',
            execution_time_ms: 10,
            output_data: bullishOutput,
            input_data: { symbol: 'BTC/USDT', timeframe: '1h' },
            was_successful: true,
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [{ c: 2 }] });
    const overview = await getTrendOverview('agent-1');
    expect(overview.latestRun).toBeTruthy();
    expect(overview.metrics.totalRuns).toBe(2);
    expect(overview.comparison).toBeTruthy();
  });

  it('replays idempotent analyses and runs multi-timeframe compare success/fail/unavailable paths', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    await expect(
      executeTrendAnalysis({ agentId: 'missing', user: { id: 'u1' }, symbol: 'BTC/USDT', timeframe: '1h' }),
    ).rejects.toMatchObject({ status: 404 });

    mockQuery
      .mockResolvedValueOnce({ rows: [trendAgent] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'run-idem',
            created_at: '2026-08-06T00:00:00.000Z',
            execution_time_ms: 9,
            output_data: { ...bullishOutput, compareTimeframes: ['4h'], multiTimeframe: [] },
            input_data: { timeframe: '1h', compareTimeframes: ['4h'] },
            was_successful: true,
          },
        ],
      });
    const replay = await executeTrendAnalysis({
      agentId: 'agent-1',
      user: { id: 'u1' },
      symbol: 'BTC/USDT',
      timeframe: '1h',
      idempotencyKey: 'idem-1',
    });
    expect(replay.idempotent).toBe(true);
    expect(mockRunAgent).not.toHaveBeenCalled();

    mockQuery
      .mockResolvedValueOnce({ rows: [trendAgent] })
      .mockResolvedValueOnce({
        rows: [{ id: 'run-new', created_at: '2026-08-06T02:00:00.000Z', execution_time_ms: 11 }],
      })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });
    mockRunAgent
      .mockResolvedValueOnce(bullishOutput)
      .mockResolvedValueOnce({ ...bullishOutput, timeframe: '4h' })
      .mockResolvedValueOnce({ error: 'compare failed', trend: { direction: 'sideways' } })
      .mockRejectedValueOnce(new Error('provider'))
      .mockResolvedValueOnce({ ...bullishOutput, timeframe: '1d', trend: { direction: 'unavailable' } });

    const executed = await executeTrendAnalysis({
      agentId: 'agent-1',
      user: { id: 'u1' },
      symbol: 'BTC/USDT',
      timeframe: '1h',
      compareTimeframes: ['4h', '15m', '1d'],
    });
    expect(executed.idempotent).toBe(false);
    expect(executed.multiTimeframe).toHaveLength(3);
    expect(mockWriteExecutionAudit).toHaveBeenCalled();
  });

  it('paginates runs, returns detail, and reads settings', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    expect(await getTrendRuns('missing')).toBeNull();
    mockQuery.mockResolvedValueOnce({ rows: [] });
    expect(await getTrendRunDetail('missing', 'run-1')).toBeNull();
    mockQuery.mockResolvedValueOnce({ rows: [] });
    expect(await getTrendSettings('missing')).toBeNull();

    mockQuery
      .mockResolvedValueOnce({ rows: [trendAgent] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'run-1',
            created_at: '2026-08-06T00:00:00.000Z',
            execution_time_ms: 10,
            output_data: bullishOutput,
            input_data: { symbol: 'BTC/USDT', timeframe: '1h' },
            was_successful: true,
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [{ c: 1 }] });
    const runs = await getTrendRuns('agent-1', { page: 0, pageSize: 999 });
    expect(runs.pagination.page).toBe(1);
    expect(runs.pagination.pageSize).toBe(50);
    expect(runs.runs).toHaveLength(1);

    mockQuery
      .mockResolvedValueOnce({ rows: [trendAgent] })
      .mockResolvedValueOnce({ rows: [] });
    expect(await getTrendRunDetail('agent-1', 'missing')).toBeNull();

    mockQuery
      .mockResolvedValueOnce({ rows: [trendAgent] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'run-2',
            created_at: '2026-08-06T01:00:00.000Z',
            execution_time_ms: 10,
            output_data: {
              ...bullishOutput,
              multiTimeframe: [{ timeframe: '4h', snapshot: { direction: 'bullish', timeframe: '4h' } }],
            },
            input_data: { symbol: 'BTC/USDT', timeframe: '1h', compareTimeframes: ['4h'] },
            was_successful: true,
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [] });
    const detail = await getTrendRunDetail('agent-1', 'run-2');
    expect(detail.multiTimeframe[0].agreementReasonKey).toBeTruthy();

    mockQuery.mockResolvedValueOnce({ rows: [trendAgent] });
    const settings = await getTrendSettings('agent-1');
    expect(settings.version).toBe(2);
  });

  it('validates settings updates and reports integration health branches', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    expect(await updateTrendSettings('missing', { symbol: 'ETH/USDT' }, 1)).toBeNull();

    mockQuery.mockResolvedValueOnce({ rows: [trendAgent] });
    await expect(updateTrendSettings('agent-1', { nope: true }, 2)).rejects.toMatchObject({
      status: 400,
    });

    mockQuery.mockResolvedValueOnce({ rows: [trendAgent] });
    await expect(
      updateTrendSettings('agent-1', { symbol: 'ETH/USDT' }, 99),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });

    mockQuery
      .mockResolvedValueOnce({ rows: [trendAgent] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] });
    const updated = await updateTrendSettings('agent-1', { symbol: 'ETH/USDT', timeframe: '4h' }, 2);
    expect(updated.version).toBe(3);

    mockQuery.mockResolvedValueOnce({ rows: [] });
    expect(await getTrendIntegrations('missing')).toBeNull();

    mockQuery.mockResolvedValueOnce({ rows: [trendAgent] });
    mockGetHealthStatus.mockResolvedValueOnce({ status: 'degraded' });
    mockRedisAvailable.mockResolvedValueOnce(false);
    const integrations = await getTrendIntegrations('agent-1');
    expect(integrations.publicMarketData.status).toBe('degraded');
  });
});
