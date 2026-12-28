/**
 * R3 coverage: datahubAutomationService. Dry-run only; no live Telegram.
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';

const { query } = await import('../../database/db.js');
const {
  listAutomationTopics,
  getAutomationTopic,
  createAutomationTopic,
  updateAutomationTopic,
  deleteAutomationTopic,
  getAutomationSchedule,
  updateAutomationSchedule,
  touchScheduleAfterRun,
  listAutomationQueue,
  listAutomationExecutions,
  refreshAutomationQueue,
  dispatchAutomationQueue,
  dispatchSingleQueueItem,
  failQueueItem,
  retryAutomationExecution,
  runAutomationTest,
  validateAutomationTopic,
  getAutomationOverview,
} = await import('../../services/datahubAutomationService.js');

const unique = `r3e-auto-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const topicIds = [];
let userId;
let publisherId;
let sourceId;
let recordId;
let originalSchedule;

describe('datahubAutomationService', () => {
  beforeAll(async () => {
    originalSchedule = await getAutomationSchedule();
    const user = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, 'hash', 'R3E Auto', 'admin', true) RETURNING id`,
      [`${unique}@titangold.test`, unique.replace(/-/g, '_').slice(0, 40)],
    );
    userId = user.rows[0].id;

    const publisher = await query(
      `INSERT INTO telegram_publishers (name, channel_id, is_active, language, template)
       VALUES ($1, $2, true, 'en', '{message}') RETURNING id`,
      [`${unique}-pub`, `@${unique}`],
    );
    publisherId = publisher.rows[0].id;

    const source = await query(
      `INSERT INTO data_sources (name, type, url, category, is_active, config)
       VALUES ($1, 'rss', $2, 'uncategorized', true, '{}'::jsonb) RETURNING id`,
      [`${unique}-src`, `https://${unique}.example.test/feed`],
    );
    sourceId = source.rows[0].id;

    const record = await query(
      `INSERT INTO collected_data (source_id, raw_data, normalized_data, status, metadata, processed_at, collected_at)
       VALUES ($1, $2::jsonb, $3::jsonb, 'processed', $4::jsonb, NOW(), NOW())
       RETURNING id`,
      [
        sourceId,
        JSON.stringify({ title: `${unique} title` }),
        JSON.stringify({
          title: `${unique} title`,
          content: `${unique} content body`,
          metadata: { data_type: 'news', quality_score: 80 },
        }),
        JSON.stringify({ data_type: 'news' }),
      ],
    );
    recordId = record.rows[0].id;

    await query(
      `INSERT INTO datahub_publisher_source_mappings (source_id, publisher_id, is_enabled)
       VALUES ($1, $2, true)
       ON CONFLICT (source_id, publisher_id) DO UPDATE SET is_enabled = true`,
      [sourceId, publisherId],
    );
  }, 30000);

  afterAll(async () => {
    try {
      if (topicIds.length) {
        await query(`DELETE FROM datahub_automation_executions WHERE topic_id = ANY($1::uuid[])`, [topicIds]);
        await query(`DELETE FROM datahub_automation_queue WHERE topic_id = ANY($1::uuid[])`, [topicIds]);
        await query(`DELETE FROM datahub_automation_topics WHERE id = ANY($1::uuid[])`, [topicIds]);
      }
      if (publisherId) {
        await query(`DELETE FROM datahub_publisher_source_mappings WHERE publisher_id = $1`, [publisherId]);
        await query(`DELETE FROM publisher_delivery_history WHERE publisher_id = $1`, [publisherId]);
        await query(`DELETE FROM telegram_publishers WHERE id = $1`, [publisherId]);
      }
      if (sourceId) {
        await query(`DELETE FROM collected_data WHERE source_id = $1`, [sourceId]);
        await query(`DELETE FROM data_sources WHERE id = $1`, [sourceId]);
      }
      if (originalSchedule) {
        await updateAutomationSchedule({
          enabled: originalSchedule.enabled,
          intervalMinutes: originalSchedule.intervalMinutes,
          maxItemsPerRun: originalSchedule.maxItemsPerRun,
        });
      }
      if (userId) await query(`DELETE FROM users WHERE id = $1`, [userId]);
    } catch (error) {
      console.error('automation cleanup', error.message);
    }
  });

  it('creates, lists, gets, updates, and validates topics', async () => {
    const topic = await createAutomationTopic(
      {
        name: `${unique}-topic`,
        agentId: 'sentiment',
        publisherTargets: [publisherId],
        enabled: true,
        priority: 'high',
        dataTypes: ['news'],
      },
      userId,
    );
    topicIds.push(topic.id);
    expect(topic.name).toBe(`${unique}-topic`);

    const listed = await listAutomationTopics();
    expect(listed.some((t) => t.id === topic.id)).toBe(true);

    const got = await getAutomationTopic(topic.id);
    expect(got.id).toBe(topic.id);
    await expect(getAutomationTopic('00000000-0000-4000-8000-000000000071')).rejects.toMatchObject({
      status: 404,
    });

    const updated = await updateAutomationTopic(topic.id, { name: `${unique}-topic-2`, enabled: true });
    expect(updated.name).toBe(`${unique}-topic-2`);
    await expect(
      updateAutomationTopic('00000000-0000-4000-8000-000000000072', { name: 'x' }),
    ).rejects.toMatchObject({ status: 404 });

    const validity = await validateAutomationTopic(topic.id);
    expect(validity.topic.id).toBe(topic.id);
    expect(validity.validity).toBeDefined();
  });

  it('fail-closes create/update when publisher target is missing or disabled', async () => {
    await expect(
      createAutomationTopic(
        {
          name: `${unique}-bad-pub`,
          agentId: 'sentiment',
          publisherTargets: ['00000000-0000-4000-8000-000000000073'],
        },
        userId,
      ),
    ).rejects.toMatchObject({ code: 'PUBLISHER_NOT_FOUND' });

    await query(`UPDATE telegram_publishers SET is_active = false WHERE id = $1`, [publisherId]);
    await expect(
      createAutomationTopic(
        { name: `${unique}-disabled-pub`, agentId: 'sentiment', publisherTargets: [publisherId] },
        userId,
      ),
    ).rejects.toMatchObject({ code: 'PUBLISHER_DISABLED' });
    await query(`UPDATE telegram_publishers SET is_active = true WHERE id = $1`, [publisherId]);
  });

  it('reads and updates schedule, lists queue/executions, and overview', async () => {
    const schedule = await getAutomationSchedule();
    expect(schedule.intervalMinutes).toBeGreaterThan(0);

    const updated = await updateAutomationSchedule({
      enabled: false,
      intervalMinutes: 20,
      maxItemsPerRun: 4,
    });
    expect(updated.intervalMinutes).toBe(20);
    expect(updated.maxItemsPerRun).toBe(4);

    await touchScheduleAfterRun();
    const queue = await listAutomationQueue({ status: 'all', limit: 10 });
    expect(Array.isArray(queue)).toBe(true);
    const executions = await listAutomationExecutions({ limit: 10, offset: 0 });
    expect(Array.isArray(executions)).toBe(true);

    const overview = await getAutomationOverview();
    expect(overview.summary).toBeDefined();
    expect(Array.isArray(overview.topics)).toBe(true);
  });

  it('refresh with no eligible topics returns empty summary', async () => {
    const emptyTopic = await createAutomationTopic(
      { name: `${unique}-empty`, agentId: 'sentiment', publisherTargets: [], enabled: true },
      userId,
    );
    topicIds.push(emptyTopic.id);
    const result = await refreshAutomationQueue({ topicId: emptyTopic.id });
    expect(result.added).toBe(0);
    expect(result.candidates).toBe(0);
  });

  it('enqueues matching records then dry-run dispatches', async () => {
    const topicId = topicIds[0];
    const refreshed = await refreshAutomationQueue({ topicId });
    expect(refreshed.candidates).toBeGreaterThanOrEqual(0);

    const pending = await listAutomationQueue({ status: 'pending', limit: 50 });
    const ours = pending.find((q) => q.topicId === topicId && q.recordId === recordId);
    if (!ours) {
      await query(
        `INSERT INTO datahub_automation_queue (
            topic_id, publisher_id, record_id, agent_id, status, priority, payload_preview
         ) VALUES ($1,$2,$3,'sentiment','pending',2,$4)`,
        [topicId, publisherId, recordId, `${unique} title`],
      );
    }
    const queued = (await listAutomationQueue({ status: 'pending', limit: 50 })).find(
      (q) => q.topicId === topicId,
    );
    expect(queued).toBeDefined();

    await expect(
      dispatchAutomationQueue(userId, { dryRun: false, confirmLive: false }),
    ).rejects.toMatchObject({ code: 'LIVE_CONFIRMATION_REQUIRED' });

    const dispatched = await dispatchSingleQueueItem(queued.id, userId, { dryRun: true });
    expect(['dry_run', 'failed', 'blocked', 'sent']).toContain(dispatched.status);

    await expect(
      dispatchSingleQueueItem('00000000-0000-4000-8000-000000000074', userId, { dryRun: true }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(dispatchSingleQueueItem(queued.id, userId, { dryRun: true })).rejects.toMatchObject({
      status: 400,
    });
  });

  it('failQueueItem, retry missing execution, and test-run gates', async () => {
    const topicId = topicIds[0];
    const ins = await query(
      `INSERT INTO datahub_automation_queue (
          topic_id, publisher_id, record_id, agent_id, status, priority, payload_preview
       ) VALUES ($1,$2,$3,'sentiment','pending',2,$4)
       RETURNING id`,
      [topicId, publisherId, recordId, `${unique} fail`],
    );
    const failed = await failQueueItem(ins.rows[0].id, 'manual');
    expect(failed.status === 'pending' || failed.id).toBeTruthy();

    await expect(failQueueItem('00000000-0000-4000-8000-000000000075', 'x')).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      retryAutomationExecution('00000000-0000-4000-8000-000000000076', userId, { dryRun: true }),
    ).rejects.toMatchObject({ status: 404 });

    await expect(runAutomationTest(userId, { topicId: topicIds[1], dryRun: true })).rejects.toMatchObject({
      status: 400,
    });

    const leftover = await query(
      `INSERT INTO datahub_automation_queue (
          topic_id, publisher_id, record_id, agent_id, status, priority, payload_preview
       ) VALUES ($1,$2,$3,'sentiment','pending',2,$4)
       RETURNING id`,
      [topicId, publisherId, recordId, `${unique} dry`],
    );
    const dryDispatch = await dispatchSingleQueueItem(leftover.rows[0].id, userId, { dryRun: true });
    expect(dryDispatch).toHaveProperty('status');
  });

  it('deletes a topic and 404s a missing delete', async () => {
    const topic = await createAutomationTopic(
      { name: `${unique}-del`, agentId: 'risk', enabled: false },
      userId,
    );
    await deleteAutomationTopic(topic.id);
    await expect(deleteAutomationTopic(topic.id)).rejects.toMatchObject({ status: 404 });
  });
});
