/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
/* eslint-disable security/detect-non-literal-fs-filename -- folders come from the move plan, never from a request */
import fs from 'node:fs/promises';
import * as db from '../config/database.mjs';
import { createLogger } from '../utils/logger.mjs';
import { radarrService } from './radarr.mjs';
import { sonarrService } from './sonarr.mjs';
import { createReclassificationMoveAdapter } from './reclassificationMoves.mjs';
import { createReclassificationMoveRepository, GIVEN_UP_REASON, isGivenUpMove, isStoppedMove, moveAlreadyCompleted,
  titleChangedBeforeMove } from './reclassificationMoveRepository.mjs';
import { observeMove } from './reclassificationMoveGiveUp.mjs';
import { prepareMoveEvidence, verifyMoveEvidence } from './reclassificationMoveEvidence.mjs';
import { arrPath, assertSeparatePaths, classificationMoveRevision, moveBlocked } from './reclassificationMoveContract.mjs';
import { previewReclassification, triggerPlexScan } from './reclassificationQueries.mjs';
import { positiveDatabaseInteger } from './mediaIdentityValues.mjs';
import { canonicalDatabaseBigintId } from './databaseIntegerValues.mjs';
import { NotFoundError, ValidationError, AppError } from '../utils/appError.mjs';

// Radarr and Sonarr normally create a title's folder with its first download. Until then there is nothing to copy or
// to fingerprint, and moving the title means giving it the new path. The plan keeps this value as its fingerprint.
const NO_FILES = 'no_files';
const OPERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireMoveId(value) {
  if (typeof value !== 'string' || !OPERATION_ID.test(value)) throw new ValidationError('Invalid move ID');
}

/** Recovery repeats the check only while a move is in one of these states. `row` is null when the move ended meanwhile. */
const describeUnconfirmed = row => (['moving', 'files_verified'].includes(row?.state)
  ? 'Move completion is unconfirmed. Scheduled recovery will verify the files and Radarr/Sonarr state before finishing. Do not move or delete either folder while recovery is pending.'
  : 'Move completion is unconfirmed, and Classifarr does not check this move again by itself. If it is still listed in Command Center under Unfinished moves, check it again there.');

