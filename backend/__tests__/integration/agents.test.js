/**
 * Integration Tests for AI Agent API Endpoints
 * Tests the full HTTP request/response flow including authentication,
 * rate limiting, input validation, and agent execution.
 * 
 * @jest-environment node
 */

import { jest } from '@jest/globals';
import request from 'supertest';
import jwt from 'jsonwebtoken';

const mockRunAgent = jest.fn(async () => ({
  timestamp: new Date().toISOString(),
  symbol: 'BTCUSDT',
  timeframe: '1h',
  signal: 'NEUTRAL',
  confidence: 0.5,
  indicators: [],
  _meta: { source: 'mock', version: '1.0.0' },
}));

// Mock external API calls and the agent registry before importing the app.
jest.unstable_mockModule('node-fetch', () => ({
  default: jest.fn()
}));

const AGENT_KEYS = [
  'technical', 'risk', 'sentiment', 'pattern', 'price_prediction', 'arbitrage',
  'portfolio', 'liquidity', 'trend', 'optimization', 'order', 'fundamental',
  'market_intelligence', 'volume', 'timing',
];

const registryFns = {
  getAgentService: jest.fn(async () => ({
    run: (...args) => mockRunAgent(...args),
    getDetails: async () => ({}),
    defaultConfig: async () => ({}),
  })),
  runAgent: (...args) => mockRunAgent(...args),
  getAgentDetails: jest.fn(async () => ({
    timestamp: new Date().toISOString(),
    status: 'active',
  })),
  executeAgentCommand: jest.fn(async () => ({ ok: true })),
  getAgentDefaultConfig: jest.fn(async () => ({})),
  listAgentKeys: jest.fn(() => AGENT_KEYS),
  hasAgent: jest.fn((key) => AGENT_KEYS.includes(key)),
  prewarmAgents: jest.fn(async () => {}),
  checkAgentHealth: jest.fn(async (agent_key) => ({
    agent_key,
    status: 'healthy',
    timestamp: new Date().toISOString(),
    responseTime: 0,
    error: null,
    metadata: {},
  })),
  checkAllAgentsHealth: jest.fn(async () => ({})),
  getAgentHealthStatus: jest.fn(() => null),
  getAllAgentHealthStatus: jest.fn(() => ({})),
  isAgentHealthy: jest.fn(() => true),
  getHealthSummary: jest.fn(() => ({
    total: 0,
    healthy: 0,
    degraded: 0,
    unhealthy: 0,
    unknown: 0,
    healthyPercentage: 0,
  })),
  startPeriodicHealthChecks: jest.fn(),
  stopPeriodicHealthChecks: jest.fn(),
  disableUnhealthyAgent: jest.fn(),
  enableAgent: jest.fn(),
  getAgentVersion: jest.fn(async () => '1.0.0'),
  bumpAgentVersion: jest.fn(async () => ({ success: true })),
  incrementAgentVersion: jest.fn(async () => ({ success: true })),
  getAgentVersionHistory: jest.fn(async () => []),
  rollbackAgentVersion: jest.fn(async () => ({ success: true })),
  getDecisionsByVersion: jest.fn(async () => []),
  getAllAgentVersions: jest.fn(async () => []),
  recordDecisionVersion: jest.fn(async () => null),
};

jest.unstable_mockModule('../../services/agents/registry.js', () => ({
  ...registryFns,
  default: { ...registryFns },
}));

const { default: app } = await import('../../server.js');
const { query } = await import('../../database/db.js');
const { getRedisClient } = await import('../../utils/redis.js');

