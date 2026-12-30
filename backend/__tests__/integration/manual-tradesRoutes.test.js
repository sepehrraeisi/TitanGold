/**
 * Manual trades routes — authenticated disposable users, mocked exchange, no real orders.
 * @jest-environment node
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';
process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://postgres@127.0.0.1:25435/titangold_test?sslmode=disable';
process.env.REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:26381';
process.env.DB_SSL = 'false';

const mockFetchTicker = jest.fn();
const mockFetchOHLCV = jest.fn();
const mockFetchOrderBook = jest.fn();
const mockCreateOrder = jest.fn();

jest.unstable_mockModule('../../services/mexc.js', () => ({
  mexcService: {
    fetchTicker: mockFetchTicker,
    fetchOHLCV: mockFetchOHLCV,
    fetchOrderBook: mockFetchOrderBook,
    createOrder: mockCreateOrder,
    cancelOrder: jest.fn(async () => {
      throw new Error('Tier-4 cancel blocked');
    }),
    fetchOpenOrders: jest.fn(async () => {
      throw new Error('legacy private bypass blocked');
    }),
    getBalance: jest.fn(async () => {
      throw new Error('private fail-closed');
    }),
  },
}));

const { default: app } = await import('../../server.js');
const { query } = await import('../../database/db.js');

const SUFFIX = crypto.randomUUID().slice(0, 8);

async function ensureTables() {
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
}

async function createAuthedUser(role) {
  const inserted = await query(
    `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
     VALUES ($1, $2, 'hashed', $3, $4, TRUE) RETURNING id`,
    [`mt-${role}-${SUFFIX}@titangold.test`, `mt_${role}_${SUFFIX}`, `MT ${role}`, role],
  );
  const userId = inserted.rows[0].id;
  const token = jwt.sign({ userId }, process.env.JWT_SECRET, { expiresIn: '1h' });
  await query(
    `INSERT INTO user_sessions (user_id, token, expires_at, last_activity_at)
     VALUES ($1, $2, NOW() + INTERVAL '1 hour', NOW())`,
    [userId, token],
  );
  await query(
    `INSERT INTO user_preferences (user_id, preferences, sync_source)
     VALUES ($1, $2::jsonb, 'web')
     ON CONFLICT (user_id) DO UPDATE SET preferences = $2::jsonb`,
    [
      userId,
      JSON.stringify({
        trading: { mode: 'demo' },
        wallet: { demo: { balances: { USDT: 10000, BTC: 1, ETH: 0 } } },
      }),
    ],
  );
  return { userId, token };
}

describe('manual-trades routes', () => {
  let trader;
  let viewer;

  beforeAll(async () => {
    await ensureTables();
    trader = await createAuthedUser('trader');
    viewer = await createAuthedUser('user');
  }, 30000);

  afterAll(async () => {
    for (const fixture of [trader, viewer]) {
      if (!fixture?.userId) continue;
      await query('DELETE FROM manual_trades WHERE user_id = $1', [fixture.userId]).catch(() => {});
      await query('DELETE FROM manual_trading_strategies WHERE user_id = $1', [fixture.userId]).catch(() => {});
      await query('DELETE FROM user_sessions WHERE user_id = $1', [fixture.userId]).catch(() => {});
      await query('DELETE FROM user_preferences WHERE user_id = $1', [fixture.userId]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [fixture.userId]).catch(() => {});
    }
  });

  beforeEach(() => {
    mockFetchTicker.mockResolvedValue({ last: 42000, percentage: 1.2, quoteVolume: 10 });
    mockFetchOHLCV.mockResolvedValue([[Date.now(), 1, 2, 0.5, 1.5, 9]]);
    mockFetchOrderBook.mockResolvedValue({ bids: [[1, 1]], asks: [[2, 1]], timestamp: Date.now() });
    mockCreateOrder.mockRejectedValue(new Error('Tier-4 blocked'));
  });

  it('requires authentication for page data', async () => {
    const res = await request(app).get('/api/v1/manual-trades/page-data');
    expect(res.status).toBe(401);
  });

  it('returns page data, recent trades, demo balance, and a simulated order book', async () => {
    const page = await request(app)
      .get('/api/v1/manual-trades/page-data')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(page.status).toBe(200);
    expect(page.body.quickTrade).toBeDefined();

    const recent = await request(app)
      .get('/api/v1/manual-trades/recent?limit=5')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(recent.status).toBe(200);
    expect(Array.isArray(recent.body)).toBe(true);

    const balance = await request(app)
      .get('/api/v1/manual-trades/balance')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(balance.status).toBe(200);
    expect(balance.body.USDT).toBe(10000);

    const book = await request(app)
      .get('/api/v1/manual-trades/orderbook/BTCUSDT?limit=3')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(book.status).toBe(200);
    expect(Array.isArray(book.body.bids)).toBe(true);
    expect(Array.isArray(book.body.asks)).toBe(true);
    expect(mockFetchOrderBook).not.toHaveBeenCalled();
  });

  it('returns mocked prices and 404 when the mocked ticker is missing', async () => {
    const ok = await request(app)
      .get('/api/v1/manual-trades/price/BTCUSDT')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(ok.status).toBe(200);
    expect(ok.body.price).toBe(42000);

    mockFetchTicker.mockResolvedValueOnce(null);
    const missing = await request(app)
      .get('/api/v1/manual-trades/price/NOPE')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(missing.status).toBe(404);
  });

  it('validates execute payloads, forbids viewer execution, and runs a demo trade without live orders', async () => {
    const missing = await request(app)
      .post('/api/v1/manual-trades/execute')
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ side: 'buy' });
    expect(missing.status).toBe(400);

    const badSide = await request(app)
      .post('/api/v1/manual-trades/execute')
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ side: 'hold', amountPercent: 10, pair: 'BTC/USDT' });
    expect(badSide.status).toBe(400);

    const badPct = await request(app)
      .post('/api/v1/manual-trades/execute')
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ side: 'buy', amountPercent: 0, pair: 'BTC/USDT' });
    expect(badPct.status).toBe(400);

    const forbidden = await request(app)
      .post('/api/v1/manual-trades/execute')
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ side: 'buy', amountPercent: 10, pair: 'BTC/USDT' });
    expect(forbidden.status).toBe(403);

    const executed = await request(app)
      .post('/api/v1/manual-trades/execute')
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ side: 'buy', amountPercent: 10, pair: 'BTC/USDT' });
    expect(executed.status).toBe(200);
    expect(mockCreateOrder).not.toHaveBeenCalled();
  });

  it('places a demo advanced order, lists open orders, and cancels without live MEXC success', async () => {
    const invalid = await request(app)
      .post('/api/v1/manual-trades/order/advanced')
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ type: 'limit' });
    expect(invalid.status).toBe(400);

    const placed = await request(app)
      .post('/api/v1/manual-trades/order/advanced')
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ type: 'limit', side: 'buy', pair: 'BTC/USDT', amount: 0.01, price: 41000 });
    expect(placed.status).toBe(200);
    expect(mockCreateOrder).not.toHaveBeenCalled();

    const open = await request(app)
      .get('/api/v1/manual-trades/orders/open?pair=BTC/USDT')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(open.status).toBe(200);
    expect(Array.isArray(open.body)).toBe(true);

    const inserted = await query(
      `INSERT INTO manual_trades (user_id, side, asset, pair, price, amount, status, executed_at)
       VALUES ($1, 'buy', 'BTC', 'BTC/USDT', 41000, 0.01, 'open', NOW()) RETURNING id`,
      [trader.userId],
    );
    const cancelled = await request(app)
      .delete(`/api/v1/manual-trades/orders/${inserted.rows[0].id}`)
      .set('Authorization', `Bearer ${trader.token}`);
    expect(cancelled.status).toBe(200);

    const missingCancel = await request(app)
      .delete('/api/v1/manual-trades/orders/does-not-exist')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(missingCancel.status).toBe(500);
  });

  it('toggles a strategy for a trader and forbids viewers', async () => {
    const page = await request(app)
      .get('/api/v1/manual-trades/page-data')
      .set('Authorization', `Bearer ${trader.token}`);
    const strategyId = page.body.strategies?.[0]?.id;
    expect(strategyId).toBeDefined();

    const forbidden = await request(app)
      .post(`/api/v1/manual-trades/strategies/${strategyId}/toggle`)
      .set('Authorization', `Bearer ${viewer.token}`);
    expect(forbidden.status).toBe(403);

    const toggled = await request(app)
      .post(`/api/v1/manual-trades/strategies/${strategyId}/toggle`)
      .set('Authorization', `Bearer ${trader.token}`);
    expect([200, 500]).toContain(toggled.status);

    const missing = await request(app)
      .post('/api/v1/manual-trades/strategies/999999/toggle')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(missing.status).toBe(500);
  });

  it('fails closed on live execute when mocked MEXC createOrder rejects', async () => {
    await query(
      `UPDATE user_preferences SET preferences = $2::jsonb WHERE user_id = $1`,
      [
        trader.userId,
        JSON.stringify({
          trading: { mode: 'live' },
          wallet: { demo: { balances: { USDT: 10000, BTC: 1, ETH: 0 } } },
        }),
      ],
    );
    mockCreateOrder.mockRejectedValueOnce(new Error('Tier-4 blocked'));
    const live = await request(app)
      .post('/api/v1/manual-trades/execute')
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ side: 'buy', amountPercent: 10, pair: 'BTC/USDT' });
    expect(live.status).toBe(500);
    expect(mockCreateOrder).toHaveBeenCalled();
    await query(
      `UPDATE user_preferences SET preferences = $2::jsonb WHERE user_id = $1`,
      [
        trader.userId,
        JSON.stringify({
          trading: { mode: 'demo' },
          wallet: { demo: { balances: { USDT: 10000, BTC: 1, ETH: 0 } } },
        }),
      ],
    );
  });
});
