/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/** The server's own limits for what is too little to judge by, and for how often an answer has to be right. */
const ENOUGH_TITLES = 30
const RELIABLE_SHARE = 0.95
/** With fewer titles that changed, a difference can be chance whichever way it points. */
const ENOUGH_CHANGES = 10
const NAMES_SHOWN = 2

export const MEDIA_TYPES = Object.freeze({
  movie: { title: 'Movies', library: 'movie library', titles: 'movies' },
  tv: { title: 'TV shows', library: 'TV library', titles: 'TV shows' },
})

const REASONS = Object.freeze({
  busy: 'Waiting for other work to finish',
  memory_pressure: 'Waiting for free memory',
  memory_unknown: "Waiting, because the free memory can't be measured",
  paused: 'The test makes room for other work and continues soon',
  interrupted: 'The test was interrupted and continues soon',
  libraries_changed: 'The libraries changed, so a new test is due',
  formula_changed: 'The scoring changed with an update, so a new test is due',
  no_libraries: 'There are no active libraries',
  no_titles: 'There are no titles to test yet',
  too_much_content: "Can't be tested: more than 64 libraries, 50,000 titles or 250,000 different facts",
  too_many_descriptions: "Can't be tested: comparing the descriptions needs too much memory",
  deadline: 'The last test took too long and will be repeated',
  test_failed: 'The last test failed and will be repeated',
  report_not_readable: "The last result can't be read, and the next test replaces it",
})
const STATUSES = Object.freeze({
  never_run: 'Not tested yet',
  running: 'Testing now',
  waiting: 'Waiting for the next test',
  not_possible: "Can't be tested",
  failed: 'The last test failed and will be repeated',
})
const NO_RESULT = 'No result is available'

const NOT_COMPARED = Object.freeze({
  no_rules: "There are no active policies for these libraries, so the current scoring can't be compared.",
  no_titles: 'There was no title to compare the current scoring with.',
})

const known = (labels, key) => (Object.hasOwn(labels, key ?? '') ? labels[key] : null)
const isCount = value => Number.isSafeInteger(value) && value >= 0
const isPart = (part, whole) => isCount(part) && isCount(whole) && part <= whole
const isTally = value => isPart(value?.right, value?.titles)
const isAverage = value => value === null || (Number.isFinite(value) && value >= 0 && value <= 1)
const isResult = value => isTally(value) && isAverage(value.averagePerLibrary)
const isList = (value, check) => Array.isArray(value) && value.every(check)

const isLibraryResult = value => isCount(value?.titles) && typeof value.small === 'boolean' && isPart(value.verified?.agreed, value.verified?.titles)
const isPair = value => isList(value?.libraryIds, Number.isInteger) && value.libraryIds.length === 2 &&
  typeof value.separable === 'boolean' && Number.isFinite(value.lowerBound)
const isCurrentScoring = value => value?.status !== 'compared' ||
  [value.current, value.contents].every(result => isResult({ ...result, titles: value.titles }))
const isCategories = value => isTally(value) && isPart(value.rightWithout, value.titles) && isPart(value.gained, value.right) &&
  isPart(value.lost, value.rightWithout)

/** Whether everything that is shown can be shown. Anything else in it may be new, and is left alone. */
const isReport = value => isPart(value?.titles?.comparable, value?.titles?.total) && isResult(value.contents) && isTally(value.strong) &&
  isCategories(value.categories) && typeof value.descriptions?.status === 'string' && isCurrentScoring(value.currentScoring) &&
  (!value.alternatives?.largestLibrary || isResult(value.alternatives.largestLibrary)) &&
  Object.values(value.operatorAnswers?.kinds ?? {}).every(kind => isTally(kind?.contents) && (!kind.largestLibrary || isTally(kind.largestLibrary))) &&
  isList(value.libraries, isLibraryResult) && isList(value.pairs, isPair)

