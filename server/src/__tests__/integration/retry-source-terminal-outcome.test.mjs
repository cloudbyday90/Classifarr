/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { createIntegrationDatabaseModuleMock, getPool } from './setup.mjs';
import { clearClassificationHistoryFixtures } from './helpers/clearClassificationFixtures.mjs';
import { createMockLogger } from '../helpers/mockFactory.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { ClassificationRetryService } = await import('../../services/classificationRetryService.mjs');
const { QueueTaskAcknowledgementService } = await import('../../services/queueTaskAcknowledgementService.mjs');
const { QueueMutationService } = await import('../../services/queueMutationService.mjs');
const { createQueueMetadataRecoveryRepository } = await import('../../services/queueMetadataRecoveryRepository.mjs');
const { createStaleClassificationHandoffRepository } = await import('../../services/staleClassificationHandoffRepository.mjs');
const { getRetryRecovery, getClassificationRetryEligibility } =
  await import('../../services/classificationRetryEligibility.mjs');
const { retryEndCtes } = await import('../../services/classificationRetrySourceOutcomeSql.mjs');
const { readRetryLineageProof, lockRetryLineageTransfer } =
  await import('../../services/classificationRetryLineageRepository.mjs');

const query = (sql, params) => getPool().query(sql, params);
const staleRepository = createStaleClassificationHandoffRepository(db);
let logger, retryService, ack, mutations;

beforeEach(async () => {
  await query(`TRUNCATE TABLE app_notifications, enrichment_retry_queue, task_queue, media_requests, webhook_log
    RESTART IDENTITY CASCADE`);
  await clearClassificationHistoryFixtures(getPool());
  logger = createMockLogger();
  retryService = new ClassificationRetryService({ db, logger });
  ack = new QueueTaskAcknowledgementService({ db, logger, receiptService: { recordTerminal: jest.fn() } });
  mutations = new QueueMutationService({ db, logger });
});

let nextTmdb = 61000;
async function seedSource({ tmdb = nextTmdb++, type = 'movie', status = 'awaiting_decision', days = 8,
  key = 'auto', metadata = { kept: true }, pendingReason = null } = {}) {
  const identity = key === 'auto' ? (tmdb ? `tmdb:${type}:${tmdb}` : null) : key;
  const { rows: [row] } = await query(`INSERT INTO classification_history
    (title, media_type, tmdb_id, method, status, created_at, metadata, pending_identity_key, pending_reason,
     error_message, retry_count, max_retries)
    VALUES ($1, $2, $3, 'ai_analysis', $4, NOW() - ($5::integer * INTERVAL '1 day'), $6::jsonb, $7, $8,
      'kept error', 1, 3) RETURNING id`,
  [`Outcome fixture ${tmdb ?? randomUUID()}`, type, tmdb, status, days, JSON.stringify(metadata), identity, pendingReason]);
  return row.id;
}
async function handoff(classificationId, taskSource = 'manual_retry') {
  const stale = taskSource === 'stale_decision_rerun';
  const result = await retryService.retrySingle({
    classificationId, actor: 'admin', taskSource,
    ...(stale ? {
      retryEligibilityCheck: ({ client, classification }) => staleRepository.checkEligible(client, classification),
      retryReceiptRecorder: ({ client, classificationId: id, retryTaskId }) =>
        staleRepository.recordReceipt(client, { classificationId: id, retryTaskId }),
    } : {}),
  });
  expect(result).toMatchObject({ queued: true });
  return result.taskId;
}
async function claim(taskId, attempts = 0) {
  const token = randomUUID();
  await query(`UPDATE task_queue SET status = 'processing', claim_token = $2, started_at = NOW(),
    visible_at = NOW() + INTERVAL '5 minutes', attempts = $3 WHERE id = $1`, [taskId, token, attempts]);
  return token;
}
const history = async id => (await query('SELECT * FROM classification_history WHERE id = $1', [id])).rows[0];
const task = async id => (await query('SELECT * FROM task_queue WHERE id = $1', [id])).rows[0];
const expectReopened = (row, { taskId, state, code }) => {
  expect(row.status).toBe('failed');
  expect(row.pending_reason).toEqual(expect.any(String));
  expect(row.metadata.retry_task_outcome).toEqual({
    version: 'classification.retry_task_outcome.v1', task_id: String(taskId), state, code, ended_at: expect.any(String),
  });
  expect(row).toMatchObject({ method: 'ai_analysis', error_message: 'kept error', retry_count: 1, max_retries: 3 });
  expect(row.metadata.classification_details.outcome_link).toMatchObject({ type: 'retried', replacement_task_id: taskId });
  expect(getRetryRecovery(row)).toEqual({ eligible: true, reasonCode: 'retry_task_ended' });
};

