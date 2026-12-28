/**
 * Internal risk-agent heuristic and AI-fallback tests.
 * Artemis provider calls are mocked.
 *
 * @jest-environment node
 */

import { jest } from '@jest/globals';

const mockAskArtemis = jest.fn();

jest.unstable_mockModule('../../services/ai.js', () => ({
  aiService: { askArtemis: (...args) => mockAskArtemis(...args) },
  askArtemis: (...args) => mockAskArtemis(...args),
}));

jest.unstable_mockModule('../../services/logger.js', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

const {
  runRiskAssessment,
  calculateRiskScore,
  getRiskLevel,
  getRecommendation,
} = await import('../../services/risk-agent.js');

describe('risk-agent', () => {
  beforeEach(() => {
    mockAskArtemis.mockReset();
  });

  test('calculateRiskScore scores large BTC buys as high risk', () => {
    const { riskScore, factors } = calculateRiskScore({
      symbol: 'BTC/USDT',
      action: 'BUY',
      amount: 15000,
    });
    expect(riskScore).toBeGreaterThan(70);
    expect(factors.join(' ')).toMatch(/Large trade size/);
    expect(factors.join(' ')).toMatch(/BUY action/);
    expect(factors.join(' ')).toMatch(/BTC/);
  });

  test('calculateRiskScore covers medium, small, sell, ETH, and USDT factors', () => {
    const medium = calculateRiskScore({ amount: 6000, action: 'SELL', symbol: 'ETHUSDT' });
    expect(medium.factors.join(' ')).toMatch(/Medium trade size/);
    expect(medium.factors.join(' ')).toMatch(/SELL action/);
    expect(medium.factors.join(' ')).toMatch(/ETH/);

    const small = calculateRiskScore({ amount: 50, symbol: 'USDT' });
    expect(small.factors.join(' ')).toMatch(/Small trade size/);
    expect(small.factors.join(' ')).toMatch(/Stable asset/);
    expect(small.riskScore).toBeGreaterThanOrEqual(0);
    expect(small.riskScore).toBeLessThanOrEqual(100);
  });

  test('getRiskLevel and getRecommendation map score bands', () => {
    expect(getRiskLevel(90)).toBe('critical');
    expect(getRiskLevel(60)).toBe('high');
    expect(getRiskLevel(40)).toBe('medium');
    expect(getRiskLevel(10)).toBe('low');
    expect(getRecommendation(80)).toBe('REDUCE');
    expect(getRecommendation(20)).toBe('INCREASE');
    expect(getRecommendation(50)).toBe('HOLD');
  });

  test('runRiskAssessment returns AI payload when JSON is valid', async () => {
    mockAskArtemis.mockResolvedValue(JSON.stringify({
      recommendation: 'REDUCE',
      confidence: 81,
      riskLevel: 'high',
    }));

    const result = await runRiskAssessment({
      symbol: 'BTCUSDT',
      action: 'BUY',
      amount: 1000,
    }, 'agent-2', 1000);

    expect(result._meta.isFallback).toBe(false);
    expect(result.recommendation).toBe('REDUCE');
    expect(result.riskScore).toBe(75);
    expect(result.riskLevel).toBe('high');
  });

  test('runRiskAssessment maps remaining AI risk levels', async () => {
    mockAskArtemis.mockResolvedValueOnce(JSON.stringify({
      recommendation: 'HOLD',
      riskLevel: 'critical',
    }));
    expect((await runRiskAssessment({ symbol: 'ETHUSDT' }, 'agent-2', 1000)).riskScore).toBe(90);

    mockAskArtemis.mockResolvedValueOnce(JSON.stringify({
      recommendation: 'HOLD',
      riskLevel: 'medium',
    }));
    expect((await runRiskAssessment({ symbol: 'ETHUSDT' }, 'agent-2', 1000)).confidence).toBe(60);

    mockAskArtemis.mockResolvedValueOnce(JSON.stringify({
      recommendation: 'INCREASE',
      riskLevel: 'low',
    }));
    expect((await runRiskAssessment({ symbol: 'ETHUSDT' }, 'agent-2', 1000)).riskScore).toBe(25);

    mockAskArtemis.mockResolvedValueOnce(JSON.stringify({
      recommendation: 'HOLD',
    }));
    expect((await runRiskAssessment({ symbol: 'ETHUSDT' }, 'agent-2', 1000)).riskLevel).toBe('medium');
  });

  test('runRiskAssessment falls back when AI returns invalid JSON', async () => {
    mockAskArtemis.mockResolvedValue('not-json');
    const result = await runRiskAssessment({
      symbol: 'BTCUSDT',
      action: 'BUY',
      amount: 20000,
    }, 'agent-2', 1000);
    expect(result._meta.isFallback).toBe(true);
    expect(result._meta.source).toBe('heuristic');
    expect(['REDUCE', 'HOLD', 'INCREASE']).toContain(result.recommendation);
  });

  test('runRiskAssessment falls back when AI omits recommendation', async () => {
    mockAskArtemis.mockResolvedValue(JSON.stringify({ confidence: 10 }));
    const result = await runRiskAssessment({ symbol: 'ADAUSDT' }, 'agent-2', 1000);
    expect(result._meta.isFallback).toBe(true);
  });

  test('runRiskAssessment falls back on AI timeout', async () => {
    mockAskArtemis.mockImplementation(() => new Promise(() => {}));
    const result = await runRiskAssessment({
      symbol: 'BTCUSDT',
      action: 'SELL',
      amount: 80,
    }, 'agent-2', 30);
    expect(result._meta.isFallback).toBe(true);
    expect(result.agentId).toBe('agent-2');
  });
});
