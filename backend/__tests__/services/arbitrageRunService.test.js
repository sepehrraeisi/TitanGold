/**
 * Arbitrage run service — disposable PG, mocked registry, analytical only.
 * @jest-environment node
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import crypto from 'crypto';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';
process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://postgres@127.0.0.1:25435/titangold_test?sslmode=disable';
process.env.REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:26381';
process.env.DB_SSL = 'false';

const mockRunAgent = jest.fn();

jest.unstable_mockModule('../../services/agents/registry.js', () => ({
  default: { runAgent: mockRunAgent },
}));

const { query } = await import('../../database/db.js');
const {
  executeArbitrageAnalyticalScan,
  getArbitrageCandidates,
  getArbitrageIntegrations,
  getArbitrageOverview,
  getArbitrageProfitRisk,
  getArbitrageRunComparison,
  getArbitrageRunDetail,
  getArbitrageRuns,
  loadArbitrageAgent,
  updateArbitrageSettings,
  updateMonitoringState,
} = await import('../../services/arbitrageRunService.js');
const { withScanLock, resetMemoryLocksForTests } = await import('../../services/arbitrageScanLock.js');

const SUFFIX = crypto.randomUUID().slice(0, 8);
let agentId;
let userId;
let previousAgent = null;
let createdAgent = false;

describe('arbitrageRunService', () => {
  beforeAll(async () => {
    const user = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, $3, $4, 'admin', TRUE) RETURNING id`,
      [`arb-run-${SUFFIX}@titangold.test`, `arb_run_${SUFFIX}`, 'hashed', 'Arb Run Fixture'],
    );
    userId = user.rows[0].id;

    const existing = await query(`SELECT * FROM ai_agents WHERE agent_key = 'arbitrage' LIMIT 1`);
    if (existing.rows[0]) {
      previousAgent = existing.rows[0];
      agentId = existing.rows[0].id;
      await query(
        `UPDATE ai_agents SET config = $2::jsonb, status = 'active', is_enabled = TRUE, updated_at = NOW() WHERE id = $1`,
        [agentId, JSON.stringify({ symbols: ['BTCUSDT', 'ETHUSDT'], settingsVersion: 1, monitoringState: 'active' })],
      );
    } else {
      const inserted = await query(
        `INSERT INTO ai_agents (agent_key, name, type, status, config, is_enabled)
         VALUES ('arbitrage', 'Arbitrage Fixture', 'arbitrage', 'active', $1::jsonb, TRUE)
         RETURNING id`,
        [JSON.stringify({ symbols: ['BTCUSDT', 'ETHUSDT'], settingsVersion: 1, monitoringState: 'active' })],
      );
      agentId = inserted.rows[0].id;
      createdAgent = true;
    }
  }, 30000);

  afterAll(async () => {
    if (agentId) {
      await query(
        `DELETE FROM ai_decisions WHERE agent_id = $1 AND user_id = $2 AND decision_type = 'arbitrage_scan'`,
        [agentId, userId],
      ).catch(() => {});
      await query(`DELETE FROM audit_logs WHERE entity_id = $1 AND user_id = $2`, [String(agentId), userId]).catch(
        () => {},
      );
    }
    if (createdAgent && agentId) {
      await query(`DELETE FROM ai_agents WHERE id = $1`, [agentId]).catch(() => {});
    } else if (previousAgent) {
      await query(
        `UPDATE ai_agents SET config = $2::jsonb, status = $3, is_enabled = $4, metadata = $5::jsonb WHERE id = $1`,
        [
          previousAgent.id,
          JSON.stringify(previousAgent.config || {}),
          previousAgent.status,
          previousAgent.is_enabled,
          JSON.stringify(previousAgent.metadata || {}),
        ],
      ).catch(() => {});
    }
    if (userId) {
      await query('DELETE FROM users WHERE id = $1', [userId]).catch(() => {});
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
    resetMemoryLocksForTests();
    mockRunAgent.mockResolvedValue({
      decision_type: 'arbitrage_scan',
      confidence: 0.7,
      candidates: [
        {
          id: 'c1',
          symbol: 'BTCUSDT',
          spreadPct: 0.4,
          volume24hUSDT: 500000,
          lifecycle: 'qualified',
          riskScore: 12,
        },
      ],
      rejectedCandidates: [
        { id: 'c2', symbol: 'ETHUSDT', spreadPct: 0.01, rejectionReason: 'BELOW_MIN_PROFIT' },
      ],
    });
  });

  it('returns null for missing or wrong-key agents', async () => {
    expect(await loadArbitrageAgent(crypto.randomUUID())).toBeNull();
    const other = await query(
      `INSERT INTO ai_agents (agent_key, name, type, status, config, is_enabled)
       VALUES ($1, 'Other', 'technical', 'idle', '{}'::jsonb, TRUE) RETURNING id`,
      [`other_${SUFFIX}`],
    );
    expect(await loadArbitrageAgent(other.rows[0].id)).toBeNull();
    await query('DELETE FROM ai_agents WHERE id = $1', [other.rows[0].id]);
  });

  it('skips scheduled scans when monitoring is paused', async () => {
    await updateMonitoringState({ agentId, monitoringState: 'paused', user: { id: userId } });
    const skipped = await executeArbitrageAnalyticalScan({
      agentId,
      trigger: 'scheduled',
      user: { id: userId },
    });
    expect(skipped).toEqual({ skipped: true, reason: 'monitoring_paused' });
    expect(mockRunAgent).not.toHaveBeenCalled();
    await updateMonitoringState({ agentId, monitoringState: 'active', user: { id: userId } });
  });

  it('rejects monitoring updates for missing agents and invalid states', async () => {
    await expect(
      updateMonitoringState({ agentId: crypto.randomUUID(), monitoringState: 'paused' }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(updateMonitoringState({ agentId, monitoringState: 'nope' })).rejects.toMatchObject({
      status: 400,
    });
  });

  it('throws when the analytical scan lock is already held', async () => {
    await withScanLock(agentId, 'owner-a', 'manual', async () => {
      await expect(
        executeArbitrageAnalyticalScan({ agentId, trigger: 'manual', user: { id: userId } }),
      ).rejects.toMatchObject({ code: 'ARBITRAGE_SCAN_IN_PROGRESS' });
    });
  });

  it('runs a mocked analytical scan and reads overview, candidates, runs, comparison, detail, integrations, and profit-risk', async () => {
    const first = await executeArbitrageAnalyticalScan({
      agentId,
      trigger: 'manual',
      user: { id: userId },
      runtimeMode: 'demo',
    });
    expect(first.scanRun.dryRun).toBe(true);
    expect(first.scanRun.executionSupported).toBe(false);
    expect(mockRunAgent).toHaveBeenCalledWith(
      'arbitrage',
      expect.objectContaining({ input: expect.objectContaining({ dry_run: true }) }),
    );

    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await executeArbitrageAnalyticalScan({
      agentId,
      trigger: 'scheduled',
      user: { id: userId },
    });

    const overview = await getArbitrageOverview(agentId, {
      scheduler: { status: 'online' },
      runtime: { globalMode: 'demo', killSwitchActive: true },
    });
    expect(overview.latestRun.latestRunId).toBe(second.scanRun.runId);
    expect(await getArbitrageOverview(crypto.randomUUID())).toBeNull();

    const candidates = await getArbitrageCandidates(agentId, {
      symbol: 'btcusdt',
      search: 'BTC',
      sort: 'symbol:asc',
      page: 1,
      pageSize: 10,
    });
    expect(candidates.items.length).toBeGreaterThan(0);
    expect(candidates.items[0].symbol).toBe('BTCUSDT');

    const filtered = await getArbitrageCandidates(agentId, {
      runId: first.scanRun.runId,
      lifecycle: 'rejected',
      rejectionReason: 'BELOW_MIN_PROFIT',
      freshness: 'fresh',
      sort: 'netSpreadBps:desc',
    });
    expect(filtered.items.every((item) => item.lifecycleState === 'rejected')).toBe(true);

    const runs = await getArbitrageRuns(agentId, {
      trigger: 'manual',
      status: 'completed',
      search: String(first.scanRun.runId).slice(0, 8),
      sort: 'startedAt:asc',
      page: 1,
      pageSize: 10,
    });
    expect(runs.items.length).toBeGreaterThan(0);

    const failedInsert = await query(
      `INSERT INTO ai_decisions (agent_id, user_id, decision_type, confidence, input_data, output_data, execution_time_ms, was_successful)
       VALUES ($1, $2, 'arbitrage_scan', 0.1, $3::jsonb, $4::jsonb, 0, FALSE) RETURNING id`,
      [
        agentId,
        userId,
        JSON.stringify({ trigger: 'scheduled', config: { symbols: ['BTCUSDT'] } }),
        JSON.stringify({ error: true, errorMessage: 'scan failed', trigger: 'scheduled' }),
      ],
    );
    const failedRuns = await getArbitrageRuns(agentId, { status: 'failed' });
    expect(failedRuns.items.some((item) => item.runId === failedInsert.rows[0].id)).toBe(true);

    const detail = await getArbitrageRunDetail(agentId, first.scanRun.runId);
    expect(detail.candidates.length).toBeGreaterThan(0);
    expect(await getArbitrageRunDetail(agentId, crypto.randomUUID())).toBeNull();

    const comparison = await getArbitrageRunComparison(agentId, second.scanRun.runId);
    expect(comparison.current.runId).toBe(second.scanRun.runId);
    expect(comparison.previous).toBeTruthy();
    expect(await getArbitrageRunComparison(agentId, crypto.randomUUID())).toBeNull();

    const integrations = await getArbitrageIntegrations(agentId);
    expect(integrations.executionSupported).toBe(false);
    expect(await getArbitrageIntegrations(crypto.randomUUID())).toBeNull();

    const profitRisk = await getArbitrageProfitRisk(agentId, { runId: first.scanRun.runId });
    expect(profitRisk.analytics.executionSupported).toBe(false);
    expect(await getArbitrageProfitRisk(crypto.randomUUID())).toBeNull();
    expect(await getArbitrageProfitRisk(agentId, { runId: crypto.randomUUID() })).toBeNull();
  });

  it('returns empty candidate/profit-risk payloads when no scan rows exist', async () => {
    const emptyAgent = await query(
      `INSERT INTO ai_agents (agent_key, name, type, status, config, is_enabled)
       VALUES ($1, 'Temp Arb', 'arbitrage', 'idle', '{}'::jsonb, TRUE) RETURNING id`,
      [`arb_tmp_${SUFFIX}`],
    );
    const emptyId = emptyAgent.rows[0].id;
    expect(await getArbitrageCandidates(emptyId)).toBeNull();
    expect(await getArbitrageRuns(emptyId)).toBeNull();
    await query('DELETE FROM ai_agents WHERE id = $1', [emptyId]);

    await query(`DELETE FROM ai_decisions WHERE agent_id = $1 AND decision_type = 'arbitrage_scan'`, [agentId]);
    const emptyCandidates = await getArbitrageCandidates(agentId);
    expect(emptyCandidates.items).toEqual([]);
    const emptyProfit = await getArbitrageProfitRisk(agentId);
    expect(emptyProfit.selectedRun).toBeNull();
  });

  it('updates settings, rejects validation errors, and fails closed on version conflict', async () => {
    const current = await loadArbitrageAgent(agentId);
    const version = current.config?.settingsVersion ?? 1;
    const updated = await updateArbitrageSettings(
      agentId,
      {
        monitoredSymbols: ['BTCUSDT', 'ETHUSDT'],
        minimumGrossSpreadBps: 25,
        minimumNetSpreadBps: 30,
        assumedFeesBps: 10,
        assumedSlippageBps: 10,
        minimumLiquidity: 150000,
        maximumDataAgeMs: 20000,
        scanIntervalSeconds: 180,
        notificationPreference: false,
      },
      { id: userId },
      version,
    );
    expect(updated.version).toBe(Number(version) + 1);

    await expect(
      updateArbitrageSettings(agentId, { monitoredSymbols: ['BTCUSDT'] }, { id: userId }, 1),
    ).rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });

    await expect(
      updateArbitrageSettings(agentId, { apiSecret: 'nope', monitoredSymbols: ['BTCUSDT'] }, { id: userId }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });

    await expect(
      updateArbitrageSettings(crypto.randomUUID(), { monitoredSymbols: ['BTCUSDT'] }, { id: userId }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('throws 404 when scanning a missing arbitrage agent', async () => {
    await expect(
      executeArbitrageAnalyticalScan({ agentId: crypto.randomUUID(), trigger: 'manual' }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('persists a failed analytical scan when the mocked agent returns an error', async () => {
    mockRunAgent.mockResolvedValueOnce({
      error: true,
      errorMessage: 'analytical failure',
      candidates: [],
      rejectedCandidates: [],
    });
    const result = await executeArbitrageAnalyticalScan({
      agentId,
      trigger: 'manual',
      user: { id: userId },
    });
    expect(result.scanRun.status).toBe('failed');
  });
});
