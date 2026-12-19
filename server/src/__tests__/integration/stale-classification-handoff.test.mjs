/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { createIntegrationDatabaseModuleMock, getPool } from './setup.mjs';
import { clearClassificationHistoryFixtures } from './helpers/clearClassificationFixtures.mjs';
import { createMockLogger } from '../helpers/mockFactory.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { ClassificationMaintenanceService } = await import('../../services/classificationMaintenanceService.mjs');
const { ClassificationRetryService } = await import('../../services/classificationRetryService.mjs');
const { ClassificationPendingDecisionLifecycleService } =
  await import('../../services/classificationPendingDecisionLifecycleService.mjs');
const { completeQueueClaim } = await import('../../services/queueTaskAcknowledgementService.mjs');

const query = (sql, params) => getPool().query(sql, params);
let logger, service;

beforeEach(async () => {
  await query(`TRUNCATE TABLE app_notifications, enrichment_retry_queue, task_queue, media_requests, webhook_log
    RESTART IDENTITY CASCADE`);
  await clearClassificationHistoryFixtures(getPool());
  logger = createMockLogger();
  service = new ClassificationMaintenanceService({
    db, logger, retryService: new ClassificationRetryService({ db, logger }),
  });
});

let nextTmdb = 7000;
async function seed({ type = 'movie', tmdb = nextTmdb++, title = `Stale fixture ${tmdb}`, status = 'awaiting_decision',
  days = 8, metadata = { retained: true }, key = 'auto', pendingReason = null, retryCount = 1, maxRetries = 3,
  recoveryAttempts = 0 } = {}) {
  const identity = key === 'auto' ? (tmdb > 0 ? `tmdb:${type}:${tmdb}` : null) : key;
  const { rows: [row] } = await query(`INSERT INTO classification_history
    (title, media_type, tmdb_id, method, status, created_at, metadata, pending_identity_key, pending_reason,
     retry_count, max_retries, retry_recovery_attempts)
    VALUES ($1, $2, $3, 'policy_engine', $4, NOW() - ($5::integer * INTERVAL '1 day'), $6::jsonb, $7, $8, $9, $10, $11)
    RETURNING id`,
  [title, type, tmdb, status, days, metadata === null ? null : JSON.stringify(metadata),
    ['awaiting_decision', 'pending_retry'].includes(status) ? identity : null, pendingReason,
    retryCount, maxRetries, recoveryAttempts]);
  return row.id;
}
const history = async id => (await query('SELECT * FROM classification_history WHERE id = $1', [id])).rows[0];
const tasksFor = async id => (await query(
  'SELECT * FROM task_queue WHERE source_classification_id = $1 ORDER BY id', [id])).rows;
const allClassificationTasks = async () => (await query(
  "SELECT * FROM task_queue WHERE task_type = 'classification' ORDER BY id")).rows;
const pendingCount = async () => Number((await query(
  "SELECT count(*) FROM classification_history WHERE status = 'pending'")).rows[0].count);
const admittedLog = () => logger.info.mock.calls.filter(([message]) =>
  message === 'Stale awaiting_decision cleanup: tasks admitted').map(([, fields]) => fields);

test('fresh setup has no work', async () => {
  await service.cleanupStaleAwaitingDecisions();
  expect(await allClassificationTasks()).toEqual([]);
  expect(admittedLog()).toEqual([]);
});

test('movie and TV handoff writes no pending row and links the retry task', async () => {
  const before = await pendingCount();
  const movie = await seed({ retryCount: 2, maxRetries: 4, recoveryAttempts: 1 });
  const tv = await seed({ type: 'tv' });
  await service.cleanupStaleAwaitingDecisions();
  expect(admittedLog()).toEqual([expect.objectContaining({ count: 2, skipped: 0, failed: 0 })]);

  for (const id of [movie, tv]) {
    const [task] = await tasksFor(id);
    const row = await history(id);
    expect(row).toMatchObject({ status: 'reclassified', pending_reason: null });
    expect(row.metadata.retained).toBe(true);
    expect(row.metadata.stale_cleanup).toEqual({ queue_task_id: String(task.id), admitted_at: expect.any(String) });
    expect(row.metadata.classification_details.outcome_link).toMatchObject({
      type: 'retried', source: 'stale_decision_rerun', replacement_task_id: task.id, actor: 'scheduler',
      route: 'scheduler:stale-awaiting-cleanup',
    });
    expect(task).toMatchObject({
      task_type: 'classification', status: 'pending', source: 'stale_decision_rerun',
      source_classification_id: id, priority: 2, max_attempts: 5, attempts: 0,
    });
    expect(task.payload).toMatchObject({ tmdb_id: row.tmdb_id, media_type: row.media_type, title: row.title });
  }
  const [movieTask] = await tasksFor(movie);
  expect(movieTask.payload).toMatchObject({ retry_count: 2, max_retries: 4 });
  expect(movieTask.classification_recovery_attempts).toBe(1);
  expect(await pendingCount()).toBe(before);

  await service.cleanupStaleAwaitingDecisions();
  expect(await allClassificationTasks()).toHaveLength(2);
});

