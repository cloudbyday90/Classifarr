/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { randomUUID } from 'node:crypto';
import { recordClassificationCorrection } from './classificationCorrectionWriter.mjs';
import { classificationMoveRevision, moveBlocked } from './reclassificationMoveContract.mjs';
import { bindBatchMove, completeBatchMove } from './reclassificationBatchMoveOutcomes.mjs';
import { classificationOutcomeService } from './classificationOutcomeService.mjs';
import { normalizeClassification, normalizeDestination } from './policyManualCorrectionExecutionLifecycle.mjs';
import { PolicyManualCorrectionTransactionError, PolicyManualCorrectionTransactionService } from './policyManualCorrectionTransactionService.mjs';
import { createLogger } from '../utils/logger.mjs';
import { NotFoundError } from '../utils/appError.mjs';

const logger = createLogger('ReclassificationMoveRepository');

export const MOVE_IN_PROGRESS_MESSAGE =
  'A move of this title is not finished. Finish it or give it up in Command Center under Unfinished moves.';
export const NOT_SENT_AFTER_STOPPED_MOVE_MESSAGE =
  'Not sent. An earlier move of this title stopped, so its files may be in the old or the new folder. Check where they are.';
export const moveAlreadyCompleted = () => moveBlocked('move_already_completed',
  'This move finished in the meantime, so there was nothing to give up.');
export const titleChangedBeforeMove = () => moveBlocked('move_classification_changed',
  'This title changed in the meantime. Nothing was moved. Open Classifarr to review it.');

/**
 * A move is stopped when its title changed after it had started. It can never record its result, so it no longer keeps
 * the title from being corrected. Its journal row stays, because the files may be in either folder.
 */
const STOPPED = Object.freeze({ state: 'needs_attention', reason: 'move_classification_changed' });
export const isStoppedMove = move => move?.state === STOPPED.state && move.reason_code === STOPPED.reason;
/** The same check in SQL. Never NULL, so that it can be negated. `alias` is a fixed name of the journal table. */
export const stoppedMoveSql = alias =>
  `(${alias}.state = '${STOPPED.state}' AND ${alias}.reason_code IS NOT DISTINCT FROM '${STOPPED.reason}')`;

/**
 * A move that an administrator gave up is saved as completed, so that it no longer keeps the title, its Radarr/Sonarr
 * item and its folders. It proves nothing about the files: whoever reads `completed` as "moved" has to rule it out.
 */
export const GIVEN_UP_REASON = 'move_given_up';
export const isGivenUpMove = move => move?.state === 'completed' && move.reason_code === GIVEN_UP_REASON;
/** The same check in SQL. Never NULL, so that it can be negated. */
export const givenUpMoveSql = alias =>
  `(${alias}.state = 'completed' AND ${alias}.reason_code IS NOT DISTINCT FROM '${GIVEN_UP_REASON}')`;

/*
 * A move and anything else that decides about a title must not cross: a correction saved between the plan of a move
 * and its reservation would leave moved files without a record. So each of them locks the History row FOR UPDATE first
 * and reads or writes the journal after that, in a later statement of the same transaction. The one that comes second
 * waits and then sees what the first one saved. The lock order is History, journal, libraries, batch, batch item.
 */

/** Locks the title for the caller's transaction. True while a move of it is unfinished and a new decision would stop it. */
export async function hasUnfinishedMove(client, classificationId) {
  await client.query('SELECT id FROM classification_history WHERE id = $1 FOR UPDATE', [classificationId]);
  const { rows } = await client.query(`SELECT 1 FROM reclassification_move_operations operation
    WHERE operation.classification_id = $1 AND operation.state <> 'completed' AND NOT ${stoppedMoveSql('operation')}
    LIMIT 1`, [classificationId]); // sql-interpolation: a fixed SQL part for the constant alias operation
  return rows.length > 0;
}

/**
 * True while the files of the title may be in either folder: a move of it stopped, or the last one was given up. A
 * later move that finished settles it. The caller holds the History row.
 */
