/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

const MEDIA_TYPES = Object.freeze({ movie: 'Movies', tv: 'TV' })

const readId = library => String(library.library_id ?? library.id)
const readName = library => String(library.library_name ?? library.name ?? '').trim()

/**
 * What to call each of these libraries on the screen. Two libraries may have the same name, for example on two servers,
 * and then the name alone does not say which one a button means. Only those also get their number.
 *
 * @param {Array<{ id?: number, name?: string, library_id?: number, library_name?: string | null }>} libraries all that
 *   the operator could mean, not only the ones that are shown. For one that is there twice, the last name counts
 * @returns {Map<string, string>} by the ID as text
 */
export function libraryLabels(libraries) {
  const names = new Map(libraries.map(library => [readId(library), readName(library)]))
  const uses = new Map()
  for (const name of names.values()) uses.set(name, (uses.get(name) ?? 0) + 1)
  return new Map([...names].map(([id, name]) => {
    if (!name) return [id, `Library #${id}`]
    return [id, uses.get(name) > 1 ? `${name} (#${id})` : name]
  }))
}

/**
 * The same where libraries for movies and for TV are listed together. They are never mixed up for a title, so they are
 * compared apart, and a name that both have also gets the word for its media type.
 *
 * @param {Array<{ id?: number, name?: string, library_id?: number, library_name?: string | null, media_type: string }>} libraries
 * @returns {Map<string, string>} by the ID as text
 */
export function libraryLabelsAcrossTypes(libraries) {
  const latest = [...new Map(libraries.map(library => [readId(library), library])).values()]
  const labels = new Map([...new Set(latest.map(library => library.media_type))]
    .flatMap(type => [...libraryLabels(latest.filter(library => library.media_type === type))]))
  const typesOfName = new Map()
  for (const library of latest) typesOfName.set(readName(library), new Set(typesOfName.get(readName(library))).add(library.media_type))
  return new Map(latest.map((library) => {
    const label = labels.get(readId(library)), type = MEDIA_TYPES[library.media_type]
    return [readId(library), type && typesOfName.get(readName(library)).size > 1 ? `${label} (${type})` : label]
  }))
}