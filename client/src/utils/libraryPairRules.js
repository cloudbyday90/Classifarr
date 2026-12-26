/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { libraryLabelsAcrossTypes } from './libraryLabels'

const ALWAYS = 'always', BY_REQUEST_QUALITY = 'by_request_quality'
/** Said behind the names of a pair. A library is often called what its media type is called. */
const KINDS = Object.freeze({ movie: 'movie libraries', tv: 'TV libraries' })
/** Without a rule Classifarr asks which of the two libraries a title belongs to. */
export const KEEP_ASKING = 'ask'

const toChoice = (rule, chosenLibraryId) => `${rule}:${chosenLibraryId}`

/** What the server needs for a choice, or null for no rule. */
export function readChoice(choice) {
  if (choice === KEEP_ASKING) return null
  const [rule, chosenLibraryId] = choice.split(':')
  return { rule, chosenLibraryId: Number(chosenLibraryId) }
}

const isRule = value => value === null || (typeof value?.id === 'string' && [ALWAYS, BY_REQUEST_QUALITY].includes(value.rule) &&
  Number.isInteger(value.chosenLibraryId))
const isPair = value => value?.libraryIds?.length === 2 && value.libraryIds.every(Number.isInteger) && value.names?.length === 2 &&
  value.names.every(name => typeof name === 'string') && Object.hasOwn(KINDS, value.mediaType ?? '') &&
  [true, false, null].includes(value.notSeparable) && (value.pairLevel === null || Number.isFinite(value.pairLevel)) &&
  isRule(value.rule) && (value.rule === null || value.libraryIds.includes(value.rule.chosenLibraryId))

/** The pairs as the server lists them, or null when they can't be read. */
export const readLibraryPairs = value => (Array.isArray(value?.pairs) && value.pairs.every(isPair) ? value.pairs : null)

export const pairKey = ({ libraryIds }) => libraryIds.join(':')

/** The first that holds. Null when the rule is used as it is, provided that its libraries are turned on. */
function describeState({ notSeparable, pairLevel, rule }) {
  if (notSeparable === false) return 'No longer needed: the last test can tell these two libraries apart, so this rule is not used.'
  if (notSeparable === null) {
    return "This rule is not used now, because there is no current test of these two libraries. The test runs by itself, but only for active libraries."
  }
  if (pairLevel !== null) return null
  return `Classifarr will keep asking for now${rule ? ', also with this rule' : ', whatever you choose'}. A rule only chooses between these two libraries. ` +
    "First the test has to show that Classifarr reliably recognizes the titles that belong in one of them, and it doesn't show that yet."
}

/** Each pair with everything that the page shows about it. Libraries with the same name also get their number. */
export function describeLibraryPairs(pairs) {
  const labels = libraryLabelsAcrossTypes(pairs.flatMap(({ libraryIds, names, mediaType }) =>
    libraryIds.map((id, index) => ({ id, name: names[index], media_type: mediaType }))))
  return pairs.map((pair) => {
    const [a, b] = pair.libraryIds.map(id => ({ id, label: labels.get(String(id)) }))
    const choices = [
      { value: KEEP_ASKING, label: 'Keep asking me' },
      { value: toChoice(ALWAYS, a.id), label: `Always ${a.label}` },
      { value: toChoice(ALWAYS, b.id), label: `Always ${b.label}` },
      { value: toChoice(BY_REQUEST_QUALITY, a.id), label: `4K requests to ${a.label}, standard requests to ${b.label}` },
      { value: toChoice(BY_REQUEST_QUALITY, b.id), label: `4K requests to ${b.label}, standard requests to ${a.label}` },
    ]
    const current = pair.rule ? toChoice(pair.rule.rule, pair.rule.chosenLibraryId) : KEEP_ASKING
    return {
      ...pair, key: pairKey(pair), title: `${a.label} and ${b.label}`, kind: KINDS[pair.mediaType], choices, current,
      currentText: pair.rule ? `Rule now: ${choices.find(({ value }) => value === current).label}.` : 'No rule now: Classifarr asks you.',
      state: describeState(pair),
      /** A rule that is not needed has nothing to decide, so it can only be removed. */
      isNeeded: pair.notSeparable !== false,
    }
  })
}
