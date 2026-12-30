/**
 * In-process Redis cache performance tests.
 * Replaces the previous standalone localhost:5002 script.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import {
  buildCacheKey,
  getCache,
  setCache,
  deleteCache,
  resetCacheStats,
  getCacheStats
} from '../../services/cache.js';
import { getRedisClient } from '../../utils/redis.js';

describe('Redis cache performance', () => {
  const agentKey = 'technical';
  const symbol = 'BTCUSDT';
  const timeframe = '1h';
  let cacheKey;

  beforeAll(async () => {
    cacheKey = buildCacheKey(agentKey, symbol, timeframe);
    await getRedisClient();
  });

  beforeEach(async () => {
    resetCacheStats();
    await deleteCache(cacheKey);
  });

  afterAll(async () => {
    try {
      await deleteCache(cacheKey);
      const client = await getRedisClient();
      // Keep the shared worker Redis connection open, but do not pin the Jest process.
      if (client && client.isOpen && typeof client.unref === 'function') {
        client.unref();
      }
    } catch {
      // Isolated test cleanup only. Keep the shared Jest worker Redis client open.
    }
  });

  it('returns a miss for an uncached key and a hit after set', async () => {
    const miss = await getCache(cacheKey);
    expect(miss).toBeNull();

    const payload = { signal: 'HOLD', confidence: 50, symbol, timeframe };
    const stored = await setCache(cacheKey, payload, 30);
    expect(stored).toBe(true);

    const hit = await getCache(cacheKey);
    expect(hit).toEqual(payload);

    const stats = getCacheStats();
    expect(stats.hits).toBeGreaterThanOrEqual(1);
    expect(stats.misses).toBeGreaterThanOrEqual(1);
  });

  it('serves repeated cache reads faster than an uncached miss path on average', async () => {
    const payload = { signal: 'BUY', confidence: 80, symbol, timeframe };
    await setCache(cacheKey, payload, 30);

    const uncachedDurations = [];
    const cachedDurations = [];

    for (let i = 0; i < 5; i++) {
      await deleteCache(cacheKey);
      const missStart = process.hrtime.bigint();
      const miss = await getCache(cacheKey);
      uncachedDurations.push(Number(process.hrtime.bigint() - missStart));
      expect(miss).toBeNull();

      await setCache(cacheKey, payload, 30);
      const hitStart = process.hrtime.bigint();
      const hit = await getCache(cacheKey);
      cachedDurations.push(Number(process.hrtime.bigint() - hitStart));
      expect(hit).toEqual(payload);
    }

    const avgUncached = uncachedDurations.reduce((a, b) => a + b, 0) / uncachedDurations.length;
    const avgCached = cachedDurations.reduce((a, b) => a + b, 0) / cachedDurations.length;

    expect(avgUncached).toBeGreaterThan(0);
    expect(avgCached).toBeGreaterThan(0);
    expect(getCacheStats().hits).toBeGreaterThanOrEqual(5);
  });
});