test('ineligible identity, recent history, other statuses, odd metadata and receipts are untouched', async () => {
  const ids = [
    await seed({ tmdb: null }), await seed({ tmdb: 0 }), await seed({ title: '  ' }),
    await seed({ days: 1 }), await seed({ status: 'pending' }), await seed({ status: 'pending_retry' }),
    await seed({ metadata: [] }), await seed({ metadata: { stale_cleanup: null } }),
    await seed({ metadata: 'text' }),
  ];
  const before = await Promise.all(ids.map(history));
  await service.cleanupStaleAwaitingDecisions();
  expect(await Promise.all(ids.map(history))).toEqual(before);
  expect(await allClassificationTasks()).toEqual([]);
});

test('SQL NULL metadata is handed off and receives the receipt', async () => {
  const id = await seed({ metadata: null });
  expect((await history(id)).metadata).toBeNull();
  await service.cleanupStaleAwaitingDecisions();
  const [task] = await tasksFor(id);
  expect((await history(id)).metadata.stale_cleanup.queue_task_id).toBe(String(task.id));
});

test('captured lineage is saved with a proof for the stale source', async () => {
  const id = await seed({ tmdb: 7801 });
  const { rows: [webhook] } = await query(`INSERT INTO webhook_log (media_title, media_type, tmdb_id, classification_id)
    VALUES ('Stale fixture 7801', 'movie', 7801, $1) RETURNING id`, [id]);
  await service.cleanupStaleAwaitingDecisions();
  const [task] = await tasksFor(id);
  expect(task.payload.retry_lineage).toEqual({
    original_classification_id: id, media_request_ids: [], webhook_log_ids: [webhook.id],
  });
  const { rows: [proof] } = await query(
    'SELECT source_classification_id, replacement_classification_id FROM classification_retry_lineage_proofs WHERE task_id = $1',
    [task.id]);
  expect(proof).toEqual({ source_classification_id: id, replacement_classification_id: null });
});

test('in-app notifications for the stale row are removed in the handoff transaction', async () => {
  const id = await seed();
  const other = await seed();
  await query(`INSERT INTO app_notifications (type, title, message, data)
    VALUES ('warning', 'Pending decision', 'Needs review', $1::jsonb),
           ('warning', 'Pending decision', 'Needs review', $2::jsonb)`,
  [JSON.stringify({ classificationId: id }), JSON.stringify({ classificationId: 999999999 })]);
  await service.cleanupStaleAwaitingDecisions();
  const { rows } = await query("SELECT data->>'classificationId' AS id FROM app_notifications ORDER BY id");
  expect(rows).toEqual([{ id: '999999999' }]);
  expect((await history(other)).status).toBe('reclassified');
});

test('bounded passes: 100 rows per run, the remainder on the next run', async () => {
  await query(`INSERT INTO classification_history
    (title, media_type, tmdb_id, method, status, created_at, metadata, pending_identity_key)
    SELECT 'Batch ' || n, 'movie', 50000 + n, 'policy_engine', 'awaiting_decision',
      NOW() - INTERVAL '9 days' + n * INTERVAL '1 second', '{}'::jsonb, 'tmdb:movie:' || (50000 + n)
    FROM generate_series(1, 101) AS n`);
  await service.cleanupStaleAwaitingDecisions();
  expect(admittedLog().at(-1)).toMatchObject({ count: 100, skipped: 0, failed: 0 });
  const remaining = (await query(
    "SELECT tmdb_id FROM classification_history WHERE status = 'awaiting_decision'")).rows;
  expect(remaining).toEqual([{ tmdb_id: 50101 }]);
  await service.cleanupStaleAwaitingDecisions();
  expect(admittedLog().at(-1)).toMatchObject({ count: 1 });
  expect(await allClassificationTasks()).toHaveLength(101);
  expect(new Set((await allClassificationTasks()).map(task => task.source_classification_id)).size).toBe(101);
}, 120000);

test('a busy row waits at most about one second and stays open; other rows queue', async () => {
  const busy = await seed();
  const free = await seed();
  const holder = await getPool().connect();
  let elapsed;
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM classification_history WHERE id = $1 FOR UPDATE', [busy]);
    const started = Date.now();
    await service.cleanupStaleAwaitingDecisions();
    elapsed = Date.now() - started;
  } finally {
    await holder.query('ROLLBACK');
    holder.release();
  }
  expect(elapsed).toBeLessThan(8000);
  expect(admittedLog()).toEqual([expect.objectContaining({ count: 1, skipped: 0, failed: 1 })]);
  expect(await history(busy)).toMatchObject({ status: 'awaiting_decision' });
  expect((await history(busy)).metadata).not.toHaveProperty('stale_cleanup');
  expect(await tasksFor(busy)).toEqual([]);
  expect((await history(free)).status).toBe('reclassified');
  await service.cleanupStaleAwaitingDecisions();
  expect((await history(busy)).status).toBe('reclassified');
});

