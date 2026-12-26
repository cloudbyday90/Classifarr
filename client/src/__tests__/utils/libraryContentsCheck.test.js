/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, it } from 'vitest'
import { describeCategories, describeLibrary, describeMediaType, describeSimilarTitleData, isTestPending, readLibraryContentsCheck,
} from '@/utils/libraryContentsCheck'
import { categoryResult, libraryContentsEntry as entryOf, libraryContentsReport as reportOf, libraryContentsResponse as responseOf, libraryResult,
  pairResult, similarTitleData, TESTED_AT, withoutReport } from '../fixtures/libraryContentsCheck'

const read = (...entries) => readLibraryContentsCheck(JSON.parse(JSON.stringify(responseOf(...entries))))
const attic = { id: 1, name: 'Fixture Attic', media_type: 'movie', is_active: true }
const line = (entry, library = attic) => describeLibrary(read(entry), library)
const lineOf = report => line(entryOf({ report: reportOf(report) }))
const view = entry => describeMediaType(read(entry).mediaTypes[0])
const viewOf = report => view(entryOf({ report: reportOf(report) }))
const categoriesOf = (categories, report = {}) => describeCategories(read(entryOf({ report: reportOf({ categories: categoryResult(categories), ...report }) })))

const STATES = [
  ['never_run', null, 'Not tested yet'],
  ['running', null, 'Testing now'],
  ['waiting', 'busy', 'Waiting for other work to finish'],
  ['waiting', 'memory_pressure', 'Waiting for free memory'],
  ['waiting', 'memory_unknown', "Waiting, because the free memory can't be measured"],
  ['waiting', 'paused', 'The test makes room for other work and continues soon'],
  ['waiting', 'interrupted', 'The test was interrupted and continues soon'],
  ['waiting', 'libraries_changed', 'The libraries changed, so a new test is due'],
  ['waiting', 'formula_changed', 'The scoring changed with an update, so a new test is due'],
  ['not_possible', 'no_libraries', 'There are no active libraries'],
  ['not_possible', 'no_titles', 'There are no titles to test yet'],
  ['not_possible', 'too_much_content', "Can't be tested: more than 64 libraries, 50,000 titles or 250,000 different facts"],
  ['not_possible', 'too_many_descriptions', "Can't be tested: comparing the descriptions needs too much memory"],
  ['failed', 'deadline', 'The last test took too long and will be repeated'],
  ['failed', 'test_failed', 'The last test failed and will be repeated'],
  ['failed', 'report_not_readable', "The last result can't be read, and the next test replaces it"],
  // A newer server can have reasons and states that this version does not know.
  ['waiting', 'a_new_reason', 'Waiting for the next test'],
  ['not_possible', 'constructor', "Can't be tested"],
  ['failed', null, 'The last test failed and will be repeated'],
  ['a_new_status', 'busy', 'No result is available'],
  ['complete', null, 'No result is available'],
]

