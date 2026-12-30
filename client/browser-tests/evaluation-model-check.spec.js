/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, test } from '@playwright/test'
import { URL } from 'node:url'
import { evaluationActivityFixture } from '../src/__tests__/fixtures/evaluationActivity.js'

// Isolated browser regression: all API traffic is intercepted, never a real AI server.
test('an administrator checks the AI model by keyboard, and nothing is sent before that', async ({ page }, testInfo) => {
  const writes = []
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const path = new URL(route.request().url()).pathname
    if (route.request().method() !== 'GET') writes.push([route.request().method(), path, route.request().postData()])
    let data = {}, status = 200
    if (path === '/api/setup/status') data = { setupRequired: false }
    if (['/api/auth/me', '/api/user/me'].includes(path)) data = { id: 1, role: 'admin', username: 'test-operator' }
    if (path === '/api/notifications') data = { data: [] }
    if (path === '/api/notifications/unread-count') data = { unread: 0 }
    if (['/api/libraries', '/api/classification/progress', '/api/queue/pending', '/api/queue/failed'].includes(path)) data = []
    if (path === '/api/queue/live-stats') data = { queue: { pending: 0 }, health: { ai: true, worker: true } }
    if (path.includes('native-intent-reconciliation') || path.includes('held-out-semantic')) status = 403
    if (path === '/api/stats/evaluation-history') {
      const activity = evaluationActivityFixture()
      activity.capture = { enabled: true, dailyCalls: 5, dailyTokens: 42240, quotaDay: '2026-10-09', callsReserved: 2,
        tokensReserved: 16896, lastOutcome: 'deferred', nextCheckAt: '2026-10-09T12:05:00Z' }
      data = { version: 'evaluation_history_summary.v4', retentionDays: 30, windowLimit: 500, windows: 0, revisions: 0,
        activity, groups: [], providerCalls: 0, routingWrites: 0, promotionAllowed: false, fullPipelineAccuracy: null }
    }
    if (path === '/api/stats/evaluation-workload') {
      data = { version: 'evaluation_workload.v1', revision: 1, mode: 'when_idle', dailyRequests: 5, startMinute: null, endMinute: null,
        quotaDay: '2026-10-09', requestsReserved: 2, scope: 'installation', timezone: 'UTC' }
    }
    if (path === '/api/stats/evaluation-workload/model-check') data = { status: 'model_missing', checkedAt: '2026-10-09T12:01:00Z' }
    await route.fulfill({ status, contentType: 'application/json', headers: { 'Cache-Control': 'no-store' }, body: JSON.stringify(data) })
  })
  await page.goto('/')
  const panel = page.getByRole('region', { name: 'Evaluation progress' })
  await expect(panel).toContainText('Next check: not before')
  const settings = panel.locator('details').filter({ has: page.locator('summary', { hasText: 'Background AI settings' }) })
  await settings.locator('summary').focus(); await page.keyboard.press('Enter')
  const button = settings.getByRole('button', { name: 'Check AI model' })
  await expect(button).toBeVisible()
  expect(writes).toEqual([])
  await button.focus(); await page.keyboard.press('Enter')
  await expect(settings).toContainText('does not list the model from your settings')
  await expect(button).toBeFocused()
  expect(writes).toEqual([['POST', '/api/stats/evaluation-workload/model-check', '{}']])
  await settings.screenshot({ path: testInfo.outputPath('model-check-desktop.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(() => page.locator('aside').evaluate(element => element.getBoundingClientRect().right)).toBeLessThanOrEqual(0)
  await settings.scrollIntoViewIfNeeded()
  expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await settings.screenshot({ path: testInfo.outputPath('model-check-mobile.png'), animations: 'disabled' })
})
