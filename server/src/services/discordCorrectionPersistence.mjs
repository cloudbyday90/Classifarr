/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { recordClassificationCorrection } from './classificationCorrectionWriter.mjs';
import { getDiscordCompletedControlRefusal } from './discordCompletedControlAdmission.mjs';
import { hasStoppedMove, hasUnfinishedMove, MOVE_IN_PROGRESS_MESSAGE } from './reclassificationMoveRepository.mjs';
import { safeParseJsonObject } from '../utils/classificationRetryPayloads.mjs';

/**
 * No Discord or routing I/O inside the transaction. A title that was sent to Radarr/Sonarr is returned with
 * `move: true` and nothing written: its files have to move with the correction, which the move action does.
 * `recordOnly: true` says that an earlier move of the title stopped. Its files may be in either folder, so the
 * correction is saved and the title must not be sent.
 */
export async function persistDiscordCorrection(db, outcomeService, { classificationId, newLibraryId, actor, binding }) {
  return db.withTransaction(async client => {
    const { rows: [classification] } = await client.query(
      'SELECT * FROM classification_history WHERE id = $1 FOR UPDATE', [classificationId]);
    if (!classification) return { message: 'Classification not found' };
    const refusal = await getDiscordCompletedControlRefusal(client, classification, binding);
    if (refusal) return { message: refusal };
    const { rows: [library] } = await client.query(
      'SELECT name, media_type, is_active FROM libraries WHERE id = $1 FOR SHARE', [newLibraryId]);
    if (!library) return { message: 'Library not found' };
    if (!library.is_active || !['movie', 'tv'].includes(classification.media_type) ||
        library.media_type !== classification.media_type) return { message: 'Library is inactive or has an incompatible media type' };
    if (Number(classification.library_id) === Number(newLibraryId)) {
      return { message: '\u2705 Already processed \u2014 no changes made.' };
    }
    if (safeParseJsonObject(classification.metadata).classification_details?.routing === 'routed') {
      return { move: true, classification, newLibraryName: library.name };
    }
    if (await hasUnfinishedMove(client, classificationId)) return { message: MOVE_IN_PROGRESS_MESSAGE };
    const recordOnly = await hasStoppedMove(client, classificationId);
    await client.query(`UPDATE classification_history
      SET library_id = $1, library_name = $2, status = 'corrected',
          clarification_status = 'resolved', pending_reason = NULL, clarification_response = $4
      WHERE id = $3`, [newLibraryId, library.name, classificationId, JSON.stringify({
      corrected_library_id: newLibraryId, corrected_library_name: library.name,
      corrected_by: actor, corrected_at: new Date().toISOString(),
    })]);
    await recordClassificationCorrection(client, { classification,
      originalLibraryId: classification.library_id, destinationLibraryId: newLibraryId, correctedBy: actor });
    const outcomeRecord = await outcomeService.recordOutcome(classificationId, {
      type: 'corrected', source: 'discord_correction', actor,
      final_library_id: newLibraryId, final_library_name: library.name,
    }, { client });
    if (outcomeRecord.updated !== true) throw new Error('discord_correction_outcome_not_recorded');
    return { classification, newLibraryName: library.name, outcomeRecord, recordOnly };
  });
}