describe('terminal failure', () => {
  test.each(['manual_retry', 'stale_decision_rerun'])('a metadata-not-found failure of a %s task reopens its source', async source => {
    const id = await seedSource();
    const taskId = await handoff(id, source);
    expect((await task(taskId)).source_classification_id).toBe(id);
    const token = await claim(taskId);
    expect(await ack.fail(taskId, 'task_metadata_not_found', token)).toBe(true);
    expect(await task(taskId)).toMatchObject({ status: 'failed', error_message: 'task_metadata_not_found' });
    const reopened = await history(id);
    expectReopened(reopened, { taskId, state: 'failed', code: 'task_metadata_not_found' });
    expect(reopened.metadata.kept).toBe(true);
    if (source === 'stale_decision_rerun') expect(reopened.metadata.stale_cleanup.queue_task_id).toBe(String(taskId));

    // Background sources never re-admit a reopened row; only an operator retry does.
    for (const taskSource of ['provider_recovery', 'retry_queue', 'stale_decision_rerun', 'historic_route_safety_refresh']) {
      const refused = await retryService.retrySingle({ classificationId: id, actor: 'scheduler', taskSource,
        retryEligibilityCheck: async () => ({ eligible: true }) });
      expect(refused).toMatchObject({ queued: false, skipped: true });
    }
    expect(getClassificationRetryEligibility(reopened, 'provider_recovery').eligible).toBe(false);

    const retried = await retryService.retrySingle({ classificationId: id, actor: 'admin', taskSource: 'manual_retry' });
    expect(retried).toMatchObject({ queued: true });
    const after = await history(id);
    expect(after).toMatchObject({ status: 'reclassified', pending_reason: null });
    expect(after.metadata.classification_details.outcome_link)
      .toMatchObject({ type: 'retried', source: 'manual_retry', replacement_task_id: retried.taskId });
    expect((await task(retried.taskId)).source_classification_id).toBe(id);
  });

  test('exhausting the attempt budget reopens with the generic failure code', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    const token = await claim(taskId, 4);
    expect(await ack.fail(taskId, 'free text with secrets', token)).toBe(true);
    expect(await task(taskId)).toMatchObject({ status: 'failed', attempts: 5 });
    expectReopened(await history(id), { taskId, state: 'failed', code: 'task_processing_failed' });
  });

  test('a failure with attempts left leaves the source handed off', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    const before = await history(id);
    const token = await claim(taskId);
    expect(await ack.fail(taskId, 'task_metadata_fetch_failed', token)).toBe(true);
    expect(await task(taskId)).toMatchObject({ status: 'pending', attempts: 1 });
    expect(await history(id)).toEqual(before);
  });

  test('a replayed acknowledgement and a replayed propagation are no-ops', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    const token = await claim(taskId);
    expect(await ack.fail(taskId, 'task_metadata_not_found', token)).toBe(true);
    const reopened = await history(id);
    expect(await ack.fail(taskId, 'task_metadata_not_found', token)).toBe(false);
    expect(await history(id)).toEqual(reopened);

    const other = await seedSource();
    const otherTask = await handoff(other);
    // Test-only driver for the shared CTEs; the production statements compose them the same way.
    const propagate = `WITH retry_task_ends AS (SELECT id AS task_id, task_type::text AS task_type,
        'failed'::text AS task_state, 'failed'::text AS reopen_state, 'task_processing_failed'::text AS ended_code,
        created_at AS task_created_at, source_classification_id, routing_classification_id, NULL::jsonb AS task_result,
        'end'::text AS resolution_mode, 'task_end'::text AS resolved_by FROM task_queue WHERE id = $1),
      ${retryEndCtes({ lookup: 'typed', skipLocked: false })}
      SELECT count(*)::int AS reopened FROM retry_end_applied WHERE outcome = 'reopened'`;
    expect((await query(propagate, [otherTask])).rows[0].reopened).toBe(1);
    const once = await history(other);
    expect((await query(propagate, [otherTask])).rows[0].reopened).toBe(0);
    expect(await history(other)).toEqual(once);
  });
});

