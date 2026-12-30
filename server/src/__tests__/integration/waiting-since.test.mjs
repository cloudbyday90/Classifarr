/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// How long a title has waited, across the records that a re-run, a retry or a newer decision replaced.
import { beforeEach, expect, jest, test } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { createIntegrationDatabaseModuleMock, getPool } from './setup.mjs';
import { clearClassificationHistoryFixtures } from './helpers/clearClassificationFixtures.mjs';
import { createMockLogger } from '../helpers/mockFactory.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { ClassificationMaintenanceService } = await import('../../services/classificationMaintenanceService.mjs');
const { ClassificationPersistenceService } = await import('../../services/classificationPersistenceService.mjs');
const { ClassificationRetryService } = await import('../../services/classificationRetryService.mjs');
const { QueueTaskAcknowledgementService } = await import('../../services/queueTaskAcknowledgementService.mjs');
const { clarificationService } = await import('../../services/clarificationService.mjs');
const { needsAttentionStatusSql, waitingSinceSql, WAITING_SINCE_MAX_EARLIER } =
  await import('../../services/clarificationPendingQueries.mjs');
const { runWaitingReminder } = await import('../../services/waitingQuestionReminder.mjs');

const query = (sql, params) => getPool().query(sql, params);
const REVIEW = { method: 'fallback', confidence: 50, needs_clarification: true, reason: 'Synthetic review' };
const ITEM = { tmdb_id: 95001, media_type: 'movie', title: 'Synthetic waiting title', year: 2020 };
let retryService, maintenance, ack, persistence;

beforeEach(async () => {
  await query(`TRUNCATE TABLE app_notifications, enrichment_retry_queue, task_queue, media_requests, webhook_log
    RESTART IDENTITY CASCADE`);
  await clearClassificationHistoryFixtures(getPool());
  await query("DELETE FROM app_settings WHERE key LIKE 'waiting_reminder_%'");
  const logger = createMockLogger();
  retryService = new ClassificationRetryService({ db, logger });
  maintenance = new ClassificationMaintenanceService({ db, logger, retryService });
  ack = new QueueTaskAcknowledgementService({ db, logger, receiptService: { recordTerminal: jest.fn() } });
  persistence = new ClassificationPersistenceService();
});

const backdate = async (id, days) => {
  await query("UPDATE classification_history SET created_at = NOW() - $2::integer * INTERVAL '1 day' WHERE id = $1", [id, days]);
  return id;
};
const decide = async (days, item = ITEM) => backdate(await persistence.logClassification(item, REVIEW), days);
const settle = (id, status = 'routed') => query('UPDATE classification_history SET status = $2 WHERE id = $1', [id, status]);
const manualRetry = classificationId => retryService.retrySingle({ classificationId, actor: 'admin', taskSource: 'manual_retry' });
const instantOf = async id => (await query(`SELECT created_at AT TIME ZONE current_setting('TimeZone') AS at
  FROM classification_history WHERE id = $1`, [id])).rows[0].at;
const waitingRows = () => clarificationService.getPendingClassifications();

/** The worker's part: claim the one open task, save a new waiting decision, complete the task. */
async function finishTask({ days = 0, link = true } = {}) {
  const { rows: [task, ...others] } = await query("SELECT * FROM task_queue WHERE task_type = 'classification' AND status = 'pending'");
  expect(others).toEqual([]);
  const token = randomUUID();
  await query(`UPDATE task_queue SET status = 'processing', claim_token = $2, started_at = NOW(),
    visible_at = NOW() + INTERVAL '5 minutes' WHERE id = $1`, [task.id, token]);
  const id = await persistence.logClassification(task.payload, REVIEW, null, { queueTask: task });
  expect(await ack.complete(task.id, link ? { success: true, classification_id: id } : { success: true }, token)).toBe(true);
  return backdate(id, days);
}

/** The list and the reminder must tell the same wait, and it must be the wait that began with `firstId`. */
async function expectWaitFrom(firstId, waitingId, days) {
  const [row, ...others] = await waitingRows();
  expect(others).toEqual([]);
  expect(row.id).toBe(waitingId);
  expect(row.waiting_since).toEqual(await instantOf(firstId));
  await query("DELETE FROM app_notifications WHERE data->>'reminder' = 'waiting_questions'");
  await query("DELETE FROM app_settings WHERE key LIKE 'waiting_reminder_%'");
  const now = new Date();
  // The end of the day, or the test would fail between this hour and midnight.
  now.setUTCHours(23, 59, 59, 999);
  const age = Math.floor((now - row.waiting_since) / 86_400_000);
  expect([days, days + 1]).toContain(age);
  await runWaitingReminder({ database: db, now, timeZone: 'UTC', discord: { sendWaitingReminder: jest.fn() } });
  const { rows } = await query("SELECT message FROM app_notifications WHERE data->>'reminder' = 'waiting_questions'");
  expect(rows).toEqual([{ message: `1 title is waiting for your answer. It has waited ${age} days.` }]);
}

