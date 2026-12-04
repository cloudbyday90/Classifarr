/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterAll, afterEach, beforeAll, expect, test } from '@jest/globals';
import {
  assessRetainedRetryLineageRefusalCoverage, assessRetryLineageRefusals,
} from '../../scripts/retryLineageRefusalAssessment.mjs';
import { readRefusalWindow } from '../../scripts/retryLineageRefusalAssessmentQueries.mjs';
import { createReadinessDatabase } from '../helpers/readinessDatabase.mjs';

let database;
const query = (...args) => database.query(...args);
const fixture = 'owned retry refusal assessment';
const taskId = '9223372036854775807';
const neighborId = '9223372036854775806';
const historyId = '9007199254740993';
const successorId = '9007199254740995';
const requestId = 80500001;
const webhookId = 80600001;
const tmdbId = 80900001;
const completionToken = '087924c4-c075-4eb7-85db-c8d3861eedd2';

beforeAll(() => { database = createReadinessDatabase({ max: 3 }); });
afterEach(async () => {
  await query('DELETE FROM webhook_log WHERE media_title = $1', [fixture]);
  await query('DELETE FROM media_requests WHERE title = $1', [fixture]);
  await query("DELETE FROM task_queue WHERE payload->>'fixture' = $1", [fixture]);
  await query('DELETE FROM classification_history WHERE title = $1', [fixture]);
});
afterAll(async () => { await database.pool.end(); });

const item = { mediaType: 'movie', tmdb: tmdbId, tvdb: null };
const owner = id => ({ id, media_type: 'movie', tmdb_id: tmdbId, tvdb_id: null });

async function seedTask({ id = taskId, status = 'failed', type = 'classification',
  error = 'task_retry_lineage_refused', category = 'source_relationship', routingId = null } = {}) {
  await query(`INSERT INTO task_queue (id, task_type, status, error_message, retry_lineage_refusal_category,
      source, payload, routing_classification_id)
    VALUES ($1,$2,$3,$4,$5,'manual_retry',jsonb_build_object('fixture',$6::text),$7)`,
  [id, type, status, error, category, fixture, routingId]);
}

async function seedEvidence({ savedId = taskId, historyExists = true, proofExists = true, proofVersion = 1,
  savedSuccessor = null, proofSuccessor = null, successorExists = false, ownerCount = 1, expectedOwners = 1 } = {}) {
  if (historyExists) {
    await query(`INSERT INTO classification_history (id, tmdb_id, media_type, title, method, status, metadata)
      VALUES ($1,$2,'movie',$3,'fallback','reclassified',jsonb_build_object('classification_details',
      jsonb_build_object('outcome_link',jsonb_build_object('type','retried','source','manual_retry',
        'replacement_task_id',$4::jsonb,'replacement_classification_id',$5::jsonb))))`,
    [historyId, tmdbId, fixture, savedId, savedSuccessor]);
    await query(`INSERT INTO media_requests (id, classification_id, media_type, tmdb_id, title)
      SELECT ids,$1,'movie',$2,$3 FROM generate_series($4::integer, $5::integer) ids`,
    [historyId, tmdbId, fixture, requestId, requestId + ownerCount - 1]);
    await query(`INSERT INTO webhook_log (id, classification_id, media_type, tmdb_id, media_title)
      VALUES ($1,$2,'movie',$3,$4)`, [webhookId, historyId, tmdbId, fixture]);
  }
  if (successorExists) {
    await query(`INSERT INTO classification_history (id, tmdb_id, media_type, title, method, status, metadata)
      VALUES ($1,$2,'movie',$3,'fallback','awaiting_decision','{}'::jsonb)`, [successorId, tmdbId, fixture]);
    await query('UPDATE media_requests SET classification_id=$1 WHERE classification_id=$2', [successorId, historyId]);
    await query('UPDATE webhook_log SET classification_id=$1 WHERE classification_id=$2', [successorId, historyId]);
  }
  if (proofExists) {
    const evidence = { version: proofVersion, item,
      requests: Array.from({ length: expectedOwners }, (_, index) => owner(requestId + index)),
      webhooks: [owner(webhookId)] };
    await query(`INSERT INTO classification_retry_lineage_proofs (task_id, source_classification_id, evidence,
        replacement_classification_id, completed_claim_token) VALUES ($1,$2,$3::jsonb,$4,$5)`,
    [taskId, historyId, JSON.stringify(evidence), proofSuccessor, proofSuccessor ? completionToken : null]);
  }
}

