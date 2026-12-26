/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, it } from 'vitest'
import { canTurnOn, describeConfirmation, describeFindings, describePlacementState, describeRefusal, labelContentsPlacement, needsConfirmation,
  readContentsPlacement, saysWhatTheTestFound, summarizeContentsPlacement } from '@/utils/contentsPlacement'
import { inUse, notInUse, notPassing, placementEntry, placementList, placementTest } from '../fixtures/contentsPlacement'

const label = (...entries) => labelContentsPlacement(readContentsPlacement(JSON.parse(JSON.stringify(placementList(...entries)))))
const barn = placementEntry(2, 'Fixture Barn')
const attic = (values, ...others) => label(placementEntry(1, 'Fixture Attic', values), barn, ...others)[0]
const stateOf = (...given) => describePlacementState(attic(...given)).text
const alike = (...names) => ({ notSeparableFrom: names.map((name, index) => ({ libraryId: index + 2, name })) })
const pairWithBarn = (rule, chosenLibraryId, verifiedLevel = 85) => ({ ...alike('Fixture Barn'), pair: { withLibraryId: 2, verifiedLevel, rule, chosenLibraryId } })

/** Reason, what else the entry says, "can't be turned on", and "on, but not in use". */
const REASONS = [
  ['not_tested', { test: null }, 'Not tested yet. The test runs by itself.', 'waiting for a new test.'],
  ['too_much_content', { test: null },
    "There is too much of this kind to test (more than 64 libraries, 50,000 titles or 250,000 different facts), so placement from contents isn't available.",
    'there is too much of this kind to test (more than 64 libraries, 50,000 titles or 250,000 different facts).'],
  ['too_many_descriptions', { test: null }, "Too many descriptions for this server's test, so placement from contents isn't available.",
    "there are too many descriptions for this server's test."],
  ['too_few_titles', {}, 'Fewer than 30 titles, which is too few to judge by.', 'it has fewer than 30 titles, which is too few to judge by.'],
  ['test_out_of_date', {}, 'The last test is more than a week old. The next one runs by itself.', 'the last test is more than a week old.'],
  ['no_similar_titles', {}, "Similar-title data isn't ready. It is prepared by itself.", "similar-title data isn't ready."],
  ['descriptions_changed', {}, 'The description model changed. A new test runs by itself.', 'the description model changed; waiting for a new test.'],
  ['not_separable', alike('Fixture Barn'), "Its contents can't be told apart from Fixture Barn.", "its contents can't be told apart from Fixture Barn."],
  ['not_reliable', {}, 'Not reliable enough yet: the test did not find a score at which placements were right often enough.', 'the last test was not reliable enough.'],
  ['threshold_unknown', { test: placementTest({ threshold: null, neededShare: null }) },
    "Its threshold isn't known. Check that the library has a policy, and the Auto-Classify Threshold in Settings → Confidence.",
    "its threshold isn't known. Check that the library has a policy, and the Auto-Classify Threshold in Settings → Confidence."],
  ['threshold_too_high', { test: placementTest({ threshold: { settings: 95, policy: 85, automatic: 95 } }) },
    'Your threshold (95) is above every score the test could confirm.', 'your threshold (95) is above every score the test could confirm.'],
  // A newer server can have reasons that this version does not know.
  ['a_new_reason', {}, "It can't be turned on right now.", "the reason isn't known."],
  ['constructor', {}, "It can't be turned on right now.", "the reason isn't known."],
]

