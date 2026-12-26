/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, test } from '@playwright/test'
import { inUse, libraryPair, notInUse, notPassing, pairRule, placementEntry, placementTest } from '../src/__tests__/fixtures/contentsPlacement.js'
import { libraryContentsEntry, libraryContentsReport, libraryContentsResponse, libraryResult, pairResult, similarTitleData,
  withoutReport } from '../src/__tests__/fixtures/libraryContentsCheck.js'
import { normalizeEvaluationGaps } from '../src/utils/evaluationCoverageGaps.js'

const SIZES = { desktop: { width: 1280, height: 1000 }, phone: { width: 390, height: 844 } }
/** High enough to have a whole page in one picture. */
const PICTURE_HEIGHT = 4000
const TURN_ON_ALL = 'Turn on for every library that passes'

/** The example libraries: how many titles each one has, and what the test says about it. */
const TITLES = { 'Movies': 640, 'Movies 4K': 210, 'Family Movies': 412, 'Documentaries': 180, 'Classic Movies': 260, 'Concerts': 18, 'Action Movies': 390,
  'Thrillers': 310, 'TV Shows': 310 }
const [MOVIES, MOVIES_4K, FAMILY, DOCUMENTARIES, CLASSICS, CONCERTS, ACTION, THRILLERS, SHOWS] = Object.keys(TITLES)
const idOf = name => Object.keys(TITLES).indexOf(name) + 1
const found = (name, wouldPlaceRight, wrong = 0) => ({ test: placementTest({ testedTitles: TITLES[name], wouldPlace: wouldPlaceRight + wrong, wouldPlaceRight }) })
const alike = other => notPassing('not_separable', { notSeparableFrom: [{ libraryId: idOf(other), name: other }] })
const entryOf = (name, values) => placementEntry(idOf(name), name, values)
const startingEntries = () => [
  entryOf(MOVIES, alike(MOVIES_4K)),
  entryOf(MOVIES_4K, alike(MOVIES)),
  entryOf(FAMILY, { ...found(FAMILY, 331, 3), recent: { requests: 40, wouldPlace: 29, elsewhereThanPlaced: 1 } }),
  entryOf(DOCUMENTARIES, { ...inUse, ...found(DOCUMENTARIES, 151) }),
  entryOf(CLASSICS, { ...notInUse('confirm_again'), ...found(CLASSICS, 204, 2) }),
  entryOf(CONCERTS, notPassing('too_few_titles')),
  entryOf(ACTION, alike(THRILLERS)),
  entryOf(THRILLERS, alike(ACTION)),
  entryOf(SHOWS, { mediaType: 'tv', onlyOfItsKind: true, test: null }),
]
const pairOf = (first, second, values) => libraryPair({ libraryIds: [idOf(first), idOf(second)], names: [first, second], ...values })
const HISTORY = { version: 'evaluation_history_summary.v1', retentionDays: 30, windowLimit: 500, windows: 1, revisions: 1,
  groups: [{ latestAt: '2026-09-25T12:00:00Z', windows: 1, sampled: 60, eligible: 50, selected: 25, paired: 20, labeled: 5, gains: 2, regressions: 1,
    deferralsReduced: 3, deferralsIncreased: 1, moviePaired: 10, tvPaired: 10, gaps: normalizeEvaluationGaps(null, 0, true) }],
  providerCalls: 0, routingWrites: 0, promotionAllowed: false, fullPipelineAccuracy: null }

