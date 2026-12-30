/**
 * Artemis orchestrator behavioral tests.
 * Provider pool, fetch, DB, and message queue are mocked. No live provider session.
 *
 * @jest-environment node
 */

import { jest } from '@jest/globals';

const mockQuery = jest.fn();
const mockPick = jest.fn();
const mockRecordSuccess = jest.fn();
const mockRecordFailure = jest.fn();
const mockGetInstances = jest.fn();
const mockGetQuorum = jest.fn();
const mockPublish = jest.fn();

jest.unstable_mockModule('../../database/db.js', () => ({
  query: (...args) => mockQuery(...args),
  default: { query: (...args) => mockQuery(...args) },
}));

jest.unstable_mockModule('../../services/logger.js', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

jest.unstable_mockModule('../../services/ai.js', () => ({
  aiService: { askArtemis: jest.fn() },
}));

jest.unstable_mockModule('../../services/messageQueue.js', () => ({
  messageQueue: {
    isConnected: false,
    publishAgentTask: (...args) => mockPublish(...args),
  },
}));

jest.unstable_mockModule('../../services/providerPool.js', () => ({
  pickProviderInstance: (...args) => mockPick(...args),
  recordProviderSuccess: (...args) => mockRecordSuccess(...args),
  recordProviderFailure: (...args) => mockRecordFailure(...args),
  getProviderInstances: (...args) => mockGetInstances(...args),
  getQuorum: (...args) => mockGetQuorum(...args),
}));

const originalFetch = global.fetch;

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

function geminiBody(decision) {
  return {
    candidates: [{ content: { parts: [{ text: JSON.stringify(decision) }] } }],
  };
}

function openaiBody(decision) {
  return {
    choices: [{ message: { content: JSON.stringify(decision) } }],
  };
}

function claudeBody(decision) {
  return {
    content: [{ text: JSON.stringify(decision) }],
  };
}

const opportunity = {
  symbol: 'BTCUSDT',
  type: 'spot',
  side: 'BUY',
  price: 50000,
  confidence: 80,
};

const mixtureInput = {
  opportunity,
  signals: [{ agent: 'technical', confidence: 70 }],
  context: {
    activeTrades: 1,
    maxTrades: 5,
    portfolioValue: 10000,
    dailyProfit: 10,
    dailyLoss: 0,
  },
};

function instance(provider, extra = {}) {
  return {
    id: extra.id || `${provider}-1`,
    provider,
    api_key_encrypted: extra.api_key_encrypted ?? `key-${provider}`,
    base_url: extra.base_url || null,
    model: extra.model || '',
    ...extra,
  };
}

const {
  getMixtureDecision,
  coordinateAgents,
  scheduleAutomaticTraining,
  triggerTrainingSession,
} = await import('../../services/artemisOrchestrator.js');

describe('artemisOrchestrator', () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockPick.mockReset();
    mockRecordSuccess.mockReset();
    mockRecordFailure.mockReset();
    mockGetInstances.mockReset();
    mockGetQuorum.mockReset();
    mockPublish.mockReset();
    mockRecordSuccess.mockResolvedValue(undefined);
    mockRecordFailure.mockResolvedValue(undefined);
    mockGetQuorum.mockImplementation((n) => Math.max(2, Math.ceil(Number(n) * 0.4)));
    global.fetch = jest.fn(async () => {
      throw new Error('unexpected live fetch');
    });
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  describe('getMixtureDecision', () => {
    test('returns null when no healthy provider is available (fail-closed)', async () => {
      mockGetInstances.mockResolvedValue([]);
      const result = await getMixtureDecision(mixtureInput, { activeModel: 'hybrid' });
      expect(result).toBeNull();
      expect(global.fetch).not.toHaveBeenCalled();
    });

    test('aggregates quorum-ready EXECUTE decisions from gemini and openai', async () => {
      const instances = [instance('gemini'), instance('openai')];
      mockGetInstances.mockResolvedValue(instances);
      mockPick.mockImplementation(async (provider) => instances.find((i) => i.provider === provider));
      mockGetQuorum.mockReturnValue(2);

      global.fetch = jest.fn(async (url) => {
        const href = String(url);
        if (href.includes('generativelanguage.googleapis.com')) {
          return jsonResponse(geminiBody({ action: 'BUY', confidence: 88, reason: 'gemini buy' }));
        }
        if (href.includes('/chat/completions')) {
          return jsonResponse(openaiBody({ action: 'BUY', confidence: 82, reason: 'openai buy' }));
        }
        throw new Error(`unexpected url ${href}`);
      });

      const result = await getMixtureDecision(mixtureInput, {
        strategy: 'mixture_of_experts',
        activeModel: 'hybrid',
      });

      expect(result).not.toBeNull();
      expect(result.action).toBe('BUY');
      expect(result.quorum.ready).toBe(true);
      expect(result.quorum.degraded).toBe(false);
      expect(result.quorum.received).toBe(2);
      expect(result.providers).toHaveLength(2);
      expect(mockRecordSuccess).toHaveBeenCalled();
    });

    test('returns HOLD when providers vote HOLD', async () => {
      const instances = [instance('gemini'), instance('openai')];
      mockGetInstances.mockResolvedValue(instances);
      mockPick.mockImplementation(async (provider) => instances.find((i) => i.provider === provider));
      mockGetQuorum.mockReturnValue(2);

      global.fetch = jest.fn(async (url) => {
        const href = String(url);
        if (href.includes('generativelanguage.googleapis.com')) {
          return jsonResponse(geminiBody({ action: 'HOLD', confidence: 60, reason: 'wait' }));
        }
        return jsonResponse(openaiBody({ action: 'HOLD', confidence: 55, reason: 'wait' }));
      });

      const result = await getMixtureDecision(mixtureInput, { activeModel: 'hybrid' });
      expect(result.action).toBe('HOLD');
      expect(result.reason).toBeDefined();
    });

    test('enters degraded mode when fewer providers respond than quorum', async () => {
      const instances = [instance('gemini'), instance('openai')];
      mockGetInstances.mockResolvedValue(instances);
      mockPick.mockImplementation(async (provider) => {
        if (provider === 'gemini') return instances[0];
        return null;
      });
      mockGetQuorum.mockReturnValue(2);

      global.fetch = jest.fn(async () =>
        jsonResponse(geminiBody({ action: 'SELL', confidence: 77, reason: 'only gemini' })),
      );

      const result = await getMixtureDecision(mixtureInput, { activeModel: 'hybrid' });
      expect(result).not.toBeNull();
      expect(result.quorum.degraded).toBe(true);
      expect(result.quorum.ready).toBe(false);
      expect(result.quorum.received).toBe(1);
    });

    test('returns null when every provider call fails', async () => {
      mockGetInstances.mockResolvedValue([instance('gemini')]);
      mockPick.mockResolvedValue(instance('gemini'));
      mockGetQuorum.mockReturnValue(2);
      global.fetch = jest.fn(async () => jsonResponse({ error: 'nope' }, 400));

      const result = await getMixtureDecision(mixtureInput, { activeModel: 'gemini' });
      expect(result).toBeNull();
      expect(mockRecordFailure).toHaveBeenCalled();
    });

    test('retries retryable 429 responses and then succeeds', async () => {
      mockGetInstances.mockResolvedValue([instance('gemini')]);
      mockPick.mockResolvedValue(instance('gemini'));
      mockGetQuorum.mockReturnValue(2);

      let calls = 0;
      global.fetch = jest.fn(async () => {
        calls += 1;
        if (calls === 1) {
          return jsonResponse('rate limited', 429);
        }
        return jsonResponse(geminiBody({ action: 'BUY', confidence: 90, reason: 'after retry' }));
      });

      const result = await getMixtureDecision(mixtureInput, { activeModel: 'internal' });
      expect(result.action).toBe('BUY');
      expect(calls).toBeGreaterThanOrEqual(2);
    });

    test('does not retry non-retryable provider HTTP failures', async () => {
      mockGetInstances.mockResolvedValue([instance('gemini')]);
      mockPick.mockResolvedValue(instance('gemini'));
      mockGetQuorum.mockReturnValue(2);

      global.fetch = jest.fn(async () => jsonResponse('bad request', 400));

      const result = await getMixtureDecision(mixtureInput, { activeModel: 'gemini' });
      expect(result).toBeNull();
      expect(global.fetch).toHaveBeenCalledTimes(2);
    });

    test('treats network errors as retryable then fail-closes after attempts', async () => {
      mockGetInstances.mockResolvedValue([instance('gemini')]);
      mockPick.mockResolvedValue(instance('gemini'));
      mockGetQuorum.mockReturnValue(2);
      global.fetch = jest.fn(async () => {
        throw new Error('network unavailable');
      });

      jest.useFakeTimers();
      try {
        const pending = getMixtureDecision(mixtureInput, { activeModel: 'gemini' });
        await jest.runAllTimersAsync();
        const result = await pending;
        expect(result).toBeNull();
        expect(global.fetch.mock.calls.length).toBeGreaterThanOrEqual(3);
      } finally {
        jest.useRealTimers();
      }
    });

    test('covers claude, deepseek, and openrouter provider branches', async () => {
      const instances = [
        instance('anthropic'),
        instance('deepseek'),
        instance('openrouter'),
      ];
      mockGetInstances.mockResolvedValue(instances);
      mockPick.mockImplementation(async (provider) => instances.find((i) => i.provider === provider));
      mockGetQuorum.mockReturnValue(2);

      global.fetch = jest.fn(async (url) => {
        const href = String(url);
        if (href.includes('anthropic.com')) {
          return jsonResponse(claudeBody({ action: 'BUY', confidence: 70, reason: 'claude' }));
        }
        if (href.includes('deepseek.com') || href.includes('openrouter.ai')) {
          return jsonResponse(openaiBody({ action: 'BUY', confidence: 71, reason: 'compat' }));
        }
        throw new Error(`unexpected url ${href}`);
      });

      const claude = await getMixtureDecision(mixtureInput, { activeModel: 'claude' });
      expect(claude.providers[0].provider).toBe('anthropic');

      const deepseek = await getMixtureDecision(mixtureInput, { activeModel: 'deepseek' });
      expect(deepseek.providers[0].provider).toBe('deepseek');

      const openrouter = await getMixtureDecision(mixtureInput, { activeModel: 'openrouter' });
      expect(openrouter.providers[0].provider).toBe('openrouter');
    });

    test('parses JSON embedded in surrounding model text and defaults missing action to HOLD', async () => {
      mockGetInstances.mockResolvedValue([instance('gemini')]);
      mockPick.mockResolvedValue(instance('gemini'));
      mockGetQuorum.mockReturnValue(2);
      global.fetch = jest.fn(async () =>
        jsonResponse({
          candidates: [{ content: { parts: [{ text: 'note {"confidence": 61, "reason": "embedded"}' }] } }],
        }),
      );

      const result = await getMixtureDecision(mixtureInput, { activeModel: 'gemini' });
      expect(result.action).toBe('HOLD');
      expect(result.confidence).toBe(61);
    });

    test('skips instances without api keys', async () => {
      mockGetInstances.mockResolvedValue([instance('gemini', { api_key_encrypted: null })]);
      mockPick.mockResolvedValue(instance('gemini', { api_key_encrypted: null }));
      mockGetQuorum.mockReturnValue(2);

      const result = await getMixtureDecision(mixtureInput, { activeModel: 'gemini' });
      expect(result).toBeNull();
      expect(global.fetch).not.toHaveBeenCalled();
    });

    test('defaults unknown activeModel to gemini', async () => {
      mockGetInstances.mockResolvedValue([instance('gemini')]);
      mockPick.mockResolvedValue(instance('gemini'));
      mockGetQuorum.mockReturnValue(2);
      global.fetch = jest.fn(async () =>
        jsonResponse(geminiBody({ action: 'HOLD', confidence: 50, reason: 'default' })),
      );

      const result = await getMixtureDecision(mixtureInput, { activeModel: 'unknown-model' });
      expect(result.providers[0].provider).toBe('gemini');
    });
  });

  describe('coordinateAgents', () => {
    test('returns empty aggregation when no active agents exist', async () => {
      mockQuery.mockResolvedValue({ rows: [] });
      const result = await coordinateAgents('user-1', { useMessageQueue: false });
      expect(result.agents).toEqual({});
      expect(result.summary.totalAgents).toBe(0);
      expect(result.summary.overallSignal).toBe('NEUTRAL');
      expect(result.executionMetrics.agentsTotal).toBe(0);
    });

    test('falls back to default agents when the database query fails', async () => {
      mockQuery.mockRejectedValue(new Error('db down'));
      const result = await coordinateAgents('user-1', { symbol: 'ETH/USDT', timeframe: '4h' });
      expect(Object.keys(result.agents).length).toBe(15);
      expect(result.summary.successfulAgents).toBe(15);
      expect(result.executionMetrics.successRate).toBe(100);
    });

    test('records partial results when message queue publish fails for one agent', async () => {
      mockQuery.mockResolvedValue({
        rows: [
          { id: 'agent-1', name: 'TA', type: 'analysis', status: 'active' },
          { id: 'agent-4', name: 'Sentiment', type: 'analysis', status: 'idle' },
        ],
      });

      const mq = (await import('../../services/messageQueue.js')).messageQueue;
      mq.isConnected = true;
      mockPublish.mockImplementation(async (task) => {
        if (task.agentId === 'agent-4') {
          throw new Error('queue down');
        }
      });

      const result = await coordinateAgents('user-1', { useMessageQueue: true });
      expect(result.agents['agent-1'].status).toBe('success');
      expect(result.agents['agent-4'].status).toBe('error');
      expect(result.summary.successfulAgents).toBe(1);
      expect(result.executionMetrics.agentsFailed).toBe(0);
      mq.isConnected = false;
    });

    test('executes sequential layers for dependent agents', async () => {
      mockQuery.mockResolvedValue({
        rows: [
          { id: 'agent-1', name: 'TA', type: 'analysis', status: 'active' },
          { id: 'agent-2', name: 'Risk', type: 'analysis', status: 'active' },
        ],
      });

      const result = await coordinateAgents('user-1', { useMessageQueue: false });
      expect(result.agents['agent-1'].status).toBe('success');
      expect(result.agents['agent-2'].status).toBe('success');
    });
  });

  describe('scheduleAutomaticTraining', () => {
    test('returns not-due when decision count and weekly window are below threshold', async () => {
      const result = await scheduleAutomaticTraining('user-1');
      expect(result.scheduled).toBe(false);
      expect(result.reason).toBe('Training not needed yet');
    });

    test('schedules sessions when weekly training is due', async () => {
      const realNow = Date.now;
      Date.now = () => realNow() + 8 * 24 * 60 * 60 * 1000;
      mockQuery
        .mockResolvedValueOnce({
          rows: [{ id: 'a1', name: 'Weak Agent', accuracy: 40, total_decisions: 10 }],
        })
        .mockResolvedValueOnce({
          rows: [{ id: 's1', agent_id: 'a1', status: 'pending' }],
        });

      try {
        const result = await scheduleAutomaticTraining();
        expect(result.scheduled).toBe(true);
        expect(result.sessionsCreated).toBe(1);
        expect(result.agents).toEqual(['Weak Agent']);
      } finally {
        Date.now = realNow;
      }
    });

    test('returns fetch failure when due but agent query throws', async () => {
      const realNow = Date.now;
      Date.now = () => realNow() + 8 * 24 * 60 * 60 * 1000;
      mockQuery.mockRejectedValue(new Error('cannot list agents'));
      try {
        const result = await scheduleAutomaticTraining();
        expect(result).toEqual({ scheduled: false, reason: 'Could not fetch agents' });
      } finally {
        Date.now = realNow;
      }
    });

    test('returns no-agents-needed when due and the candidate list is empty', async () => {
      for (let i = 0; i < 100; i += 1) {
        mockQuery.mockResolvedValue({ rows: [] });
        const result = await scheduleAutomaticTraining();
        if (i < 99 && result.reason === 'Training not needed yet') {
          continue;
        }
        if (result.reason === 'No agents need training') {
          expect(result.scheduled).toBe(false);
          return;
        }
      }
      throw new Error('expected no-agents-needed after 100 decisions');
    });
  });

  describe('triggerTrainingSession', () => {
    test('creates sessions for selected enabled agents', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [{ id: 'ag-1', name: 'A1' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'sess-1', agent_id: 'ag-1' }] });

      const result = await triggerTrainingSession(['ag-1'], 'supervised');
      expect(result.success).toBe(true);
      expect(result.sessionsCreated).toBe(1);
      expect(mockQuery.mock.calls[0][1]).toEqual([['ag-1']]);
    });

    test('creates sessions for all low-accuracy agents when none are selected', async () => {
      mockQuery
        .mockResolvedValueOnce({
          rows: [
            { id: 'ag-2', name: 'A2' },
            { id: 'ag-3', name: 'A3' },
          ],
        })
        .mockResolvedValueOnce({ rows: [{ id: 'sess-2' }] })
        .mockRejectedValueOnce(new Error('insert failed'));

      const result = await triggerTrainingSession(null, 'reinforcement');
      expect(result.success).toBe(true);
      expect(result.sessionsCreated).toBe(1);
    });

    test('rethrows when the agent lookup query fails', async () => {
      mockQuery.mockRejectedValue(new Error('lookup failed'));
      await expect(triggerTrainingSession(['x'])).rejects.toThrow('lookup failed');
    });
  });
});
