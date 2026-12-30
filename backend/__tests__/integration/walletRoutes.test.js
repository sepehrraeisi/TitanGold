/**
 * Wallet routes — authenticated disposable users, mocked exchange, no real orders.
 * @jest-environment node
 */
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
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

const mockGetBalance = jest.fn(async () => {
  const err = new Error('MEXC private initialization fail-closed');
  err.code = 'MEXC_PRIVATE_FAIL_CLOSED';
  throw err;
});

jest.unstable_mockModule('../../services/mexc.js', () => ({
  mexcService: {
    getBalance: mockGetBalance,
    fetchTicker: jest.fn(async () => null),
    fetchOHLCV: jest.fn(async () => []),
    createOrder: jest.fn(async () => {
      throw new Error('Tier-4 blocked');
    }),
  },
}));

const { default: app } = await import('../../server.js');
const { query } = await import('../../database/db.js');

const SUFFIX = crypto.randomUUID().slice(0, 8);

async function createAuthedUser(role) {
  const inserted = await query(
    `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
     VALUES ($1, $2, 'hashed', $3, $4, TRUE) RETURNING id`,
    [`wallet-${role}-${SUFFIX}@titangold.test`, `wallet_${role}_${SUFFIX}`, `Wallet ${role}`, role],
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
    [userId, JSON.stringify({ trading: { mode: 'demo' }, wallet: { demo: { balances: { USDT: 10000, BTC: 0, ETH: 0 } } } })],
  );
  return { userId, token };
}

describe('wallet routes', () => {
  let trader;
  let liveUser;

  beforeAll(async () => {
    trader = await createAuthedUser('trader');
    liveUser = await createAuthedUser('user');
    await query(
      `UPDATE user_preferences SET preferences = $2::jsonb WHERE user_id = $1`,
      [liveUser.userId, JSON.stringify({ trading: { mode: 'live' } })],
    );
  }, 30000);

  afterAll(async () => {
    for (const fixture of [trader, liveUser]) {
      if (!fixture?.userId) continue;
      await query('DELETE FROM user_sessions WHERE user_id = $1', [fixture.userId]).catch(() => {});
      await query('DELETE FROM user_preferences WHERE user_id = $1', [fixture.userId]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [fixture.userId]).catch(() => {});
    }
  });

  it('rejects unauthenticated wallet reads', async () => {
    const res = await request(app).get('/api/v1/wallet');
    expect(res.status).toBe(401);
  });

  it('returns demo balances for an authenticated user', async () => {
    const res = await request(app).get('/api/v1/wallet').set('Authorization', `Bearer ${trader.token}`);
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('demo');
    expect(res.body.balances.USDT).toBe(10000);
  });

  it('fails closed to empty live balances when mocked MEXC private init is blocked', async () => {
    const res = await request(app).get('/api/v1/wallet').set('Authorization', `Bearer ${liveUser.token}`);
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('live');
    expect(res.body.balances).toEqual({ USDT: 0, BTC: 0, ETH: 0 });
    expect(mockGetBalance).toHaveBeenCalled();
  });

  it('resets and funds the demo wallet, and rejects live-mode mutations plus invalid input', async () => {
    const reset = await request(app)
      .post('/api/v1/wallet/reset')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(reset.status).toBe(200);
    expect(reset.body.balances.USDT).toBe(10000);

    const funded = await request(app)
      .post('/api/v1/wallet/add-funds')
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ asset: 'USDT', amount: 25 });
    expect(funded.status).toBe(200);
    expect(funded.body.balances.USDT).toBe(10025);

    const invalid = await request(app)
      .post('/api/v1/wallet/add-funds')
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ asset: 'USDT', amount: 0 });
    expect(invalid.status).toBe(400);

    const liveReset = await request(app)
      .post('/api/v1/wallet/reset')
      .set('Authorization', `Bearer ${liveUser.token}`);
    expect(liveReset.status).toBe(400);

    const liveFunds = await request(app)
      .post('/api/v1/wallet/add-funds')
      .set('Authorization', `Bearer ${liveUser.token}`)
      .send({ asset: 'USDT', amount: 10 });
    expect(liveFunds.status).toBe(400);
  });

  it('returns wallet data, refreshes a connector, and validates security/preferences writes', async () => {
    const data = await request(app).get('/api/v1/wallet/data').set('Authorization', `Bearer ${trader.token}`);
    expect(data.status).toBe(200);
    expect(data.body.stats).toBeDefined();

    const refresh = await request(app)
      .post('/api/v1/wallet/refresh-connector/demo-1')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(refresh.status).toBe(200);
    expect(refresh.body.success).toBe(true);

    const badToggle = await request(app)
      .put('/api/v1/wallet/security-controls/ctrl-1')
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ enabled: 'yes' });
    expect(badToggle.status).toBe(400);

    const toggle = await request(app)
      .put('/api/v1/wallet/security-controls/ctrl-1')
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ enabled: true });
    expect(toggle.status).toBe(200);

    const badPrefs = await request(app)
      .put('/api/v1/wallet/preferences')
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ preferences: 'nope' });
    expect(badPrefs.status).toBe(400);

    const prefs = await request(app)
      .put('/api/v1/wallet/preferences')
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ preferences: { hideZero: true } });
    expect(prefs.status).toBe(200);
  });
});