/** The finished test of these libraries. */
function finishedCheck() {
  const movies = startingEntries().filter(({ mediaType }) => mediaType === 'movie').map(({ libraryId: id, name }) => ({ id, name }))
  const total = movies.reduce((sum, { name }) => sum + TITLES[name], 0), all = total + TITLES[SHOWS]
  return { ...libraryContentsResponse(
    libraryContentsEntry({ libraries: movies, report: libraryContentsReport({
      libraryIds: movies.map(({ id }) => id), titles: { total, tested: total, comparable: total },
      contents: { titles: total, right: 1760, averagePerLibrary: 0.71 }, strong: { titles: 720, right: 713 },
      alternatives: { largestLibrary: { libraryId: idOf(MOVIES), titles: total, right: TITLES[MOVIES], averagePerLibrary: 0.125 }, earlierAnswers: null },
      currentScoring: { status: 'compared', reason: null, titles: 300, current: { right: 168, averagePerLibrary: 0.55, withoutLibrary: 4 },
        contents: { right: 213, averagePerLibrary: 0.7 } },
      libraries: movies.map(({ id, name }) => libraryResult(id, TITLES[name])),
      pairs: [[MOVIES, MOVIES_4K], [ACTION, THRILLERS]].map(([a, b]) => pairResult(idOf(a), idOf(b), { separable: false, lowerBound: 0.5 })) }) }),
    withoutReport('never_run', null, { mediaType: 'tv', libraries: [{ id: idOf(SHOWS), name: SHOWS }] })),
  similarTitleData: similarTitleData(all, all) }
}
/** A server with this state. `writes` has every request that would change something. */
async function startServer(page, { entries = startingEntries(), check = finishedCheck(), pairs = [], role = 'admin', refuse = null } = {}) {
  const server = { entries, pairs, writes: [], errors: [], refuse }
  const turnOn = (entry) => Object.assign(entry, inUse, { notInUse: null })
  const answer = {
    'GET /api/libraries/contents-placement': () => ({ libraries: server.entries }),
    'POST /api/libraries/contents-placement/enable-passing': ({ libraryIds }) => {
      const listed = server.entries.filter(({ libraryId }) => libraryIds.includes(libraryId))
      const passing = listed.filter(({ canEnable }) => canEnable)
      passing.forEach(turnOn)
      return { enabled: passing.map(({ libraryId }) => libraryId),
        skipped: listed.filter(entry => !passing.includes(entry)).map(({ libraryId, cannotEnable }) => ({ libraryId, reason: cannotEnable })) }
    },
    'GET /api/libraries/tie-rules': () => ({ pairs: server.pairs }),
    'PUT /api/libraries/tie-rules': ({ libraryIds, rule, chosenLibraryId }) => {
      const pair = server.pairs.find(({ libraryIds: ids }) => String(ids) === String(libraryIds))
      pair.rule = pairRule(rule, chosenLibraryId)
      return { ...pair.rule, libraryIds }
    },
  }
  page.on('pageerror', error => server.errors.push(error.message))
  await page.route(url => url.pathname.startsWith('/api/'), async (route) => {
    const request = route.request(), method = request.method(), path = new globalThis.URL(request.url()).pathname, body = request.postDataJSON()
    if (method !== 'GET') server.writes.push([method, path, body])
    let data = {}, status = 200
    if (path === '/api/setup/status') data = { setupRequired: false }
    if (['/api/auth/me', '/api/user/me'].includes(path)) data = { id: 1, role, username: 'operator' }
    if (path === '/api/notifications') data = { data: [] }
    if (path === '/api/notifications/unread-count') data = { unread: 0 }
    if (path === '/api/reclassification/batches/activity') data = { batches: [], nextCursor: null }
    if (['/api/notifications/active', '/api/classification/progress', '/api/queue/pending', '/api/queue/failed'].includes(path)) data = []
    if (path === '/api/queue/live-stats') data = { queue: { pending: 0 }, health: { ai: true, worker: true } }
    if (path === '/api/libraries') {
      data = server.entries.map(({ libraryId, name, mediaType }) => ({ id: libraryId, name, media_type: mediaType, priority: libraryId, is_active: true,
        arr_type: mediaType === 'tv' ? 'sonarr' : 'radarr' }))
    }
    // The other panels of these pages have their own tests. Here they get no answer that they would show.
    if (/^\/api\/(libraries|stats|media-server)\/./.test(path) || path.includes('native-intent-reconciliation') || path.includes('held-out-semantic')) status = 403
    if (role === 'admin') {
      const known = answer[`${method} ${path}`], single = /^\/api\/libraries\/(\d+)\/contents-placement$/.exec(path)
      if (path === '/api/stats/evaluation-history') { status = 200; data = HISTORY }
      if (path === '/api/stats/library-contents') { status = 200; data = check }
      if (known) { status = 200; data = known(body) }
      if (method === 'DELETE' && path.startsWith('/api/libraries/tie-rules/')) {
        status = 200
        const pair = server.pairs.find(({ rule }) => rule && path.endsWith(rule.id))
        data = { ...pair.rule, libraryIds: pair.libraryIds }
        pair.rule = null
        server.pairs = server.pairs.filter(({ notSeparable, rule }) => notSeparable || rule)
      }
      if (single) {
        const entry = server.entries.find(({ libraryId }) => libraryId === Number(single[1]))
        if (server.refuse) {
          Object.assign(entry, notPassing(server.refuse))
          status = 409
          data = { error: 'library_not_passing', reason: server.refuse }
        } else {
          status = 200
          data = body.enabled ? turnOn(entry) : Object.assign(entry, { enabled: false, enabledAt: null, state: 'off', notInUse: null })
        }
      }
    }
    await route.fulfill({ status, contentType: 'application/json', headers: { 'Cache-Control': 'no-store' }, body: JSON.stringify(data) })
  })
  return server
}

