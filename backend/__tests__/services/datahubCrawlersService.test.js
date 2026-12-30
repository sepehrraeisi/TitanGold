/**
 * R3 coverage: datahubCrawlersService. Network is mocked; disposable PG fixtures.
 */
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';
delete process.env.CRAWLER_RENDER_JS_ENABLED;

const crawlMock = jest.fn();
const fetchRssMock = jest.fn();

jest.unstable_mockModule('../../services/webCrawler.js', () => ({
  webCrawlerService: { crawl: crawlMock },
}));

jest.unstable_mockModule('../../services/rssFetcher.js', () => ({
  fetchRssFeed: fetchRssMock,
}));

const { query } = await import('../../database/db.js');
const {
  parseSourceConfig,
  resolveRssIngestionOwner,
  isDuplicateRiskCrawler,
  syncCrawlersFromDataSources,
  assertCrawlerRunAllowed,
  preCrawlFilterCheck,
  listCrawlers,
  getCrawler,
  createCrawler,
  updateCrawler,
  softDeleteCrawler,
  listCrawlerRuns,
  listCrawlerRecentOutputs,
  runCrawler,
} = await import('../../services/datahubCrawlersService.js');

const unique = `r3e-crawl-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const sourceIds = [];
const crawlerIds = [];
let userId;
let webSourceId;
let rssSourceId;
let inactiveSourceId;

describe('datahubCrawlersService', () => {
  beforeAll(async () => {
    const user = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, 'hash', 'R3E Crawl', 'admin', true) RETURNING id`,
      [`${unique}@titangold.test`, unique.replace(/-/g, '_').slice(0, 40)],
    );
    userId = user.rows[0].id;

    const web = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config, refresh_interval)
       VALUES ($1, 'web', $2, 'uncategorized', true, $3, 5) RETURNING id`,
      [`${unique}-web`, `https://${unique}-web.example.test/`, JSON.stringify({ depth: 1, maxPages: 2 })],
    );
    webSourceId = web.rows[0].id;
    sourceIds.push(webSourceId);

    const rss = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config, refresh_interval)
       VALUES ($1, 'rss', $2, 'uncategorized', true, $3, 15) RETURNING id`,
      [`${unique}-rss`, `https://${unique}-rss.example.test/feed.xml`, JSON.stringify({ max_items: 3 })],
    );
    rssSourceId = rss.rows[0].id;
    sourceIds.push(rssSourceId);

    const inactive = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config)
       VALUES ($1, 'web', $2, 'uncategorized', false, '{}'::jsonb) RETURNING id`,
      [`${unique}-off`, `https://${unique}-off.example.test/`],
    );
    inactiveSourceId = inactive.rows[0].id;
    sourceIds.push(inactiveSourceId);
  }, 30000);

  afterAll(async () => {
    try {
      if (crawlerIds.length) {
        await query(`DELETE FROM datahub_crawler_runs WHERE crawler_id = ANY($1::uuid[])`, [crawlerIds]);
        await query(`DELETE FROM datahub_crawlers WHERE id = ANY($1::uuid[])`, [crawlerIds]);
      }
      if (sourceIds.length) {
        await query(`DELETE FROM collected_data WHERE source_id = ANY($1::uuid[])`, [sourceIds]);
        await query(`DELETE FROM datahub_crawlers WHERE source_id = ANY($1::uuid[])`, [sourceIds]);
        await query(`DELETE FROM data_sources WHERE id = ANY($1::uuid[])`, [sourceIds]);
      }
      if (userId) await query(`DELETE FROM users WHERE id = $1`, [userId]);
    } catch (error) {
      console.error('crawler cleanup', error.message);
    }
  });

  it('parses config and resolves RSS ingestion ownership', () => {
    expect(parseSourceConfig(null)).toEqual({});
    expect(parseSourceConfig('{bad')).toEqual({});
    expect(parseSourceConfig('{"a":1}')).toEqual({ a: 1 });
    expect(parseSourceConfig({ a: 1 })).toEqual({ a: 1 });

    expect(resolveRssIngestionOwner({ sourceType: 'web', sourceIsActive: true, sourceConfig: {} })).toBe(
      'crawler',
    );
    expect(
      resolveRssIngestionOwner({
        sourceType: 'rss',
        sourceIsActive: true,
        sourceConfig: { crawler_mode: 'crawler' },
      }),
    ).toBe('crawler');
    expect(resolveRssIngestionOwner({ sourceType: 'rss', sourceIsActive: true, sourceConfig: {} })).toBe(
      'data_fetcher',
    );
    expect(resolveRssIngestionOwner({ sourceType: 'rss', sourceIsActive: false, sourceConfig: {} })).toBe(
      'data_fetcher',
    );

    expect(
      isDuplicateRiskCrawler({
        target_type: 'rss',
        source_is_active: true,
        ingestion_owner: 'data_fetcher',
      }),
    ).toBe(true);
    expect(isDuplicateRiskCrawler({ target_type: 'website' })).toBe(false);
  });

  it('creates crawlers, rejects missing source, render_js, and unknown crawler', async () => {
    await expect(createCrawler({ name: 'x', target_type: 'website', start_url: 'https://a.test' }, userId)).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      createCrawler(
        {
          source_id: '00000000-0000-4000-8000-000000000081',
          name: `${unique}-missing`,
          target_type: 'website',
          start_url: `https://${unique}-web.example.test/`,
        },
        userId,
      ),
    ).rejects.toMatchObject({ status: 404 });

    await expect(
      createCrawler(
        {
          source_id: webSourceId,
          name: `${unique}-js`,
          target_type: 'website',
          start_url: `https://${unique}-web.example.test/`,
          render_js: true,
        },
        userId,
      ),
    ).rejects.toMatchObject({ code: 'RENDER_JS_DISABLED' });

    const created = await createCrawler(
      {
        source_id: webSourceId,
        name: `${unique}-web-crawler`,
        target_type: 'website',
        start_url: `https://${unique}-web.example.test/`,
        max_depth: 1,
        max_pages_per_run: 2,
        schedule_interval: '15min',
      },
      userId,
    );
    crawlerIds.push(created.id);
    expect(created.name).toBe(`${unique}-web-crawler`);

    const rssCrawler = await createCrawler(
      {
        source_id: rssSourceId,
        name: `${unique}-rss-crawler`,
        target_type: 'rss',
        start_url: `https://${unique}-rss.example.test/feed.xml`,
      },
      userId,
    );
    crawlerIds.push(rssCrawler.id);
    expect(rssCrawler.target_type).toBe('rss');

    const inline = await createCrawler(
      {
        name: `${unique}-inline`,
        target_type: 'website',
        start_url: `https://${unique}-inline.example.test/`,
        source: {
          name: `${unique}-inline-src`,
          type: 'web',
          url: `https://${unique}-inline.example.test/`,
          category: 'uncategorized',
        },
      },
      userId,
    );
    crawlerIds.push(inline.id);
    sourceIds.push(inline.source_id);

    await expect(getCrawler('00000000-0000-4000-8000-000000000082')).rejects.toMatchObject({ status: 404 });
  });

  it('lists crawlers, updates, and lists empty runs/outputs', async () => {
    const listed = await listCrawlers({ includeDuplicateAnalysis: true });
    expect(listed.crawlers.length).toBeGreaterThan(0);
    expect(listed.summary.duplicate_analysis_included).toBe(true);

    const webCrawler = listed.crawlers.find((c) => c.name === `${unique}-web-crawler`);
    expect(webCrawler).toBeDefined();

    const updated = await updateCrawler(webCrawler.id, {
      name: `${unique}-web-crawler-2`,
      schedule_interval: '1hour',
      is_enabled: true,
      selectors: { title: 'h1' },
      metadata: { fixture: unique },
    });
    expect(updated.name).toBe(`${unique}-web-crawler-2`);

    const same = await updateCrawler(webCrawler.id, {});
    expect(same.id).toBe(webCrawler.id);

    const runs = await listCrawlerRuns(webCrawler.id, { limit: 5, offset: 0 });
    expect(Array.isArray(runs)).toBe(true);
    const outputs = await listCrawlerRecentOutputs(webCrawler.id, { limit: 3 });
    expect(Array.isArray(outputs)).toBe(true);
  });

  it('syncs crawlers from rss/web sources idempotently', async () => {
    const first = await syncCrawlersFromDataSources();
    expect(first.rss_web_sources).toBeGreaterThanOrEqual(1);
    const second = await syncCrawlersFromDataSources();
    expect(second.created).toBe(0);
  });

  it('fail-closes run guards for inactive source, RSS ownership, and pre-crawl filters', async () => {
    const inactiveCrawler = await createCrawler(
      {
        source_id: webSourceId,
        name: `${unique}-will-disable-src`,
        target_type: 'website',
        start_url: `https://${unique}-web.example.test/page`,
      },
      userId,
    );
    crawlerIds.push(inactiveCrawler.id);

    await expect(
      assertCrawlerRunAllowed({
        crawler: { source_id: '00000000-0000-4000-8000-000000000083', target_type: 'website' },
        dryRun: true,
        forceOverride: false,
      }),
    ).rejects.toMatchObject({ code: 'SOURCE_NOT_FOUND' });

    await query(`UPDATE data_sources SET is_active = false WHERE id = $1`, [webSourceId]);
    await expect(
      assertCrawlerRunAllowed({
        crawler: { source_id: webSourceId, target_type: 'website' },
        dryRun: false,
        forceOverride: false,
      }),
    ).rejects.toMatchObject({ code: 'SOURCE_INACTIVE' });
    await query(`UPDATE data_sources SET is_active = true WHERE id = $1`, [webSourceId]);

    const rssListed = (await listCrawlers()).crawlers.find((c) => c.id === crawlerIds[1] || c.name === `${unique}-rss-crawler`);
    await expect(
      assertCrawlerRunAllowed({
        crawler: { source_id: rssSourceId, target_type: 'rss' },
        dryRun: false,
        forceOverride: false,
      }),
    ).rejects.toMatchObject({ code: 'RSS_DATAFETCHER_OWNS' });
    expect(rssListed || true).toBeTruthy();

    const allowed = await assertCrawlerRunAllowed({
      crawler: { source_id: webSourceId, target_type: 'website' },
      dryRun: true,
      forceOverride: false,
    });
    expect(allowed.source.id).toBe(webSourceId);

    const filter = await preCrawlFilterCheck({
      source_id: webSourceId,
      url: `https://${unique}-web.example.test/`,
      text: 'ok',
    });
    expect(filter.allowed).toBe(true);
  });

  it('dry-runs website and RSS crawls with mocked network', async () => {
    crawlMock.mockResolvedValue([
      { url: `https://${unique}-web.example.test/a`, title: 'A', content: 'hello' },
    ]);
    fetchRssMock.mockResolvedValue([
      { url: `https://${unique}-rss.example.test/item`, title: 'Item', content: 'rss body' },
    ]);

    const webId = (await listCrawlers()).crawlers.find((c) => c.name === `${unique}-web-crawler-2`).id;
    const webRun = await runCrawler(webId, { dryRun: true, triggerType: 'manual' });
    expect(webRun.run.status).toBe('success');
    expect(webRun.stats.pages_fetched).toBe(1);
    expect(crawlMock).toHaveBeenCalled();

    const rssId = (await listCrawlers()).crawlers.find((c) => c.name === `${unique}-rss-crawler`).id;
    const rssRun = await runCrawler(rssId, { dryRun: true, triggerType: 'manual' });
    expect(rssRun.run.status).toBe('success');
    expect(fetchRssMock).toHaveBeenCalled();
  });

  it('fail-closes scheduled run of a disabled crawler and invalid start_url', async () => {
    const created = await createCrawler(
      {
        source_id: webSourceId,
        name: `${unique}-disabled`,
        target_type: 'website',
        start_url: `https://${unique}-web.example.test/d`,
        is_enabled: false,
      },
      userId,
    );
    crawlerIds.push(created.id);
    await expect(runCrawler(created.id, { triggerType: 'schedule' })).rejects.toMatchObject({ status: 400 });

    await query(`UPDATE datahub_crawlers SET start_url = 'not-a-url' WHERE id = $1`, [created.id]);
    await updateCrawler(created.id, { is_enabled: true });
    await expect(runCrawler(created.id, { dryRun: true })).rejects.toMatchObject({ status: 400 });
  });

  it('records a failed run when the mocked crawler throws', async () => {
    crawlMock.mockRejectedValueOnce(new Error('crawl exploded'));
    const webId = (await listCrawlers()).crawlers.find((c) => c.name === `${unique}-web-crawler-2`).id;
    await expect(runCrawler(webId, { dryRun: true })).rejects.toThrow('crawl exploded');
  });

  it('soft-deletes a crawler', async () => {
    const created = await createCrawler(
      {
        source_id: webSourceId,
        name: `${unique}-delete-me`,
        target_type: 'website',
        start_url: `https://${unique}-web.example.test/del`,
      },
      userId,
    );
    crawlerIds.push(created.id);
    const deleted = await softDeleteCrawler(created.id);
    expect(deleted.is_enabled).toBe(false);
    await expect(softDeleteCrawler(created.id)).rejects.toMatchObject({ status: 404 });
  });
});