/**
 * What the last test of scoring from library contents showed, or null when the response is not one.
 * A report that cannot be read is left out; the rest still says what the test is doing.
 */
export function readLibraryContentsCheck(value) {
  if (!Array.isArray(value?.mediaTypes)) return null
  const mediaTypes = value.mediaTypes.filter(entry => known(MEDIA_TYPES, entry?.mediaType) &&
    isList(entry.libraries, library => Number.isInteger(library?.id) && typeof library.name === 'string'))
  if (mediaTypes.length === 0) return null
  const { similarTitleData } = value
  return { mediaTypes: mediaTypes.map(entry => ({ ...entry, report: isReport(entry.report) ? entry.report : null })),
    similarTitleData: isPart(similarTitleData?.prepared, similarTitleData?.total) ? similarTitleData : null }
}

/** How far the data for finding similar titles is, or null when that was not counted yet or there is nothing to prepare. */
export function describeSimilarTitleData(check) {
  const { prepared, total } = check?.similarTitleData ?? {}
  return total > 0 ? `Similar-title data: ${count(prepared)} of ${count(total)} descriptions prepared` : null
}

/** A test is running or about to, so the result can change soon. */
export const isTestPending = check => Boolean(check?.mediaTypes.some(({ status }) => ['running', 'waiting'].includes(status)))

export const count = value => value.toLocaleString()

/** Never 100% when something was wrong, and never 0% when something was right. */
function percent(share) {
  const rounded = Math.round(share * 100)
  if (share < 1 && rounded === 100) return '99%'
  return share > 0 && rounded === 0 ? '1%' : `${rounded}%`
}
const share = (part, whole) => (whole > 0 ? `${count(part)} (${percent(part / whole)})` : count(part))

/** Why there is no result, or why a newer one is on its way. Null when the test is complete and its result is there. */
function describeState({ status, reason, progress, report }) {
  if (status === 'complete' && report) return null
  if (status === 'running' && isPart(progress?.tested, progress?.total)) {
    return `${STATUSES.running} (${count(progress.tested)} of ${count(progress.total)} titles)`
  }
  return (known(STATUSES, status) && known(REASONS, reason)) ?? known(STATUSES, status) ?? NO_RESULT
}

const onlyLibrary = mediaType => `The only ${MEDIA_TYPES[mediaType].library}, so there is nothing to tell apart`

/** Not more than two names, because an installation can have many libraries. */
export function joinNames(names) {
  const more = names.length - NAMES_SHOWN
  if (more > 0) return `${names.slice(0, NAMES_SHOWN).join(', ')} and ${count(more)} more`
  return names.join(' and ')
}

function describeReliability({ status, titles, agreed }) {
  if (status === 'verified') return 'Reliable enough for automatic placement'
  if (status === 'too_few_titles') return `Not enough clear results yet (${count(titles)} of ${ENOUGH_TITLES})`
  if (status !== 'not_reliable' || titles === 0) return NO_RESULT
  const result = `${percent(agreed / titles)} of ${count(titles)} titles`
  // A small number of titles proves nothing, even when nearly all of them were right.
  return agreed / titles >= RELIABLE_SHARE ? `Right for ${result} so far, but more are needed to be sure`
    : `Not reliable enough yet (right for ${result})`
}

/** One line about one library, or null when there is nothing to say about it. The first thing that stands in the way is named. */
export function describeLibrary(check, library) {
  const entry = check?.mediaTypes.find(({ mediaType }) => mediaType === library.media_type)
  if (!library.is_active || !entry?.libraries.some(({ id }) => id === library.id)) return null
  if (entry.libraries.length === 1) return onlyLibrary(entry.mediaType)
  const { report } = entry
  if (!report) return describeState(entry)

  const own = report.libraries.find(({ libraryId }) => libraryId === library.id)
  if (!own) return NO_RESULT
  if (own.small) return `Not enough titles yet (${count(own.titles)} of ${ENOUGH_TITLES})`
  // Without similar titles, libraries look more alike than they are.
  if (report.descriptions.status === 'failed') return "Can't be judged yet, because similar titles aren't ready"

  const names = new Map(entry.libraries.map(({ id, name }) => [id, name]))
  // The hardest to tell apart come first, because not every name is shown.
  const alike = report.pairs.filter(({ libraryIds, separable }) => !separable && libraryIds.includes(library.id))
    .sort((a, b) => a.lowerBound - b.lowerBound)
    .map(({ libraryIds }) => names.get(libraryIds.find(id => id !== library.id))).filter(Boolean)
  return alike.length > 0 ? `Can't be told apart from ${joinNames(alike)}` : describeReliability(own.verified)
}

