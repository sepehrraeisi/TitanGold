/**
 * Order management agent tests. Exchange and tracker IO are mocked.
 *
 * @jest-environment node
 */

import { jest } from '@jest/globals';

const mockPlaceMarket = jest.fn();
const mockPlaceLimit = jest.fn();
const mockPlaceStop = jest.fn();
const mockPlaceTp = jest.fn();
const mockCancel = jest.fn();
const mockModify = jest.fn();
const mockStartTracking = jest.fn();
const mockStopTracking = jest.fn();
const mockFetchStatus = jest.fn();
const mockGetOpen = jest.fn();
const mockGetHistory = jest.fn();
const mockMonitor = jest.fn();
const mockPartial = jest.fn();
const mockGetAllTracked = jest.fn();

jest.unstable_mockModule('../../services/orderExecutor.js', () => ({
  placeMarketOrder: (...args) => mockPlaceMarket(...args),
  placeLimitOrder: (...args) => mockPlaceLimit(...args),
  placeStopLossOrder: (...args) => mockPlaceStop(...args),
  placeTakeProfitOrder: (...args) => mockPlaceTp(...args),
  cancelOrder: (...args) => mockCancel(...args),
  modifyOrder: (...args) => mockModify(...args),
  OrderType: {
    MARKET: 'market',
    LIMIT: 'limit',
    STOP_LOSS: 'stop_loss',
    STOP_LOSS_LIMIT: 'stop_loss_limit',
    TAKE_PROFIT: 'take_profit',
    TAKE_PROFIT_LIMIT: 'take_profit_limit',
  },
  OrderSide: { BUY: 'buy', SELL: 'sell' },
  OrderStatus: {
    PENDING: 'pending',
    OPEN: 'open',
    FILLED: 'filled',
    PARTIALLY_FILLED: 'partially_filled',
    CANCELLED: 'cancelled',
    EXPIRED: 'expired',
    REJECTED: 'rejected',
  },
}));

jest.unstable_mockModule('../../services/orderTracker.js', () => ({
  startTracking: (...args) => mockStartTracking(...args),
  stopTracking: (...args) => mockStopTracking(...args),
  fetchOrderStatus: (...args) => mockFetchStatus(...args),
  getOpenOrders: (...args) => mockGetOpen(...args),
  getOrderHistory: (...args) => mockGetHistory(...args),
  monitorOrderUntilComplete: (...args) => mockMonitor(...args),
  checkPartialFills: (...args) => mockPartial(...args),
  getAllTrackedOrders: (...args) => mockGetAllTracked(...args),
}));

