/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, test } from '@playwright/test'
import { REASON_EXAMPLES, WAITING, contentsRecord, waitingTitle } from '../src/__tests__/fixtures/placementQuestion.js'
import { pauseList, pausedLibrary, placedTitle, placementList } from '../src/__tests__/fixtures/automaticPlacements.js'
import { moveList, unfinishedMove } from '../src/__tests__/fixtures/unfinishedMoves.js'

const WIDE = { width: 1280, height: 1100 }, NARROW = { width: 390, height: 844 }
/** High enough to have the whole part of a page in one picture. */
const PICTURE_HEIGHT = 3600
const LONG_NAME = 'Fixture shelf for the long winter evenings and everything that nobody has sorted yet'
const NAMES = ['Fixture Attic', LONG_NAME, 'Fixture Den']
const shelves = [...NAMES, 'Fixture Den'].map((name, index) => ({ id: index + 1, name, media_type: 'movie', is_active: true, arr_type: 'radarr', priority: index + 1 }))
/** A TV library may have the name of a movie library. */
const TV_SHELF = { id: 5, name: 'Fixture Attic', media_type: 'tv', is_active: true, arr_type: 'sonarr', priority: 5 }
const READ_AGAIN_MS = 6_000

const facts = { supports: [[{ code: 'similar_titles_share', count: 3, of: 10 }, { code: 'declared_rule_match' }], [{ code: 'similar_titles_share', count: 5, of: 10 }]],
  against: [[{ code: 'library_size', count: 12, of: 30 }], [{ code: 'declared_rule_conflict' }]] }
const SCORED = { ...REASON_EXAMPLES.close_candidates, contents: contentsRecord({ shares: [60, 40], ...facts }) }
const ago = days => new Date(Date.now() - days * 86_400_000).toISOString()

/** Every request is answered here. What `answers` holds can change on the way. */
async function answerRequests(page, answers) {
  const seen = { writes: [], errors: [] }
  page.on('pageerror', error => seen.errors.push(error.message))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request(), path = new globalThis.URL(request.url()).pathname
    let data = {}, status = 200
    if (path === '/api/setup/status') data = { setupRequired: false }
    if (['/api/auth/me', '/api/user/me', '/api/user/profile'].includes(path)) data = { id: 1, role: answers.role ?? 'admin', username: 'operator' }
    if (path === '/api/notifications') data = { data: [] }
    if (path === '/api/notifications/unread-count') data = { unread: 0 }
    if (path === '/api/reclassification/batches/activity') data = { batches: [], nextCursor: null }
    if (['/api/notifications/active', '/api/classification/progress', '/api/queue/pending', '/api/queue/failed'].includes(path)) data = []
    if (path === '/api/queue/live-stats') data = { queue: { pending: 0 }, health: { ai: false, worker: true } }
    if (path === '/api/libraries') data = answers.libraries ?? [...shelves, TV_SHELF]
    if (path === '/api/classification/moves/unfinished') data = moveList(answers.moves ?? [])
    // The other panels of these pages have their own tests. Here they get no answer that they would show.
    if (/^\/api\/(libraries|stats|media-server)\/./.test(path) || path.includes('native-intent-reconciliation') || path.includes('held-out-semantic')) status = 403
    if (path === '/api/libraries/tie-rules' && (answers.role ?? 'admin') === 'admin') { status = 200; data = { pairs: [] } }
    if (path === '/api/classification/pending') data = { items: answers.waiting ?? [] }
    if (path === '/api/classification/automatic-placements') data = placementList(answers.placed ?? [])
    if (path === '/api/libraries/placement-pauses') { status = 200; data = pauseList(answers.pauses ?? []) }
    if (request.method() !== 'GET') {
      seen.writes.push({ path, body: request.postDataJSON() });
      ({ status = 200, data = {} } = answers.write?.(path) ?? {})
    }
    await route.fulfill({ status, contentType: 'application/json', headers: { 'Cache-Control': 'no-store' }, body: JSON.stringify(data) })
  })
  return seen
}

