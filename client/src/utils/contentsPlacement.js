/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { MEDIA_TYPES, count, joinNames } from './libraryContentsCheck'
import { libraryLabelsAcrossTypes } from './libraryLabels'

const REQUESTS = Object.freeze({ movie: 'movie', tv: 'TV' })
const STATES = Object.freeze(['off', 'in_use', 'not_in_use'])
const CONFIRM_AGAIN = 'confirm_again'

export const PAIR_RULES_LINK = Object.freeze({ path: '/settings', query: { tab: 'libraries' } })

const TOO_MUCH_CONTENT = 'more than 64 libraries, 50,000 titles or 250,000 different facts'

/** `pair` is there only when a rule for two libraries with the same contents counts for this one. */
const sendsElsewhere = ({ libraryId, pair }) => pair?.rule === 'always' && pair.chosenLibraryId !== libraryId
const describeAlike = entry => `can't be told apart from ${joinNames(entry.alike) || 'another library'}` +
  (sendsElsewhere(entry) ? `, and your rule sends these titles to ${entry.pairLabel}` : '')
const describeThreshold = ({ test }) => `threshold${Number.isFinite(test?.threshold?.automatic) ? ` (${count(test.threshold.automatic)})` : ''}`

/**
 * Why placement from contents can't be used for a library: `off` for one that can't be turned on, `on` for one that
 * is on, after "On, but not in use: ".
 */
const REASONS = Object.freeze({
  not_tested: { off: () => 'Not tested yet. The test runs by itself.', on: () => 'waiting for a new test.' },
  too_much_content: { off: () => `There is too much of this kind to test (${TOO_MUCH_CONTENT}), so placement from contents isn't available.`,
    on: () => `there is too much of this kind to test (${TOO_MUCH_CONTENT}).` },
  too_many_descriptions: { off: () => "Too many descriptions for this server's test, so placement from contents isn't available.",
    on: () => "there are too many descriptions for this server's test." },
  too_few_titles: { off: () => 'Fewer than 30 titles, which is too few to judge by.', on: () => 'it has fewer than 30 titles, which is too few to judge by.' },
  test_out_of_date: { off: () => 'The last test is more than a week old. The next one runs by itself.', on: () => 'the last test is more than a week old.' },
  no_similar_titles: { off: () => "Similar-title data isn't ready. It is prepared by itself.", on: () => "similar-title data isn't ready." },
  descriptions_changed: { off: () => 'The description model changed. A new test runs by itself.', on: () => 'the description model changed; waiting for a new test.' },
  not_separable: { off: entry => `Its contents ${describeAlike(entry)}.`, on: entry => `its contents ${describeAlike(entry)}.` },
  not_reliable: {
    off: ({ pairLabel }) => 'Not reliable enough yet: the test did not find a score at which placements ' +
      `${pairLabel ? `into this library or ${pairLabel} ` : ''}were right often enough.`,
    on: () => 'the last test was not reliable enough.' },
  threshold_unknown: { off: () => "Its threshold isn't known. Check that the library has a policy, and the Auto-Classify Threshold in Settings → Confidence.",
    on: () => "its threshold isn't known. Check that the library has a policy, and the Auto-Classify Threshold in Settings → Confidence." },
  threshold_too_high: { off: entry => `Your ${describeThreshold(entry)} is above every score the test could confirm.`,
    on: entry => `your ${describeThreshold(entry)} is above every score the test could confirm.` },
  [CONFIRM_AGAIN]: { off: () => 'The scoring changed with an update.', on: () => 'the scoring changed with an update. Check the new test result and confirm.' },
  not_found: { off: () => 'It does not exist any more.', on: () => 'it does not exist any more.' },
})
/** A newer server can have reasons that this version does not know. */
const UNKNOWN_REASON = Object.freeze({ off: () => "It can't be turned on right now.", on: () => "the reason isn't known." })
const describeReason = (reason, kind, entry) => (Object.hasOwn(REASONS, reason) ? REASONS[reason] : UNKNOWN_REASON)[kind](entry)

/** Why a library was not turned on. `entry` is null for one that the page does not have any more. */
export const describeRefusal = (reason, entry) => describeReason(reason, 'off', entry ?? { alike: [] })

