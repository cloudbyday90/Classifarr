/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, test } from '@playwright/test'
import { URL } from 'node:url'

// Isolated browser regression: all API traffic is intercepted, never real media.
test('library learning uses SWR, supports keyboard pause, and stays compact on mobile', async ({ page }, testInfo) => {
  let reads = 0
  let writes = 0
  let agrees = 8
  let includeEvaluation = true
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const path = new URL(route.request().url()).pathname
    if (route.request().method() !== 'GET') writes++
    let data = {}
    if (path === '/api/setup/status') data = { setupRequired: false }
    if (['/api/auth/me', '/api/user/me'].includes(path)) data = { id: 1, role: 'admin', username: 'test-operator' }
    if (path === '/api/notifications') data = { data: [] }
    if (path === '/api/notifications/unread-count') data = { unread: 0 }
    if (['/api/libraries', '/api/classification/progress', '/api/queue/pending', '/api/queue/failed'].includes(path)) data = []
    if (path === '/api/queue/live-stats') {
      reads++
      data = { queue: { pending: 1 }, health: { ai: true, worker: true } }
      if (includeEvaluation) data.libraryEvaluation = {
        version: 'library_evaluation_summary_v2', status: 'available', routingAffected: false,
        representative: { version: 'inventory_representative_shadow_v4', status: 'available', routingAffected: false, pending: 0,
          counts: { agrees, disagrees: 1, partial_agrees: 0, partial_disagrees: 0, incomplete_profiles: 0, known_item: 3,
            known_description: 0, scope_changed: 0, representation_changed: 0, sparse_profiles: 0, unconverged_profiles: 2,
            initialization_sensitive: 0, no_positive_match: 0, tied_destinations: 0, invalid_input: 0, missing_query: 0,
            duplicate: 0, expired: 0, capacity: 0, invalidated_batches: 0 },
          latency: { under_1ms: 9, under_10ms: 0, at_least_10ms: 0 } },
      }
    }
    if (path.includes('native-intent-reconciliation') || path.includes('held-out-semantic')) {
      await route.fulfill({ status: 403, contentType: 'application/json', body: '{}' })
      return
    }
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Cache-Control': 'no-store' }, body: JSON.stringify(data) })
  })
  await page.goto('/')
  const advanced = page.locator('details').filter({
    has: page.locator('summary').filter({ hasText: /^Advanced policy and evaluation diagnostics$/ }),
  })
  await expect(advanced).not.toHaveAttribute('open')
  await advanced.locator(':scope > summary').focus()
  await page.keyboard.press('Enter')
  await expect(advanced).toHaveAttribute('open', '')
  const panel = page.getByRole('region', { name: 'Library learning' })
  await expect(panel).toContainText('9 decisions compared; 1 differed')
  await expect(panel).toContainText('it never changes where a title goes')
  const explanation = panel.getByText('Library profiles have not finished fitting')
  await expect(explanation).not.toBeVisible()
  const disclosure = panel.locator('summary')
  await disclosure.focus()
  await page.keyboard.press('Enter')
  await expect(panel.locator('details')).toHaveAttribute('open', '')
  await expect(explanation).toBeVisible()
  await expect(panel).toContainText('Agreement is not accuracy')
  await expect(panel.getByRole('status')).not.toContainText('fitting')
  await panel.screenshot({ path: testInfo.outputPath('library-evaluation-details-desktop.png') })
  await page.keyboard.press('Enter')
  await expect(panel.locator('details')).not.toHaveAttribute('open')
  await panel.getByRole('button', { name: 'Pause summary' }).focus()
  await page.keyboard.press('Space')
  const priorReads = reads
  agrees = 9
  await expect.poll(() => reads, { timeout: 15_000 }).toBeGreaterThan(priorReads)
  await expect(panel).toContainText('9 decisions compared')
  await expect(panel.getByRole('status')).toHaveText('Library evaluation summary paused.')
  await panel.getByRole('button', { name: 'Resume summary' }).press('Space')
  await expect(panel).toContainText('10 decisions compared')
  expect(await page.evaluate(() => globalThis.localStorage.getItem('classifarr:v1:swr:command-center:live-stats'))).toBeNull()
  await panel.screenshot({ path: testInfo.outputPath('library-evaluation-desktop.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(() => page.locator('aside').evaluate(element => element.getBoundingClientRect().right)).toBeLessThanOrEqual(0)
  await panel.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('command-center-mobile.png'), animations: 'disabled' })
  const bounds = await panel.boundingBox()
  expect(bounds.x).toBeGreaterThanOrEqual(0)
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390)
  expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await panel.screenshot({ path: testInfo.outputPath('library-evaluation-mobile.png'), animations: 'disabled' })
  await disclosure.press('Enter')
  await expect(explanation).toBeVisible()
  expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await panel.screenshot({ path: testInfo.outputPath('library-evaluation-details-mobile.png'), animations: 'disabled' })
  includeEvaluation = false
  await expect(panel).toHaveCount(0, { timeout: 15_000 })
  expect(writes).toBe(0)
})
