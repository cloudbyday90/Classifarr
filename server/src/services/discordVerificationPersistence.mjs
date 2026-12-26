/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { safeParseJsonObject } from '../utils/classificationRetryPayloads.mjs';
import { readReviewRefusal, REVIEW_REFUSALS, saveReview } from './automaticPlacementReview.mjs';
import { DISCORD_COMPLETED_BUTTON_REQUIRED, getDiscordCompletedControlRefusal } from './discordCompletedControlAdmission.mjs';
import { hasStoppedMove } from './reclassificationMoveRepository.mjs';

const ALREADY_PROCESSED = '\u2705 Already processed \u2014 no changes made.';

/**
 * `sent` says that the title already went to Radarr/Sonarr with this library, so nothing is left to send. `recordOnly`
 * says that it must not be sent: an earlier move of it stopped, so its files may be in either folder.
 */
export async function persistDiscordVerification(db, outcomeService, { classificationId, actor, binding }) {
  return db.withTransaction(async client => {
    const { rows: [classification] } = await client.query(
      'SELECT * FROM classification_history WHERE id = $1 FOR UPDATE', [classificationId],
    );
    if (!classification) return { message: 'Classification not found' };
    const refusal = await getDiscordCompletedControlRefusal(client, classification, binding);
    if (refusal) return { message: refusal };
    const sent = safeParseJsonObject(classification.metadata).classification_details?.routing === 'routed';
    // A title that was sent without this routing value is one whose question an operator answered.
    if (classification.status === 'verified' || (classification.status === 'routed' && !sent)) return { message: ALREADY_PROCESSED };
    if (!['completed', 'routed'].includes(classification.status) || classification.library_id == null) {
      return { message: DISCORD_COMPLETED_BUTTON_REQUIRED };
    }
    const blocked = await readReviewRefusal(client, classificationId);
    if (blocked === 'move_in_progress' || (sent && blocked)) return { message: REVIEW_REFUSALS[blocked] };

    await saveReview(client, outcomeService, { classificationId, source: 'discord_verification', actor,
      library: { id: classification.library_id, name: classification.library_name } });
    return { classification, sent, recordOnly: !sent && await hasStoppedMove(client, classificationId) };
  });
}