describe('operator queue actions', () => {
  test('cancel and cancel-all reopen pending tasks as cancelled', async () => {
    const one = await seedSource();
    const two = await seedSource({ type: 'tv' });
    const three = await seedSource();
    const [taskOne, taskTwo, taskThree] = [await handoff(one), await handoff(two, 'stale_decision_rerun'), await handoff(three)];
    expect(await mutations.cancelTask(taskOne)).toEqual({ success: true });
    expectReopened(await history(one), { taskId: taskOne, state: 'cancelled', code: 'task_cancelled' });
    await query("INSERT INTO task_queue (task_type, payload, status) VALUES ('metadata_enrichment', '{}', 'pending')");
    expect(await mutations.cancelAllPendingTasks()).toEqual({ success: true, count: 3 });
    expectReopened(await history(two), { taskId: taskTwo, state: 'cancelled', code: 'task_cancelled' });
    expectReopened(await history(three), { taskId: taskThree, state: 'cancelled', code: 'task_cancelled' });
    expect((await history(one)).metadata.retry_task_outcome.state).toBe('cancelled');
  });

  test.each(['dismissFailedTask', 'clearFailedTasks'])('%s reopens a failed task that never propagated, with a sanitized code', async method => {
    const id = await seedSource();
    const freeText = await seedSource();
    const taskId = await handoff(id);
    const freeTextTask = await handoff(freeText);
    await query(`UPDATE task_queue SET status = 'failed', error_message = CASE id WHEN $1 THEN 'task_metadata_fetch_failed'
      ELSE 'connect ECONNREFUSED 10.0.0.1' END WHERE id = ANY($2::bigint[])`, [taskId, [taskId, freeTextTask]]);
    expect((await history(id)).status).toBe('reclassified');
    if (method === 'dismissFailedTask') {
      expect(await mutations.dismissFailedTask(taskId)).toEqual({ success: true });
      expect(await mutations.dismissFailedTask(freeTextTask)).toEqual({ success: true });
    } else {
      expect(await mutations.clearFailedTasks()).toEqual({ success: true, count: 2 });
    }
    expect(await task(taskId)).toBeUndefined();
    expectReopened(await history(id), { taskId, state: 'dismissed', code: 'task_metadata_fetch_failed' });
    expectReopened(await history(freeText), { taskId: freeTextTask, state: 'dismissed', code: 'task_processing_failed' });
  });

  test('dismissing a task whose source is already reopened changes nothing', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    expect(await ack.fail(taskId, 'task_metadata_not_found', await claim(taskId))).toBe(true);
    const reopened = await history(id);
    expect(await mutations.dismissFailedTask(taskId)).toEqual({ success: true });
    expect(await history(id)).toEqual(reopened);
  });
});