const read = options => assessRetryLineageRefusals(database, options);
const readRetained = options => assessRetainedRetryLineageRefusalCoverage(database, options);

test('an empty cohort returns aggregate zero counts', async () => {
  const report = await read();
  expect(report.coverage).toMatchObject({ refusalsInWindow: 0, assessed: 0, moreRefusalsInWindow: false });
  expect(report.coverage).not.toHaveProperty('retainedRefusals');
  expect(report.counts).toMatchObject({ completeOpenEvidence: 0, proof: { valid: 0, missing: 0, invalid: 0 } });
  expect((await readRetained()).coverage).toMatchObject({ retainedQueueRows: 0, retainedRefusals: 0,
    outsideQueueWindow: 0, beyondRefusalLimitInWindow: 0 });
});

test('assesses an exact BIGINT numeric reference and reports only counts', async () => {
  await seedTask();
  await seedTask({ id: neighborId, category: null });
  await seedTask({ id: '9223372036854775805', status: 'pending' });
  await seedTask({ id: '9223372036854775804', type: 'metadata_enrichment' });
  await seedTask({ id: '9223372036854775803', error: 'other failure' });
  await seedEvidence();
  const readSource = async () => (await query('SELECT metadata::text AS metadata FROM classification_history WHERE id = $1', [historyId])).rows;
  const before = await readSource();
  const report = await read();
  expect(report.coverage).toMatchObject({ refusalsInWindow: 1, assessed: 1, moreRefusalsInWindow: false });
  expect(report.counts).toEqual({
    proof: { valid: 1, invalid: 0, missing: 0 },
    sourceLink: { matches: 1, differs: 0, unavailable: 0 },
    item: { matches: 1, differs: 0, unavailable: 0 },
    requestOwners: { matches: 1, differs: 0, unavailable: 0, overLimit: 0 },
    webhookOwners: { matches: 1, differs: 0, unavailable: 0, overLimit: 0 },
    completion: { none: 1, recorded: 0, conflicting: 0, unavailable: 0 },
    completeOpenEvidence: 1,
  });
  const retained = await readRetained();
  expect(retained.coverage).toMatchObject({ retainedQueueRows: 5, retainedRefusals: 1,
    outsideQueueWindow: 0, beyondRefusalLimitInWindow: 0 });
  expect(retained.counts).toEqual(report.counts);
  for (const output of [JSON.stringify(report), JSON.stringify(retained)]) {
    for (const sensitive of [taskId, historyId, String(tmdbId), String(requestId), fixture, completionToken]) {
      expect(output).not.toContain(sensitive);
    }
  }
  expect(await readSource()).toEqual(before);
});

test.each([
  { name: 'adjacent task', savedId: neighborId },
  { name: 'decimal spelling', savedId: `${taskId}.0` },
  { name: 'object in place of the ID', savedId: JSON.stringify({ id: taskId }) },
])('separates $name from matching owners and proof', async ({ savedId }) => {
  await seedTask();
  await seedTask({ id: neighborId, status: 'pending' });
  await seedEvidence({ savedId });
  expect((await read()).counts).toMatchObject({ proof: { valid: 1 }, sourceLink: { differs: 1 },
    requestOwners: { matches: 1 }, webhookOwners: { matches: 1 }, completeOpenEvidence: 0 });
});

test('separates an item edit and a removed webhook owner from matching requests', async () => {
  await seedTask();
  await seedEvidence();
  await query('UPDATE classification_history SET tmdb_id=$1 WHERE id=$2', [tmdbId + 1, historyId]);
  await query('DELETE FROM webhook_log WHERE id=$1', [webhookId]);
  expect((await read()).counts).toMatchObject({ proof: { valid: 1 }, sourceLink: { matches: 1 },
    item: { differs: 1 }, requestOwners: { matches: 1 }, webhookOwners: { differs: 1 }, completeOpenEvidence: 0 });
});

