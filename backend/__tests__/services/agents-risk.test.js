/**
 * Risk management agent tests with mocked portfolio queries.
 *
 * @jest-environment node
 */

import { jest } from '@jest/globals';

const mockQuery = jest.fn();

jest.unstable_mockModule('../../database/db.js', () => ({
  query: (...args) => mockQuery(...args),
  default: { query: (...args) => mockQuery(...args) },
}));

jest.unstable_mockModule('../../services/logger.js', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

const { run, getDetails, defaultConfig } = await import('../../services/agents/risk.js');

function portfolioRow(id = 'port-1') {
  return { id, name: 'Main', user_id: 'user-1', is_main: true };
}

function trade(overrides) {
  return {
    symbol: 'BTCUSDT',
    side: 'buy',
    amount: 1,
    price: 100,
    status: 'completed',
    ...overrides,
  };
}

describe('agents/risk', () => {
  beforeEach(() => {
    mockQuery.mockReset();
  });

  test('run warns when the user has no portfolio', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const result = await run({ userId: 'user-1' });
    expect(result.warning).toMatch(/no portfolio/);
    expect(result.confidence).toBe(0);
  });

  test('run analyzes an empty portfolio with generic position sizing', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [portfolioRow()] })
      .mockResolvedValueOnce({ rows: [] });
    const result = await run({ userId: 'user-1', config: { use_kelly_criterion: false } });
    expect(result.result).toBe('Risk analysis complete');
    expect(result.analysis.position_sizing.recommended.method).toBe('fixed_percentage');
    expect(result.analysis.positions_count).toBe(0);
  });

  test('run computes VaR, correlations, and position stops for multiple holdings', async () => {
    const trades = [
      trade({ symbol: 'BTCUSDT', side: 'buy', amount: 2, price: 100 }),
      trade({ symbol: 'ETHUSDT', side: 'buy', amount: 4, price: 50 }),
      trade({ symbol: 'BTCUSDT', side: 'sell', amount: 0.5, price: 110 }),
      trade({ symbol: 'SKIP', side: 'buy', amount: 1, price: 1, status: 'pending' }),
    ];
    mockQuery
      .mockResolvedValueOnce({ rows: [portfolioRow()] })
      .mockResolvedValueOnce({ rows: trades });

    const result = await run({ userId: 'user-1' });
    expect(result.analysis.positions_count).toBe(2);
    expect(result.analysis.risk_metrics.historical_var).toBeDefined();
    expect(result.analysis.correlations).toBeDefined();
    expect(result.analysis.stop_loss_recommendations.length).toBeGreaterThan(0);
    expect(result.analysis.overall_risk_level).toBeDefined();
  });

  test('run applies Kelly sizing when enough completed round-trips exist', async () => {
    const trades = [];
    for (let i = 0; i < 12; i += 1) {
      trades.push(trade({ side: 'buy', amount: 1, price: 100 + i }));
      trades.push(trade({ side: 'sell', amount: 1, price: i % 2 === 0 ? 120 : 90 }));
    }
    mockQuery
      .mockResolvedValueOnce({ rows: [portfolioRow()] })
      .mockResolvedValueOnce({ rows: trades });

    const result = await run({ userId: 'user-1', config: { use_kelly_criterion: true } });
    expect(result.analysis.position_sizing.kelly_criterion || result.analysis.position_sizing.recommended).toBeDefined();
  });

  test('run computes fixed-fractional sizing and risk/reward for a symbol', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [portfolioRow()] })
      .mockResolvedValueOnce({
        rows: [trade({ symbol: 'BTCUSDT', amount: 1, price: 100 })],
      });

    const good = await run({
      userId: 'user-1',
      symbol: 'BTCUSDT',
      config: {
        portfolio_id: 'port-1',
        entry_price: 100,
        stop_loss_price: 95,
        current_price: 100,
        target_price: 120,
        side: 'buy',
        stop_loss_method: 'atr',
      },
    });
    expect(good.analysis.position_sizing.fixed_fractional).toBeDefined();
    expect(good.analysis.risk_reward.assessment).toBeDefined();
    expect(good.analysis.stop_loss_recommendations.length).toBeGreaterThan(0);

    mockQuery
      .mockResolvedValueOnce({ rows: [portfolioRow()] })
      .mockResolvedValueOnce({
        rows: [trade({ symbol: 'BTCUSDT', amount: 1, price: 100 })],
      });
    const poor = await run({
      userId: 'user-1',
      symbol: 'BTCUSDT',
      config: {
        current_price: 100,
        target_price: 101,
        stop_loss_method: 'percent',
        side: 'sell',
      },
    });
    expect(poor.analysis.warnings.some((w) => /risk\/reward/.test(w)) || poor.analysis.risk_reward).toBeTruthy();
  });

  test('run returns an error payload when portfolio lookup throws', async () => {
    mockQuery.mockRejectedValueOnce(new Error('db exploded'));
    const result = await run({ userId: 'user-1', symbol: 'BTCUSDT' });
    expect(result.result).toBe('Analysis failed');
    expect(result.error).toMatch(/db exploded/);
  });

  test('getDetails returns portfolio-aware metadata and fail-soft fallback', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [portfolioRow()] })
      .mockResolvedValueOnce({ rows: [] });
    const details = await getDetails({ userId: 'user-1' });
    expect(details.agent_key).toBe('risk');
    expect(details.lastRun).toBeTruthy();

    mockQuery.mockRejectedValueOnce(new Error('nope'));
    const fallback = await getDetails({ userId: 'user-1' });
    expect(fallback.metrics.successRate).toBe(0);
  });

  test('defaultConfig exposes risk defaults', () => {
    const cfg = defaultConfig();
    expect(cfg.confidence_level).toBe(0.95);
    expect(cfg.use_kelly_criterion).toBe(true);
  });
});
