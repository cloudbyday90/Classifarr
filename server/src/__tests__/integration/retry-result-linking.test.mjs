/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// A re-run's source History row is linked to the record its task saved, or settled explicitly, on every
// path that completes, ends or removes the task, and by the daily result check.
import { jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import request from 'supertest';
import { createIntegrationDatabaseModuleMock, getPool } from './setup.mjs';
import { clearClassificationHistoryFixtures } from './helpers/clearClassificationFixtures.mjs';
import { createMockLogger } from '../helpers/mockFactory.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { ClassificationRetryService } = await import('../../services/classificationRetryService.mjs');
const { QueueTaskAcknowledgementService, completeQueueClaim } =
  await import('../../services/queueTaskAcknowledgementService.mjs');
const { QueueMutationService, DISMISS_FAILED_TASK_SQL, CLEAR_COMPLETED_TASKS_SQL, CLEAR_FAILED_TASKS_SQL, RETRY_TASK_SQL } =
  await import('../../services/queueMutationService.mjs');
const { QueueMaintenanceService } = await import('../../services/queueMaintenanceService.mjs');
const { deleteStaleRowsByStatus, trimCountCapByStatus, DELETE_STALE_ROWS_SQL, TRIM_COUNT_CAP_SQL } =
  await import('../../services/queueMaintenanceQueries.mjs');
const {
  ClassificationRetryResultCheck, RETRY_RESULT_CHECK_CANDIDATES_SQL, RETRY_RESULT_CHECK_LOCK_SQL,
  RETRY_RESULT_CHECK_SETTLE_SQL,
} = await import('../../services/classificationRetryResultCheck.mjs');
const { readRetryResultCheckProgress, recordRetryResultCheckProgress } =
  await import('../../services/retryResultCheckProgress.mjs');
const { saveManualClassification } = await import('../../services/queueManualClassificationRecord.mjs');
const { projectHistoryStatusSummary } = await import('../../services/historyStatusSummary.mjs');
const { getRetryRecovery } = await import('../../services/classificationRetryEligibility.mjs');
const { registerPendingRoutes } = await import('../../routes/classificationRoutePending.mjs');
const { errorHandler } = await import('../../middleware/errorHandler.mjs');

const query = (sql, params) => getPool().query(sql, params);
const NO_RECORD = 'The re-run finished without saving a new record for this item.';
const NOT_LINKED = 'The re-run ended, but its result could not be matched to a record.';
let logger, retryService, ack, mutations, recordTerminal;

beforeEach(async () => {
  await query(`TRUNCATE TABLE app_notifications, enrichment_retry_queue, task_queue, media_requests, webhook_log,
    classification_intake_receipts, retry_result_check_progress RESTART IDENTITY CASCADE`);
  await clearClassificationHistoryFixtures(getPool());
  logger = createMockLogger();
  retryService = new ClassificationRetryService({ db, logger });
  recordTerminal = jest.fn();
  ack = new QueueTaskAcknowledgementService({ db, logger, receiptService: { recordTerminal } });
  mutations = new QueueMutationService({ db, logger });
});

let nextTmdb = 71000;
async function seedSource({ tmdb = nextTmdb++, type = 'movie', status = 'awaiting_decision', days = 8,
  key = 'auto', metadata = { kept: true }, id = null } = {}) {
  const identity = key === 'auto' ? (tmdb ? `tmdb:${type}:${tmdb}` : null) : key;
  const { rows: [row] } = await query(`INSERT INTO classification_history
    (id, title, media_type, tmdb_id, method, status, created_at, metadata, pending_identity_key,
     error_message, retry_count, max_retries)
    VALUES (COALESCE($8::bigint, nextval(pg_get_serial_sequence('classification_history', 'id'))), $1, $2, $3,
      'ai_analysis', $4, NOW() - ($5::integer * INTERVAL '1 day'), $6::jsonb, $7, 'kept error', 1, 3) RETURNING id`,
  [`Linking fixture ${tmdb ?? randomUUID()}`, type, tmdb, status, days, JSON.stringify(metadata), identity, id]);
  return row.id;
}
async function insertRecord({ tmdb = null, type = 'movie', key = null, ago = null, id = null } = {}) {
  const { rows: [row] } = await query(`INSERT INTO classification_history
    (id, title, media_type, tmdb_id, method, status, pending_identity_key, created_at)
    VALUES (COALESCE($5::bigint, nextval(pg_get_serial_sequence('classification_history', 'id'))),
      'Replacement fixture', $1, $2, 'ai_analysis', 'routed', $3,
      CASE WHEN $4::text IS NULL THEN NOW() ELSE NOW() - $4::interval END) RETURNING id`,
  [type, tmdb, key, ago, id]);
  return row.id;
}
async function handoff(classificationId) {
  const result = await retryService.retrySingle({ classificationId, actor: 'admin', taskSource: 'manual_retry' });
  expect(result).toMatchObject({ queued: true });
  return result.taskId;
}
// A hand-off written the way earlier versions and other sources leave it: the outcome link names the task.
async function sqlHandoff(sourceId, { source = 'manual_retry', typed = false, status = 'pending', result, routing = null,
  anchor = 'number', taskId = null, taskType = 'classification', errorMessage = null } = {}) {
  let id = taskId;
  if (id === null) {
    const payload = { media: { media_type: 'movie' }, ...(result === undefined ? {} : { result }) };
    ({ rows: [{ id }] } = await query(`INSERT INTO task_queue (task_type, payload, status, source,
        source_classification_id, routing_classification_id, error_message, completed_at)
      VALUES ($1, $2::jsonb, $3, $4, $5, $6, $7, CASE WHEN $8::boolean THEN NOW() END)
      RETURNING id`, [taskType, JSON.stringify(payload), status, source, typed ? sourceId : null, routing, errorMessage,
      ['completed', 'failed', 'cancelled'].includes(status)]));
  }
  const anchorJson = JSON.stringify(anchor === 'string' ? String(id) : anchor === 'number' ? id : anchor);
  await query(`UPDATE classification_history SET status = 'reclassified', pending_reason = NULL,
      metadata = metadata || jsonb_build_object('classification_details', jsonb_build_object(
        'outcome_link', jsonb_build_object('type', 'retried', 'source', $2::text, 'replacement_task_id', $3::jsonb,
          'recorded_at', '2026-12-01T00:00:00.000Z', 'updated_at', '2026-12-01T00:00:00.000Z'),
        'outcome_path', jsonb_build_object('transitions', jsonb_build_array(jsonb_build_object('type', 'retried',
          'source', $2::text, 'replacement_task_id', $3::jsonb, 'sequence', 1)), 'transition_count', 1)))
    WHERE id = $1`, [sourceId, source, anchorJson]);
  return id;
}
async function claim(taskId, attempts = 0) {
  const token = randomUUID();
  await query(`UPDATE task_queue SET status = 'processing', claim_token = $2, started_at = NOW(),
    visible_at = NOW() + INTERVAL '5 minutes', attempts = $3 WHERE id = $1`, [taskId, token, attempts]);
  return token;
}
async function receipt(taskId, classificationId, queuedAt = null) {
  await query(`INSERT INTO classification_intake_receipts (queue_task_id, classification_id, source_class, status_id, queued_at)
    VALUES ($1, $2, 'other', 'completed', COALESCE($3::timestamptz,
      (SELECT created_at AT TIME ZONE current_setting('TimeZone') FROM task_queue WHERE id = $1), NOW()))
    ON CONFLICT (queue_task_id) DO UPDATE SET classification_id = EXCLUDED.classification_id`,
  [taskId, classificationId, queuedAt]);
}
const history = async id => (await query('SELECT * FROM classification_history WHERE id = $1', [id])).rows[0];
const task = async id => (await query('SELECT * FROM task_queue WHERE id = $1', [id])).rows[0];
const historyCount = async () => Number((await query('SELECT count(*) FROM classification_history')).rows[0].count);
const link = row => row.metadata.classification_details.outcome_link;
const note = row => row.metadata.retry_task_resolution;
const check = (limits) => new ClassificationRetryResultCheck({ db, logger: createMockLogger(), ...(limits ? { limits } : {}) });
const expectNote = (row, expected) => expect(note(row)).toEqual({
  version: 'classification.retry_task_resolution.v1', evidence: null, replacement_classification_id: null,
  reason_code: null, resolved_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/), ...expected,
});
const expectLinked = (row, { taskId, replacementId, evidence, taskState = 'completed', resolvedBy = 'task_completion' }) => {
  expect(row.status).toBe('reclassified');
  expect(row.pending_reason).toBeNull();
  expect(link(row).replacement_classification_id).toBe(replacementId);
  expectNote(row, { task_id: String(taskId), outcome: 'linked', task_state: taskState, evidence,
    replacement_classification_id: replacementId, resolved_by: resolvedBy });
  expect(projectHistoryStatusSummary(row)).toMatchObject({ state_id: 'replaced', replacement_classification_id: replacementId });
};
const expectNotLinked = (row, { taskId, taskState, evidence = null, reasonCode = 'task_result_unavailable',
  resolvedBy = 'scheduled_check' }) => {
  expect(row).toMatchObject({ status: 'reclassified', pending_reason: NOT_LINKED });
  expect(link(row).replacement_classification_id ?? null).toBeNull();
  expectNote(row, { task_id: String(taskId), outcome: 'not_linked', task_state: taskState, evidence,
    reason_code: reasonCode, resolved_by: resolvedBy });
  expect(projectHistoryStatusSummary(row)).toEqual({ state_id: 'rerun_not_linked', final: false, retry_task_id: null,
    replacement_classification_id: null });
  expect(getRetryRecovery(row)).toBeNull();
};
const expectReopened = (row, { taskId, state, code }) => {
  expect(row.status).toBe('failed');
  expect(row.metadata.retry_task_outcome).toEqual({
    version: 'classification.retry_task_outcome.v1', task_id: String(taskId), state, code, ended_at: expect.any(String),
  });
  expect(row.metadata).not.toHaveProperty('retry_task_resolution');
  expect(row).toMatchObject({ method: 'ai_analysis', error_message: 'kept error', retry_count: 1, max_retries: 3 });
  expect(getRetryRecovery(row)).toEqual({ eligible: true, reasonCode: 'retry_task_ended' });
};
async function withLockedRow(sql, params, work) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query(sql, params);
    return await work();
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