test('the automatic re-run after seven days does not restart the wait, also once its queue task is gone', async () => {
  const first = await decide(20);
  await maintenance.cleanupStaleAwaitingDecisions();
  expect(await waitingRows()).toEqual([]);
  const rerun = await finishTask({ days: 12 });
  await expectWaitFrom(first, rerun, 20);

  await query('DELETE FROM task_queue');
  await expectWaitFrom(first, rerun, 20);
});

test('a chain of a re-run, a manual retry and a newer decision keeps the first time', async () => {
  const first = await decide(40);
  await maintenance.cleanupStaleAwaitingDecisions();
  const second = await finishTask({ days: 30 });
  expect(await manualRetry(second)).toMatchObject({ queued: true });
  const third = await finishTask({ days: 9 });
  await expectWaitFrom(first, third, 40);

  const fourth = await decide(2);
  expect((await query("SELECT id FROM classification_history WHERE status = 'reclassified' ORDER BY id")).rows.map(row => row.id))
    .toEqual([first, second, third]);
  await expectWaitFrom(first, fourth, 40);
});

test('a retry after a re-run that ended without a result keeps the first time', async () => {
  const first = await decide(20);
  await maintenance.cleanupStaleAwaitingDecisions();
  const { rows: [task] } = await query('SELECT id FROM task_queue');
  const token = randomUUID();
  await query("UPDATE task_queue SET status = 'processing', claim_token = $2, started_at = NOW() WHERE id = $1", [task.id, token]);
  await ack.fail(task.id, 'task_metadata_not_found', token);
  expect(await waitingRows()).toEqual([]);
  expect(await manualRetry(first)).toMatchObject({ queued: true });
  await expectWaitFrom(first, await finishTask(), 20);
});

test.each(['routed', 'completed', 'verified', 'corrected', 'reclassified'])(
  'a title that ended as %s and is requested again starts a new wait', async status => {
    const first = await decide(60);
    await maintenance.cleanupStaleAwaitingDecisions();
    const answered = await finishTask({ days: 50 });
    await query(`INSERT INTO libraries (id, external_id, name, media_type) VALUES (9501, 'waiting-since', 'Synthetic', 'movie')
      ON CONFLICT (id) DO NOTHING`);
    await query('UPDATE classification_history SET library_id = 9501 WHERE id = $1', [answered]);
    // 'reclassified' is also what a file move leaves on a title that was placed.
    await settle(answered, status);
    const again = await decide(3);
    expect(again).not.toBe(first);
    await expectWaitFrom(again, again, 3);
  });

test('without a stored link the row keeps its own time; the title alone never connects two records', async () => {
  const first = await decide(20);
  await maintenance.cleanupStaleAwaitingDecisions();
  // An older record of the same title that says it was replaced, but not by which record.
  const rerun = await finishTask({ days: 4, link: false });
  await query(`UPDATE classification_history SET metadata = metadata #- '{classification_details,outcome_link,replacement_classification_id}'
    WHERE id = $1`, [first]);
  await expectWaitFrom(rerun, rerun, 4);

  await query('DELETE FROM classification_history WHERE id = $1', [first]);
  await expectWaitFrom(rerun, rerun, 4);
});

test('a title without a TMDB ID keeps its wait when a newer decision replaces the waiting one', async () => {
  const item = { media_type: 'tv', title: 'Synthetic Show', year: 2019, source_library_id: 3 };
  const first = await decide(15, item);
  const second = await decide(6, item);
  await expectWaitFrom(first, await decide(1, { ...item, title: ' synthetic show ' }), 15);
  expect((await query('SELECT status FROM classification_history WHERE id = $1', [second])).rows).toEqual([{ status: 'reclassified' }]);
});

