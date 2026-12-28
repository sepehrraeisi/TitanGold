/**
 * Strategy service — disposable users, real PG, mocked AI.
 * @jest-environment node
 */
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import crypto from 'crypto';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';
process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://postgres@127.0.0.1:25435/titangold_test?sslmode=disable';
process.env.REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:26381';
process.env.DB_SSL = 'false';

const mockAskArtemis = jest.fn();

jest.unstable_mockModule('../../services/ai.js', () => ({
  aiService: { askArtemis: mockAskArtemis },
}));

const { query } = await import('../../database/db.js');
const { strategyService } = await import('../../services/strategies.js');

const SUFFIX = crypto.randomUUID().slice(0, 8);
let userId;

describe('strategyService', () => {
  beforeAll(async () => {
    await query(`
      CREATE TABLE IF NOT EXISTS strategies (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name text NOT NULL,
        type text NOT NULL,
        agents integer NOT NULL DEFAULT 0,
        status text NOT NULL DEFAULT 'inactive',
        roi double precision NOT NULL DEFAULT 0,
        win_rate double precision NOT NULL DEFAULT 0,
        trades integer NOT NULL DEFAULT 0,
        sharpe double precision NOT NULL DEFAULT 0,
        max_drawdown double precision NOT NULL DEFAULT 0,
        rank text NOT NULL DEFAULT 'N',
        chart_data jsonb NOT NULL DEFAULT '[]'::jsonb,
        created_at timestamptz NOT NULL DEFAULT NOW(),
        updated_at timestamptz NOT NULL DEFAULT NOW()
      )
    `);
    const inserted = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, 'hashed', 'Strategy Fixture', 'trader', TRUE) RETURNING id`,
      [`strategies-${SUFFIX}@titangold.test`, `strategies_${SUFFIX}`],
    );
    userId = inserted.rows[0].id;
  }, 30000);

  afterAll(async () => {
    if (!userId) return;
    await query('DELETE FROM strategies WHERE user_id = $1', [userId]).catch(() => {});
    await query('DELETE FROM users WHERE id = $1', [userId]).catch(() => {});
  });

  it('creates default strategies for a new user and then returns stored rows', async () => {
    const first = await strategyService.getStrategies(userId);
    expect(first.length).toBe(6);
    expect(first[0].chartData).toEqual(expect.any(Array));
    const second = await strategyService.getStrategies(userId);
    expect(second).toHaveLength(6);
  });

  it('toggles status, creates, copies, and updates a strategy', async () => {
    const listed = await strategyService.getStrategies(userId);
    const toggled = await strategyService.toggleStrategy(userId, listed[0].id);
    expect(toggled.find((row) => row.id === listed[0].id).status).not.toBe(listed[0].status);

    await expect(strategyService.toggleStrategy(userId, crypto.randomUUID())).rejects.toThrow(
      'Strategy not found',
    );

    const created = await strategyService.createStrategy(userId, { name: '  Custom  ', type: '  ' });
    const custom = created.find((row) => row.name === 'Custom');
    expect(custom.type).toBe('Custom');

    const defaults = await strategyService.createStrategy(userId, {});
    expect(defaults.some((row) => row.name === 'New Strategy')).toBe(true);

    const copied = await strategyService.copyStrategy(userId, custom.id);
    expect(copied.some((row) => row.name === 'Custom (Copy)')).toBe(true);
    await expect(strategyService.copyStrategy(userId, crypto.randomUUID())).rejects.toThrow(
      'Strategy not found',
    );

    const renamed = await strategyService.updateStrategy(userId, custom.id, {
      name: 'Renamed',
      type: 'Swing',
    });
    expect(renamed.find((row) => row.id === custom.id).name).toBe('Renamed');
    const unchanged = await strategyService.updateStrategy(userId, custom.id, { name: '   ', type: '' });
    expect(unchanged.find((row) => row.id === custom.id).name).toBe('Renamed');
    await expect(
      strategyService.updateStrategy(userId, crypto.randomUUID(), { name: 'X' }),
    ).rejects.toThrow('Strategy not found');
  });

  it('generates an AI strategy from JSON, markdown JSON, invalid JSON, and AI failure fallback', async () => {
    mockAskArtemis.mockResolvedValueOnce(
      JSON.stringify({ name: 'AI Alpha', type: 'AI', agents: 4 }),
    );
    const fromJson = await strategyService.generateAIStrategy(userId);
    expect(fromJson.some((row) => row.name === 'AI Alpha')).toBe(true);

    mockAskArtemis.mockResolvedValueOnce('prefix {"name":"AI Markdown","type":"Trend","agents":2} suffix');
    const fromMarkdown = await strategyService.generateAIStrategy(userId);
    expect(fromMarkdown.some((row) => row.name === 'AI Markdown')).toBe(true);

    mockAskArtemis.mockResolvedValueOnce('not-json');
    const fromInvalid = await strategyService.generateAIStrategy(userId);
    expect(fromInvalid.some((row) => String(row.name).startsWith('AI Strategy'))).toBe(true);

    mockAskArtemis.mockRejectedValueOnce(new Error('provider down'));
    const fallback = await strategyService.generateAIStrategy(userId);
    expect(fallback.some((row) => row.type === 'AI')).toBe(true);
  });
});
