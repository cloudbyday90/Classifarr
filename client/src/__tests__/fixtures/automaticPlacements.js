/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

export const SHELVES = [
  { id: 1, name: 'Fixture Attic', media_type: 'movie', is_active: true },
  { id: 2, name: 'Fixture Cellar', media_type: 'movie', is_active: true },
  { id: 3, name: 'Fixture Den', media_type: 'movie', is_active: true },
  { id: 4, name: 'Fixture Closed', media_type: 'movie', is_active: false },
  { id: 5, name: 'Fixture Stage', media_type: 'tv', is_active: true },
]

/** A title that Classifarr placed on its own, as the server lists it. */
export const placedTitle = (id, change = {}) => ({
  classification_id: String(id), title: `Invented title ${id}`, year: 2024, media_type: 'movie', placed_at: '2026-03-01T12:00:00Z',
  library: { id: 1, name: 'Fixture Attic' }, state: 'unreviewed', days_left: 9, corrected_to: null, move: 'none', score: 91,
  contents: null, unreadable_limit: [], ...change,
})

export function placementList(items, change = {}) {
  const counts = { unreviewed: 0, right: 0, corrected: 0, aged: 0 }
  for (const { state } of items) counts[state]++
  return { version: 'automatic_placements.v1', review_days: 14, counts, items, next: null, ...change }
}

export const pausedLibrary = (id, name, change = {}) => ({
  library_id: id, library_name: name, media_type: 'movie', paused: true, corrected: 3, placements: 20, resumed_at: null, ...change,
})
export const pauseList = libraries => ({ version: 'placement_pauses.v1', limit: { corrected: 2, of: 20 }, libraries })

/** A failed request as axios reports it. Without a status, no answer arrived. */
export function failure(status, data = {}) {
  const error = new Error('Request failed')
  if (status) error.response = { status, data }
  return error
}
