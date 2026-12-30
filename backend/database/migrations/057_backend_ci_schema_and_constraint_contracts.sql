-- Backend CI schema and constraint contracts
-- Aligns existing installations with product objects required by currently
-- failing Backend tests. Idempotent for objects already created by fresh
-- schema.sql. Does not rewrite already-applied 010/011.
-- No credentials, session strings, or live provider keys.

-- Up Migration

CREATE TABLE IF NOT EXISTS telegram_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    phone VARCHAR(50) NOT NULL UNIQUE,
    label VARCHAR(255),
    status VARCHAR(50) NOT NULL DEFAULT 'pending_login',
    session_string TEXT,
    last_login_at TIMESTAMPTZ,
    last_used_at TIMESTAMPTZ,
    last_flood_until TIMESTAMPTZ,
    is_primary BOOLEAN DEFAULT FALSE,
    metadata JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT telegram_accounts_status_check
        CHECK (status IN ('active', 'disabled', 'flooded', 'error', 'pending_login'))
);

CREATE INDEX IF NOT EXISTS idx_telegram_accounts_status ON telegram_accounts(status);
CREATE INDEX IF NOT EXISTS idx_telegram_accounts_last_used ON telegram_accounts(last_used_at DESC);
CREATE INDEX IF NOT EXISTS idx_telegram_accounts_flood_until ON telegram_accounts(last_flood_until);

