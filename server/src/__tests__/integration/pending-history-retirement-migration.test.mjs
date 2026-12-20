/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Upgrade proof for the startup migration that repairs History rows left in the retired
// 'pending' status. Each test restores the legacy schema in this suite's own database.
import { jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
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
const { AutomaticClassificationRecoveryRepository } =
  await import('../../services/automaticClassificationRecoveryRepository.mjs');
const { getRetryRecovery, getClassificationRetryEligibility } =
  await import('../../services/classificationRetryEligibility.mjs');
const { projectHistoryStatusSummary } = await import('../../services/historyStatusSummary.mjs');
const { canonicalHistoryCte } = await import('../../routes/classificationRouteHistory.mjs');

const migrationUrl = name => new URL(`../../../../database/migrations/${name}`, import.meta.url);
const migration = readFileSync(migrationUrl('20261219_150000_retire_pending_history_status.sql'), 'utf8');
const legacyCanonicalIndex = readFileSync(migrationUrl('20260809_010000_add_canonical_history_outcome_index.sql'), 'utf8');
const query = (sql, params) => getPool().query(sql, params);

const LEGACY_REASON = 'Re-queued after stale awaiting_decision (>7 days)';
const SUPERSEDED_REASON = 'Superseded by a newer decision for the same media item';
const UNKNOWN_REASON = 'This record was left waiting by an earlier version and never saved a result.';
const STOPPED_REASON = 'The classification task for this item stopped before it saved a result.';
const CANCELLED_REASON = 'The classification task for this item was cancelled before it saved a result.';
const REMAINING_STATUSES = ['completed', 'failed', 'corrected', 'awaiting_decision', 'pending_retry',
  'verified', 'reclassified', 'routed'];

let logger, retryService, ack, mutations, libraryId;

async function restoreLegacySchema() {
  await query(`ALTER TABLE classification_history DROP CONSTRAINT classification_history_status_check;
    ALTER TABLE classification_history ADD CONSTRAINT classification_history_status_check CHECK (status IN (
      'completed', 'failed', 'corrected', 'awaiting_decision', 'pending', 'pending_retry', 'verified',
      'reclassified', 'routed'));
    CREATE INDEX IF NOT EXISTS idx_classification_history_pending ON classification_history (status)
      WHERE status = 'pending';
    DROP INDEX IF EXISTS idx_classification_history_canonical_outcome;`);
  await query(legacyCanonicalIndex);
}

// Same shape as the startup runner: one transaction around the whole file.
async function runMigration() {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query(migration);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

beforeEach(async () => {
  await query(`TRUNCATE TABLE app_notifications, enrichment_retry_queue, task_queue, media_requests, webhook_log
    RESTART IDENTITY CASCADE`);
  await clearClassificationHistoryFixtures(getPool());
  await restoreLegacySchema();
  logger = createMockLogger();
  retryService = new ClassificationRetryService({ db, logger });
  ack = new QueueTaskAcknowledgementService({ db, logger, receiptService: { recordTerminal: jest.fn() } });
  mutations = new QueueMutationService({ db, logger });
  libraryId ??= (await query(`INSERT INTO libraries (name, external_id, media_type)
    VALUES ('Repair fixture movies', 'repair-fixture-movies', 'movie') RETURNING id`)).rows[0].id;
});

let nextTmdb = 81000;
/** created: days before now, or null for a NULL created_at. */
async function seed({ status = 'pending', tmdb = nextTmdb++, type = 'movie', key = 'auto', created = 9,
  metadata = {}, reason = LEGACY_REASON, method = 'ai_analysis', title, extra = {} } = {}) {
  const identity = key === 'auto' ? (tmdb > 0 ? `tmdb:${type}:${tmdb}` : null) : key;
  const columns = { title: title ?? `Repair fixture ${tmdb ?? randomUUID()}`, media_type: type, tmdb_id: tmdb,
    method, status, metadata: metadata === null ? null : JSON.stringify(metadata),
    pending_identity_key: identity, pending_reason: reason,
    library_id: ['completed', 'routed', 'verified', 'corrected'].includes(status) ? libraryId : null,
    error_message: 'kept error', retry_count: 1, max_retries: 3, ...extra };
  const names = Object.keys(columns);
  const values = names.map((name, index) => name === 'metadata' ? `$${index + 1}::jsonb` : `$${index + 1}`);
  const createdSql = created === null ? 'NULL' : `NOW() - (${Number(created)} * INTERVAL '1 day')`;
  const { rows: [row] } = await query(`INSERT INTO classification_history (${names.join(', ')}, created_at)
    VALUES (${values.join(', ')}, ${createdSql}) RETURNING id`, names.map(name => columns[name]));
  return row.id;
}
async function seedTask({ status, sourceId, tmdb = 1, type = 'classification', errorMessage = null, extra = {} }) {
  const processing = status === 'processing';
  const { rows: [row] } = await query(`INSERT INTO task_queue (task_type, payload, status, error_message, attempts,
      max_attempts, source, source_classification_id, claim_token, started_at, visible_at, completed_at, current_stage)
    VALUES ($1, $2::jsonb, $3, $4, $5, 5, 'stale_cleanup', $6, $7, $8, $9, $10, $11) RETURNING id`,
  [type, JSON.stringify({ tmdb_id: tmdb, media_type: 'movie', title: 'Repair fixture task', ...extra }), status,
    errorMessage, status === 'failed' ? 1 : 0, sourceId, processing ? randomUUID() : null,
    processing ? new Date() : null, processing ? new Date(Date.now() + 300000) : null,
    ['failed', 'completed', 'cancelled'].includes(status) ? new Date() : null,
    status === 'failed' ? 'metadata_fetch' : null]);
  return row.id;
}
const receipt = taskId => ({ stale_cleanup: { queue_task_id: String(taskId), admitted_at: '2026-01-01T00:00:00Z' } });
async function linkTask(historyId, taskId) {
  await query(`UPDATE classification_history SET pending_reason = $2,
    metadata = COALESCE(metadata, '{}'::jsonb) || $3::jsonb WHERE id = $1`,
  [historyId, `Re-queued after stale awaiting_decision; task ${taskId}`, JSON.stringify(receipt(taskId))]);
}
const row = async id => (await query('SELECT * FROM classification_history WHERE id = $1', [id])).rows[0];
const task = async id => (await query('SELECT * FROM task_queue WHERE id = $1', [id])).rows[0];
async function snapshot() {
  return {
    history: (await query('SELECT * FROM classification_history ORDER BY id')).rows,
    notifications: (await query('SELECT * FROM app_notifications ORDER BY id')).rows,
    tasks: (await query('SELECT * FROM task_queue ORDER BY id')).rows,
  };
}
async function schemaState() {
  const { rows: [state] } = await query(`SELECT
      (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'public.classification_history'::regclass
        AND conname = 'classification_history_status_check') AS check_def,
      (SELECT indexdef FROM pg_indexes WHERE schemaname = 'public'
        AND indexname = 'idx_classification_history_canonical_outcome') AS canonical_def,
      (SELECT relfilenode FROM pg_class WHERE oid = 'public.idx_classification_history_canonical_outcome'::regclass)
        AS canonical_node,
      to_regclass('public.idx_classification_history_pending') IS NOT NULL AS has_pending_index`);
  return state;
}
const repairNote = (rule, extra = {}) => ({ version: 'classification.pending_status_repair.v1', rule,
  repaired_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/), previous_pending_reason: LEGACY_REASON,
  successor_classification_id: null, task_id: null, task_status: null, ...extra });
const legacyMarker = { queue_task_id: null, admitted_at: null, source: 'legacy_pending_reason' };
function expectSuperseded(repaired, successorId, previousReason = LEGACY_REASON) {
  expect(repaired).toMatchObject({ status: 'reclassified', clarification_status: 'superseded', policy_question: null,
    pending_reason: SUPERSEDED_REASON, error_message: 'kept error', retry_count: 1, max_retries: 3 });
  expect(repaired.metadata.pending_decision_lifecycle).toEqual({ version: 'classification.pending_decision_identity.v1',
    state: 'superseded', superseded_by_classification_id: successorId, superseded_at: expect.any(String) });
  expect(repaired.metadata.pending_status_repair).toMatchObject({ rule: 'superseded',
    successor_classification_id: successorId, previous_pending_reason: previousReason });
  expect(projectHistoryStatusSummary(repaired)).toMatchObject({ state_id: 'replaced',
    replacement_classification_id: successorId });
}
async function claim(taskId) {
  const token = randomUUID();
  await query(`UPDATE task_queue SET status = 'processing', claim_token = $2, started_at = NOW(),
    visible_at = NOW() + INTERVAL '5 minutes' WHERE id = $1`, [taskId, token]);
  return token;
}

describe('repair rules', () => {
  test('legacy chain of five waiting rows is superseded row by row', async () => {
    const tmdb = 82001;
    const waiting = [];
    for (const created of [48, 40, 32, 24, 16]) {
      waiting.push(await seed({ tmdb, type: 'tv', created, key: null, metadata: { kept: created } }));
    }
    const later = [];
    for (const [status, created] of [['reclassified', 10], ['reclassified', 8], ['routed', 6], ['completed', 4]]) {
      later.push(await seed({ tmdb, type: 'tv', status, created, reason: null, key: null }));
    }
    const laterBefore = await Promise.all(later.map(row));
    await runMigration();
    const successors = [...waiting.slice(1), later[0]];
    for (const [index, id] of waiting.entries()) {
      const repaired = await row(id);
      expectSuperseded(repaired, successors[index]);
      expect(repaired.metadata).toMatchObject({ kept: [48, 40, 32, 24, 16][index], stale_cleanup: legacyMarker });
      expect(repaired.metadata.pending_status_repair).toEqual(repairNote('superseded',
        { successor_classification_id: successors[index] }));
      expect(getRetryRecovery(repaired)).toBeNull();
    }
    expect(await Promise.all(later.map(row))).toEqual(laterBefore);
  });

  test('current-format row with a purged task and newer rows is superseded', async () => {
    const id = await seed({ created: 20 });
    await linkTask(id, 4242);
    const newer = await seed({ tmdb: (await row(id)).tmdb_id, status: 'reclassified', created: 10, reason: null });
    await seed({ tmdb: (await row(id)).tmdb_id, status: 'routed', created: 5, reason: null });
    await runMigration();
    const repaired = await row(id);
    expectSuperseded(repaired, newer, 'Re-queued after stale awaiting_decision; task 4242');
    expect(repaired.metadata.stale_cleanup).toEqual(receipt(4242).stale_cleanup);
    expect(repaired.metadata.pending_status_repair).toMatchObject({ task_id: null, task_status: 'unavailable' });
  });

  test('current-format row whose task failed with metadata_not_found reopens as an ended task, and revival restores it', async () => {
    const tmdb = 82101;
    const id = await seed({ tmdb, created: 12, metadata: { kept: true,
      classification_details: { outcome_link: { type: 'routed', recorded_at: '2025-01-01T00:00:00Z', note: 'kept' } } } });
    const taskId = await seedTask({ status: 'failed', sourceId: id, tmdb, errorMessage: 'task_metadata_not_found' });
    await linkTask(id, taskId);
    await runMigration();
    const repaired = await row(id);
    expect(repaired).toMatchObject({ status: 'failed', pending_reason: STOPPED_REASON, clarification_status: null,
      method: 'ai_analysis', error_message: 'kept error', retry_count: 1 });
    expect(repaired.metadata.retry_task_outcome).toEqual({ version: 'classification.retry_task_outcome.v1',
      task_id: String(taskId), state: 'failed', code: 'task_metadata_not_found', ended_at: expect.any(String) });
    expect(repaired.metadata.classification_details.outcome_link).toEqual({ type: 'retried',
      source: 'stale_decision_rerun', actor: 'scheduler', purged_learning: false, replacement_task_id: String(taskId),
      correlation_id: null, route: 'scheduler:stale-awaiting-cleanup', recorded_at: '2025-01-01T00:00:00Z',
      updated_at: expect.any(String), note: 'kept' });
    expect(repaired.metadata.pending_status_repair).toMatchObject({ rule: 'task_ended', task_id: String(taskId),
      task_status: 'failed' });
    expect(getRetryRecovery(repaired)).toEqual({ eligible: true, reasonCode: 'retry_task_ended' });
    expect(projectHistoryStatusSummary(repaired)).toMatchObject({ state_id: 'failed', retry_task_id: taskId });

    const repository = createQueueMetadataRecoveryRepository(db);
    expect(await repository.claim()).toBeNull();
    await query("UPDATE queue_metadata_recovery SET next_probe_at = clock_timestamp() - interval '1 second' WHERE task_id = $1",
      [taskId]);
    const claimed = await repository.claim();
    expect(claimed).toMatchObject({ id: taskId });
    expect(await repository.finish(claimed, 'available', async () => true)).toBe(true);
    expect(await task(taskId)).toMatchObject({ status: 'pending', error_message: null });
    const restored = await row(id);
    expect(restored).toMatchObject({ status: 'reclassified', pending_reason: null });
    expect(restored.metadata).not.toHaveProperty('retry_task_outcome');
    expect(projectHistoryStatusSummary(restored)).toMatchObject({ state_id: 'rerun_requested', retry_task_id: taskId });
  });

  test('cancelled linked task reopens with task_cancelled', async () => {
    const id = await seed();
    const taskId = await seedTask({ status: 'cancelled', sourceId: id });
    await linkTask(id, taskId);
    await runMigration();
    const repaired = await row(id);
    expect(repaired).toMatchObject({ status: 'failed', pending_reason: CANCELLED_REASON });
    expect(repaired.metadata.retry_task_outcome).toMatchObject({ state: 'cancelled', code: 'task_cancelled',
      task_id: String(taskId) });
    expect(getRetryRecovery(repaired)).toEqual({ eligible: true, reasonCode: 'retry_task_ended' });
  });

  test('a failed task with free-text error keeps only the generic code', async () => {
    const id = await seed();
    const taskId = await seedTask({ status: 'failed', sourceId: id, errorMessage: 'connect ECONNREFUSED 10.0.0.1' });
    await linkTask(id, taskId);
    await runMigration();
    expect((await row(id)).metadata.retry_task_outcome.code).toBe('task_processing_failed');
  });

  test('live linked tasks become a retried hand-off and later end visibly', async () => {
    const processingSource = await seed();
    const pendingSource = await seed();
    const processingTask = await seedTask({ status: 'pending', sourceId: processingSource });
    const pendingTask = await seedTask({ status: 'pending', sourceId: pendingSource });
    const token = await claim(processingTask);
    await linkTask(processingSource, processingTask);
    await linkTask(pendingSource, pendingTask);
    await runMigration();
    for (const [id, taskId] of [[processingSource, processingTask], [pendingSource, pendingTask]]) {
      const repaired = await row(id);
      expect(repaired).toMatchObject({ status: 'reclassified', pending_reason: null, clarification_status: null });
      expect(repaired.metadata.classification_details.outcome_link).toMatchObject({ type: 'retried',
        source: 'stale_decision_rerun', replacement_task_id: String(taskId), route: 'scheduler:stale-awaiting-cleanup' });
      expect(repaired.metadata).not.toHaveProperty('retry_task_outcome');
      expect(repaired.metadata.pending_status_repair).toMatchObject({ rule: 'task_live', task_id: String(taskId) });
      expect(projectHistoryStatusSummary(repaired)).toMatchObject({ state_id: 'rerun_requested', retry_task_id: taskId });
    }
    expect((await row(processingSource)).metadata.pending_status_repair.task_status).toBe('processing');
    expect((await row(pendingSource)).metadata.pending_status_repair.task_status).toBe('pending');

    expect(await ack.fail(processingTask, 'task_metadata_not_found', token)).toBe(true);
    const reopened = await row(processingSource);
    expect(reopened).toMatchObject({ status: 'failed', pending_reason: STOPPED_REASON });
    expect(getRetryRecovery(reopened)).toEqual({ eligible: true, reasonCode: 'retry_task_ended' });
    expect(await mutations.cancelTask(pendingTask)).toEqual({ success: true });
    expect(await row(pendingSource)).toMatchObject({ status: 'failed', pending_reason: CANCELLED_REASON });
  });

  test('a row repaired for a live task is linked when that task completes', async () => {
    const tmdb = 82901;
    const id = await seed({ tmdb });
    const taskId = await seedTask({ status: 'pending', sourceId: id });
    const token = await claim(taskId);
    await linkTask(id, taskId);
    await runMigration();
    const repaired = await row(id);
    expect(repaired.metadata.classification_details.outcome_link.replacement_task_id).toBe(String(taskId));
    expect(repaired.metadata.pending_status_repair).toMatchObject({ rule: 'task_live', task_id: String(taskId) });

    const replacement = await seed({ status: 'routed', tmdb, reason: null, created: 0 });
    expect(await ack.complete(taskId, { success: true, classification_id: replacement }, token)).toBe(true);
    const linked = await row(id);
    expect(linked).toMatchObject({ status: 'reclassified', pending_reason: null });
    expect(linked.metadata.classification_details.outcome_link).toMatchObject({
      replacement_task_id: String(taskId), replacement_classification_id: replacement,
    });
    expect(linked.metadata.retry_task_resolution).toMatchObject({ task_id: String(taskId), outcome: 'linked',
      evidence: 'task_result', resolved_by: 'task_completion', replacement_classification_id: replacement });
    expect(linked.metadata.pending_status_repair).toEqual(repaired.metadata.pending_status_repair);
    expect(projectHistoryStatusSummary(linked)).toMatchObject({ state_id: 'replaced',
      replacement_classification_id: replacement });
  });

  test('completed linked task without a newer row needs an operator', async () => {
    const id = await seed();
    const taskId = await seedTask({ status: 'completed', sourceId: id });
    await linkTask(id, taskId);
    await runMigration();
    const repaired = await row(id);
    expect(repaired).toMatchObject({ status: 'failed', pending_reason: UNKNOWN_REASON });
    expect(repaired.metadata.pending_status_repair).toMatchObject({ rule: 'outcome_unknown', task_id: String(taskId),
      task_status: 'completed' });
    expect(repaired.metadata.classification_details).toBeUndefined();
    expect(getRetryRecovery(repaired)).toEqual({ eligible: true, reasonCode: 'legacy_pending_unresolved' });
  });

  test('mismatched or malformed links never bind a task', async () => {
    const other = await seed({ status: 'failed', reason: null });
    const cases = [];
    for (const queueTaskId of ['abc', '0', '01', '99999999999999999999', '9223372036854775808', 1.5, null]) {
      const id = await seed({ metadata: { stale_cleanup: { queue_task_id: queueTaskId } } });
      cases.push([id, null]);
    }
    const otherSourceTask = await seedTask({ status: 'pending', sourceId: other });
    const mismatched = await seed({ metadata: receipt(otherSourceTask) });
    cases.push([mismatched, 'unavailable']);
    const enrichment = await seed();
    const enrichmentTask = await seedTask({ status: 'pending', sourceId: enrichment, type: 'metadata_enrichment' });
    await linkTask(enrichment, enrichmentTask);
    cases.push([enrichment, 'unavailable']);
    const unlinked = await seed();
    const unlinkedTask = await seedTask({ status: 'pending', sourceId: null });
    await linkTask(unlinked, unlinkedTask);
    cases.push([unlinked, 'unavailable']);
    const tasksBefore = (await snapshot()).tasks;
    await runMigration();
    for (const [id, taskStatus] of cases) {
      const repaired = await row(id);
      expect(repaired.status).toBe('failed');
      expect(repaired.metadata.pending_status_repair).toMatchObject({ rule: 'outcome_unknown', task_id: null,
        task_status: taskStatus });
      expect(repaired.metadata.classification_details).toBeUndefined();
    }
    expect((await snapshot()).tasks).toEqual(tasksBefore);
  });

  test('legacy row with no newer row and no task needs an operator, then follows the retry lifecycle', async () => {
    const id = await seed({ tmdb: 13431, created: 30 });
    await runMigration();
    const repaired = await row(id);
    expect(repaired).toMatchObject({ status: 'failed', pending_reason: UNKNOWN_REASON, method: 'ai_analysis',
      error_message: 'kept error' });
    expect(repaired.metadata).toEqual({ stale_cleanup: legacyMarker, pending_status_repair: repairNote('outcome_unknown') });
    expect(getRetryRecovery(repaired)).toEqual({ eligible: true, reasonCode: 'legacy_pending_unresolved' });
    expect(getClassificationRetryEligibility(repaired, 'provider_recovery').eligible).toBe(false);
    expect(projectHistoryStatusSummary(repaired)).toMatchObject({ state_id: 'failed', retry_task_id: null });

    for (const taskSource of ['provider_recovery', 'retry_queue', 'stale_decision_rerun']) {
      const refused = await retryService.retrySingle({ classificationId: id, actor: 'scheduler', taskSource,
        retryEligibilityCheck: async () => ({ eligible: true }) });
      expect(refused).toMatchObject({ queued: false, skipped: true });
    }
    const retried = await retryService.retrySingle({ classificationId: id, actor: 'admin', taskSource: 'manual_retry' });
    expect(retried).toMatchObject({ queued: true });
    const handedOff = await row(id);
    expect(handedOff).toMatchObject({ status: 'reclassified', pending_reason: null });
    expect(getRetryRecovery(handedOff)).toBeNull();
    expect(await ack.fail(retried.taskId, 'task_metadata_not_found', await claim(retried.taskId))).toBe(true);
    const reopened = await row(id);
    expect(reopened.status).toBe('failed');
    expect(getRetryRecovery(reopened)).toEqual({ eligible: true, reasonCode: 'retry_task_ended' });
  });

  test('an exhausted-looking legacy row is never selected for automatic recovery', async () => {
    const exhausted = { method: 'queued_for_retry', extra: { retry_count: 3, max_retries: 3, retry_after: null,
      retry_failure_code: 'ai_timeout', retry_exhausted_at: new Date(Date.now() - 86400000), retry_recovery_attempts: 0 } };
    const legacy = await seed(exhausted);
    const control = await seed({ ...exhausted, status: 'failed', reason: null });
    await runMigration();
    const due = await new AutomaticClassificationRecoveryRepository({ database: getPool() }).findDue();
    expect(due.map(item => item.id)).toEqual([control]);
    const repaired = await row(legacy);
    expect(getRetryRecovery(repaired)).toEqual({ eligible: true, reasonCode: 'legacy_pending_unresolved' });
    expect(getClassificationRetryEligibility(repaired, 'provider_recovery').eligible).toBe(false);
    expect(getClassificationRetryEligibility(await row(control), 'provider_recovery').eligible).toBe(true);
  });
});

describe('shapes and identity', () => {
  test('odd metadata is preserved', async () => {
    // SQL NULL, JSON null, array, string and number.
    const cases = [[null, {}], [{}, {}], [[1, 'two'], { legacy_metadata: [1, 'two'] }],
      ['text', { legacy_metadata: 'text' }], [7, { legacy_metadata: 7 }]];
    const ids = [];
    for (const [metadata] of cases) ids.push(await seed({ metadata }));
    await query("UPDATE classification_history SET metadata = 'null'::jsonb WHERE id = $1", [ids[1]]);
    expect((await row(ids[0])).metadata).toBeNull();
    expect((await query('SELECT jsonb_typeof(metadata) AS kind FROM classification_history WHERE id = ANY($1::bigint[]) ORDER BY id',
      [ids])).rows.map(item => item.kind)).toEqual([null, 'null', 'array', 'string', 'number']);
    await runMigration();
    for (const [index, [, expected]] of cases.entries()) {
      const repaired = await row(ids[index]);
      expect(repaired.metadata).toEqual({ ...expected, stale_cleanup: legacyMarker,
        pending_status_repair: repairNote('outcome_unknown') });
    }
  });

  test('identity edge cases', async () => {
    const byTmdb = await seed({ tmdb: 82201, key: null, created: 10 });
    const byTmdbNext = await seed({ tmdb: 82201, key: null, status: 'completed', reason: null, created: 5 });
    const byKey = await seed({ tmdb: null, key: 'media_server_item:movie:srv:1', created: 10 });
    const byKeyNext = await seed({ tmdb: null, key: 'media_server_item:movie:srv:1', status: 'failed', reason: null, created: 5 });
    const zeroKey = await seed({ tmdb: 0, key: 'media_server_item:movie:srv:2', created: 10 });
    const zeroKeyNext = await seed({ tmdb: 0, key: 'media_server_item:movie:srv:2', status: 'reclassified', reason: null, created: 5 });
    const noIdentity = await seed({ tmdb: null, key: null, title: 'Same title', created: 10 });
    await seed({ tmdb: null, key: null, title: 'Same title', status: 'completed', reason: null, created: 5 });
    const otherType = await seed({ tmdb: 82202, type: 'movie', created: 10 });
    await seed({ tmdb: 82202, type: 'tv', status: 'completed', reason: null, created: 5 });
    const tmdbIgnoresKey = await seed({ tmdb: 82203, key: 'media_server_item:movie:srv:3', created: 10 });
    await seed({ tmdb: 82204, key: 'media_server_item:movie:srv:3', status: 'completed', reason: null, created: 5 });
    await runMigration();
    for (const [id, successor] of [[byTmdb, byTmdbNext], [byKey, byKeyNext], [zeroKey, zeroKeyNext]]) {
      expectSuperseded(await row(id), successor);
    }
    for (const id of [noIdentity, otherType, tmdbIgnoresKey]) {
      expect((await row(id)).metadata.pending_status_repair.rule).toBe('outcome_unknown');
    }
  });

  test('NULL created_at falls back to ID order and equal created_at breaks ties by ID', async () => {
    const tmdb = 82301;
    const olderId = await seed({ tmdb, status: 'completed', reason: null, created: -5 });
    const nullCreated = await seed({ tmdb, created: null });
    const newerId = await seed({ tmdb, status: 'routed', reason: null, created: 30 });
    await runMigration();
    expectSuperseded(await row(nullCreated), newerId);
    expect((await row(olderId)).status).toBe('completed');

    await restoreLegacySchema();
    const tie = 82302;
    const before = await seed({ tmdb: tie, status: 'completed', reason: null, created: 3 });
    const first = await seed({ tmdb: tie, created: 3 });
    const second = await seed({ tmdb: tie, created: 3 });
    await query(`UPDATE classification_history SET created_at = (SELECT created_at FROM classification_history WHERE id = $1)
      WHERE id = ANY($2::bigint[])`, [before, [first, second]]);
    await runMigration();
    expectSuperseded(await row(first), second);
    expect((await row(second)).metadata.pending_status_repair.rule).toBe('outcome_unknown');
  });

  test('a row of unknown origin gets no once-per-item marker', async () => {
    const id = await seed({ reason: 'low_confidence', metadata: { kept: 1 } });
    await runMigration();
    const repaired = await row(id);
    expect(repaired.metadata).toEqual({ kept: 1, pending_status_repair: repairNote('outcome_unknown',
      { previous_pending_reason: 'low_confidence' }) });
    expect(repaired.metadata).not.toHaveProperty('stale_cleanup');
  });

  test('once-per-item markers survive the repair', async () => {
    const legacy = await seed({ tmdb: 82401 });
    const withReceipt = await seed({ tmdb: 82402, metadata: receipt(77) });
    const odd = await seed({ tmdb: 82403, metadata: ['x'] });
    const unknownOrigin = await seed({ tmdb: 82404, reason: 'low_confidence' });
    expect([legacy, withReceipt, odd, unknownOrigin]).toHaveLength(4);
    await runMigration();
    const fresh = {};
    for (const tmdb of [82401, 82402, 82403, 82404]) {
      fresh[tmdb] = await seed({ tmdb, status: 'awaiting_decision', reason: null, created: 8, metadata: {} });
    }
    const candidates = await createStaleClassificationHandoffRepository(db).findCandidates();
    expect(candidates).toEqual([fresh[82404]]);
  });

  test('notifications for repaired rows are marked read, never deleted', async () => {
    const repaired = await seed();
    const untouched = await seed({ status: 'awaiting_decision', reason: null });
    const readAt = new Date('2026-01-02T03:04:05Z');
    const notifications = [
      [{ notificationType: 'awaiting_decision', classificationId: Number(repaired) }, false],
      [{ notificationType: 'awaiting_decision', classificationId: String(repaired) }, false],
      [{ notificationType: 'awaiting_decision', classificationId: `000${repaired}` }, false],
      [{ notificationType: 'awaiting_decision', classificationId: repaired }, true],
      [{ notificationType: 'classification', classificationId: repaired }, false],
      [{ notificationType: 'awaiting_decision', classificationId: untouched }, false],
      [{ notificationType: 'awaiting_decision', classificationId: `-${repaired}` }, false],
    ];
    for (const [data, isRead] of notifications) {
      await query(`INSERT INTO app_notifications (type, title, message, data, is_read, read_at)
        VALUES ('warning', 'Pending decision', 'Needs review', $1::jsonb, $2, $3)`,
      [JSON.stringify(data), isRead, isRead ? readAt : null]);
    }
    const before = (await snapshot()).notifications;
    await runMigration();
    const after = (await snapshot()).notifications;
    expect(after).toHaveLength(before.length);
    expect(after.slice(0, 3).every(item => item.is_read === true && item.read_at instanceof Date)).toBe(true);
    expect(after[3]).toEqual(before[3]);
    expect(after.slice(4)).toEqual(before.slice(4));
  });

  test('non-pending rows and tasks are untouched', async () => {
    for (const status of REMAINING_STATUSES) {
      await seed({ status, reason: status === 'awaiting_decision' ? null : 'kept reason', metadata: { kept: status } });
    }
    const other = await seed({ status: 'failed', reason: null });
    await seedTask({ status: 'failed', sourceId: other, errorMessage: 'task_metadata_not_found' });
    await seedTask({ status: 'pending', sourceId: null });
    const repairedId = await seed();
    const before = await snapshot();
    await runMigration();
    const after = await snapshot();
    expect(after.tasks).toEqual(before.tasks);
    expect(after.history.filter(item => item.id !== repairedId))
      .toEqual(before.history.filter(item => item.id !== repairedId));
  });
});

describe('status retirement', () => {
  test('the status check rejects pending and keeps the other values', async () => {
    const legacy = await schemaState();
    // The guards read real catalog output: 'pending'::... is present, 'pending_retry' alone never matches.
    expect(legacy.check_def).toMatch(/'pending'::/);
    expect(legacy.canonical_def).toMatch(/'pending'::/);
    expect(legacy.has_pending_index).toBe(true);
    await runMigration();
    const retired = await schemaState();
    expect(retired.check_def).not.toMatch(/'pending'::/);
    expect(retired.check_def).toMatch(/'pending_retry'::/);
    expect(retired.canonical_def).not.toMatch(/'pending'::/);
    expect(retired.canonical_def).toMatch(/'pending_retry'::/);
    expect(retired.has_pending_index).toBe(false);
    await expect(seed()).rejects.toMatchObject({ code: '23514' });
    for (const status of REMAINING_STATUSES) {
      await expect(seed({ status, reason: null })).resolves.toEqual(expect.anything());
    }
  });

  test('History ranking uses the rebuilt index; the old expression does not', async () => {
    for (let index = 0; index < 20; index += 1) await seed({ status: 'completed', reason: null });
    await runMigration();
    const client = await getPool().connect();
    const plan = async sql => (await client.query(`EXPLAIN ${sql}`)).rows.map(item => item['QUERY PLAN']).join('\n');
    try {
      await client.query('ANALYZE classification_history');
      await client.query('SET enable_seqscan = off');
      const current = await plan(`${canonicalHistoryCte} SELECT id FROM canonical_ids`);
      expect(current).toContain('idx_classification_history_canonical_outcome');
      // The index supplies the DISTINCT ON order, so no sort step is planned.
      expect(current).not.toMatch(/Sort/);
      const legacyRanking = canonicalHistoryCte.replace("'awaiting_decision', 'pending_retry'",
        "'awaiting_decision', 'pending', 'pending_retry'");
      expect(legacyRanking).not.toBe(canonicalHistoryCte);
      expect(await plan(`${legacyRanking} SELECT id FROM canonical_ids`)).toMatch(/Sort/);
    } finally {
      await client.query('RESET enable_seqscan');
      client.release();
    }
  });

  test('a replay is a no-op and rebuilds nothing', async () => {
    const chainTmdb = 82501;
    await seed({ tmdb: chainTmdb, created: 10 });
    await seed({ tmdb: chainTmdb, status: 'completed', reason: null, created: 5 });
    await seed({ tmdb: 82502 });
    await query(`INSERT INTO app_notifications (type, title, message, data)
      VALUES ('warning', 'Pending decision', 'Needs review', '{"notificationType":"awaiting_decision","classificationId":1}')`);
    await runMigration();
    const firstData = await snapshot();
    const firstSchema = await schemaState();
    await runMigration();
    expect(await snapshot()).toEqual(firstData);
    expect(await schemaState()).toEqual(firstSchema);
  });

  test('an empty table applies cleanly', async () => {
    await runMigration();
    expect((await snapshot()).history).toEqual([]);
    expect((await schemaState()).check_def).not.toMatch(/'pending'::/);
  });

  test('totals follow the repair', async () => {
    const totals = async () => (await query('SELECT successful_count, failed_count FROM classification_history_totals')).rows[0]
      ?? { successful_count: 0, failed_count: 0 };
    const superseded = await seed({ tmdb: 82601, created: 10 });
    await seed({ tmdb: 82601, status: 'completed', reason: null, created: 5 });
    const live = await seed();
    await linkTask(live, await seedTask({ status: 'pending', sourceId: live }));
    await seed();
    await seed();
    const before = await totals();
    await runMigration();
    const after = await totals();
    expect(Number(after.successful_count) - Number(before.successful_count)).toBe(2);
    expect(Number(after.failed_count) - Number(before.failed_count)).toBe(2);
    expect((await row(superseded)).status).toBe('reclassified');
  });
});
