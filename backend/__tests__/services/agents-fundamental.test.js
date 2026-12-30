/**
 * Fundamental analysis agent tests. External HTTP is mocked.
 *
 * @jest-environment node
 */

import { jest } from '@jest/globals';

const mockFetch = jest.fn();

jest.unstable_mockModule('node-fetch', () => ({
  default: (...args) => mockFetch(...args),
}));

jest.unstable_mockModule('../../services/logger.js', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

const { run, getDetails, defaultConfig } = await import('../../services/agents/fundamental.js');

function jsonOk(body, ok = true, status = 200) {
  return {
    ok,
    status,
    json: async () => body,
  };
}

function ticker(overrides = {}) {
  return {
    lastPrice: '50000',
    priceChange: '100',
    priceChangePercent: '1.2',
    quoteVolume: '250000000',
    highPrice: '51000',
    lowPrice: '49000',
    ...overrides,
  };
}

describe('fundamental agent', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockImplementation(async (url) => {
      const href = String(url);
      if (href.includes('alternative.me')) {
        return jsonOk({
          data: [{ value: '55', value_classification: 'Greed', timestamp: '1' }],
        });
      }
      if (href.includes('ticker/24hr')) {
        return jsonOk(ticker());
      }
      throw new Error(`unexpected url ${href}`);
    });
  });

  test('run returns buy/hold/sell analysis from mocked providers', async () => {
    const result = await run({ userId: 'u1', symbol: 'BTCUSDT', timeframe: '1d', config: {} });
    expect(result.agent_key).toBe('fundamental');
    expect(['buy', 'sell', 'hold']).toContain(result.decision);
    expect(result.overview.lastPrice).toBe(50000);
    expect(result.company_project_data).toHaveLength(1);
    expect(result.financial_ratios.length).toBeGreaterThan(0);
    expect(mockFetch.mock.calls.some(([url]) => String(url).includes('localhost:5002'))).toBe(false);
  });

  test('run emits buy when scores are strongly bullish', async () => {
    mockFetch.mockImplementation(async (url) => {
      if (String(url).includes('alternative.me')) {
        return jsonOk({ data: [{ value: '90', value_classification: 'Extreme Greed', timestamp: '1' }] });
      }
      return jsonOk(ticker({ quoteVolume: '2000000000', priceChangePercent: '12' }));
    });
    const result = await run({ symbol: 'BTCUSDT' });
    expect(result.decision).toBe('buy');
    expect(result.alerts.some((a) => /Extreme greed/.test(a))).toBe(true);
    expect(result.alerts.some((a) => /High volatility/.test(a))).toBe(true);
    expect(result.company_project_data[0].category).toBe('Large Cap');
  });

  test('run emits sell or hold on weak volume and extreme fear', async () => {
    mockFetch.mockImplementation(async (url) => {
      if (String(url).includes('alternative.me')) {
        return jsonOk({ data: [{ value: '10', value_classification: 'Extreme Fear', timestamp: '1' }] });
      }
      return jsonOk(ticker({
        quoteVolume: '500000',
        priceChangePercent: '-1',
        highPrice: '100',
        lowPrice: '99.5',
      }));
    });
    const result = await run({ symbol: 'ETHUSDT' });
    expect(['sell', 'hold']).toContain(result.decision);
    expect(result.alerts.some((a) => /Extreme fear/.test(a))).toBe(true);
    expect(result.alerts.some((a) => /Low volume/.test(a))).toBe(true);
    expect(result.company_project_data[0].category).toBe('Small Cap');
  });

  test('run covers mid-cap, medium liquidity, and fair volatility branches', async () => {
    mockFetch.mockImplementation(async (url) => {
      if (String(url).includes('alternative.me')) {
        return jsonOk({ data: [{ value: '50', value_classification: 'Neutral', timestamp: '1' }] });
      }
      return jsonOk(ticker({
        quoteVolume: '200000000',
        highPrice: '103',
        lowPrice: '100',
        lastPrice: '101',
        price: '101',
        volume: '200000000',
      }));
    });
    const result = await run({ symbol: 'SOLUSDT' });
    expect(result.company_project_data[0].category).toBe('Mid Cap');
    expect(result.financial_ratios[1].value).toBe('High');
    expect(result.financial_ratios[0].status).toBe('fair');
  });

  test('run uses fear-greed fallback when the macro API fails', async () => {
    mockFetch.mockImplementation(async (url) => {
      if (String(url).includes('alternative.me')) {
        throw new Error('fng down');
      }
      return jsonOk(ticker());
    });
    const result = await run({ symbol: 'BTCUSDT' });
    expect(result.marketSummary.fearGreed).toBe(50);
  });

  test('run uses fear-greed fallback on invalid macro payload', async () => {
    mockFetch.mockImplementation(async (url) => {
      if (String(url).includes('alternative.me')) {
        return jsonOk({ data: [] });
      }
      return jsonOk(ticker());
    });
    const result = await run({ symbol: 'BTCUSDT' });
    expect(result.raw.fearGreed.value).toBe(50);
  });

  test('run fail-closes when the ticker fetch fails', async () => {
    mockFetch.mockImplementation(async (url) => {
      if (String(url).includes('alternative.me')) {
        return jsonOk({ data: [{ value: '40', value_classification: 'Fear', timestamp: '1' }] });
      }
      return jsonOk({}, false, 503);
    });
    await expect(run({ symbol: 'BTCUSDT' })).rejects.toThrow(/Failed to fetch ticker/);
  });

  test('getDetails and defaultConfig expose agent metadata', async () => {
    const details = await getDetails({ userId: 'u1' });
    expect(details.agent_key).toBe('fundamental');
    const cfg = defaultConfig();
    expect(cfg.symbols).toContain('BTCUSDT');
    expect(cfg.weights.macro).toBe(0.3);
  });
});
