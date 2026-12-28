/**
 * Arbitrage domain remaining branches — analytical contracts only.
 * @jest-environment node
 */
import { describe, expect, it } from '@jest/globals';
import {
  ANALYTICAL_MODES,
  CANDIDATE_LIFECYCLE,
  DATA_FRESHNESS_UNAVAILABLE_REASONS,
  DURATION_UNAVAILABLE_REASONS,
  FIELD_SOURCES,
  MONITORING_STATE,
  SCAN_RUN_STATUS,
  buildArbitrageOverviewSnapshot,
  buildCandidateAvailableFilters,
  buildCandidateFunnelFromItems,
  buildHistorySummary,
  buildOverviewInterpretation,
  buildPrimaryRejectionReasons,
  buildScanRunDto,
  buildSettingsDto,
  compareScanRuns,
  deriveInterpretation,
  enrichRecentRunTelemetry,
  enrichRunTimingSummary,
  getProductIdentity,
  mapDecisionRowToScanRun,
  mapRawCandidateToDto,
  normalizeCandidateLifecycle,
  resolveDataFreshness,
  resolveScanDurationMs,
  sanitizeConfigForWrite,
  validateHistoryQuery,
  validatePagination,
  validateSettingsInput,
} from '../../services/arbitrageDomain.js';