describe('completion', () => {
  test('completion links a manual retry source to the record its task saved', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    const handedOff = await history(id);
    const token = await claim(taskId);
    const replacement = await insertRecord({ tmdb: handedOff.tmdb_id });
    expect(await ack.complete(taskId, { success: true, classification_id: replacement }, token)).toBe(true);
    expect(recordTerminal).toHaveBeenCalledTimes(1);
    expect(await task(taskId)).toMatchObject({ status: 'completed', claim_token: null });

    const row = await history(id);
    expectLinked(row, { taskId, replacementId: replacement, evidence: 'task_result' });
    expect(typeof link(row).replacement_classification_id).toBe('number');
    const resolvedAt = note(row).resolved_at;
    const before = link(handedOff);
    expect(link(row)).toEqual({ ...before, replacement_classification_id: replacement, updated_at: resolvedAt });
    const path = row.metadata.classification_details.outcome_path;
    const beforePath = handedOff.metadata.classification_details.outcome_path;
    const transition = { ...beforePath.transitions[0], replacement_classification_id: replacement, updated_at: resolvedAt };
    expect(path).toEqual({ ...beforePath, transitions: [transition], latest_outcome: transition, first_outcome: transition,
      latest_updated_at: resolvedAt });
    expect(row.metadata.kept).toBe(true);
    expect(row).toMatchObject({ method: 'ai_analysis', error_message: 'kept error', retry_count: 1, max_retries: 3 });
    expect(row.recorded_at).toEqual(handedOff.recorded_at);
  });

  test.each(['manual_retry', 'retry_queue', 'provider_recovery', 'stale_decision_rerun', 'historic_route_safety_refresh'])(
    'completion links a %s source', async source => {
      const id = await seedSource();
      const taskId = await sqlHandoff(id, { source, typed: true });
      const token = await claim(taskId);
      const replacement = await insertRecord({ tmdb: (await history(id)).tmdb_id });
      expect(await ack.complete(taskId, { success: true, classification_id: replacement }, token)).toBe(true);
      expectLinked(await history(id), { taskId, replacementId: replacement, evidence: 'task_result' });
    });

  test('rag_loop_summary gains only linked_outcome_updated_at; an array summary is untouched', async () => {
    for (const summary of [{ linked_outcome_type: 'retried', linked_outcome_transition_count: 1, other: 'kept' }, ['x']]) {
      const id = await seedSource();
      const taskId = await handoff(id);
      await query(`UPDATE classification_history SET metadata = jsonb_set(metadata, '{classification_details,rag_loop_summary}', $2::jsonb)
        WHERE id = $1`, [id, JSON.stringify(summary)]);
      const token = await claim(taskId);
      const replacement = await insertRecord({ tmdb: (await history(id)).tmdb_id });
      expect(await ack.complete(taskId, { success: true, classification_id: replacement }, token)).toBe(true);
      const row = await history(id);
      expect(row.metadata.classification_details.rag_loop_summary).toEqual(Array.isArray(summary) ? summary
        : { ...summary, linked_outcome_updated_at: note(row).resolved_at });
    }
  });

  test.each([
    ['a missing path', "metadata #- '{classification_details,outcome_path}'"],
    ['scalar transitions', "jsonb_set(metadata, '{classification_details,outcome_path,transitions}', '7')"],
    ['object transitions', "jsonb_set(metadata, '{classification_details,outcome_path,transitions}', '{\"a\":1}')"],
    ['empty transitions', "jsonb_set(metadata, '{classification_details,outcome_path,transitions}', '[]')"],
    ['a string last transition', "jsonb_set(metadata, '{classification_details,outcome_path,transitions}', '[\"retried\"]')"],
    ['another task in the last transition', "jsonb_set(metadata, '{classification_details,outcome_path,transitions,-1,replacement_task_id}', '999999')"],
    ['a scalar path', "jsonb_set(metadata, '{classification_details,outcome_path}', '\"x\"')"],
  ])('outcome_path is left unchanged with %s', async (_label, mutation) => {
    const id = await seedSource();
    const taskId = await handoff(id);
    await query(`UPDATE classification_history SET metadata = ${mutation} WHERE id = $1`, [id]);
    const before = (await history(id)).metadata.classification_details.outcome_path;
    const token = await claim(taskId);
    const replacement = await insertRecord({ tmdb: (await history(id)).tmdb_id });
    expect(await ack.complete(taskId, { success: true, classification_id: replacement }, token)).toBe(true);
    const row = await history(id);
    expect(link(row).replacement_classification_id).toBe(replacement);
    expect(row.metadata.classification_details.outcome_path).toEqual(before);
  });

  test('routing replay completion links to the routing record', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    const replacement = await insertRecord({ tmdb: (await history(id)).tmdb_id });
    await query('UPDATE task_queue SET routing_classification_id = $2 WHERE id = $1', [taskId, replacement]);
    const token = await claim(taskId);
    expect(await ack.complete(taskId, { success: true, classification_id: replacement, routing_replayed: true }, token)).toBe(true);
    expectLinked(await history(id), { taskId, replacementId: replacement, evidence: 'task_result' });
  });

  test('write-once: a replacement recorded by the lineage transfer is never overwritten', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    const transferred = await insertRecord({ tmdb: (await history(id)).tmdb_id });
    await query(`UPDATE classification_history SET metadata = jsonb_set(metadata,
      '{classification_details,outcome_link,replacement_classification_id}', to_jsonb($2::bigint)) WHERE id = $1`, [id, transferred]);
    const before = await history(id);
    const token = await claim(taskId);
    const other = await insertRecord({ tmdb: before.tmdb_id });
    expect(await ack.complete(taskId, { success: true, classification_id: other }, token)).toBe(true);
    expect(await history(id)).toEqual(before);
    expect((await check().run()).selected).toBe(0);
  });

  test('an unsupported media type skip records found nothing to record', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    const token = await claim(taskId);
    expect(await ack.complete(taskId, { success: true, skipped: true, reason: 'unsupported_media_type' }, token)).toBe(true);
    const row = await history(id);
    expect(row).toMatchObject({ status: 'reclassified', pending_reason: NO_RECORD });
    expectNote(row, { task_id: String(taskId), outcome: 'no_record', task_state: 'completed', evidence: 'task_result',
      reason_code: 'task_completed_without_result', resolved_by: 'task_completion' });
    expect(projectHistoryStatusSummary(row)).toEqual({ state_id: 'rerun_no_result', final: false, retry_task_id: null,
      replacement_classification_id: null });
    expect(getRetryRecovery(row)).toBeNull();
    expect(await retryService.retrySingle({ classificationId: id, actor: 'admin', taskSource: 'manual_retry' }))
      .toMatchObject({ queued: false });
    expect((await check().run()).selected).toBe(0);
  });

  test('completion of other tasks writes no History row', async () => {
    const id = await seedSource();
    await sqlHandoff(id, { typed: false });
    const before = (await query('SELECT * FROM classification_history ORDER BY id')).rows;
    const { rows: [enrichment] } = await query(`INSERT INTO task_queue (task_type, payload, status)
      VALUES ('metadata_enrichment', '{}', 'pending') RETURNING id`);
    expect(await completeQueueClaim((...args) => db.query(...args), enrichment.id, {}, await claim(enrichment.id)))
      .toMatchObject({ task_type: 'metadata_enrichment' });
    const { rows: [enrichmentTwo] } = await query(`INSERT INTO task_queue (task_type, payload, status, source_classification_id)
      VALUES ('metadata_enrichment', '{}', 'pending', $1) RETURNING id`, [id]);
    expect(await ack.complete(enrichmentTwo.id, { success: true, classification_id: 1 }, await claim(enrichmentTwo.id))).toBe(true);
    const { rows: [webhook] } = await query(`INSERT INTO task_queue (task_type, payload, status, source)
      VALUES ('classification', '{}', 'pending', 'webhook') RETURNING id`);
    expect(await ack.complete(webhook.id, { success: true, classification_id: id }, await claim(webhook.id))).toBe(true);
    expect((await query('SELECT * FROM classification_history ORDER BY id')).rows).toEqual(before);
  });

  test.each([
    ['the source itself', async ({ id }) => id],
    ['another TMDb item', async ({ tmdb }) => insertRecord({ tmdb: tmdb + 5000 })],
    ['another media type', async ({ tmdb }) => insertRecord({ tmdb, type: 'tv' })],
    ['a record older than the hand-off', async ({ tmdb }) => insertRecord({ tmdb, ago: '1 day' })],
    ['a missing record', async () => 987654321],
  ])('completion rejects replacement evidence naming %s', async (_label, replacementFor) => {
    const id = await seedSource();
    const tmdb = (await history(id)).tmdb_id;
    const taskId = await handoff(id);
    const before = await history(id);
    const token = await claim(taskId);
    const replacement = await replacementFor({ id, tmdb });
    expect(await ack.complete(taskId, { success: true, classification_id: replacement }, token)).toBe(true);
    expect(await history(id)).toEqual(before);
    expect(await check().run()).toMatchObject({ outcomeId: 'completed', selected: 1, notLinked: 1 });
    expectNotLinked(await history(id), { taskId, taskState: 'completed', evidence: 'task_result',
      reasonCode: 'replacement_check_failed' });
  });

  test('a key-only source links only a record with the same key; an identity-free source links on media type', async () => {
    const key = 'media_server_item:movie:source_library:4:item-9';
    const keyed = await seedSource({ tmdb: null, key });
    const keyedTask = await handoff(keyed);
    const wrongKey = await insertRecord({ key: 'media_server_item:movie:source_library:4:item-10' });
    expect(await ack.complete(keyedTask, { success: true, classification_id: wrongKey }, await claim(keyedTask))).toBe(true);
    expect(link(await history(keyed)).replacement_classification_id ?? null).toBeNull();

    const keyedTwo = await seedSource({ tmdb: null, key: `${key}-b` });
    const keyedTwoTask = await handoff(keyedTwo);
    const sameKey = await insertRecord({ key: `${key}-b` });
    expect(await ack.complete(keyedTwoTask, { success: true, classification_id: sameKey }, await claim(keyedTwoTask))).toBe(true);
    expectLinked(await history(keyedTwo), { taskId: keyedTwoTask, replacementId: sameKey, evidence: 'task_result' });

    const bare = await seedSource({ tmdb: null, key: null });
    const bareTask = await handoff(bare);
    const anyMovie = await insertRecord({});
    expect(await ack.complete(bareTask, { success: true, classification_id: anyMovie }, await claim(bareTask))).toBe(true);
    expectLinked(await history(bare), { taskId: bareTask, replacementId: anyMovie, evidence: 'task_result' });
  });
});