const isCount = value => Number.isSafeInteger(value) && value >= 0
const isRecent = value => isCount(value?.requests) && value.requests > 0 && isCount(value.wouldPlace) && isCount(value.elsewhereThanPlaced)
/** Without all of these nobody can be asked to confirm what the test found. */
const hasFigures = test => isCount(test?.testedTitles) && isCount(test.wouldPlace) && isCount(test.wouldPlaceRight) &&
  test.wouldPlaceRight <= test.wouldPlace && Number.isFinite(test.threshold?.automatic) && Number.isFinite(test.neededShare)

function isEntry(value) {
  return Number.isInteger(value?.libraryId) && typeof value.name === 'string' && Object.hasOwn(MEDIA_TYPES, value.mediaType ?? '') &&
    [value.enabled, value.canEnable, value.onlyOfItsKind].every(flag => typeof flag === 'boolean') &&
    STATES.includes(value.state) && value.enabled === (value.state !== 'off') &&
    Array.isArray(value.notSeparableFrom) && value.notSeparableFrom.every(other => Number.isInteger(other?.libraryId)) &&
    (!value.canEnable || value.onlyOfItsKind || hasFigures(value.test))
}

/** One library as the server answers after a change, or null when that can't be read. */
export const readContentsPlacementEntry = value => (isEntry(value) ? value : null)

/** The libraries as the server lists them, or null: a part that can't be read could show a wrong state. */
export const readContentsPlacement = value => (Array.isArray(value?.libraries) && value.libraries.every(isEntry) ? value.libraries : null)

/** The libraries with the names that are shown. Two of them can have the same name, so all are needed to name one. */
export function labelContentsPlacement(entries) {
  const labels = libraryLabelsAcrossTypes(entries.map(({ libraryId, name, mediaType }) => ({ id: libraryId, name, media_type: mediaType })))
  return entries.map((entry) => {
    const others = new Map(entry.notSeparableFrom.map(({ libraryId, name }) => [libraryId, labels.get(String(libraryId)) ?? (name || `Library #${libraryId}`)]))
    const pairId = entry.pair?.withLibraryId
    return { ...entry, label: labels.get(String(entry.libraryId)), alike: [...others.values()],
      pairLabel: entry.pair ? others.get(pairId) ?? labels.get(String(pairId)) ?? `Library #${pairId}` : null }
  })
}

export const canTurnOn = entry => !entry.enabled && entry.canEnable
export const needsConfirmation = entry => entry.notInUse === CONFIRM_AGAIN

/** @returns {{ text: string, needsRule: boolean }} the state in words, and whether a rule for two libraries can help */
export function describePlacementState(entry) {
  const reason = entry.enabled ? entry.notInUse : entry.cannotEnable
  const needsRule = reason === 'not_separable'
  if (entry.state === 'in_use') return { text: 'On and in use.', needsRule }
  if (entry.enabled) return { text: `On, but not in use: ${describeReason(reason, 'on', entry)}`, needsRule }
  return { text: entry.canEnable ? 'Off. You can turn it on.' : `Off. ${describeReason(reason, 'off', entry)}`, needsRule }
}

const SAID_WITH_THE_STATE = Object.freeze(['too_much_content', 'too_many_descriptions', 'too_few_titles', 'no_similar_titles', 'not_separable'])
/** The line about the last test would only say the same again. */
export const saysWhatTheTestFound = entry => SAID_WITH_THE_STATE.includes(entry?.enabled ? entry.notInUse : entry?.cannotEnable)

const titles = value => `${count(value)} ${value === 1 ? 'title' : 'titles'}`

function describeRule({ libraryId, pair, pairLabel }) {
  if (pair.rule === 'always') return `Your rule sends all of them to ${pair.chosenLibraryId === libraryId ? 'this library' : pairLabel}.`
  return pair.chosenLibraryId === libraryId ? `Your rule sends 4K requests to this library and standard requests to ${pairLabel}.`
    : `Your rule sends 4K requests to ${pairLabel} and standard requests to this library.`
}

/** What the test found for this library at the operator's threshold, with the figures as the server counted them. */
export function describeFindings(entry) {
  const { label, mediaType, onlyOfItsKind, test } = entry
  if (onlyOfItsKind) {
    return [`${label} is your only ${MEDIA_TYPES[mediaType].library}. Every ${REQUESTS[mediaType]} request will be placed here without asking, ` +
      'unless a hard limit, a pause or "Ask me before every placement" says otherwise.']
  }
  const pair = testedPair(entry), isPair = pair !== null
  const [where, there] = isPair ? [`in ${pair.join(' and ')}`, 'in one of the two'] : ['in this library', 'here']
  const wrong = test.wouldPlace - test.wouldPlaceRight
  return [
    `Of ${count(test.testedTitles)} tested titles ${where}, ${count(test.wouldPlaceRight)} would have been placed ${there} without asking ` +
      `at your threshold (${count(test.threshold.automatic)}). ` +
      (wrong === 0 ? `No title from another library would have been placed ${isPair ? 'there' : 'here'}.`
        : `${titles(wrong)} from other libraries would have been placed ${isPair ? 'there' : 'here'} too.`),
    ...(isPair ? [describeRule(entry)] : []),
    ...(test.neededShare > test.threshold.automatic
      ? [`Placement from contents needs a score of at least ${count(test.neededShare)} here, although your threshold is lower.`] : []),
  ]
}