ALTER TABLE telegram_channels
    ADD COLUMN IF NOT EXISTS account_id UUID REFERENCES telegram_accounts(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_telegram_channels_account
    ON telegram_channels(account_id, is_active, quality_score DESC);

CREATE TABLE IF NOT EXISTS system_config (
    key VARCHAR(255) PRIMARY KEY,
    value JSONB NOT NULL,
    description TEXT,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_by UUID REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS api_integrations (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    provider VARCHAR(50) NOT NULL,
    name VARCHAR(100) NOT NULL,
    api_key_encrypted TEXT,
    base_url TEXT,
    model VARCHAR(100),
    weight NUMERIC(5,2) DEFAULT 1.0,
    enabled BOOLEAN DEFAULT TRUE,
    rate_limit_per_min INTEGER,
    daily_budget NUMERIC(20,8),
    monthly_budget NUMERIC(20,8),
    metadata JSONB,
    created_by UUID REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_api_integrations_provider_name ON api_integrations(provider, name);
CREATE INDEX IF NOT EXISTS idx_api_integrations_created_by ON api_integrations(created_by);

CREATE TABLE IF NOT EXISTS api_integration_runtime (
    integration_id UUID PRIMARY KEY REFERENCES api_integrations(id) ON DELETE CASCADE,
    status VARCHAR(50) DEFAULT 'healthy',
    cooldown_until TIMESTAMP,
    last_error TEXT,
    fail_count INTEGER DEFAULT 0,
    success_count INTEGER DEFAULT 0,
    total_requests INTEGER DEFAULT 0,
    total_cost NUMERIC(20,8) DEFAULT 0,
    last_used_at TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO system_config (key, value, description)
VALUES (
  'artemis.decision_engine',
  '{"strategy": "mixture_of_experts", "quorum": {"type": "percent", "value": 40, "min": 2}, "timeoutMs": 12000, "maxRetries": 2, "maxConcurrency": 6, "providersToUse": ["openrouter", "openai", "deepseek", "gemini"], "degradedMode": "best_effort", "aggregation": {"method": "weighted_vote", "finalSummarizer": true}}'::jsonb,
  'Artemis Decision Engine configuration'
)
ON CONFLICT (key) DO NOTHING;

INSERT INTO ai_agents (agent_key, name, type, status, is_enabled)
SELECT 'sentiment', 'Sentiment Analysis Agent', 'sentiment', 'idle', TRUE
WHERE NOT EXISTS (
  SELECT 1 FROM ai_agents WHERE agent_key = 'sentiment'
);

-- Empty TEXT[] must be rejected. array_length('{}', 1) is NULL and CHECK treats
-- NULL as pass; cardinality('{}') is 0.
ALTER TABLE webhooks DROP CONSTRAINT IF EXISTS webhooks_events_not_empty;
ALTER TABLE webhooks
  ADD CONSTRAINT webhooks_events_not_empty CHECK (cardinality(events) > 0);

-- Rollback-aware version history: skip the trigger 'update' row when the
-- application/function is recording a rollback, and stamp history with
-- clock_timestamp() so ORDER BY created_at DESC is unique.
CREATE OR REPLACE FUNCTION update_agent_version_timestamp()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.version IS DISTINCT FROM OLD.version THEN
        NEW.version_updated_at = clock_timestamp();

        IF current_setting('titangold.agent_version_change', true) IS DISTINCT FROM 'rollback' THEN
            INSERT INTO ai_agent_version_history (
                agent_id,
                agent_key,
                version,
                previous_version,
                change_type,
                change_description,
                changed_by,
                created_at
            ) VALUES (
                NEW.id,
                NEW.agent_key,
                NEW.version,
                OLD.version,
                'update',
                'Version updated from ' || OLD.version || ' to ' || NEW.version,
                'system',
                clock_timestamp()
            );
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION rollback_agent_version(
    p_agent_key VARCHAR(50),
    p_target_version VARCHAR(20),
    p_changed_by VARCHAR(100) DEFAULT 'system'
)
RETURNS JSONB AS $$
DECLARE
    v_agent_id UUID;
    v_current_version VARCHAR(20);
BEGIN
    SELECT id, version INTO v_agent_id, v_current_version
    FROM ai_agents
    WHERE agent_key = p_agent_key;

    IF v_agent_id IS NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Agent not found'
        );
    END IF;

    PERFORM set_config('titangold.agent_version_change', 'rollback', true);

    UPDATE ai_agents
    SET version = p_target_version,
        version_updated_at = clock_timestamp()
    WHERE id = v_agent_id;

    INSERT INTO ai_agent_version_history (
        agent_id,
        agent_key,
        version,
        previous_version,
        change_type,
        change_description,
        changed_by,
        created_at
    ) VALUES (
        v_agent_id,
        p_agent_key,
        p_target_version,
        v_current_version,
        'rollback',
        'Rolled back from ' || v_current_version || ' to ' || p_target_version,
        p_changed_by,
        clock_timestamp()
    );

    PERFORM set_config('titangold.agent_version_change', '', true);

    RETURN jsonb_build_object(
        'success', true,
        'agent_key', p_agent_key,
        'previous_version', v_current_version,
        'new_version', p_target_version,
        'rolled_back_at', clock_timestamp()
    );
END;
$$ LANGUAGE plpgsql;

-- Down Migration
-- Restore 010/011 contracts. Do not drop product tables still required by
-- running code: webhooks, ai_agents, telegram_channels, telegram_accounts,
-- api_integrations, api_integration_runtime, or system_config.

ALTER TABLE webhooks DROP CONSTRAINT IF EXISTS webhooks_events_not_empty;
ALTER TABLE webhooks
  ADD CONSTRAINT webhooks_events_not_empty CHECK (array_length(events, 1) > 0);

CREATE OR REPLACE FUNCTION update_agent_version_timestamp()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.version IS DISTINCT FROM OLD.version THEN
        NEW.version_updated_at = NOW();

        INSERT INTO ai_agent_version_history (
            agent_id,
            agent_key,
            version,
            previous_version,
            change_type,
            change_description,
            changed_by
        ) VALUES (
            NEW.id,
            NEW.agent_key,
            NEW.version,
            OLD.version,
            'update',
            'Version updated from ' || OLD.version || ' to ' || NEW.version,
            'system'
        );
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION rollback_agent_version(
    p_agent_key VARCHAR(50),
    p_target_version VARCHAR(20),
    p_changed_by VARCHAR(100) DEFAULT 'system'
)
RETURNS JSONB AS $$
DECLARE
    v_agent_id UUID;
    v_current_version VARCHAR(20);
BEGIN
    SELECT id, version INTO v_agent_id, v_current_version
    FROM ai_agents
    WHERE agent_key = p_agent_key;

    IF v_agent_id IS NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Agent not found'
        );
    END IF;

    UPDATE ai_agents
    SET version = p_target_version,
        version_updated_at = NOW()
    WHERE id = v_agent_id;

    INSERT INTO ai_agent_version_history (
        agent_id,
        agent_key,
        version,
        previous_version,
        change_type,
        change_description,
        changed_by
    ) VALUES (
        v_agent_id,
        p_agent_key,
        p_target_version,
        v_current_version,
        'rollback',
        'Rolled back from ' || v_current_version || ' to ' || p_target_version,
        p_changed_by
    );

    RETURN jsonb_build_object(
        'success', true,
        'agent_key', p_agent_key,
        'previous_version', v_current_version,
        'new_version', p_target_version,
        'rolled_back_at', NOW()
    );
END;
$$ LANGUAGE plpgsql;