/** The first page of a run is slow while the development server prepares it. */
async function open(page, path, first) {
  await page.goto(path)
  await expect(first).toBeVisible({ timeout: 45_000 })
}
const pageWidth = page => page.locator('html').evaluate(element => element.scrollWidth)
const switchOf = (page, name) => page.getByRole('switch', { name: `Placement from contents for ${name}`, exact: true })
const pairCard = page => page.locator('main').getByRole('heading', { name: 'Libraries with the same contents' }).locator('xpath=ancestor::div[2]')

/** A picture from the top of `first` to the end of `last`, with nothing cut off, moving or in front of it. `margin` is above and below. */
async function picture(page, testInfo, name, size, first, last = first, margin = 16) {
  const { width, height } = SIZES[size]
  await page.setViewportSize({ width, height: PICTURE_HEIGHT })
  await expect(page.getByRole('button', { name: /^Dismiss notification/ })).toHaveCount(0, { timeout: 15_000 })
  if (size === 'phone') await expect.poll(() => page.locator('aside').evaluate(element => element.getBoundingClientRect().right)).toBeLessThanOrEqual(0)
  await expect(first).toHaveCSS('opacity', '1')
  await first.scrollIntoViewIfNeeded()
  expect(await pageWidth(page)).toBeLessThanOrEqual(width)
  const [top, end] = [await first.boundingBox(), await last.boundingBox()]
  const x = Math.max(0, Math.min(top.x, end.x) - 16), y = Math.max(0, top.y - margin)
  const right = Math.min(width, Math.max(top.x + top.width, end.x + end.width) + 16), bottom = end.y + end.height + margin
  expect(bottom).toBeLessThanOrEqual(PICTURE_HEIGHT)
  await page.screenshot({ path: testInfo.outputPath(`${name}-${size}.png`), animations: 'disabled', clip: { x, y, width: right - x, height: bottom - y } })
  await page.setViewportSize({ width, height })
}