const row = (label, { right, titles, averagePerLibrary }) => ({ label, right: share(right, titles),
  average: averagePerLibrary === null ? 'Not available' : percent(averagePerLibrary) })
const CONTENTS_ROW = 'Scoring from library contents'

function describeAllTitles(report, names) {
  const { titles, contents, alternatives, descriptions } = report
  const largest = alternatives?.largestLibrary, name = names.get(largest?.libraryId)
  const isNoBetter = largest && contents.averagePerLibrary !== null && contents.averagePerLibrary <= largest.averagePerLibrary
  return {
    caption: titles.comparable === titles.total ? `All ${count(titles.total)} titles`
      : `A sample of ${count(titles.comparable)} of ${count(titles.total)} titles`,
    rows: [row(CONTENTS_ROW, contents),
      ...(largest ? [row(`Always the largest library${name ? ` (${name})` : ''}`, largest)] : [])],
    // Without similar titles the scoring is weaker than it will be, and that is said instead.
    notes: [
      isNoBetter && descriptions.status !== 'failed' &&
        "On average per library, this is no better than always choosing the largest one, so what these libraries hold doesn't set them apart yet.",
      describeStrongMatches(report),
    ].filter(Boolean),
  }
}

/** Both scorings on the same titles with the same facts. It has its own titles, so its numbers stay in their own table. */
function describeComparison({ titles, current, contents }) {
  return {
    caption: `Beside the current scoring, on ${count(titles)} titles`,
    rows: [row('Current scoring', { ...current, titles }), row(CONTENTS_ROW, { ...contents, titles })],
    notes: [
      'Neither gets similar titles here, and the current scoring also lacks learned patterns and earlier placements. ' +
        'Real requests have them, so compare these two rows only with each other.',
      current.withoutLibrary > 0 && `The current scoring had no library for ${count(current.withoutLibrary)} of these titles.`,
    ].filter(Boolean),
  }
}

function describeStrongMatches({ strong, contents, descriptions }) {
  if (descriptions.status === 'failed') {
    return "Similar titles weren't ready for this test. Without them no title can be a strong match, and the results can still change."
  }
  if (strong.titles === 0) return 'No title would be a strong match yet.'
  return `Scoring from library contents has a strong match for ${count(strong.titles)} of ${count(contents.titles)} titles ` +
    `(${percent(strong.titles / contents.titles)}). ` +
    `Of those, ${share(strong.right, strong.titles)} were right.`
}

/** What people decided says something else than where a title is, so it is never added to the other numbers. */
function describeAnswers({ status, kinds = {} } = {}) {
  if (status === 'not_readable') return ["What people confirmed or corrected can't be read, so it is not counted."]
  return [['correction', 'corrected'], ['confirmation', 'confirmed']].filter(([kind]) => kinds[kind]).map(([kind, label]) => {
    const { contents, largestLibrary } = kinds[kind]
    const largest = largestLibrary ? ` Always the largest library: ${share(largestLibrary.right, largestLibrary.titles)}.` : ''
    return `Titles that people ${label}: ${count(contents.titles)}. Scoring from library contents chose the same library for ${share(contents.right, contents.titles)}.${largest}`
  })
}

