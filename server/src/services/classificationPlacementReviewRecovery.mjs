/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { isRememberedPlacementMethod } from './rememberedPlacementReceipt.mjs';

/**
 * A proposed placement that was not sent must return to the normal review queue, not look
 * completed. That covers a remembered placement that was stopped, and any result held because
 * "ask before every placement" was switched on while it was in progress.
 */
export async function restorePlacementReview({ classificationId, metadata, result, reason = null }, { db, ensureDecisionQuestion }) {
  if (!result || result.needs_clarification || result.needs_retry) return;
  const askFirst = reason === 'confirmation_required';
  if (!askFirst && !isRememberedPlacementMethod(result.method)) return;
  const buildQuestion = () => ensureDecisionQuestion({ metadata, result, policyResult: result.policyResult,
    libraries: result.libraries || [], ragContext: result.ragContext || null });
  // The setting alone explains this hold, so let the question say so before asking for clarification.
  if (askFirst) await buildQuestion();
  if (!result.needs_clarification) {
    result.needs_clarification = true;
    await buildQuestion();
  }
  if (!classificationId) return;
  await db.query(`
    UPDATE classification_history
    SET status = 'awaiting_decision', library_id = NULL, library_name = NULL,
        pending_reason = $1, policy_question = $2::jsonb
    WHERE id = $3 AND method = $4 AND status = 'completed'
  `, [result.pending_reason || 'Confirmation required',
    JSON.stringify(result.policy_question || result.clarification || null), classificationId, result.method]);
}
