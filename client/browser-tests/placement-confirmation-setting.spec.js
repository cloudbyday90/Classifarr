/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, test } from '@playwright/test'

test('Settings shows the ask-first switch, its effect and a keyboard change that is saved at once', async ({ page }, testInfo) => {
  const writes = []
  let enabled = true
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request(), path = new globalThis.URL(request.url()).pathname
    let data = {}
    if (path === '/api/setup/status') data = { setupRequired: false }
    if (path === '/api/auth/me' || path === '/api/user/me') data = { id: 1, role: 'admin', username: 'operator' }
    if (['/api/libraries', '/api/notifications', '/api/notifications/active'].includes(path)) data = []
    if (path === '/api/notifications/unread-count') data = { unread: 0 }
    if (request.method() !== 'GET') writes.push({ path, method: request.method(), body: request.postDataJSON() })
    if (path === '/api/settings/placement-confirmation') {
      if (request.method() === 'PUT') enabled = request.postDataJSON().enabled
      data = { enabled, held_back_count: 12, held_back_window_days: 30 }
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) })
  })
  await page.goto('/settings?tab=confidence')
  const control = page.getByRole('switch', { name: 'Ask me before every placement', exact: true })
  await expect(control).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByText('Nothing is sent until you confirm it.', { exact: false })).toBeVisible()
  await expect(page.getByText('It held back 12 placements in the last 30 days.', { exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('placement-confirmation-desktop.png') })

  await page.setViewportSize({ width: 390, height: 844 })
  await control.scrollIntoViewIfNeeded()
  await control.focus()
  await page.keyboard.press('Space')
  await expect(control).toHaveAttribute('aria-checked', 'false')
  await expect(page.getByText('Classifarr sends the titles it is sure about.', { exact: false })).toBeVisible()
  expect(writes).toEqual([{ path: '/api/settings/placement-confirmation', method: 'PUT', body: { enabled: false } }])
  await page.screenshot({ path: testInfo.outputPath('placement-confirmation-mobile.png') })
})
