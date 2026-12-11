/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeEach, expect, it, vi } from 'vitest'
const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('@/api/core', () => ({ getDataRequest: get, apiClient: { post } }))
import { getUpgradeModeSummary, getUpgradeStatus, resumeUpgradeSession } from '@/api/upgradeApi'

const OPTIONS = { skipAutomaticRetry: true, timeout: 10_000 }
beforeEach(() => { get.mockReset(); post.mockReset() })

it('reads the administrator status route with the caller signal and no automatic retry or redirect', async () => {
  const signal = new AbortController().signal
  get.mockResolvedValue({ mode: 'upgrade' })
  expect(await getUpgradeStatus({ signal })).toEqual({ mode: 'upgrade' })
  expect(get).toHaveBeenCalledExactlyOnceWith('/upgrade/status', { ...OPTIONS, signal })
})

it('reads the public mode summary from setup status the same way', async () => {
  get.mockResolvedValue({ operatingMode: 'upgrade', upgradeReasons: [] })
  await getUpgradeModeSummary()
  expect(get).toHaveBeenCalledExactlyOnceWith('/setup/status', { ...OPTIONS, signal: undefined })
})

it('renews an expired session with one refresh request', async () => {
  post.mockResolvedValue({ data: {} })
  await resumeUpgradeSession()
  expect(post).toHaveBeenCalledExactlyOnceWith('/auth/refresh', {}, OPTIONS)
})
