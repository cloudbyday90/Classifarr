/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { REASON_EXAMPLES, contentsRecord } from '../../../../server/src/__tests__/fixtures/placementQuestion.mjs'
import { buildPlacementQuestionReason } from '../../../../server/src/services/placementQuestionContents.mjs'
import { SELECTED_LIBRARY_PENDING_REASONS } from '../../../../server/src/services/classificationSelectedLibrary.mjs'

export { REASON_EXAMPLES, contentsRecord }
export const TITLE = 'Invented title'
export const NAMES = ['Fixture Attic', 'Fixture Cellar', 'Fixture Den', 'Fixture Eaves']

const action = (id, scope) => ({ id, available: true, destination_required: scope !== 'none', destination_scope: scope })

/** An answer contract in the shape that the server sends, for the libraries 1, 2, 3 and so on. */
export function answerFor({ names = NAMES.slice(0, 2), leading = 1, title = TITLE, id = '41' } = {}) {
  const destinations = names.map((library_name, index) => ({ library_id: index + 1, library_name }))
  const chosen = destinations.find(({ library_id }) => library_id === leading) ?? null
  return {
    version: 'policy.runtime_question_answer.v1', fingerprint: `fingerprint-${id}`, freshness: { status: 'current', reason: null },
    candidate_item: { classification_id: id, title, media_type: 'movie' },
    question: { type: 'runtime_question', text: 'Choose a destination.', why_uncertain: 'An older text about the reason.' },
    candidate_destinations: destinations,
    recommendation: { version: 'policy.runtime_question_recommendation_presentation.v2',
      status_id: chosen ? 'leading_candidate_available' : 'manual_destination_selection_required',
      leading_destination: chosen && { ...chosen, evidence_score: 72 }, policy_destination: { ...(chosen ?? destinations[0]), evidence_score: 72 },
      advisory_destination: null, alternative_candidate_count: destinations.length - (chosen ? 1 : 0),
      why_not_automatic: { reason_id: 'missing_identity_evidence', message: 'An older text about the evidence.' } },
    decision_summary: { version: 'policy.runtime_question_decision_presentation.v1', deterministic: {
      status_id: chosen ? 'confirmation_required' : 'destination_selection_required', destination: chosen ?? destinations[0], score: 72,
      review_threshold: 60, automatic_threshold: 85, message: 'An older text about the decision.', evidence: [], additional_safety_gates: [],
      safety_gate: null } },
    allowed_actions: [action('confirm_destination', 'candidate_destinations'), action('change_destination', 'active_matching_media_type'),
      action('route_not_applicable', 'active_matching_media_type'), action('retry_classification', 'none')],
  }
}

/** The reason that the server builds for that contract. `input` is one of REASON_EXAMPLES, or null for no result yet. */
export function reasonFor(input, { answer = answerFor(), names = NAMES } = {}) {
  const { hold = null, contents = null, learned = null, decision = null } = input ?? {}
  const pending = hold === 'destination_unavailable' ? SELECTED_LIBRARY_PENDING_REASONS.NOT_VERIFIED : 'Manual review required'
  return buildPlacementQuestionReason({ answerContract: answer, contents, learned,
    classification: { pending_reason: pending, metadata: { classification_details: { routing: hold, contents_decision: decision } } },
    libraryNames: new Map([...names.map((name, index) => [index + 1, name]), [9, 'Fixture Vault']]) })
}

/** A score that is still being worked out. */
export const WAITING = Object.freeze({ contents: { status: 'pending', reasonCode: null, request: { candidates: [], excluded: [] }, result: null } })

/** An entry of the waiting list. */
export function waitingTitle({ id = '41', title = TITLE, names, leading, input = null, reason, waitingSince, ...change } = {}) {
  const answer = answerFor({ id, title, ...(names && { names }), ...(leading !== undefined && { leading }) })
  return { id, title, year: 2024, media_type: 'movie', confidence: 72, policy_question: { question: 'An older question' },
    policy_question_stale: false, policy_question_answer: answer, ...(waitingSince && { waiting_since: waitingSince }),
    policy_question_reason: reason === undefined ? reasonFor(input, { answer, ...(names && { names }) }) : reason, ...change }
}
