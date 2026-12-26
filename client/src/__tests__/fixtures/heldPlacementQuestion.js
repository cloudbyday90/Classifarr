/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { QUESTIONS_BEFORE_HELD_RECOMMENDATION } from '../../../../server/src/__tests__/fixtures/questionsBeforeHeldRecommendation.mjs'
import { buildPlacementQuestionReason } from '../../../../server/src/services/placementQuestionContents.mjs'
import { buildPolicyRuntimeQuestionAnswerContract } from '../../../../server/src/services/policyRuntimeQuestionAnswerContract.mjs'

/**
 * An entry of the waiting list for a title that was held for a library, as the server sends it. With `scored`, the policy
 * scores lead with the first library.
 */
export function heldTitle({ libraryId = 3, holdReason = 'library_paused', scored = false, withReason = true } = {}) {
  const { row } = QUESTIONS_BEFORE_HELD_RECOMMENDATION[scored ? 'paused_with_a_clear_score' : 'paused_without_a_score']
  const item = { ...row, id: String(row.id), policy_question_stale: false, metadata: { classification_details: {
    ...row.metadata.classification_details, routing: holdReason, held_recommendation: { version: 1, libraryId, holdReason } } } }
  const answer = buildPolicyRuntimeQuestionAnswerContract({ classification: item, question: row.policy_question })
  return { ...item, confidence: Number(row.confidence), policy_question_answer: answer,
    policy_question_reason: withReason ? buildPlacementQuestionReason({ classification: item, answerContract: answer }) : null }
}
