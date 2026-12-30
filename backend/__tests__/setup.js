/**
 * Global Jest teardown for in-flight request logging and already-open Redis.
 * Do not statically import database/db.js, Redis, or @jest/globals here.
 * A static ESM import in this setup file breaks existing unstable_mockModule
 * resolution under the backend moduleNameMapper. Drain only when requestLogger
 * was already loaded by the suite. Unref Redis only when a matching socket is
 * already open, which implies redis.js was already loaded by the suite.
 */
const REQUEST_LOG_INFLIGHT_KEY = Symbol.for('titangold.requestLogger.inflight');

function redisRemotePort() {
  try {
    const parsed = new URL(process.env.REDIS_URL || 'redis://127.0.0.1:6379');
    return Number(parsed.port || 6379);
  } catch {
    return null;
  }
}

function redisSocketAlreadyOpen() {
  const port = redisRemotePort();
  if (!port || typeof process._getActiveHandles !== 'function') {
    return false;
  }
  return process._getActiveHandles().some((handle) => {
    try {
      return Boolean(handle && handle.remotePort === port);
    } catch {
      return false;
    }
  });
}

async function unrefAlreadyOpenSharedRedisIfAlreadyLoaded() {
  if (!redisSocketAlreadyOpen()) {
    return;
  }
  const redis = await import('../utils/redis.js');
  if (typeof redis.isRedisAvailable !== 'function' || !redis.isRedisAvailable()) {
    return;
  }
  if (typeof redis.getRedisClient !== 'function') {
    return;
  }
  const client = await redis.getRedisClient();
  if (client && client.isOpen && typeof client.unref === 'function') {
    client.unref();
  }
}

afterAll(async () => {
  if (globalThis[REQUEST_LOG_INFLIGHT_KEY]) {
    const { drainRequestLogs } = await import('../middleware/requestLogger.js');
    await drainRequestLogs();
  }
  await unrefAlreadyOpenSharedRedisIfAlreadyLoaded();
});
