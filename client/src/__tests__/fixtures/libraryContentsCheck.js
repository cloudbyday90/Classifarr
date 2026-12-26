/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
export const TESTED_AT = '2027-01-02T06:10:00.000Z'

/** What a report says about one library. It is reliable enough unless the test says otherwise. */
export const libraryResult = (libraryId, titles = 500, verified = {}) => ({ libraryId, titles, small: titles < 30, tested: titles, right: titles,
  levels: [], verified: { level: 95, titles: 150, agreed: 148, status: 'verified', lowerBound: 0.96, ...verified } })

export const pairResult = (first, second, { separable = true, lowerBound = 0.9 } = {}) => ({ libraryIds: [first, second], titles: [500, 500],
  correct: [470, 460], separable, lowerBound })

export const categoryResult = values => ({ titles: 240, right: 228, rightWithout: 208, gained: 24, lost: 4, ...values })

/** A saved report as the server sends it. `values` replaces whole parts of it. */
export const libraryContentsReport = (values = {}) => ({
  version: 'library_contents_self_check.v2', formulaVersion: 'library_contents_score_v1', mediaType: 'movie', libraryIds: [1, 2],
  titles: { total: 1000, tested: 1000, comparable: 1000 },
  descriptions: { status: 'available', titles: 990, prepared: 988,
    representation: { model: 'invented-embedding-model', digest: 'a'.repeat(64), dimensions: 768 } },
  contents: { titles: 1000, right: 930, averagePerLibrary: 0.9 },
  strong: { titles: 700, right: 698 },
  categories: categoryResult(),
  alternatives: { largestLibrary: { libraryId: 2, titles: 1000, right: 750, averagePerLibrary: 0.5 }, earlierAnswers: null },
  currentScoring: { status: 'compared', reason: null, leftOut: ['similar_titles', 'learned_patterns', 'earlier_placements'], titles: 300,
    current: { right: 210, averagePerLibrary: 0.72, withoutLibrary: 4 }, contents: { right: 264, averagePerLibrary: 0.86 } },
  operatorAnswers: { status: 'none', kinds: {} },
  bands: [], sources: [],
  libraries: [libraryResult(1), libraryResult(2)], pairs: [pairResult(1, 2)], pairLevels: [],
  ...values,
})

/** One media type of the response, tested and complete unless `values` says otherwise. */
export const libraryContentsEntry = (values = {}) => ({
  mediaType: 'movie', status: 'complete', reason: null, since: TESTED_AT, nextCheckAt: '2027-01-03T06:10:00.000Z', progress: null,
  libraries: [{ id: 1, name: 'Fixture Attic' }, { id: 2, name: 'Fixture Barn' }],
  testedAt: TESTED_AT, confirmedAt: TESTED_AT, report: libraryContentsReport(), ...values,
})

/** A media type without a result. */
export const withoutReport = (status, reason = null, values = {}) =>
  libraryContentsEntry({ status, reason, report: null, testedAt: null, confirmedAt: null, ...values })

export const libraryContentsResponse = (...mediaTypes) => ({ version: 'library_contents_self_check_status.v1', checkedAt: '2027-01-02T12:00:00.000Z',
  mediaTypes: mediaTypes.length > 0 ? mediaTypes : [libraryContentsEntry()], similarTitleData: null })

/** How many descriptions are prepared for finding similar titles, as the server counts them. */
export const similarTitleData = (prepared, total) => ({ prepared, total, countedAt: '2027-01-02T11:58:00.000Z' })
