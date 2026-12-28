/**
 * Liquidity agent route integration tests.
 *
 * @jest-environment node
 */

import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../../server.js';
import { query } from '../../database/db.js';

const LIQUIDITY_DDL = `
CREATE TABLE IF NOT EXISTS agent_settings_liquidity (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    enabled BOOLEAN DEFAULT true,
    mode VARCHAR(10) DEFAULT 'demo',
    symbols TEXT[] DEFAULT ARRAY['BTCUSDT'],
    depth_levels DECIMAL[] DEFAULT ARRAY[0.1, 0.5, 1.0, 2.0],
    slippage_thresholds JSONB DEFAULT '{}'::jsonb,
    alert_rules JSONB DEFAULT '{}'::jsonb,
    integrations JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW(),
    UNIQUE(user_id)
);
CREATE TABLE IF NOT EXISTS agent_runs_liquidity (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    symbol VARCHAR(20) NOT NULL,
    started_at TIMESTAMP DEFAULT NOW(),
    finished_at TIMESTAMP,
    status VARCHAR(20) DEFAULT 'running',
    liquidity_score DECIMAL(5,2),
    risk_level VARCHAR(10),
    orderbook_snapshot JSONB,
    liquidity_metrics JSONB DEFAULT '{}'::jsonb,
    slippage_metrics JSONB DEFAULT '{}'::jsonb,
    capital_flow JSONB DEFAULT '{}'::jsonb,
    alerts_triggered JSONB DEFAULT '[]'::jsonb,
    created_at TIMESTAMP DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS agent_metrics_liquidity (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    total_scans INTEGER DEFAULT 0,
    active_hours DECIMAL(10,2) DEFAULT 0,
    avg_liquidity_score DECIMAL(5,2),
    avg_spread DECIMAL(8,6),
    avg_depth_100k DECIMAL(15,2),
    last_scan_at TIMESTAMP
);
`;

