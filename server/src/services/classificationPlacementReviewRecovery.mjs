/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { ClassificationPendingDecisionLifecycleService, readSavedDecisionIdentity } from './classificationPendingDecisionLifecycleService.mjs';
import { recommendHeldLibrary } from './heldPlacementRecommendation.mjs';
import { isRememberedPlacementMethod } from './rememberedPlacementReceipt.mjs';

const WAIT_FOR_ANSWER_SQL = `
    UPDATE classification_history
    SET status = 'awaiting_decision', library_id = NULL, library_name = NULL,
        pending_reason = $1, policy_question = $2::jsonb,
        metadata = COALESCE(jsonb_set(metadata, '{classification_details,held_recommendation}', $5::jsonb), metadata)
    WHERE id = $3 AND method = $4 AND `;

/** Thrown to undo what was replaced for a question that is not asked after all. It never leaves this file. */
class PlacementAlreadyDecided extends Error {}

/**
 * Makes a title that looked finished wait for an answer. A title has one open question, so an earlier one, asked for
 * another request of it, is replaced in the same transaction.
 */
async function askInsteadOfPlacing({ classificationId, metadata, values }, db) {
  try {
    await new ClassificationPendingDecisionLifecycleService({ db }).persist({
      status: 'awaiting_decision', identity: await readSavedDecisionIdentity(db, { classificationId, metadata }),
      insert: async (client) => {
        const saved = await (client ?? db).query(`${WAIT_FOR_ANSWER_SQL}status = 'completed'`, values); // sql-interpolation: fixed condition
        if (saved?.rowCount !== 1) throw new PlacementAlreadyDecided();
        return classificationId;
      },
    });
    return true;
  } catch (error) {
    if (error instanceof PlacementAlreadyDecided) return false;
    throw error;
  }
}

/**
 * A proposed placement that was not sent must return to the normal review queue, not look
 * completed. That covers a remembered placement that was stopped, any result held because
 * "ask before every placement" was switched on while it was in progress, and one whose
 * library was chosen before something else held it: `heldFor` tells the operator what.
 */
export async function restorePlacementReview({ classificationId, metadata, result, reason = null, heldFor = null },
  { db, ensureDecisionQuestion, notifyWaiting = null }) {
  if (!result || result.needs_clarification || result.needs_retry) return;
  const askFirst = reason === 'confirmation_required';
  if (!askFirst && !heldFor && !isRememberedPlacementMethod(result.method)) return;
  const buildQuestion = () => ensureDecisionQuestion({ metadata, result, policyResult: result.policyResult,
    libraries: result.libraries || [], ragContext: result.ragContext || null });
  // The setting alone explains this hold, so let the question say so before asking for clarification.
  if (askFirst) await buildQuestion();
  // Saved with the question, because it is part of what an answer is checked against.
  const heldRecommendation = recommendHeldLibrary({ holdReason: reason, result, metadata });
  if (!result.needs_clarification) {
    result.needs_clarification = true;
    await buildQuestion();
  }
  // The question is worded as if the evidence were weak. That is not why this one is asked.
  if (heldFor) result.pending_reason = heldFor;
  if (!classificationId) return;
  const values = [result.pending_reason || 'Confirmation required',
    JSON.stringify(result.policy_question || result.clarification || null), classificationId, result.method,
    heldRecommendation && JSON.stringify(heldRecommendation)];
  // A title below the general confidence was saved as waiting, and announced, but without a question.
  const waiting = await db.query(`${WAIT_FOR_ANSWER_SQL}status = 'awaiting_decision' AND policy_question IS NULL`, values); // sql-interpolation: fixed condition
  if (waiting?.rowCount === 1) return;
  if (await askInsteadOfPlacing({ classificationId, metadata, values }, db)) {
    await notifyWaiting?.(classificationId, metadata?.title, values[0], metadata?.media_type);
  }
}