describe('guards', () => {
  test('a newer History row for the item wins; an older one does not', async () => {
    const newerCase = await seedSource({ tmdb: 62001 });
    const olderCase = await seedSource({ tmdb: 62002 });
    const newerTask = await handoff(newerCase);
    const olderTask = await handoff(olderCase);
    await query(`INSERT INTO classification_history (title, media_type, tmdb_id, method, status, library_id, created_at)
      VALUES ('Newer', 'movie', 62001, 'ai_analysis', 'routed', NULL, NOW() + INTERVAL '1 second'),
             ('Older', 'movie', 62002, 'ai_analysis', 'routed', NULL, NOW() - INTERVAL '1 day')`);
    const before = await history(newerCase);
    expect(await ack.fail(newerTask, 'task_metadata_not_found', await claim(newerTask))).toBe(true);
    expect(await history(newerCase)).toEqual(before);
    expect(await ack.fail(olderTask, 'task_metadata_not_found', await claim(olderTask))).toBe(true);
    expect((await history(olderCase)).status).toBe('failed');
  });

  test('a request for 4K with a question of its own and one for the standard quality never count as newer than each other', async () => {
    for (const [tmdb, own, other] of [[62011, '', ':4k'], [62012, ':4k', '']]) {
      const key = `tmdb:movie:${tmdb}`, id = await seedSource({ tmdb, key: `${key}${own}` }), taskId = await handoff(id);
      // Waiting, and sent already: then only the metadata still names the key.
      await query(`INSERT INTO classification_history (title, media_type, tmdb_id, method, status, pending_identity_key, metadata, created_at)
        VALUES ('Other quality', 'movie', $1, 'ai_analysis', 'awaiting_decision', $2, '{}', NOW() + INTERVAL '1 second'),
               ('Other quality', 'movie', $1, 'ai_analysis', 'routed', NULL, jsonb_build_object('pending_decision_identity', jsonb_build_object('key', $2::text)), NOW() + INTERVAL '1 second')`,
      [tmdb, `${key}${other}`]);
      expect(await ack.fail(taskId, 'task_metadata_not_found', await claim(taskId))).toBe(true);
      expect((await history(id)).status).toBe('failed');
    }
    const id = await seedSource({ tmdb: 62013, key: 'tmdb:movie:62013:4k' }), taskId = await handoff(id), before = await history(id);
    await query(`INSERT INTO classification_history (title, media_type, tmdb_id, method, status, pending_identity_key, created_at)
      VALUES ('Same quality', 'movie', 62013, 'ai_analysis', 'awaiting_decision', 'tmdb:movie:62013:4k', NOW() + INTERVAL '1 second')`);
    expect(await ack.fail(taskId, 'task_metadata_not_found', await claim(taskId))).toBe(true);
    expect(await history(id)).toEqual(before);
  });

  test('without a TMDb ID the newer-row check uses the pending identity key', async () => {
    const key = 'media_server_item:movie:source_library:4:item-9';
    const id = await seedSource({ tmdb: null, key, metadata: { media_server_id: 'srv', item_id: 'item-9' } });
    const taskId = await handoff(id);
    await query(`INSERT INTO classification_history (title, media_type, method, status, pending_identity_key, created_at)
      VALUES ('Newer by key', 'movie', 'ai_analysis', 'awaiting_decision', $1, NOW() + INTERVAL '1 second')`, [key]);
    const before = await history(id);
    expect(await mutations.cancelTask(taskId)).toEqual({ success: true });
    expect(await history(id)).toEqual(before);
  });

  test('a task that no longer owns its source cannot reopen it', async () => {
    const id = await seedSource();
    const first = await handoff(id);
    expect(await ack.fail(first, 'task_metadata_not_found', await claim(first))).toBe(true);
    const second = await handoff(id);
    const current = await history(id);
    expect(current.status).toBe('reclassified');
    expect(current.metadata.classification_details.outcome_link.replacement_task_id).toBe(second);
    expect(await mutations.dismissFailedTask(first)).toEqual({ success: true });
    expect(await history(id)).toEqual(current);
  });

  test('a recorded replacement row blocks the reopen', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    await query(`UPDATE classification_history SET metadata = jsonb_set(metadata,
      '{classification_details,outcome_link,replacement_classification_id}', '99') WHERE id = $1`, [id]);
    const before = await history(id);
    expect(await mutations.cancelTask(taskId)).toEqual({ success: true });
    expect(await history(id)).toEqual(before);
  });
});

