/**
 * Behavioral shutdown tests with mocked DB/Redis so the shared Jest pool stays open.
 *
 * @jest-environment node
 */

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { EventEmitter } from 'events';

const mockPoolEnd = jest.fn(async () => {});
const mockCloseRedis = jest.fn(async () => {});
const mockIsRedisAvailable = jest.fn(() => true);

jest.unstable_mockModule('../../services/logger.js', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

jest.unstable_mockModule('../../database/db.js', () => ({
  default: {
    end: (...args) => mockPoolEnd(...args),
    totalCount: 10,
    idleCount: 5,
    waitingCount: 1,
  },
}));

jest.unstable_mockModule('../../utils/redis.js', () => ({
  closeRedis: (...args) => mockCloseRedis(...args),
  isRedisAvailable: (...args) => mockIsRedisAvailable(...args),
}));

const shutdown = await import('../../utils/shutdown.js');

function makeServer({ closeImmediately = true, connections = 2, connectionsError = null } = {}) {
  const server = new EventEmitter();
  server.close = jest.fn((cb) => {
    if (closeImmediately) cb();
  });
  server.getConnections = jest.fn((cb) => {
    if (connectionsError) cb(connectionsError, 0);
    else cb(null, connections);
  });
  return server;
}

describe('shutdown utility', () => {
  let exitSpy;
  const originalEngine = process.env.ENGINE_ENABLED;

  beforeEach(() => {
    jest.clearAllMocks();
    mockIsRedisAvailable.mockReturnValue(true);
    mockCloseRedis.mockResolvedValue(undefined);
    mockPoolEnd.mockResolvedValue(undefined);
    exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => undefined);
  });

  afterEach(() => {
    process.env.ENGINE_ENABLED = originalEngine;
    exitSpy.mockRestore();
    jest.useRealTimers();
  });

  it('reports idle shutdown state and elapsed time of zero before shutdown', () => {
    expect(shutdown.isShutdownInProgress()).toBe(false);
    expect(shutdown.getShutdownElapsedTime()).toBe(0);
  });

  it('lets requests through while the process is not shutting down', () => {
    const next = jest.fn();
    const res = {
      set: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    shutdown.shutdownMiddleware({}, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('stops services, closes redis and database, and exits 0 even when service stops throw', async () => {
    process.env.ENGINE_ENABLED = 'true';
    const engineWorker = { stop: jest.fn(async () => { throw new Error('engine stop failed'); }) };
    const favoritesAlertMonitor = { stop: jest.fn(() => { throw new Error('monitor stop failed'); }) };
    const autopilotWorker = { stop: jest.fn(async () => { throw new Error('autopilot stop failed'); }) };
    const favoritesWebSocketService = { shutdown: jest.fn(() => { throw new Error('ws shutdown failed'); }) };
    const messageQueue = { close: jest.fn(async () => { throw new Error('mq close failed'); }) };
    mockCloseRedis.mockRejectedValueOnce(new Error('redis close failed'));

    const server = makeServer({ connectionsError: new Error('conn count unavailable') });

    await shutdown.gracefulShutdown({
      server,
      services: {
        engineWorker,
        favoritesAlertMonitor,
        autopilotWorker,
        favoritesWebSocketService,
        messageQueue,
      },
      signal: 'SIGTERM',
    });

    expect(server.close).toHaveBeenCalled();
    expect(engineWorker.stop).toHaveBeenCalled();
    expect(favoritesAlertMonitor.stop).toHaveBeenCalled();
    expect(autopilotWorker.stop).toHaveBeenCalled();
    expect(favoritesWebSocketService.shutdown).toHaveBeenCalled();
    expect(messageQueue.close).toHaveBeenCalled();
    expect(mockCloseRedis).toHaveBeenCalled();
    expect(mockPoolEnd).toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(shutdown.isShutdownInProgress()).toBe(true);
    expect(shutdown.getShutdownElapsedTime()).toBeGreaterThanOrEqual(0);
  });

  it('ignores a duplicate shutdown after the first run', async () => {
    mockPoolEnd.mockClear();
    await shutdown.gracefulShutdown({ server: null, services: {}, signal: 'SIGINT' });
    expect(mockPoolEnd).not.toHaveBeenCalled();
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('rejects new requests with 503 while shutdown is in progress', () => {
    const next = jest.fn();
    const res = {
      set: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    shutdown.shutdownMiddleware({}, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.set).toHaveBeenCalledWith('Connection', 'close');
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        error: 'Service Unavailable',
        message: 'Server is shutting down',
        retryAfter: 10,
      }),
    );
  });

  it('registers SIGTERM, SIGINT, uncaughtException, and unhandledRejection handlers', async () => {
    const before = {
      SIGTERM: process.listenerCount('SIGTERM'),
      SIGINT: process.listenerCount('SIGINT'),
      uncaughtException: process.listenerCount('uncaughtException'),
      unhandledRejection: process.listenerCount('unhandledRejection'),
    };

    shutdown.registerShutdownHandlers({ server: null, services: {} });

    expect(process.listenerCount('SIGTERM')).toBe(before.SIGTERM + 1);
    expect(process.listenerCount('SIGINT')).toBe(before.SIGINT + 1);
    expect(process.listenerCount('uncaughtException')).toBe(before.uncaughtException + 1);
    expect(process.listenerCount('unhandledRejection')).toBe(before.unhandledRejection + 1);

    const sigterm = process.listeners('SIGTERM').at(-1);
    await sigterm();
    expect(shutdown.isShutdownInProgress()).toBe(true);

    process.removeListener('SIGTERM', sigterm);
    process.removeListener('SIGINT', process.listeners('SIGINT').at(-1));
    process.removeListener('uncaughtException', process.listeners('uncaughtException').at(-1));
    process.removeListener('unhandledRejection', process.listeners('unhandledRejection').at(-1));
  });

  it('skips redis close when redis is unavailable and still exits 0 with no server', async () => {
    jest.resetModules();
    mockIsRedisAvailable.mockReturnValue(false);
    mockCloseRedis.mockClear();
    mockPoolEnd.mockClear();

    const fresh = await import('../../utils/shutdown.js');
    process.env.ENGINE_ENABLED = 'false';
    const engineWorker = { stop: jest.fn(async () => {}) };

    await fresh.gracefulShutdown({
      server: null,
      services: { engineWorker },
      signal: 'TEST',
    });

    expect(engineWorker.stop).not.toHaveBeenCalled();
    expect(mockCloseRedis).not.toHaveBeenCalled();
    expect(mockPoolEnd).toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(fresh.default.gracefulShutdown).toBe(fresh.gracefulShutdown);
  });

  it('exits 1 when database close fails', async () => {
    jest.resetModules();
    mockIsRedisAvailable.mockReturnValue(true);
    mockPoolEnd.mockRejectedValueOnce(new Error('pool end failed'));

    const fresh = await import('../../utils/shutdown.js');
    await fresh.gracefulShutdown({ server: null, services: {}, signal: 'DBFAIL' });
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('forces in-flight wait completion after the 30s timeout using fake timers', async () => {
    jest.resetModules();
    mockIsRedisAvailable.mockReturnValue(false);
    mockPoolEnd.mockResolvedValue(undefined);

    const fresh = await import('../../utils/shutdown.js');
    const server = makeServer({ closeImmediately: false, connections: 4 });

    jest.useFakeTimers();
    const pending = fresh.gracefulShutdown({
      server,
      services: {},
      signal: 'TIMEOUT',
    });
    await Promise.resolve();
    await jest.advanceTimersByTimeAsync(30000);
    await pending;

    expect(server.close).toHaveBeenCalled();
    expect(server.getConnections).toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(0);
  });
});