test('a live task for the same item is never duplicated', async () => {
  const id = await seed({ tmdb: 7901 });
  await query(`INSERT INTO task_queue (task_type, payload, status)
    VALUES ('classification', '{"tmdb_id": 7901, "media_type": "movie", "title": "Other"}', 'pending')`);
  const before = await history(id);
  await service.cleanupStaleAwaitingDecisions();
  expect(admittedLog()).toEqual([expect.objectContaining({ count: 0, skipped: 1, failed: 0 })]);
  expect(await history(id)).toEqual(before);
  expect(await allClassificationTasks()).toHaveLength(1);
});

describe('once per item', () => {
  test.each([
    ['a current receipt', { status: 'reclassified', metadata: { stale_cleanup: { queue_task_id: '4', admitted_at: 'x' } } }],
    ['a legacy "(>7 days)" reason', { status: 'pending', pendingReason: 'Re-queued after stale awaiting_decision (>7 days)' }],
    ['a legacy "; task N" reason', { status: 'pending', pendingReason: 'Re-queued after stale awaiting_decision; task 12' }],
  ])('%s on another row for the item blocks a new stale row', async (_label, prior) => {
    await seed({ tmdb: 8101, days: 30, ...prior });
    const id = await seed({ tmdb: 8101 });
    const before = await history(id);
    await service.cleanupStaleAwaitingDecisions();
    expect(await history(id)).toEqual(before);
    expect(await allClassificationTasks()).toEqual([]);
  });

  test('the same title with a different TMDb ID or media type does not block', async () => {
    await seed({ tmdb: 8201, title: 'Shared Title', status: 'reclassified', metadata: { stale_cleanup: {} } });
    await seed({ tmdb: 8203, type: 'tv', title: 'Shared Title', status: 'reclassified', metadata: { stale_cleanup: {} } });
    const id = await seed({ tmdb: 8202, title: 'Shared Title' });
    const tvSameId = await seed({ tmdb: 8201, type: 'tv', title: 'Shared Title' });
    await service.cleanupStaleAwaitingDecisions();
    expect((await history(id)).status).toBe('reclassified');
    expect((await history(tvSameId)).status).toBe('reclassified');
  });

  test('two stale rows for one legacy NULL-key item admit only one task', async () => {
    const first = await seed({ tmdb: 8301, key: null, days: 10 });
    const second = await seed({ tmdb: 8301, key: null, days: 9 });
    await service.cleanupStaleAwaitingDecisions();
    expect((await history(first)).status).toBe('reclassified');
    expect(await history(second)).toMatchObject({ status: 'awaiting_decision' });
    expect(await allClassificationTasks()).toHaveLength(1);
    expect(admittedLog()).toEqual([expect.objectContaining({ count: 1, skipped: 1 })]);
  });

  test('full chain: re-run, success writes a newer decision, the newer decision is not re-asked', async () => {
    const before = await pendingCount();
    const source = await seed({ tmdb: 8401 });
    await service.cleanupStaleAwaitingDecisions();
    const [task] = await tasksFor(source);

    // The worker's success path: a newer decision for the item, then the task completes.
    const token = randomUUID();
    await query("UPDATE task_queue SET status = 'processing', claim_token = $2, started_at = NOW() WHERE id = $1",
      [task.id, token]);
    const lifecycle = new ClassificationPendingDecisionLifecycleService({ db });
    const { classificationId: newer } = await lifecycle.persist({
      status: 'awaiting_decision',
      identity: { key: 'tmdb:movie:8401' },
      insert: async executor => (await executor.query(`INSERT INTO classification_history
        (title, media_type, tmdb_id, method, status, metadata, pending_identity_key)
        VALUES ('Stale fixture 8401', 'movie', 8401, 'policy_engine', 'awaiting_decision', '{}', 'tmdb:movie:8401')
        RETURNING id`)).rows[0].id,
    });
    expect(await completeQueueClaim((...args) => getPool().query(...args), task.id, { success: true }, token))
      .toMatchObject({ task_type: 'classification' });

    const rows = (await query('SELECT id, status FROM classification_history WHERE tmdb_id = 8401 ORDER BY id')).rows;
    expect(rows).toEqual([{ id: source, status: 'reclassified' }, { id: newer, status: 'awaiting_decision' }]);
    expect(await pendingCount()).toBe(before);

    // A week later the newer decision is still open: it stays in Needs Attention.
    await query("UPDATE classification_history SET created_at = NOW() - INTERVAL '8 days' WHERE id = $1", [newer]);
    await service.cleanupStaleAwaitingDecisions();
    expect((await history(newer)).status).toBe('awaiting_decision');
    expect(await allClassificationTasks()).toHaveLength(1);
  });
});
