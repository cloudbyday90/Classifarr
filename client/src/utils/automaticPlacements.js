/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

const MOVE_TEXTS = Object.freeze({
  in_progress: 'Move in progress',
  needs_attention: 'Move needs attention',
  stopped: 'An earlier move stopped',
})
/** While a move is unfinished, the title can neither be marked right nor be moved again. */
const OPEN_FOR_REVIEW = ['none', 'stopped']
const WITHOUT_REVIEW = ['unreviewed', 'aged']

/** The choices of the filter, with how many titles each one has. */
export function placementFilters(counts) {
  const all = Object.values(counts ?? {}).reduce((sum, count) => sum + count, 0)
  return [
    { value: '', label: `All (${all})` },
    { value: 'unreviewed', label: `Not reviewed (${counts?.unreviewed ?? 0})` },
    { value: 'right', label: `Marked right (${counts?.right ?? 0})` },
    { value: 'corrected', label: `Moved (${counts?.corrected ?? 0})` },
    { value: 'aged', label: `Now used as an example (${counts?.aged ?? 0})` },
  ]
}

function describeReview({ state, days_left: daysLeft, corrected_to: movedTo }, labels) {
  if (state === 'right') return 'Marked right'
  if (state === 'corrected') return movedTo ? `Moved to ${labels.get(String(movedTo.id))}` : 'Moved to another library'
  if (state === 'aged') return 'Not reviewed · now used as an example'
  return `Not reviewed · used as an example in ${daysLeft === 1 ? '1 day' : `${daysLeft} days`}`
}

/** What a row says about its title, and what can be done with it. */
export function describePlacement(placement, labels) {
  const open = OPEN_FOR_REVIEW.includes(placement.move)
  return {
    library: labels.get(String(placement.library.id)),
    // The review of a title that is being moved is about to change, so only the move counts then.
    states: [open ? describeReview(placement, labels) : null, MOVE_TEXTS[placement.move]].filter(Boolean),
    notes: (placement.unreadable_limit ?? []).map(({ library_id: id }) => `${labels.get(String(id))} was not considered: a limit could not be checked.`),
    canMarkRight: open && WITHOUT_REVIEW.includes(placement.state),
    canMove: open,
  }
}

/** Every library that the rows name. */
export const librariesOfPlacements = placements => placements.flatMap(({ library, corrected_to: movedTo, unreadable_limit: skipped }) =>
  [library, ...(movedTo ? [movedTo] : []), ...(skipped ?? [])])
