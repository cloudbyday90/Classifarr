/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

export const moveId = number => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`

/** A move that did not finish, as the server lists it. */
export const unfinishedMove = (number, change = {}) => ({
  id: moveId(number), state: 'needs_attention', reason_code: 'move_source_remains', attempts: 3, created_at: '2026-03-01T12:00:00Z',
  updated_at: '2026-03-02T12:00:00Z', next_attempt_at: null, classification_id: String(number), media_type: 'movie',
  title: `Invented title ${number}`, year: 2024, source_library: 'Movies', target_library: 'Movies 4K',
  old_folder: `/media/movies/Invented title ${number} (2024)`, new_folder: `/media/movies-4k/Invented title ${number} (2024)`, ...change,
})

/** One that Classifarr still checks by itself. */
export const waitingMove = (number, change = {}) => unfinishedMove(number, {
  state: 'moving', reason_code: 'move_dependency_unavailable', next_attempt_at: '2026-03-02T13:00:00Z', ...change,
})

export const moveList = (items, total = items.length) => ({ version: 'unfinished_moves.v1', total, items })

export const givenUp = (observed = { oldFolder: 'present', newFolder: 'absent', arr: 'old_folder' }, change = {}) => ({
  status: 'given_up', replayed: false, given_up: { at: '2026-03-03T12:00:00Z', by: 'operator', state_before: 'needs_attention',
    reason_before: 'move_source_remains', observed }, ...change,
})