export async function hasStoppedMove(client, classificationId) {
  const { rows } = await client.query(`SELECT 1 FROM reclassification_move_operations operation
    WHERE operation.classification_id = $1 AND (${stoppedMoveSql('operation')}
      OR (${givenUpMoveSql('operation')} AND operation.id = (SELECT id FROM reclassification_move_operations
        WHERE classification_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1)))
    LIMIT 1`, [classificationId]); // sql-interpolation: fixed SQL parts for the constant alias operation
  return rows.length > 0;
}

/**
 * Saves what a correction without a move saves for the same person: the outcome and, for a signed-in operator, the
 * memory for the title. The journal keeps the operator's authorization, so recovery can do this without a request.
 */
async function recordDecision(client, operation, { classification, destination, correction }) {
  const { recording } = operation.plan;
  if (!recording) return;
  if (recording.authorization) {
    const corrections = new PolicyManualCorrectionTransactionService({
      db: { withTransaction: run => run(client) },
      applyLifecycle: async () => ({ ok: true, correction, classification: normalizeClassification(classification),
        destination: normalizeDestination(destination), sourceEventId: `classification_correction:${correction.id}` }),
    });
    try {
      await corrections.execute({ actorId: operation.corrected_by, authorizationContext: recording.authorization });
      return;
    } catch (error) {
      // The title is already in its new library. A refused memory must not keep the correction from being saved.
      if (!(error instanceof PolicyManualCorrectionTransactionError)) throw error;
      logger.warn('Move recorded without a memory for the title', { operationId: operation.id, reason: error.reasonId });
    }
  }
  const outcome = await classificationOutcomeService.recordOutcome(operation.classification_id, {
    type: 'corrected', source: recording.outcomeSource ?? 'api_correction', actor: operation.corrected_by,
    final_library_id: destination.id, final_library_name: destination.name,
  }, { client, requireWrite: true });
  if (outcome.updated !== true) throw new Error('move_outcome_not_recorded');
}