describe('completion is never blocked', () => {
  test('completion never waits on a locked source row; the daily check links it later', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    const before = await history(id);
    const token = await claim(taskId);
    const replacement = await insertRecord({ tmdb: before.tmdb_id });
    await withLockedRow('SELECT id FROM classification_history WHERE id = $1 FOR UPDATE', [id], async () => {
      const started = Date.now();
      expect(await ack.complete(taskId, { success: true, classification_id: replacement }, token)).toBe(true);
      expect(Date.now() - started).toBeLessThan(2000);
    });
    expect((await task(taskId)).status).toBe('completed');
    expect(await history(id)).toEqual(before);
    expect(await check().run()).toMatchObject({ outcomeId: 'completed', linked: 1 });
    expectLinked(await history(id), { taskId, replacementId: replacement, evidence: 'task_result',
      resolvedBy: 'scheduled_check' });
  });

  test('a foreign-key check holding KEY SHARE on the source never makes completion skip the link', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    const token = await claim(taskId);
    const replacement = await insertRecord({ tmdb: (await history(id)).tmdb_id });
    await withLockedRow('SELECT id FROM classification_history WHERE id = $1 FOR KEY SHARE', [id], async () => {
      expect(await ack.complete(taskId, { success: true, classification_id: replacement }, token)).toBe(true);
    });
    expectLinked(await history(id), { taskId, replacementId: replacement, evidence: 'task_result' });
  });

  test('a failing combined statement still completes the task exactly once, without a duplicate record', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    const before = await history(id);
    const token = await claim(taskId);
    const replacement = await insertRecord({ tmdb: before.tmdb_id });
    const records = await historyCount();
    // A real error raised inside the combined statement, after its task UPDATE has run.
    await query(`CREATE FUNCTION retry_link_injected_failure() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.id = ${Number(id)} THEN RAISE EXCEPTION 'injected link failure'; END IF; RETURN NEW; END $$`);
    await query(`CREATE TRIGGER retry_link_injected_failure BEFORE UPDATE ON classification_history
      FOR EACH ROW EXECUTE FUNCTION retry_link_injected_failure()`);
    try {
      expect(await ack.complete(taskId, { success: true, classification_id: replacement }, token)).toBe(true);
      expect(await ack.complete(taskId, { success: true, classification_id: replacement }, token)).toBe(false);
    } finally {
      await query('DROP TRIGGER retry_link_injected_failure ON classification_history');
      await query('DROP FUNCTION retry_link_injected_failure()');
    }
    expect(logger.warn).toHaveBeenCalledWith('Task completion deferred its source record update', {
      taskId, reasonCode: 'retry_source_link_deferred',
    });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('injected');
    expect(recordTerminal).toHaveBeenCalledTimes(1);
    const completed = await task(taskId);
    expect(completed).toMatchObject({ status: 'completed', claim_token: null,
      payload: expect.objectContaining({ result: { success: true, classification_id: replacement } }) });
    expect(completed.completed_at).toBeInstanceOf(Date);
    expect(await historyCount()).toBe(records);
    expect(await history(id)).toEqual(before);
    expect(await check().run()).toMatchObject({ linked: 1 });
    expectLinked(await history(id), { taskId, replacementId: replacement, evidence: 'task_result', resolvedBy: 'scheduled_check' });
  });

  test('an injected database wrapper failure falls back to the plain completion', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    const token = await claim(taskId);
    const replacement = await insertRecord({ tmdb: (await history(id)).tmdb_id });
    let failures = 0;
    const wrapped = { query: (sql, params) => {
      if (sql.includes('retry_end_sources') && failures++ === 0) return Promise.reject(new Error('connection reset'));
      return db.query(sql, params);
    } };
    const wrappedAck = new QueueTaskAcknowledgementService({ db: wrapped, logger, receiptService: { recordTerminal } });
    expect(await wrappedAck.complete(taskId, { success: true, classification_id: replacement }, token)).toBe(true);
    expect((await task(taskId)).payload.result).toEqual({ success: true, classification_id: replacement });
    expect(link(await history(id)).replacement_classification_id ?? null).toBeNull();
    expect(await check().run()).toMatchObject({ linked: 1 });
  });

  test('malformed source metadata never fails completion', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    await query(`UPDATE classification_history SET metadata = jsonb_set(jsonb_set(jsonb_set(metadata,
      '{classification_details,outcome_path}', '"x"'), '{classification_details,rag_loop_summary}', '[]'),
      '{classification_details,outcome_link,extra}', '{"nested":[1,2]}') WHERE id = $1`, [id]);
    const token = await claim(taskId);
    const replacement = await insertRecord({ tmdb: (await history(id)).tmdb_id });
    expect(await ack.complete(taskId, { success: true, classification_id: replacement }, token)).toBe(true);
    const row = await history(id);
    expect(link(row)).toMatchObject({ replacement_classification_id: replacement, extra: { nested: [1, 2] } });
    expect(row.metadata.classification_details).toMatchObject({ outcome_path: 'x', rag_loop_summary: [] });
    for (const result of [{ classification_id: '01' }, { classification_id: 1.5 }, { classification_id: { id: 1 } }, 'text', null]) {
      const otherId = await seedSource();
      const otherTask = await handoff(otherId);
      expect(await ack.complete(otherTask, result, await claim(otherTask))).toBe(true);
      expect((await task(otherTask)).status).toBe('completed');
    }
  });
});

