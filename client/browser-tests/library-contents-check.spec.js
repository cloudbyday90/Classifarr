/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, test } from '@playwright/test'
import { categoryResult, libraryContentsEntry, libraryContentsReport, libraryContentsResponse, libraryResult, pairResult,
  withoutReport } from '../src/__tests__/fixtures/libraryContentsCheck.js'
import { normalizeEvaluationGaps } from '../src/utils/evaluationCoverageGaps.js'

/** High enough to have each part of a page in one picture. */
const WIDE = { width: 1280, height: 1400 }, NARROW = { width: 390, height: 2400 }
const LONG_NAME = 'Fixture shelf for the long winter evenings and everything that nobody has sorted yet'
const NAMES = ['Fixture Attic', LONG_NAME, 'Fixture Cellar', 'Fixture Den', 'Fixture Eaves']
const libraries = [...NAMES.map((name, index) => ({ id: index + 1, name, media_type: 'movie' })),
  { id: 6, name: 'Fixture Stage', media_type: 'tv' }, { id: 7, name: 'Fixture Old Shelf', media_type: 'movie', is_active: false }]
  .map((library, index) => ({ arr_type: library.media_type === 'tv' ? 'sonarr' : 'radarr', priority: index + 1, is_active: true, ...library }))
const movies = libraries.filter(({ media_type, is_active }) => media_type === 'movie' && is_active).map(({ id, name }) => ({ id, name }))

const alike = (first, second, lowerBound) => pairResult(first, second, { separable: false, lowerBound })
const RESULT = libraryContentsEntry({ libraries: movies, report: libraryContentsReport({
  libraryIds: movies.map(({ id }) => id),
  libraries: [libraryResult(1), libraryResult(2), libraryResult(3), libraryResult(4, 500, { status: 'not_reliable', titles: 120, agreed: 109 }), libraryResult(5, 0)],
  pairs: [pairResult(1, 2), alike(2, 3, 0.6), pairResult(4, 5)],
  operatorAnswers: { status: 'scored', kinds: { correction: { contents: { titles: 40, right: 30 }, largestLibrary: { titles: 40, right: 20 } } } },
}) })
const ONLY_SHOW_LIBRARY = withoutReport('never_run', null, { mediaType: 'tv', libraries: [{ id: 6, name: 'Fixture Stage' }] })
const WITHOUT_CATEGORIES = libraryContentsEntry({ libraries: movies,
  report: { ...RESULT.report, categories: categoryResult({ titles: 0, right: 0, rightWithout: 0, gained: 0, lost: 0 }) } })

const HISTORY = { version: 'evaluation_history_summary.v1', retentionDays: 30, windowLimit: 500, windows: 1, revisions: 1,
  groups: [{ latestAt: '2026-09-25T12:00:00Z', windows: 1, sampled: 60, eligible: 50, selected: 25, paired: 20, labeled: 5, gains: 2, regressions: 1,
    deferralsReduced: 3, deferralsIncreased: 1, moviePaired: 10, tvPaired: 10, gaps: normalizeEvaluationGaps(null, 0, true) }],
  providerCalls: 0, routingWrites: 0, promotionAllowed: false, fullPipelineAccuracy: null }
const REPORT = { libraries: [{ id: 1, name: 'Fixture Attic', media_type: 'movie', items: 500, evaluated: 500, failed: 0, categories: { anime: 40 } }],
  evidence: { evaluated: 500, genre_ids: 490, keywords: 300, original_language: 480, certificate_band: 200 },
  requests: { window_days: 30, evaluated: 20, with_categories: 5, failed: 0 }, last_evaluation: { at: '2026-01-02T03:04:05Z', status: 'completed' } }

/** Every request is answered here. `answers.contents` is the answer that is being tested, and can change on the way. */
async function answerRequests(page, answers) {
  const seen = { writes: 0, reads: 0, errors: [] }
  page.on('pageerror', error => seen.errors.push(error.message))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const path = new globalThis.URL(route.request().url()).pathname
    if (route.request().method() !== 'GET') seen.writes++
    let data = {}, status = 200
    if (path === '/api/setup/status') data = { setupRequired: false }
    if (['/api/auth/me', '/api/user/me'].includes(path)) data = { id: 1, role: 'admin', username: 'operator' }
    if (path === '/api/notifications') data = { data: [] }
    if (path === '/api/notifications/unread-count') data = { unread: 0 }
    if (path === '/api/reclassification/batches/activity') data = { batches: [], nextCursor: null }
    if (['/api/notifications/active', '/api/classification/progress', '/api/queue/pending', '/api/queue/failed',
      '/api/settings/confidence/history'].includes(path)) data = []
    if (path === '/api/queue/live-stats') data = { queue: { pending: 0 }, health: { ai: true, worker: true } }
    if (path === '/api/libraries') data = answers.libraries ?? libraries
    // The other panels of these pages have their own tests. Here they get no answer that they would show.
    if (/^\/api\/(libraries|stats|media-server)\/./.test(path) || path.includes('native-intent-reconciliation') || path.includes('held-out-semantic')) status = 403
    if (path === '/api/stats/evaluation-history') { status = 200; data = HISTORY }
    if (path === '/api/settings/content-categories') data = { enabled: true, include_supporting: false, in_ai_prompts: false }
    if (path === '/api/settings/content-categories/report') data = REPORT
    if (path === '/api/stats/library-contents') {
      seen.reads++
      status = Number.isInteger(answers.contents) ? answers.contents : 200
      if (status === 200) data = libraryContentsResponse(...answers.contents)
    }
    await route.fulfill({ status, contentType: 'application/json', headers: { 'Cache-Control': 'no-store' }, body: JSON.stringify(data) })
  })
  return seen
}