/** One picture for each width. Nothing may be wider than the screen. */
async function takePictures(page, target, testInfo, name) {
  for (const [size, viewport] of [['wide', WIDE], ['narrow', NARROW]]) {
    await page.setViewportSize({ ...viewport, height: PICTURE_HEIGHT })
    if (size === 'narrow') await expect.poll(() => page.locator('aside').evaluate(element => element.getBoundingClientRect().right)).toBeLessThanOrEqual(0)
    await target.scrollIntoViewIfNeeded()
    expect(await target.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    const { x, width } = await target.boundingBox()
    expect(x).toBeGreaterThanOrEqual(0)
    expect(x + width).toBeLessThanOrEqual(viewport.width)
    await target.screenshot({ path: testInfo.outputPath(`${name}-${size}.png`) })
  }
  await page.setViewportSize(WIDE)
}

test('a question card explains itself, and nothing moves under the operator when the comparison arrives', async ({ page }, testInfo) => {
  test.setTimeout(90_000)
  await page.clock.install()
  const first = { id: '41', title: 'Invented winter film', names: NAMES, waitingSince: ago(4) }
  const second = { id: '42', title: 'Invented summer film', names: NAMES, waitingSince: ago(0) }
  const failed = { id: '43', title: 'Invented autumn film', names: NAMES, waitingSince: ago(1), input: REASON_EXAMPLES.source_failed }
  const answers = { waiting: [waitingTitle({ ...first, input: WAITING }), waitingTitle({ ...second, input: WAITING }), waitingTitle(failed)] }
  const seen = await answerRequests(page, answers)
  await page.setViewportSize(WIDE)
  await page.goto('/')
  const cards = page.locator('#needs-attention .action-item')
  await expect(cards).toHaveCount(3)
  await expect(cards.nth(0)).toContainText('Waiting 4 days')
  await expect(cards.nth(0)).toContainText('Comparing with your libraries…')
  await expect(cards.nth(1)).toContainText('Waiting since today')
  await expect(cards.nth(2)).toContainText("Classifarr couldn't finish checking Invented autumn film.")
  await expect(cards.nth(2).getByRole('button').first()).toHaveText('Try again')
  await takePictures(page, page.locator('#needs-attention'), testInfo, 'questions-waiting')

  // With the keyboard on a wide screen, and by touch on a narrow one, where nothing is focused or pointed at.
  for (const viewport of [WIDE, NARROW]) {
    await page.setViewportSize(viewport)
    answers.waiting = [waitingTitle({ ...first, input: WAITING }), waitingTitle({ ...second, input: WAITING }), waitingTitle(failed)]
    await page.clock.fastForward(READ_AGAIN_MS)
    await expect(cards.nth(0)).toContainText('Comparing with your libraries…')
    await cards.nth(1).getByRole('button', { name: 'Another library…' }).click()
    const select = cards.nth(1).getByRole('combobox', { name: 'Another library for Invented summer film' })
    await select.selectOption({ label: 'Fixture Den (#4)' })
    const confirm = cards.nth(1).getByRole('button', { name: 'Confirm Fixture Attic' })
    if (viewport === WIDE) await confirm.focus()
    else {
      await page.mouse.move(0, 0)
      await confirm.evaluate((button) => { button.scrollIntoView({ block: 'start' }); button.ownerDocument.activeElement.blur() })
    }
    const placeBefore = await confirm.boundingBox(), order = await cards.nth(1).getByRole('button').allTextContents()

    answers.waiting = [waitingTitle({ ...first, input: SCORED }), waitingTitle({ ...second, input: REASON_EXAMPLES.not_separable }), waitingTitle(failed)]
    await page.clock.fastForward(READ_AGAIN_MS)
    await expect(cards.nth(0)).toContainText('Two libraries fit Invented winter film about equally.')
    await expect(cards.nth(0)).toContainText('60 of 100 by scoring from library contents')
    await expect(cards.nth(1)).toContainText('hold the same kind of titles.')
    if (viewport === WIDE) await expect(confirm).toBeFocused()
    await expect(confirm).toBeEnabled()
    expect(await cards.nth(1).getByRole('button').allTextContents()).toEqual(order)
    await expect(select).toHaveValue('4')
    const placeAfter = await confirm.boundingBox()
    expect(Math.abs(placeAfter.y - placeBefore.y)).toBeLessThanOrEqual(1)
    await cards.nth(1).getByRole('button', { name: 'Another library…' }).click()
  }
  await cards.nth(0).getByText('Review 2 alternative candidates').click()
  await takePictures(page, page.locator('#needs-attention'), testInfo, 'questions-scored')

  const confirm = cards.nth(0).getByRole('button', { name: 'Confirm Fixture Attic' })
  await confirm.dblclick()
  await expect.poll(() => seen.writes.length).toBe(1)
  expect(seen.writes[0]).toMatchObject({ path: '/api/classification/pending/41/resolve', body: { action_id: 'confirm_destination', destination_library_id: 1 } })
  expect(seen.errors).toEqual([])
})

test('a question about two libraries that hold the same leads an administrator to the rules for them', async ({ page }, testInfo) => {
  test.setTimeout(90_000)
  const names = ['Movies', 'Movies 4K']
  const similar = count => [{ code: 'similar_titles_share', count, of: 10 }]
  const alike = waitingTitle({ title: 'Invented winter film', names,
    input: { ...REASON_EXAMPLES.not_separable, contents: contentsRecord({ shares: [52, 46], supports: [similar(5), similar(4)] }) } })
  const answers = { libraries: names.map((name, index) => ({ ...shelves[index], name })),
    waiting: [alike, waitingTitle({ id: '42', title: 'Invented summer film', names, input: SCORED })] }
  const seen = await answerRequests(page, answers)
  const cards = page.locator('#needs-attention .action-item'), rule = page.getByRole('link', { name: 'Set a rule for these two libraries' })
  await page.setViewportSize(WIDE)
  await page.goto('/')
  await expect(cards).toHaveCount(2, { timeout: 45_000 })
  await expect(rule).toHaveCount(1)
  await takePictures(page, cards.first(), testInfo, 'question-alike')
  await page.setViewportSize(NARROW)
  expect((await rule.boundingBox()).height).toBeGreaterThanOrEqual(44)
  await rule.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'Libraries with the same contents' })).toBeVisible({ timeout: 45_000 })
  expect(new globalThis.URL(page.url()).search).toBe('?tab=libraries')

  answers.role = 'user'
  await page.goto('/')
  await expect(cards.first()).toContainText('hold the same kind of titles.', { timeout: 45_000 })
  await expect(cards.first().getByRole('button', { name: 'Confirm Movies', exact: true })).toBeEnabled()
  await expect(rule).toHaveCount(0)
  expect(seen).toMatchObject({ writes: [], errors: [] })
})

