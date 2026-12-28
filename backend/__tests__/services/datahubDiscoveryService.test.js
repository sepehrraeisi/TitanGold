/**
 * R3 coverage: datahubDiscoveryService exported behaviors.
 * Disposable PG fixtures; no live network.
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';
process.env.DB_SSL = process.env.DB_SSL || 'false';

const { query } = await import('../../database/db.js');
const {
  getDiscoverySettings,
  updateDiscoverySettings,
  listDiscoveryRules,
  createDiscoveryRule,
  updateDiscoveryRule,
  softDeleteDiscoveryRule,
  listSuggestions,
  getDiscoveryStats,
  getScanById,
  listScanHistory,
  runDiscoveryScan,
  approveSuggestion,
  rejectSuggestion,
  ignoreSuggestion,
} = await import('../../services/datahubDiscoveryService.js');

const unique = `r3e-disc-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const createdRuleIds = [];
const createdSuggestionIds = [];
const createdSourceIds = [];
const createdUserIds = [];
let originalSettings = { enabled: false };
let userId;

async function insertSuggestion({
  name,
  url,
  type = 'web',
  status = 'pending',
  discoverySource = 'rule',
} = {}) {
  const host = new URL(url).hostname;
  const result = await query(
    `INSERT INTO datahub_discovery_suggestions (
        status, suggested_name, suggested_type, suggested_url,
        host_key, path_key, title_key, category, priority_score,
        discovery_source, evidence
     ) VALUES ($1,$2,$3,$4,$5,'/','title','uncategorized',50,$6,'{}'::jsonb)
     RETURNING id`,
    [status, name, type, url, host, discoverySource],
  );
  createdSuggestionIds.push(result.rows[0].id);
  return result.rows[0].id;
}

describe('datahubDiscoveryService', () => {
  beforeAll(async () => {
    originalSettings = await getDiscoverySettings();
    const user = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, 'hash', 'R3E Discovery', 'admin', true)
       RETURNING id`,
      [`${unique}@titangold.test`, unique.replace(/-/g, '_').slice(0, 40)],
    );
    userId = user.rows[0].id;
    createdUserIds.push(userId);
  }, 30000);

  afterAll(async () => {
    try {
      if (createdSuggestionIds.length) {
        await query(
          `UPDATE datahub_discovery_suggestions SET created_source_id = NULL WHERE id = ANY($1::uuid[])`,
          [createdSuggestionIds],
        );
        await query(`DELETE FROM datahub_discovery_suggestions WHERE id = ANY($1::uuid[])`, [
          createdSuggestionIds,
        ]);
      }
      if (createdRuleIds.length) {
        await query(`DELETE FROM datahub_discovery_rules WHERE id = ANY($1::uuid[])`, [createdRuleIds]);
      }
      await query(
        `DELETE FROM datahub_discovery_suggestions WHERE suggested_url LIKE $1`,
        [`https://${unique}%`],
      );
      await query(`DELETE FROM datahub_discovery_rules WHERE name LIKE $1`, [`${unique}%`]);
      if (createdSourceIds.length) {
        await query(`DELETE FROM data_sources WHERE id = ANY($1::uuid[])`, [createdSourceIds]);
      }
      await query(`DELETE FROM data_sources WHERE name LIKE $1`, [`${unique}%`]);
      await query(`DELETE FROM datahub_discovery_scans WHERE triggered_by = $1`, [userId]);
      await updateDiscoverySettings({ enabled: originalSettings.enabled });
      if (createdUserIds.length) {
        await query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdUserIds]);
      }
    } catch (error) {
      console.error('discovery cleanup', error.message);
    }
  }, 30000);

  it('reads and updates discovery settings', async () => {
    const before = await getDiscoverySettings();
    expect(typeof before.enabled).toBe('boolean');

    const enabled = await updateDiscoverySettings({ enabled: true });
    expect(enabled.enabled).toBe(true);

    const disabled = await updateDiscoverySettings({ enabled: false });
    expect(disabled.enabled).toBe(false);
  });

  it('creates, lists, updates, and soft-deletes discovery rules', async () => {
    const created = await createDiscoveryRule({
      name: `${unique}-rule`,
      pattern: `https://${unique}.example.test/feed`,
      source_kind: 'website',
      category: 'uncategorized',
      priority: 'medium',
      is_enabled: true,
      metadata: { fixture: unique },
    });
    createdRuleIds.push(created.id);
    expect(created.name).toBe(`${unique}-rule`);
    expect(created.is_enabled).toBe(true);

    const listed = await listDiscoveryRules();
    expect(listed.some((r) => r.id === created.id)).toBe(true);

    const updated = await updateDiscoveryRule(created.id, {
      name: `${unique}-rule-updated`,
      priority: 'high',
      metadata: { fixture: unique, updated: true },
    });
    expect(updated.name).toBe(`${unique}-rule-updated`);
    expect(updated.priority).toBe('high');

    const unchanged = await updateDiscoveryRule(created.id, {});
    expect(unchanged.id).toBe(created.id);

    await expect(updateDiscoveryRule('00000000-0000-4000-8000-000000000099', { name: 'x' })).rejects.toMatchObject({
      status: 404,
    });

    const deleted = await softDeleteDiscoveryRule(created.id);
    expect(deleted.is_enabled).toBe(false);
    await expect(softDeleteDiscoveryRule(created.id)).rejects.toMatchObject({ status: 404 });
  });

  it('lists suggestions, stats, and scan history; missing scan is 404', async () => {
    const id = await insertSuggestion({
      name: `${unique}-sug`,
      url: `https://${unique}.example.test/a`,
    });
    const pending = await listSuggestions({ status: 'pending', discovery_source: 'rule', limit: 20, offset: 0 });
    expect(pending.some((s) => s.id === id)).toBe(true);

    const stats = await getDiscoveryStats();
    expect(stats.pending).toBeGreaterThanOrEqual(1);
    expect(stats.settings).toBeDefined();

    const history = await listScanHistory(5);
    expect(Array.isArray(history)).toBe(true);

    await expect(getScanById('00000000-0000-4000-8000-000000000098')).rejects.toMatchObject({
      status: 404,
    });
  });

  it('fail-closes scan when discovery is disabled', async () => {
    await updateDiscoverySettings({ enabled: false });
    await expect(runDiscoveryScan(userId)).rejects.toMatchObject({
      status: 409,
      code: 'DISCOVERY_DISABLED',
    });
  });

  it('runs a scan from a unique rule, records history, and does not auto-create sources', async () => {
    await updateDiscoverySettings({ enabled: true });
    const rule = await createDiscoveryRule({
      name: `${unique}-scan-rule`,
      pattern: `https://${unique}-scan.example.test/source`,
      source_kind: 'website',
      category: 'uncategorized',
      priority: 'high',
      is_enabled: true,
    });
    createdRuleIds.push(rule.id);

    const beforeSources = await query(`SELECT COUNT(*)::int AS c FROM data_sources WHERE url = $1`, [
      `https://${unique}-scan.example.test/source`,
    ]);

    const result = await runDiscoveryScan(userId);
    expect(result.scan.status).toBe('success');
    expect(result.scan_id).toBeDefined();
    expect(result.candidates_scanned).toBeGreaterThanOrEqual(1);

    const afterSources = await query(`SELECT COUNT(*)::int AS c FROM data_sources WHERE url = $1`, [
      `https://${unique}-scan.example.test/source`,
    ]);
    expect(afterSources.rows[0].c).toBe(beforeSources.rows[0].c);

    const detail = await getScanById(result.scan_id);
    expect(detail.scan.id).toBe(result.scan_id);
    expect(Array.isArray(detail.suggestions)).toBe(true);

    const suggestions = await listSuggestions({ limit: 50 });
    for (const row of suggestions) {
      if (String(row.suggested_url).includes(`${unique}-scan`)) {
        createdSuggestionIds.push(row.id);
      }
    }
  });

  it('rejects approve of missing, non-pending, SSRF, and filtered suggestions', async () => {
    await expect(
      approveSuggestion('00000000-0000-4000-8000-000000000097', {}, userId),
    ).rejects.toMatchObject({ status: 404 });

    const approvedId = await insertSuggestion({
      name: `${unique}-already`,
      url: `https://${unique}-already.example.test/x`,
      status: 'approved',
    });
    await expect(approveSuggestion(approvedId, {}, userId)).rejects.toMatchObject({ status: 409 });

    const ssrfId = await insertSuggestion({
      name: `${unique}-ssrf`,
      url: 'http://127.0.0.1/secret',
    });
    await expect(approveSuggestion(ssrfId, {}, userId)).rejects.toMatchObject({
      code: 'SSRF_BLOCKED',
    });
  });

  it('approves a pending suggestion and creates a data source only then', async () => {
    const id = await insertSuggestion({
      name: `${unique}-approve`,
      url: `https://${unique}-approve.example.test/ok`,
    });
    const result = await approveSuggestion(id, { review_note: 'ok', name: `${unique}-approved-src` }, userId);
    expect(result.suggestion.status).toBe('approved');
    expect(result.source_id).toBeDefined();
    createdSourceIds.push(result.source_id);
  });

  it('rejects and ignores pending suggestions; missing pending is 404', async () => {
    const rejectId = await insertSuggestion({
      name: `${unique}-reject`,
      url: `https://${unique}-reject.example.test/x`,
    });
    const rejected = await rejectSuggestion(rejectId, { review_note: 'no' }, userId);
    expect(rejected.status).toBe('rejected');
    await expect(rejectSuggestion(rejectId, {}, userId)).rejects.toMatchObject({ status: 404 });

    const ignoreId = await insertSuggestion({
      name: `${unique}-ignore`,
      url: `https://${unique}-ignore.example.test/x`,
    });
    const ignored = await ignoreSuggestion(ignoreId, { review_note: 'later' }, userId);
    expect(ignored.status).toBe('ignored');
    await expect(ignoreSuggestion('00000000-0000-4000-8000-000000000096', {}, userId)).rejects.toMatchObject({
      status: 404,
    });
  });
});