describe('Liquidity agent routes', () => {
  const unique = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const email = `r3-liquidity-${unique}@titangold.test`;
  let userId;
  let token;

  beforeAll(async () => {
    const statements = LIQUIDITY_DDL.split(';').map((s) => s.trim()).filter(Boolean);
    for (const statement of statements) {
      await query(statement);
    }

    const user = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, $3, $4, $5, true)
       RETURNING id`,
      [email, `r3_liq_${unique}`.slice(0, 40), 'hash', 'R3 Liquidity', 'trader'],
    );
    userId = user.rows[0].id;
    token = jwt.sign(
      { userId, email, role: 'trader' },
      process.env.JWT_SECRET || 'test',
      { expiresIn: '1h' },
    );
    await query(
      `INSERT INTO user_sessions (user_id, token, expires_at, last_activity_at)
       VALUES ($1, $2, NOW() + INTERVAL '1 hour', NOW())
       ON CONFLICT (token) DO UPDATE SET token = EXCLUDED.token`,
      [userId, token],
    );
  });

  afterAll(async () => {
    if (userId) {
      await query('DELETE FROM agent_runs_liquidity WHERE user_id = $1', [userId]).catch(() => {});
      await query('DELETE FROM agent_metrics_liquidity WHERE user_id = $1', [userId]).catch(() => {});
      await query('DELETE FROM agent_settings_liquidity WHERE user_id = $1', [userId]).catch(() => {});
      await query('DELETE FROM user_sessions WHERE user_id = $1', [userId]);
    }
  });

  test('rejects unauthenticated access', async () => {
    await request(app).get('/api/v1/agents/liquidity/status').expect(401);
    await request(app).post('/api/v1/agents/liquidity/run').send({ symbol: 'BTCUSDT' }).expect(401);
    await request(app).get('/api/v1/agents/liquidity/settings').expect(401);
  });

  test('GET /status returns default inactive settings when none exist', async () => {
    const res = await request(app)
      .get('/api/v1/agents/liquidity/status')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(false);
    expect(res.body.status).toBe('inactive');
  });

  test('GET /settings returns defaults before configuration', async () => {
    const res = await request(app)
      .get('/api/v1/agents/liquidity/settings')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.settings.enabled).toBe(false);
    expect(res.body.settings.symbols).toContain('BTCUSDT');
  });

  test('POST /settings inserts then merges updates', async () => {
    const created = await request(app)
      .post('/api/v1/agents/liquidity/settings')
      .set('Authorization', `Bearer ${token}`)
      .send({
        enabled: false,
        mode: 'demo',
        symbols: ['BTCUSDT'],
        slippageThresholds: { low: 0.1 },
        alertRules: { liquidityDrop: { enabled: true, threshold: 40 } },
        integrations: { dashboard: true },
      });
    expect(created.status).toBe(200);
    expect(created.body.success).toBe(true);

    const updated = await request(app)
      .post('/api/v1/agents/liquidity/settings')
      .set('Authorization', `Bearer ${token}`)
      .send({
        enabled: true,
        symbols: ['ETHUSDT'],
        depthLevels: [0.2, 1],
        slippageThresholds: { high: 1.2 },
        alertRules: { spreadWiden: { enabled: true } },
        integrations: { telegram: false },
      });
    expect(updated.status).toBe(200);

    const settings = await request(app)
      .get('/api/v1/agents/liquidity/settings')
      .set('Authorization', `Bearer ${token}`);
    expect(settings.body.settings.enabled).toBe(true);
    expect(settings.body.settings.symbols).toContain('ETHUSDT');
  });

  test('GET /status reflects enabled settings and last run', async () => {
    await query(
      `INSERT INTO agent_runs_liquidity (user_id, symbol, status, liquidity_score, risk_level, finished_at, alerts_triggered)
       VALUES ($1, 'BTCUSDT', 'completed', 77.5, 'low', NOW(), '[]'::jsonb)`,
      [userId],
    );

    const res = await request(app)
      .get('/api/v1/agents/liquidity/status')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(true);
    expect(res.body.status).toBe('active');
    expect(res.body.lastRunAt).toBeTruthy();
  });

  test('POST /run validates symbol, configuration, and fail-closes without exchange IO', async () => {
    const missing = await request(app)
      .post('/api/v1/agents/liquidity/run')
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(missing.status).toBe(400);

    await query('UPDATE agent_settings_liquidity SET enabled = false WHERE user_id = $1', [userId]);
    const disabled = await request(app)
      .post('/api/v1/agents/liquidity/run')
      .set('Authorization', `Bearer ${token}`)
      .send({ symbol: 'BTCUSDT' });
    expect(disabled.status).toBe(400);
    expect(disabled.body.error).toMatch(/disabled/i);

    await query('UPDATE agent_settings_liquidity SET enabled = true WHERE user_id = $1', [userId]);
    const pending = await request(app)
      .post('/api/v1/agents/liquidity/run')
      .set('Authorization', `Bearer ${token}`)
      .send({ symbol: 'BTCUSDT' });
    expect(pending.status).toBe(501);
    expect(pending.body.error).toMatch(/Not implemented/);
  });

  test('POST /run returns not configured when settings are removed', async () => {
    await query('DELETE FROM agent_settings_liquidity WHERE user_id = $1', [userId]);
    const res = await request(app)
      .post('/api/v1/agents/liquidity/run')
      .set('Authorization', `Bearer ${token}`)
      .send({ symbol: 'BTCUSDT' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/not configured/i);

    await request(app)
      .post('/api/v1/agents/liquidity/settings')
      .set('Authorization', `Bearer ${token}`)
      .send({ enabled: true, mode: 'demo', symbols: ['BTCUSDT'] });
  });

  test('GET /runs, /runs/latest, and /metrics cover empty and populated states', async () => {
    const latestEmptyUser = userId;
    await query('DELETE FROM agent_runs_liquidity WHERE user_id = $1', [latestEmptyUser]);

    const emptyLatest = await request(app)
      .get('/api/v1/agents/liquidity/runs/latest')
      .set('Authorization', `Bearer ${token}`);
    expect(emptyLatest.status).toBe(200);
    expect(emptyLatest.body.result).toBeNull();

    await query(
      `INSERT INTO agent_runs_liquidity (
         user_id, symbol, status, liquidity_score, risk_level, started_at, finished_at,
         orderbook_snapshot, liquidity_metrics, slippage_metrics, capital_flow, alerts_triggered
       ) VALUES ($1, 'BTCUSDT', 'completed', 81, 'medium', NOW() - INTERVAL '1 minute', NOW(),
         '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, '["wide-spread"]'::jsonb)`,
      [userId],
    );

    const latest = await request(app)
      .get('/api/v1/agents/liquidity/runs/latest')
      .set('Authorization', `Bearer ${token}`);
    expect(latest.body.result.symbol).toBe('BTCUSDT');
    expect(latest.body.result.alerts).toEqual(['wide-spread']);

    const runs = await request(app)
      .get('/api/v1/agents/liquidity/runs?limit=10')
      .set('Authorization', `Bearer ${token}`);
    expect(runs.status).toBe(200);
    expect(runs.body.runs.length).toBeGreaterThan(0);
    expect(runs.body.runs[0].alertsCount).toBe(1);

    const emptyMetrics = await request(app)
      .get('/api/v1/agents/liquidity/metrics')
      .set('Authorization', `Bearer ${token}`);
    expect(emptyMetrics.status).toBe(200);
    expect(emptyMetrics.body.metrics.totalScans).toBe(0);

    await query(
      `INSERT INTO agent_metrics_liquidity (user_id, total_scans, active_hours, avg_liquidity_score, avg_spread, avg_depth_100k, last_scan_at)
       VALUES ($1, 3, 1.5, 70, 0.01, 100000, NOW())
       ON CONFLICT (user_id) DO UPDATE SET total_scans = 3`,
      [userId],
    );
    const metrics = await request(app)
      .get('/api/v1/agents/liquidity/metrics')
      .set('Authorization', `Bearer ${token}`);
    expect(metrics.body.metrics.totalScans).toBe(3);
  });
});
