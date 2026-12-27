/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, test } from '@playwright/test'
import { givenUp, moveId, moveList, unfinishedMove, waitingMove } from '../src/__tests__/fixtures/unfinishedMoves.js'

const LONG = 'AVeryLongFolderNameThatHasNoPlaceToBreakAndIsWiderThanAPhone'.repeat(3)

/** A server with these unfinished moves. `writes` has every request that would change something. */
async function startServer(page, moves) {
  const server = { moves, writes: [], errors: [] }
  page.on('pageerror', error => server.errors.push(error.message))
  await page.route(url => url.pathname.startsWith('/api/'), async (route) => {
    const request = route.request(), path = new globalThis.URL(request.url()).pathname
    let data = {}, status = 200
    if (request.method() !== 'GET') server.writes.push([request.method(), path])
    if (path === '/api/setup/status') data = { setupRequired: false }
    if (['/api/auth/me', '/api/user/me'].includes(path)) data = { id: 1, role: 'admin', username: 'operator' }
    if (path === '/api/notifications') data = { data: [] }
    if (path === '/api/notifications/unread-count') data = { unread: 0 }
    if (['/api/libraries', '/api/classification/progress', '/api/queue/pending', '/api/queue/failed', '/api/notifications/active'].includes(path)) data = []
    if (path === '/api/queue/live-stats') data = { queue: {}, health: { ai: true, worker: true } }
    if (path === '/api/reclassification/batches/activity') data = { batches: [], nextCursor: null }
    if (path === '/api/classification/moves/unfinished') data = moveList(server.moves)
    if (path === `/api/classification/moves/${moveId(1)}/check`) {
      status = 409
      data = { code: 'move_source_remains', message: 'The source folder still exists.' }
    }
    if (path === `/api/classification/moves/${moveId(1)}/give-up`) {
      server.moves = server.moves.filter(({ id }) => id !== moveId(1))
      data = givenUp()
    }
    await route.fulfill({ status, contentType: 'application/json', headers: { 'Cache-Control': 'no-store' }, body: JSON.stringify(data) })
  })
  return server
}
const fits = part => part.evaluate(element => element.scrollWidth <= element.clientWidth)

for (const [size, viewport] of Object.entries({ phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 1000 } })) {
  test.describe(size, () => {
    test.use({ viewport })
    test.describe.configure({ timeout: 90_000 })

    test('a move is checked again and given up with the keyboard only', async ({ page }, testInfo) => {
      const server = await startServer(page, [
        unfinishedMove(1, { title: `Invented ${LONG}`, old_folder: `/media/movies/${LONG}`, new_folder: `/media/movies-4k/${LONG}` }),
      ])
      await page.goto('/')
      const panel = page.getByRole('region', { name: 'Unfinished moves', exact: true })
      // The first page of a run is slow while the development server prepares it.
      await expect(panel).toBeVisible({ timeout: 45_000 })
      if (size === 'phone') await expect.poll(() => page.locator('aside').evaluate(element => element.getBoundingClientRect().right)).toBeLessThanOrEqual(0)
      const check = panel.getByRole('button', { name: /^Check again/ }), giveUp = panel.getByRole('button', { name: /^Give up…/ })
      await check.focus()
      await page.keyboard.press('Enter')
      await expect(panel.getByRole('alert')).toHaveText('The source folder still exists.')
      await expect(panel.locator('.move-reason')).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(check).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(giveUp).toBeFocused()
      expect(await fits(panel)).toBe(true)
      expect(await fits(page.locator('html'))).toBe(true)
      await panel.screenshot({ path: testInfo.outputPath(`unfinished-moves-${size}.png`), animations: 'disabled' })
      server.writes.length = 0

      await page.keyboard.press('Enter')
      const dialog = page.getByRole('alertdialog')
      const keep = dialog.getByRole('button', { name: 'Keep the move' })
      await expect(dialog).toHaveAccessibleName('Give up this move?')
      await expect(dialog).toHaveAccessibleDescription(/^Classifarr will stop trying to finish the move of/)
      await expect(keep).toBeFocused()
      expect(await fits(dialog)).toBe(true)
      expect(await fits(page.locator('html'))).toBe(true)
      await dialog.screenshot({ path: testInfo.outputPath(`give-up-question-${size}.png`), animations: 'disabled' })
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(giveUp).toBeFocused()
      expect(server.writes).toEqual([])

      await page.keyboard.press('Enter')
      await expect(keep).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(dialog.getByRole('button', { name: 'Give up the move' })).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(dialog).toHaveAccessibleName('The move was given up')
      await expect(dialog.getByRole('listitem')).toHaveText(['The old folder is there.', 'The new folder is not there.', 'Radarr/Sonarr points to the old folder.'])
      await expect(dialog.getByText('This is what Classifarr saw when the move was given up.')).toBeFocused()
      expect(await fits(dialog)).toBe(true)
      await dialog.screenshot({ path: testInfo.outputPath(`give-up-result-${size}.png`), animations: 'disabled' })
      // The × in the corner comes first.
      await page.keyboard.press('Tab')
      await page.keyboard.press('Tab')
      await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(dialog).toHaveCount(0)
      await expect(panel.getByRole('listitem')).toHaveCount(0)
      await expect(panel.getByText('There are no unfinished moves.')).toBeVisible()
      await expect(panel.getByRole('heading')).toBeFocused()
      expect(server.writes).toEqual([['POST', `/api/classification/moves/${moveId(1)}/give-up`]])
      expect(server.errors).toEqual([])
    })

    test('each kind of unfinished move fits, and offers only what can be done', async ({ page }, testInfo) => {
      const server = await startServer(page, [
        unfinishedMove(1), unfinishedMove(2, { reason_code: 'move_classification_changed', title: null }),
        waitingMove(3, { media_type: 'tv', source_library: LONG, target_library: 'Kids TV' }), waitingMove(4, { reason_code: null }),
      ])
      await page.goto('/')
      const items = page.getByRole('region', { name: 'Unfinished moves', exact: true }).getByRole('listitem')
      await expect(items).toHaveCount(4, { timeout: 45_000 })
      for (const [index, names] of [['Check again', 'Give up…'], ['Give up…'], ['Check again', 'Give up…'], []].entries()) {
        await expect(items.nth(index).getByRole('button')).toHaveText(names)
      }
      if (size === 'phone') await expect.poll(() => page.locator('aside').evaluate(element => element.getBoundingClientRect().right)).toBeLessThanOrEqual(0)
      expect(await fits(page.locator('html'))).toBe(true)
      expect(await fits(page.locator('#unfinished-moves'))).toBe(true)
      await page.locator('#unfinished-moves').screenshot({ path: testInfo.outputPath(`unfinished-moves-kinds-${size}.png`), animations: 'disabled' })
      expect(server).toMatchObject({ writes: [], errors: [] })
    })
  })
}
