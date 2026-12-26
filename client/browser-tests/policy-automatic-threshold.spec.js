/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, test } from '@playwright/test'

const SIZES = { desktop: { width: 1280, height: 1000 }, phone: { width: 390, height: 844 } }
const SETTINGS = 85, FLOOR = 70
const LONG_NAME = 'Documentaries about Nature, History, Science and Travel in Every Language We Collect'

/** A server with an older policy and one with a stored purpose, which refuses a change of a revision that is not the current one. */
async function startServer(page, { role = 'admin' } = {}) {
  const server = { writes: [], keys: [], errors: [], policies: [
    { id: 11, libraryId: 1, library: 'Movies', status: 'existing_compatibility_policy', threshold: { policy: 60, confirmation: 50, revision: null } },
    { id: 12, libraryId: 2, library: LONG_NAME, status: 'existing_native_policy', threshold: { policy: 90, confirmation: 75, revision: 3 } },
  ] }
  const listed = ({ id, libraryId, library, threshold }) => ({ id, library_id: libraryId, library_name: library, name: `${library} policy`,
    automatic_threshold: { ...threshold, settings: SETTINGS, automatic: Math.max(threshold.policy, SETTINGS, FLOOR) } })
  const lifecycle = ({ id, libraryId, library, status }) => ({ version: 'policy.authoring_proposal.v1', statusId: status,
    library: { id: libraryId, name: library, mediaType: 'movie' }, policy: { id, name: `${library} policy` },
    action: status === 'existing_native_policy' ? { id: 'inspect_policy', available: false } : { id: 'review_reconciliation', available: true },
    proposal: { available: false, reasonId: status } })
  const policyOf = path => server.policies.find(({ id }) => path.startsWith(`/api/policies/${id}`))

  page.on('pageerror', error => server.errors.push(error.message))
  await page.route(url => url.pathname.startsWith('/api/'), async (route) => {
    const request = route.request(), method = request.method(), path = new globalThis.URL(request.url()).pathname, body = request.postDataJSON()
    let data = {}, status = 200
    if (method !== 'GET') server.writes.push([method, path, body])
    if (path === '/api/setup/status') data = { setupRequired: false }
    if (['/api/auth/me', '/api/user/me'].includes(path)) data = { id: 1, role, username: 'operator' }
    if (path === '/api/notifications') data = { data: [] }
    if (path === '/api/notifications/unread-count') data = { unread: 0 }
    if (path === '/api/libraries') data = server.policies.map(({ libraryId: id, library: name }) => ({ id, name, media_type: 'movie' }))
    if (path === '/api/policies') data = server.policies.map(listed)
    const own = /^\/api\/policies\/operator-workflow\/libraries\/(\d+)\/authoring-lifecycle$/.exec(path)
    if (own) data = lifecycle(server.policies.find(({ libraryId }) => libraryId === Number(own[1])))
    if (method === 'PUT') policyOf(path).threshold.policy = body.auto_classify_threshold
    if (method === 'POST' && path.endsWith('/native-intent/changes')) {
      const { threshold } = policyOf(path)
      server.keys.push(request.headers()['idempotency-key'])
      if (body.expected_revision !== threshold.revision) {
        status = 409
        data = { error: 'stale', code: 'POLICY_NATIVE_INTENT_CHANGE_STALE_REVISION' }
      } else {
        threshold.policy = body.change_commands[0].values[0]
        threshold.revision += 1
        data = { statusId: 'applied', change: { applied: true, newIntentVersion: threshold.revision } }
      }
    }
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) })
  })
  return server
}

const cardOf = (page, name) => page.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) })
const changeButton = (page, name) => page.getByRole('button', { name: `Change from which score ${name} is placed without asking` })
const field = page => page.getByLabel('Place without asking from (%)')
const fitsWidth = async page => expect(await page.locator('html').evaluate(root => root.scrollWidth - root.clientWidth)).toBeLessThanOrEqual(0)

for (const [size, viewport] of Object.entries(SIZES)) {
  test(`an administrator changes from which score a library is placed without asking, on a ${size}`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport)
    const server = await startServer(page), [older, native] = server.policies
    const picture = (name, part = page) => part.screenshot({ path: testInfo.outputPath(`${name}-${size}.png`), animations: 'disabled' })
    await page.goto('/policies')

    const attic = cardOf(page, older.library), shelf = cardOf(page, native.library)
    await expect(attic).toContainText('Places without asking from: 60%')
    await expect(attic).toContainText('Settings asks for 85%, so 85% counts.')
    await expect(shelf).toContainText('Places without asking from: 90%')
    await expect(shelf).not.toContainText('Settings asks')
    await fitsWidth(page)
    await picture('shown')

    await changeButton(page, older.library).press('Enter')
    await expect(field(page)).toBeFocused()
    await expect(field(page)).toHaveValue('60')
    await expect(attic).toContainText('The saved value is 60.')
    await field(page).fill('90')
    await field(page).press('Enter')
    await expect(attic).toContainText('Places without asking from: 90%')
    await expect(attic.getByRole('status')).toHaveText('Saved.')
    await expect(changeButton(page, older.library)).toBeFocused()

    await changeButton(page, native.library).click()
    await field(page).fill('70')
    await expect(shelf).toContainText('Choose 75 or higher.')
    await expect(shelf.getByRole('button', { name: 'Save' })).toBeDisabled()
    await fitsWidth(page)
    await picture('refused', shelf)
    await field(page).fill('80')
    await shelf.getByRole('button', { name: 'Save' }).click()
    await expect(shelf).toContainText('Places without asking from: 80%')
    await expect(shelf).toContainText('Settings asks for 85%, so 85% counts.')

    await changeButton(page, native.library).click()
    await field(page).fill('75')
    Object.assign(native.threshold, { policy: 95, revision: 9 })
    await shelf.getByRole('button', { name: 'Save' }).click()
    await expect(shelf.getByRole('alert')).toContainText('changed in the meantime, so your change was not saved')
    await expect(shelf).toContainText('Places without asking from: 95%')
    await expect(field(page)).toHaveCount(0)
    await fitsWidth(page)
    await picture('changed-by-somebody-else', shelf)

    const change = (revision, value) => ['POST', '/api/policies/12/native-intent/changes',
      { expected_revision: revision, change_commands: [{ command_id: 'update_automatic_threshold', values: [value] }] }]
    expect(server.writes).toEqual([['PUT', '/api/policies/11', { auto_classify_threshold: 90 }], change(3, 80), change(4, 75)])
    expect(new Set(server.keys).size).toBe(2)
    expect(server.errors).toEqual([])
  })
}

test('another account sees the value without a way to change it', async ({ page }) => {
  await startServer(page, { role: 'user' })
  await page.goto('/policies')
  await expect(cardOf(page, 'Movies')).toContainText('Places without asking from: 60%')
  await expect(page.getByRole('button', { name: /^Change/ })).toHaveCount(0)
})