describe('reading the response', () => {
  it.each([null, undefined, '', {}, { mediaTypes: {} }, { mediaTypes: [] }, { mediaTypes: [null, { mediaType: 'music', libraries: [] }] },
    { mediaTypes: [{ mediaType: 'movie' }] }, { mediaTypes: [{ mediaType: 'movie', libraries: [null] }] }])('is not one: %j', (value) => {
    expect(readLibraryContentsCheck(value)).toBeNull()
  })

  it('keeps the media types it knows', () => {
    expect(read(entryOf(), entryOf({ mediaType: 'music' }), withoutReport('never_run', null, { mediaType: 'tv' })).mediaTypes.map(({ mediaType }) => mediaType))
      .toEqual(['movie', 'tv'])
  })

  it.each([
    ['another version', report => { report.titles = 1000 }],
    ['no measurement of categories', report => { delete report.categories }],
    ['more right than tested', report => { report.contents.right = 1001 }],
    ['text for a number', report => { report.strong.titles = '700' }],
    ['an average above one', report => { report.contents.averagePerLibrary = 90 }],
    ['more gained than right', report => { report.categories.gained = 229 }],
    ['a comparison without numbers', report => { delete report.currentScoring.contents }],
    ['a pair of three', report => { report.pairs[0].libraryIds = [1, 2, 3] }],
    ['no libraries', report => { report.libraries = null }],
  ])('leaves out a report that cannot be shown: %s', (_name, change) => {
    const report = reportOf()
    change(report)
    const check = read(entryOf({ report }))
    expect(check.mediaTypes[0].report).toBeNull()
    expect(describeLibrary(check, attic)).toBe('No result is available')
    expect(describeMediaType(check.mediaTypes[0])).toMatchObject({ state: 'No result is available', tables: [], facts: [] })
  })

  it('says how far the similar-title data is, when that is known', () => {
    const progressOf = value => describeSimilarTitleData(readLibraryContentsCheck({ ...responseOf(), similarTitleData: value }))
    expect(progressOf(similarTitleData(41200, 97300))).toBe('Similar-title data: 41,200 of 97,300 descriptions prepared')
    expect([null, undefined, similarTitleData(0, 0), similarTitleData(5, 4), similarTitleData('5', 9), similarTitleData(NaN, 9)].map(progressOf)).toEqual(Array(6).fill(null))
    expect(describeSimilarTitleData(null)).toBeNull()
  })

  it('does not mind what a newer server adds', () => {
    expect(read(entryOf({ report: { ...reportOf(), added: { later: true } } })).mediaTypes[0].report).not.toBeNull()
  })

  it.each([['running', true], ['waiting', true], ['complete', false], ['never_run', false], ['failed', false], ['not_possible', false]])(
    'says whether a result can change soon: %s', (status, expected) => {
      expect(isTestPending(read(entryOf({ mediaType: 'tv' }), entryOf({ status })))).toBe(expected)
    })
})