export function createReclassificationMoveRepository(db) {
  /** The caller holds the History row, so the plan still describes the title when the reservation is saved. */
  async function insert(client, id, classificationId, targetLibraryId, correctedBy, plan, batchItemId) {
    const key = `${plan.mediaType}:${plan.configId}:${plan.remoteId}`;
    const { rows } = await client.query(`INSERT INTO reclassification_move_operations
        (id, classification_id, target_library_id, corrected_by, resource_key, plan)
        SELECT $1, $2, $3, $4, $5, $6::jsonb
        WHERE (SELECT count(*) FROM reclassification_move_operations WHERE state <> 'completed') < 1000
          AND NOT EXISTS (
            SELECT 1 FROM reclassification_move_operations active,
              LATERAL (VALUES (translate(active.plan->>'localOldPath', chr(92), '/')),
                (translate(active.plan->>'localNewPath', chr(92), '/'))) occupied(path),
              (VALUES ($7::text), ($8::text)) requested(path)
            WHERE active.state <> 'completed' AND (
              lower(occupied.path) = lower(requested.path)
              OR starts_with(lower(occupied.path), lower(requested.path) || '/')
              OR starts_with(lower(requested.path), lower(occupied.path) || '/')
            )
          )
        ON CONFLICT DO NOTHING RETURNING *`, [id, classificationId, targetLibraryId, correctedBy, key,
      JSON.stringify(plan), plan.localOldPath.replaceAll('\\', '/'), plan.localNewPath.replaceAll('\\', '/')]);
    if (!rows[0]) throw moveBlocked('move_reserved', 'Another move that did not finish uses this title or its folders, or too many moves are unfinished. Finish it or give it up in Command Center under Unfinished moves.');
    await bindBatchMove(client, rows[0], batchItemId);
    return rows[0];
  }
  async function lockPlannedTitle(client, classificationId, plan) {
    const { rows: [title] } = await client.query('SELECT * FROM classification_history WHERE id = $1 FOR UPDATE', [classificationId]);
    if (!title || classificationMoveRevision(title) !== plan.classificationRevision) throw titleChangedBeforeMove();
  }
  return {
    async byId(id) {
      return (await db.query('SELECT * FROM reclassification_move_operations WHERE id=$1', [id])).rows[0] ?? null;
    },
    async completeBatchReceipt(operation) {
      await completeBatchMove(db, operation);
    },
    async find(classificationId) {
      const { rows } = await db.query(`SELECT * FROM reclassification_move_operations
        WHERE classification_id = $1 ORDER BY (state <> 'completed') DESC, created_at DESC, id DESC LIMIT 1`, [classificationId]);
      return rows[0] ?? null;
    },
    async classification(id) {
      return (await db.query('SELECT * FROM classification_history WHERE id = $1', [id])).rows[0] ?? null;
    },
    async bind(operation, batchItemId) {
      await db.withTransaction(client => bindBatchMove(client, operation, batchItemId));
    },
    async reserve(classificationId, targetLibraryId, correctedBy, plan, batchItemId = null) {
      return db.withTransaction(async client => {
        await lockPlannedTitle(client, classificationId, plan);
        return insert(client, randomUUID(), classificationId, targetLibraryId, correctedBy, plan, batchItemId);
      });
    },
    /** A new plan for a move that changed nothing yet. The same ID keeps a batch item's reference valid. */
    async replace(operation, correctedBy, plan, batchItemId = null) {
      return db.withTransaction(async client => {
        await lockPlannedTitle(client, operation.classification_id, plan);
        await client.query("DELETE FROM reclassification_move_operations WHERE id = $1 AND state <> 'completed'", [operation.id]);
        return insert(client, operation.id, operation.classification_id, operation.target_library_id, correctedBy, plan, batchItemId);
      });
    },
    async attempted(id) {
      await db.query(`UPDATE reclassification_move_operations SET attempts = LEAST(attempts + 1, 31),
        updated_at = NOW(), next_attempt_at = NOW() + INTERVAL '1 hour' WHERE id = $1 AND state <> 'completed'`, [id]);
    },
    async defer(operation, reason, blocked) {
      const { rows } = await db.query(`UPDATE reclassification_move_operations
        SET state = CASE WHEN $3 THEN 'needs_attention' ELSE state END, reason_code = $2,
          next_attempt_at = NOW() + make_interval(secs => LEAST(3600, 30 * power(2, LEAST(attempts, 7)))::integer), updated_at = NOW()
        WHERE id = $1 AND state <> 'completed' RETURNING *`, [operation.id, reason, blocked]);
      return rows[0] ?? null;
    },
    async complete(operation) {
      return db.withTransaction(async client => {
        const classification = (await client.query('SELECT * FROM classification_history WHERE id = $1 FOR UPDATE', [operation.classification_id])).rows[0];
        const locked = (await client.query('SELECT * FROM reclassification_move_operations WHERE id = $1 FOR UPDATE', [operation.id])).rows[0];
        if (!locked) throw moveBlocked('move_journal_missing', 'Move recovery evidence is missing; inspect the database before retrying.');
        if (isGivenUpMove(locked)) throw moveBlocked(GIVEN_UP_REASON, 'This move was given up while it was being checked, so its result was not recorded.');
        if (locked.state === 'completed') return;
        if (!classification || classificationMoveRevision(classification) !== operation.plan.classificationRevision) {
          throw moveBlocked('move_classification_changed', 'Classification changed or was removed during the move. Inspect history and actual placement before applying another correction.');
        }
        // Recording the memory for the title takes this lock too. A weaker one here would have to be raised then, and
        // two moves into one library that both do that stop each other.
        const destination = await client.query('SELECT id, name, media_type, is_active FROM libraries WHERE id = $1 AND is_active IS TRUE AND media_type = $2 FOR UPDATE',
          [operation.target_library_id, operation.plan.mediaType]);
        if (!destination.rows[0]) throw moveBlocked('move_library_changed', 'The destination library changed or became inactive. Restore it before retrying.');
        await client.query(`UPDATE classification_history SET library_id = $1,
          library_name = (SELECT name FROM libraries WHERE id = $1), status = 'reclassified' WHERE id = $2`,
        [operation.target_library_id, operation.classification_id]);
        const correction = await recordClassificationCorrection(client, { classification, originalLibraryId: operation.plan.originalLibraryId,
          destinationLibraryId: operation.target_library_id, correctedBy: operation.corrected_by });
        await recordDecision(client, operation, { classification, destination: destination.rows[0], correction });
        // Lets a repeated request recognise its own result; the outcome above changes the row's metadata.
        const saved = (await client.query('SELECT * FROM classification_history WHERE id = $1', [operation.classification_id])).rows[0];
        await client.query(`UPDATE reclassification_move_operations SET state = 'completed', reason_code = NULL,
          plan = plan || jsonb_build_object('completedRevision', $2::text), completed_at = NOW(), updated_at = NOW() WHERE id = $1`,
        [operation.id, classificationMoveRevision(saved)]);
        await completeBatchMove(client, operation);
      });
    },
    async due() {
      return (await db.query(`SELECT * FROM reclassification_move_operations
        WHERE state IN ('moving', 'files_verified') AND next_attempt_at <= NOW()
        ORDER BY next_attempt_at, id LIMIT 1`)).rows[0] ?? null;
    },
    /** Moves that are not finished, with what is needed to look for the files. Those that nobody checks any more first. */
    async listUnfinished() {
      const { rows } = await db.query(`SELECT move.id, move.state, move.reason_code, move.attempts, move.created_at, move.updated_at,
          CASE WHEN move.state IN ('moving', 'files_verified') THEN move.next_attempt_at END AS next_attempt_at,
          move.classification_id::text AS classification_id, move.plan->>'mediaType' AS media_type, title.title, title.year,
          source.name AS source_library, target.name AS target_library,
          move.plan->>'oldPath' AS old_folder, move.plan->>'newPath' AS new_folder,
          count(*) OVER ()::integer AS total
        FROM reclassification_move_operations move
        LEFT JOIN classification_history title ON title.id = move.classification_id
        LEFT JOIN libraries source ON source.id = CASE WHEN move.plan->>'originalLibraryId' ~ '^[1-9][0-9]{0,8}$'
          THEN (move.plan->>'originalLibraryId')::integer END
        LEFT JOIN libraries target ON target.id = move.target_library_id
        WHERE move.state <> 'completed'
        ORDER BY (move.state = 'needs_attention') DESC, move.created_at, move.id LIMIT 50`);
      return { total: rows[0]?.total ?? 0, items: rows.map(({ total: _total, ...item }) => item) };
    },
    /** Closes the journal row and changes nothing else. `changed` is false when it was given up before. */
    async giveUp(operation, { actor, observed }) {
      return db.withTransaction(async client => {
        await client.query('SELECT id FROM classification_history WHERE id = $1 FOR UPDATE', [operation.classification_id]);
        const locked = (await client.query('SELECT * FROM reclassification_move_operations WHERE id = $1 FOR UPDATE', [operation.id])).rows[0];
        if (!locked) throw new NotFoundError('Move not found');
        if (isGivenUpMove(locked)) return { row: locked, changed: false };
        if (locked.state === 'completed') throw moveAlreadyCompleted();
        // Nothing will be recorded for this move any more, so the saved authorization goes.
        const { rows: [row] } = await client.query(`UPDATE reclassification_move_operations
          SET state = 'completed', reason_code = $2, completed_at = NOW(), updated_at = NOW(),
            plan = (plan - 'recording') || jsonb_build_object('givenUp', $3::jsonb || jsonb_build_object(
              'at', NOW(), 'stateBefore', state, 'reasonBefore', reason_code, 'attempts', attempts))
          WHERE id = $1 RETURNING *`, [operation.id, GIVEN_UP_REASON, JSON.stringify({ version: 1, by: actor, observed })]);
        return { row, changed: true };
      });
    },
    /** A given-up move stays while its title is in History and was not moved again: nobody confirmed where the files are. */
    async prune() {
      await db.query(`DELETE FROM reclassification_move_operations WHERE id IN (
        SELECT move.id FROM reclassification_move_operations move WHERE move.state = 'completed'
          AND move.completed_at < NOW() - INTERVAL '30 days'
          AND (NOT ${givenUpMoveSql('move')}
            OR NOT EXISTS (SELECT 1 FROM classification_history title WHERE title.id = move.classification_id)
            OR EXISTS (SELECT 1 FROM reclassification_move_operations later
              WHERE later.classification_id = move.classification_id AND later.created_at > move.created_at))
        ORDER BY move.completed_at LIMIT 100)`); // sql-interpolation: a fixed SQL part for the constant alias move
    },
    async verified(id) {
      await db.query(`UPDATE reclassification_move_operations SET state = 'files_verified', updated_at = NOW()
        WHERE id = $1 AND state <> 'completed'`, [id]);
    },
  };
}
