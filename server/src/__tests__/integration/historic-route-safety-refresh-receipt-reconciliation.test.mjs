/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { clearClassificationHistoryFixtures } from './helpers/clearClassificationFixtures.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { jest } from '@jest/globals';
import { createIntegrationDatabaseModuleMock, getPool } from './setup.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { classificationOutcomeService } = await import('../../services/classificationOutcomeService.mjs');
const {
  PolicyRuntimeHistoricRouteSafetyRefreshReceiptRepository,
} = await import('../../services/policyRuntimeHistoricRouteSafetyRefreshReceiptRepository.mjs');
const {
  PolicyRuntimeHistoricRouteSafetyRefreshReceiptReconciliationService,
} = await import('../../services/policyRuntimeHistoricRouteSafetyRefreshReceiptReconciliationService.mjs');
const {
  PolicyRuntimeHistoricRouteSafetyRefreshRecentReceiptDiscoveryService,
} = await import('../../services/policyRuntimeHistoricRouteSafetyRefreshRecentReceiptDiscoveryService.mjs');

const RECEIPT_ID = '4b8d027d-8daf-4186-a9f8-89df6f69c95e';
const RECENT_RECEIPT_ID = '6c5a0839-0ae0-44a7-b3c4-18f413b58b13';
const OTHER_ACTOR_RECEIPT_ID = 'f2b35b42-15af-4b42-b3c4-18f413b58b13';