test.each([
  { name: 'a missing proof', seed: { proofExists: false }, proof: 'missing', link: 'unavailable' },
  { name: 'a missing source', seed: { historyExists: false }, proof: 'valid', link: 'unavailable' },
  { name: 'an unknown proof version', seed: { proofVersion: 2 }, proof: 'invalid', link: 'matches' },
])('reports unavailable owners with $name', async ({ seed, proof, link }) => {
  await seedTask();
  await seedEvidence(seed);
  expect((await read()).counts).toMatchObject({ proof: { [proof]: 1 }, sourceLink: { [link]: 1 },
    requestOwners: { unavailable: 1 }, webhookOwners: { unavailable: 1 },
    completion: { unavailable: 1 }, completeOpenEvidence: 0 });
});

test.each([
  { owners: 256, expectedOwners: 256, status: 'matches', complete: 1 },
  { owners: 257, expectedOwners: 256, status: 'overLimit', complete: 0 },
  { owners: 2, expectedOwners: 1, status: 'differs', complete: 0 },
])('checks bounded sets of $owners owners', async ({ owners, expectedOwners, status, complete }) => {
  await seedTask();
  await seedEvidence({ ownerCount: owners, expectedOwners, savedId: JSON.stringify(taskId) });
  expect((await read()).counts).toMatchObject({ sourceLink: { matches: 1 }, item: { matches: 1 },
    requestOwners: { [status]: 1 }, webhookOwners: { matches: 1 }, completeOpenEvidence: complete });
});

test.each([
  { name: 'exact completion', routingId: successorId, savedSuccessor: successorId, successorExists: true, completion: 'recorded' },
  { name: 'a different routed row', routingId: '9007199254740994', savedSuccessor: successorId, successorExists: true, completion: 'conflicting' },
  { name: 'a different successor', routingId: successorId, savedSuccessor: '9007199254740994', successorExists: true, completion: 'conflicting' },
  { name: 'a missing successor', routingId: null, savedSuccessor: successorId, successorExists: false, completion: 'unavailable' },
])('separates $name from open evidence', async ({ routingId, savedSuccessor, successorExists, completion }) => {
  await seedTask({ routingId });
  await seedEvidence({ proofSuccessor: successorId, savedSuccessor, successorExists });
  expect((await read()).counts).toMatchObject({ proof: { valid: 1 }, sourceLink: { matches: 1 },
    requestOwners: { [successorExists ? 'differs' : 'matches']: 1 },
    completion: { [completion]: 1 }, completeOpenEvidence: 0 });
});

test('queue scan and assessed-refusal caps are independent', async () => {
  await query(`INSERT INTO task_queue (id, task_type, status, source, payload, error_message, retry_lineage_refusal_category)
    SELECT $1::bigint - step_no, 'classification', 'failed', 'manual_retry', jsonb_build_object('fixture',$2::text),
      'task_retry_lineage_refused', 'source_relationship' FROM generate_series(0, 1000) AS offsets(step_no)`,
  [taskId, fixture]);
  await seedEvidence();
  const report = await read();
  expect(report.coverage).toMatchObject({ queueRows: 1000, olderRowsOutsideWindow: true,
    refusalsInWindow: 1000, assessed: 100, moreRefusalsInWindow: true });
  expect(report.counts).toMatchObject({ proof: { valid: 1, missing: 99 }, completeOpenEvidence: 1 });
  const retained = await readRetained();
  expect(retained.coverage).toMatchObject({ retainedQueueRows: 1001, retainedRefusals: 1001,
    outsideQueueWindow: 1, beyondRefusalLimitInWindow: 900, assessed: 100 });
  expect(retained.counts).toEqual(report.counts);
  await query(`UPDATE task_queue SET retry_lineage_refusal_category = NULL
    WHERE id > $1 AND payload->>'fixture' = $2`, [String(BigInt(taskId) - 1000n), fixture]);
  expect((await read()).coverage).toMatchObject({ queueRows: 1000, olderRowsOutsideWindow: true,
    refusalsInWindow: 0, assessed: 0, moreRefusalsInWindow: false });
  expect((await readRetained()).coverage).toMatchObject({ retainedRefusals: 1,
    outsideQueueWindow: 1, beyondRefusalLimitInWindow: 0, assessed: 0 });
});