describe('replay and supersession', () => {
  test('a replayed completion and a replayed settle change nothing', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    const token = await claim(taskId);
    const replacement = await insertRecord({ tmdb: (await history(id)).tmdb_id });
    expect(await ack.complete(taskId, { success: true, classification_id: replacement }, token)).toBe(true);
    const linked = await history(id);
    expect(await ack.complete(taskId, { success: true, classification_id: replacement + 1 }, token)).toBe(false);
    expect((await query(RETRY_RESULT_CHECK_SETTLE_SQL, [[taskId], [], [id]])).rows).toEqual([]);
    expect(await history(id)).toEqual(linked);
  });

  test('a revived task upgrades not linked to linked and keeps the earlier note', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    await insertRecord({ tmdb: (await history(id)).tmdb_id });
    expect(await ack.fail(taskId, 'task_metadata_not_found', await claim(taskId))).toBe(true);
    expect((await history(id)).status).toBe('reclassified');
    expect(await check().run()).toMatchObject({ notLinked: 1 });
    const notLinked = await history(id);
    expectNotLinked(notLinked, { taskId, taskState: 'failed' });

    expect(await mutations.retryTask(taskId)).toEqual({ success: true });
    expect(await history(id)).toEqual(notLinked);
    const token = await claim(taskId);
    const replacement = await insertRecord({ tmdb: notLinked.tmdb_id });
    expect(await ack.complete(taskId, { success: true, classification_id: replacement }, token)).toBe(true);
    const row = await history(id);
    expectNote(row, { task_id: String(taskId), outcome: 'linked', task_state: 'completed', evidence: 'task_result',
      replacement_classification_id: replacement, resolved_by: 'task_completion', previous: note(notLinked) });
    expect(row.pending_reason).toBeNull();
  });
});

describe('manual classification of a queued re-run', () => {
  let libraryId;
  beforeEach(async () => {
    await query("DELETE FROM libraries WHERE external_id = 'retry-linking-fixture'");
    ({ rows: [{ id: libraryId }] } = await query(`INSERT INTO libraries (name, external_id, media_type, is_active)
      VALUES ('Linking', 'retry-linking-fixture', 'movie', true) RETURNING id`));
  });
  const save = (client, taskId) => saveManualClassification(client, {
    taskId, libraryId, resolvedBy: 'admin', parsePayload: value => typeof value === 'string' ? JSON.parse(value) : value,
    extract: () => ({ director_name: null, primary_studio_name: null, genre_names: [], cast_ids: [], cast_names: [] }),
  });

  test('links its source in the same transaction; a rolled-back transaction leaves both unchanged', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    const before = await history(id);
    await expect(db.withTransaction(async client => {
      expect(await save(client, taskId)).toMatchObject({ success: true, retrySourceOutcome: 'linked' });
      throw new Error('rollback fixture');
    })).rejects.toThrow('rollback fixture');
    expect(await history(id)).toEqual(before);
    expect((await task(taskId)).status).toBe('pending');

    const saved = await db.withTransaction(client => save(client, taskId));
    expect(saved).toMatchObject({ success: true, retrySourceOutcome: 'linked' });
    expect((await task(taskId)).payload.result).toEqual({ success: true, classification_id: saved.classificationId,
      method: 'manual_classification' });
    expectLinked(await history(id), { taskId, replacementId: saved.classificationId, evidence: 'task_result',
      resolvedBy: 'manual_classification' });
  });

  test('keeps whether the request was for 4K, and says nothing when the request did not', async () => {
    for (const [requested, saved] of [[{ request_quality: '4k' }, { quality: '4k' }], [{ request_quality: 'standard' }, { quality: 'standard' }], [{}, undefined]]) {
      const { rows: [{ id: taskId }] } = await query(`INSERT INTO task_queue (task_type, payload, status, source)
        VALUES ('classification', $1, 'pending', 'webhook') RETURNING id`, [JSON.stringify({ media_type: 'movie', tmdb_id: 73001, title: 'Sorted by hand', ...requested })]);
      const { classificationId } = await db.withTransaction(client => save(client, taskId));
      expect((await history(classificationId)).metadata.request).toEqual(saved);
    }
  });

  test('succeeds while the source row is locked; the daily check links it from the saved result', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    const saved = await withLockedRow('SELECT id FROM classification_history WHERE id = $1 FOR UPDATE', [id],
      () => db.withTransaction(client => save(client, taskId)));
    expect(saved).toMatchObject({ success: true, retrySourceOutcome: null });
    expect(link(await history(id)).replacement_classification_id ?? null).toBeNull();
    expect(await check().run()).toMatchObject({ linked: 1 });
    expectLinked(await history(id), { taskId, replacementId: saved.classificationId, evidence: 'task_result',
      resolvedBy: 'scheduled_check' });
  });

  test('a failing link statement rolls back only to its savepoint', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    const before = await history(id);
    const saved = await db.withTransaction(client => save({
      query: (sql, params) => client.query(sql.includes('retry_end_sources') ? 'SELECT 1 / 0' : sql,
        sql.includes('retry_end_sources') ? [] : params),
    }, taskId));
    expect(saved).toMatchObject({ success: true, retrySourceOutcome: 'deferred' });
    expect((await task(taskId)).status).toBe('completed');
    expect(await history(saved.classificationId)).toMatchObject({ method: 'manual_classification' });
    expect(await history(id)).toEqual(before);
  });
});

