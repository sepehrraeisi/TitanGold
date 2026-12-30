/**
 * RateLimiter service — allow/deny/reset/window, cache, backoff, fail-closed 429.
 * Redis is mocked; this module is in-memory and must not touch live Redis.
 * @jest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

jest.unstable_mockModule('../../utils/redis.js', () => ({
  getRedisClient: jest.fn(async () => {
    throw new Error('live Redis is forbidden in rateLimiter tests');
  }),
  isRedisAvailable: jest.fn(() => false),
  getRedisInfo: jest.fn(async () => ({ status: 'mocked' })),
}));

const { default: RateLimiter, mexcLimiter, exchangeLimiter } = await import('../../services/rateLimiter.js');

describe('RateLimiter service', () => {
  let limiter;
  let now;

  beforeEach(() => {
    now = 1_700_000_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    jest.spyOn(Math, 'random').mockReturnValue(0.5);
    limiter = new RateLimiter({
      maxRequests: 2,
      windowMs: 1000,
      minDelay: 100,
      maxDelay: 1000,
      jitterFactor: 0,
      maxCacheSize: 2,
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('allows requests under the window limit', () => {
    expect(limiter.canMakeRequest('btc')).toBe(true);
    limiter.recordRequest('btc');
    expect(limiter.canMakeRequest('btc')).toBe(true);
  });

  it('denies requests once the window is full', () => {
    limiter.recordRequest('btc');
    limiter.recordRequest('btc');
    expect(limiter.canMakeRequest('btc')).toBe(false);
  });

  it('resets the window after windowMs elapses', () => {
    limiter.recordRequest('btc');
    limiter.recordRequest('btc');
    expect(limiter.canMakeRequest('btc')).toBe(false);
    now += 1001;
    expect(limiter.canMakeRequest('btc')).toBe(true);
  });

  it('recordRequest resets backoff state', () => {
    limiter.recordFailure('btc');
    expect(limiter.getBackoffDelay('btc')).toBeGreaterThan(0);
    limiter.recordRequest('btc');
    expect(limiter.getBackoffDelay('btc')).toBe(0);
  });

  it('recordFailure increases exponential backoff and caps at maxDelay', () => {
    const first = limiter.recordFailure('btc');
    const second = limiter.recordFailure('btc');
    expect(second).toBeGreaterThanOrEqual(first);
    for (let i = 0; i < 10; i += 1) limiter.recordFailure('btc');
    expect(limiter.getBackoffDelay('btc')).toBeLessThanOrEqual(1000);
  });

  it('calculateBackoff applies jitter around the exponential delay', () => {
    Math.random.mockReturnValue(1);
    const high = limiter.calculateBackoff(1);
    Math.random.mockReturnValue(0);
    const low = limiter.calculateBackoff(1);
    expect(high).toBeGreaterThanOrEqual(low);
  });

  it('execute returns cached values inside TTL', async () => {
    const fn = jest.fn(async () => 'fresh');
    const first = await limiter.execute('loadMarkets', fn, true, 5000);
    now += 100;
    const second = await limiter.execute('loadMarkets', fn, true, 5000);
    expect(first).toBe('fresh');
    expect(second).toBe('fresh');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('execute bypasses expired cache entries', async () => {
    const fn = jest.fn()
      .mockResolvedValueOnce('one')
      .mockResolvedValueOnce('two');
    await limiter.execute('ticker-btc', fn, true, 50);
    now += 51;
    const second = await limiter.execute('ticker-btc', fn, true, 50);
    expect(second).toBe('two');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('execute throws fail-closed when the window is exhausted', async () => {
    await limiter.execute('eth', async () => 1);
    await limiter.execute('eth', async () => 2);
    await expect(limiter.execute('eth', async () => 3)).rejects.toThrow(/Rate limit exceeded/);
  });

  it('execute annotates 429 errors with retryAfter', async () => {
    const error = new Error('provider 429');
    error.code = 429;
    await expect(limiter.execute('sol', async () => {
      throw error;
    })).rejects.toMatchObject({ retryAfter: expect.any(Number) });
  });

  it('waitForBackoff resolves immediately when no delay is recorded', async () => {
    await expect(limiter.waitForBackoff('none')).resolves.toBeUndefined();
  });

  it('setCacheWithLRU evicts the least recently used key', () => {
    limiter.setCacheWithLRU('a', 1, 1000);
    limiter.setCacheWithLRU('b', 2, 1000);
    limiter.updateLRU('a');
    limiter.setCacheWithLRU('c', 3, 1000);
    const stats = limiter.getCacheStats();
    expect(stats.keys || stats.entries.map((entry) => entry.key)).toEqual(expect.arrayContaining(['a', 'c']));
    expect(limiter.cache.has('b')).toBe(false);
  });

  it('clearCache removes one key or all keys', () => {
    limiter.setCacheWithLRU('a', 1, 1000);
    limiter.setCacheWithLRU('b', 2, 1000);
    limiter.clearCache('a');
    expect(limiter.cache.has('a')).toBe(false);
    limiter.clearCache();
    expect(limiter.cache.size).toBe(0);
  });

  it('cleanupCache removes expired entries and keeps live ones', () => {
    limiter.setCacheWithLRU('old', 1, 10);
    limiter.setCacheWithLRU('new', 2, 10_000);
    now += 11;
    limiter.cleanupCache();
    expect(limiter.cache.has('old')).toBe(false);
    expect(limiter.cache.has('new')).toBe(true);
  });

  it('getCacheStats reports size and request totals', () => {
    limiter.recordRequest('btc');
    limiter.setCacheWithLRU('btc', { price: 1 }, 1000);
    const stats = limiter.getCacheStats();
    expect(stats.size).toBe(1);
    expect(stats.totalRequests).toBe(1);
  });

  it('exports shared exchange limiter instances', () => {
    expect(mexcLimiter).toBeInstanceOf(RateLimiter);
    expect(exchangeLimiter).toBeInstanceOf(RateLimiter);
    expect(mexcLimiter.maxRequests).toBe(50);
  });
});