test('Placed automatically: marking right, moving, and what happens when a move cannot be done now', async ({ page }, testInfo) => {
  const shelf = index => ({ id: index + 1, name: shelves[index].name })
  const answers = {
    placed: [placedTitle(9), placedTitle(8, { title: `Invented ${'very '.repeat(12)}long title`, library: shelf(1), days_left: 1,
      unreadable_limit: [{ library_id: 3, library_name: 'Fixture Den' }] }),
    placedTitle(7, { state: 'right', days_left: null }), placedTitle(6, { state: 'corrected', days_left: null, corrected_to: shelf(1) }),
    placedTitle(5, { state: 'aged', days_left: null }), placedTitle(4, { move: 'in_progress' }), placedTitle(3, { move: 'needs_attention', title: 'Invented & title? 3 100%' }),
    placedTitle(2, { move: 'stopped' })],
    pauses: [pausedLibrary(2, LONG_NAME)],
    moves: [unfinishedMove(3), unfinishedMove(2, { reason_code: 'move_classification_changed' })],
  }
  const seen = await answerRequests(page, answers)
  await page.setViewportSize(WIDE)
  await page.goto('/')
  const panel = page.getByRole('region', { name: 'Placed automatically' })
  const row = title => panel.getByRole('listitem').filter({ hasText: title })
  await expect(panel.getByRole('listitem')).toHaveCount(8)
  expect(await page.locator('html').evaluate(html => html.scrollHeight - html.clientHeight)).toBe(0)
  await expect(panel).toContainText(`Automatic placement into ${LONG_NAME} is paused. 3 of its last 20 automatic placements were moved to another library.`)
  await takePictures(page, panel, testInfo, 'placed')

  answers.write = () => ({ data: { classification_id: '9', state: 'right', changed: true } })
  await panel.getByRole('button', { name: 'Looks right: Invented title 9' }).focus()
  await page.keyboard.press('Enter')
  await expect(row('Invented title 9')).toContainText('Marked right')
  expect(seen.writes.splice(0).map(({ path }) => path)).toEqual(['/api/classification/automatic-placements/9/right'])

  const opener = panel.getByRole('button', { name: 'Move to…: Invented title 5' })
  await opener.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Move Invented title 5 to' })
  await expect(dialog.getByRole('heading')).toBeFocused()
  await dialog.getByRole('combobox', { name: 'Library' }).selectOption({ label: 'Fixture Den (#4)' })
  answers.write = () => ({ status: 409, data: { code: 'move_not_supported', message: 'The libraries use different Radarr servers.', record_only: true } })
  await dialog.getByRole('button', { name: 'Move and remember' }).dblclick()
  await expect(dialog.getByRole('alert')).toHaveText("Couldn't move it: The libraries use different Radarr servers.")
  await expect(dialog).toContainText('The files stay where they are. Classifarr remembers Fixture Den (#4) for this title.')
  await expect(dialog.getByRole('button', { name: 'Record it without moving' })).toBeEnabled()
  await takePictures(page, dialog, testInfo, 'move-refused')
  expect(seen.writes.splice(0)).toEqual([{ path: '/api/classification/reclassify', body: { classification_id: '5', target_library_id: 4 } }])

  // The answer is shown at once. Repeating the request would hide it and could start the move again.
  answers.write = () => ({ status: 503, data: { code: 'move_dependency_unavailable', message: 'Radarr does not answer.' } })
  await dialog.getByRole('button', { name: 'Move and remember' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('The move is being finished. Classifarr records it when the files are in place.', { timeout: 900 })
  await takePictures(page, dialog, testInfo, 'move-later')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(opener).toBeFocused()
  expect(seen.writes.splice(0)).toHaveLength(1)

  await opener.click()
  await dialog.getByRole('combobox', { name: 'Library' }).selectOption({ label: LONG_NAME })
  answers.write = () => ({ data: { success: true } })
  answers.placed = answers.placed.map(item => (item.classification_id === '5' ? { ...item, state: 'corrected', corrected_to: shelf(1) } : item))
  await dialog.getByRole('button', { name: 'Move and remember' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText(`Moved to ${LONG_NAME} and recorded.`)).toBeVisible()
  await expect(row('Invented title 5')).toContainText(`Moved to ${LONG_NAME}`)
  expect(seen.writes.splice(0)).toHaveLength(1)

  const resumed = pausedLibrary(2, LONG_NAME, { paused: false, corrected: 0, placements: 0 })
  answers.write = () => { answers.pauses = [resumed]; return { data: resumed } }
  await panel.getByRole('button', { name: `Resume automatic placement into ${LONG_NAME}` }).click()
  await expect(panel).toContainText('Resumed. Classifarr counts again from now.')
  await expect(panel).not.toContainText('is paused')
  expect(seen).toMatchObject({ writes: [{ path: '/api/libraries/2/placement-pause/resume' }], errors: [] })

  await expect(row('Invented & title? 3 100%').getByRole('link')).toHaveText('See Unfinished moves')
  await row('Invented title 2').getByRole('link', { name: 'See Unfinished moves' }).focus()
  await page.keyboard.press('Enter')
  const unfinished = page.getByRole('region', { name: 'Unfinished moves', exact: true })
  await expect(unfinished.getByRole('heading', { name: 'Unfinished moves', exact: true })).toBeInViewport()
  // The keyboard goes on there.
  await page.keyboard.press('Tab')
  await expect(unfinished.getByRole('button', { name: 'Check again: Invented title 3' })).toBeFocused()
  expect(seen.errors).toEqual([])
})

test('Libraries says which library is paused', async ({ page }, testInfo) => {
  const seen = await answerRequests(page, { pauses: [pausedLibrary(1, 'Fixture Attic'), pausedLibrary(2, LONG_NAME, { paused: false, corrected: 1 }),
    pausedLibrary(5, 'Fixture Attic', { media_type: 'tv', corrected: 5 })] })
  await page.setViewportSize(WIDE)
  await page.goto('/libraries')
  await expect(page.getByText('Automatic placement paused', { exact: true })).toHaveCount(2)
  const notice = page.getByRole('region', { name: 'Paused automatic placement' })
  await expect(notice).toContainText('Automatic placement into Fixture Attic (Movies) is paused. 3 of its last 20')
  await expect(notice).toContainText('Automatic placement into Fixture Attic (TV) is paused. 5 of its last 20')
  await takePictures(page, notice, testInfo, 'libraries-notice')
  await takePictures(page, page.locator('main .grid').filter({ hasText: 'Automatic placement paused' }), testInfo, 'libraries-cards')
  expect(seen).toMatchObject({ writes: [], errors: [] })
})