describe('the state in words', () => {
  it.each(REASONS)('%s', (reason, values, off, on) => {
    expect(stateOf(notPassing(reason, values))).toBe(`Off. ${off}`)
    expect(stateOf(notInUse(reason, values))).toBe(`On, but not in use: ${on}`)
    expect(describeRefusal(reason, attic(notPassing(reason, values)))).toBe(off)
  })

  it('is on and in use, off, or waits for a confirmation after the scoring changed', () => {
    expect(stateOf(inUse)).toBe('On and in use.')
    expect(stateOf({})).toBe('Off. You can turn it on.')
    expect(stateOf(notInUse('confirm_again'))).toBe('On, but not in use: the scoring changed with an update. Check the new test result and confirm.')
    expect([attic({}), attic(inUse), attic(notInUse('confirm_again')), attic(notInUse('not_reliable'))].map(needsConfirmation)).toEqual([false, false, true, false])
    expect([attic({}), attic(inUse), attic(notInUse('confirm_again')), attic(notPassing('not_tested', { test: null }))].map(canTurnOn)).toEqual([true, false, false, false])
  })

  it('offers a rule only where two libraries are the same, and says when a rule sends the titles elsewhere', () => {
    expect(describePlacementState(attic(notPassing('not_separable', alike('Fixture Barn')))).needsRule).toBe(true)
    expect(describePlacementState(attic(notInUse('not_separable', alike('Fixture Barn')))).needsRule).toBe(true)
    expect(describePlacementState(attic(notPassing('not_reliable'))).needsRule).toBe(false)
    expect(stateOf(notPassing('not_separable', pairWithBarn('always', 2))))
      .toBe("Off. Its contents can't be told apart from Fixture Barn, and your rule sends these titles to Fixture Barn.")
    expect(stateOf(notPassing('not_reliable', pairWithBarn('by_request_quality', 2, null)))).toBe(
      'Off. Not reliable enough yet: the test did not find a score at which placements into this library or Fixture Barn were right often enough.')
  })

  it('names two libraries at most, and tells equal names apart', () => {
    const other = (id, name) => placementEntry(id, name)
    expect(stateOf(notPassing('not_separable', alike('Fixture Barn', 'Fixture Cellar', 'Fixture Den', 'Fixture Eaves')), other(3, 'Fixture Cellar'), other(4, 'Fixture Den')))
      .toBe("Off. Its contents can't be told apart from Fixture Barn, Fixture Cellar and 2 more.")
    const [entry] = label(placementEntry(1, 'Fixture Barn', notPassing('not_separable', alike('Fixture Barn'))), barn)
    expect(describePlacementState(entry).text).toContain("can't be told apart from Fixture Barn (#2).")
    expect(entry.label).toBe('Fixture Barn (#1)')
    expect(stateOf(notPassing('not_separable', { notSeparableFrom: [{ libraryId: 9, name: null }] }))).toContain("can't be told apart from Library #9.")
  })

  it('does not say the same twice beside the line about the test', () => {
    expect(['not_separable', 'too_few_titles'].map(reason => saysWhatTheTestFound(attic(notPassing(reason))))).toEqual([true, true])
    expect(saysWhatTheTestFound(attic(notInUse('no_similar_titles')))).toBe(true)
    expect([attic({}), attic(inUse), attic(notPassing('not_tested', { test: null })), undefined].map(saysWhatTheTestFound)).toEqual([false, false, false, false])
  })
})

describe('what is confirmed', () => {
  const FINDINGS = 'Of 1,412 tested titles in this library, 1,128 would have been placed here without asking at your threshold (85). ' +
    '3 titles from other libraries would have been placed here too.'
  const LAST = 'Hard limits, "Ask me before every placement" and the pause after corrections still apply. You can turn this off at any time.'

  it('shows the figures of the test as the server sent them', () => {
    expect(describeConfirmation(attic({}))).toEqual({ title: 'Turn on placement from contents for "Fixture Attic"?', action: 'Turn on', paragraphs: [
      'Classifarr then places a requested title here without asking when it clearly belongs here by what is already in your libraries.', FINDINGS, LAST] })
  })

  it.each([[1128, 'No title from another library would have been placed here.'], [1129, '1 title from other libraries would have been placed here too.']])(
    'says how many titles of other libraries it would have placed: %i', (wouldPlace, text) => {
      expect(describeFindings(attic({ test: placementTest({ wouldPlace }) }))[0].endsWith(` (85). ${text}`)).toBe(true)
    })

  it('says when a title needs more than the threshold', () => {
    const test = placementTest({ threshold: { settings: 80, policy: 70, automatic: 80 }, neededShare: 95, verifiedLevel: 95 })
    const [found, needed] = describeFindings(attic({ test }))
    expect(found).toContain('at your threshold (80).')
    expect(needed).toBe('Placement from contents needs a score of at least 95 here, although your threshold is lower.')
  })

  it.each([
    [{ requests: 40, wouldPlace: 22, elsewhereThanPlaced: 1 },
      'Of the last 40 requests that pointed to this library, 22 would have been placed without asking; 1 of them ended in another library.'],
    [{ requests: 1000, wouldPlace: 0, elsewhereThanPlaced: 0 },
      'Of the last 1,000 requests that pointed to this library, 0 would have been placed without asking; 0 of them ended in another library.'],
    [{ requests: 1, wouldPlace: 1, elsewhereThanPlaced: 0 }, 'The last request that pointed to this library would have been placed without asking.'],
    [{ requests: 1, wouldPlace: 1, elsewhereThanPlaced: 1 },
      'The last request that pointed to this library would have been placed without asking, and it ended in another library.'],
    [{ requests: 1, wouldPlace: 0, elsewhereThanPlaced: 0 }, 'The last request that pointed to this library would not have been placed without asking.'],
  ])('adds the requests of the last weeks: %j', (recent, text) => {
    expect(describeConfirmation(attic({ recent })).paragraphs.at(-2)).toBe(text)
  })

  it.each([[null], [{ requests: 0, wouldPlace: 0, elsewhereThanPlaced: 0 }]])('says nothing about requests when there were none: %j', (recent) => {
    expect(describeConfirmation(attic({ recent })).paragraphs.at(-2)).toBe(FINDINGS)
  })

  it.each([['movie', 'movie library. Every movie'], ['tv', 'TV library. Every TV']])('needs no test for the only library of its kind: %s', (mediaType, text) => {
    const [entry] = label(placementEntry(1, 'Fixture Attic', { mediaType, onlyOfItsKind: true, test: null }))
    expect(describeConfirmation(entry).paragraphs).toEqual([`Fixture Attic is your only ${text} request will be placed here without asking, ` +
      'unless a hard limit, a pause or "Ask me before every placement" says otherwise.', 'You can turn this off at any time.'])
  })

  it.each([
    ['always', 1, 'Your rule sends all of them to this library.'],
    ['by_request_quality', 1, 'Your rule sends 4K requests to this library and standard requests to Fixture Barn.'],
    ['by_request_quality', 2, 'Your rule sends 4K requests to Fixture Barn and standard requests to this library.'],
  ])('names both libraries of a pair and the rule: %s, %i', (rule, chosen, text) => {
    expect(describeFindings(attic({ ...pairWithBarn(rule, chosen), test: placementTest({ withLibraryId: 2, wouldPlace: 1128 }) }))).toEqual([
      'Of 1,412 tested titles in Fixture Attic and Fixture Barn, 1,128 would have been placed in one of the two without asking at your threshold (85). ' +
        'No title from another library would have been placed there.', text])
  })

  it('says that the rule chooses between two libraries that were tested together', () => {
    const entry = attic({ ...pairWithBarn('by_request_quality', 1), test: placementTest({ withLibraryId: 2 }) })
    expect(describeConfirmation(entry).paragraphs[0]).toBe('Classifarr then places a requested title here without asking when it clearly belongs in ' +
      'Fixture Attic or Fixture Barn by what is already in your libraries, and your rule chooses this library.')
  })

  it('is a new confirmation after the scoring changed', () => {
    const { title, action, paragraphs } = describeConfirmation(attic(notInUse('confirm_again')))
    expect([title, action]).toEqual(['Confirm placement from contents for "Fixture Attic"?', 'Confirm'])
    expect(paragraphs.slice(0, 2)).toEqual(['The scoring changed with an update, and this library was tested again.',
      'After you confirm, Classifarr again places a requested title here without asking when it clearly belongs here by what is already in your libraries.'])
    expect(paragraphs).toContain(FINDINGS)
  })
})