for (const [size, viewport] of Object.entries(SIZES)) {
  test.describe(size, () => {
    test.use({ viewport })
    test.describe.configure({ timeout: 90_000 })

    test('one library is turned on after its figures were confirmed, and off again, with the keyboard', async ({ page }, testInfo) => {
      const server = await startServer(page)
      const control = switchOf(page, FAMILY)
      await open(page, '/libraries', control)
      await expect(control).not.toBeChecked()
      await expect(control).toHaveAccessibleDescription('Off. You can turn it on.')
      await control.focus()
      await page.keyboard.press('Space')
      const dialog = page.getByRole('dialog', { name: 'Turn on placement from contents for "Family Movies"?' })
      await expect(dialog).toContainText('Of 412 tested titles in this library, 331 would have been placed here without asking at your threshold (85). ' +
        '3 titles from other libraries would have been placed here too.')
      await expect(dialog).toContainText('Of the last 40 requests that pointed to this library, 29 would have been placed without asking; 1 of them ended in another library.')
      await picture(page, testInfo, 'one-library-question', size, dialog)
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(control).toBeFocused()
      expect(server.writes).toEqual([])

      await page.keyboard.press('Space')
      await dialog.getByRole('button', { name: 'Turn on', exact: true }).dblclick()
      await expect(dialog).toHaveCount(0)
      await expect(control).toBeChecked()
      await expect(control).toHaveAccessibleDescription('On and in use.')
      await expect(control).toBeFocused()
      await page.keyboard.press('Space')
      await expect(control).not.toBeChecked()
      expect(server.writes).toEqual([true, false].map(enabled => ['PUT', `/api/libraries/${idOf(FAMILY)}/contents-placement`, { enabled }]))
      expect(server.errors).toEqual([])
      expect(new globalThis.URL(page.url()).pathname).toBe('/libraries')
    })

    test('each library says what holds, why it cannot be used, and what to do about it', async ({ page }, testInfo) => {
      const server = await startServer(page), dialog = page.getByRole('dialog')
      await open(page, '/libraries', switchOf(page, MOVIES))
      for (const [name, isOn, canBeChanged, description] of [
        [MOVIES, false, false, /^Off\. Its contents can't be told apart from Movies 4K\./],
        [FAMILY, false, true, 'Off. You can turn it on.'],
        [DOCUMENTARIES, true, true, 'On and in use.'],
        [CLASSICS, true, true, 'On, but not in use: the scoring changed with an update. Check the new test result and confirm.'],
        [CONCERTS, false, false, 'Off. Fewer than 30 titles, which is too few to judge by.'],
        [SHOWS, false, true, 'Off. You can turn it on.'],
      ]) {
        await expect(switchOf(page, name)).toBeChecked({ checked: isOn })
        await expect(switchOf(page, name)).toBeEnabled({ enabled: canBeChanged })
        await expect(switchOf(page, name)).toHaveAccessibleDescription(description)
      }
      // On a phone the buttons beside the heading start above it.
      await picture(page, testInfo, 'libraries', size, page.getByRole('heading', { name: 'Libraries', exact: true }).locator('..'),
        page.locator('main .grid').filter({ has: switchOf(page, MOVIES) }))

      await page.getByRole('button', { name: `Confirm placement from contents for ${CLASSICS}` }).click()
      await picture(page, testInfo, 'confirm-after-an-update', size, dialog)
      await dialog.getByRole('button', { name: 'Confirm', exact: true }).click()
      await expect(switchOf(page, CLASSICS)).toHaveAccessibleDescription('On and in use.')

      await switchOf(page, SHOWS).click()
      await expect(dialog).toContainText('TV Shows is your only TV library. Every TV request will be placed here without asking')
      await picture(page, testInfo, 'only-library-question', size, dialog)
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()

      // The library stops passing while the figures are read.
      await switchOf(page, FAMILY).click()
      server.refuse = 'test_out_of_date'
      await dialog.getByRole('button', { name: 'Turn on', exact: true }).click()
      await expect(dialog.getByRole('alert')).toHaveText('It was not turned on. The last test is more than a week old. The next one runs by itself.')
      await expect(dialog.getByRole('alert')).toBeFocused()
      await picture(page, testInfo, 'one-library-refused', size, dialog)
      await dialog.getByRole('button', { name: 'Close', exact: true }).click()
      await expect(switchOf(page, FAMILY)).toBeDisabled()
      await expect(page.getByText('Off. The last test is more than a week old. The next one runs by itself.')).toBeFocused()

      await page.getByRole('link', { name: 'Set a rule for libraries with the same contents' }).first().click()
      await expect(page.getByRole('heading', { name: 'Libraries with the same contents' })).toBeVisible({ timeout: 45_000 })
      expect(server.errors).toEqual([])
    })

    test('every library that passes is turned on in one step, and the skipped ones are named', async ({ page }, testInfo) => {
      const server = await startServer(page)
      const overview = page.getByRole('region', { name: 'Placement from contents', exact: true })
      const summary = page.getByRole('region', { name: 'Scoring from library contents', exact: true })
      await open(page, '/', overview)
      for (const line of ['On and in use: Documentaries.', 'On, but not in use for Classic Movies: the scoring changed with an update.',
        'Off: 7 libraries. 2 of them can be turned on.']) {
        await expect(overview).toContainText(line)
      }
      await expect(summary).toContainText('Similar-title data: 2,730 of 2,730 descriptions prepared.')
      // The next part of the page is close.
      await picture(page, testInfo, 'command-center', size, summary, summary, 4)
      await overview.getByRole('button', { name: TURN_ON_ALL }).click()
      const dialog = page.getByRole('dialog', { name: 'Turn on placement from contents' })
      await expect(dialog.getByRole('listitem')).toHaveCount(2)
      await expect(dialog.getByRole('listitem').filter({ hasText: FAMILY })).toContainText('Of 412 tested titles in this library, 331 would have been placed here')
      await expect(dialog.getByRole('listitem').filter({ hasText: SHOWS })).toContainText('TV Shows is your only TV library.')
      await picture(page, testInfo, 'all-libraries-question', size, dialog)

      // One of them stops passing while the list is read.
      Object.assign(server.entries.find(({ name }) => name === FAMILY), notPassing('test_out_of_date'))
      await dialog.getByRole('button', { name: 'Turn on for these 2 libraries' }).dblclick()
      const result = dialog.getByRole('status')
      await expect(result).toContainText('Turned on for: TV Shows.')
      await expect(result.getByRole('listitem')).toHaveText(['Family Movies: The last test is more than a week old. The next one runs by itself.'])
      await expect(result).toBeFocused()
      await picture(page, testInfo, 'all-libraries-result', size, dialog)
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(overview.getByRole('button')).toHaveCount(0)
      await expect(overview.getByRole('heading')).toBeFocused()
      await expect(overview).toContainText('On and in use: Documentaries and TV Shows.')
      expect(server.writes).toEqual([['POST', '/api/libraries/contents-placement/enable-passing', { libraryIds: [idOf(FAMILY), idOf(SHOWS)] }]])
      expect(server.errors).toEqual([])
    })

    test('a rule for two libraries with the same contents is set, used and removed', async ({ page }, testInfo) => {
      const server = await startServer(page, { pairs: [pairOf(MOVIES, MOVIES_4K), pairOf(ACTION, THRILLERS, { pairLevel: null })] })
      const pair = page.getByRole('listitem').filter({ hasText: 'Movies and Movies 4K' })
      const options = page.getByRole('group', { name: 'Movies and Movies 4K' })
      const openRules = () => open(page, '/settings?tab=libraries', options)
      await openRules()
      await options.getByRole('radio', { name: 'Keep asking me' }).focus()
      await page.keyboard.press('ArrowDown')
      await expect(options.getByRole('radio', { name: 'Always Movies', exact: true })).toBeChecked()
      await options.getByText('4K requests to Movies 4K, standard requests to Movies').click()
      expect(server.writes).toEqual([])
      const save = page.getByRole('button', { name: 'Save the rule for Movies and Movies 4K' })
      await save.dblclick()
      await expect(pair.getByRole('status')).toHaveText('Rule now: 4K requests to Movies 4K, standard requests to Movies.')
      await expect(pair.getByRole('status')).toBeFocused()
      await picture(page, testInfo, 'pair-rules', size, pairCard(page))

      // With the rule, the test judges the two libraries together.
      for (const [name, other] of [[MOVIES, MOVIES_4K], [MOVIES_4K, MOVIES]]) {
        Object.assign(server.entries.find(entry => entry.name === name), { canEnable: true, cannotEnable: null,
          pair: { withLibraryId: idOf(other), verifiedLevel: 85, rule: 'by_request_quality', chosenLibraryId: idOf(MOVIES_4K) },
          test: placementTest({ withLibraryId: idOf(other), testedTitles: 850, wouldPlace: 704, wouldPlaceRight: 702 }) })
      }
      await open(page, '/libraries', switchOf(page, MOVIES_4K))
      await switchOf(page, MOVIES_4K).click()
      const dialog = page.getByRole('dialog', { name: 'Turn on placement from contents for "Movies 4K"?' })
      await expect(dialog).toContainText('Your rule sends 4K requests to this library and standard requests to Movies.')
      await picture(page, testInfo, 'library-with-a-rule-question', size, dialog)

      server.pairs.push(pairOf(FAMILY, CLASSICS, { notSeparable: false, pairLevel: null, rule: pairRule('always', idOf(FAMILY), '0198f000-0000-7000-8000-000000000009') }))
      await openRules()
      await picture(page, testInfo, 'pair-rule-not-needed', size, page.getByRole('listitem').filter({ hasText: 'No longer needed:' }))
      await options.getByRole('radio', { name: 'Keep asking me' }).check()
      await save.click()
      await expect(pair.getByRole('status')).toHaveText('No rule now: Classifarr asks you.')
      await page.getByRole('button', { name: 'Remove the rule for Family Movies and Classic Movies' }).click()
      await expect(page.getByText('No longer needed:')).toHaveCount(0)
      await expect(page.getByRole('heading', { name: 'Libraries with the same contents' })).toBeFocused()
      expect(server.writes).toEqual([
        ['PUT', '/api/libraries/tie-rules', { libraryIds: [idOf(MOVIES), idOf(MOVIES_4K)], rule: 'by_request_quality', chosenLibraryId: idOf(MOVIES_4K) }],
        ['DELETE', '/api/libraries/tie-rules/0198f000-0000-7000-8000-000000000001', null],
        ['DELETE', '/api/libraries/tie-rules/0198f000-0000-7000-8000-000000000009', null]])
      expect(server.errors).toEqual([])

      server.pairs = []
      await page.reload()
      await expect(page.getByText("When the test of your libraries finds two that it can't tell apart, they are listed here.")).toBeVisible()
      await picture(page, testInfo, 'pair-rules-none', size, pairCard(page))
    })

    test('an account that is not an administrator sees no switch and nothing broken', async ({ page }, testInfo) => {
      const server = await startServer(page, { role: 'user' })
      await open(page, '/libraries', page.locator('h3', { hasText: FAMILY }))
      await expect(page.getByRole('switch')).toHaveCount(0)
      await expect(page.getByText('Placement from contents')).toHaveCount(0)
      await open(page, '/settings?tab=libraries', page.getByText('Only an administrator who is signed in can see and change these rules.'))
      await picture(page, testInfo, 'not-an-administrator', size, pairCard(page))
      expect(server).toMatchObject({ writes: [], errors: [] })
    })

    test('a very long name fits everywhere, also while the first test and its data are not finished', async ({ page }) => {
      const LONG = 'A very long library name that somebody wrote as a whole sentence and that has to fit on a small screen as well', OTHER = `${LONG} too`
      const movies = [{ id: 1, name: LONG }, { id: 2, name: OTHER }, { id: 3, name: MOVIES }, { id: 4, name: `${LONG} 4` }]
      const server = await startServer(page, {
        entries: [placementEntry(1, LONG, notInUse('not_separable', { notSeparableFrom: [{ libraryId: 2, name: OTHER }] })),
          placementEntry(2, OTHER, notPassing('not_separable', { notSeparableFrom: [{ libraryId: 1, name: LONG }] })),
          placementEntry(3, MOVIES, notPassing('no_similar_titles')), placementEntry(4, `${LONG} 4`)],
        check: { ...libraryContentsResponse(libraryContentsEntry({ libraries: movies, status: 'running', progress: { tested: 12_400, total: 50_000 },
          report: libraryContentsReport({ libraryIds: [1, 2, 3, 4], libraries: movies.map(({ id }) => libraryResult(id)),
            pairs: [pairResult(1, 2, { separable: false, lowerBound: 0.5 })] }) })), similarTitleData: similarTitleData(41_200, 97_300) },
        pairs: [libraryPair({ names: [LONG, OTHER] })],
      })
      const fits = async (part) => {
        await expect(part).toBeVisible({ timeout: 45_000 })
        expect(await pageWidth(page)).toBeLessThanOrEqual(viewport.width)
        expect(await part.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
      }
      const dialog = page.getByRole('dialog'), cards = page.locator('main .grid').filter({ has: switchOf(page, LONG) })
      await page.goto('/libraries')
      await fits(cards)
      await expect(switchOf(page, LONG)).toHaveAccessibleDescription(new RegExp(`^On, but not in use: its contents can't be told apart from ${OTHER}\\.`))
      await expect(page.getByText('Similar-title data: 41,200 of 97,300 descriptions prepared.')).toHaveCount(1)
      await switchOf(page, `${LONG} 4`).click()
      await fits(dialog)

      await page.goto('/')
      const summary = page.getByRole('region', { name: 'Scoring from library contents', exact: true })
      await fits(summary)
      await expect(summary).toContainText('Similar-title data: 41,200 of 97,300 descriptions prepared.')
      await expect(summary).toContainText('Testing: 12,400 of 50,000 titles.')
      await summary.getByRole('button', { name: TURN_ON_ALL }).click()
      await fits(dialog)

      await page.goto('/settings?tab=libraries')
      await fits(page.getByRole('group', { name: `${LONG} and ${OTHER}` }))
      expect(server).toMatchObject({ writes: [], errors: [] })
    })
  })
}