describe('terminal failure and cancellation', () => {
  test('a task that saved its record and then failed terminally links it', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    const replacement = await insertRecord({ tmdb: (await history(id)).tmdb_id });
    await receipt(taskId, replacement);
    expect(await ack.fail(taskId, 'task_metadata_not_found', await claim(taskId))).toBe(true);
    expectLinked(await history(id), { taskId, replacementId: replacement, evidence: 'intake_receipt',
      taskState: 'failed', resolvedBy: 'task_end' });
  });

  test('routing evidence wins over the receipt', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    const tmdb = (await history(id)).tmdb_id;
    const routed = await insertRecord({ tmdb });
    await receipt(taskId, await insertRecord({ tmdb }));
    await query('UPDATE task_queue SET routing_classification_id = $2 WHERE id = $1', [taskId, routed]);
    expect(await ack.fail(taskId, 'task_metadata_not_found', await claim(taskId))).toBe(true);
    expectLinked(await history(id), { taskId, replacementId: routed, evidence: 'task_routing', taskState: 'failed',
      resolvedBy: 'task_end' });
  });

  test('a failure without evidence and without a newer record still reopens', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    expect(await ack.fail(taskId, 'task_metadata_not_found', await claim(taskId))).toBe(true);
    expectReopened(await history(id), { taskId, state: 'failed', code: 'task_metadata_not_found' });
  });

  test('a failure without evidence beside a newer record is left for the daily check', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    await insertRecord({ tmdb: (await history(id)).tmdb_id });
    expect(await ack.fail(taskId, 'task_metadata_not_found', await claim(taskId))).toBe(true);
    expect(projectHistoryStatusSummary(await history(id)).state_id).toBe('rerun_requested');
    expect(await check().run()).toMatchObject({ notLinked: 1 });
    expectNotLinked(await history(id), { taskId, taskState: 'failed' });
  });

  test('cancel links a task that saved a record in an earlier attempt', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    const replacement = await insertRecord({ tmdb: (await history(id)).tmdb_id });
    await receipt(taskId, replacement);
    await query('UPDATE task_queue SET attempts = 1 WHERE id = $1', [taskId]);
    expect(await mutations.cancelTask(taskId)).toEqual({ success: true });
    expectLinked(await history(id), { taskId, replacementId: replacement, evidence: 'intake_receipt',
      taskState: 'cancelled', resolvedBy: 'task_end' });
  });

  test('an identity-free source is either linked or reopened, never both', async () => {
    const linkedId = await seedSource({ tmdb: null, key: null });
    const linkedTask = await handoff(linkedId);
    const replacement = await insertRecord({});
    await receipt(linkedTask, replacement);
    const reopenedId = await seedSource({ tmdb: null, key: null });
    const reopenedTask = await handoff(reopenedId);
    expect(await mutations.cancelAllPendingTasks()).toEqual({ success: true, count: 2 });
    expectLinked(await history(linkedId), { taskId: linkedTask, replacementId: replacement, evidence: 'intake_receipt',
      taskState: 'cancelled', resolvedBy: 'task_end' });
    expectReopened(await history(reopenedId), { taskId: reopenedTask, state: 'cancelled', code: 'task_cancelled' });
  });
});

