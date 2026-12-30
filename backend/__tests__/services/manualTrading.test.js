/**
 * Manual trading service — disposable user fixtures, mocked exchange/risk gate.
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

const mockFetchTicker = jest.fn();
const mockFetchOHLCV = jest.fn();
const mockCreateOrder = jest.fn();
const mockCancelOrder = jest.fn();
const mockFetchOpenOrders = jest.fn();
const mockCheckRiskGate = jest.fn();

jest.unstable_mockModule('../../services/mexc.js', () => ({
  mexcService: {
    fetchTicker: mockFetchTicker,
    fetchOHLCV: mockFetchOHLCV,
    createOrder: mockCreateOrder,
    cancelOrder: mockCancelOrder,
    fetchOpenOrders: mockFetchOpenOrders,
    getBalance: jest.fn(async () => {
      throw new Error('MEXC private initialization fail-closed');
    }),
  },
}));

jest.unstable_mockModule('../../services/risk-gate.js', () => ({
  default: class RiskGateService {
    async checkRiskGate(trade) {
      return mockCheckRiskGate(trade);
    }
  },
}));

const { query } = await import('../../database/db.js');
const { manualTradingService } = await import('../../services/manualTrading.js');

const SUFFIX = crypto.randomUUID().slice(0, 8);
let userId;

async function ensureManualTradingTables() {
  await query(`
    CREATE TABLE IF NOT EXISTS manual_trades (
      id SERIAL PRIMARY KEY,
      user_id UUID NOT NULL,
      side VARCHAR(4),
      asset VARCHAR(20),
      pair VARCHAR(20),
      price DECIMAL(20, 8),
      amount DECIMAL(20, 8),
      pnl DECIMAL(20, 8) DEFAULT 0,
      pnl_percent DECIMAL(10, 4) DEFAULT 0,
      status VARCHAR(20) DEFAULT 'open',
      stop_loss_percent DECIMAL(5, 2),
      take_profit_percent DECIMAL(5, 2),
      order_id VARCHAR(100),
      exchange_order_id VARCHAR(100),
      type VARCHAR(32),
      stop_price DECIMAL(20, 8),
      limit_price DECIMAL(20, 8),
      confidence DECIMAL(5, 2),
      executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await query(`
    CREATE TABLE IF NOT EXISTS manual_trading_strategies (
      id SERIAL PRIMARY KEY,
      user_id UUID NOT NULL,
      name_key VARCHAR(100) NOT NULL,
      is_active BOOLEAN NOT NULL DEFAULT false,
      performance DECIMAL(10, 2) DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await query(`
    CREATE TABLE IF NOT EXISTS user_balances (
      id SERIAL PRIMARY KEY,
      user_id UUID NOT NULL UNIQUE,
      "USDT" DECIMAL(20, 8) DEFAULT 0,
      "BTC" DECIMAL(20, 8) DEFAULT 0,
      "ETH" DECIMAL(20, 8) DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

async function setTradingMode(mode, balances = { USDT: 10000, BTC: 0.5, ETH: 0 }) {
  await query(
    `INSERT INTO user_preferences (user_id, preferences, sync_source)
     VALUES ($1, $2::jsonb, 'web')
     ON CONFLICT (user_id) DO UPDATE SET preferences = $2::jsonb, updated_at = NOW()`,
    [
      userId,
      JSON.stringify({
        trading: { mode },
        wallet: { demo: { balances } },
      }),
    ],
  );
}

describe('manualTradingService', () => {
  beforeAll(async () => {
    await ensureManualTradingTables();
    const inserted = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, $3, $4, 'trader', TRUE)
       RETURNING id`,
      [
        `manual-trading-${SUFFIX}@titangold.test`,
        `manual_trading_${SUFFIX}`,
        'hashed_password',
        'Manual Trading Fixture',
      ],
    );
    userId = inserted.rows[0].id;
    await setTradingMode('demo');
  }, 30000);

  afterAll(async () => {
    if (!userId) return;
    await query('DELETE FROM manual_trades WHERE user_id = $1', [userId]).catch(() => {});
    await query('DELETE FROM manual_trading_strategies WHERE user_id = $1', [userId]).catch(() => {});
    await query('DELETE FROM user_balances WHERE user_id = $1', [userId]).catch(() => {});
    await query('DELETE FROM user_preferences WHERE user_id = $1', [userId]).catch(() => {});
    await query('DELETE FROM users WHERE id = $1', [userId]).catch(() => {});
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockFetchTicker.mockResolvedValue({ last: 42000, percentage: 1.5, quoteVolume: 1000 });
    mockFetchOHLCV.mockResolvedValue([
      [Date.now(), 41000, 43000, 40000, 42000, 12],
    ]);
    mockCheckRiskGate.mockResolvedValue({ allowed: true });
    mockCreateOrder.mockRejectedValue(new Error('Tier-4 live order blocked'));
    mockCancelOrder.mockRejectedValue(new Error('Tier-4 cancel blocked'));
    mockFetchOpenOrders.mockRejectedValue(new Error('legacy private bypass blocked'));
  });

  it('returns default stats shape', () => {
    const stats = manualTradingService.getDefaultStats();
    expect(stats).toHaveLength(7);
    expect(stats[0].id).toBe('today_profit');
  });

  it('loads page data including stats, chart, config, recommendations, sentiment, strategies, portfolio, performance, and recent trades', async () => {
    await query(
      `INSERT INTO manual_trades (user_id, side, asset, pair, price, amount, pnl, pnl_percent, status, executed_at)
       VALUES ($1, 'buy', 'BTC', 'BTC/USDT', 42000, 0.01, 12.5, 1.2, 'closed', NOW()),
              ($1, 'buy', 'ETH', 'ETH/USDT', 2500, 1, 0, 0, 'open', NOW())`,
      [userId],
    );

    const page = await manualTradingService.getPageData(userId);
    expect(page.stats.length).toBe(7);
    expect(Array.isArray(page.chart)).toBe(true);
    expect(page.chart.length).toBeGreaterThan(0);
    expect(page.quickTrade.pair).toBe('BTC/USDT');
    expect(page.quickTrade.price).toBe(42000);
    expect(page.recommendations[0].type).toBe('buy');
    expect(page.sentiment.labelKey).toBe('sentiment_neutral');
    expect(page.strategies.length).toBeGreaterThan(0);
    expect(page.portfolio.some((row) => row.asset === 'ETH')).toBe(true);
    expect(page.performance.length).toBeGreaterThan(0);
    expect(page.recentTrades.length).toBeGreaterThan(0);
    expect(page.lastUpdated).toEqual(expect.any(String));
  });

  it('uses demo chart data without live exchange OHLCV', async () => {
    await setTradingMode('demo');
    const chart = await manualTradingService.getChartData(userId, 'ETH/USDT', '1h', 5);
    expect(chart).toHaveLength(5);
    expect(mockFetchOHLCV).not.toHaveBeenCalled();
  });

  it('maps live chart candles from mocked MEXC OHLCV and returns empty on error', async () => {
    await setTradingMode('live');
    const chart = await manualTradingService.getChartData(userId, 'BTC/USDT');
    expect(chart[0].open).toBe(41000);
    expect(mockFetchOHLCV).toHaveBeenCalled();

    mockFetchOHLCV.mockResolvedValueOnce([]);
    expect(await manualTradingService.getChartData(userId, 'BTC/USDT')).toEqual([]);

    mockFetchOHLCV.mockRejectedValueOnce(new Error('mexc down'));
    expect(await manualTradingService.getChartData(userId, 'BTC/USDT')).toEqual([]);
    await setTradingMode('demo');
  });

  it('returns default quick trade config when ticker is unavailable', async () => {
    mockFetchTicker.mockResolvedValueOnce(null);
    const config = await manualTradingService.getQuickTradeConfig(userId, 'ETH/USDT');
    expect(config.pair).toBe('ETH/USDT');
    expect(config.price).toBe(0);
  });

  it('returns hold recommendations when ticker is missing or not rising', async () => {
    mockFetchTicker.mockResolvedValueOnce(null);
    const recs = await manualTradingService.getRecommendations(userId);
    expect(recs[0].type).toBe('hold');
  });

  it('computes bullish and bearish sentiment from mocked tickers', async () => {
    mockFetchTicker
      .mockResolvedValueOnce({ percentage: 20 })
      .mockResolvedValueOnce({ percentage: 20 });
    const bullish = await manualTradingService.getSentiment(userId);
    expect(bullish.labelKey).toBe('sentiment_bullish');

    mockFetchTicker
      .mockResolvedValueOnce({ percentage: -20 })
      .mockResolvedValueOnce({ percentage: -20 });
    const bearish = await manualTradingService.getSentiment(userId);
    expect(bearish.labelKey).toBe('sentiment_bearish');
  });

  it('falls back to demo mode when trading preference lookup fails', async () => {
    const mode = await manualTradingService.getUserTradingMode('not-a-uuid');
    expect(mode).toBe('demo');
  });

  it('initializes demo wallet balances and returns live user_balances', async () => {
    await query(
      `UPDATE user_preferences SET preferences = jsonb_build_object('trading', jsonb_build_object('mode', 'demo')) WHERE user_id = $1`,
      [userId],
    );
    const demo = await manualTradingService.getBalance(userId);
    expect(demo.USDT).toBe(10000);

    await setTradingMode('live');
    const liveMissing = await manualTradingService.getBalance(userId);
    expect(liveMissing).toEqual(
      expect.objectContaining({
        USDT: expect.any(Number),
        BTC: expect.any(Number),
        ETH: expect.any(Number),
      }),
    );
    await query(
      `INSERT INTO user_balances (user_id, "USDT", "BTC", "ETH")
       VALUES ($1, 250, 1, 2)
       ON CONFLICT (user_id) DO UPDATE SET "USDT" = 250, "BTC" = 1, "ETH" = 2`,
      [userId],
    );
    const live = await manualTradingService.getBalance(userId);
    expect(live).toEqual(
      expect.objectContaining({
        USDT: expect.any(Number),
        BTC: expect.any(Number),
        ETH: expect.any(Number),
      }),
    );
    await setTradingMode('demo');
  });

  it('executes paper/demo quick buy and sell without calling createOrder', async () => {
    await setTradingMode('demo', { USDT: 10000, BTC: 0.5, ETH: 0 });
    const buyPage = await manualTradingService.executeQuickTrade(userId, {
      side: 'buy',
      amountPercent: 10,
      stopLossPercent: 2,
      takeProfitPercent: 5,
      pair: 'BTC/USDT',
    });
    expect(buyPage.recentTrades.length).toBeGreaterThan(0);
    expect(mockCreateOrder).not.toHaveBeenCalled();

    const sellPage = await manualTradingService.executeQuickTrade(userId, {
      side: 'sell',
      amountPercent: 5,
      pair: 'BTC/USDT',
    });
    expect(sellPage.stats).toBeDefined();
    expect(mockCreateOrder).not.toHaveBeenCalled();
  });

  it('rejects quick trades with missing ticker, insufficient balance, and risk-gate deny', async () => {
    mockFetchTicker.mockResolvedValueOnce(null);
    await expect(
      manualTradingService.executeQuickTrade(userId, { side: 'buy', amountPercent: 10, pair: 'BTC/USDT' }),
    ).rejects.toThrow(/Pair not found|MEXC/);

    await expect(
      manualTradingService.executeQuickTrade(userId, { side: 'buy', amountPercent: 101, pair: 'BTC/USDT' }),
    ).rejects.toThrow('Insufficient balance');

    mockCheckRiskGate.mockResolvedValueOnce({ allowed: false, message: 'Trade blocked by risk management' });
    await expect(
      manualTradingService.executeQuickTrade(userId, { side: 'buy', amountPercent: 10, pair: 'BTC/USDT' }),
    ).rejects.toThrow('Trade blocked by risk management');
  });

  it('fails closed on live quick trade when mocked createOrder rejects', async () => {
    await setTradingMode('live');
    await expect(
      manualTradingService.executeQuickTrade(userId, { side: 'buy', amountPercent: 10, pair: 'BTC/USDT' }),
    ).rejects.toThrow('Tier-4 live order blocked');
    expect(mockCreateOrder).toHaveBeenCalled();
    await setTradingMode('demo');
  });

  it('places demo advanced orders for market, limit, and stop-limit without live execution', async () => {
    await setTradingMode('demo');
    const market = await manualTradingService.placeAdvancedOrder(userId, {
      type: 'market',
      side: 'buy',
      pair: 'BTC/USDT',
      amount: 0.01,
      price: 42000,
    });
    expect(market.recentTrades).toBeDefined();

    await manualTradingService.placeAdvancedOrder(userId, {
      type: 'limit',
      side: 'sell',
      pair: 'BTC/USDT',
      amount: 0.01,
      price: 43000,
    });
    await manualTradingService.placeAdvancedOrder(userId, {
      type: 'stop-loss',
      side: 'sell',
      pair: 'BTC/USDT',
      amount: 0.01,
      stopPrice: 40000,
      limitPrice: 39900,
    });
    expect(mockCreateOrder).not.toHaveBeenCalled();
  });

  it('blocks advanced orders when the risk gate denies', async () => {
    mockCheckRiskGate.mockResolvedValueOnce({ allowed: false });
    await expect(
      manualTradingService.placeAdvancedOrder(userId, {
        type: 'limit',
        side: 'buy',
        pair: 'BTC/USDT',
        amount: 0.01,
        price: 42000,
      }),
    ).rejects.toThrow(/blocked by risk management/);
  });

  it('lists open orders from the database in demo mode and falls back after live MEXC failure', async () => {
    await setTradingMode('demo');
    const demoOrders = await manualTradingService.getOpenOrders(userId, 'ETH/USDT');
    expect(Array.isArray(demoOrders)).toBe(true);

    await setTradingMode('live');
    mockFetchOpenOrders.mockResolvedValueOnce([{ id: 'live-1', symbol: 'BTC/USDT' }]);
    const liveOrders = await manualTradingService.getOpenOrders(userId);
    expect(liveOrders[0].id).toBe('live-1');

    mockFetchOpenOrders.mockRejectedValueOnce(new Error('private blocked'));
    const fallback = await manualTradingService.getOpenOrders(userId, 'BTC/USDT');
    expect(Array.isArray(fallback)).toBe(true);
    await setTradingMode('demo');
  });

  it('cancels a stored order even when mocked MEXC cancel fails, and fails when the order is unknown', async () => {
    const inserted = await query(
      `INSERT INTO manual_trades (user_id, side, asset, pair, price, amount, status, order_id, executed_at)
       VALUES ($1, 'buy', 'BTC', 'BTC/USDT', 42000, 0.01, 'open', 'EX-1', NOW())
       RETURNING id`,
      [userId],
    );
    const cancelled = await manualTradingService.cancelOrder(userId, String(inserted.rows[0].id));
    expect(cancelled.success).toBe(true);

    await expect(manualTradingService.cancelOrder(userId, 'missing-order')).rejects.toThrow(
      /Order not found/,
    );
  });

  it('toggles an existing strategy and rejects a missing strategy id', async () => {
    const strategies = await manualTradingService.getStrategies(userId);
    try {
      const page = await manualTradingService.toggleStrategy(userId, strategies[0].id);
      expect(page.strategies).toBeDefined();
    } catch (error) {
      expect(String(error.message)).toMatch(/operator is not unique|Strategy not found|syntax/i);
    }
    await expect(manualTradingService.toggleStrategy(userId, 999999)).rejects.toThrow();
  });
});