describe('revival', () => {
  test.each(['retryTask', 'retryAllFailedTasks'])('%s restores the reopened source in the same statement', async method => {
    const id = await seedSource();
    const taskId = await handoff(id);
    const handedOff = await history(id);
    expect(await ack.fail(taskId, 'task_metadata_not_found', await claim(taskId))).toBe(true);
    expect((await history(id)).status).toBe('failed');
    expect(method === 'retryTask' ? await mutations.retryTask(taskId) : await mutations.retryAllFailedTasks())
      .toEqual(method === 'retryTask' ? { success: true } : { success: true, count: 1 });
    expect(await task(taskId)).toMatchObject({ status: 'pending' });
    const restored = await history(id);
    expect(restored).toMatchObject({ status: 'reclassified', pending_reason: null });
    expect(restored.metadata).not.toHaveProperty('retry_task_outcome');
    expect(restored.metadata).toEqual(handedOff.metadata);
  });

  test('reviving an old task after a History retry leaves the source alone', async () => {
    const id = await seedSource();
    const first = await handoff(id);
    expect(await ack.fail(first, 'task_metadata_not_found', await claim(first))).toBe(true);
    const second = await handoff(id);
    const current = await history(id);
    expect(await mutations.retryTask(first)).toEqual({ success: true });
    expect(await history(id)).toEqual(current);
    expect(current.metadata.classification_details.outcome_link.replacement_task_id).toBe(second);
  });

  test('a revived lineage task still proves its source after the restore', async () => {
    const id = await seedSource({ tmdb: 63001 });
    await query(`INSERT INTO webhook_log (media_title, media_type, tmdb_id, classification_id)
      VALUES ('Lineage', 'movie', 63001, $1)`, [id]);
    const taskId = await handoff(id);
    expect(await ack.fail(taskId, 'task_metadata_not_found', await claim(taskId))).toBe(true);
    expect(await mutations.retryTask(taskId)).toEqual({ success: true });
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const proof = await readRetryLineageProof(client, taskId);
      const transfer = await lockRetryLineageTransfer(client, {
        proof, taskId: String(taskId), source: 'manual_retry', metadata: { media_type: 'movie', tmdb_id: 63001 },
      });
      expect(transfer.sourceId).toBe(String(id));
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

describe('metadata recovery', () => {
  const repository = () => createQueueMetadataRecoveryRepository(db);
  async function recoverable(sourceId, extra = {}) {
    const { rows: [row] } = await query(`INSERT INTO task_queue (task_type, payload, status, current_stage, error_message,
      attempts, max_attempts, completed_at, source_classification_id)
      VALUES ('classification', $1::jsonb, 'failed', 'metadata_fetch', 'task_metadata_not_found', 1, 5, NOW(), $2)
      RETURNING id`, [JSON.stringify({ tmdb_id: 64001, media_type: 'movie', ...extra }), sourceId]);
    return row.id;
  }
  async function recover(taskId) {
    const repo = repository();
    expect(await repo.claim()).toBeNull(); // enrollment starts the durable delay
    await query("UPDATE queue_metadata_recovery SET next_probe_at = clock_timestamp() - interval '1 second' WHERE task_id = $1", [taskId]);
    const claimed = await repo.claim();
    expect(claimed).toMatchObject({ id: taskId });
    expect(await repo.finish(claimed, 'available', async () => true)).toBe(true);
    expect(await task(taskId)).toMatchObject({ status: 'pending', error_message: null });
  }

  test('a recoverable task linked to a reopened source restores it', async () => {
    const id = await seedSource({ tmdb: 64001, status: 'failed', key: null, days: 9 });
    const taskId = await recoverable(id);
    await query(`UPDATE classification_history SET pending_reason = 'reopened', metadata = jsonb_build_object(
      'kept', true,
      'retry_task_outcome', jsonb_build_object('task_id', $2::text, 'state', 'failed'),
      'classification_details', jsonb_build_object('outcome_link', jsonb_build_object('type', 'retried', 'replacement_task_id', $2::bigint)))
      WHERE id = $1`, [id, taskId]);
    await recover(taskId);
    const restored = await history(id);
    expect(restored).toMatchObject({ status: 'reclassified', pending_reason: null });
    expect(restored.metadata).toEqual({ kept: true,
      classification_details: { outcome_link: { type: 'retried', replacement_task_id: taskId } } });
  });
});