describe('one library', () => {
  it.each(STATES)('says why there is no result: %s, %s', (status, reason, text) => {
    expect(line(withoutReport(status, reason))).toBe(text)
  })

  it('says how far a running test is', () => {
    expect(line(withoutReport('running', null, { progress: { tested: 1250, total: 9000 } }))).toBe('Testing now (1,250 of 9,000 titles)')
    expect(line(withoutReport('running', null, { progress: { tested: 5, total: 'many' } }))).toBe('Testing now')
  })

  it('says nothing about a library that is not tested, or without the results', () => {
    const check = read(entryOf())
    expect(describeLibrary(check, { ...attic, is_active: false })).toBeNull()
    expect(describeLibrary(check, { ...attic, media_type: 'music' })).toBeNull()
    expect(describeLibrary(check, { ...attic, media_type: 'tv' })).toBeNull()
    expect(describeLibrary(check, { ...attic, id: 9 })).toBeNull()
    expect(describeLibrary(null, attic)).toBeNull()
  })

  it.each([['movie', 'The only movie library, so there is nothing to tell apart'], ['tv', 'The only TV library, so there is nothing to tell apart']])(
    'has nothing to tell apart with one library: %s', (mediaType, text) => {
      for (const entry of [entryOf({ report: reportOf({ libraries: [libraryResult(1)], pairs: [] }) }), withoutReport('never_run')]) {
        expect(line({ ...entry, mediaType, libraries: [{ id: 1, name: 'Fixture Attic' }] }, { ...attic, media_type: mediaType })).toBe(text)
      }
    })

  it.each([[0, 'Not enough titles yet (0 of 30)'], [12, 'Not enough titles yet (12 of 30)'], [29, 'Not enough titles yet (29 of 30)']])(
    'has too few titles before anything else: %i', (titles, text) => {
      expect(lineOf({ libraries: [libraryResult(1, titles), libraryResult(2)], pairs: [pairResult(1, 2, { separable: false })],
        descriptions: { status: 'failed' } })).toBe(text)
    })

  it('names the libraries that it cannot be told apart from, the closest first', () => {
    const names = ['Attic', 'Barn', 'Cellar', 'Den', 'Eaves', 'Forge']
    const libraries = names.map((name, index) => ({ id: index + 1, name: `Fixture ${name}` }))
    const lineWith = pairs => line(entryOf({ libraries, report: reportOf({ libraries: libraries.map(({ id }) => libraryResult(id)), pairs }) }))
    const alike = (other, lowerBound) => pairResult(1, other, { separable: false, lowerBound })
    expect(lineWith([alike(2, 0.6), pairResult(1, 3), pairResult(2, 3, { separable: false })])).toBe("Can't be told apart from Fixture Barn")
    expect(lineWith([alike(2, 0.7), alike(3, 0.5)])).toBe("Can't be told apart from Fixture Cellar and Fixture Barn")
    expect(lineWith([alike(2, 0.7), alike(3, 0.5), alike(4, 0.72), alike(5, 0.71), alike(6, 0.6)]))
      .toBe("Can't be told apart from Fixture Cellar, Fixture Forge and 3 more")
  })

  it('shows its own result beside an empty library, and the empty one has too few titles', () => {
    const check = read(entryOf({ report: reportOf({ libraries: [libraryResult(1), libraryResult(2, 0)] }) }))
    expect(describeLibrary(check, attic)).toBe('Reliable enough for automatic placement')
    expect(describeLibrary(check, { ...attic, id: 2 })).toBe('Not enough titles yet (0 of 30)')
  })

  it('names a small library too, when its own titles do not set it apart from that one', () => {
    expect(lineOf({ libraries: [libraryResult(1), libraryResult(2, 4)], pairs: [pairResult(1, 2, { separable: false })] }))
      .toBe("Can't be told apart from Fixture Barn")
  })
  it('does not call libraries alike while similar titles are missing', () => {
    const libraries = [1, 2].map(id => libraryResult(id, 500, { status: 'too_few_titles', titles: 0, agreed: 0 }))
    expect(lineOf({ descriptions: { status: 'failed' }, libraries, pairs: [pairResult(1, 2, { separable: false })] }))
      .toBe("Can't be judged yet, because similar titles aren't ready")
  })

  it.each([
    [{ status: 'verified' }, 'Reliable enough for automatic placement'],
    [{ status: 'too_few_titles', titles: 18, agreed: 18 }, 'Not enough clear results yet (18 of 30)'],
    [{ status: 'not_reliable', titles: 120, agreed: 109 }, 'Not reliable enough yet (right for 91% of 120 titles)'],
    [{ status: 'not_reliable', titles: 1200, agreed: 1139 }, 'Not reliable enough yet (right for 95% of 1,200 titles)'],
    [{ status: 'not_reliable', titles: 40, agreed: 40 }, 'Right for 100% of 40 titles so far, but more are needed to be sure'],
    [{ status: 'not_reliable', titles: 400, agreed: 399 }, 'Right for 99% of 400 titles so far, but more are needed to be sure'],
    [{ status: 'not_reliable', titles: 0, agreed: 0 }, 'No result is available'],
    [{ status: 'a_new_status' }, 'No result is available'],
  ])('says how reliable it is: %j', (verified, text) => {
    expect(lineOf({ libraries: [libraryResult(1, 500, verified), libraryResult(2)] })).toBe(text)
  })

  it('has one line for each of 64 libraries, and none names more than two', () => {
    const libraries = Array.from({ length: 64 }, (_, index) => ({ id: index + 1, name: `Fixture shelf with a long name, number ${index + 1}` }))
    const pairs = libraries.flatMap(({ id }) => libraries.filter(other => other.id > id).map(other => pairResult(id, other.id, { separable: false })))
    const check = read(entryOf({ libraries, report: reportOf({ libraries: libraries.map(({ id }) => libraryResult(id)), pairs }) }))
    for (const library of libraries) {
      expect(describeLibrary(check, { ...attic, ...library })).toMatch(/^Can't be told apart from Fixture [^,]+, number \d+, Fixture [^,]+, number \d+ and 61 more$/)
    }
  })
})

describe('one media type', () => {
  const STRONG = 'Scoring from library contents has a strong match for 700 of 1,000 titles (70%). Of those, 698 (99%) were right.'
  const NO_SIMILAR_TITLES = "Similar titles weren't ready for this test. Without them no title can be a strong match, and the results can still change."

  it('shows each scoring beside the one it was compared with, in its own table', () => {
    expect(view(entryOf())).toEqual({
      mediaType: 'movie', title: 'Movies', state: null, testedAt: TESTED_AT, confirmedAt: null,
      tables: [
        { caption: 'All 1,000 titles', notes: [STRONG], rows: [
          { label: 'Scoring from library contents', right: '930 (93%)', average: '90%' },
          { label: 'Always the largest library (Fixture Barn)', right: '750 (75%)', average: '50%' }] },
        { caption: 'Beside the current scoring, on 300 titles', rows: [
          { label: 'Current scoring', right: '210 (70%)', average: '72%' },
          { label: 'Scoring from library contents', right: '264 (88%)', average: '86%' }],
        notes: ['Neither gets similar titles here, and the current scoring also lacks learned patterns and earlier placements. ' +
          'Real requests have them, so compare these two rows only with each other.',
        'The current scoring had no library for 4 of these titles.'] }],
      facts: [],
    })
  })

  it.each(STATES)('says why there is no result: %s, %s', (status, reason, text) => {
    expect(view(withoutReport(status, reason))).toEqual({ mediaType: 'movie', title: 'Movies', state: text, testedAt: null, confirmedAt: null, tables: [], facts: [] })
  })

  it('keeps the earlier result while a new test runs, and says since when nothing has changed', () => {
    expect(view(entryOf({ status: 'running', progress: { tested: 250, total: 900 } })))
      .toMatchObject({ state: 'Testing: 250 of 900 titles', testedAt: TESTED_AT, tables: [{}, {}] })
    expect(view(entryOf({ confirmedAt: '2027-01-05T06:10:00.000Z' }))).toMatchObject({ state: null, confirmedAt: '2027-01-05T06:10:00.000Z' })
  })

  it('shows no numbers for a single library, which is always right', () => {
    expect(view(entryOf({ mediaType: 'tv', libraries: [{ id: 1, name: 'Fixture Attic' }] })))
      .toMatchObject({ title: 'TV shows', state: 'The only TV library, so there is nothing to tell apart', testedAt: null, tables: [], facts: [] })
  })

  it('says when the largest library does as well for each library', () => {
    const contents = { titles: 1000, right: 700, averagePerLibrary: 0.5 }
    const note = "On average per library, this is no better than always choosing the largest one, so what these libraries hold doesn't set them apart yet."
    expect(viewOf({ contents }).tables[0].notes).toEqual([note, STRONG])
    expect(viewOf({ contents: { ...contents, averagePerLibrary: 0.51 } }).tables[0].notes).toEqual([STRONG])
    expect(viewOf({ contents, descriptions: { status: 'failed' } }).tables[0].notes).toEqual([NO_SIMILAR_TITLES])
  })

  it('says when only a part was tested, when an average is missing and when there is no largest library', () => {
    const [table] = viewOf({ titles: { total: 48000, tested: 22000, comparable: 21950 }, contents: { titles: 21950, right: 1, averagePerLibrary: null },
      alternatives: { largestLibrary: null } }).tables
    expect(table).toMatchObject({ caption: 'A sample of 21,950 of 48,000 titles',
      rows: [{ label: 'Scoring from library contents', right: '1 (1%)', average: 'Not available' }] })
  })

  it('has no percentage without titles', () => {
    expect(viewOf({ strong: { titles: 0, right: 0 } }).tables[0].notes).toEqual(['No title would be a strong match yet.'])
    expect(viewOf({ descriptions: { status: 'failed' }, strong: { titles: 0, right: 0 } }).tables[0].notes).toEqual([NO_SIMILAR_TITLES])
  })

  it.each([
    ['no_rules', "There are no active policies for these libraries, so the current scoring can't be compared."],
    ['no_titles', 'There was no title to compare the current scoring with.'],
    ['not_available', 'The current scoring could not be compared in this test.'],
    ['a_new_reason', 'The current scoring could not be compared in this test.'],
  ])('says why the current scoring is not there: %s', (reason, text) => {
    const { tables, facts } = viewOf({ currentScoring: { status: 'not_compared', reason } })
    expect(tables).toHaveLength(1)
    expect(facts).toContain(text)
  })

  it('keeps what people decided apart from the rest', () => {
    const kinds = { confirmation: { contents: { titles: 5, right: 5 }, largestLibrary: null },
      correction: { contents: { titles: 40, right: 30 }, largestLibrary: { titles: 40, right: 20 } } }
    expect(viewOf({ operatorAnswers: { status: 'scored', kinds } }).facts).toEqual([
      'Titles that people corrected: 40. Scoring from library contents chose the same library for 30 (75%). Always the largest library: 20 (50%).',
      'Titles that people confirmed: 5. Scoring from library contents chose the same library for 5 (100%).'])
    expect(viewOf({ operatorAnswers: { status: 'not_readable', kinds: {} } }).facts)
      .toEqual(["What people confirmed or corrected can't be read, so it is not counted."])
  })
})

describe('content categories', () => {
  const UNCLEAR = 'Categories make no clear difference in telling your libraries apart.'
  const HELP = 'Categories help to tell your libraries apart.'
  const HARM = 'Categories make it harder to tell your libraries apart.'

  it('says what they change, with the numbers behind it', () => {
    expect(categoriesOf({})).toBe(`${HELP} The last test of scoring from library contents had 240 movies with a category: ` +
      '228 (95%) got the right library with it, and 208 (87%) without it.')
  })

  it.each([
    [{ right: 228, rightWithout: 219, gained: 9, lost: 0 }, UNCLEAR],
    [{ right: 228, rightWithout: 218, gained: 10, lost: 0 }, HELP],
    [{ right: 228, rightWithout: 218, gained: 20, lost: 10 }, UNCLEAR],
    [{ right: 218, rightWithout: 228, gained: 0, lost: 10 }, HARM],
    [{ right: 228, rightWithout: 228, gained: 0, lost: 0 }, UNCLEAR],
    [{ titles: 30, right: 30, rightWithout: 18, gained: 12, lost: 0 }, HELP],
  ])('claims a difference only when enough titles changed: %j', (categories, text) => {
    expect(categoriesOf(categories).startsWith(text)).toBe(true)
  })

  it('says that titles without a category are normal at first', () => {
    expect(categoriesOf({ titles: 0, right: 0, rightWithout: 0, gained: 0, lost: 0 })).toBe(
      "None of the 1,000 movies in the last test had a category to compare, so it isn't known yet whether categories help to tell your libraries apart. " +
      'That is normal at first: titles are checked for categories when their library is synced, and not every title has one.')
    expect(categoriesOf({ titles: 29, right: 29, rightWithout: 1, gained: 28, lost: 0 })).toBe(
      'Only 29 of the 1,000 movies in the last test had a category to compare. That is too few to say whether categories help to tell your libraries apart.')
  })

  it('adds the media types up, but not one with a single library', () => {
    const tv = entryOf({ mediaType: 'tv', report: reportOf({ categories: categoryResult({ titles: 60, right: 57, rightWithout: 52, gained: 6, lost: 1 }) }) })
    expect(describeCategories(read(entryOf(), tv))).toContain('had 300 titles with a category: 285 (95%) got the right library with it, and 260 (87%) without it.')
    expect(describeCategories(read(entryOf(), { ...tv, libraries: [{ id: 1, name: 'Fixture Attic' }] }))).toContain('had 240 movies with a category')
    expect(describeCategories(read({ ...tv, libraries: [] }))).toBe('No media type has more than one library, so there is nothing that categories could tell apart.')
  })

  it('says why it is not known yet, and when it can still change', () => {
    expect(describeCategories(read(withoutReport('never_run'), withoutReport('waiting', 'busy', { mediaType: 'tv' })))).toBe(
      "It isn't known yet whether categories help to tell your libraries apart. Movies: Not tested yet. TV shows: Waiting for other work to finish.")
    expect(describeCategories(null)).toBeNull()
    expect(categoriesOf({ titles: 0, right: 0, rightWithout: 0, gained: 0, lost: 0 }, { contents: { titles: 0, right: 0, averagePerLibrary: null } }))
      .toBe("It isn't known yet whether categories help to tell your libraries apart. Movies: No result is available.")
    expect(categoriesOf({}, { descriptions: { status: 'failed' } })).toMatch(/Similar titles weren't ready for that test, so this can still change\.$/)
  })
})
