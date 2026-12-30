import express from 'express';
import { authenticate, authenticateStrict, authorize } from '../middleware/auth.js';
import { requireCapability } from '../middleware/requireCapability.js';
import { CAP } from '../services/capabilities.js';
import { evaluateExecutionPolicy, REASON } from '../services/agentExecutionPolicyService.js';
import { query } from '../database/db.js';
import { getMixtureDecision } from '../services/artemisOrchestrator.js';
import { containLegacyArtemisDecision } from '../services/artemisDecisionContainment.js';
import { buildArtemisReadiness } from '../services/artemisReadinessService.js';
import { projectAdvisoryRecord, projectAgentRunRecord } from '../services/artemisAuditProjection.js';
import { ARTEMIS_READINESS_ERROR, sendArtemisInternalError } from '../services/artemisHttpErrors.js';
import { logger } from '../services/logger.js';
import { validateBody, validateParams, validateResponse } from '../middleware/validation.js';
import {
  artemisHealthResponseSchema,
  artemisStateResponseSchema,
  artemisDecisionResponseSchema,
  artemisReadinessResponseSchema,
  artemisDecisionEnginePatchSchema,
  artemisConfigPutSchema,
} from '../schemas/artemisSchemas.js';

const router = express.Router();

function normalizeOverallAccuracy(value) {
  if (value === null || value === undefined) {
    return { ok: true, value: 0 };
  }
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) {
    return { ok: false };
  }
  return { ok: true, value: numeric };
}

// Helper: log decision to system_logs table for observability
async function logDecision(level, message, metadata = {}) {
  try {
    await query(
      'INSERT INTO system_logs (level, category, message, metadata) VALUES ($1, $2, $3, $4)',
      [level, 'artemis_decision', message, JSON.stringify(metadata)]
    );
  } catch (e) {
    // لاگ‌نویسی نباید تصمیم‌گیری را بشکند
    logger.error('Failed to log Artemis decision:', e);
  }
}