describe('removal settles in the same statement', () => {
  test.each([
    ['evidence', 'linked'], ['no evidence beside a newer record', 'not_linked'], ['no evidence', 'reopened'],
  ])('dismiss with %s', async (_label, outcome) => {
    const id = await seedSource();
    const taskId = await handoff(id);
    const tmdb = (await history(id)).tmdb_id;
    const replacement = outcome === 'reopened' ? null : await insertRecord({ tmdb });
    if (outcome === 'linked') await receipt(taskId, replacement);
    await query("UPDATE task_queue SET status = 'failed', error_message = 'task_metadata_fetch_failed' WHERE id = $1", [taskId]);
    expect(await mutations.dismissFailedTask(taskId)).toEqual({ success: true });
    expect(await task(taskId)).toBeUndefined();
    const row = await history(id);
    if (outcome === 'linked') {
      expectLinked(row, { taskId, replacementId: replacement, evidence: 'intake_receipt', taskState: 'failed',
        resolvedBy: 'queue_removal' });
    } else if (outcome === 'not_linked') {
      expectNotLinked(row, { taskId, taskState: 'failed', resolvedBy: 'queue_removal' });
    } else {
      expectReopened(row, { taskId, state: 'dismissed', code: 'task_metadata_fetch_failed' });
    }
  });

  test('clear failed settles tasks created before the typed link, by the outcome link', async () => {
    const numeric = await seedSource();
    const text = await seedSource();
    const numericTask = await sqlHandoff(numeric, { status: 'failed', errorMessage: 'task_metadata_not_found' });
    const textTask = await sqlHandoff(text, { status: 'failed', anchor: 'string', errorMessage: 'private text' });
    expect((await task(numericTask)).source_classification_id).toBeNull();
    expect(await mutations.clearFailedTasks()).toEqual({ success: true, count: 2 });
    expectReopened(await history(numeric), { taskId: numericTask, state: 'dismissed', code: 'task_metadata_not_found' });
    expectReopened(await history(text), { taskId: textTask, state: 'dismissed', code: 'task_processing_failed' });
  });

  test('clear completed links, records no-record and returns the deleted count', async () => {
    const linkedId = await seedSource();
    const skippedId = await seedSource();
    const replacement = await insertRecord({ tmdb: (await history(linkedId)).tmdb_id });
    const linkedTask = await sqlHandoff(linkedId, { status: 'completed', result: { success: true, classification_id: replacement } });
    const skippedTask = await sqlHandoff(skippedId, { status: 'completed',
      result: { success: true, skipped: true, reason: 'unsupported_media_type' } });
    await query("INSERT INTO task_queue (task_type, payload, status, source) VALUES ('classification', '{}', 'completed', 'webhook')");
    await query("UPDATE task_queue SET created_at = created_at - INTERVAL '1 hour'");
    expect(await mutations.clearCompletedTasks()).toEqual({ success: true, count: 3 });
    expectLinked(await history(linkedId), { taskId: linkedTask, replacementId: replacement, evidence: 'task_result',
      resolvedBy: 'queue_removal' });
    const skipped = await history(skippedId);
    expect(skipped.pending_reason).toBe(NO_RECORD);
    expectNote(skipped, { task_id: String(skippedTask), outcome: 'no_record', task_state: 'completed', evidence: 'task_result',
      reason_code: 'task_completed_without_result', resolved_by: 'queue_removal' });
    expect(Number((await query('SELECT count(*) FROM task_queue')).rows[0].count)).toBe(0);
  });

  test('retention purge settles sources in the same statement as the delete', async () => {
    const completedId = await seedSource();
    const failedId = await seedSource();
    const cancelledId = await seedSource();
    const replacement = await insertRecord({ tmdb: (await history(completedId)).tmdb_id });
    const completedTask = await sqlHandoff(completedId, { status: 'completed', result: { success: true, classification_id: replacement } });
    const failedTask = await sqlHandoff(failedId, { status: 'failed', errorMessage: 'task_processing_failed' });
    const cancelledTask = await sqlHandoff(cancelledId, { status: 'cancelled', typed: true });
    await query("UPDATE task_queue SET created_at = created_at - INTERVAL '40 days'");
    await query("UPDATE classification_history SET created_at = created_at - INTERVAL '40 days' WHERE id <> $1", [replacement]);
    const result = await deleteStaleRowsByStatus(db, { completed: 7, failed: 30, cancelled: 3 });
    expect(result).toEqual({ totalDeleted: 3, deletedByStatus: { cancelled: 1, completed: 1, failed: 1 } });
    expectLinked(await history(completedId), { taskId: completedTask, replacementId: replacement, evidence: 'task_result',
      resolvedBy: 'queue_removal' });
    expectReopened(await history(failedId), { taskId: failedTask, state: 'failed', code: 'task_processing_failed' });
    expectReopened(await history(cancelledId), { taskId: cancelledTask, state: 'cancelled', code: 'task_cancelled' });
  });

  test('row-cap trim settles sources before trimming', async () => {
    const first = await seedSource();
    const second = await seedSource();
    const replacement = await insertRecord({ tmdb: (await history(first)).tmdb_id });
    const firstTask = await sqlHandoff(first, { status: 'completed', result: { success: true, classification_id: replacement } });
    const secondTask = await sqlHandoff(second, { status: 'completed', result: { success: true } });
    await query("INSERT INTO task_queue (task_type, payload, status) VALUES ('classification', '{}', 'completed')");
    await query("UPDATE task_queue SET created_at = created_at - INTERVAL '1 hour'");
    expect(await trimCountCapByStatus(db, 2)).toEqual({ totalDeleted: 2,
      deletedByStatus: { cancelled: 0, completed: 2, failed: 0 }, remainingExcess: 0 });
    expectLinked(await history(first), { taskId: firstTask, replacementId: replacement, evidence: 'task_result',
      resolvedBy: 'queue_removal' });
    expectNotLinked(await history(second), { taskId: secondTask, taskState: 'completed', resolvedBy: 'queue_removal' });
  });

  test('removal statements return exact counts across full batches', async () => {
    await query(`INSERT INTO task_queue (task_type, payload, status, created_at)
      SELECT 'classification', '{}', 'completed', NOW() - INTERVAL '10 days' FROM generate_series(1, 5001)`);
    expect(await deleteStaleRowsByStatus(db, { completed: 7, failed: 0, cancelled: 0 }))
      .toEqual({ totalDeleted: 5001, deletedByStatus: { cancelled: 0, completed: 5001, failed: 0 } });
  });

  test('the retention purge leaves a task that is no longer in the selected status', async () => {
    const id = await seedSource();
    const taskId = await sqlHandoff(id, { status: 'pending' });
    await query("UPDATE task_queue SET created_at = created_at - INTERVAL '40 days'");
    const before = await history(id);
    // The DELETE's own status guard: a revived task is never removed with a batch selected before the revive.
    const selection = 'SELECT id FROM task_queue\n            WHERE status = $1';
    expect(DELETE_STALE_ROWS_SQL).toContain(selection);
    const widened = DELETE_STALE_ROWS_SQL.replace(selection,
      "SELECT id FROM task_queue\n            WHERE status IN ($1, 'pending')");
    const { rows: [{ deleted_count: deleted }] } = await query(widened, ['failed', 30, 10]);
    expect(Number(deleted)).toBe(0);
    expect((await task(taskId)).status).toBe('pending');
    expect(await history(id)).toEqual(before);
  });
});

