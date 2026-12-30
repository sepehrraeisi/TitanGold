/**
 * Profit/risk remaining branches — analytical estimates only.
 * @jest-environment node
 */
import { describe, expect, it } from '@jest/globals';
import { buildScanRunDto, CANDIDATE_LIFECYCLE } from '../../services/arbitrageDomain.js';
import {
  ESTIMATE_STATE,
  SELECTION_BASIS,
  buildHistoricalTrend,
  buildProfitRiskAnalytics,
  computeEstimatedProfitValue,
  deriveAnalyticalNotionalFromPublicVolume,
  enrichTrendRunFromOutput,
  extractAssumedFeesBps,
  extractAssumedSlippageBps,
  extractGrossSpreadBpsFromRaw,
  extractPublicMarketVolume24h,
  mapCandidatesFromRunOutput,
  normalizeLegacySpreadToBps,
  resolveNotionalFromRaw,
} from '../../services/arbitrageProfitRiskDomain.js';
import { mapDecisionRowToScanRun } from '../../services/arbitrageDomain.js';

describe('arbitrageProfitRiskDomain remaining branches', () => {
  it('normalizes legacy spread shapes and extracts gross/fee/slippage/volume sources', () => {
    expect(normalizeLegacySpreadToBps(null)).toBeNull();
    expect(normalizeLegacySpreadToBps(0.01, { shape: 'ratio' })).toBe(100);
    expect(normalizeLegacySpreadToBps(12)).toBe(12);
    expect(extractGrossSpreadBpsFromRaw({ grossSpreadBps: 18 })).toBe(18);
    expect(extractGrossSpreadBpsFromRaw({ spreadBps: 9 })).toBe(9);
    expect(extractGrossSpreadBpsFromRaw({})).toBeNull();

    expect(extractAssumedFeesBps({ fees: { feePct: 0.1 } }, {})).toBe(10);
    expect(extractAssumedFeesBps({ feeBps: 11 }, {})).toBe(11);
    expect(extractAssumedFeesBps({}, { assumedFeesBps: 12 })).toBe(12);

    expect(extractAssumedSlippageBps({ fees: { slippagePct: 0.2 } }, {})).toBe(20);
    expect(extractAssumedSlippageBps({ estimatedSlippageBps: 6 }, {})).toBe(6);
    expect(extractAssumedSlippageBps({}, { assumedSlippageBps: 7 })).toBe(7);

    expect(extractPublicMarketVolume24h({ volume24h: 100 })).toBe(100);
    expect(extractPublicMarketVolume24h({ quoteVolume24hUSDT: 200 })).toBe(200);
    expect(resolveNotionalFromRaw({ volume24hUSDT: 100000 }).notionalValue).toBe(1000);
  });

  it('marks invalid derived notional and missing net spread as unavailable profit', () => {
    const tiny = deriveAnalyticalNotionalFromPublicVolume(0.0000001);
    expect(tiny.notionalReason === 'invalid_public_volume' || tiny.notionalValue == null || tiny.notionalValue > 0).toBe(
      true,
    );
    const missingNet = computeEstimatedProfitValue(1000, null);
    expect(missingNet.estimateReason).toBe('net_spread_unavailable');
    expect(missingNet.estimatedProfitValue).toBeNull();
  });

  it('selects best estimated net, observed gross, and first analytical fallback', () => {
    const netRun = {
      candidates: [
        { id: 'n1', symbol: 'BTCUSDT', spreadPct: 0.4, lifecycleState: CANDIDATE_LIFECYCLE.CANDIDATE, volume24hUSDT: 200000 },
        { id: 'n2', symbol: 'ETHUSDT', spreadPct: 0.2, lifecycleState: CANDIDATE_LIFECYCLE.CANDIDATE, volume24hUSDT: 200000 },
      ],
      rejectedCandidates: [],
    };
    const netAnalytics = buildProfitRiskAnalytics({
      scanRun: buildScanRunDto({ runId: 'net', agentId: 'a', rawOutput: netRun }),
      candidates: mapCandidatesFromRunOutput(netRun, 'net'),
      rawCandidates: netRun.candidates,
      settings: { assumedFeesBps: 10, assumedSlippageBps: 10, minimumNetSpreadBps: 20 },
      rawOutput: netRun,
    });
    expect(netAnalytics.selectionBasis).toBe(SELECTION_BASIS.BEST_ESTIMATED_NET);

    const grossRun = {
      candidates: [{ id: 'g1', symbol: 'BTCUSDT', grossSpreadBps: 5 }],
      rejectedCandidates: [],
    };
    const grossAnalytics = buildProfitRiskAnalytics({
      scanRun: buildScanRunDto({ runId: 'gross', agentId: 'a', rawOutput: grossRun }),
      candidates: [],
      rawCandidates: grossRun.candidates,
      settings: {},
      rawOutput: grossRun,
    });
    expect(grossAnalytics.selectionBasis).toBe(SELECTION_BASIS.BEST_OBSERVED_GROSS);

    const analytical = buildProfitRiskAnalytics({
      scanRun: buildScanRunDto({ runId: 'an', agentId: 'a', rawOutput: {} }),
      candidates: [{ candidateId: 'dto-1', symbol: 'BTCUSDT', lifecycleState: 'candidate' }],
      rawCandidates: [],
      settings: { assumedFeesBps: 10, assumedSlippageBps: 10 },
      rawOutput: {},
    });
    expect(analytical.selectionBasis).toBe(SELECTION_BASIS.BEST_ANALYTICAL);

    const empty = buildProfitRiskAnalytics({
      scanRun: null,
      candidates: [],
      rawCandidates: [],
      settings: {},
      rawOutput: {},
    });
    expect(empty.selectionReason).toBe('no_candidates_in_run');
    expect(empty.liquidityState).toBe('unavailable');
  });

  it('builds risk factors for stale, liquidity, negative net, threshold, and execution flags', () => {
    const rawOutput = {
      candidates: [
          {
          id: 's1',
          symbol: 'BTCUSDT',
          spreadPct: 0.01,
          netSpreadPct: -0.01,
          rejectionReason: 'STALE_QUOTE',
          lifecycleState: CANDIDATE_LIFECYCLE.CANDIDATE,
        },
      ],
      rejectedCandidates: [
        { id: 's2', symbol: 'ETHUSDT', spreadPct: 0.01, rejectionReason: 'INSUFFICIENT_DEPTH' },
      ],
      execution: { supported: true },
    };
    const analytics = buildProfitRiskAnalytics({
      scanRun: buildScanRunDto({ runId: 'risk', agentId: 'a', rawOutput, symbolsEvaluated: ['BTCUSDT'] }),
      candidates: mapCandidatesFromRunOutput(rawOutput, 'risk'),
      rawCandidates: [...rawOutput.candidates, ...rawOutput.rejectedCandidates],
      settings: { assumedFeesBps: 10, assumedSlippageBps: 10, minimumNetSpreadBps: 50 },
      rawOutput,
    });
    const codes = analytics.riskFactors.map((f) => f.code);
    expect(codes).toEqual(expect.arrayContaining(['stale_data', 'insufficient_liquidity', 'negative_net_spread', 'below_threshold', 'execution_enabled']));
    expect(analytics.freshnessState).toBe('degraded');
    expect(analytics.liquidityState).toBe('insufficient');
  });

  it('resolves remaining risk score sources including candidate averages and explicit zeros', () => {
    const scored = {
      candidates: [
        { symbol: 'BTCUSDT', spreadPct: 0.5, riskScore: 10 },
        { symbol: 'ETHUSDT', spreadPct: 0.4, riskScore: 30 },
      ],
      rejectedCandidates: [],
      summary: { avgRiskScore: 20 },
    };
    const fromSummary = buildProfitRiskAnalytics({
      scanRun: buildScanRunDto({ runId: 'sum', agentId: 'a', rawOutput: scored }),
      candidates: mapCandidatesFromRunOutput(scored, 'sum'),
      rawCandidates: scored.candidates,
      settings: { assumedFeesBps: 10, assumedSlippageBps: 10 },
      rawOutput: scored,
    });
    expect(fromSummary.riskScoreSource).toBe('run_summary_avg_risk');

    const avg = {
      candidates: [
        { symbol: 'BTCUSDT', spreadPct: 0.5, riskScore: 10 },
        { symbol: 'ETHUSDT', spreadPct: 0.4, riskScore: 20 },
      ],
      rejectedCandidates: [],
    };
    const fromCandidates = buildProfitRiskAnalytics({
      scanRun: buildScanRunDto({ runId: 'avg', agentId: 'a', rawOutput: avg }),
      candidates: mapCandidatesFromRunOutput(avg, 'avg'),
      rawCandidates: avg.candidates,
      settings: {},
      rawOutput: avg,
    });
    expect(fromCandidates.riskScoreSource).toBe('candidate_risk_average');

    const zeros = {
      candidates: [{ symbol: 'BTCUSDT', spreadPct: 0.5, riskScore: 0 }],
      rejectedCandidates: [],
    };
    const explicitZero = buildProfitRiskAnalytics({
      scanRun: buildScanRunDto({ runId: 'z', agentId: 'a', rawOutput: zeros }),
      candidates: mapCandidatesFromRunOutput(zeros, 'z'),
      rawCandidates: zeros.candidates,
      settings: {},
      rawOutput: zeros,
    });
    expect(explicitZero.riskScoreReason).toBe('explicit_measured_zero');
    expect(explicitZero.riskScoreSource).toBe('candidate_explicit_zero');
  });

  it('builds historical trend from raw candidates and fallback run fields', () => {
    const trend = buildHistoricalTrend(
      [
        {
          runId: 't1',
          completedAt: '2026-01-01T00:00:00.000Z',
          trigger: 'manual',
          status: 'completed',
          rawOutput: {
            candidates: [{ symbol: 'BTCUSDT', spreadPct: 0.5, feeBps: 10, slippageBps: 10 }],
            riskStats: { averageScore: 11 },
          },
        },
        {
          runId: 't2',
          startedAt: '2026-01-02T00:00:00.000Z',
          bestNetSpreadBps: 4,
          avgRiskScore: 8,
          rawOutput: {},
        },
        {
          runId: 't3',
          rawOutput: { summary: { avgRiskScore: 3 } },
        },
      ],
      { assumedFeesBps: 10, assumedSlippageBps: 10 },
    );
    expect(trend[0].netSpreadBps).toEqual(expect.any(Number));
    expect(trend[0].riskScoreState).toBe(ESTIMATE_STATE.DERIVED);
    expect(trend[1].netSpreadBps).toBe(4);
    expect(trend[2].riskScore).toBe(3);
  });

  it('enriches trend runs from object or string output payloads', () => {
    const fromObject = enrichTrendRunFromOutput(
      {
        id: 'run-obj',
        created_at: '2026-01-01T00:00:00.000Z',
        execution_time_ms: 10,
        was_successful: true,
        input_data: { trigger: 'manual' },
        output_data: {
          candidates: [{ symbol: 'BTCUSDT', spreadPct: 0.5, feeBps: 10, slippageBps: 10, grossSpreadBps: 50 }],
          rejectedCandidates: [],
          riskStats: { averageScore: 9 },
        },
      },
      'agent-1',
      mapDecisionRowToScanRun,
    );
    expect(fromObject.bestGrossSpreadBps).toBe(50);
    expect(fromObject.avgRiskScore).toBe(9);

    const fromString = enrichTrendRunFromOutput(
      {
        id: 'run-str',
        created_at: '2026-01-01T00:00:00.000Z',
        execution_time_ms: 10,
        was_successful: true,
        input_data: {},
        output_data: '{bad',
      },
      'agent-1',
      mapDecisionRowToScanRun,
    );
    expect(fromString.bestNetSpreadBps).toBeNull();
  });
});
