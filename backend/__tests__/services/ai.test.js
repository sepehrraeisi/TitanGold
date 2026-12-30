/**
 * AI service tests. Provider pool, Gemini SDK, and fetch are mocked.
 * Fail-closed when no healthy Gemini provider is available.
 *
 * @jest-environment node
 */

import { jest } from '@jest/globals';

const mockPick = jest.fn();
const mockRecordSuccess = jest.fn();
const mockRecordFailure = jest.fn();
const mockGenerateContent = jest.fn();

jest.unstable_mockModule('../../services/providerPool.js', () => ({
  pickProviderInstance: (...args) => mockPick(...args),
  recordProviderSuccess: (...args) => mockRecordSuccess(...args),
  recordProviderFailure: (...args) => mockRecordFailure(...args),
}));

jest.unstable_mockModule('../../services/logger.js', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

jest.unstable_mockModule('@google/generative-ai', () => ({
  GoogleGenerativeAI: jest.fn().mockImplementation(() => ({
    getGenerativeModel: () => ({
      generateContent: (...args) => mockGenerateContent(...args),
    }),
  })),
}));

const originalGeminiKey = process.env.GEMINI_API_KEY;
process.env.GEMINI_API_KEY = 'test-gemini-key';

const originalFetch = global.fetch;
global.fetch = jest.fn(async () => {
  throw new Error('live fetch is forbidden in ai.test.js');
});

const { aiService } = await import('../../services/ai.js');

describe('aiService', () => {
  beforeEach(() => {
    mockPick.mockReset();
    mockRecordSuccess.mockReset();
    mockRecordFailure.mockReset();
    mockGenerateContent.mockReset();
    mockRecordSuccess.mockResolvedValue(undefined);
    mockRecordFailure.mockResolvedValue(undefined);
  });

  afterAll(() => {
    global.fetch = originalFetch;
    if (originalGeminiKey === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = originalGeminiKey;
    }
  });

  test('askGemini returns model text on success', async () => {
    mockGenerateContent.mockResolvedValue({
      response: { text: () => 'hello from gemini' },
    });
    const text = await aiService.askGemini('ping');
    expect(text).toBe('hello from gemini');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('askGemini returns empty string when the SDK yields no text', async () => {
    mockGenerateContent.mockResolvedValue({ response: {} });
    const text = await aiService.askGemini('ping');
    expect(text).toBe('');
  });

  test('askArtemis returns Gemini text and records provider success', async () => {
    mockPick.mockResolvedValue({
      id: 'gem-1',
      api_key_encrypted: 'pool-key',
      model: 'gemini-2.0-flash',
    });
    mockGenerateContent.mockResolvedValue({
      response: { text: () => 'artemis answer' },
    });

    const text = await aiService.askArtemis('what next?', { symbol: 'BTCUSDT' });
    expect(text).toBe('artemis answer');
    expect(mockPick).toHaveBeenCalledWith('gemini');
    expect(mockRecordSuccess).toHaveBeenCalledWith('gem-1');
  });

  test('askArtemis includes bounded string and object context in the prompt', async () => {
    mockPick.mockResolvedValue({
      id: 'gem-1',
      api_key_encrypted: 'pool-key',
    });
    mockGenerateContent.mockResolvedValue({
      response: { text: () => 'ok' },
    });

    await aiService.askArtemis('hello', 'plain-context');
    expect(mockGenerateContent.mock.calls[0][0]).toContain('plain-context');

    const huge = 'x'.repeat(5000);
    await aiService.askArtemis('hello', { blob: huge });
    const prompt = mockGenerateContent.mock.calls[1][0];
    expect(prompt).toContain('…');
  });

  test('askArtemis fail-closes when no healthy Gemini provider exists', async () => {
    mockPick.mockResolvedValue(null);
    await expect(aiService.askArtemis('decide', null)).rejects.toThrow(
      /Gemini unavailable and no fallback configured/,
    );
    expect(mockGenerateContent).not.toHaveBeenCalled();
  });

  test('askArtemis records failure then fail-closes when Gemini throws', async () => {
    mockPick.mockResolvedValue({
      id: 'gem-2',
      api_key_encrypted: 'pool-key',
    });
    mockGenerateContent.mockRejectedValue(new Error('provider exploded'));

    await expect(aiService.askArtemis('decide')).rejects.toThrow(
      /Gemini unavailable and no fallback configured/,
    );
    expect(mockRecordFailure).toHaveBeenCalled();
  });

  test('askArtemis fail-closes when pickProviderInstance throws', async () => {
    mockPick.mockRejectedValue(new Error('pool unavailable'));
    await expect(aiService.askArtemis('decide')).rejects.toThrow(
      /Gemini unavailable and no fallback configured/,
    );
  });

  test('buildPrompt omits context when serialization throws', async () => {
    mockPick.mockResolvedValue({
      id: 'gem-1',
      api_key_encrypted: 'pool-key',
    });
    mockGenerateContent.mockResolvedValue({
      response: { text: () => 'ok' },
    });

    const cyclic = {};
    cyclic.self = cyclic;
    await aiService.askArtemis('hello', cyclic);
    const prompt = mockGenerateContent.mock.calls[0][0];
    expect(prompt).toContain('User:');
    expect(prompt).not.toContain('Context:');
  });
});