/** Stops at the first file. A link or a file in place of the folder counts as one, so the file checks refuse it. */
async function holdsFiles(folder) {
  let stats;
  try { stats = await fs.lstat(folder); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  if (!stats.isDirectory()) return true;
  for await (const entry of await fs.opendir(folder, { recursive: true })) {
    if (!entry.isDirectory()) return true;
  }
  return false;
}

/** Only an explicit zero counts: an answer without a file count is not evidence that there are no files. */
function reportsNoFiles(remote, mediaType) {
  return mediaType === 'movie' ? remote?.hasFile === false : remote?.statistics?.episodeFileCount === 0;
}

/** The file move, and the path-only move of a title that Radarr/Sonarr has not downloaded yet. */
export function createTitleMoveAdapter({ database = db, radarr = radarrService, sonarr = sonarrService, ...dependencies } = {}) {
  const adapter = createReclassificationMoveAdapter({ ...dependencies, database, radarr, sonarr,
    prepareEvidence: async (source, destination, options) => {
      if (await holdsFiles(source)) return prepareMoveEvidence(source, destination, options);
      assertSeparatePaths(source, destination);
      if (await holdsFiles(destination)) throw moveBlocked('move_destination_exists', 'The destination already holds files. Inspect both folders before retrying.');
      return NO_FILES;
    },
    // A plan without files is checked by reconcile below, which also knows where Radarr/Sonarr points.
    verifyEvidence: async (plan, options) => {
      if (plan.contentDigest !== NO_FILES) await verifyMoveEvidence(plan, options);
    },
  });

  /** Null when Radarr/Sonarr does not have the title, undefined when its connection was removed or switched off. */
  async function readRemote(plan) {
    const movie = plan.mediaType === 'movie', service = movie ? radarr : sonarr;
    const { rows: [config] } = movie
      ? await database.query('SELECT * FROM radarr_config WHERE id = $1 AND is_active IS TRUE', [plan.configId])
      : await database.query('SELECT * FROM sonarr_config WHERE id = $1 AND is_active IS TRUE', [plan.configId]);
    if (!config) return undefined;
    const url = config.url || service.buildUrl(config);
    return movie ? service.getMovieById(url, config.api_key, plan.remoteId) : service.getSeriesById(url, config.api_key, plan.remoteId);
  }

  return {
    async prepare(classification, targetLibraryId, options) {
      const plan = await adapter.prepare(classification, targetLibraryId, options);
      // An empty or missing folder can also mean a wrong path mapping. Radarr/Sonarr knows whether it has files.
      if (plan.contentDigest === NO_FILES && !reportsNoFiles(await readRemote(plan), plan.mediaType)) {
        throw moveBlocked('move_files_unreachable', 'Classifarr sees no files for this title, but Radarr/Sonarr does not confirm that there are none. Check the path mappings and media folders before retrying.');
      }
      return plan;
    },
    async moveFiles(plan, options) {
      if (plan.contentDigest !== NO_FILES) await adapter.moveFiles(plan, options);
    },
    async reconcile(plan, options) {
      if (plan.contentDigest !== NO_FILES) return adapter.reconcile(plan, options);
      const remote = await readRemote(plan);
      // At the new path, files there are the title's own download. At the old path, any file needs a file move.
      if (remote && arrPath(remote.path) === plan.oldPath && (!reportsNoFiles(remote, plan.mediaType) ||
          await holdsFiles(plan.localOldPath) || await holdsFiles(plan.localNewPath))) {
        throw moveBlocked('move_files_arrived', 'Files arrived for this title before it was moved. Nothing was changed. Move it to the same library again to move them too.');
      }
      await adapter.reconcile(plan, options);
      // A download that was being imported during the change ends up in the old folder.
      if (await holdsFiles(plan.localOldPath)) {
        throw moveBlocked('move_files_left_behind', 'Radarr/Sonarr uses the new folder, but files arrived in the old one. Move them to the new folder, then retry the same move. Classifarr removed nothing.');
      }
    },
    observe: plan => observeMove(plan, { readRemote }),
  };
}

/**
 * Marks a move that never began: the operator may record the correction without moving anything. A title that someone
 * else changed meanwhile has to be looked at first.
 */
const nothingStarted = error => (error instanceof AppError && error.code?.startsWith('move_') &&
  error.code !== 'move_classification_changed' ? Object.assign(error, { recordOnly: true }) : error);

/** A stopped move cannot be finished or replaced, so recording the correct library is all that is left to do. */
const moveStopped = (subject = 'An earlier move of this title') => Object.assign(new AppError(
  `${subject} stopped because the title changed. Its files may be in the old or the new folder. Check where they are. You can then record the correct library without moving.`,
  409, { code: 'move_classification_changed' }), { recordOnly: true });

export class ReclassificationService {
  constructor({ database = db, repository = createReclassificationMoveRepository(database),
    adapter = createTitleMoveAdapter({ database }), logger = createLogger('ReclassificationService'),
    scan = triggerPlexScan } = {}) {
    this.db = database;
    this.repository = repository;
    this.adapter = adapter;
    this.logger = logger;
    this.scan = scan;
  }

  async exclusive(callback) {
    let result;
    const acquired = await this.db.withSessionAdvisoryLock(
      db.DB_ADVISORY_LOCKS.RECLASSIFICATION_MOVE,
      async ({ signal } = {}) => { result = await callback({ signal }); },
    );
    if (!acquired) throw new AppError('Another media move or recovery check is active. Retry shortly.', 409, { code: 'move_busy' });
    return result;
  }

  /**
   * `recording` says what completion saves besides the correction, also when recovery completes the move later:
   * `authorization` (a signed-in operator) saves the outcome and the memory for the title, `outcomeSource` alone saves
   * only the outcome. `expectedRevision` refuses a title that changed after the caller checked it. `onlyMoveId` names
   * the unfinished move to go on with: when it ended in the meantime, nothing is done and no new move is started.
   */
  async executeReclassification({ classificationId, targetLibraryId, correctedBy = 'user', batchItemId = null, signal,
    recording = null, expectedRevision = null, onlyMoveId = null }) {
    classificationId = canonicalDatabaseBigintId(classificationId);
    targetLibraryId = positiveDatabaseInteger(targetLibraryId);
    if ((batchItemId !== null && !positiveDatabaseInteger(batchItemId)) || !classificationId || !targetLibraryId || typeof correctedBy !== 'string' ||
        !correctedBy.trim() || correctedBy.length > 100) {
      throw new ValidationError('Valid classification/destination IDs and an actor of 1–100 characters are required.');
    }
    const request = { classificationId, targetLibraryId, correctedBy, batchItemId, recording };
    return this.exclusive(async options => {
      if (signal) options.signal = options.signal ? AbortSignal.any([signal, options.signal]) : signal;
      options.signal?.throwIfAborted();
      const existing = await this.repository.find(classificationId);
      if (onlyMoveId !== null && (existing?.id !== onlyMoveId || existing.state === 'completed')) return null;
      const classification = await this.repository.classification(classificationId);
      if (existing && existing.state !== 'completed') {
        const stopped = isStoppedMove(existing);
        if (existing.target_library_id !== targetLibraryId) {
          throw stopped ? moveStopped()
            : moveBlocked('move_target_conflict', 'This title already has a move that did not finish. Finish it or give it up in Command Center under Unfinished moves, then move the title again.');
        }
        if (batchItemId !== null) await this.repository.bind(existing, batchItemId);
        if (stopped) throw moveStopped();
        try { return await this.resume(existing, options); }
        catch (error) {
          if (error.code === 'move_classification_changed') throw moveStopped();
          // Nothing was moved or changed for this title yet, so this request may plan it again, now with its files.
          if (error.code !== 'move_files_arrived') throw error;
        }
        return this.start(classification, request, options, existing);
      }
      if (!classification) throw new NotFoundError('Classification not found');
      if (classification.library_id === targetLibraryId) {
        if (existing?.target_library_id === targetLibraryId && !isGivenUpMove(existing) && this.isUnchangedSince(existing, classification)) {
          return this.result(existing, classification.title);
        }
        throw new ValidationError('This item is already assigned to the destination library; no move was started.');
      }
      if (expectedRevision !== null && classificationMoveRevision(classification) !== expectedRevision) {
        throw titleChangedBeforeMove();
      }
      return this.start(classification, request, options);
    });
  }

  /** A repeated request for a completed move succeeds without effects, unless the title was changed again since. */
  isUnchangedSince(operation, classification) {
    const { completedRevision, classificationRevision, originalLibraryId, classificationStatus } = operation.plan;
    if (completedRevision) return classificationMoveRevision(classification) === completedRevision;
    return classificationMoveRevision({ ...classification, library_id: originalLibraryId,
      status: classificationStatus ?? null }) === classificationRevision;
  }

  async start(classification, { classificationId, targetLibraryId, correctedBy, batchItemId, recording }, options, replaced = null) {
    let operation, plan;
    try {
      plan = await this.prepare(classification, targetLibraryId, options);
      if (recording) plan = { ...plan, recording };
      options.signal?.throwIfAborted();
      operation = replaced
        ? await this.repository.replace(replaced, correctedBy, plan, batchItemId)
        : await this.repository.reserve(classificationId, targetLibraryId, correctedBy, plan, batchItemId);
    } catch (error) { throw replaced ? error : nothingStarted(error); }
    // Only the request which durably reserved the intent may start filesystem work.
    try { await this.adapter.moveFiles(plan, options); }
    catch (error) { return this.failed(operation, error); }
    try { return await this.resume(operation, options); }
    catch (error) { throw error.code === 'move_classification_changed' ? moveStopped('The move') : error; }
  }

  async prepare(classification, targetLibraryId, options) {
    try { return await this.adapter.prepare(classification, targetLibraryId, options); }
    catch (error) {
      if (error instanceof AppError || options.signal?.aborted) throw error;
      this.logger.warn('Reclassification move not started', { classificationId: classification.id, error: error.name, code: error.code });
      throw new AppError('Classifarr could not check this title in Radarr/Sonarr or its folder, so nothing was moved. Check the connection and the path mappings, then try again.',
        409, { code: 'move_not_started' });
    }
  }

  async resume(operation, options) {
    try {
      await this.repository.attempted(operation.id);
      const classification = await this.repository.classification(operation.classification_id);
      if (!classification || classificationMoveRevision(classification) !== operation.plan.classificationRevision) {
        throw moveBlocked('move_classification_changed', 'Classification changed or was removed during the move. Inspect history and actual placement before applying another correction.');
      }
      options.signal?.throwIfAborted();
      await this.adapter.reconcile(operation.plan, options);
      await this.repository.verified(operation.id);
      options.signal?.throwIfAborted();
      await this.repository.complete(operation);
      this.logger.info('Reclassification move reconciled', { operationId: operation.id, classificationId: operation.classification_id });
      // Without files there is nothing for a media server to find yet.
      if (operation.plan.contentDigest === NO_FILES) return this.result(operation, classification.title);
      // A scan is a best-effort notification, never evidence of file movement.
      try {
        const scan = await this.scan({ targetLibraryId: operation.target_library_id,
          originalLibraryId: operation.plan.originalLibraryId, newPath: operation.plan.newPath, oldPath: operation.plan.oldPath });
        if (scan?.success === false) this.logger.warn('Move completed; Plex scan will require a library refresh', { operationId: operation.id });
      } catch { this.logger.warn('Move completed; Plex scan will require a library refresh', { operationId: operation.id }); }
      return this.result(operation, classification.title);
    } catch (error) { return this.failed(operation, error); }
  }

  // Internal worker API: exact receipt only, never prepares or moves files.
  async recoverBatchItem({ operationId, batchItemId, classificationId, targetLibraryId, retry = false, signal }) {
    const historyId = canonicalDatabaseBigintId(classificationId);
    if (!historyId || typeof operationId !== 'string' || !OPERATION_ID.test(operationId)) {
      throw moveBlocked('move_journal_missing', 'The batch move receipt is invalid. Inspect the item and restore its recovery evidence before retrying.');
    }
    return this.exclusive(async options => {
      if (signal) options.signal = options.signal ? AbortSignal.any([signal, options.signal]) : signal;
      options.signal?.throwIfAborted();
      const operation = await this.repository.byId(operationId);
      if (!operation || canonicalDatabaseBigintId(operation.classification_id) !== historyId ||
          operation.target_library_id !== targetLibraryId) {
        throw moveBlocked('move_journal_missing', 'The batch move receipt is missing or mismatched. Inspect actual placement before retrying; no files were replayed.');
      }
      await this.repository.bind(operation, batchItemId);
      if (isGivenUpMove(operation)) {
        throw moveBlocked(GIVEN_UP_REASON, 'This move was given up, so this item cannot be finished. Skip it. To move the title after all, start a new move.');
      }
      if (operation.state === 'completed') {
        await this.repository.completeBatchReceipt(operation);
        return { status: 'completed' };
      }
      if (operation.state === 'needs_attention' && !retry) {
        throw moveBlocked('move_recovery_attention', 'The interrupted move needs inspection. Review its recovery status before retrying.');
      }
      if (!retry && new Date(operation.next_attempt_at).getTime() > Date.now()) return { status: 'waiting' };
      await this.resume(operation, options);
      return { status: 'completed' };
    });
  }

  async findMove(operationId) {
    const operation = await this.repository.byId(operationId);
    if (!operation) throw new NotFoundError('Move not found');
    return operation;
  }

  /** Goes on with an unfinished move, as a repeated request for the same library does. */
  async checkMoveAgain({ operationId }) {
    requireMoveId(operationId);
    let operation = await this.findMove(operationId);
    if (operation.state !== 'completed') {
      await this.executeReclassification({ classificationId: operation.classification_id, targetLibraryId: operation.target_library_id,
        correctedBy: operation.corrected_by, recording: operation.plan.recording ?? null, onlyMoveId: operation.id });
      operation = await this.findMove(operationId);
    }
    return { status: isGivenUpMove(operation) ? 'given_up' : 'completed' };
  }

  /**
   * Ends a move that cannot be finished. Classifarr looks once where the files are, saves what it saw and stops
   * checking. Files, Radarr/Sonarr, History and corrections stay as they are, and the title can be decided again.
   */
  async giveUpMove({ operationId, actor }) {
    requireMoveId(operationId);
    return this.exclusive(async () => {
      let row = await this.findMove(operationId), changed = false;
      if (row.state === 'completed' && !isGivenUpMove(row)) throw moveAlreadyCompleted();
      if (row.state !== 'completed') {
        // After a restart a move may be unfinished without anything being wrong with it.
        if (!row.reason_code) throw new AppError('Classifarr has not checked this move yet. Try again in a few minutes.', 409, { code: 'move_busy' });
        ({ row, changed } = await this.repository.giveUp(row, { actor, observed: await this.adapter.observe(row.plan) }));
      }
      const { at, by, stateBefore, reasonBefore, observed } = row.plan.givenUp;
      if (changed) {
        this.logger.info('Reclassification move given up', { operationId, classificationId: row.classification_id, stateBefore, reasonBefore, observed });
      }
      return { status: 'given_up', replayed: !changed, given_up: { at, by, state_before: stateBefore, reason_before: reasonBefore, observed } };
    });
  }

  listUnfinishedMoves() { return this.repository.listUnfinished(); }

  async failed(operation, error) {
    const blocked = error instanceof ValidationError && error.code?.startsWith('move_');
    const reason = blocked ? error.code : 'move_dependency_unavailable';
    // If the connection/lock was lost, this write fails closed; the original reservation remains.
    const updated = await this.repository.defer(operation, reason, blocked);
    const message = blocked ? error.message : describeUnconfirmed(updated);
    if (updated && operation.reason_code !== reason) {
      this.logger.warn('Reclassification move requires recovery', {
        operationId: operation.id, classificationId: operation.classification_id, reason, recovery: message,
      });
    }
    throw new AppError(`${message} Recovery reference: ${operation.id}.`, blocked ? 409 : 503,
      { code: reason, isOperational: true });
  }

  result(operation, title) {
    return { success: true, message: `Successfully moved "${title}" to new library`,
      details: { title, mediaType: operation.plan.mediaType, newPath: operation.plan.newPath,
        movedIn: operation.plan.mediaType === 'movie' ? 'radarr' : 'sonarr' },
      // Legacy response compatibility only; never promises automatic physical rollback.
      rollbackInfo: { executed: true, originalData: { libraryId: operation.plan.originalLibraryId, arrConfig: null } },
    };
  }

  async recoverDue() {
    try {
      return await this.exclusive(async options => {
        await this.repository.prune();
        const operation = await this.repository.due();
        if (!operation) return { status: 'idle' };
        try { await this.resume(operation, options); return { status: 'completed' }; }
        catch (error) {
          if (error instanceof AppError && error.code?.startsWith('move_')) return { status: 'deferred' };
          throw error;
        }
      });
    } catch (error) {
      if (error.code === 'move_busy') return { status: 'busy' };
      throw error;
    }
  }

  async previewReclassification(params) { return previewReclassification(params); }
}

export const reclassificationService = new ReclassificationService();
