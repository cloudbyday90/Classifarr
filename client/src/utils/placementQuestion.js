/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

const REASON_VERSION = 'placement_question_reason.v1'
const DAY_MS = 86_400_000

const NOT_COMPARED = Object.freeze({
  hard_limit: 'Not compared: a limit of this library rules the title out.',
  hard_limit_unknown: 'Not compared: a limit could not be checked.',
  avoid_rule: 'Not compared: a rule of yours avoids it.',
  rules_not_valid: 'Not compared: its rules could not be read.',
  not_evaluated: 'Not compared: its rules could not be checked.',
})
const COMPARISON_STATES = Object.freeze({
  waiting: 'Comparing with your libraries…',
  none: 'Not compared with your libraries.',
})

const texts = facts => (Array.isArray(facts) ? facts : []).map(({ text }) => text).filter(Boolean)

/** Why the server asks about this title, or null for a card that is shown without it. The screen never works one out. */
export function placementQuestionReason(item) {
  const reason = item?.policy_question_reason
  return reason?.version === REASON_VERSION && reason.headline ? reason : null
}

/** Two libraries whose contents don't tell them apart. A rule can answer such a question from then on. */
export const isAboutLibrariesAlike = item => placementQuestionReason(item)?.reason === 'not_separable'

/** What speaks for and against each library, in the order of the server. Libraries never change places here. */
export function placementComparison(reason, labels) {
  const candidates = Array.isArray(reason?.candidates) ? reason.candidates : []
  const libraries = candidates.map(candidate => ({
    id: candidate.library_id,
    name: labels.get(String(candidate.library_id)),
    share: typeof candidate.share === 'number' ? `${candidate.share} of 100 by scoring from library contents` : null,
    notCompared: candidate.not_compared ? NOT_COMPARED[candidate.not_compared] ?? 'Not compared.' : null,
    supports: texts(candidate.supports),
    against: texts(candidate.against),
  }))
  for (const library of libraries) library.isKnown = Boolean(library.share || library.notCompared || library.supports.length || library.against.length)
  return { state: COMPARISON_STATES[reason?.score_state] ?? null, separating: reason?.separating || null,
    libraries: libraries.some(({ isKnown }) => isKnown) ? libraries : [] }
}

/** How long a question has been waiting, or null when that is not known. */
export function waitingAge(item, now = Date.now()) {
  const since = item?.waiting_since ? new Date(item.waiting_since).getTime() : Number.NaN
  if (!Number.isFinite(since)) return null
  const days = Math.floor((now - since) / DAY_MS)
  if (days < 1) return 'Waiting since today'
  return days === 1 ? 'Waiting 1 day' : `Waiting ${days} days`
}
