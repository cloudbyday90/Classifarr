/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'

const apiMock = {
  getSetupStatus: vi.fn(),
  getMe: vi.fn()
}

vi.mock('@/api', () => ({
  default: apiMock
}))

vi.mock('@/components/layout/MainLayout.vue', () => ({
  default: { template: '<div><router-view /></div>' }
}))

// Guard tests exercise real navigation; page trees have their own tests.
// Avoid compiling the dashboard/setup dependency trees inside the first guard's timeout.
vi.mock('@/views/CommandCenter.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@/views/Login.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@/views/SetupAccount.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@/views/SetupWizard.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@/views/RestoreMaintenance.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@/views/UpgradeMaintenance.vue', () => ({ default: { template: '<div />' } }))

async function loadRouter() {
  vi.resetModules()
  // Router construction immediately starts its initial navigation. Boot at the
  // setup route, which intentionally bypasses guards, so that navigation
  // cannot consume a later test's API mock or outlive the test that created it.
  window.history.replaceState({}, '', '/setup')
  const module = await import('@/router/index.js')
  await module.default.push('/setup')
  await flushPromises()
  vi.clearAllMocks()
  return module.default
}

describe('router auth/setup guard', () => {
  let consoleErrorSpy

  beforeEach(() => {
    vi.resetAllMocks()
    window.history.replaceState({}, '', '/')
    apiMock.getSetupStatus.mockResolvedValue({ setupRequired: false })
    apiMock.getMe.mockResolvedValue({ data: { id: 1 } })
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    consoleErrorSpy.mockRestore()
  })

  it('redirects ordinary pages to the isolated maintenance page in restore mode', async () => {
    const router = await loadRouter()
    apiMock.getSetupStatus.mockResolvedValue({ setupRequired: false, operatingMode: 'restore' })
    await router.push('/settings')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('RestoreMaintenance')
    expect(apiMock.getMe).toHaveBeenCalled()
    expect(router.currentRoute.value.matched.some(route => route.name === 'MainLayout')).toBe(false)
  })

  it('requires authentication before opening restore maintenance', async () => {
    const router = await loadRouter()
    apiMock.getSetupStatus.mockResolvedValue({ setupRequired: false, operatingMode: 'restore' })
    apiMock.getMe.mockRejectedValue(new Error('unauthenticated'))
    await router.push('/restore')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('Login')
  })

  it('redirects every ordinary page to upgrade maintenance before the setup and sign-in checks', async () => {
    const router = await loadRouter()
    apiMock.getSetupStatus.mockResolvedValue({ setupRequired: false, operatingMode: 'upgrade', upgradeReasons: ['postgres_version_unsupported'] })
    for (const target of ['/', '/settings', '/libraries/7', '/restore']) {
      await router.push(target)
      await flushPromises()
      expect([target, router.currentRoute.value.name]).toEqual([target, 'UpgradeMaintenance'])
    }
    expect(router.currentRoute.value.matched.some(route => route.name === 'MainLayout')).toBe(false)
    // The upgrade page shows its own signed-out state; the guard does not require a session.
    expect(apiMock.getMe).not.toHaveBeenCalled()
  })

  it('keeps sign-in reachable in upgrade maintenance, and upgrade wins over a setup-required report', async () => {
    const router = await loadRouter()
    apiMock.getSetupStatus.mockResolvedValue({ setupRequired: true, operatingMode: 'upgrade', upgradeReasons: [] })
    await router.push('/login')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('Login')
    await router.push('/statistics')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('UpgradeMaintenance')
    expect(apiMock.getMe).not.toHaveBeenCalled()
  })

  it('restore takes precedence over upgrade maintenance and never opens the upgrade page', async () => {
    const router = await loadRouter()
    apiMock.getSetupStatus.mockResolvedValue({ setupRequired: false, operatingMode: 'restore' })
    await router.push('/upgrade')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('RestoreMaintenance')
  })

  it('leaves the upgrade page for Command Center outside upgrade maintenance', async () => {
    const router = await loadRouter()
    await router.push('/upgrade')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('CommandCenter')
    expect(apiMock.getMe).toHaveBeenCalledTimes(1)
  })

  it('redirects protected routes to setup-account when setup is required', async () => {
    apiMock.getSetupStatus.mockResolvedValueOnce({ setupRequired: true })

    const router = await loadRouter()
    await router.push('/settings')
    await flushPromises()

    expect(router.currentRoute.value.name).toBe('SetupAccount')
    expect(apiMock.getMe).not.toHaveBeenCalled()
  })

  it('allows the setup-account route when setup is required', async () => {
    apiMock.getSetupStatus.mockResolvedValueOnce({ setupRequired: true })

    const router = await loadRouter()
    await router.push('/setup-account')
    await flushPromises()

    expect(router.currentRoute.value.name).toBe('SetupAccount')
  })

  it('always allows the setup wizard route without calling setup or auth checks', async () => {
    const router = await loadRouter()
    await router.push('/setup')
    await flushPromises()

    expect(router.currentRoute.value.name).toBe('SetupWizard')
    expect(apiMock.getSetupStatus).not.toHaveBeenCalled()
    expect(apiMock.getMe).not.toHaveBeenCalled()
  })

  it('keeps Command Center lazy until authenticated navigation needs it', async () => {
    const router = await loadRouter()
    const route = router.getRoutes().find(candidate => candidate.name === 'CommandCenter')
    expect(typeof route.components.default).toBe('function')
    await router.push('/')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('CommandCenter')
    expect(typeof route.components.default).toBe('object')
    expect(apiMock.getMe).toHaveBeenCalledTimes(1)
  })

  it('allows the login route without calling getMe once setup is complete', async () => {
    const router = await loadRouter()
    await router.push('/login')
    await flushPromises()

    expect(router.currentRoute.value.name).toBe('Login')
    expect(apiMock.getMe).not.toHaveBeenCalled()
  })

  it('redirects unauthenticated users to login with a redirect query', async () => {
    apiMock.getMe.mockRejectedValueOnce(new Error('expired'))

    const router = await loadRouter()
    await router.push('/statistics')
    await flushPromises()

    expect(router.currentRoute.value.name).toBe('Login')
    expect(router.currentRoute.value.query.redirect).toBe('/statistics')
  })

  it('allows authenticated navigation to protected routes', async () => {
    const router = await loadRouter()
    await router.push('/statistics')
    await flushPromises()

    expect(router.currentRoute.value.name).toBe('Statistics')
    expect(apiMock.getSetupStatus).toHaveBeenCalled()
    expect(apiMock.getMe).toHaveBeenCalledTimes(1)
  })

  it('allows authenticated administrators to reach native intent reconciliation status', async () => {
    const router = await loadRouter()

    await router.push('/policies/native-intent-reconciliation')
    await flushPromises()

    expect(router.currentRoute.value.name).toBe('PolicyNativeIntentReconciliation')
    expect(router.resolve('/policies/native-intent-migration').matched).toHaveLength(0)
  }, 10_000)

  it('allows authenticated administrators to reach historic route-safety maintenance', async () => {
    const router = await loadRouter()

    await router.push('/policies/historic-route-safety-refresh')
    await flushPromises()

    expect(router.currentRoute.value.name).toBe('PolicyHistoricRouteSafetyRefresh')
  })

  it('logs setup-status failures and still allows navigation', async () => {
    apiMock.getSetupStatus.mockRejectedValueOnce(new Error('setup offline'))

    const router = await loadRouter()
    await router.push('/libraries')
    await flushPromises()

    expect(router.currentRoute.value.name).toBe('Libraries')
    expect(consoleErrorSpy).toHaveBeenCalledWith('Failed to check setup status:', expect.any(Error))
  })

  it('preserves legacy metadata when redirecting dashboard routes', async () => {
    const router = await loadRouter()
    await router.push('/dashboard?tab=overview')
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/')
    expect(router.currentRoute.value.query.tab).toBe('overview')
    expect(router.currentRoute.value.query.legacyRoute).toBe('dashboard')
  })

  it('retains classic scalar, repeated, bare and empty queries through legacy redirects', async () => {
    const router = await loadRouter()
    await router.push('/queue?scope=pending&tag=one&tag=two&flag&empty=&q=a%2Bb')

    expect(router.currentRoute.value.query).toEqual({
      scope: 'pending', tag: ['one', 'two'], flag: null, empty: '',
      q: 'a+b', legacyRoute: 'queue',
    })
    expect(router.currentRoute.value.hash).toBe('#processing')
    expect(apiMock.getMe).toHaveBeenCalledTimes(1)
  })

  it('preserves the full encoded target when authentication redirects to login', async () => {
    const router = await loadRouter()
    apiMock.getMe.mockRejectedValueOnce(new Error('expired'))
    const target = '/statistics?tag=one&tag=two&q=a%2Bb&flag#details'
    await router.push(target)

    expect(router.currentRoute.value.name).toBe('Login')
    expect(router.currentRoute.value.query.redirect).toBe(target)
    expect(router.resolve(router.currentRoute.value.fullPath).query.redirect).toBe(target)
  })

  it('redirects queue and activity routes to the processing hash', async () => {
    const router = await loadRouter()

    await router.push('/queue?scope=pending')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/')
    expect(router.currentRoute.value.hash).toBe('#processing')
    expect(router.currentRoute.value.query.scope).toBe('pending')
    expect(router.currentRoute.value.query.legacyRoute).toBe('queue')

    await router.push('/activity?scope=history')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/')
    expect(router.currentRoute.value.hash).toBe('#processing')
    expect(router.currentRoute.value.query.scope).toBe('history')
    expect(router.currentRoute.value.query.legacyRoute).toBe('activity')
  })

  it('redirects migration routes back to the command center', async () => {
    const router = await loadRouter()
    await router.push('/migration?from=v1')
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/')
    expect(router.currentRoute.value.query.from).toBe('v1')
    expect(router.currentRoute.value.query.legacyRoute).toBe('migration')
  })
})