describe('daily result check', () => {
  test('settles an upgraded install with mixed evidence', async () => {
    const linked = [];
    for (let index = 0; index < 6; index += 1) {
      const sourceId = await seedSource({ days: 30 });
      const taskId = await sqlHandoff(sourceId, { status: 'completed', result: undefined });
      const replacement = await insertRecord({ tmdb: (await history(sourceId)).tmdb_id });
      await query(`UPDATE task_queue SET payload = payload || jsonb_build_object('result',
        jsonb_build_object('success', true, 'classification_id', $2::bigint)) WHERE id = $1`, [taskId, replacement]);
      await receipt(taskId, replacement);
      linked.push({ sourceId, taskId, replacement });
    }
    const gone = [];
    for (let index = 0; index < 53; index += 1) {
      const sourceId = await seedSource({ days: 30 });
      const taskId = 3700000 + index;
      await sqlHandoff(sourceId, { taskId });
      await insertRecord({ tmdb: (await history(sourceId)).tmdb_id });
      gone.push({ sourceId, taskId });
    }
    const summary = await check().run();
    expect(summary).toEqual({ outcomeId: 'completed', selected: 59, linked: 6, notLinked: 53, noRecord: 0, reopened: 0,
      deferred: 0 });
    for (const { sourceId, taskId, replacement } of linked) {
      expectLinked(await history(sourceId), { taskId, replacementId: replacement, evidence: 'task_result',
        resolvedBy: 'scheduled_check' });
    }
    for (const { sourceId, taskId } of gone) expectNotLinked(await history(sourceId), { taskId, taskState: 'removed' });

    const saved = await readRetryResultCheckProgress(db);
    expect(saved).toEqual({ last_run_at: expect.stringMatching(/Z$/), outcome_id: 'completed', selected: 59, linked: 6,
      no_record: 0, not_linked: 53, reopened: 0, deferred: 0 });
    const router = express.Router();
    registerPendingRoutes(router, { db, logger: createMockLogger(), classificationService: {},
      clarificationService: { getPendingClassifications: jest.fn().mockResolvedValue([]) } });
    const app = express();
    app.use('/api/classification', router);
    app.use(errorHandler);
    const response = await request(app).get('/api/classification/pending').expect(200);
    expect(response.body.rerun_result_check).toEqual({ last_run: saved });

    const settled = (await query('SELECT id, metadata, pending_reason, status FROM classification_history ORDER BY id')).rows;
    expect(await check().run()).toMatchObject({ outcomeId: 'no_candidates', selected: 0 });
    expect((await query('SELECT id, metadata, pending_reason, status FROM classification_history ORDER BY id')).rows)
      .toEqual(settled);
  });

  test('settles only the rows it selected, never another row anchoring the same task', async () => {
    const selected = await seedSource();
    const superseded = await seedSource();
    const replacement = await insertRecord({ tmdb: (await history(selected)).tmdb_id });
    const taskId = await sqlHandoff(selected, { status: 'completed', result: { success: true, classification_id: replacement } });
    await query("UPDATE task_queue SET created_at = created_at - INTERVAL '1 hour' WHERE id = $1", [taskId]);
    await sqlHandoff(superseded, { taskId });
    await query("UPDATE classification_history SET clarification_status = 'superseded' WHERE id = $1", [superseded]);
    const supersededBefore = await history(superseded);

    const summary = await check().run();
    expect(summary).toEqual({ outcomeId: 'completed', selected: 1, linked: 1, noRecord: 0, notLinked: 0, reopened: 0,
      deferred: 0 });
    expectLinked(await history(selected), { taskId, replacementId: replacement, evidence: 'task_result',
      resolvedBy: 'scheduled_check' });
    expect(await history(superseded)).toEqual(supersededBefore);
    expect(await readRetryResultCheckProgress(db)).toMatchObject({ outcome_id: 'completed', selected: 1, linked: 1 });
  });

  test('a reopened row never keeps an earlier note for the same task', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    const newer = await insertRecord({ tmdb: (await history(id)).tmdb_id });
    await query("UPDATE task_queue SET status = 'failed', error_message = 'task_processing_failed' WHERE id = $1", [taskId]);
    expect(await check().run()).toMatchObject({ notLinked: 1 });
    expect(note(await history(id))).toMatchObject({ task_id: String(taskId), outcome: 'not_linked' });
    // The newer record goes away (for example Clear & Resync), so dismissing the task now reopens the row.
    await query('DELETE FROM classification_history WHERE id = $1', [newer]);
    expect(await mutations.dismissFailedTask(taskId)).toEqual({ success: true });
    expectReopened(await history(id), { taskId, state: 'dismissed', code: 'task_processing_failed' });
  });

  test('never touches a live task', async () => {
    const pendingSource = await seedSource();
    const processingSource = await seedSource();
    await handoff(pendingSource);
    const processingTask = await handoff(processingSource);
    await query(`UPDATE task_queue SET status = 'processing', visible_at = NOW() - INTERVAL '1 hour' WHERE id = $1`, [processingTask]);
    const before = (await query('SELECT * FROM classification_history ORDER BY id')).rows;
    expect(await check().run()).toMatchObject({ outcomeId: 'no_candidates', selected: 0 });
    expect((await query('SELECT * FROM classification_history ORDER BY id')).rows).toEqual(before);
  });

  test('links a gone task from its receipt and rejects a receipt that fails validation', async () => {
    const good = await seedSource();
    const goodTask = 4100001;
    await sqlHandoff(good, { taskId: goodTask });
    const replacement = await insertRecord({ tmdb: (await history(good)).tmdb_id });
    await receipt(goodTask, replacement, new Date(Date.now() - 3600_000).toISOString());
    const stale = await seedSource();
    const staleTask = 4100002;
    await sqlHandoff(stale, { taskId: staleTask });
    const older = await insertRecord({ tmdb: (await history(stale)).tmdb_id, ago: '2 days' });
    await receipt(staleTask, older, new Date(Date.now() - 3600_000).toISOString());
    expect(await check().run()).toMatchObject({ selected: 2, linked: 1, notLinked: 1 });
    expectLinked(await history(good), { taskId: goodTask, replacementId: replacement, evidence: 'intake_receipt',
      taskState: 'removed', resolvedBy: 'scheduled_check' });
    expectNotLinked(await history(stale), { taskId: staleTask, taskState: 'removed', evidence: 'intake_receipt',
      reasonCode: 'replacement_check_failed' });
  });

  test('reopens a task created before the typed link, and reviving it restores the source', async () => {
    const id = await seedSource();
    const fence = await seedSource();
    const taskId = await sqlHandoff(id, { status: 'failed', errorMessage: 'task_metadata_fetch_failed' });
    expect((await task(taskId)).source_classification_id).toBeNull();
    const handedOff = await history(id);
    expect(await check().run()).toMatchObject({ selected: 1, reopened: 1 });
    expectReopened(await history(id), { taskId, state: 'failed', code: 'task_metadata_fetch_failed' });

    // Another row that merely names the task without the matching outcome link is never restored.
    await query(`UPDATE classification_history SET status = 'failed', metadata = jsonb_build_object('retry_task_outcome',
      jsonb_build_object('task_id', $2::text, 'state', 'failed'), 'classification_details', jsonb_build_object(
        'outcome_link', jsonb_build_object('type', 'retried', 'replacement_task_id', 999))) WHERE id = $1`, [fence, taskId]);
    const fenced = await history(fence);
    expect(await mutations.retryTask(taskId)).toEqual({ success: true });
    const restored = await history(id);
    expect(restored).toMatchObject({ status: 'reclassified', pending_reason: null });
    expect(restored.metadata).toEqual(handedOff.metadata);
    expect(await history(fence)).toEqual(fenced);

    const token = await claim(taskId);
    const replacement = await insertRecord({ tmdb: restored.tmdb_id });
    expect(await ack.complete(taskId, { success: true, classification_id: replacement }, token)).toBe(true);
    expect(link(await history(id)).replacement_classification_id ?? null).toBeNull();
    expect(await check().run()).toMatchObject({ linked: 1 });
    expectLinked(await history(id), { taskId, replacementId: replacement, evidence: 'task_result', resolvedBy: 'scheduled_check' });
  });

  test('retry all failed also restores a source reopened for a task without the typed link', async () => {
    const id = await seedSource();
    const taskId = await sqlHandoff(id, { status: 'failed', errorMessage: 'task_processing_failed' });
    const handedOff = await history(id);
    expect(await check().run()).toMatchObject({ reopened: 1 });
    expect(await mutations.retryAllFailedTasks()).toEqual({ success: true, count: 1 });
    expect((await task(taskId)).status).toBe('pending');
    expect((await history(id)).metadata).toEqual(handedOff.metadata);
  });

  test('defers busy rows and settles them on the next run', async () => {
    const taskBusy = await seedSource();
    const rowBusy = await seedSource();
    const taskBusyTask = await sqlHandoff(taskBusy, { status: 'completed', result: { success: true } });
    const rowBusyTask = await sqlHandoff(rowBusy, { status: 'completed', result: { success: true } });
    const before = (await query('SELECT * FROM classification_history ORDER BY id')).rows;
    await withLockedRow('SELECT id FROM task_queue WHERE id = $1 FOR UPDATE', [taskBusyTask], () =>
      withLockedRow('SELECT id FROM classification_history WHERE id = $1 FOR UPDATE', [rowBusy], async () => {
        expect(await check().run()).toEqual({ outcomeId: 'completed', selected: 2, linked: 0, noRecord: 0, notLinked: 0,
          reopened: 0, deferred: 2 });
      }));
    expect((await query('SELECT * FROM classification_history ORDER BY id')).rows).toEqual(before);
    expect((await readRetryResultCheckProgress(db)).deferred).toBe(2);
    expect(await check().run()).toMatchObject({ selected: 2, notLinked: 2, deferred: 0 });
    expectNotLinked(await history(taskBusy), { taskId: taskBusyTask, taskState: 'completed' });
    expectNotLinked(await history(rowBusy), { taskId: rowBusyTask, taskState: 'completed' });
  });

  test('respects its bounds and continues on the next run', async () => {
    for (let index = 0; index < 3; index += 1) await sqlHandoff(await seedSource(), { taskId: 4200000 + index });
    expect(await check({ batchSize: 2, maxBatches: 1, budgetMs: 30_000 }).run())
      .toMatchObject({ outcomeId: 'more_remaining', selected: 2, notLinked: 2 });
    expect(await check({ batchSize: 2, maxBatches: 1, budgetMs: 30_000 }).run())
      .toMatchObject({ outcomeId: 'completed', selected: 1, notLinked: 1 });
    expect(await check({ batchSize: 1, maxBatches: 20, budgetMs: 0 }).run()).toMatchObject({ outcomeId: 'no_candidates' });
  });

  test('skips superseded rows and corrupt anchors', async () => {
    const superseded = await seedSource();
    await sqlHandoff(superseded, { taskId: 4300001 });
    await query("UPDATE classification_history SET clarification_status = 'superseded' WHERE id = $1", [superseded]);
    await sqlHandoff(await seedSource(), { taskId: 4300002, anchor: '0123' });
    await sqlHandoff(await seedSource(), { taskId: 4300003, anchor: 1.5 });
    await sqlHandoff(await seedSource(), { taskType: 'metadata_enrichment', status: 'completed' });
    const typedElsewhere = await seedSource();
    const elsewhereTask = await sqlHandoff(typedElsewhere, { status: 'completed', result: { success: true } });
    await query('UPDATE task_queue SET source_classification_id = $2 WHERE id = $1', [elsewhereTask, superseded]);
    const before = (await query('SELECT * FROM classification_history ORDER BY id')).rows;
    expect(await check().run()).toMatchObject({ outcomeId: 'no_candidates', selected: 0 });
    expect((await query('SELECT * FROM classification_history ORDER BY id')).rows).toEqual(before);
  });

  test('a failing check saves failed and never fails maintenance', async () => {
    const failing = new ClassificationRetryResultCheck({ db: { withTransaction: () => Promise.reject(new Error('down')) },
      logger: createMockLogger(), recordProgress: summary => recordRetryResultCheckProgress(db, summary) });
    expect(await failing.run()).toMatchObject({ outcomeId: 'failed' });
    expect(await readRetryResultCheckProgress(db)).toMatchObject({ outcome_id: 'failed', selected: 0 });

    const { rows: [{ id: staleTask }] } = await query(`INSERT INTO task_queue (task_type, payload, status, created_at)
      VALUES ('classification', '{}', 'completed', NOW() - INTERVAL '30 days') RETURNING id`);
    const maintenance = new QueueMaintenanceService({ db, logger: createMockLogger(), taskQueueMaintenanceLockKey: 2012,
      retryResultCheck: { run: jest.fn().mockRejectedValue(new Error('check exploded')) },
      inspectQueueVacuum: jest.fn().mockResolvedValue({ status: 'autovacuum_enabled' }) });
    await maintenance.runScheduledTaskQueueCleanup();
    expect(maintenance.retryResultCheck.run).toHaveBeenCalledTimes(1);
    expect(await task(staleTask)).toBeUndefined();
  });

  test('scheduled maintenance runs the check before the retention purge removes the evidence', async () => {
    const id = await seedSource();
    const replacement = await insertRecord({ tmdb: (await history(id)).tmdb_id });
    const taskId = await sqlHandoff(id, { status: 'completed', result: { success: true, classification_id: replacement } });
    await query("UPDATE task_queue SET created_at = created_at - INTERVAL '30 days'");
    await query("UPDATE classification_history SET created_at = created_at - INTERVAL '30 days' WHERE id = $1", [id]);
    const maintenance = new QueueMaintenanceService({ db, logger: createMockLogger(), taskQueueMaintenanceLockKey: 2013,
      inspectQueueVacuum: jest.fn().mockResolvedValue({ status: 'autovacuum_enabled' }) });
    await maintenance.runScheduledTaskQueueCleanup();
    expect(await task(taskId)).toBeUndefined();
    expectLinked(await history(id), { taskId, replacementId: replacement, evidence: 'task_result', resolvedBy: 'scheduled_check' });
    expect(await readRetryResultCheckProgress(db)).toMatchObject({ outcome_id: 'completed', linked: 1 });
  });

  test('revive waits for the check and restores the row it reopened', async () => {
    const id = await seedSource();
    const taskId = await handoff(id);
    const handedOff = await history(id);
    await query("UPDATE task_queue SET status = 'failed', error_message = 'task_processing_failed' WHERE id = $1", [taskId]);
    const client = await getPool().connect();
    let revive;
    try {
      await client.query('BEGIN');
      expect((await client.query(RETRY_RESULT_CHECK_CANDIDATES_SQL, ['0', 100])).rows).toHaveLength(1);
      expect((await client.query(RETRY_RESULT_CHECK_LOCK_SQL, [[String(taskId)]])).rows).toHaveLength(1);
      revive = mutations.retryTask(taskId);
      for (let waited = 0; waited < 50; waited += 1) {
        const { rows: [{ waiting }] } = await query(`SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND query LIKE 'SELECT id FROM task_queue WHERE id = $1%'`);
        if (waiting > 0) break;
        await delay(50);
      }
      const settled = await client.query(RETRY_RESULT_CHECK_SETTLE_SQL, [[String(taskId)], [], [String(id)]]);
      expect(settled.rows).toEqual([{ outcome: 'reopened', count: 1 }]);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    expect(await revive).toEqual({ success: true });
    expect((await task(taskId)).status).toBe('pending');
    const restored = await history(id);
    expect(restored).toMatchObject({ status: 'reclassified', pending_reason: null });
    expect(restored.metadata).toEqual(handedOff.metadata);
  });
});

