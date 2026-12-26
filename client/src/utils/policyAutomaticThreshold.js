/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/** The values a policy can be given in the app. The server accepts lower ones, but never places a title below 70 without asking. */
export const AUTOMATIC_THRESHOLD_MIN = 70
export const AUTOMATIC_THRESHOLD_MAX = 95

/**
 * Why this threshold cannot be saved, or ''. A saved value that nobody changed can always stay, whatever it is.
 *
 * @param {{ value: number | null, saved: number | null, confirmationThreshold?: number | null }} input
 *   `confirmationThreshold` is the lower threshold of the same policy, which the server does not accept above this one
 */
export function findAutomaticThresholdProblem({ value, saved, confirmationThreshold = null }) {
  if (value === saved) return ''
  if (!Number.isInteger(value) || value < AUTOMATIC_THRESHOLD_MIN || value > AUTOMATIC_THRESHOLD_MAX) {
    return `Choose a whole number from ${AUTOMATIC_THRESHOLD_MIN} to ${AUTOMATIC_THRESHOLD_MAX}.`
  }
  return value < confirmationThreshold
    ? `Choose ${confirmationThreshold} or higher. This policy asks for a confirmation from ${confirmationThreshold}, and that value cannot be the higher one.`
    : ''
}

/** What is unusual about the threshold that is saved now, or ''. */
export function describeSavedAutomaticThreshold(saved) {
  if (saved === null) return 'No value is saved. Until you choose one, Classifarr asks about every title that it scores for this library.'
  if (saved < AUTOMATIC_THRESHOLD_MIN) {
    return `The saved value is ${saved}. It is kept until you change it, but Classifarr always asks about a title that scores below ${AUTOMATIC_THRESHOLD_MIN}.`
  }
  return saved > AUTOMATIC_THRESHOLD_MAX ? `The saved value is ${saved}. It is kept until you change it.` : ''
}

/**
 * What the server says about the threshold of one policy, or null when it could not read it.
 *
 * @typedef {object} PolicyAutomaticThreshold
 * @property {number | null} policy the policy's own threshold
 * @property {number | null} settings the threshold in Settings
 * @property {number | null} automatic the one that counts; null when either is unknown, and then every title is asked about
 * @property {number | null} confirmation from which score the policy asks for a confirmation
 * @property {number | null} revision what a change must name for a policy with a stored purpose; null for an older policy
 */

/**
 * What the operator must know beside the policy's own threshold, or ''.
 *
 * @param {PolicyAutomaticThreshold | null} threshold
 */
export function describeCountingThreshold(threshold) {
  if (!threshold) return 'Classifarr could not read this value.'
  const { policy, settings } = threshold
  if (policy === null) return describeSavedAutomaticThreshold(null)
  if (settings === null) return 'The threshold in Settings is missing. Until it is saved, Classifarr asks about every title that it scores.'
  return settings > policy && settings >= AUTOMATIC_THRESHOLD_MIN
    ? `Settings asks for ${settings}%, so ${settings}% counts.`
    : describeSavedAutomaticThreshold(policy)
}