jest.unstable_mockModule('../../services/logger.js', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

const { run, getDetails, defaultConfig } = await import('../../services/agents/order.js');

describe('order agent', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetAllTracked.mockReturnValue([]);
    mockGetOpen.mockResolvedValue([{ id: 'o1' }]);
    mockGetHistory.mockResolvedValue([{ id: 'h1' }]);
    mockStartTracking.mockResolvedValue(undefined);
    mockStopTracking.mockReturnValue(undefined);
  });

  test('dry-run suppresses place/cancel/modify side effects', async () => {
    const result = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'place_order',
      config: { dry_run: true, orderType: 'market', side: 'buy', amount: 1 },
    });
    expect(result.result.simulated).toBe(true);
    expect(result.metadata.side_effects_suppressed).toBe(true);
    expect(mockPlaceMarket).not.toHaveBeenCalled();
  });

  test('dry-run also honors input.dry_run and effective_mode', async () => {
    const viaInput = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'cancel_order',
      input: { dry_run: true },
    });
    expect(viaInput.result.dry_run).toBe(true);

    const viaMode = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'modify_order',
      input: { effective_mode: 'dry_run' },
    });
    expect(viaMode.result.simulated).toBe(true);
  });

  test('place_order market succeeds and starts tracking', async () => {
    mockPlaceMarket.mockResolvedValue({ success: true, order: { id: 'ord-1' } });
    const result = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'place_order',
      config: { orderType: 'market', side: 'buy', amount: 0.1 },
    });
    expect(result.metadata.success).toBe(true);
    expect(result.result.order.id).toBe('ord-1');
    expect(mockStartTracking).toHaveBeenCalled();
  });

  test('place_order continues when tracking fails', async () => {
    mockPlaceMarket.mockResolvedValue({ success: true, order: { id: 'ord-2' } });
    mockStartTracking.mockRejectedValue(new Error('track fail'));
    const result = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'place_order',
      config: { orderType: 'market', side: 'sell', amount: 1, startTracking: true },
    });
    expect(result.metadata.success).toBe(true);
  });

  test('place_order covers limit, stop-loss, take-profit, and validation errors', async () => {
    mockPlaceLimit.mockResolvedValue({ success: true, order: { id: 'lim-1' } });
    mockPlaceStop.mockResolvedValue({ success: true, order: { id: 'sl-1' } });
    mockPlaceTp.mockResolvedValue({ success: true, order: { id: 'tp-1' } });

    const missing = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'place_order',
      config: { orderType: 'market' },
    });
    expect(missing.metadata.success).toBe(false);
    expect(missing.error).toMatch(/Missing required parameters/);

    const limitMissing = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'place_order',
      config: { orderType: 'limit', side: 'buy', amount: 1 },
    });
    expect(limitMissing.error).toMatch(/Price required/);

    const limitOk = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'place_order',
      config: { orderType: 'limit', side: 'buy', amount: 1, price: 100, startTracking: false },
    });
    expect(limitOk.result.order.id).toBe('lim-1');

    const slMissing = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'place_order',
      config: { orderType: 'stop_loss', side: 'sell', amount: 1 },
    });
    expect(slMissing.error).toMatch(/Stop price required/);

    const slOk = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'place_order',
      config: { orderType: 'stop_loss_limit', side: 'sell', amount: 1, stopPrice: 90, limitPrice: 89 },
    });
    expect(slOk.result.order.id).toBe('sl-1');

    const tpMissing = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'place_order',
      config: { orderType: 'take_profit', side: 'sell', amount: 1 },
    });
    expect(tpMissing.error).toMatch(/Take-profit price required/);

    const tpOk = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'place_order',
      config: { orderType: 'take_profit_limit', side: 'sell', amount: 1, takeProfitPrice: 120 },
    });
    expect(tpOk.result.order.id).toBe('tp-1');

    const unsupported = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'place_order',
      config: { orderType: 'iceberg', side: 'buy', amount: 1 },
    });
    expect(unsupported.error).toMatch(/Unsupported order type/);
  });

  test('cancel_order validates input and stops tracking', async () => {
    const missing = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'cancel_order',
      config: {},
    });
    expect(missing.error).toMatch(/Order ID and symbol required/);

    mockCancel.mockResolvedValue({ success: true });
    mockStopTracking.mockImplementation(() => {
      throw new Error('not tracked');
    });
    const ok = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'cancel_order',
      config: { orderId: 'ord-1', symbol: 'BTCUSDT' },
    });
    expect(ok.result.action).toBe('cancel_order');
  });

  test('modify_order validates and retriggers tracking', async () => {
    const missing = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'modify_order',
      config: { orderId: 'ord-1' },
    });
    expect(missing.error).toMatch(/new parameters required/);

    mockModify.mockResolvedValue({ success: true, newOrder: { id: 'ord-9' } });
    const ok = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'modify_order',
      config: { orderId: 'ord-1', newParams: { price: 101 } },
    });
    expect(ok.result.newOrder.id).toBe('ord-9');
    expect(mockStartTracking).toHaveBeenCalled();
  });

  test('status, open orders, history, monitor, and partial fills', async () => {
    const statusMissing = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'get_status',
      config: {},
    });
    expect(statusMissing.error).toMatch(/Order ID and symbol required/);

    mockFetchStatus.mockResolvedValue({ id: 'ord-1', status: 'open' });
    const status = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'get_status',
      config: { orderId: 'ord-1', symbol: 'BTCUSDT' },
    });
    expect(status.result.order.status).toBe('open');

    const open = await run({ userId: 'u1', symbol: 'BTCUSDT', action: 'get_open_orders' });
    expect(open.result.count).toBe(1);

    const history = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'get_order_history',
      config: { limit: 10 },
    });
    expect(history.result.limit).toBe(10);

    const monitorMissing = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'monitor_order',
      config: {},
    });
    expect(monitorMissing.error).toMatch(/Order ID and symbol required/);

    mockMonitor.mockResolvedValue({ completed: true });
    const monitored = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'monitor_order',
      config: { orderId: 'ord-1', symbol: 'BTCUSDT', timeout: 1000, pollInterval: 10 },
    });
    expect(monitored.result.completed).toBe(true);

    const partialMissing = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'check_partial_fills',
      config: {},
    });
    expect(partialMissing.error).toMatch(/Order IDs array required/);

    mockPartial.mockResolvedValue([
      { isPartiallyFilled: true },
      { isPartiallyFilled: false },
    ]);
    const partial = await run({
      userId: 'u1',
      symbol: 'BTCUSDT',
      action: 'check_partial_fills',
      config: { orderIds: ['a', 'b'] },
    });
    expect(partial.result.partiallyFilled).toBe(1);
  });

  test('unknown action defaults to open orders', async () => {
    const result = await run({ userId: 'u1', symbol: 'ETHUSDT' });
    expect(result.result.action).toBe('get_open_orders');
  });

  test('getDetails and defaultConfig expose capabilities', async () => {
    mockGetAllTracked.mockReturnValue([{ id: 't1' }]);
    const details = await getDetails({ userId: 'u1' });
    expect(details.agent).toBe('order_management');
    expect(details.current_tracking.active_orders).toBe(1);
    expect(defaultConfig().action).toBe('get_open_orders');
  });
});