// ============================================
// GET /api/artemis/health
// Check all AI providers status (DB-driven)
// ============================================
router.get('/health', authenticate, validateResponse(artemisHealthResponseSchema), async (req, res) => {
  try {
    const { getProviderHealth, getProviderInstances, getQuorum } = await import('../services/providerPool.js');
    const { PROVIDER_DEFAULTS } = await import('../services/providerDefaults.js');

    // Get DB health summary
    const healthSummary = await getProviderHealth();
    const allInstances = await getProviderInstances();

    // Group instances by provider
    const providerStatus = {};
    for (const [key, defaults] of Object.entries(PROVIDER_DEFAULTS)) {
      const summary = healthSummary.find(h => h.provider === key);
      const instances = allInstances.filter(i => i.provider === key);

      providerStatus[key] = {
        name: defaults.name,
        totalKeys: parseInt(summary?.total_keys || 0),
        healthyKeys: parseInt(summary?.healthy_keys || 0),
        enabledKeys: parseInt(summary?.enabled_keys || 0),
        successCount: parseInt(summary?.total_successes || 0),
        failCount: parseInt(summary?.total_failures || 0),
        ok: instances.length > 0,
        reason: instances.length === 0 ? 'No healthy keys available' : null,
        weight: defaults.weight,
        defaultModel: defaults.defaultModel
      };
    }

    const quorum = getQuorum(allInstances.length);

    return res.json({
      providers: providerStatus,
      activeInstances: allInstances.length,
      totalProviders: Object.keys(PROVIDER_DEFAULTS).length,
      quorum,
      ready: allInstances.length >= quorum,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    logger.error('Failed to get providers health:', error);
    return res.status(500).json({
      error: 'Failed to check providers health',
      message: error.message
    });
  }
});
router.get('/readiness', authenticateStrict, requireCapability(CAP.AI_AGENT_READ), validateResponse(artemisReadinessResponseSchema), async (req, res) => {
  try {
    const readiness = await buildArtemisReadiness({ userId: req.user?.id });
    return res.json(readiness);
  } catch (error) {
    return sendArtemisInternalError(res, ARTEMIS_READINESS_ERROR, error);
  }
});

router.get('/state', authenticateStrict, requireCapability(CAP.AI_AGENT_READ), validateResponse(artemisStateResponseSchema), async (req, res) => {
  try {
    const userId = req.user?.id;

    // 🎯 Get user's trading mode from user_preferences (per-user)
    let userMode = 'demo';
    try {
      const modeResult = await query(
        `SELECT preferences->'trading'->>'mode' as mode
         FROM user_preferences
         WHERE user_id = $1 AND is_deleted = FALSE`,
        [userId]
      );
      userMode = modeResult.rows[0]?.mode || 'demo';
      logger.info(`🎯 /api/artemis/state: user ${userId} mode=${userMode}`);
    } catch (modeError) {
      logger.warn('⚠️ Failed to get user trading mode, defaulting to demo:', modeError);
    }

    // Get Artemis state from database (global state)
    let artemisState;
    try {
      const result = await query('SELECT * FROM artemis_state ORDER BY created_at DESC LIMIT 1');
      artemisState = result.rows[0] || {};
    } catch (dbError) {
      if (dbError.code === 'ECONNREFUSED' || dbError.message?.includes('ECONNREFUSED') || dbError.message?.includes('relation') || dbError.message?.includes('does not exist')) {
        logger.warn('⚠️ Database unavailable, returning default Artemis state');
        artemisState = {};
      } else {
        throw dbError;
      }
    }

    // Get AI agents status
    let agents = [];
    try {
      const agentsResult = await query('SELECT id, name, type, status, performance_score, accuracy, is_enabled FROM ai_agents ORDER BY name');
      agents = agentsResult.rows || [];
    } catch (e) {
      logger.warn('⚠️ Failed to fetch AI agents:', e);
    }

    // Get recent decisions count
    let decisionStats = {
      total: 0,
      successful: 0,
      recent: 0
    };
    try {
      const decisionsResult = await query(
        `SELECT 
          COUNT(*) as total,
          COUNT(*) FILTER (WHERE was_successful = true) as successful,
          COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '24 hours') as recent
         FROM ai_decisions`
      );
      if (decisionsResult.rows.length > 0) {
        decisionStats = {
          total: parseInt(decisionsResult.rows[0].total) || 0,
          successful: parseInt(decisionsResult.rows[0].successful) || 0,
          recent: parseInt(decisionsResult.rows[0].recent) || 0
        };
      }
    } catch (e) {
      logger.warn('⚠️ Failed to fetch decision stats:', e);
    }

    const accuracy = normalizeOverallAccuracy(
      Object.prototype.hasOwnProperty.call(artemisState, 'overall_accuracy')
        ? artemisState.overall_accuracy
        : null,
    );
    if (!accuracy.ok) {
      logger.error('Failed to fetch Artemis state: malformed overall_accuracy');
      return res.status(500).json({ error: 'Failed to fetch Artemis state' });
    }

    // Build full state object
    const fullState = {
      status: artemisState.status || 'active',
      mode: userMode, // 🎯 Use per-user mode from user_preferences, not global artemis_state
      strategy: artemisState.strategy || 'mixture_of_experts',
      activeLearning: artemisState.active_learning !== false,
      overallAccuracy: accuracy.value,
      totalDecisions: artemisState.total_decisions || decisionStats.total,
      successfulDecisions: artemisState.successful_decisions || decisionStats.successful,
      config: artemisState.config || {},
      decisionEngine: {
        strategy: artemisState.config?.decisionEngine?.strategy || 'mixture_of_experts',
        activeModel: artemisState.config?.decisionEngine?.activeModel || 'hybrid',
        confidenceThreshold: artemisState.config?.decisionEngine?.confidenceThreshold || 75,
        mixture: artemisState.config?.decisionEngine?.mixture || { enabled: true, models: [] }
      },
      orchestration: {
        activeAgents: agents.filter(a => a.is_enabled && a.status === 'active').length,
        totalAgents: agents.length,
        agents: agents.map(a => ({
          id: a.id,
          name: a.name,
          type: a.type,
          status: a.status,
          performanceScore: parseFloat(a.performance_score) || 0,
          accuracy: parseFloat(a.accuracy) || 0,
          enabled: a.is_enabled !== false
        }))
      },
      monitoring: {
        recentDecisions: decisionStats.recent,
        systemHealth: {
          cpu: 45, // Placeholder - should be fetched from system metrics
          memory: 62, // Placeholder
          apiQuota: 85 // Placeholder
        }
      },
      created_at: artemisState.created_at,
      updated_at: artemisState.updated_at
    };

    res.json(fullState);
  } catch (error) {
    logger.error('Failed to fetch Artemis state:', error);
    // Return default state on error
    res.json({
      status: 'active',
      mode: 'demo',
      strategy: 'mixture_of_experts',
      activeLearning: true,
      overallAccuracy: 0,
      totalDecisions: 0,
      successfulDecisions: 0,
      config: {},
      decisionEngine: {
        strategy: 'mixture_of_experts',
        activeModel: 'hybrid',
        confidenceThreshold: 75,
        mixture: { enabled: true, models: [] }
      },
      orchestration: {
        activeAgents: 0,
        totalAgents: 0,
        agents: []
      },
      monitoring: {
        recentDecisions: 0,
        systemHealth: {
          cpu: 0,
          memory: 0,
          apiQuota: 0
        }
      }
    });
  }
});

router.patch('/state', authenticateStrict, requireCapability(CAP.ARTEMIS_STATE_WRITE), validateResponse(artemisStateResponseSchema), async (req, res) => {
  try {
    const userId = req.user?.id;
    const { status, mode, strategy, config } = req.body;

    // User requested mode only — do NOT dual-write global artemis_state.mode
    if (mode !== undefined) {
      try {
        await query(
          `UPDATE user_preferences
           SET preferences = jsonb_set(
             COALESCE(preferences, '{}'::jsonb),
             '{trading,mode}',
             $2::jsonb
           ),
           updated_at = NOW()
           WHERE user_id = $1`,
          [userId, JSON.stringify(mode === 'real' ? 'live' : mode)]
        );
        logger.info(`🎯 Updated user ${userId} trading mode preference to: ${mode}`);
      } catch (modeError) {
        logger.error('❌ Failed to update user trading mode:', modeError);
        throw modeError;
      }
    }

    const result = await query(
      'UPDATE artemis_state SET status = COALESCE($1, status), strategy = COALESCE($2, strategy), config = COALESCE($3, config), updated_at = NOW() RETURNING *',
      [status, strategy, config ? JSON.stringify(config) : null]
    );

    // Return updated state (but with user's mode)
    const updatedState = result.rows[0];
    if (mode !== undefined) {
      updatedState.mode = mode;
    }

    res.json(updatedState);
  } catch (error) {
    logger.error('Failed to update Artemis state:', error);
    res.status(500).json({ error: 'Failed to update Artemis state', details: error.message });
  }
});

router.get('/scenarios', authenticate, async (req, res) => {
  try {
    const result = await query(
      'SELECT * FROM trading_scenarios ORDER BY created_at DESC'
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch scenarios' });
  }
});

// Decision endpoint for Trading Engine integration
router.post('/decision', authenticateStrict, requireCapability(CAP.ARTEMIS_DECISION_EXECUTE), validateResponse(artemisDecisionResponseSchema), async (req, res) => {
  try {
    const { opportunity, signals, context, confirm_live: confirmLive } = req.body;

    const decisionPolicy = await evaluateExecutionPolicy({
      identityType: 'user',
      user: req.user,
      agentKey: 'artemis_decision',
      agentEnabled: true,
      params: { action: 'execute_decision', opportunity },
      confirmLive: confirmLive === true,
      action: 'artemis.decision',
    });

    if (!decisionPolicy.allowed) {
      return res.status(decisionPolicy.reasonCode === REASON.CONFIRMATION_REQUIRED ? 409 : 403).json(
        containLegacyArtemisDecision({
          action: 'HOLD',
          approved: false,
          reason: decisionPolicy.suppressionReason || decisionPolicy.reasonCode,
          confidence: opportunity?.confidence || 0,
          policy: {
            effective_mode: decisionPolicy.effectiveMode,
            side_effects_suppressed: decisionPolicy.sideEffectsSuppressed,
          },
        }, { sideEffectsSuppressed: true })
      );
    }

    const sideEffectsSuppressed = decisionPolicy.sideEffectsSuppressed !== false;

    // Get Artemis state
    const stateResult = await query('SELECT * FROM artemis_state ORDER BY created_at DESC LIMIT 1');
    const artemisState = stateResult.rows[0];

    if (!artemisState || artemisState.status !== 'active') {
      const payload = containLegacyArtemisDecision({
        action: 'HOLD',
        approved: false,
        reason: 'Artemis is not active',
        confidence: 0,
      }, { sideEffectsSuppressed });
      await logDecision('warning', 'Artemis decision skipped: Artemis not active', {
        opportunity,
        context,
        signals,
        artemisStatus: artemisState?.status || 'unknown',
        decision: payload,
      });
      return res.json(payload);
    }

    const decisionConfig = artemisState.config?.decisionEngine || {};
    const minConfidence = decisionConfig.confidenceThreshold || 75;

    // اگر استراتژی روی mixture_of_experts یا activeModel روی hybrid تنظیم شده،
    // از اورکستریتور چند-مدلی استفاده می‌کنیم
    let mixture = null;
    const useMixture =
      decisionConfig.strategy === 'mixture_of_experts' ||
      decisionConfig.activeModel === 'hybrid';

    if (useMixture) {
      try {
        mixture = await getMixtureDecision(
          { opportunity, signals, context },
          decisionConfig
        );
      } catch (e) {
        logger.error('Artemis mixture-of-experts error:', e);
        mixture = null;
      }
    }

    // منطق ساده قبلی به عنوان fallback
    const baseApproved = opportunity.confidence >= minConfidence;

    // Check if we have enough capacity
    if (context && context.activeTrades >= context.maxTrades) {
      const payload = containLegacyArtemisDecision({
        action: 'HOLD',
        approved: false,
        reason: 'Maximum concurrent trades reached',
        confidence: opportunity.confidence,
      }, { sideEffectsSuppressed });
      await logDecision('info', 'Artemis decision blocked: max concurrent trades reached', {
        opportunity,
        context,
        signals,
        decision: payload,
      });
      return res.json(payload);
    }

    // Check risk limits
    if (context && context.dailyLoss && Math.abs(context.dailyLoss) > (context.portfolioValue * 0.05)) {
      const payload = containLegacyArtemisDecision({
        action: 'HOLD',
        approved: false,
        reason: 'Daily loss limit reached',
        confidence: opportunity.confidence,
      }, { sideEffectsSuppressed });
      await logDecision('warning', 'Artemis decision blocked: daily loss limit reached', {
        opportunity,
        context,
        signals,
        decision: payload,
      });
      return res.json(payload);
    }

    // Aggregate signals from agents
    let totalConfidence = opportunity.confidence;
    let signalCount = Array.isArray(signals) ? signals.length : 0;
    if (Array.isArray(signals) && signals.length > 0) {
      const avgConfidence =
        signals.reduce((sum, s) => sum + (s.confidence || 0), 0) / signals.length;
      totalConfidence = (opportunity.confidence + avgConfidence) / 2;
    }

    // اگر mixture نتیجه معتبر داد، از آن استفاده می‌کنیم
    if (mixture && mixture.action) {
      const finalApproved =
        (mixture.action === 'BUY' || mixture.action === 'SELL') &&
        mixture.confidence >= minConfidence;

      const payload = containLegacyArtemisDecision({
        action: finalApproved ? mixture.action : 'HOLD',
        approved: finalApproved,
        reason:
          mixture.reason ||
          (finalApproved
            ? 'Mixture-of-experts advisory opportunity (not execution approval)'
            : 'Mixture-of-experts below confidence threshold'),
        confidence: mixture.confidence,
        signals: signalCount,
        providers: mixture.providers,
      }, { sideEffectsSuppressed });

      await logDecision('info', 'Artemis mixture-of-experts decision', {
        opportunity,
        context,
        signals,
        strategy: decisionConfig.strategy,
        activeModel: decisionConfig.activeModel,
        mixture,
        decision: payload,
      });

      return res.json(payload);
    }

    // Fallback: منطق جمع ساده confidence + سیگنال‌ها
    const finalApproved = baseApproved && totalConfidence >= minConfidence;

    const payload = containLegacyArtemisDecision({
      action: finalApproved
        ? opportunity.side === 'BUY'
          ? 'BUY'
          : 'SELL'
        : 'HOLD',
      approved: finalApproved,
      reason: finalApproved
        ? `Legacy advisory opportunity (${totalConfidence.toFixed(
          1
        )}%) with ${signalCount} agent signals — not execution approval`
        : `Confidence ${totalConfidence.toFixed(
          1
        )}% below threshold ${minConfidence}%`,
      confidence: totalConfidence,
      signals: signalCount,
    }, { sideEffectsSuppressed });

    await logDecision('info', 'Artemis baseline decision (no mixture or mixture failed)', {
      opportunity,
      context,
      signals,
      strategy: decisionConfig.strategy,
      activeModel: decisionConfig.activeModel,
      decision: payload,
    });

    return res.json(payload);
  } catch (error) {
    logger.error('Artemis decision error:', error);
    res.status(500).json(containLegacyArtemisDecision({
      action: 'HOLD',
      approved: false,
      reason: 'Decision engine error',
      confidence: 0,
    }, { sideEffectsSuppressed: true }));
  }
});

// Update decision engine config (used by Mixture Agents UI)
router.patch('/config/decision-engine', authenticateStrict, requireCapability(CAP.ARTEMIS_STATE_WRITE), validateBody(artemisDecisionEnginePatchSchema), async (req, res) => {
  try {
    const { useMixture, models } = req.body || {};

    // Get latest Artemis state
    const stateResult = await query('SELECT id, config FROM artemis_state ORDER BY created_at DESC LIMIT 1');
    if (stateResult.rows.length === 0) {
      return res.status(404).json({ error: 'Artemis state not found' });
    }

    const { id, config } = stateResult.rows[0];
    const currentConfig = config || {};
    const currentDecision = currentConfig.decisionEngine || {};

    let updatedDecision = { ...currentDecision };

    if (useMixture === true) {
      updatedDecision.strategy = 'mixture_of_experts';
      updatedDecision.activeModel = 'hybrid';
      updatedDecision.mixture = {
        enabled: true,
        models: Array.isArray(models) ? models : currentDecision.mixture?.models || [],
      };
    } else if (useMixture === false) {
      // Disable mixture, fallback to safer defaults if necessary
      updatedDecision.mixture = {
        ...(currentDecision.mixture || {}),
        enabled: false,
        models: Array.isArray(models) ? models : currentDecision.mixture?.models || [],
      };

      if (updatedDecision.strategy === 'mixture_of_experts') {
        updatedDecision.strategy = 'voting';
      }
      if (updatedDecision.activeModel === 'hybrid') {
        updatedDecision.activeModel = 'internal';
      }
    }

    const newConfig = {
      ...currentConfig,
      decisionEngine: updatedDecision,
    };

    const updateResult = await query(
      'UPDATE artemis_state SET config = $1, updated_at = NOW() WHERE id = $2 RETURNING config',
      [JSON.stringify(newConfig), id]
    );

    const updated = updateResult.rows[0]?.config?.decisionEngine || updatedDecision;

    res.json({
      message: 'Decision engine configuration updated',
      decisionEngine: updated,
    });
  } catch (error) {
    logger.error('Failed to update decision engine config:', error);
    res.status(500).json({ error: 'Failed to update decision engine configuration' });
  }
});

// Get Artemis decision logs — fail-soft per source so count/list stay reconcilable
router.get('/logs', authenticateStrict, requireCapability(CAP.AI_AGENT_READ), async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    const { level } = req.query;

    let whereClause = "category = 'artemis_decision'";
    const filterParams = [];
    if (level) {
      filterParams.push(level);
      whereClause += ` AND level = $${filterParams.length}`;
    }
    const pageParams = [...filterParams, limit, offset];
    const limitPlaceholder = `$${filterParams.length + 1}`;
    const offsetPlaceholder = `$${filterParams.length + 2}`;

    let systemLogs = [];
    let advisoryTotal = null;
    let decisions = [];
    let agentRunTotal = null;
    let sourceError = null;

    try {
      const countResult = await query(
        `SELECT COUNT(*)::int AS c FROM system_logs WHERE ${whereClause}`,
        filterParams,
      );
      advisoryTotal = Number.parseInt(countResult.rows?.[0]?.c, 10);
      if (!Number.isFinite(advisoryTotal)) advisoryTotal = null;
    } catch (error) {
      logger.warn('Artemis logs: advisory count unavailable', error.message);
      sourceError = 'advisory_count';
    }

    try {
      const result = await query(
        `SELECT id, level, category, message, metadata, created_at
           FROM system_logs
          WHERE ${whereClause}
          ORDER BY created_at DESC
          LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
        pageParams,
      );
      systemLogs = (result.rows || []).map((row) => projectAdvisoryRecord(row));
    } catch (error) {
      logger.warn('Artemis logs: advisory rows unavailable', error.message);
      sourceError = sourceError || 'advisory_rows';
    }

    try {
      const runCount = await query(`SELECT COUNT(*)::int AS c FROM ai_decisions`);
      agentRunTotal = Number.parseInt(runCount.rows?.[0]?.c, 10);
      if (!Number.isFinite(agentRunTotal)) agentRunTotal = null;
    } catch (error) {
      logger.warn('Artemis logs: agent-run count unavailable', error.message);
      sourceError = sourceError || 'agent_run_count';
    }

    try {
      const decisionsResult = await query(
        `SELECT d.id, d.agent_id, d.input_data AS input, d.output_data AS output, d.was_successful, d.confidence, d.created_at,
                a.agent_key, a.name AS agent_name
           FROM ai_decisions d
      LEFT JOIN ai_agents a ON a.id = d.agent_id
          ORDER BY d.created_at DESC
          LIMIT $1`,
        [limit],
      );
      decisions = (decisionsResult.rows || []).map((row) => projectAgentRunRecord(row));
    } catch (error) {
      logger.warn('Artemis logs: agent-run rows unavailable', error.message);
      sourceError = sourceError || 'agent_run_rows';
    }

    res.json({
      systemLogs,
      decisions,
      total: advisoryTotal != null ? advisoryTotal : systemLogs.length,
      advisoryTotal,
      agentRunTotal,
      limit,
      offset,
      loadedAdvisory: systemLogs.length,
      loadedAgentRuns: decisions.length,
      detailsAvailable: systemLogs.length > 0 || decisions.length > 0,
      sourceError,
    });
  } catch (error) {
    logger.error('Failed to fetch Artemis logs:', error);
    res.status(500).json({ error: 'Failed to fetch logs' });
  }
});

// Clear Artemis logs
router.delete('/logs', authenticate, authorize('admin'), async (req, res) => {
  try {
    const { days = 30 } = req.query;

    // Delete old system logs
    const systemResult = await query(
      `DELETE FROM system_logs 
       WHERE category = 'artemis_decision' 
       AND created_at < NOW() - INTERVAL '${parseInt(days)} days'
       RETURNING id`
    );

    // Delete old AI decisions
    const decisionsResult = await query(
      `DELETE FROM ai_decisions 
       WHERE created_at < NOW() - INTERVAL '${parseInt(days)} days'
       RETURNING id`
    );

    res.json({
      message: 'Logs cleared successfully',
      systemLogsDeleted: systemResult.rows?.length || 0,
      decisionsDeleted: decisionsResult.rows?.length || 0,
    });
  } catch (error) {
    logger.error('Failed to clear logs:', error);
    res.status(500).json({ error: 'Failed to clear logs' });
  }
});

// General config update (used by Settings tabs)
router.put('/config', authenticateStrict, requireCapability(CAP.ARTEMIS_STATE_WRITE), validateBody(artemisConfigPutSchema), async (req, res) => {
  try {
    const updates = req.body;

    // Get latest Artemis state
    const stateResult = await query('SELECT id, config FROM artemis_state ORDER BY created_at DESC LIMIT 1');

    if (stateResult.rows.length === 0) {
      // Create initial state if not exists
      const createResult = await query(
        `INSERT INTO artemis_state (status, mode, strategy, config) 
         VALUES ('active', 'demo', 'mixture_of_experts', $1) 
         RETURNING *`,
        [JSON.stringify(updates)]
      );
      return res.json(createResult.rows[0]);
    }

    const { id, config } = stateResult.rows[0];
    const currentConfig = config || {};

    // Deep merge configs
    const newConfig = {
      ...currentConfig,
      ...updates,
      decisionEngine: {
        ...(currentConfig.decisionEngine || {}),
        ...(updates.decisionEngine || {}),
      },
    };

    const updateResult = await query(
      'UPDATE artemis_state SET config = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
      [JSON.stringify(newConfig), id]
    );

    res.json(updateResult.rows[0]);
  } catch (error) {
    logger.error('Failed to update Artemis config:', error);
    res.status(500).json({ error: 'Failed to update configuration' });
  }
});

// ============================================================================
// LEARNING SYSTEM ENDPOINT — Auto-fed from ai_decisions
// ============================================================================
router.get('/learning', authenticate, async (req, res) => {
  try {
    // Fetch improvements
    const improvementsResult = await query(`
      SELECT 
        id,
        decision_id,
        agent_id,
        area,
        method,
        impact,
        source,
        metadata,
        created_at as timestamp
      FROM ai_learning_events
      WHERE event_type = 'improvement'
      ORDER BY created_at DESC
      LIMIT 100
    `);

    // Fetch mistakes
    const mistakesResult = await query(`
      SELECT 
        id,
        decision_id,
        agent_id,
        area as type,
        correction,
        learned,
        impact,
        source,
        metadata,
        created_at as timestamp
      FROM ai_learning_events
      WHERE event_type = 'mistake'
      ORDER BY created_at DESC
      LIMIT 100
    `);

    // Calculate metrics
    const totalEvents = improvementsResult.rows.length + mistakesResult.rows.length;
    const learnedMistakes = mistakesResult.rows.filter(m => m.learned).length;
    const learningRate = totalEvents > 0 ? (learnedMistakes / mistakesResult.rows.length) * 100 : 0;

    // Calculate adaptation speed (improvements per day)
    const improvements = improvementsResult.rows;
    let adaptationSpeed = 0;
    if (improvements.length >= 2) {
      const firstTime = new Date(improvements[improvements.length - 1].timestamp).getTime();
      const lastTime = new Date(improvements[0].timestamp).getTime();
      const daysDiff = (lastTime - firstTime) / (1000 * 60 * 60 * 24);
      adaptationSpeed = daysDiff > 0 ? (improvements.length / daysDiff) : 0;
    }

    res.json({
      improvements: improvementsResult.rows,
      mistakes: mistakesResult.rows,
      learningRate: Math.round(learningRate * 10) / 10,
      adaptationSpeed: Math.round(adaptationSpeed * 10) / 10,
      metrics: {
        totalImprovements: improvementsResult.rows.length,
        totalMistakes: mistakesResult.rows.length,
        learnedMistakes,
        pendingMistakes: mistakesResult.rows.length - learnedMistakes,
        autoGenerated: improvementsResult.rows.filter(i => i.source === 'auto').length +
          mistakesResult.rows.filter(m => m.source === 'auto').length,
        manualAnnotations: improvementsResult.rows.filter(i => i.source !== 'auto').length +
          mistakesResult.rows.filter(m => m.source !== 'auto').length
      },
      lastUpdated: new Date().toISOString()
    });
  } catch (error) {
    logger.error('Failed to fetch learning system:', error);
    res.status(500).json({
      error: 'Failed to fetch learning system',
      improvements: [],
      mistakes: [],
      learningRate: 0,
      adaptationSpeed: 0,
      metrics: { totalImprovements: 0, totalMistakes: 0, learnedMistakes: 0, pendingMistakes: 0, autoGenerated: 0, manualAnnotations: 0 },
      lastUpdated: new Date().toISOString()
    });
  }
});

// Mark mistake as learned
router.patch('/learning/mistake/:id/mark-learned', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    await query(
      'UPDATE ai_learning_events SET learned = true, updated_at = NOW() WHERE id = $1 AND event_type = $2',
      [id, 'mistake']
    );
    res.json({ success: true });
  } catch (error) {
    logger.error('Failed to mark mistake as learned:', error);
    res.status(500).json({ error: 'Failed to update mistake' });
  }
});

// Manual learning event (annotation only)
router.post('/learning/event', authenticate, authorize('admin'), async (req, res) => {
  try {
    const { eventType, agentId, area, method, impact, correction, metadata } = req.body;

    const result = await query(`
      INSERT INTO ai_learning_events (
        event_type, agent_id, area, method, impact, correction, source, metadata
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING *
    `, [eventType, agentId, area, method, impact, correction, 'manual', JSON.stringify(metadata || {})]);

    res.status(201).json(result.rows[0]);
  } catch (error) {
    logger.error('Failed to create learning event:', error);
    res.status(500).json({ error: 'Failed to create learning event' });
  }
});

// ============================================================================
// ORCHESTRATION ENDPOINT — Real-time Agent Task Tracking
// ============================================================================
router.get('/orchestration', authenticateStrict, requireCapability(CAP.AI_AGENT_READ), async (req, res) => {
  try {
    // 1. Get active agents
    const agentsResult = await query(
      'SELECT * FROM ai_agents WHERE status = $1 AND is_enabled = true ORDER BY name',
      ['active']
    );
    const activeAgents = agentsResult.rows.length;

    // 2. Get recent agent tasks (decisions = tasks)
    const tasksResult = await query(`
      SELECT 
        d.id,
        d.agent_id,
        d.decision_type,
        d.confidence,
        d.was_successful,
        d.execution_time_ms,
        d.created_at,
        d.metadata,
        a.name as agent_name
      FROM ai_decisions d
      LEFT JOIN ai_agents a ON d.agent_id = a.id
      WHERE d.created_at > NOW() - INTERVAL '24 hours'
      ORDER BY d.created_at DESC
      LIMIT 100
    `);

    // 3. Map decisions to AgentTask format
    const agentTasks = tasksResult.rows.map(row => {
      // Determine status based on decision outcome
      let status = 'completed';
      if (row.was_successful === false) {
        status = 'failed';
      } else if (row.was_successful === null) {
        status = 'running';
      }

      // Map confidence to priority
      const confidence = parseFloat(row.confidence) || 50;
      let priority = 'low';
      if (confidence > 80) priority = 'critical';
      else if (confidence > 60) priority = 'high';
      else if (confidence > 40) priority = 'medium';

      return {
        id: row.id,
        agentId: row.agent_id,
        agentName: row.agent_name,
        type: row.decision_type,
        status,
        priority,
        startedAt: row.created_at,
        completedAt: status === 'completed' || status === 'failed' ? row.created_at : null,
        executionTimeMs: row.execution_time_ms,
        result: row.metadata
      };
    });

    // 4. Calculate resource allocation per agent
    const resourceAllocation = {};
    for (const agent of agentsResult.rows) {
      const agentTasksForAgent = tasksResult.rows.filter(t => t.agent_id === agent.id);
      const taskCount = agentTasksForAgent.length;

      // Calculate resource metrics
      const avgExecutionTime = taskCount > 0
        ? agentTasksForAgent.reduce((sum, t) => sum + (t.execution_time_ms || 0), 0) / taskCount
        : 0;

      resourceAllocation[agent.id] = {
        agentName: agent.name,
        cpu: Math.min(100, Math.round(taskCount * 5)), // 5% per task
        memory: Math.min(100, Math.round(taskCount * 3)), // 3% per task
        apiQuota: Math.max(0, 100 - taskCount), // Decrease quota with usage
        taskCount,
        avgExecutionTimeMs: Math.round(avgExecutionTime)
      };
    }

    res.json({
      activeAgents,
      agentTasks,
      resourceAllocation,
      lastUpdated: new Date().toISOString()
    });
  } catch (error) {
    logger.error('Failed to fetch orchestration state:', error);
    res.status(500).json({
      error: 'Failed to fetch orchestration state',
      activeAgents: 0,
      agentTasks: [],
      resourceAllocation: {},
      lastUpdated: new Date().toISOString()
    });
  }
});

export default router;