test('the capped sample sorts numerically across a digit boundary before returning text IDs', async () => {
  await query(`INSERT INTO task_queue (id, task_type, status, source, payload, error_message, retry_lineage_refusal_category)
    SELECT id, 'classification', 'failed', 'manual_retry', jsonb_build_object('fixture',$1::text),
      'task_retry_lineage_refused', 'source_relationship' FROM generate_series(900, 1001) AS ids(id)`, [fixture]);
  const window = await readRefusalWindow(database, 1000, 100);
  expect(window.refusal_count).toBe(102);
  expect(window.task_ids).toEqual(Array.from({ length: 100 }, (_, index) => String(1001 - index)));
});

test('a concurrent owner edit cannot mix evidence snapshots', async () => {
  await seedTask();
  await seedEvidence();
  const observing = { withTransaction: (readEvidence, options) => database.withTransaction(async client => {
    const { rows: [mode] } = await client.query(`SELECT current_setting('transaction_read_only') AS access,
      current_setting('transaction_isolation') AS isolation`);
    expect(mode).toEqual({ access: 'on', isolation: 'repeatable read' });
    return readEvidence({ query: async (sql, values) => {
      const result = await client.query(sql, values);
      if (sql.includes('queue_window')) await query('UPDATE media_requests SET tmdb_id=$1 WHERE id=$2', [tmdbId + 1, requestId]);
      return result;
    } });
  }, options) };
  expect((await assessRetryLineageRefusals(observing)).counts.completeOpenEvidence).toBe(1);
  expect((await read()).counts).toMatchObject({ requestOwners: { differs: 1 }, completeOpenEvidence: 0 });
});

test('the retained census, window and evidence share one snapshot during queue and owner changes', async () => {
  await seedTask();
  await seedEvidence();
  const observing = { withTransaction: (readEvidence, options) => database.withTransaction(client =>
    readEvidence({ query: async (sql, values) => {
      const result = await client.query(sql, values);
      if (sql.includes('AS retained_queue_rows')) {
        await seedTask({ id: neighborId });
        await query('UPDATE media_requests SET tmdb_id=$1 WHERE id=$2', [tmdbId + 1, requestId]);
      }
      return result;
    } }), options) };
  const first = await assessRetainedRetryLineageRefusalCoverage(observing);
  expect(first.coverage).toMatchObject({ retainedQueueRows: 1, retainedRefusals: 1, refusalsInWindow: 1, assessed: 1 });
  expect(first.counts.completeOpenEvidence).toBe(1);
  const second = await readRetained();
  expect(second.coverage).toMatchObject({ retainedQueueRows: 2, retainedRefusals: 2, refusalsInWindow: 2, assessed: 2 });
  expect(second.counts).toMatchObject({ proof: { valid: 1, missing: 1 }, completeOpenEvidence: 0 });
});

test('an already cancelled assessment rejects without returning a report', async () => {
  await expect(read({ signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
});

test('cancellation after the cohort read discards the assessment', async () => {
  await seedTask();
  await seedEvidence();
  const controller = new AbortController();
  const observing = { withTransaction: (readEvidence, options) => database.withTransaction(client =>
    readEvidence({ query: async (sql, values) => {
      const result = await client.query(sql, values);
      if (sql.includes('queue_window')) controller.abort();
      return result;
    } }), options) };
  await expect(assessRetryLineageRefusals(observing, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  expect((await read()).counts.completeOpenEvidence).toBe(1);
});

test('cancellation after a retained census returns no partial report', async () => {
  await seedTask();
  const controller = new AbortController();
  const observing = { withTransaction: (readEvidence, options) => database.withTransaction(client =>
    readEvidence({ query: async (sql, values) => {
      const result = await client.query(sql, values);
      if (sql.includes('AS retained_queue_rows')) controller.abort();
      return result;
    } }), options) };
  await expect(assessRetainedRetryLineageRefusalCoverage(observing, { signal: controller.signal }))
    .rejects.toMatchObject({ name: 'AbortError' });
  expect((await readRetained()).coverage.retainedRefusals).toBe(1);
});
