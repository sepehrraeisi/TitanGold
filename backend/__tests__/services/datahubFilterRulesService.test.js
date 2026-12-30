/**
 * R3 coverage: datahubFilterRulesService.
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';

const { query } = await import('../../database/db.js');
const {
  evaluateFilterRules,
  createIngestionFilterEvaluator,
  enforceIngestionFilter,
  listFilterRules,
  getFilterRule,
  createFilterRule,
  updateFilterRule,
  softDeleteFilterRule,
} = await import('../../services/datahubFilterRulesService.js');

const unique = `r3e-filter-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const createdIds = [];
let userId;
let sourceId;

describe('datahubFilterRulesService', () => {
  beforeAll(async () => {
    const user = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, 'hash', 'R3E Filter', 'admin', true) RETURNING id`,
      [`${unique}@titangold.test`, unique.replace(/-/g, '_').slice(0, 40)],
    );
    userId = user.rows[0].id;
    const source = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config)
       VALUES ($1, 'web', $2, 'uncategorized', true, '{}'::jsonb) RETURNING id`,
      [`${unique}-src`, `https://${unique}.example.test/`],
    );
    sourceId = source.rows[0].id;
  }, 30000);

  afterAll(async () => {
    try {
      if (createdIds.length) {
        await query(`DELETE FROM datahub_filter_rules WHERE id = ANY($1::uuid[])`, [createdIds]);
      }
      await query(`DELETE FROM datahub_filter_rules WHERE pattern LIKE $1`, [`%${unique}%`]);
      if (sourceId) await query(`DELETE FROM data_sources WHERE id = $1`, [sourceId]);
      if (userId) await query(`DELETE FROM users WHERE id = $1`, [userId]);
    } catch (error) {
      console.error('filter rules cleanup', error.message);
    }
  });

  it('creates blacklist and whitelist rules, lists and gets them', async () => {
    const blacklist = await createFilterRule(
      {
        rule_type: 'blacklist',
        scope: 'keyword',
        pattern: `${unique}-blocked`,
        match_type: 'contains',
        apply_target: 'ingestion',
        priority: 200,
        reason: 'test block',
      },
      userId,
    );
    createdIds.push(blacklist.id);
    expect(blacklist.action).toBe('block');

    const whitelist = await createFilterRule(
      {
        rule_type: 'whitelist',
        scope: 'domain',
        pattern: `${unique}.example.test`,
        match_type: 'contains',
        apply_target: 'both',
        priority: 300,
      },
      userId,
    );
    createdIds.push(whitelist.id);
    expect(whitelist.action).toBe('allow');

    const listed = await listFilterRules({ rule_type: 'blacklist', scope: 'keyword', active_only: true });
    expect(listed.some((r) => r.id === blacklist.id)).toBe(true);

    const got = await getFilterRule(blacklist.id);
    expect(got.pattern).toBe(`${unique}-blocked`);
    await expect(getFilterRule('00000000-0000-4000-8000-000000000091')).rejects.toMatchObject({
      status: 404,
    });
  });

  it('rejects invalid regex and duplicate rules', async () => {
    await expect(
      createFilterRule(
        {
          rule_type: 'blacklist',
          scope: 'keyword',
          pattern: '(',
          match_type: 'regex',
        },
        userId,
      ),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      createFilterRule(
        {
          rule_type: 'blacklist',
          scope: 'keyword',
          pattern: `${unique}-blocked`,
          match_type: 'contains',
        },
        userId,
      ),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('evaluates keyword, domain, source, whitelist win, and no-match allow', async () => {
    const blocked = await evaluateFilterRules({
      url: `https://other.test/${unique}`,
      text: `headline ${unique}-blocked here`,
      apply_target: 'ingestion',
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.decision).toBe('blocked');

    const allowedByWhitelist = await evaluateFilterRules({
      url: `https://${unique}.example.test/news`,
      text: `headline ${unique}-blocked here`,
      apply_target: 'ingestion',
    });
    expect(allowedByWhitelist.allowed).toBe(true);

    const noMatch = await evaluateFilterRules({
      url: 'https://unrelated.example.test/',
      text: 'plain text',
      apply_target: 'publishing',
    });
    expect(noMatch.allowed).toBe(true);
    expect(noMatch.reason).toBe('no_matching_rules');

    const sourceRule = await createFilterRule(
      {
        rule_type: 'blacklist',
        scope: 'source',
        pattern: sourceId,
        match_type: 'exact',
        apply_target: 'ingestion',
        priority: 50,
      },
      userId,
    );
    createdIds.push(sourceRule.id);

    const sourceHit = await evaluateFilterRules({
      source_id: sourceId,
      url: 'https://safe.example.test/',
      text: 'ok',
      apply_target: 'ingestion',
    });
    expect(sourceHit.allowed).toBe(false);

    const evaluator = await createIngestionFilterEvaluator();
    const cached = evaluator({ source_id: sourceId, url: 'https://safe.example.test/', text: 'ok' });
    expect(cached.allowed).toBe(false);
  });

  it('enforceIngestionFilter fail-closes on blacklist match', async () => {
    await expect(
      enforceIngestionFilter({
        source_id: sourceId,
        url: `https://news.test/${unique}`,
        text: `${unique}-blocked content`,
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FILTER_BLOCKED' });

    const ok = await enforceIngestionFilter({
      url: 'https://clean.example.test/',
      text: 'clean headline',
      metadata: { title: 'clean headline' },
    });
    expect(ok.allowed).toBe(true);
  });

  it('updates, validates regex on update, and soft-deletes', async () => {
    const rule = await createFilterRule(
      {
        rule_type: 'whitelist',
        scope: 'keyword',
        pattern: `${unique}-update`,
        match_type: 'contains',
        apply_target: 'ingestion',
      },
      userId,
    );
    createdIds.push(rule.id);

    const updated = await updateFilterRule(rule.id, {
      rule_type: 'blacklist',
      pattern: `${unique}-update-b`,
      is_active: true,
      metadata: { n: 1 },
      reason: 'changed',
    });
    expect(updated.action).toBe('block');
    expect(updated.pattern).toBe(`${unique}-update-b`);

    await expect(updateFilterRule(rule.id, { match_type: 'regex', pattern: '(' })).rejects.toMatchObject({
      status: 400,
    });

    const noOp = await updateFilterRule(rule.id, {});
    expect(noOp.id).toBe(rule.id);

    const deleted = await softDeleteFilterRule(rule.id);
    expect(deleted.is_active).toBe(false);
    await expect(softDeleteFilterRule(rule.id)).rejects.toMatchObject({ status: 404 });
  });

  it('deactivates a source when a source-scope blacklist is created', async () => {
    const deactivateSource = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config)
       VALUES ($1, 'web', $2, 'uncategorized', true, '{}'::jsonb) RETURNING id`,
      [`${unique}-deact`, `https://${unique}-deact.example.test/`],
    );
    const deactivateId = deactivateSource.rows[0].id;
    const created = await createFilterRule(
      {
        rule_type: 'blacklist',
        scope: 'source',
        pattern: deactivateId,
        match_type: 'exact',
        apply_target: 'both',
        priority: 10,
      },
      userId,
    );
    createdIds.push(created.id);
    const row = await query(`SELECT is_active FROM data_sources WHERE id = $1`, [deactivateId]);
    expect(row.rows[0].is_active).toBe(false);
    await query(`DELETE FROM datahub_filter_rules WHERE id = $1`, [created.id]);
    await query(`DELETE FROM data_sources WHERE id = $1`, [deactivateId]);
  });
});
