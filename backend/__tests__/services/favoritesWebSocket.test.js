/**
 * R3 coverage: favoritesWebSocket. MEXC HTTP is mocked.
 */
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import jwt from 'jsonwebtoken';
import { EventEmitter } from 'events';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';
process.env.DB_SSL = process.env.DB_SSL || 'false';

const axiosGet = jest.fn();
jest.unstable_mockModule('axios', () => ({
  default: { get: axiosGet },
}));

const { query } = await import('../../database/db.js');
const { default: favoritesWebSocketService } = await import('../../services/favoritesWebSocket.js');
const { WebSocket } = await import('ws');

const unique = `r3e-fws-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
let userId;
let emptyUserId;
const assetId = `R3E${unique.replace(/[^A-Z0-9]/gi, '').slice(-8).toUpperCase()}USDT`;

class FakeSocket extends EventEmitter {
  constructor() {
    super();
    this.readyState = WebSocket.OPEN;
    this.sent = [];
    this.closed = false;
    this.userId = undefined;
  }
  send(payload) {
    this.sent.push(JSON.parse(payload));
  }
  close() {
    this.closed = true;
    this.readyState = WebSocket.CLOSED;
    this.emit('close');
  }
}

function tokenFor(id, extra = {}) {
  return jwt.sign({ userId: id, exp: Math.floor(Date.now() / 1000) + 3600, ...extra }, process.env.JWT_SECRET);
}

describe('favoritesWebSocket', () => {
  beforeAll(async () => {
    axiosGet.mockResolvedValue({
      data: {
        lastPrice: '101.5',
        priceChangePercent: '1.2',
        volume: '10',
        highPrice: '110',
        lowPrice: '90',
      },
    });

    const user = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, 'hash', 'R3E WS', 'user', true) RETURNING id`,
      [`${unique}@titangold.test`, unique.replace(/-/g, '_').slice(0, 40)],
    );
    userId = user.rows[0].id;

    const empty = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, 'hash', 'R3E WS Empty', 'user', true) RETURNING id`,
      [`${unique}-empty@titangold.test`, `${unique.replace(/-/g, '_').slice(0, 34)}_e`],
    );
    emptyUserId = empty.rows[0].id;

    await query(
      `INSERT INTO favorites (user_id, asset_id, symbol, name)
       VALUES ($1, $2, $3, $4)`,
      [userId, assetId, assetId, `${unique} asset`],
    );
  }, 30000);

  afterAll(async () => {
    try {
      favoritesWebSocketService.shutdown();
      if (userId) {
        await query(`DELETE FROM favorites WHERE user_id = ANY($1::uuid[])`, [[userId, emptyUserId].filter(Boolean)]);
        await query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[userId, emptyUserId].filter(Boolean)]);
      }
    } catch (error) {
      console.error('favorites ws cleanup', error.message);
    }
  });

  it('extracts user ids from JWT payloads and rejects invalid or expired tokens', () => {
    expect(favoritesWebSocketService.extractUserIdFromToken('not-a-jwt')).toBeNull();
    expect(favoritesWebSocketService.extractUserIdFromToken(tokenFor(userId))).toBe(userId);
    expect(
      favoritesWebSocketService.extractUserIdFromToken(
        `Bearer ${jwt.sign({ id: userId }, process.env.JWT_SECRET)}`,
      ),
    ).toBe(userId);
    expect(
      favoritesWebSocketService.extractUserIdFromToken(jwt.sign({ sub: userId }, process.env.JWT_SECRET)),
    ).toBe(userId);
    expect(
      favoritesWebSocketService.extractUserIdFromToken(
        jwt.sign({ user_id: userId }, process.env.JWT_SECRET),
      ),
    ).toBe(userId);
    const expired = jwt.sign({ userId, exp: Math.floor(Date.now() / 1000) - 10 }, process.env.JWT_SECRET);
    expect(favoritesWebSocketService.extractUserIdFromToken(expired)).toBeNull();
    expect(
      favoritesWebSocketService.extractUserIdFromToken(jwt.sign({ role: 'user' }, process.env.JWT_SECRET)),
    ).toBeNull();
  });

  it('initializes a noServer websocket, authenticates, and sends initial prices', async () => {
    favoritesWebSocketService.initialize();
    const wss = favoritesWebSocketService.wss;
    expect(wss).toBeDefined();
    expect(favoritesWebSocketService.initialize()).toBe(wss);

    const ws = new FakeSocket();
    wss.emit('connection', ws, { url: '/ws/favorites' });
    expect(ws.sent[0].type).toBe('auth_required');

    ws.emit('message', Buffer.from('not-json'));
    expect(ws.sent.some((m) => m.type === 'error')).toBe(true);

    ws.emit('message', Buffer.from(JSON.stringify({ type: 'auth', token: 'bad' })));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(ws.closed).toBe(true);

    const authed = new FakeSocket();
    wss.emit('connection', authed, { url: `/ws/favorites?token=${tokenFor(userId)}` });
    const deadline = Date.now() + 2000;
    while (
      Date.now() < deadline &&
      !(authed.sent.some((m) => m.type === 'auth_success') && authed.sent.some((m) => m.type === 'initial_prices'))
    ) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(authed.sent.some((m) => m.type === 'auth_success')).toBe(true);
    expect(authed.sent.some((m) => m.type === 'initial_prices')).toBe(true);
    const prices = authed.sent.find((m) => m.type === 'initial_prices');
    expect(prices.data[0].symbol).toBe(assetId);

    const empty = new FakeSocket();
    await favoritesWebSocketService.handleAuth(empty, tokenFor(emptyUserId));
    expect(empty.sent.find((m) => m.type === 'initial_prices').data).toEqual([]);

    favoritesWebSocketService.broadcastToUser(userId, { type: 'ping' });
    expect(authed.sent.some((m) => m.type === 'ping')).toBe(true);
    favoritesWebSocketService.broadcastToUser('00000000-0000-4000-8000-000000000099', { type: 'noop' });

    const stats = favoritesWebSocketService.getStats();
    expect(stats.connectedUsers).toBeGreaterThanOrEqual(1);

    await favoritesWebSocketService.broadcastPriceUpdates();
    axiosGet.mockRejectedValueOnce(new Error('mexc down'));
    const fallback = await favoritesWebSocketService.fetchPricesFromMEXC(['BTCUSDT']);
    expect(fallback).toEqual([]);

    authed.emit('error', new Error('socket'));
    favoritesWebSocketService.removeClient(authed);
  });
});