describe('reading the list', () => {
  it.each([
    ['nothing', null], ['no list', { libraries: {} }],
    ['an entry without an ID', placementList({ ...barn, libraryId: '2' })],
    ['another media type', placementList({ ...barn, mediaType: 'music' })],
    ['a state that contradicts the switch', placementList({ ...barn, enabled: true })],
    ['an unknown state', placementList({ ...barn, state: 'later', enabled: true })],
    ['no answer whether it can be turned on', placementList({ ...barn, canEnable: undefined })],
    ['a library that passes without figures', placementList({ ...barn, test: null })],
    ['more right than placed', placementList({ ...barn, test: placementTest({ wouldPlace: 5, wouldPlaceRight: 6 }) })],
  ])('is not readable: %s', (_name, value) => {
    expect(readContentsPlacement(value)).toBeNull()
  })

  it('does not mind what a newer server adds', () => {
    expect(readContentsPlacement(placementList({ ...barn, added: true }))).toHaveLength(1)
    expect(readContentsPlacement(placementList())).toEqual([])
  })
})

describe('all libraries together', () => {
  it('shares a line between libraries with the same obstacle, and lists those that can be turned on', () => {
    const entries = label(placementEntry(1, 'Fixture Attic', inUse), barn, placementEntry(3, 'Fixture Cellar', notInUse('not_tested', { test: null })),
      placementEntry(4, 'Fixture Den', notInUse('not_tested', { test: null })), placementEntry(5, 'Fixture Eaves', notInUse('confirm_again')),
      placementEntry(6, 'Fixture Forge', notPassing('not_reliable')))
    const { lines, passing, isAnyOff } = summarizeContentsPlacement(entries)
    expect(lines).toEqual(['On and in use: Fixture Attic.', 'On, but not in use for Fixture Cellar and Fixture Den: waiting for a new test.',
      'On, but not in use for Fixture Eaves: the scoring changed with an update. Under Libraries you can check the new test result and confirm it.',
      'Off: 2 libraries. 1 of them can be turned on.'])
    expect(passing.map(({ label: name }) => name)).toEqual(['Fixture Barn'])
    expect(isAnyOff).toBe(true)
  })

  it('has nothing to turn on when no library passes or all are on', () => {
    const failing = [1, 2].map(id => placementEntry(id, `Fixture Shelf ${id}`, notPassing('not_tested', { test: null })))
    expect(summarizeContentsPlacement(label(...failing))).toEqual({ lines: ['Off for every library.'], passing: [], isAnyOff: true })
    expect(summarizeContentsPlacement(label(placementEntry(1, 'Fixture Attic', inUse))))
      .toEqual({ lines: ['On and in use: Fixture Attic.'], passing: [], isAnyOff: false })
  })

  it('says how many of those that are off can be turned on', () => {
    const attics = placementEntry(1, 'Fixture Attic')
    expect(summarizeContentsPlacement(label(attics, barn)).lines).toEqual(['Off for every library. 2 of them can be turned on.'])
    expect(summarizeContentsPlacement(label(attics)).lines).toEqual(['Off: 1 library. It can be turned on.'])
  })
})
