/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { buildClassificationDestinationDecision } from '../../services/classificationDestinationDecision.mjs';
import { ClassificationRoutingMetadataPersistenceService } from '../../services/classificationRoutingMetadataPersistence.mjs';
import { applyPolicyManualCorrectionLifecycle } from '../../services/policyManualCorrectionExecutionLifecycle.mjs';
import { classificationMoveRevision } from '../../services/reclassificationMoveContract.mjs';
import { createReclassificationMoveRepository } from '../../services/reclassificationMoveRepository.mjs';

/**
 * Fills a test database with made-up History through the code that writes it in the server. A test that
 * replaces the database module must do that before it imports this file.
 */
export async function createPlacementHistory(db) {
  const moves = createReclassificationMoveRepository(db);
  const routing = new ClassificationRoutingMetadataPersistenceService({ db });

  const addLibrary = async (name, mediaType = 'movie') => (await db.query(
    'INSERT INTO libraries (name, external_id, media_type, is_active) VALUES ($1, $1, $2, true) RETURNING id', [name, mediaType])).rows[0].id;

  /** A History row as the server saves it. `decision: false` is one from before the decision was kept with it. */
  const save = async ({ libraryId, tmdbId = 1, mediaType = 'movie', title = 'Invented title', year = null, confidence = null,
    method = 'policy_auto', status = 'completed', days = 1, decision = true, metadata = {} }) => {
    const saved = decision && buildClassificationDestinationDecision({ metadata: { media_type: mediaType, tmdb_id: tmdbId }, method, status, libraryId });
    const { rows: [{ id }] } = await db.query(`INSERT INTO classification_history
        (title, tmdb_id, media_type, library_id, method, status, metadata, created_at, year, confidence)
      VALUES ($1, $2, $3, $4, $5, $6, $7, LOCALTIMESTAMP - $8::float8 * INTERVAL '1 day', $9, $10) RETURNING id`,
    [title, tmdbId, mediaType, libraryId, method, status, { ...metadata, classification_details: { destination_decision: saved || null } },
      days, year, confidence]);
    return id;
  };
  const place = async (options) => {
    const id = await save(options);
    await routing.persist({ classificationId: id, routing: 'routed', status: 'routed' });
    return id;
  };
  const setStatus = (id, status) => db.query('UPDATE classification_history SET status = $2 WHERE id = $1', [id, status]);

  /** Reserves a move. Its files are not moved yet. */
  const startMove = async (id, target) => {
    const classification = await moves.classification(id);
    return moves.reserve(id, target, 'operator', { mediaType: classification.media_type, configId: 1, remoteId: id,
      originalLibraryId: classification.library_id, localOldPath: `/old/${id}`, localNewPath: `/new/${id}`,
      classificationRevision: classificationMoveRevision(classification) });
  };
  /** What moving the files and recording it leaves behind. */
  const move = async (id, target) => moves.complete(await startMove(id, target));
  /** What recording a correction without a move leaves behind. */
  const correct = (id, target) => db.withTransaction(async (client) => {
    const recorded = await applyPolicyManualCorrectionLifecycle({ client, classificationId: id, destinationLibraryId: target, actorId: 'operator' });
    if (recorded.ok !== true) throw new Error(`correction refused: ${JSON.stringify(recorded)}`);
  });
  const clear = async () => {
    for (const table of ['task_queue', 'policy_feedback_log', 'reclassification_move_operations', 'classification_history', 'libraries']) {
      await db.query(`DELETE FROM ${table}`); // sql-interpolation: the fixed list above
    }
  };
  return { addLibrary, save, place, setStatus, startMove, move, correct, clear, moves, routing };
}