/** The same as for one library, but a running test stands on its own here. */
function describeTest(entry) {
  const { status, progress } = entry
  return status === 'running' && isPart(progress?.tested, progress?.total)
    ? `Testing: ${count(progress.tested)} of ${count(progress.total)} titles` : describeState(entry)
}

/** Everything the summary shows about one media type. */
export function describeMediaType(entry) {
  const { mediaType, libraries, report } = entry
  const { title } = MEDIA_TYPES[mediaType]
  const base = { mediaType, title, testedAt: null, confirmedAt: null, tables: [], facts: [] }
  if (libraries.length === 1) return { ...base, state: onlyLibrary(mediaType) }
  if (!report || report.contents.titles === 0) return { ...base, state: describeTest(entry) ?? NO_RESULT }

  const { currentScoring } = report, isCompared = currentScoring?.status === 'compared'
  return {
    ...base, state: describeTest(entry), testedAt: entry.testedAt,
    // Nothing was tested again when nothing had changed. Without this, an old date would look like a problem.
    confirmedAt: Date.parse(entry.confirmedAt) - Date.parse(entry.testedAt) > 60_000 ? entry.confirmedAt : null,
    tables: [describeAllTitles(report, new Map(libraries.map(({ id, name }) => [id, name]))),
      ...(isCompared && currentScoring.titles > 0 ? [describeComparison(currentScoring)] : [])],
    facts: [
      ...(isCompared ? [] : [known(NOT_COMPARED, currentScoring?.reason) ?? 'The current scoring could not be compared in this test.']),
      ...describeAnswers(report.operatorAnswers)],
  }
}

/**
 * Whether content categories help to tell the libraries of this installation apart. The titles that only one of the
 * two answers gets right decide that (McNemar's test, about 95 % sure): the rest look the same either way.
 */
export function describeCategories(check) {
  if (!check) return null
  const several = check.mediaTypes.filter(({ libraries }) => libraries.length > 1)
  if (several.length === 0) return 'No media type has more than one library, so there is nothing that categories could tell apart.'
  const tested = several.filter(({ report }) => report?.contents.titles > 0)
  if (tested.length === 0) {
    const states = several.map(entry => `${MEDIA_TYPES[entry.mediaType].title}: ${describeState(entry) ?? NO_RESULT}.`)
    return ["It isn't known yet whether categories help to tell your libraries apart.", ...states].join(' ')
  }

  const sum = read => tested.reduce((total, { report }) => total + read(report), 0)
  const [titles, right, rightWithout, gained, lost] = ['titles', 'right', 'rightWithout', 'gained', 'lost']
    .map(name => sum(({ categories }) => categories[name]))
  const all = count(sum(({ contents }) => contents.titles))
  const noun = tested.length === 1 ? MEDIA_TYPES[tested[0].mediaType].titles : 'titles'
  if (titles === 0) {
    return `None of the ${all} ${noun} in the last test had a category to compare, so it isn't known yet whether categories help to tell ` +
      'your libraries apart. That is normal at first: titles are checked for categories when their library is synced, and not every title has one.'
  }
  if (titles < ENOUGH_TITLES) {
    return `Only ${count(titles)} of the ${all} ${noun} in the last test had a category to compare. ` +
      'That is too few to say whether categories help to tell your libraries apart.'
  }
  const changed = gained + lost
  const isClear = changed >= ENOUGH_CHANGES && (gained - lost) ** 2 > 4 * changed
  const clear = gained > lost ? 'Categories help to tell your libraries apart.' : 'Categories make it harder to tell your libraries apart.'
  return [
    isClear ? clear : 'Categories make no clear difference in telling your libraries apart.',
    `The last test of scoring from library contents had ${count(titles)} ${noun} with a category:`,
    `${share(right, titles)} got the right library with it, and ${share(rightWithout, titles)} without it.`,
    ...(tested.some(({ report }) => report.descriptions.status === 'failed')
      ? ["Similar titles weren't ready for that test, so this can still change."] : []),
  ].join(' ')
}