describe('index use', () => {
  const plan = async (sql, params) => {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL enable_seqscan = off');
      const { rows } = await client.query(`EXPLAIN (FORMAT JSON) ${sql}`, params);
      return JSON.stringify(rows[0]['QUERY PLAN']);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  };
  beforeEach(async () => {
    for (let index = 0; index < 5; index += 1) await sqlHandoff(await seedSource(), { taskId: 4400000 + index });
    await query('ANALYZE classification_history');
  });

  test('reviving a task without the typed link restores its source through the ended-task index', async () => {
    expect(await plan(RETRY_TASK_SQL, [1])).toContain('idx_classification_history_ended_retry_task');
  });

  test('the daily check finds open hand-offs through the partial index', async () => {
    expect(await plan(RETRY_RESULT_CHECK_CANDIDATES_SQL, ['0', 100])).toContain('idx_classification_history_retry_handoff_task');
  });

  test.each([
    ['dismiss', DISMISS_FAILED_TASK_SQL, [1]],
    ['clear failed', CLEAR_FAILED_TASKS_SQL, []],
    ['clear completed', CLEAR_COMPLETED_TASKS_SQL, []],
    ['retention purge', DELETE_STALE_ROWS_SQL, ['completed', 7, 5000]],
    ['row-cap trim', TRIM_COUNT_CAP_SQL, ['completed', 5000]],
  ])('%s finds sources by the outcome link through the partial index', async (_name, sql, params) => {
    expect(await plan(sql, params)).toContain('idx_classification_history_retry_handoff_task');
  });
});

describe('exact bigints', () => {
  test('ids above 2^53 stay exact end to end', async () => {
    const { rows: [sequence] } = await query(`SELECT last_value::text AS last_value, is_called
      FROM task_queue_id_seq`);
    const sourceId = '9007199254740993';
    try {
      await seedSource({ id: sourceId, tmdb: 79001 });
      await query("SELECT setval('task_queue_id_seq', 9007199254740996, true)");
      const taskId = await handoff(sourceId);
      expect(taskId).toBe('9007199254740997');
      expect(link(await history(sourceId)).replacement_task_id).toBe('9007199254740997');
      const token = await claim(taskId);
      const replacement = await insertRecord({ tmdb: 79001, id: '9007199254740995' });
      expect(replacement).toBe('9007199254740995');
      expect(await ack.complete(taskId, { success: true, classification_id: replacement }, token)).toBe(true);
      const row = await history(sourceId);
      expectLinked(row, { taskId, replacementId: '9007199254740995', evidence: 'task_result' });
      expect(note(row).task_id).toBe('9007199254740997');

      const goneSource = await seedSource({ tmdb: 79002 });
      await sqlHandoff(goneSource, { taskId: '9007199254740999', anchor: 'string' });
      const goneReplacement = await insertRecord({ tmdb: 79002, id: '9007199254741001' });
      await receipt('9007199254740999', goneReplacement, new Date(Date.now() - 3600_000).toISOString());
      expect(await check().run()).toMatchObject({ linked: 1 });
      expectLinked(await history(goneSource), { taskId: '9007199254740999', replacementId: '9007199254741001',
        evidence: 'intake_receipt', taskState: 'removed', resolvedBy: 'scheduled_check' });
    } finally {
      await query("SELECT setval('task_queue_id_seq', $1::bigint, $2)", [sequence.last_value, sequence.is_called]);
    }
  });
});