function describeRecent({ requests, wouldPlace, elsewhereThanPlaced }) {
  if (requests === 1) {
    return `The last request that pointed to this library would ${wouldPlace === 0 ? 'not ' : ''}have been placed without asking` +
      `${elsewhereThanPlaced > 0 ? ', and it ended in another library' : ''}.`
  }
  return `Of the last ${count(requests)} requests that pointed to this library, ${count(wouldPlace)} would have been placed without asking; ` +
    `${count(elsewhereThanPlaced)} of them ended in another library.`
}

const CAN_BE_TURNED_OFF = 'You can turn this off at any time.'
export const STILL_APPLIES = `Hard limits, "Ask me before every placement" and the pause after corrections still apply. ${CAN_BE_TURNED_OFF}`

/** The two libraries that the test judged together, or null when it judged this one alone. */
const testedPair = ({ label, pairLabel, test }) => (Number.isInteger(test?.withLibraryId) && pairLabel !== null ? [label, pairLabel] : null)

function describeEffect(entry) {
  const pair = testedPair(entry), start = needsConfirmation(entry) ? 'After you confirm, Classifarr again places' : 'Classifarr then places'
  return pair ? `${start} a requested title here without asking when it clearly belongs in ${pair.join(' or ')} by what is already in your libraries, ` +
    'and your rule chooses this library.'
    : `${start} a requested title here without asking when it clearly belongs here by what is already in your libraries.`
}

/** What an administrator reads before turning it on for one library, or before confirming it after an update. */
export function describeConfirmation(entry) {
  const isAgain = needsConfirmation(entry)
  return {
    title: isAgain ? `Confirm placement from contents for "${entry.label}"?` : `Turn on placement from contents for "${entry.label}"?`,
    action: isAgain ? 'Confirm' : 'Turn on',
    paragraphs: [
      ...(isAgain ? ['The scoring changed with an update, and this library was tested again.'] : []),
      ...(entry.onlyOfItsKind ? [] : [describeEffect(entry)]),
      ...describeFindings(entry),
      ...(isRecent(entry.recent) ? [describeRecent(entry.recent)] : []),
      // The sentence about the only library of its kind names the limits already.
      entry.onlyOfItsKind ? CAN_BE_TURNED_OFF : STILL_APPLIES,
    ],
  }
}

const CONFIRM_UNDER_LIBRARIES = 'the scoring changed with an update. Under Libraries you can check the new test result and confirm it.'

function describeOff(off, passing, all) {
  const which = off === all && off > 1 ? 'Off for every library.' : `Off: ${count(off)} ${off === 1 ? 'library' : 'libraries'}.`
  if (passing === 0) return which
  return `${which} ${off === 1 ? 'It' : `${count(passing)} of them`} can be turned on.`
}

/** The state of all libraries in a few lines. Those with the same obstacle share one. */
export function summarizeContentsPlacement(entries) {
  const waiting = new Map()
  for (const entry of entries.filter(({ state }) => state === 'not_in_use')) {
    const text = needsConfirmation(entry) ? CONFIRM_UNDER_LIBRARIES : describeReason(entry.notInUse, 'on', entry)
    waiting.set(text, [...waiting.get(text) ?? [], entry.label])
  }
  const inUse = entries.filter(({ state }) => state === 'in_use').map(({ label }) => label)
  const off = entries.filter(({ enabled }) => !enabled).length, passing = entries.filter(canTurnOn)
  return {
    lines: [
      ...(inUse.length > 0 ? [`On and in use: ${joinNames(inUse)}.`] : []),
      ...[...waiting].map(([text, labels]) => `On, but not in use for ${joinNames(labels)}: ${text}`),
      ...(off > 0 ? [describeOff(off, passing.length, entries.length)] : []),
    ],
    passing,
    isAnyOff: off > 0,
  }
}