const menuIsClosed = page => expect.poll(() => page.locator('aside').evaluate(element => element.getBoundingClientRect().right)).toBeLessThanOrEqual(0)

/** One picture for each width and colour preference. Nothing may be wider than the screen. */
async function takePictures(page, target, testInfo, name) {
  for (const [size, viewport] of [['wide', WIDE], ['narrow', NARROW]]) {
    await page.setViewportSize(viewport)
    if (size === 'narrow') await menuIsClosed(page)
    for (const colorScheme of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme })
      await target.scrollIntoViewIfNeeded()
      expect(await target.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
      const { x, width } = await target.boundingBox()
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x + width).toBeLessThanOrEqual(viewport.width)
      await target.screenshot({ path: testInfo.outputPath(`${name}-${size}-${colorScheme}.png`) })
    }
  }
  await page.setViewportSize(WIDE)
}

const card = (page, name) => page.locator('h3', { hasText: name }).locator('xpath=ancestor::*[contains(., "Priority:")][1]')

test('Command Center shows how scoring from library contents did, and what the test is doing', async ({ page }, testInfo) => {
  await page.clock.install()
  const answers = { contents: [RESULT, ONLY_SHOW_LIBRARY] }
  const seen = await answerRequests(page, answers)
  await page.goto('/')
  const summary = page.getByRole('region', { name: 'Scoring from library contents', exact: true })
  const all = summary.getByRole('table', { name: 'All 1,000 titles' })
  await expect(all.getByRole('row', { name: /^Scoring from library contents/ })).toContainText('930 (93%)')
  await expect(all.getByRole('row', { name: /^Always the largest library/ })).toContainText('750 (75%)')
  const beside = summary.getByRole('table', { name: 'Beside the current scoring, on 300 titles' })
  await expect(beside.getByRole('row', { name: /^Current scoring/ })).toContainText('210 (70%)')
  await expect(beside.getByRole('row', { name: /^Scoring from library contents/ })).toContainText('264 (88%)')
  await expect(summary).toContainText('Of those, 698 (99%) were right.')
  await expect(summary.getByRole('region', { name: 'TV shows' })).toContainText('The only TV library, so there is nothing to tell apart.')
  await expect(summary.getByRole('button')).toHaveCount(0)
  await takePictures(page, summary, testInfo, 'command-center-result')

  const refresh = async (contents) => { answers.contents = contents; await page.clock.fastForward(301_000) }
  await refresh([libraryContentsEntry({ ...RESULT, status: 'running', progress: { tested: 250, total: 900 } }),
    withoutReport('running', null, { mediaType: 'tv' })])
  await expect(summary).toContainText('Testing now (250 of 900 titles).')
  await expect(summary).toContainText('The results below are from')
  await takePictures(page, summary, testInfo, 'command-center-running')

  await refresh([withoutReport('never_run', null, { libraries: movies }), withoutReport('not_possible', 'no_libraries', { mediaType: 'tv', libraries: [] })])
  await expect(summary.getByRole('region', { name: 'Movies' })).toContainText('Not tested yet.')
  await expect(summary.getByRole('region', { name: 'TV shows' })).toContainText('There are no active libraries.')
  await expect(summary.getByRole('table')).toHaveCount(0)
  await takePictures(page, summary, testInfo, 'command-center-no-result')

  await refresh(503)
  // The request is repeated for about seven seconds first.
  await expect(summary.getByRole('status')).toHaveText("The results can't be loaded right now. They will be loaded again automatically.", { timeout: 15_000 })
  await refresh(403)
  await expect(summary).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Evaluation progress' })).toContainText('20 completed comparisons from 50 candidate items')
  expect(seen).toMatchObject({ writes: 0, errors: [] })
})

