/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, test } from '@playwright/test'

test('Settings shows what the categories found, and the AI switch is off until it is changed by keyboard', async ({ page }, testInfo) => {
  const writes = []
  const settings = { enabled: true, include_supporting: false, in_ai_prompts: false }
  const audit = []
  let reportFails = true
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request(), path = new globalThis.URL(request.url()).pathname
    let data = {}, status = 200
    if (path === '/api/setup/status') data = { setupRequired: false }
    if (path === '/api/auth/me' || path === '/api/user/me') data = { id: 1, role: 'admin', username: 'operator' }
    if (['/api/libraries', '/api/notifications', '/api/notifications/active'].includes(path)) data = []
    if (path === '/api/notifications/unread-count') data = { unread: 0 }
    if (path === '/api/settings/confidence/history') data = audit
    if (request.method() !== 'GET') writes.push({ path, method: request.method(), body: request.postDataJSON() })
    if (path === '/api/settings/content-categories') {
      if (request.method() === 'PUT') {
        Object.assign(settings, request.postDataJSON())
        audit.push({ id: 7, setting_key: 'content_categories_in_ai_prompts', old_value: 'false', new_value: 'true',
          changed_by_username: 'operator', changed_at: '2026-01-02T03:04:05Z' })
      }
      data = settings
    }
    if (path === '/api/settings/content-categories/report') {
      if (reportFails) status = 400
      data = reportFails ? { error: 'Synthetic failure' } : {
        libraries: [
          { id: 1, name: 'Fixture A', media_type: 'movie', items: 1200, evaluated: 1190, failed: 2,
            categories: { anime: 40, holiday: 12, documentary: 3 } },
          { id: 2, name: 'Fixture B', media_type: 'tv', items: 30, evaluated: 30, failed: 0, categories: {} },
        ],
        evidence: { evaluated: 1220, genre_ids: 1100, keywords: 900, original_language: 1100, certificate_band: 700 },
        requests: { window_days: 30, evaluated: 20, with_categories: 5, failed: 1 },
        last_evaluation: { at: '2026-01-02T03:04:05Z', status: 'failed' },
      }
    }
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) })
  })
  await page.goto('/settings?tab=confidence')

  const control = page.getByRole('switch', { name: 'Tell the AI about detected categories', exact: true })
  await expect(control).toHaveAttribute('aria-checked', 'false')
  await expect(control).toHaveAccessibleDescription(/When it is off, the line is not sent/)
  await expect(page.getByText('The AI is not told about categories.', { exact: true })).toBeVisible()

  const report = page.getByRole('region', { name: 'What was found', exact: true })
  await expect(report.getByRole('alert')).toContainText('The counts could not be loaded.')
  reportFails = false
  await report.getByRole('button', { name: 'Try again' }).click()
  await expect(report.getByText('The last check failed', { exact: false })).toBeVisible()
  await expect(report.getByText('5 of 20 checked requests had a category', { exact: false })).toBeVisible()
  await expect(report.getByRole('row', { name: /Fixture A/ })).toContainText('Anime: 40; Holiday (Christmas and Hanukkah): 12; Documentary: 3')
  await expect(report).not.toContainText('%')
  await report.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('content-categories-desktop.png') })

  await page.setViewportSize({ width: 390, height: 844 })
  await control.scrollIntoViewIfNeeded()
  await control.focus()
  await page.keyboard.press('Space')
  await expect(control).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByText('The AI is told about detected categories.', { exact: true })).toBeVisible()
  expect(writes).toEqual([{ path: '/api/settings/content-categories', method: 'PUT', body: { in_ai_prompts: true } }])
  await expect(page.getByRole('row', { name: /Content Categories: Tell the AI/ })).toContainText('Disabled')
  await page.screenshot({ path: testInfo.outputPath('content-categories-mobile.png') })
})