test('IDs above the safe integer range stay exact', async () => {
  const add = async (id, days, next) => backdate((await query(`INSERT INTO classification_history
      (id, tmdb_id, media_type, title, status, metadata) VALUES ($1, 95001, 'movie', 'Synthetic', $2, $3::jsonb) RETURNING id`,
  [id, next ? 'reclassified' : 'awaiting_decision', JSON.stringify(next
    ? { pending_decision_lifecycle: { state: 'superseded', superseded_by_classification_id: next } } : {})])).rows[0].id, days);
  const unrelated = await add('9007199254740993', 90, '9007199254740992');
  const first = await add('9007199254740994', 30, '9007199254740996');
  const waiting = await add('9007199254740996', 1);
  expect(unrelated).not.toBe(first);
  await expectWaitFrom(first, waiting, 30);
});

/** Earlier records 1..count of one title, each naming the next, oldest first; the last one waits. */
async function addLinkedChain(count, { base = 1000 } = {}) {
  await query(`INSERT INTO classification_history (id, tmdb_id, media_type, title, status, created_at, metadata)
    SELECT $2::integer + n, 95001, 'movie', 'Synthetic', CASE WHEN n = $1::integer THEN 'awaiting_decision' ELSE 'reclassified' END,
      NOW() - ($1::integer - n + 1) * INTERVAL '1 day',
      jsonb_build_object('pending_decision_lifecycle', jsonb_build_object('state', 'superseded',
        'superseded_by_classification_id', $2::integer + n + 1),
        'classification_details', jsonb_build_object('outcome_link', jsonb_build_object('type', 'retried',
          'replacement_classification_id', $2::integer + n + 1)))
    FROM generate_series(1, $1::integer) n`, [count, base]);
  return base + count;
}

test('links that form a circle end, and no record is counted from outside the chain', async () => {
  const waiting = await addLinkedChain(4);
  // The oldest record is named by the waiting one, and a middle one names itself.
  await query(`UPDATE classification_history SET metadata =
      jsonb_build_object('pending_decision_lifecycle', jsonb_build_object('state', 'superseded', 'superseded_by_classification_id', $2::integer))
    WHERE id = $1`, [waiting, waiting - 3]);
  await expectWaitFrom(waiting - 3, waiting, 4);
  await query(`UPDATE classification_history SET metadata =
      jsonb_build_object('pending_decision_lifecycle', jsonb_build_object('state', 'superseded', 'superseded_by_classification_id', id))
    WHERE id = $1`, [waiting - 2]);
  await expectWaitFrom(waiting - 1, waiting, 2);
});

test('a very long chain is followed only as far as the limit', async () => {
  const waiting = await addLinkedChain(WAITING_SINCE_MAX_EARLIER + 40);
  await expectWaitFrom(waiting - WAITING_SINCE_MAX_EARLIER, waiting, WAITING_SINCE_MAX_EARLIER + 1);
});

test('only the waiting titles drive the read, however long History is', async () => {
  await query(`INSERT INTO classification_history (tmdb_id, media_type, title, status, created_at, metadata)
    SELECT CASE WHEN n % 10 = 0 THEN NULL ELSE 100000 + n / 3 END, CASE WHEN n % 2 = 0 THEN 'movie' ELSE 'tv' END, 'Synthetic ' || n,
      CASE WHEN n % 1000 = 0 THEN 'awaiting_decision' WHEN n % 3 = 0 THEN 'reclassified' ELSE 'routed' END,
      NOW() - n * INTERVAL '1 minute', jsonb_build_object('pending_decision_lifecycle',
        jsonb_build_object('state', 'superseded', 'superseded_by_classification_id', n + 1))
    FROM generate_series(1, 20000) n`);
  await query('ANALYZE classification_history');
  const { rows: [{ 'QUERY PLAN': [{ Plan: plan }] }] } = await query(`EXPLAIN (ANALYZE, FORMAT JSON)
    SELECT ch.id, ${waitingSinceSql('ch')} AS waiting_since FROM classification_history ch WHERE ${needsAttentionStatusSql('ch')}`);
  const nodes = [];
  const collect = node => { nodes.push(node); (node.Plans ?? []).forEach(collect); };
  collect(plan);
  const reads = nodes.filter(node => node['Relation Name'] === 'classification_history');
  expect(reads.map(node => node['Node Type'])).not.toContain('Seq Scan');
  expect(nodes.map(node => node['Index Name'])).toContain('idx_classification_history_canonical_outcome');
  // Rows and filtered rows are reported per loop.
  const read = reads.reduce((sum, node) => sum +
    (node['Actual Rows'] + (node['Rows Removed by Filter'] ?? 0)) * node['Actual Loops'], 0);
  expect(plan['Actual Rows']).toBe(20);
  expect(read).toBeLessThan(200);
});