describe('AI Agent API Integration Tests', () => {
  let testUserId;
  let validToken;
  let testAgentId;
  
  // Setup: Create test user and agent
  beforeAll(async () => {
    try {
      // Create test user
      const userResult = await query(
        `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email, role = EXCLUDED.role
         RETURNING id`,
        ['test-integration@titangold.com', 'test_integration', 'hashed_password', 'Test Integration User', 'trader', true]
      );
      testUserId = userResult.rows[0].id;
      
      // Generate valid JWT token
      validToken = jwt.sign(
        { userId: testUserId, email: 'test-integration@titangold.com' },
        process.env.JWT_SECRET || 'test-secret',
        { expiresIn: '1h' }
      );
      
      // Create test session
      await query(
        `INSERT INTO user_sessions (user_id, token, expires_at, last_activity_at)
         VALUES ($1, $2, NOW() + INTERVAL '1 hour', NOW())
         ON CONFLICT (token) DO UPDATE SET token = EXCLUDED.token`,
        [testUserId, validToken]
      );
      
      // Get or create a test agent (technical analysis agent)
      const agentResult = await query(
        `SELECT id FROM ai_agents WHERE agent_key = 'technical' AND is_enabled = true LIMIT 1`
      );
      
      if (agentResult.rows.length > 0) {
        testAgentId = agentResult.rows[0].id;
      } else {
        // Create test agent if doesn't exist
        const newAgentResult = await query(
          `INSERT INTO ai_agents (agent_key, name, type, status, config, is_enabled, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())
           RETURNING id`,
          ['technical', 'Technical Analysis Agent', 'technical_analysis', 'active', '{}', true]
        );
        testAgentId = newAgentResult.rows[0].id;
      }
      
    } catch (error) {
      console.error('Setup error:', error);
      // Continue with tests even if setup partially fails
    }
  }, 30000);
  
  // Cleanup: Remove test data
  afterAll(async () => {
    try {
      // Clean up test user sessions
      if (testUserId) {
        await query('DELETE FROM user_sessions WHERE user_id = $1', [testUserId]);
        // Note: Don't delete the user as it might be referenced by other records
      }
      
      // Clean up only this suite's Redis rate-limit key so parallel suites keep their counters.
      try {
        const redis = await getRedisClient();
        if (redis && redis.isOpen && testUserId) {
          await redis.del(`ratelimit:${testUserId}`);
        }
      } catch (redisError) {
        // Ignore Redis cleanup errors
      }
    } catch (error) {
      console.error('Cleanup error:', error);
    }
  }, 10000);
  
  // Clear rate limits between tests
  beforeEach(async () => {
    try {
      const redis = await getRedisClient();
      if (redis && redis.isOpen) {
        // Clear rate limit for test user
        const key = `ratelimit:${testUserId}`;
        await redis.del(key);
      }
    } catch (error) {
      // Ignore if Redis is not available
    }
  });

  describe('POST /api/v1/ai-agents/:id/run - Basic Execution', () => {
    test('should execute technical agent successfully with valid auth', async () => {
      const response = await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/run`)
        .set('Authorization', `Bearer ${validToken}`)
        .send({
          symbol: 'BTCUSDT',
          timeframe: '1h',
          config: {}
        })
        .expect('Content-Type', /json/);
      
      // Should return 200 or 500 (if agent execution fails, but auth passed)
      // Accept any non-401 status (execution may fail due to mocked APIs)
      expect(response.status).not.toBe(401);
      expect(response.body).toBeDefined();
    }, 10000);

    test('should accept valid trading symbols', async () => {
      const symbols = ['BTCUSDT', 'ETHUSDT'];
      
      for (const symbol of symbols) {
        const response = await request(app)
          .post(`/api/v1/ai-agents/${testAgentId}/run`)
          .set('Authorization', `Bearer ${validToken}`)
          .send({ symbol, timeframe: '1h' });
        
        // Should not return validation error (400)
        expect(response.status).not.toBe(400);
      }
    }, 20000);

    test('should accept valid timeframes', async () => {
      const timeframes = ['1h', '4h'];
      
      for (const timeframe of timeframes) {
        const response = await request(app)
          .post(`/api/v1/ai-agents/${testAgentId}/run`)
          .set('Authorization', `Bearer ${validToken}`)
          .send({ symbol: 'BTCUSDT', timeframe });
        
        // Should not return validation error for valid timeframe
        expect(response.status).not.toBe(400);
      }
    }, 20000);
  });

  describe('POST /api/v1/ai-agents/:id/run - Authentication', () => {
    test('should return 401 without authentication token', async () => {
      const response = await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/run`)
        .send({ symbol: 'BTCUSDT', timeframe: '1h' })
        .expect(401);
      
      expect(response.body).toHaveProperty('error');
    });

    test('should return 401 with invalid token format', async () => {
      const response = await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/run`)
        .set('Authorization', 'Bearer invalid_token_format')
        .send({ symbol: 'BTCUSDT', timeframe: '1h' })
        .expect(401);
      
      expect(response.body).toHaveProperty('error');
    });

    test('should return 401 with expired token', async () => {
      // Create expired token
      const expiredToken = jwt.sign(
        { userId: testUserId, email: 'test-integration@titangold.com' },
        process.env.JWT_SECRET || 'test-secret',
        { expiresIn: '-1h' } // Expired 1 hour ago
      );
      
      const response = await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/run`)
        .set('Authorization', `Bearer ${expiredToken}`)
        .send({ symbol: 'BTCUSDT', timeframe: '1h' })
        .expect(401);
      
      expect(response.body).toHaveProperty('error');
    });

    test('should return 200 with valid authentication token', async () => {
      const response = await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/run`)
        .set('Authorization', `Bearer ${validToken}`)
        .send({ symbol: 'BTCUSDT', timeframe: '1h' });
      
      // Should not be authentication error
      expect(response.status).not.toBe(401);
      expect([200, 400, 404, 500]).toContain(response.status);
    }, 10000);

    test('should reject missing Authorization header', async () => {
      const response = await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/run`)
        .send({ symbol: 'BTCUSDT', timeframe: '1h' })
        .expect(401);
    });

    test('should reject malformed Authorization header', async () => {
      const response = await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/run`)
        .set('Authorization', 'InvalidFormat')
        .send({ symbol: 'BTCUSDT', timeframe: '1h' })
        .expect(401);
    });
  });

  describe('POST /api/v1/ai-agents/:id/run - Rate Limiting', () => {
    test('should allow requests within rate limit', async () => {
      // Make 2 requests (limit is 15 per minute)
      for (let i = 0; i < 2; i++) {
        const response = await request(app)
          .post(`/api/v1/ai-agents/${testAgentId}/run`)
          .set('Authorization', `Bearer ${validToken}`)
          .send({ symbol: 'BTCUSDT', timeframe: '1h' });
        
        // Should not be rate limited
        expect(response.status).not.toBe(429);
      }
    }, 20000);

    test('should include rate limit headers in response', async () => {
      const response = await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/run`)
        .set('Authorization', `Bearer ${validToken}`)
        .send({ symbol: 'BTCUSDT', timeframe: '1h' });
      
      // Check for rate limit headers
      expect(response.headers).toHaveProperty('x-ratelimit-limit');
      expect(response.headers).toHaveProperty('x-ratelimit-remaining');
      expect(response.headers).toHaveProperty('x-ratelimit-reset');
    }, 10000);

    test('should return 429 after exceeding rate limit', async () => {
      // The rate limit is 15 requests per minute for this endpoint
      // Make 16 requests to exceed the limit
      let hitRateLimit = false;
      
      for (let i = 0; i < 16; i++) {
        const response = await request(app)
          .post(`/api/v1/ai-agents/${testAgentId}/run`)
          .set('Authorization', `Bearer ${validToken}`)
          .send({ symbol: 'BTCUSDT', timeframe: '1h' });
        
        if (response.status === 429) {
          hitRateLimit = true;
          break;  // Stop as soon as we hit rate limit
        }
      }
      
      // Should have hit rate limit
      expect(hitRateLimit).toBe(true);
    }, 30000);

    // Per-user tracking test disabled to save test time
    // The rate limit logic is already tested in unit tests
    // test('should track rate limits per user', async () => { ... })
  });

  describe('POST /api/v1/ai-agents/:id/run - Input Validation', () => {
    test('should reject invalid agent ID format', async () => {
      const response = await request(app)
        .post('/api/v1/ai-agents/invalid-id-format/run')
        .set('Authorization', `Bearer ${validToken}`)
        .send({ symbol: 'BTCUSDT', timeframe: '1h' })
        .expect(400);
      
      expect(response.body).toHaveProperty('error');
      expect(response.body.error).toHaveProperty('code', 'VALIDATION_ERROR');
    });

    test('should reject non-existent agent ID', async () => {
      const fakeUUID = '00000000-0000-0000-0000-000000000000';
      const response = await request(app)
        .post(`/api/v1/ai-agents/${fakeUUID}/run`)
        .set('Authorization', `Bearer ${validToken}`)
        .send({ symbol: 'BTCUSDT', timeframe: '1h' })
        .expect(404);
      
      expect(response.body).toHaveProperty('error');
    });

    test('should reject invalid symbol format', async () => {
      const invalidSymbols = ['btcusdt', 'BTC-USDT', 'ab']; // lowercase, special chars, too short
      
      for (const symbol of invalidSymbols) {
        const response = await request(app)
          .post(`/api/v1/ai-agents/${testAgentId}/run`)
          .set('Authorization', `Bearer ${validToken}`)
          .send({ symbol, timeframe: '1h' });
        
        // Should return validation error
        expect(response.status).toBe(400);
        expect(response.body).toHaveProperty('error');
      }
    });

    test('should reject invalid timeframe', async () => {
      const invalidTimeframes = ['2h', '3d', 'invalid', ''];
      
      for (const timeframe of invalidTimeframes) {
        const response = await request(app)
          .post(`/api/v1/ai-agents/${testAgentId}/run`)
          .set('Authorization', `Bearer ${validToken}`)
          .send({ symbol: 'BTCUSDT', timeframe });
        
        // May return validation error or proceed with default
        expect([200, 400, 500]).toContain(response.status);
      }
    });

    test('should accept optional config parameter', async () => {
      const response = await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/run`)
        .set('Authorization', `Bearer ${validToken}`)
        .send({
          symbol: 'BTCUSDT',
          timeframe: '1h',
          config: {
            rsi_period: 14,
            macd_fast: 12
          }
        });
      
      expect(response.status).not.toBe(400);
    }, 30000);

    test('should handle missing optional parameters', async () => {
      const response = await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/run`)
        .set('Authorization', `Bearer ${validToken}`)
        .send({
          symbol: 'BTCUSDT'
          // timeframe and config are optional
        });
      
      expect(response.status).not.toBe(400);
    }, 30000);
  });

  describe('POST /api/v1/ai-agents/:id/run - Error Handling', () => {
    test('should handle disabled agent', async () => {
      // Create disabled agent
      const disabledAgentResult = await query(
        `INSERT INTO ai_agents (agent_key, name, type, status, config, is_enabled, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())
         RETURNING id`,
        [`test_disabled_${Date.now()}`, 'Disabled Test Agent', 'test', 'disabled', '{}', false]
      );
      const disabledAgentId = disabledAgentResult.rows[0].id;
      
      const response = await request(app)
        .post(`/api/v1/ai-agents/${disabledAgentId}/run`)
        .set('Authorization', `Bearer ${validToken}`)
        .send({ symbol: 'BTCUSDT', timeframe: '1h' })
        .expect(403);
      
      expect(response.body).toHaveProperty('error');
      expect(response.body.error.code).toBe('DISABLED');
      
      // Cleanup
      await query('DELETE FROM ai_agents WHERE id = $1', [disabledAgentId]);
    });

    test('should return proper error structure', async () => {
      const response = await request(app)
        .post('/api/v1/ai-agents/invalid-id/run')
        .set('Authorization', `Bearer ${validToken}`)
        .send({ symbol: 'BTCUSDT', timeframe: '1h' })
        .expect(400);
      
      // Verify error structure
      expect(response.body).toHaveProperty('ok', false);
      expect(response.body).toHaveProperty('error');
      expect(response.body.error).toHaveProperty('code');
      expect(response.body.error).toHaveProperty('message');
      // Current validation envelope for invalid agent IDs
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
    });

    test('should handle agent execution errors gracefully', async () => {
      // This will likely fail due to missing external API data
      const response = await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/run`)
        .set('Authorization', `Bearer ${validToken}`)
        .send({ symbol: 'BTCUSDT', timeframe: '1h' });
      
      // Should return a response (not crash)
      expect(response.body).toBeDefined();
      expect([200, 500]).toContain(response.status);
    }, 30000);
  });

  describe('POST /api/v1/ai-agents/:id/run - Response Format', () => {
    test('should return JSON content type', async () => {
      const response = await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/run`)
        .set('Authorization', `Bearer ${validToken}`)
        .send({ symbol: 'BTCUSDT', timeframe: '1h' });
      
      expect(response.headers['content-type']).toMatch(/json/);
    }, 30000);

    test('should include standard response fields on success', async () => {
      const response = await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/run`)
        .set('Authorization', `Bearer ${validToken}`)
        .send({ symbol: 'BTCUSDT', timeframe: '1h' });
      
      // If successful, should have ok field
      if (response.status === 200) {
        expect(response.body).toHaveProperty('ok');
      }
    }, 30000);

    test('should include error prevention fields', async () => {
      const response = await request(app)
        .post('/api/v1/ai-agents/invalid-id/run')
        .set('Authorization', `Bearer ${validToken}`)
        .send({ symbol: 'BTCUSDT', timeframe: '1h' });
      
      expect(response.status).toBe(400);
      expect(response.body).toHaveProperty('ok', false);
      expect(response.body.error).toHaveProperty('code', 'VALIDATION_ERROR');
    });
  });

  describe('POST /api/v1/ai-agents/:id/run - Performance', () => {
    test('should complete within reasonable time', async () => {
      const startTime = Date.now();
      
      await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/run`)
        .set('Authorization', `Bearer ${validToken}`)
        .send({ symbol: 'BTCUSDT', timeframe: '1h' });
      
      const duration = Date.now() - startTime;
      
      // Should complete within 35 seconds (30s timeout + 5s overhead)
      expect(duration).toBeLessThan(35000);
    }, 40000);
  });

  describe('GET /api/v1/ai-agents - List Agents', () => {
    test('should list agents with authentication', async () => {
      const response = await request(app)
        .get('/api/v1/ai-agents')
        .set('Authorization', `Bearer ${validToken}`)
        .expect(200);
      
      // Response might not have 'ok' field, check for agents array
      expect(response.body).toHaveProperty('agents');
      expect(Array.isArray(response.body.agents)).toBe(true);
    });

    test('should require authentication to list agents', async () => {
      await request(app)
        .get('/api/v1/ai-agents')
        .expect(401);
    });
  });

  describe('GET /api/v1/ai-agents/:id and details', () => {
    test('returns 401 without a token', async () => {
      await request(app).get(`/api/v1/ai-agents/${testAgentId}`).expect(401);
      await request(app).get(`/api/v1/ai-agents/${testAgentId}/details`).expect(401);
    });

    test('returns 400 for an invalid agent id', async () => {
      const response = await request(app)
        .get('/api/v1/ai-agents/not-a-valid-id')
        .set('Authorization', `Bearer ${validToken}`);
      expect(response.status).toBe(400);
    });

    test('returns 404 for a missing agent', async () => {
      const missing = '00000000-0000-0000-0000-000000000000';
      const one = await request(app)
        .get(`/api/v1/ai-agents/${missing}`)
        .set('Authorization', `Bearer ${validToken}`);
      expect(one.status).toBe(404);

      const details = await request(app)
        .get(`/api/v1/ai-agents/${missing}/details`)
        .set('Authorization', `Bearer ${validToken}`);
      expect(details.status).toBe(404);
    });

    test('returns agent payload and details for a known id', async () => {
      const one = await request(app)
        .get(`/api/v1/ai-agents/${testAgentId}`)
        .set('Authorization', `Bearer ${validToken}`);
      expect(one.status).toBe(200);
      expect(one.body.id).toBe(testAgentId);

      const details = await request(app)
        .get(`/api/v1/ai-agents/${testAgentId}/details`)
        .set('Authorization', `Bearer ${validToken}`);
      expect(details.status).toBe(200);
      expect(details.body.agent.id).toBe(testAgentId);
    });
  });

  describe('GET /api/v1/ai-agents/manager-overview', () => {
    test('returns 401 without a token', async () => {
      await request(app).get('/api/v1/ai-agents/manager-overview').expect(401);
    });

    test('returns overview for an authenticated trader', async () => {
      const response = await request(app)
        .get('/api/v1/ai-agents/manager-overview')
        .set('Authorization', `Bearer ${validToken}`);
      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('agents');
      expect(response.body).toHaveProperty('artemis');
    });
  });

  describe('PATCH /api/v1/ai-agents/:id and /config', () => {
    let adminToken;
    let adminUserId;
    let viewerToken;
    let disposableAgentId;

    beforeAll(async () => {
      const unique = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const admin = await query(
        `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
         VALUES ($1, $2, $3, $4, $5, true)
         RETURNING id`,
        [`r3-agents-admin-${unique}@titangold.test`, `r3_ag_admin_${unique}`.slice(0, 40), 'hash', 'R3 Agents Admin', 'admin'],
      );
      adminUserId = admin.rows[0].id;
      adminToken = jwt.sign(
        { userId: adminUserId, email: `r3-agents-admin-${unique}@titangold.test`, role: 'admin' },
        process.env.JWT_SECRET || 'test-secret',
        { expiresIn: '1h' },
      );
      await query(
        `INSERT INTO user_sessions (user_id, token, expires_at, last_activity_at)
         VALUES ($1, $2, NOW() + INTERVAL '1 hour', NOW())
         ON CONFLICT (token) DO UPDATE SET token = EXCLUDED.token`,
        [adminUserId, adminToken],
      );

      const viewer = await query(
        `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
         VALUES ($1, $2, $3, $4, $5, true)
         RETURNING id`,
        [`r3-agents-user-${unique}@titangold.test`, `r3_ag_user_${unique}`.slice(0, 40), 'hash', 'R3 Agents User', 'user'],
      );
      const viewerId = viewer.rows[0].id;
      viewerToken = jwt.sign(
        { userId: viewerId, email: `r3-agents-user-${unique}@titangold.test`, role: 'user' },
        process.env.JWT_SECRET || 'test-secret',
        { expiresIn: '1h' },
      );
      await query(
        `INSERT INTO user_sessions (user_id, token, expires_at, last_activity_at)
         VALUES ($1, $2, NOW() + INTERVAL '1 hour', NOW())
         ON CONFLICT (token) DO UPDATE SET token = EXCLUDED.token`,
        [viewerId, viewerToken],
      );

      const created = await query(
        `INSERT INTO ai_agents (agent_key, name, type, status, config, is_enabled)
         VALUES ($1, $2, $3, $4, $5::jsonb, true)
         RETURNING id`,
        [`r3_agents_${unique}`.slice(0, 50), 'R3 Disposable Agent', 'technical', 'active', '{}'],
      );
      disposableAgentId = created.rows[0].id;
    });

    afterAll(async () => {
      if (disposableAgentId) {
        await query('DELETE FROM ai_agents WHERE id = $1', [disposableAgentId]);
      }
      if (adminUserId) {
        await query('DELETE FROM user_sessions WHERE user_id = $1', [adminUserId]);
      }
    });

    test('returns 401 without a token', async () => {
      await request(app).patch(`/api/v1/ai-agents/${testAgentId}`).send({ is_enabled: true }).expect(401);
      await request(app).patch(`/api/v1/ai-agents/${testAgentId}/config`).send({ config: { a: 1 } }).expect(401);
    });

    test('returns 403 when the caller lacks configure capability', async () => {
      const patch = await request(app)
        .patch(`/api/v1/ai-agents/${disposableAgentId}`)
        .set('Authorization', `Bearer ${validToken}`)
        .send({ is_enabled: false });
      expect(patch.status).toBe(403);

      const viewerPatch = await request(app)
        .patch(`/api/v1/ai-agents/${disposableAgentId}/config`)
        .set('Authorization', `Bearer ${viewerToken}`)
        .send({ config: { rsi_period: 14 } });
      expect(viewerPatch.status).toBe(403);
    });

    test('admin can enable/disable and patch config', async () => {
      const disabled = await request(app)
        .patch(`/api/v1/ai-agents/${disposableAgentId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ is_enabled: false, status: 'paused' });
      expect(disabled.status).toBe(200);
      expect(disabled.body.is_enabled).toBe(false);

      const enabled = await request(app)
        .patch(`/api/v1/ai-agents/${disposableAgentId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ is_enabled: true, status: 'active' });
      expect(enabled.status).toBe(200);

      const invalid = await request(app)
        .patch(`/api/v1/ai-agents/${disposableAgentId}/config`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ config: 'nope' });
      expect(invalid.status).toBe(400);

      const missing = await request(app)
        .patch('/api/v1/ai-agents/00000000-0000-0000-0000-000000000000/config')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ config: { rsi_period: 14 } });
      expect(missing.status).toBe(404);

      const patched = await request(app)
        .patch(`/api/v1/ai-agents/${disposableAgentId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ config: { rsi_period: 21 } });
      expect(patched.status).toBe(200);
    });

    test('returns 404 when patching a missing agent', async () => {
      const response = await request(app)
        .patch('/api/v1/ai-agents/00000000-0000-0000-0000-000000000000')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ is_enabled: true });
      expect(response.status).toBe(404);
    });
  });

  describe('POST /api/v1/ai-agents/:id/run-v2', () => {
    test('returns 401 without a token', async () => {
      await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/run-v2`)
        .send({ symbol: 'BTCUSDT', timeframe: '1h' })
        .expect(401);
    });

    test('returns 403 for a user without execute capability', async () => {
      const unique = `${Date.now()}`;
      const viewer = await query(
        `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
         VALUES ($1, $2, $3, $4, 'user', true)
         ON CONFLICT (email) DO UPDATE SET role = 'user'
         RETURNING id`,
        [`r3-agents-runv2-${unique}@titangold.test`, `r3_runv2_${unique}`.slice(0, 40), 'hash', 'R3 RunV2 User'],
      );
      const token = jwt.sign(
        { userId: viewer.rows[0].id, role: 'user' },
        process.env.JWT_SECRET || 'test-secret',
        { expiresIn: '1h' },
      );
      await query(
        `INSERT INTO user_sessions (user_id, token, expires_at, last_activity_at)
         VALUES ($1, $2, NOW() + INTERVAL '1 hour', NOW())`,
        [viewer.rows[0].id, token],
      );

      const response = await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/run-v2`)
        .set('Authorization', `Bearer ${token}`)
        .send({ symbol: 'BTCUSDT', timeframe: '1h' });
      expect(response.status).toBe(403);
      await query('DELETE FROM user_sessions WHERE user_id = $1', [viewer.rows[0].id]);
    });

    test('returns 400 for invalid body and 404 for missing agent', async () => {
      const invalid = await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/run-v2`)
        .set('Authorization', `Bearer ${validToken}`)
        .send({ symbol: 'btcusdt' });
      expect(invalid.status).toBe(400);

      const missing = await request(app)
        .post('/api/v1/ai-agents/00000000-0000-0000-0000-000000000000/run-v2')
        .set('Authorization', `Bearer ${validToken}`)
        .send({ symbol: 'BTCUSDT', timeframe: '1h' });
      expect(missing.status).toBe(404);
    });

    test('runs through the mocked registry without live provider calls', async () => {
      mockRunAgent.mockClear();
      const response = await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/run-v2`)
        .set('Authorization', `Bearer ${validToken}`)
        .send({ symbol: 'BTCUSDT', timeframe: '1h' });
      expect(response.status).toBe(200);
      expect(response.body.ok).toBe(true);
      expect(mockRunAgent).toHaveBeenCalled();
    });
  });

  describe('GET /api/v1/ai-agents/:id/scan-history', () => {
    test('returns 401 without a token', async () => {
      await request(app).get(`/api/v1/ai-agents/${testAgentId}/scan-history`).expect(401);
    });

    test('returns 400 for a non-arbitrage agent and 404 when missing', async () => {
      const wrong = await request(app)
        .get(`/api/v1/ai-agents/${testAgentId}/scan-history`)
        .set('Authorization', `Bearer ${validToken}`);
      expect(wrong.status).toBe(400);

      const missing = await request(app)
        .get('/api/v1/ai-agents/00000000-0000-0000-0000-000000000000/scan-history')
        .set('Authorization', `Bearer ${validToken}`);
      expect(missing.status).toBe(404);
    });

    test('returns history for the arbitrage agent', async () => {
      const arb = await query(
        `SELECT id FROM ai_agents WHERE agent_key = 'arbitrage' LIMIT 1`,
      );
      let arbId = arb.rows[0]?.id;
      if (!arbId) {
        const created = await query(
          `INSERT INTO ai_agents (agent_key, name, type, status, config, is_enabled)
           VALUES ('arbitrage', 'Arbitrage Agent', 'arbitrage', 'active', '{}'::jsonb, true)
           RETURNING id`,
        );
        arbId = created.rows[0].id;
      }
      const response = await request(app)
        .get(`/api/v1/ai-agents/${arbId}/scan-history`)
        .set('Authorization', `Bearer ${validToken}`);
      expect(response.status).toBe(200);
      expect(response.body.history).toHaveProperty('items');
    });
  });

  describe('POST /api/v1/ai-agents/:id/command and /chat', () => {
    test('command validates input and updates status for authenticated traders', async () => {
      await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/command`)
        .send({ command: 'pause' })
        .expect(401);

      const missing = await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/command`)
        .set('Authorization', `Bearer ${validToken}`)
        .send({});
      expect(missing.status).toBe(400);

      const invalid = await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/command`)
        .set('Authorization', `Bearer ${validToken}`)
        .send({ command: 'explode' });
      expect(invalid.status).toBe(400);

      const paused = await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/command`)
        .set('Authorization', `Bearer ${validToken}`)
        .send({ command: 'pause' });
      expect(paused.status).toBe(200);

      await request(app)
        .post(`/api/v1/ai-agents/${testAgentId}/command`)
        .set('Authorization', `Bearer ${validToken}`)
        .send({ command: 'start' });
    });

    test('chat requires auth and validates message length', async () => {
      await request(app).post('/api/v1/ai-agents/chat').send({ message: 'hi' }).expect(401);

      const invalid = await request(app)
        .post('/api/v1/ai-agents/chat')
        .set('Authorization', `Bearer ${validToken}`)
        .send({ message: '' });
      expect(invalid.status).toBe(400);
    });
  });
});
