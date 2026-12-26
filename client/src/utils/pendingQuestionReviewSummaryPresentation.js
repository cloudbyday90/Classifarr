/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 */

import { isHeldPlacementRecommendation } from './policyQuestionRecommendationPresentation'

function boundedString(value, maximumLength = 160) {
  if (typeof value !== 'string') return null

  const normalized = value.replace(/[\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim()
  return normalized && normalized.length <= maximumLength ? normalized : null
}

/** Where the destination comes from. A card that already says why it asks leaves out what held the title. */
function describeRecommendation(destinationName, recommendation, reasonShown) {
  if (isHeldPlacementRecommendation(recommendation)) {
    const held = recommendation.why_not_automatic.reason_id === 'library_tie_rule'
      ? `Your rule chooses ${destinationName}.`
      : `Classifarr was going to place this in ${destinationName}.`
    return reasonShown
      ? { review_label: 'Why this library', review_message: held }
      : { review_label: 'Why this needs your review', review_message: `${held} ${recommendation.why_not_automatic.message}` }
  }
  return {
    review_label: 'Why this needs your review',
    review_message: reasonShown ? null
      : `Classifarr recommends ${destinationName}, but this review has not authorized an automatic route.`,
  }
}

/**
 * Creates concise, local-only copy for a pending routing review. It accepts
 * only the normalized destination name and action availability; policy,
 * provider, retrieval, and model text stay outside this summary.
 */
export function getPendingQuestionReviewSummaryPresentation({
  destination,
  recommendation = null,
  canConfirmDestination = false,
  canChangeDestination = false,
  reasonShown = false,
} = {}) {
  const destinationName = boundedString(destination?.library_name)

  if (!destinationName) {
    const policyName = boundedString(recommendation?.policy_destination?.library_name)
    const advisoryName = boundedString(recommendation?.advisory_destination?.library_name)
    return {
      heading: 'Choose a destination',
      destination_label: policyName ? 'Policy candidate' : 'Recommended destination',
      destination: policyName || 'No destination is recommended yet.',
      review_label: 'Why this needs your review',
      review_message: reasonShown ? null : recommendation?.why_not_automatic?.reason_id === 'advisory_disagreement' && policyName && advisoryName
        ? `Policy evidence points to ${policyName}; the AI comparison suggests ${advisoryName}. Choose the destination for this item.`
        : recommendation?.why_not_automatic?.message || 'The available policy evidence does not identify one destination that can be routed automatically.',
      action_label: 'What to do',
      action_message: canConfirmDestination || canChangeDestination
        ? 'Choose the destination that should receive this item.'
        : 'Retry classification to rebuild this review from the current policy state.',
    }
  }

  return {
    heading: 'Recommendation',
    destination_label: 'Recommended destination',
    destination: destinationName,
    ...describeRecommendation(destinationName, recommendation, reasonShown),
    action_label: 'What to do',
    action_message: canConfirmDestination
      ? `Confirm ${destinationName} to route this item, or choose a different destination.`
      : canChangeDestination
        ? 'Choose a destination to continue. The current recommendation is not available to confirm.'
        : 'Retry classification to rebuild this review from the current policy state.',
  }
}