describe('arbitrageDomain remaining contracts', () => {
  it('exposes analytical product identity with execution blocked', () => {
    const product = getProductIdentity();
    expect(product.agentKey).toBe('arbitrage');
    expect(product.executionSupported).toBe(false);
    expect(product.unavailableModes.some((m) => m.mode === ANALYTICAL_MODES.TRIANGULAR)).toBe(true);
  });

  it('normalizes remaining lifecycle producer values and passthrough states', () => {
    expect(normalizeCandidateLifecycle({ lifecycle: 'validated' })).toBe(CANDIDATE_LIFECYCLE.CANDIDATE);
    expect(normalizeCandidateLifecycle({ lifecycle: 'expired' })).toBe(CANDIDATE_LIFECYCLE.EXPIRED);
    expect(normalizeCandidateLifecycle({ lifecycle: 'blocked' })).toBe(CANDIDATE_LIFECYCLE.BLOCKED);
    expect(normalizeCandidateLifecycle({ lifecycle: 'observed' })).toBe(CANDIDATE_LIFECYCLE.OBSERVED);
    expect(normalizeCandidateLifecycle({ lifecycle: 'qualified' })).toBe(CANDIDATE_LIFECYCLE.QUALIFIED);
    expect(normalizeCandidateLifecycle({ lifecycle: CANDIDATE_LIFECYCLE.REJECTED })).toBe(
      CANDIDATE_LIFECYCLE.REJECTED,
    );
    expect(normalizeCandidateLifecycle({})).toBe(CANDIDATE_LIFECYCLE.CANDIDATE);
  });

  it('counts every funnel lifecycle including unknown states', () => {
    const funnel = buildCandidateFunnelFromItems([
      { lifecycleState: 'observed' },
      { lifecycleState: 'candidate' },
      { lifecycleState: 'rejected' },
      { lifecycleState: 'qualified' },
      { lifecycleState: 'expired' },
      { lifecycleState: 'blocked' },
      { lifecycleState: 'unknown' },
    ]);
    expect(funnel).toEqual({
      observed: 1,
      analyticalCandidates: 1,
      rejected: 1,
      qualified: 1,
      expired: 1,
      blocked: 1,
    });
  });

  it('builds available filters from candidate DTOs', () => {
    const filters = buildCandidateAvailableFilters([
      {
        lifecycleState: 'rejected',
        symbol: 'ETHUSDT',
        rejectionReasons: ['STALE_QUOTE'],
        freshnessState: 'stale',
      },
      { lifecycleState: 'candidate', symbol: 'BTCUSDT', freshnessState: 'fresh' },
    ]);
    expect(filters.symbols).toEqual(['BTCUSDT', 'ETHUSDT']);
    expect(filters.rejectionReasons).toContain('STALE_QUOTE');
    expect(filters.freshnessStates).toEqual(['fresh', 'stale']);
  });

  it('maps USDC/other symbols, fee percent, stale/liquidity rejection, and profit unavailable reasons', () => {
    const usdc = mapRawCandidateToDto(
      { symbol: 'BTCUSDC', bidPrice: 1, askPrice: 2, fees: { feePct: 0.1, slippagePct: 0.2 }, netSpreadPct: 0.05 },
      { runId: 'run-usdc' },
    );
    expect(usdc.quoteAsset).toBe('USDC');
    expect(usdc.assumedFeesBps).toBe(10);

    const other = mapRawCandidateToDto({ symbol: 'ETHBTC' }, {});
    expect(other.baseAsset).toBe('ETH');
    expect(other.quoteAsset).toBe('BTC');

    const rejected = mapRawCandidateToDto(
      {
        symbol: 'SOLUSDT',
        classification: 'rejected_candidate',
        rejectionReason: 'STALE_QUOTE',
      },
      { runId: 'r1' },
    );
    expect(rejected.freshnessState).toBe('stale');
    expect(rejected.estimatedProfitUnavailableReason).toBe('STALE_QUOTE');

    const depth = mapRawCandidateToDto(
      { symbol: 'ADAUSDT', rejectionReason: 'INSUFFICIENT_DEPTH', rejectionReasons: ['INSUFFICIENT_DEPTH'] },
      { runId: 'r2' },
    );
    expect(depth.liquidityState).toBe('insufficient');
    expect(depth.rejectionReasons).toContain('INSUFFICIENT_DEPTH');
  });

  it('resolves duration from stored values, timestamps, zero, and missing data', () => {
    expect(resolveScanDurationMs({ durationMs: 12 }).durationAvailability).toBe('measured');
    expect(resolveScanDurationMs({ durationMs: 0 }).durationAvailability).toBe('sub_ms');
    expect(
      resolveScanDurationMs({
        startedAt: '2026-01-01T00:00:00.000Z',
        completedAt: '2026-01-01T00:00:02.000Z',
      }).durationMs,
    ).toBe(2000);
    expect(
      resolveScanDurationMs({
        startedAt: '2026-01-01T00:00:00.000Z',
        completedAt: '2026-01-01T00:00:00.000Z',
      }).durationReason,
    ).toBe(DURATION_UNAVAILABLE_REASONS.INSUFFICIENT_TIMESTAMP_PRECISION);
    expect(resolveScanDurationMs({}).durationReason).toBe(DURATION_UNAVAILABLE_REASONS.NOT_RECORDED);
  });

  it('resolves freshness unavailable and measured states', () => {
    expect(resolveDataFreshness({}).dataFreshnessReason).toBe(
      DATA_FRESHNESS_UNAVAILABLE_REASONS.SCAN_START_UNAVAILABLE,
    );
    expect(
      resolveDataFreshness({ scanStartedAt: '2026-01-01T00:00:10.000Z', rawOutput: {} }).dataFreshnessReason,
    ).toBe(DATA_FRESHNESS_UNAVAILABLE_REASONS.SOURCE_TIMESTAMPS_NOT_RECORDED);
    expect(
      resolveDataFreshness({
        scanStartedAt: '2026-01-01T00:00:00.000Z',
        rawOutput: { candidates: [{ timestamp: '2026-01-01T00:00:10.000Z' }] },
      }).dataFreshnessReason,
    ).toBe(DATA_FRESHNESS_UNAVAILABLE_REASONS.SOURCE_TIMESTAMPS_NOT_RECORDED);

    const measured = resolveDataFreshness({
      scanStartedAt: '2026-01-01T00:00:10.000Z',
      rawOutput: {
        candidates: [{ timestamp: '2026-01-01T00:00:08.000Z' }],
        rejectedCandidates: [{ observedAt: '2026-01-01T00:00:07.000Z' }],
        qualifiedOpportunities: [{ timestamp: '2026-01-01T00:00:09.000Z' }],
      },
    });
    expect(measured.dataFreshnessState).toBe('measured');
    expect(measured.dataFreshnessMs).toBe(3000);
  });

  it('builds scan run DTOs for failed status, explicit freshness, and timing summary', () => {
    const dto = buildScanRunDto({
      runId: 'run-f',
      agentId: 'agent-1',
      status: SCAN_RUN_STATUS.FAILED,
      sourceFreshnessMs: 12,
      failureReason: 'provider timeout',
      rawOutput: { rejectedCandidates: [{ rejectionReason: 'A' }, { rejectionReasons: ['B'] }] },
    });
    expect(dto.failureCode).toBe('scan_failed');
    expect(dto.dataFreshnessMs).toBe(12);
    expect(buildPrimaryRejectionReasons({ A: 1, B: 3, C: 2 })[0]).toBe('B');

    const summary = enrichRunTimingSummary({ latestSuccessfulRunAt: null }, {
      status: SCAN_RUN_STATUS.COMPLETED,
      completedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(summary.latestSuccessfulRunAt).toBe('2026-01-01T00:00:00.000Z');
    expect(buildHistorySummary({}).totalScanRuns).toBe(0);
  });

  it('validates pagination and history query branches', () => {
    expect(validatePagination({ page: 0, pageSize: 999 })).toEqual({ page: 1, pageSize: 50, offset: 0 });
    const query = validateHistoryQuery({
      trigger: 'manual',
      status: SCAN_RUN_STATUS.FAILED,
      sort: 'startedAt:asc',
      dateFrom: '2026-01-01',
      dateTo: 'not-a-date',
      search: '  abcdef12  ',
    });
    expect(query.trigger).toBe('manual');
    expect(query.status).toBe('failed');
    expect(query.sort).toBe('startedAt:asc');
    expect(query.dateFrom).toEqual(expect.any(String));
    expect(query.dateTo).toBeNull();
    expect(query.search).toBe('abcdef12');
    expect(validateHistoryQuery({ trigger: 'other', status: 'nope', sort: 'nope' }).trigger).toBeNull();
  });

  it('compares scan runs with and without a previous snapshot', () => {
    expect(compareScanRuns({ trigger: 'manual' }, null).hasPrevious).toBe(false);
    const current = buildScanRunDto({
      runId: 'c',
      agentId: 'a',
      durationMs: 10,
      sourceFreshnessMs: 5,
      rawOutput: { rejectedCandidates: [{ rejectionReason: 'A' }] },
      symbolsRequested: ['BTCUSDT'],
      symbolsEvaluated: ['BTCUSDT'],
    });
    const previous = buildScanRunDto({
      runId: 'p',
      agentId: 'a',
      durationMs: 4,
      sourceFreshnessMs: 1,
      rawOutput: { rejectedCandidates: [{ rejectionReason: 'A' }, { rejectionReason: 'B' }] },
      symbolsRequested: ['BTCUSDT', 'ETHUSDT'],
      symbolsEvaluated: ['BTCUSDT'],
    });
    const compared = compareScanRuns(current, previous);
    expect(compared.hasPrevious).toBe(true);
    expect(compared.deltas.durationMs).toBe(6);
    expect(compared.deltas.rejectionDistribution.B).toBe(-1);
  });

  it('builds settings DTOs for configured, paused, and legacy execution fields', () => {
    const dto = buildSettingsDto(
      {
        symbols: ['btcusdt'],
        minSpreadPct: 0.25,
        opportunityThresholdBps: 30,
        feeBps: 8,
        slippageBps: 7,
        minVolumeUSDT: 200000,
        maximumDataAgeMs: 15000,
        scanIntervalSec: 120,
        autoActions: { notifyOnOpportunity: false },
        monitoringState: MONITORING_STATE.PAUSED,
        settingsVersion: 4,
      },
      { updatedBy: 'user-1' },
    );
    expect(dto.monitoredSymbols).toEqual(['BTCUSDT']);
    expect(dto.fields.monitoredSymbols.source).toBe(FIELD_SOURCES.CONFIGURED);
    expect(dto.monitoringState).toBe(MONITORING_STATE.PAUSED);
    expect(dto.notificationPreference).toBe(false);

    const pausedByEnabled = buildSettingsDto({ enabled: false });
    expect(pausedByEnabled.monitoringState).toBe(MONITORING_STATE.PAUSED);
  });

  it('validates nested settings payloads and numeric/boolean failures', () => {
    const nested = validateSettingsInput({
      settings: { monitoredSymbols: ['BTCUSDT'], minimumNetSpreadBps: 40, assumedFeesBps: 10, assumedSlippageBps: 10 },
    });
    expect(nested.ok).toBe(true);

    const invalid = validateSettingsInput({
      monitoredSymbols: ['BTCUSDT', 'x', ...Array.from({ length: 50 }, (_, i) => `SYM${String(i).padStart(3, '0')}USDT`)],
      minimumNetSpreadBps: 'nope',
      assumedFeesBps: 900,
      notificationPreference: 'yes',
      autoExecute: true,
    });
    expect(invalid.ok).toBe(false);
    expect(invalid.codes).toEqual(expect.arrayContaining(['SYMBOLS_LIMIT', 'SYMBOL_INVALID', 'NUMERIC_INVALID', 'FEES_RANGE', 'BOOLEAN_INVALID', 'AUTO_EXECUTE_BLOCKED']));
  });

  it('sanitizes autoExecute on write and covers overview interpretation branches', () => {
    const sanitized = sanitizeConfigForWrite({ execution: { autoExecute: true }, autoTrade: true });
    expect(sanitized.execution.autoExecute).toBe(false);
    expect(sanitized.autoTrade).toBe(false);

    expect(
      buildOverviewInterpretation({
        settings: { monitoringState: MONITORING_STATE.PAUSED },
      }).safeReasonCodes,
    ).toContain('monitoring_paused');
    expect(
      buildOverviewInterpretation({ historicalSummary: { totalScanRuns: 0 } }).safeReasonCodes,
    ).toContain('no_scan_history');
    expect(
      buildOverviewInterpretation({ historicalSummary: { totalScanRuns: 2 } }).safeReasonCodes,
    ).toContain('latest_run_unavailable');
    expect(
      buildOverviewInterpretation({
        latestRun: { status: SCAN_RUN_STATUS.FAILED, failureReason: 'boom', rejectionSummary: {} },
      }).safeReasonCodes,
    ).toContain('latest_scan_failed');
    expect(
      buildOverviewInterpretation({
        latestRun: { status: SCAN_RUN_STATUS.FAILED, rejectionSummary: {} },
      }).primaryMessage,
    ).toBe('Latest scan failed.');

    const noQualified = buildOverviewInterpretation({
      latestRun: {
        status: SCAN_RUN_STATUS.COMPLETED,
        funnel: { rejected: 0, qualified: 0, analyticalCandidates: 2 },
        rejectionSummary: {},
      },
      settings: { monitoringState: MONITORING_STATE.ACTIVE, maximumDataAgeMs: 30000 },
    });
    expect(noQualified.safeReasonCodes).toContain('no_qualified_candidates');

    const allRejected = buildOverviewInterpretation({
      latestRun: {
        status: SCAN_RUN_STATUS.COMPLETED,
        funnel: { rejected: 2, qualified: 0, analyticalCandidates: 0 },
        rejectionSummary: {},
      },
      settings: { monitoringState: MONITORING_STATE.ACTIVE },
    });
    expect(allRejected.safeReasonCodes).toContain('all_symbols_rejected');

    const stale = buildOverviewInterpretation({
      latestRun: {
        status: SCAN_RUN_STATUS.COMPLETED,
        funnel: { rejected: 0, qualified: 1, analyticalCandidates: 1 },
        rejectionSummary: {},
        dataFreshnessState: 'measured',
        dataFreshnessMs: 90000,
      },
      settings: { monitoringState: MONITORING_STATE.ACTIVE, maximumDataAgeMs: 30000 },
    });
    expect(stale.safeReasonCodes).toContain('stale_market_data');
    expect(deriveInterpretation({ status: SCAN_RUN_STATUS.COMPLETED, funnel: {}, rejectionSummary: {} }, {})).toEqual(
      expect.any(String),
    );
  });

  it('maps decision rows and enriches recent run telemetry', () => {
    const mapped = mapDecisionRowToScanRun(
      {
        id: 'run-1',
        created_at: '2026-01-01T00:00:00.000Z',
        execution_time_ms: 1500,
        was_successful: false,
        output_data: { error: true, errorMessage: 'failed', trigger: 'manual', runtimeMode: 'demo' },
        input_data: { trigger: 'manual', config: { symbols: ['BTCUSDT'] }, input: { effective_mode: 'demo' } },
      },
      'agent-1',
    );
    expect(mapped.status).toBe(SCAN_RUN_STATUS.FAILED);
    expect(mapped.completedAt).toBeTruthy();

    const enriched = enrichRecentRunTelemetry({
      durationMs: 20,
      startedAt: '2026-01-01T00:00:00.000Z',
      completedAt: '2026-01-01T00:00:01.000Z',
      rawOutput: { candidates: [{ timestamp: '2026-01-01T00:00:00.000Z' }] },
    });
    expect(enriched.durationAvailability).toBe('measured');
    expect(enriched.sourceFreshnessMs).toEqual(expect.any(Number));

    const snapshot = buildArbitrageOverviewSnapshot({
      agent: { id: 'agent-1', status: 'active' },
      settings: buildSettingsDto({}),
      latestRun: mapped,
      historicalSummary: { totalScanRuns: 1 },
      recentRuns: [{ durationMs: 20, startedAt: mapped.startedAt }],
    });
    expect(snapshot.latestRun.latestRunId).toBe('run-1');
    expect(snapshot.productState.executionSupported).toBe(false);
  });
});
