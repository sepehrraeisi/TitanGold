/**
 * A/B experiment service tests against disposable PostgreSQL fixtures.
 *
 * @jest-environment node
 */

import { query } from '../../database/db.js';
import {
  createExperiment,
  startExperiment,
  completeExperiment,
  getExperiment,
  listExperiments,
  getVariantAssignment,
  getUserAssignments,
  recordMetric,
  getExperimentStatistics,
  calculateSignificance,
  updateSignificance,
  getExperimentResults,
} from '../../services/experiments.js';

describe('experiments service', () => {
  const unique = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const experimentKey = `r3_exp_${unique}`.slice(0, 90);
  const agentKey = `r3_exp_agent_${unique}`.slice(0, 50);
  let userId;
  let created;

  beforeAll(async () => {
    const user = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, $3, $4, $5, true)
       RETURNING id`,
      [`r3-experiments-${unique}@titangold.test`, `r3_exp_${unique}`.slice(0, 40), 'hash', 'R3 Experiments', 'trader'],
    );
    userId = user.rows[0].id;
    await query(
      `INSERT INTO ai_agents (agent_key, name, type, status, config, is_enabled)
       VALUES ($1, $2, 'technical', 'active', '{}'::jsonb, true)
       ON CONFLICT (agent_key) DO NOTHING`,
      [agentKey, `R3 Exp Agent ${unique}`],
    );
  });

  afterAll(async () => {
    await query('DELETE FROM experiment_metrics WHERE experiment_id IN (SELECT id FROM agent_experiments WHERE experiment_key = $1)', [experimentKey]);
    await query('DELETE FROM experiment_assignments WHERE experiment_id IN (SELECT id FROM agent_experiments WHERE experiment_key = $1)', [experimentKey]);
    await query('DELETE FROM agent_experiments WHERE experiment_key = $1', [experimentKey]);
    await query('DELETE FROM ai_agents WHERE agent_key = $1', [agentKey]);
    if (userId) {
      await query('DELETE FROM users WHERE id = $1', [userId]);
    }
  });

  test('createExperiment rejects traffic that does not sum to 100', async () => {
    await expect(createExperiment({
      experiment_key: `${experimentKey}_bad`,
      agent_key: agentKey,
      name: 'bad',
      variant_a_version: '1.0.0',
      variant_b_version: '1.1.0',
      variant_a_traffic_percent: 40,
      variant_b_traffic_percent: 40,
    })).rejects.toThrow('Traffic percentages must sum to 100');
  });

  test('createExperiment persists a draft experiment', async () => {
    created = await createExperiment({
      experiment_key: experimentKey,
      agent_key: agentKey,
      name: 'R3 experiment',
      description: 'coverage',
      hypothesis: 'B is faster',
      variant_a_version: '1.0.0',
      variant_b_version: '1.1.0',
      metadata: { owner: 'r3' },
    });
    expect(created.experiment_key).toBe(experimentKey);
    expect(created.status).toBe('draft');
  });

  test('getExperiment and listExperiments return the created row', async () => {
    const fetched = await getExperiment(experimentKey);
    expect(fetched.id).toBe(created.id);

    const listed = await listExperiments({ agent_key: agentKey, status: 'draft' });
    expect(listed.some((row) => row.experiment_key === experimentKey)).toBe(true);

    const all = await listExperiments();
    expect(Array.isArray(all)).toBe(true);
  });

  test('getExperiment fail-closes when the key is unknown', async () => {
    await expect(getExperiment(`missing_${unique}`)).rejects.toThrow(/Experiment not found/);
  });

  test('startExperiment rejects experiments that are not draft', async () => {
    await expect(startExperiment(`missing_${unique}`)).rejects.toThrow(/not found or not in draft/);
  });

  test('getVariantAssignment fail-closes while the experiment is not running', async () => {
    await expect(getVariantAssignment(experimentKey, userId)).rejects.toThrow(/not running/);
  });

  test('startExperiment moves draft to running', async () => {
    const started = await startExperiment(experimentKey);
    expect(started.status).toBe('running');
  });

  test('startExperiment cannot start twice', async () => {
    await expect(startExperiment(experimentKey)).rejects.toThrow(/not in draft/);
  });

  test('getVariantAssignment assigns a stable variant', async () => {
    const first = await getVariantAssignment(experimentKey, userId);
    expect(['A', 'B']).toContain(first.variant);
    expect(first.experiment_key).toBe(experimentKey);
    expect(first.version).toBe(first.variant === 'A' ? '1.0.0' : '1.1.0');

    const second = await getVariantAssignment(experimentKey, userId);
    expect(second.variant).toBe(first.variant);
  });

  test('getUserAssignments lists the user assignment', async () => {
    const rows = await getUserAssignments(userId);
    expect(rows.some((row) => row.experiment_key === experimentKey)).toBe(true);
  });

  test('recordMetric stores execution metrics', async () => {
    const metric = await recordMetric({
      experiment_key: experimentKey,
      variant: 'A',
      user_id: userId,
      execution_time_ms: 42,
      success: true,
      cache_hit: false,
      confidence: 0.7,
      custom_metrics: { symbol: 'BTCUSDT' },
    });
    expect(metric.variant).toBe('A');
    expect(Number(metric.execution_time_ms)).toBe(42);
  });

  test('getExperimentStatistics returns aggregated view data', async () => {
    const stats = await getExperimentStatistics(experimentKey);
    expect(stats.experiment_key).toBe(experimentKey);
  });

  test('getExperimentStatistics fail-closes for unknown experiments', async () => {
    await expect(getExperimentStatistics(`missing_${unique}`)).rejects.toThrow(/Statistics not found/);
  });

  test('calculateSignificance covers insufficient, min-sample, significant, and no-winner paths', () => {
    expect(calculateSignificance({}).reason).toBe('Insufficient data');

    const tooSmall = calculateSignificance({
      variant_a_sample_size: 10,
      variant_b_sample_size: 12,
      min_sample_size: 100,
    });
    expect(tooSmall.has_significance).toBe(false);
    expect(tooSmall.samples_needed_a).toBe(90);

    const significantB = calculateSignificance({
      variant_a_sample_size: 200,
      variant_b_sample_size: 200,
      variant_a_avg_execution_time_ms: 100,
      variant_b_avg_execution_time_ms: 40,
      variant_a_stddev_execution_time: 5,
      variant_b_stddev_execution_time: 5,
      variant_a_success_rate: 50,
      variant_b_success_rate: 80,
      min_sample_size: 100,
      confidence_level: 0.95,
    });
    expect(significantB.has_significance).toBe(true);
    expect(significantB.winner).toBe('B');
    expect(significantB.recommended_action).toBe('deploy_variant_B');

    const significantA = calculateSignificance({
      variant_a_sample_size: 200,
      variant_b_sample_size: 200,
      variant_a_avg_execution_time_ms: 40,
      variant_b_avg_execution_time_ms: 100,
      variant_a_stddev_execution_time: 5,
      variant_b_stddev_execution_time: 5,
      variant_a_success_rate: 90,
      variant_b_success_rate: 40,
      min_sample_size: 100,
    });
    expect(significantA.winner).toBe('A');

    const tie = calculateSignificance({
      variant_a_sample_size: 200,
      variant_b_sample_size: 200,
      variant_a_avg_execution_time_ms: 10,
      variant_b_avg_execution_time_ms: 80,
      variant_a_stddev_execution_time: 2,
      variant_b_stddev_execution_time: 2,
      variant_a_success_rate: 70,
      variant_b_success_rate: 70,
      min_sample_size: 100,
    });
    expect(tie.has_significance).toBe(true);
    expect(tie.winner).toBeNull();
    expect(tie.recommended_action).toBe('no_clear_winner');

    const smallDf = calculateSignificance({
      variant_a_sample_size: 12,
      variant_b_sample_size: 12,
      variant_a_avg_execution_time_ms: 20,
      variant_b_avg_execution_time_ms: 10,
      variant_a_stddev_execution_time: 1,
      variant_b_stddev_execution_time: 1,
      variant_a_success_rate: 0,
      variant_b_success_rate: 10,
      min_sample_size: 10,
    });
    expect(smallDf.p_value).toBeNull();
    expect(smallDf.metrics.success_rate_lift).toBe(0);
  });

  test('updateSignificance writes p-value fields', async () => {
    const updated = await updateSignificance(experimentKey);
    expect(updated.experiment_key).toBe(experimentKey);
    expect(updated).toHaveProperty('has_significance');
  });

  test('getExperimentResults returns variants and recommendations', async () => {
    const results = await getExperimentResults(experimentKey);
    expect(results.experiment.key).toBe(experimentKey);
    expect(results.variants.A.version).toBe('1.0.0');
    expect(results.recommendations).toHaveProperty('action');
  });

  test('completeExperiment records an optional winner', async () => {
    const completed = await completeExperiment(experimentKey, 'B');
    expect(completed.status).toBe('completed');
    expect(completed.winning_variant).toBe('B');
  });

  test('completeExperiment fail-closes when the experiment is not running', async () => {
    await expect(completeExperiment(experimentKey, 'A')).rejects.toThrow(/not running/);
  });
});