test('Libraries has one line for each library that was tested', async ({ page }, testInfo) => {
  const answers = { contents: [RESULT, ONLY_SHOW_LIBRARY] }
  const seen = await answerRequests(page, answers)
  await page.goto('/libraries')
  await expect(card(page, 'Fixture Attic')).toContainText("Library contents: Reliable enough for automatic placement, but that isn't available yet")
  await expect(card(page, LONG_NAME)).toContainText("Library contents: Can't be told apart from Fixture Cellar")
  await expect(card(page, 'Fixture Cellar')).toContainText(`Library contents: Can't be told apart from ${LONG_NAME}`)
  // An empty library does not keep the others from having their own result.
  await expect(card(page, 'Fixture Den')).toContainText('Library contents: Not reliable enough yet (right for 91% of 120 titles)')
  await expect(card(page, 'Fixture Eaves')).toContainText('Library contents: Not enough titles yet (0 of 30)')
  await expect(card(page, 'Fixture Stage')).toContainText('Library contents: The only TV library, so there is nothing to tell apart')
  await expect(card(page, 'Fixture Old Shelf')).not.toContainText('Library contents')
  const cards = page.locator('main .grid').filter({ has: page.locator('h3', { hasText: 'Fixture Attic' }) })
  await takePictures(page, cards, testInfo, 'libraries-result')

  answers.contents = [withoutReport('running', null, { libraries: movies, progress: { tested: 250, total: 900 } }), ONLY_SHOW_LIBRARY]
  await page.reload()
  await expect(card(page, 'Fixture Attic')).toContainText('Library contents: Testing now (250 of 900 titles)')
  await takePictures(page, cards, testInfo, 'libraries-running')

  answers.contents = [withoutReport('never_run', null, { libraries: movies }), ONLY_SHOW_LIBRARY]
  await page.reload()
  await expect(card(page, 'Fixture Attic')).toContainText('Library contents: Not tested yet')

  answers.contents = 403
  const reads = seen.reads
  await page.reload()
  await expect(card(page, 'Fixture Attic')).toContainText('Priority:')
  await expect.poll(() => seen.reads).toBe(reads + 1)
  await expect(page.getByText('Library contents:')).toHaveCount(0)
  await takePictures(page, cards, testInfo, 'libraries-refused')
  expect(seen).toMatchObject({ writes: 0, errors: [] })
})

test('Libraries stays readable with 64 libraries that are all alike', async ({ page }, testInfo) => {
  const many = Array.from({ length: 64 }, (_, index) => ({ ...libraries[0], id: index + 1, name: `${LONG_NAME} ${index + 1}` }))
  const ids = many.map(({ id }) => id)
  await answerRequests(page, { libraries: many, contents: [libraryContentsEntry({ libraries: many.map(({ id, name }) => ({ id, name })),
    report: libraryContentsReport({ libraryIds: ids, libraries: ids.map(id => libraryResult(id)),
      pairs: ids.flatMap(id => ids.filter(other => other > id).map(other => alike(id, other, 0.5))) }) })] })
  await page.goto('/libraries')
  await expect(page.getByText(`Can't be told apart from ${LONG_NAME} 1, ${LONG_NAME} 2 and 61 more`)).toHaveCount(62)
  await page.setViewportSize(NARROW)
  await menuIsClosed(page)
  expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth)).toBeLessThanOrEqual(NARROW.width)
  await page.screenshot({ path: testInfo.outputPath('libraries-many-narrow.png') })
})

test('Confidence settings say whether categories help, only when there is enough to say it', async ({ page }, testInfo) => {
  const answers = { contents: [RESULT, ONLY_SHOW_LIBRARY] }
  const seen = await answerRequests(page, answers)
  const found = page.getByRole('region', { name: 'What was found', exact: true })
  const states = [
    ['result', answers.contents, 'Categories help to tell your libraries apart. The last test of scoring from library contents had 240 movies with a category: ' +
      '228 (95%) got the right library with it, and 208 (87%) without it.'],
    ['without-categories', [WITHOUT_CATEGORIES], 'That is normal at first: titles are checked for categories when their library is synced, and not every title has one.'],
    ['running', [withoutReport('running', null, { libraries: movies, progress: { tested: 250, total: 900 } })],
      "It isn't known yet whether categories help to tell your libraries apart. Movies: Testing now (250 of 900 titles)."],
  ]
  for (const [name, contents, text] of states) {
    answers.contents = contents
    await page.goto('/settings?tab=confidence')
    await expect(found).toContainText(text)
    await takePictures(page, found, testInfo, `confidence-${name}`)
  }

  answers.contents = 403
  await page.goto('/settings?tab=confidence')
  await expect(found.getByRole('row', { name: /Fixture Attic/ })).toContainText('Anime: 40')
  await expect(found).not.toContainText('tell your libraries apart')
  await expect(found.getByRole('alert')).toHaveCount(0)
  await takePictures(page, found, testInfo, 'confidence-refused')
  expect(seen).toMatchObject({ writes: 0, errors: [] })
})
