/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, test } from '@playwright/test'
import { URL } from 'node:url'

test('Logs opens on unresolved entries, and a closed entry shows its note on a narrow screen', async ({ page }, testInfo) => {
  const errorId = 'bd65c13b-491d-4853-8803-2cc4b78ea8e1'
  const note = 'Closed automatically. A later run of this scheduled task finished its work, so this failure has recovered. The original details are unchanged.'
  const log = { error_id: errorId, module: 'SchedulerService', level: 'ERROR', message: 'Failed scheduled task: evidence-gap-audit',
    created_at: '2026-09-13T12:00:00Z', resolved: true, resolved_at: '2026-09-13T12:05:00Z', resolution_notes: note }
  const requested = []
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const url = new URL(route.request().url()), path = url.pathname
    let data = {}
    if (path.endsWith('/setup/status') || path.endsWith('/setup-status')) data = { setupRequired: false }
    if (['/api/auth/me', '/api/user/me'].includes(path)) data = { id: 1, role: 'admin', username: 'test-operator' }
    if (path === '/api/notifications') data = { data: [] }
    if (path === '/api/notifications/unread-count') data = { unread: 0 }
    if (path === '/api/logs/stats') data = { totals: { total_logs: 1, unresolved_logs: 0 }, trends: { last24h: { logs_24h: 1 }, last7d: { logs_7d: 1 } } }
    if (path === '/api/logs') {
      requested.push(url.searchParams.get('resolved'))
      const logs = url.searchParams.get('resolved') === 'false' ? [] : [log]
      data = { logs, pagination: { page: 1, limit: 50, total: logs.length, totalPages: 1 } }
    }
    if (path === `/api/logs/error/${errorId}`) data = log
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) })
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/settings?tab=logs')
  await expect(page.getByText('No unresolved logs found. Choose All Status to see resolved logs too.')).toBeVisible()
  expect(requested).toEqual(['false'])

  await page.getByRole('combobox').filter({ hasText: 'All Status' }).selectOption({ label: 'All Status' })
  const view = page.getByRole('button', { name: 'View', exact: true })
  await view.focus(); await page.keyboard.press('Enter')
  const text = page.getByText(note)
  await expect(text).toBeVisible()
  await expect(page.getByText(/^Resolved on /)).toBeVisible()
  const bounds = await text.boundingBox()
  expect(bounds.x).toBeGreaterThanOrEqual(0); expect(bounds.x + bounds.width).toBeLessThanOrEqual(390)
  await page.screenshot({ path: testInfo.outputPath('resolved-entry-mobile.png') })
})
