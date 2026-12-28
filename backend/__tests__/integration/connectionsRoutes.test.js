/**
 * Connections routes — authn/authz, fail-closed private init, no live MEXC.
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
process.env.MASTER_KEY =
  process.env.MASTER_KEY || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
delete process.env.CONNECTIONS_PRIVATE_VERIFY_LIVE;
delete process.env.CONNECTIONS_CAPABILITY_VERIFY_LIVE;

jest.unstable_mockModule('../../services/connections/mexc/mexcE2ESafeTransport.js', () => ({
  MEXC_E2E_TRANSPORT_CLIENT: { kind: 'global_fetch' },
  MEXC_E2E_ALLOWED_HOSTS: ['api.mexc.com', 'contract.mexc.com'],
  MEXC_E2E_DEFAULT_TIMEOUT_MS: 8000,
  MEXC_E2E_MAX_RESPONSE_BYTES: 256 * 1024,
  MexcE2ETransportError: class MexcE2ETransportError extends Error {
    constructor(code, message, extra = {}) {
      super(message);
      this.code = code;
      this.extra = extra;
    }
  },
  buildSafeHttpResponseMeta: () => ({}),
  buildE2EHttpsUrl: (host, pathname, query = '') =>
    `https://${String(host).replace(/^https?:\/\//, '')}${pathname}${query ? `?${query}` : ''}`,
  mexcE2ESafeFetch: jest.fn(async () => ({
    ok: true,
    status: 200,
    bodyText: JSON.stringify({
      symbols: [
        {
          symbol: 'BTCUSDT',
          status: 'ENABLED',
          isSpotTradingAllowed: true,
          isApiTradingAllowed: true,
          permissions: ['SPOT'],
        },
      ],
    }),
    latencyMs: 1,
    headers: { 'content-type': 'application/json' },
  })),
  mexcE2ESafeFetchWalletStream: jest.fn(async () => {
    throw new Error('wallet stream blocked in tests');
  }),
}));

const { default: app } = await import('../../server.js');
const { query } = await import('../../database/db.js');

const SUFFIX = crypto.randomUUID().slice(0, 8);

async function createAuthedUser(role, label = role) {
  const inserted = await query(
    `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
     VALUES ($1, $2, 'hashed', $3, $4, TRUE) RETURNING id`,
    [`conn-${label}-${SUFFIX}@titangold.test`, `conn_${label}_${SUFFIX}`, `Conn ${label}`, role],
  );
  const userId = inserted.rows[0].id;
  const token = jwt.sign({ userId }, process.env.JWT_SECRET, { expiresIn: '1h' });
  await query(
    `INSERT INTO user_sessions (user_id, token, expires_at, last_activity_at)
     VALUES ($1, $2, NOW() + INTERVAL '1 hour', NOW())`,
    [userId, token],
  );
  return { userId, token };
}

describe('connections routes', () => {
  let trader;
  let viewer;
  let capsTrader;

  beforeAll(async () => {
    trader = await createAuthedUser('trader');
    viewer = await createAuthedUser('user');
    capsTrader = await createAuthedUser('trader', 'caps');
  }, 30000);

  afterAll(async () => {
    for (const fixture of [trader, viewer, capsTrader]) {
      if (!fixture?.userId) continue;
      await query('DELETE FROM exchange_connections WHERE user_id = $1', [fixture.userId]).catch(() => {});
      await query('DELETE FROM user_sessions WHERE user_id = $1', [fixture.userId]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [fixture.userId]).catch(() => {});
    }
  });

  it('rejects unauthenticated connection reads', async () => {
    expect((await request(app).get('/api/v1/connections')).status).toBe(401);
    expect((await request(app).get('/api/v1/connections/mexc')).status).toBe(401);
  });

  it('lists connections and returns an unconfigured MEXC DTO without secrets', async () => {
    const list = await request(app)
      .get('/api/v1/connections')
      .set('Authorization', `Bearer ${viewer.token}`);
    expect(list.status).toBe(200);
    expect(Array.isArray(list.body.connections)).toBe(true);

    const mexc = await request(app)
      .get('/api/v1/connections/mexc')
      .set('Authorization', `Bearer ${viewer.token}`);
    expect(mexc.status).toBe(200);
    expect(mexc.body.configured).toBe(false);
    expect(mexc.body.apiSecret).toBe('');
    expect(mexc.body.isConnected).toBe(false);
  });

  it('forbids viewers from managing connections and lets traders save encrypted keys', async () => {
    const forbidden = await request(app)
      .post('/api/v1/connections/mexc')
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ apiKey: 'FAKEKEY_mexc_do_not_use', apiSecret: 'FAKESECRET_mexc_do_not_use_0123456789abcdef' });
    expect(forbidden.status).toBe(403);

    const saved = await request(app)
      .post('/api/v1/connections/mexc')
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ apiKey: 'FAKEKEY_mexc_do_not_use', apiSecret: 'FAKESECRET_mexc_do_not_use_0123456789abcdef' });
    expect(saved.status).toBe(200);
    expect(saved.body.isConnected).toBe(false);
    expect(JSON.stringify(saved.body)).not.toMatch(/FAKESECRET_mexc_do_not_use/);

    const fetched = await request(app)
      .get('/api/v1/connections/mexc')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(fetched.status).toBe(200);
    expect(fetched.body.apiSecret).toBe('');
    expect(fetched.body.configured).toBe(true);
  });

  it('fails closed on private verify when live verification is disabled', async () => {
    const blocked = await request(app)
      .post('/api/v1/connections/mexc/verify-private')
      .set('Authorization', `Bearer ${trader.token}`)
      .send({});
    expect(blocked.status).toBeGreaterThanOrEqual(200);
    expect(JSON.stringify(blocked.body)).toMatch(/NOT_LIVE|not enabled|pending|untested|PRIVATE/i);

    const creds = await request(app)
      .post('/api/v1/connections/mexc/verify-private')
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ apiKey: 'x', apiSecret: 'y' });
    expect(creds.status).toBe(400);
  });

  it('exposes capability/consumer/history reads and blocks write verification scopes', async () => {
    const caps = await request(app)
      .get('/api/v1/connections/mexc/capabilities')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(caps.status).toBe(200);
    expect(caps.body.runtime.realSideEffectsAllowed).toBe(false);
    expect(caps.body.privateAuthentication.isConnected).toBe(false);

    const consumers = await request(app)
      .get('/api/v1/connections/mexc/consumers')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(consumers.status).toBe(200);

    const history = await request(app)
      .get('/api/v1/connections/mexc/verification-history')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(history.status).toBe(200);
    expect(Array.isArray(history.body.items)).toBe(true);

    const saved = await request(app)
      .post('/api/v1/connections/mexc')
      .set('Authorization', `Bearer ${capsTrader.token}`)
      .send({ apiKey: 'FAKEKEY_mexc_do_not_use', apiSecret: 'FAKESECRET_mexc_do_not_use_0123456789abcdef' });
    expect(saved.status).toBe(200);

    const writes = await request(app)
      .post('/api/v1/connections/mexc/verify-capabilities')
      .set('Authorization', `Bearer ${capsTrader.token}`)
      .send({ includeTestOrder: true });
    expect(writes.status).toBe(400);

    const creds = await request(app)
      .post('/api/v1/connections/mexc/verify-capabilities')
      .set('Authorization', `Bearer ${capsTrader.token}`)
      .send({ apiSecret: 'nope' });
    expect(creds.status).toBe(400);

    const publicVerify = await request(app)
      .post('/api/v1/connections/mexc/verify-capabilities')
      .set('Authorization', `Bearer ${capsTrader.token}`)
      .send({ scope: 'public' });
    expect(publicVerify.status).toBe(200);
    expect(publicVerify.body.realProviderRequestOccurred).toBe(false);

    const privateBlocked = await request(app)
      .post('/api/v1/connections/mexc/verify-capabilities')
      .set('Authorization', `Bearer ${capsTrader.token}`)
      .send({ scope: 'private_read' });
    expect(privateBlocked.status).toBe(200);
    expect(privateBlocked.body.code).toBe('CONNECTION_CAPABILITY_VERIFY_NOT_LIVE');
    expect(privateBlocked.body.realProviderRequestOccurred).toBe(false);
  });

  it('always denies tier-4 operations and records local-copy removal without secrets', async () => {
    const blocked = await request(app)
      .post('/api/v1/connections/mexc/tier4/withdraw')
      .set('Authorization', `Bearer ${viewer.token}`);
    expect(blocked.status).toBe(403);
    expect(blocked.body.allowed).toBe(false);
    expect(blocked.body.realSideEffectsAllowed).toBe(false);

    const audit = await request(app)
      .post('/api/v1/connections/security/local-copy-removed')
      .set('Authorization', `Bearer ${trader.token}`)
      .send({ keysRemoved: ['mexc_api_key'] });
    expect(audit.status).toBe(200);
    expect(audit.body.success).toBe(true);
  });

  it('records an untested probe and deletes the trader connection', async () => {
    const probe = await request(app)
      .post('/api/v1/connections/mexc/test')
      .set('Authorization', `Bearer ${trader.token}`)
      .send({});
    expect(probe.status).toBe(200);

    const deleted = await request(app)
      .delete('/api/v1/connections/mexc')
      .set('Authorization', `Bearer ${trader.token}`);
    expect(deleted.status).toBe(200);
  });

  it('fails closed when verifying capabilities for an unconfigured private scope', async () => {
    const missing = await request(app)
      .post('/api/v1/connections/mexc/verify-capabilities')
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ scope: 'private_read' });
    expect([403, 404]).toContain(missing.status);
  });
});
