/**
 * Autopilot engine behavioral tests against disposable PostgreSQL fixtures.
 *
 * @jest-environment node
 */

import { query } from '../../database/db.js';
import autopilot from '../../services/autopilot.js';

describe('autopilot service', () => {
  const unique = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const agentKey = `r3_autopilot_${unique}`.slice(0, 50);
  let agentId;
  let pauseAgentId;
  let mixedAgentId;
  let enhanceActionId;
  let appliedActionId;

  beforeAll(async () => {
    const agent = await query(
      `INSERT INTO ai_agents (agent_key, name, type, status, config, is_enabled)
       VALUES ($1, $2, $3, $4, $5::jsonb, true)
       RETURNING id`,
      [agentKey, `R3 Autopilot ${unique}`, 'technical', 'active', JSON.stringify({ confidence_threshold: 70 })],
    );
    agentId = agent.rows[0].id;

    const pause = await query(
      `INSERT INTO ai_agents (agent_key, name, type, status, config, is_enabled)
       VALUES ($1, $2, $3, $4, $5::jsonb, true)
       RETURNING id`,
      [`${agentKey}_p`.slice(0, 50), `R3 Pause ${unique}`, 'technical', 'active', JSON.stringify({ confidence_threshold: 70 })],
    );
    pauseAgentId = pause.rows[0].id;

    const mixed = await query(
      `INSERT INTO ai_agents (agent_key, name, type, status, config, is_enabled)
       VALUES ($1, $2, $3, $4, $5::jsonb, true)
       RETURNING id`,
      [`${agentKey}_m`.slice(0, 50), `R3 Mixed ${unique}`, 'technical', 'active', JSON.stringify({ confidence_threshold: 70 })],
    );
    mixedAgentId = mixed.rows[0].id;
  });

  afterAll(async () => {
    const ids = [agentId, pauseAgentId, mixedAgentId].filter(Boolean);
    if (ids.length) {
      await query('DELETE FROM autopilot_actions WHERE agent_id = ANY($1::uuid[])', [ids]);
      await query('DELETE FROM ai_learning_events WHERE agent_id = ANY($1::uuid[])', [ids]);
      await query('DELETE FROM ai_agents WHERE id = ANY($1::uuid[])', [ids]);
    }
  });

  async function insertEvent(targetAgentId, eventType, extra = {}) {
    await query(
      `INSERT INTO ai_learning_events (event_type, agent_id, area, method, impact, correction, source)
       VALUES ($1, $2, $3, $4, $5, $6, 'auto')`,
      [
        eventType,
        targetAgentId,
        extra.area || 'timing',
        extra.method || 'review',
        extra.impact ?? 8,
        extra.correction || 'adjust',
      ],
    );
  }

  test('returns empty suggestions when no recent learning events exist', async () => {
    await query('DELETE FROM ai_learning_events WHERE agent_id = $1', [agentId]);
    const result = await autopilot.analyzeLearningAndSuggest(24);
    const ours = result.suggestions.filter((s) => s.agent_id === agentId);
    expect(ours).toHaveLength(0);
    expect(result.summary).toHaveProperty('timestamp');
  });

  test('suggests enhancement when an agent only has improvements', async () => {
    await insertEvent(agentId, 'improvement', { impact: 12 });
    await insertEvent(agentId, 'improvement', { impact: 8 });
    const result = await autopilot.analyzeLearningAndSuggest(24);
    const suggestion = result.suggestions.find((s) => s.agent_id === agentId);
    expect(suggestion).toBeDefined();
    expect(suggestion.action_type).toBe('enhance');
    expect(suggestion.suggested_changes.confidence_threshold).toBe(75);
  });

  test('suggests pause after repeated mistakes', async () => {
    await insertEvent(pauseAgentId, 'mistake', { area: 'sizing' });
    await insertEvent(pauseAgentId, 'mistake', { area: 'timing' });
    await insertEvent(pauseAgentId, 'mistake', { area: 'sizing' });
    const result = await autopilot.analyzeLearningAndSuggest(24);
    const suggestion = result.suggestions.find((s) => s.agent_id === pauseAgentId);
    expect(suggestion.action_type).toBe('pause');
    expect(suggestion.suggested_changes.is_enabled).toBe(false);
  });

  test('suggests cautious enhancement or reduction for mixed results', async () => {
    await insertEvent(mixedAgentId, 'improvement', { impact: 5 });
    await insertEvent(mixedAgentId, 'improvement', { impact: 5 });
    await insertEvent(mixedAgentId, 'improvement', { impact: 5 });
    await insertEvent(mixedAgentId, 'improvement', { impact: 5 });
    await insertEvent(mixedAgentId, 'mistake', { area: 'entry' });
    const enhance = await autopilot.generateAgentSuggestions(mixedAgentId, [
      { agent_name: 'mix', agent_config: { confidence_threshold: 70 }, event_type: 'improvement', impact: 5, id: '1', area: 'a' },
      { agent_name: 'mix', agent_config: { confidence_threshold: 70 }, event_type: 'improvement', impact: 5, id: '2', area: 'a' },
      { agent_name: 'mix', agent_config: { confidence_threshold: 70 }, event_type: 'improvement', impact: 5, id: '3', area: 'a' },
      { agent_name: 'mix', agent_config: { confidence_threshold: 70 }, event_type: 'improvement', impact: 5, id: '4', area: 'a' },
      { agent_name: 'mix', agent_config: { confidence_threshold: 70 }, event_type: 'mistake', id: '5', area: 'b' },
    ]);
    expect(enhance.action_type).toBe('enhance_cautious');

    const reduce = await autopilot.generateAgentSuggestions(mixedAgentId, [
      { agent_name: 'mix', agent_config: { confidence_threshold: 70 }, event_type: 'mistake', id: '1', area: 'a' },
      { agent_name: 'mix', agent_config: { confidence_threshold: 70 }, event_type: 'improvement', impact: 1, id: '2', area: 'b' },
    ]);
    expect(reduce.action_type).toBe('reduce_cautious');

    const stillMixed = await autopilot.generateAgentSuggestions(mixedAgentId, [
      { agent_name: 'mix', agent_config: { confidence_threshold: 70 }, event_type: 'mistake', id: '1', area: 'a' },
      { agent_name: 'mix', agent_config: { confidence_threshold: 70 }, event_type: 'improvement', impact: 1, id: '2', area: 'b' },
      { agent_name: 'mix', agent_config: { confidence_threshold: 70 }, event_type: 'improvement', impact: 1, id: '3', area: 'b' },
    ]);
    expect(stillMixed.action_type).toBe('reduce_cautious');
  });

  test('returns no suggestion when events are neither mistakes nor improvements', async () => {
    const none = await autopilot.generateAgentSuggestions(agentId, [
      { agent_name: 'x', event_type: 'note', id: '1' },
    ]);
    expect(none).toBeNull();
  });

  test('saves suggestions and skips duplicates within 30 minutes', async () => {
    const suggestion = {
      agent_id: agentId,
      agent_name: 'R3 Autopilot',
      action_type: 'enhance',
      suggested_changes: { confidence_threshold: 75 },
      confidence: 80,
      reason: 'improvements',
      triggering_events: [],
      metrics: { improvement_count: 2 },
    };
    const first = await autopilot.saveSuggestions([suggestion]);
    expect(first).toHaveLength(1);
    enhanceActionId = first[0].id;

    const second = await autopilot.saveSuggestions([suggestion]);
    expect(second).toHaveLength(0);
  });

  test('applySuggestion merges config and records old_config', async () => {
    const applied = await autopilot.applySuggestion(enhanceActionId, null);
    expect(applied.success).toBe(true);
    expect(applied.new_config.confidence_threshold).toBe(75);
    appliedActionId = enhanceActionId;
  });

  test('applySuggestion rejects missing and non-pending suggestions', async () => {
    await expect(autopilot.applySuggestion('00000000-0000-0000-0000-000000000000', null))
      .rejects.toThrow('Suggestion not found');
    await expect(autopilot.applySuggestion(appliedActionId, null))
      .rejects.toThrow(/already/);
  });

  test('applySuggestion fails closed when the agent row is missing', async () => {
    const temp = await query(
      `INSERT INTO ai_agents (agent_key, name, type, status, config, is_enabled)
       VALUES ($1, $2, 'technical', 'active', '{}'::jsonb, true)
       RETURNING id`,
      [`${agentKey}_x`.slice(0, 50), `R3 Temp ${unique}`],
    );
    const pending = await query(
      `INSERT INTO autopilot_actions (action_type, status, agent_id, new_config, reason, confidence)
       VALUES ('enhance', 'pending', $1, $2::jsonb, 'temp', 50)
       RETURNING id`,
      [temp.rows[0].id, JSON.stringify({ confidence_threshold: 80 })],
    );
    await query('DELETE FROM ai_agents WHERE id = $1', [temp.rows[0].id]);
    await expect(autopilot.applySuggestion(pending.rows[0].id, null)).rejects.toThrow('Agent not found');
    await query('DELETE FROM autopilot_actions WHERE id = $1', [pending.rows[0].id]);
  });

  test('rejectSuggestion marks a suggestion rejected', async () => {
    const saved = await autopilot.saveSuggestions([{
      agent_id: pauseAgentId,
      agent_name: 'pause',
      action_type: 'pause',
      suggested_changes: { is_enabled: false },
      confidence: 85,
      reason: 'mistakes',
      triggering_events: [],
      metrics: {},
    }]);
    await autopilot.rejectSuggestion(saved[0].id, null, 'not now');
    const row = await query('SELECT status FROM autopilot_actions WHERE id = $1', [saved[0].id]);
    expect(row.rows[0].status).toBe('rejected');
  });

  test('rollbackSuggestion restores old config for applied actions only', async () => {
    const rolled = await autopilot.rollbackSuggestion(appliedActionId);
    expect(rolled.success).toBe(true);
    const agent = await query('SELECT config FROM ai_agents WHERE id = $1', [agentId]);
    expect(agent.rows[0].config.confidence_threshold).toBe(70);

    await expect(autopilot.rollbackSuggestion(appliedActionId)).rejects.toThrow(/only rollback applied/);
    await expect(autopilot.rollbackSuggestion('00000000-0000-0000-0000-000000000000'))
      .rejects.toThrow('Suggestion not found');
  });

  test('groupEventsByAgent groups learning rows', () => {
    const grouped = autopilot.groupEventsByAgent([
      { agent_id: 'a', id: 1 },
      { agent_id: 'a', id: 2 },
      { agent_id: 'b', id: 3 },
    ]);
    expect(grouped.a).toHaveLength(2);
    expect(grouped.b).toHaveLength(1);
  });
});
