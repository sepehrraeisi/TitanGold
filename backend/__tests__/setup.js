/**
 * Global Jest teardown for in-flight request logging.
 * Do not statically import database/db.js, Redis, or @jest/globals here.
 * A static ESM import in this setup file breaks existing unstable_mockModule
 * resolution under the backend moduleNameMapper. Drain only when requestLogger
 * was already loaded by the suite.
 */
const REQUEST_LOG_INFLIGHT_KEY = Symbol.for('titangold.requestLogger.inflight');

afterAll(async () => {
  if (!globalThis[REQUEST_LOG_INFLIGHT_KEY]) {
    return;
  }
  const { drainRequestLogs } = await import('../middleware/requestLogger.js');
  await drainRequestLogs();
});