describe('historic route-safety refresh receipt reconciliation integration', () => {
  let pool;
  let receiptRepository;
  let reconciliationService;
  let recentReceiptDiscoveryService;

  beforeAll(() => {
    pool = getPool();
    receiptRepository = new PolicyRuntimeHistoricRouteSafetyRefreshReceiptRepository({ db });
    reconciliationService = new PolicyRuntimeHistoricRouteSafetyRefreshReceiptReconciliationService({
      db,
      receiptRepository,
    });
    recentReceiptDiscoveryService = new PolicyRuntimeHistoricRouteSafetyRefreshRecentReceiptDiscoveryService({
      db,
      receiptRepository,
    });
  });

  beforeEach(async () => {
    await clearClassificationHistoryFixtures(pool);
    await pool.query(`
      TRUNCATE TABLE
        policy_runtime_historic_route_safety_refresh_receipt_items,
        policy_runtime_historic_route_safety_refresh_receipts,
        task_queue
      RESTART IDENTITY CASCADE
    `);
  });

  async function createQueuedReceipt(sourceClassificationId) {
    const taskInsert = await pool.query(
      `INSERT INTO task_queue (task_type, payload, status, source)
       VALUES ('classification', '{}'::jsonb, 'completed', 'integration')
       RETURNING id`,
    );
    await receiptRepository.createReceipt({
      receiptId: RECEIPT_ID,
      actorId: 'user:1',
      classificationIds: [sourceClassificationId],
    });
    await db.withTransaction(client => receiptRepository.markRetryQueued({
      client,
      receiptId: RECEIPT_ID,
      classificationId: sourceClassificationId,
      retryTaskId: taskInsert.rows[0].id,
    }));
    await receiptRepository.finalizeReceipt({
      receiptId: RECEIPT_ID,
      records: [{
        classificationId: sourceClassificationId,
        resultStatusId: 'queued',
        reasonId: 'queued_for_current_runtime_evaluation',
      }],
    });
  }

  test.each([null, '9223372036854775808', '9'.repeat(40), '00041'])('reconciles a queued receipt with optional invalid trailing link %s', async invalidLink => {
    const sourceInsert = await pool.query(
      `INSERT INTO classification_history (title, year, media_type, method, status, metadata)
       VALUES ('Receipt Source', 2026, 'movie', 'signal_calculation', 'reclassified', '{}'::jsonb)
       RETURNING id`,
    );
    const sourceClassificationId = invalidLink ? '9223372036854775806' : sourceInsert.rows[0].id;
    const successorInsert = await pool.query(
      `INSERT INTO classification_history (title, year, media_type, method, status, metadata)
       VALUES ('Receipt Successor', 2026, 'movie', 'signal_calculation', 'routed',
               '{"internal":"must-not-be-returned"}'::jsonb)
       RETURNING id`,
    );
    const successorClassificationId = invalidLink ? '9223372036854775807' : successorInsert.rows[0].id;
    if (invalidLink) {
      await pool.query('UPDATE classification_history SET id=$1 WHERE id=$2', [sourceClassificationId, sourceInsert.rows[0].id]);
      await pool.query(`UPDATE classification_history SET id=$1,
        metadata=metadata || jsonb_build_object('classification_details',
          jsonb_build_object('outcome_link', jsonb_build_object('replacement_classification_id', $3::text)))
        WHERE id=$2`, [successorClassificationId, successorInsert.rows[0].id, invalidLink]);
    }
    if (invalidLink === '00041') {
      await pool.query(`INSERT INTO classification_history (id,title,media_type,method,status)
        VALUES (41,'Noncanonical link target','movie','signal_calculation','failed')`);
    }
    await pool.query(
      `UPDATE classification_history
       SET metadata = jsonb_build_object(
           'classification_details',
           jsonb_build_object(
             'outcome_link',
           jsonb_build_object('replacement_classification_id', $2::bigint)
         )
       )
       WHERE id = $1`,
      [sourceClassificationId, successorClassificationId],
    );
    await createQueuedReceipt(sourceClassificationId);

    const report = await reconciliationService.run({ receiptId: RECEIPT_ID, actorId: 'user:1' });

    expect(report.receipt).toEqual(expect.objectContaining({
      retryReceipt: RECEIPT_ID,
      executionStatusId: 'finalized',
      requestedRecordCount: 1,
    }));
    expect(report.records).toEqual([{
      classificationId: sourceClassificationId,
      executionStatusId: 'queued',
      executionReasonId: 'queued_for_current_runtime_evaluation',
      reconciliationStatusId: 'runtime_routed',
    }]);
    expect(report.summary).toMatchObject({ queued: 1, runtimeFinal: 1 });
    expect(JSON.stringify(report)).not.toContain('must-not-be-returned');
    expect(report.records[0]).not.toHaveProperty('retryTaskId');
    expect(report.records[0]).not.toHaveProperty('currentClassificationId');
  });

  test('an unrelated outcome edit preserves the receipt target and saved legacy transition IDs', async () => {
    const sourceId = 41;
    const neighbor = '9007199254740992';
    const successor = '9007199254740993';
    const earliest = '9223372036854775807';
    await pool.query(`INSERT INTO classification_history (id,title,media_type,method,status)
      VALUES ($1,'Exact replacement source','movie','signal_calculation','reclassified'),
        ($2,'Adjacent unrelated row','movie','signal_calculation','failed'),
        ($3,'Exact replacement target','movie','signal_calculation','routed')`, [sourceId, neighbor, successor]);
    await pool.query(`WITH links AS (SELECT
        jsonb_build_object('type','retried','source','earlier_retry','replacement_classification_id',$2::bigint) AS first,
        jsonb_build_object('type','retried','source','manual_retry','replacement_classification_id',$3::bigint) AS latest)
      UPDATE classification_history SET metadata = jsonb_build_object('classification_details', jsonb_build_object(
        'outcome_link', links.latest,
        'outcome_path', jsonb_build_object('first_outcome',links.first,'latest_outcome',links.latest,
          'transitions',jsonb_build_array(links.first,links.latest)))) FROM links WHERE id=$1`,
    [sourceId, earliest, successor]);
    await createQueuedReceipt(sourceId);

    const readTarget = async () => {
      const owner = { receiptId: RECEIPT_ID, actorId: 'user:1' };
      const { items } = await db.withTransaction(client => receiptRepository.loadReceipt(client, owner));
      const report = await reconciliationService.run(owner);
      return { row: items[0].runtime_classification_id, status: report.records[0].reconciliationStatusId };
    };
    expect(await readTarget()).toEqual({ row: successor, status: 'runtime_routed' });

    await expect(classificationOutcomeService.recordOutcome(sourceId, { routing: { routed: false } }))
      .resolves.toMatchObject({
        updated: true,
        outcome: { replacement_classification_id: successor, routing: { routed: false } },
        outcomePath: { transitions: [
          { replacement_classification_id: earliest },
          { replacement_classification_id: successor },
        ] },
      });
    const { rows: [saved] } = await pool.query(`SELECT
      metadata #>> '{classification_details,outcome_link,replacement_classification_id}' AS linked,
      metadata #>> '{classification_details,outcome_path,first_outcome,replacement_classification_id}' AS first,
      metadata #>> '{classification_details,outcome_path,latest_outcome,replacement_classification_id}' AS latest,
      metadata #>> '{classification_details,outcome_path,transitions,0,replacement_classification_id}' AS first_transition,
      metadata #>> '{classification_details,outcome_path,transitions,1,replacement_classification_id}' AS latest_transition,
      jsonb_typeof(metadata #> '{classification_details,outcome_link,replacement_classification_id}') AS link_type,
      jsonb_typeof(metadata #> '{classification_details,outcome_path,transitions,0,replacement_classification_id}') AS first_type
      FROM classification_history WHERE id=$1`, [sourceId]);
    expect({ saved, target: await readTarget() }).toEqual({
      saved: { linked: successor, first: earliest, latest: successor,
        first_transition: earliest, latest_transition: successor, link_type: 'number', first_type: 'number' },
      target: { row: successor, status: 'runtime_routed' },
    });
  });

  test('recordOutcome waits for the row owner before merging a standalone edit', async () => {
    const sourceId = 41;
    const successor = '9007199254740993';
    await pool.query(`INSERT INTO classification_history (id,title,media_type,status,metadata)
      VALUES ($1,'Concurrent outcome source','movie','reclassified', jsonb_build_object('classification_details',
        jsonb_build_object('outcome_link', jsonb_build_object('replacement_classification_id',$2::bigint))))`,
    [sourceId, successor]);
    const owner = await pool.connect();
    let owned = false;
    let waiting;
    try {
      await owner.query('BEGIN');
      owned = true;
      await expect(classificationOutcomeService.recordOutcome(
        sourceId, { routing: { routed: false } }, { client: owner, requireWrite: true },
      )).resolves.toMatchObject({ updated: true });
      waiting = classificationOutcomeService.recordOutcome(sourceId, { routing: { reason: 'synthetic' } });

      let blocked = false;
      for (let attempt = 0; attempt < 100 && !blocked; attempt += 1) {
        const { rows } = await pool.query(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
          WHERE $1 = ANY(pg_blocking_pids(pid)) AND query LIKE 'SELECT metadata::text%FOR UPDATE') AS blocked`,
        [owner.processID]);
        blocked = rows[0].blocked;
        if (!blocked) await delay(10);
      }
      expect(blocked).toBe(true);
      await owner.query('COMMIT');
      owned = false;
      await expect(waiting).resolves.toMatchObject({
        updated: true, outcome: { replacement_classification_id: successor, routing: { routed: false, reason: 'synthetic' } },
      });
      const { rows: [saved] } = await pool.query(`SELECT metadata #> '{classification_details,outcome_link,routing}' AS routing,
        metadata #>> '{classification_details,outcome_link,replacement_classification_id}' AS replacement
        FROM classification_history WHERE id=$1`, [sourceId]);
      expect(saved).toEqual({ replacement: successor, routing: { routed: false, reason: 'synthetic' } });
    } finally {
      if (owned) await owner.query('ROLLBACK');
      owner.release();
      await waiting;
    }
  });

  test('a caller can roll back an exact replacement write and invalid fresh IDs are refused', async () => {
    const sourceId = 41;
    const original = '9223372036854775807';
    await pool.query(`INSERT INTO classification_history (id,title,media_type,status,metadata)
      VALUES ($1,'Rollback outcome source','movie','reclassified', jsonb_build_object('classification_details',
        jsonb_build_object('outcome_link', jsonb_build_object('replacement_classification_id',$2::bigint))))`,
    [sourceId, original]);
    const metadata = async (executor = pool) => (await executor.query(
      'SELECT metadata::text FROM classification_history WHERE id=$1', [sourceId],
    )).rows[0].metadata;
    const originalMetadata = await metadata();
    for (const invalid of [Number.MAX_SAFE_INTEGER + 1, '09223372036854775807', '9223372036854775808']) {
      await expect(classificationOutcomeService.recordOutcome(sourceId, { replacement_classification_id: invalid }))
        .resolves.toEqual({ updated: false, reason: 'invalid_replacement_classification_id' });
    }
    expect(await metadata()).toBe(originalMetadata);
    const replacement = '9007199254740993';
    const rollback = new Error('synthetic transaction rollback');
    await expect(db.withTransaction(async client => {
      await expect(classificationOutcomeService.recordOutcome(
        sourceId, { replacement_classification_id: replacement }, { client, requireWrite: true },
      )).resolves.toMatchObject({ updated: true, outcome: { replacement_classification_id: replacement } });
      expect(await metadata(client)).toContain(`"replacement_classification_id": "${replacement}"`);
      throw rollback;
    })).rejects.toBe(rollback);
    expect(await metadata()).toBe(originalMetadata);
  });

  test('treats another administrator receipt as unavailable instead of trusting its UUID', async () => {
    await receiptRepository.createReceipt({
      receiptId: RECEIPT_ID,
      actorId: 'user:1',
      classificationIds: [41],
    });
    await receiptRepository.finalizeReceipt({
      receiptId: RECEIPT_ID,
      records: [{
        classificationId: 41,
        resultStatusId: 'skipped',
        reasonId: 'not_found',
      }],
    });

    await expect(reconciliationService.run({
      receiptId: RECEIPT_ID,
      actorId: 'user:2',
    })).rejects.toMatchObject({
      name: 'NotFoundError',
      statusCode: 404,
      code: 'historic_route_safety_refresh_receipt_not_found',
    });
  });

  test('discovers only the latest in-window receipt for the authenticated actor', async () => {
    await receiptRepository.createReceipt({
      receiptId: RECEIPT_ID,
      actorId: 'user:1',
      classificationIds: [41],
    });
    await pool.query(
      `UPDATE policy_runtime_historic_route_safety_refresh_receipts
       SET created_at = NOW() - INTERVAL '2 hours'
       WHERE receipt_id = $1::uuid`,
      [RECEIPT_ID],
    );
    await receiptRepository.createReceipt({
      receiptId: OTHER_ACTOR_RECEIPT_ID,
      actorId: 'user:2',
      classificationIds: [42],
    });
    await receiptRepository.createReceipt({
      receiptId: RECENT_RECEIPT_ID,
      actorId: 'user:1',
      classificationIds: [43],
    });

    await expect(recentReceiptDiscoveryService.run({ actorId: 'user:1' })).resolves.toMatchObject({
      mode: 'read_only',
      recentReceipt: { retryReceipt: RECENT_RECEIPT_ID },
    });
    await expect(recentReceiptDiscoveryService.run({ actorId: 'user:3' })).resolves.toMatchObject({
      recentReceipt: null,
    });
  });
});
