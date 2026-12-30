/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, test } from '@playwright/test'
import { URL } from 'node:url'

// Isolated browser regression: all API traffic is intercepted, never real media.
test('advanced diagnostics open by keyboard, show semantic evaluation on its own, and stay compact on mobile', async ({ page }, testInfo) => {
  let writes = 0
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const path = new URL(route.request().url()).pathname
    if (route.request().method() !== 'GET') writes++
    let data = {}
    if (path === '/api/setup/status') data = { setupRequired: false }
    if (['/api/auth/me', '/api/user/me'].includes(path)) data = { id: 1, role: 'admin', username: 'test-operator' }
    if (path === '/api/notifications') data = { data: [] }
    if (path === '/api/notifications/unread-count') data = { unread: 0 }
    if (['/api/libraries', '/api/classification/progress', '/api/queue/pending', '/api/queue/failed'].includes(path)) data = []
    if (path === '/api/queue/live-stats') data = { queue: { pending: 1 }, health: { ai: true, worker: true } }
    if (path === '/api/policies/native-intent-reconciliation/held-out-study-readiness') {
      data = {
        version: 'policy.held_out_semantic_study_readiness.v5', statusId: 'normal_lifecycle_receipt_required',
        normalLifecycleReceiptCount: 0, completePolicyEvidenceCount: 0, currentCompleteAuditAvailable: false,
        measuredBlockerId: 'normal_lifecycle_receipt_required', reAuditPreconditionSatisfied: false,
        rawConfigurationExposed: false, libraryIdentityExposed: false, mediaIdentityExposed: false,
        semanticCohortReady: false, privateCohortCaptureReady: false, independentLabelsAvailable: false,
        semanticSelectionAffected: false, routingAffected: false,
      }
    } else if (path.includes('native-intent-reconciliation')) {
      await route.fulfill({ status: 403, contentType: 'application/json', body: '{}' })
      return
    }
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Cache-Control': 'no-store' }, body: JSON.stringify(data) })
  })
  await page.goto('/')
  const advanced = page.locator('details').filter({
    has: page.locator('summary').filter({ hasText: /^Advanced policy and evaluation diagnostics$/ }),
  })
  const panel = page.getByRole('region', { name: 'Semantic evaluation' })
  await expect(advanced).not.toHaveAttribute('open')
  await expect(panel).not.toBeVisible()
  await advanced.locator(':scope > summary').focus()
  await page.keyboard.press('Enter')
  await expect(advanced).toHaveAttribute('open', '')
  await expect(panel).toBeVisible()
  await expect(panel).toContainText('Building baseline')
  await expect(panel.getByRole('link', { name: 'See evaluation details' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Library learning' })).toHaveCount(0)
  await advanced.screenshot({ path: testInfo.outputPath('advanced-diagnostics-desktop.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(() => page.locator('aside').evaluate(element => element.getBoundingClientRect().right)).toBeLessThanOrEqual(0)
  await panel.scrollIntoViewIfNeeded()
  const bounds = await panel.boundingBox()
  expect(bounds.x).toBeGreaterThanOrEqual(0)
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390)
  expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await advanced.screenshot({ path: testInfo.outputPath('advanced-diagnostics-mobile.png'), animations: 'disabled' })
  expect(writes).toBe(0)
})
