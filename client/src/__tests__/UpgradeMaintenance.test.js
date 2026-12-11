/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import UpgradeMaintenance from '@/views/UpgradeMaintenance.vue'
import { UPGRADE_REASON_COPY } from '@/utils/upgradeMaintenancePresentation'

const { api, router } = vi.hoisted(() => ({
  api: { getUpgradeModeSummary: vi.fn(), getUpgradeStatus: vi.fn(), resumeUpgradeSession: vi.fn(), setUpgradeWorkPaused: vi.fn() },
  router: { replace: vi.fn() },
}))
vi.mock('@/api/upgradeApi', () => api)
vi.mock('vue-router', () => ({ useRouter: () => router }))

const POSTGRES_COPY = 'PostgreSQL 18 or newer is required. This server reports 17.4. Embedded installs upgrade automatically; for an external server, upgrade PostgreSQL and restart Classifarr.'
const SUMMARY = { setupRequired: false, operatingMode: 'upgrade', upgradeReasons: ['postgres_version_unsupported'] }
const httpError = (status, data = {}) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data } })
const heldStatus = (overrides = {}) => ({
  mode: 'upgrade',
  state: 'held',
  reasons: [{ id: 'postgres_version_unsupported', postgres: { versionNum: 170004, major: 17, minimumMajor: 18, supported: false } }],
  heldBefore: '20990101_000000_program.sql',
  steps: ['reconcile', 'backup', 'verify', 'apply'].map(id => ({ id, status: 'pending', progress: null, updatedAt: null })),
  progress: { stepsComplete: 0, stepsTotal: 4 },
  lastError: null,
  actions: [
    { id: 'cancel', available: false, unavailableReason: 'nothing_running' },
    { id: 'retry', available: false, unavailableReason: 'nothing_to_retry' },
  ],
  rerun: 'supervisor',
  check: { intervalMs: 30_000, lastCheckedAt: '2026-12-11T12:00:00.000Z', nextCheckAt: '2026-12-11T12:00:30.000Z', lastFailedAt: null, failure: null },
  ...overrides,
})

let wrapper
async function render() {
  wrapper = mount(UpgradeMaintenance, { global: { stubs: { RouterLink: RouterLinkStub } } })
  await flushPromises()
  return wrapper
}
const pageStatus = () => wrapper.get('[role="status"]')
const reasonTexts = () => wrapper.findAll('[data-reason]').map(item => item.text())

describe('upgrade maintenance view', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    api.getUpgradeModeSummary.mockReset().mockResolvedValue(SUMMARY)
    api.getUpgradeStatus.mockReset().mockResolvedValue(heldStatus())
    api.resumeUpgradeSession.mockReset().mockRejectedValue(httpError(401))
    api.setUpgradeWorkPaused.mockReset()
    router.replace.mockReset().mockResolvedValue(undefined)
  })
  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    vi.useRealTimers()
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  })

  it('signed out with sign-in available: only the fixed reason copy, and a sign-in path back to this page', async () => {
    api.getUpgradeStatus.mockRejectedValue(httpError(401))
    await render()
    expect(api.resumeUpgradeSession).toHaveBeenCalledTimes(1)
    expect(reasonTexts()).toEqual([UPGRADE_REASON_COPY.postgres_version_unsupported])
    expect(wrapper.text()).not.toContain('17.4')
    expect(pageStatus().text()).toContain('Sign in as an administrator to see upgrade progress.')
    expect(pageStatus().attributes('aria-atomic')).toBe('true')
    expect(wrapper.getComponent(RouterLinkStub).props('to')).toEqual({ name: 'Login', query: { redirect: '/upgrade' } })
    expect(wrapper.text()).not.toContain('What happens next')
    // Signed out, polling reads only the public summary.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(api.getUpgradeModeSummary).toHaveBeenCalledTimes(2)
    expect(api.getUpgradeStatus).toHaveBeenCalledTimes(1)
  })

  it('an expired session is renewed once and then shows progress', async () => {
    api.getUpgradeStatus.mockRejectedValueOnce(httpError(401))
    api.resumeUpgradeSession.mockResolvedValue({ data: {} })
    await render()
    expect(api.getUpgradeStatus).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('What happens next')
  })

  it('signed out without sign-in available: explains why, with no sign-in path', async () => {
    api.getUpgradeStatus.mockRejectedValue(httpError(503, { code: 'UPGRADE_SIGN_IN_UNAVAILABLE' }))
    await render()
    expect(pageStatus().text()).toBe('Sign-in is not available until the update is applied, because this database does not have an administrator account yet. This page refreshes on its own.')
    expect(wrapper.findComponent(RouterLinkStub).exists()).toBe(false)
    expect(reasonTexts()).toEqual([UPGRADE_REASON_COPY.postgres_version_unsupported])
    expect(api.resumeUpgradeSession).not.toHaveBeenCalled()
  })

  it('signed in without administrator rights: reason copy and a path to sign in as an administrator', async () => {
    api.getUpgradeStatus.mockRejectedValue(httpError(403))
    await render()
    expect(pageStatus().text()).toContain('Your account cannot view upgrade progress. Sign in with an administrator account to see it.')
    expect(wrapper.findComponent(RouterLinkStub).exists()).toBe(true)
    expect(wrapper.text()).not.toContain('17.4')
  })

  it('signed in and held: the server version, steps, progress, disabled actions with reasons, and what happens next', async () => {
    await render()
    expect(pageStatus().text()).toBe('The update is held. This page refreshes on its own.')
    expect(reasonTexts()).toEqual([POSTGRES_COPY])
    expect(wrapper.findAll('[data-step] span').map(item => item.text())).toEqual([
      'Prepare existing records', 'Not started', 'Back up the database', 'Not started',
      'Verify the backup', 'Not started', 'Apply the update', 'Not started',
    ])
    expect(wrapper.text()).toContain('0 of 4 steps done.')
    const buttons = wrapper.findAll('button')
    expect(buttons.map(button => [button.text(), button.attributes('disabled') !== undefined])).toEqual([['Cancel', true], ['Retry', true]])
    expect(wrapper.get(`#${buttons[0].attributes('aria-describedby')}`).text()).toBe('Nothing is running that can be cancelled.')
    expect(wrapper.get(`#${buttons[1].attributes('aria-describedby')}`).text()).toBe('Nothing has failed that can be retried.')
    expect(wrapper.text()).toContain('When nothing holds the update any more, Classifarr applies it and then starts normally on its own. This page continues when Classifarr is back.')
    expect(wrapper.text()).toContain('Classifarr checks again every 30 seconds. Last checked at')
    expect(wrapper.find('[data-test="last-error"]').exists()).toBe(false)
  })

  it('shows the restart wording, step progress, the last error and a failed check', async () => {
    api.getUpgradeStatus.mockResolvedValue(heldStatus({
      rerun: 'restart',
      steps: [{ id: 'reconcile', status: 'running', progress: { done: 40, total: 100 }, updatedAt: null }],
      lastError: { reasonId: 'dump_unverified', at: '2026-12-11T12:00:00.000Z' },
      check: { intervalMs: 30_000, lastCheckedAt: null, nextCheckAt: null, lastFailedAt: '2026-12-11T12:00:00.000Z', failure: 'assessment_failed' },
    }))
    await render()
    expect(wrapper.text()).toContain('Classifarr stops so the update can continue at its next start. If your setup does not restart Classifarr automatically, start it again.')
    expect(wrapper.get('[data-step="reconcile"]').text()).toContain('Running · 40 of 100')
    expect(wrapper.get('[data-test="last-error"]').text()).toContain(UPGRADE_REASON_COPY.dump_unverified)
    expect(wrapper.text()).toContain('The last check could not finish. The update stays held, and Classifarr checks again every 30 seconds.')
  })

  it('polls every 10 seconds, backs off on errors, and keeps the last received details', async () => {
    await render()
    api.getUpgradeStatus.mockRejectedValue(new Error('network'))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(api.getUpgradeStatus).toHaveBeenCalledTimes(2)
    expect(pageStatus().text()).toContain('Progress could not be refreshed. The details below are the last received.')
    expect(reasonTexts()).toEqual([POSTGRES_COPY])
    await vi.advanceTimersByTimeAsync(19_999)
    expect(api.getUpgradeStatus).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(api.getUpgradeStatus).toHaveBeenCalledTimes(3)
    api.getUpgradeStatus.mockResolvedValue(heldStatus())
    await vi.advanceTimersByTimeAsync(40_000)
    expect(api.getUpgradeStatus).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(api.getUpgradeStatus).toHaveBeenCalledTimes(5)
  })

  it('stops polling on unmount and while the page is hidden, and resumes when visible', async () => {
    await render()
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(120_000)
    expect(api.getUpgradeModeSummary).toHaveBeenCalledTimes(1)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(api.getUpgradeModeSummary).toHaveBeenCalledTimes(2)
    wrapper.unmount()
    wrapper = null
    await vi.advanceTimersByTimeAsync(120_000)
    expect(api.getUpgradeModeSummary).toHaveBeenCalledTimes(2)
    expect(api.getUpgradeStatus).toHaveBeenCalledTimes(2)
  })

  it('a ready update, then a restart: explains the wait and opens Classifarr when upgrade maintenance has ended', async () => {
    api.getUpgradeStatus.mockResolvedValue(heldStatus({ state: 'ready', reasons: [] }))
    await render()
    expect(pageStatus().text()).toBe('Nothing holds the update any more. Classifarr is applying it now.')
    expect(wrapper.text()).toContain('No reason is reported right now.')
    api.getUpgradeModeSummary.mockRejectedValue(new Error('connection refused'))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pageStatus().text()).toBe('Classifarr is applying the update and restarting. This page continues when it is back.')
    api.getUpgradeModeSummary.mockResolvedValue({ setupRequired: false, operatingMode: 'normal' })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(router.replace).toHaveBeenCalledExactlyOnceWith('/')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(router.replace).toHaveBeenCalledTimes(1)
  })

  describe('preparing existing records', () => {
    const row = (overrides = {}) => ({ workKind: 'key_backfill', workKey: 'media_items.id', status: 'running', rowsTotal: 100, rowsDone: 40,
      rowsUnresolved: 0, reasonId: null, revision: 3, actions: { pause: true, resume: false }, ...overrides })
    const withWork = work => heldStatus({ work, actions: [...heldStatus().actions,
      { id: 'pause', available: true, unavailableReason: null }, { id: 'resume', available: false, unavailableReason: 'nothing_paused' }] })

    it('lists the work with per-item pause; pause and resume stay out of the general actions', async () => {
      api.getUpgradeStatus.mockResolvedValue(withWork([row(), row({ workKind: 'reference_reconcile', workKey: 'classification_log.media_id',
        status: 'failed', reasonId: 'unresolved_references', rowsUnresolved: 2, actions: { pause: false, resume: true } })]))
      await render()
      const items = wrapper.findAll('[data-work]')
      expect(items.map(item => item.attributes('data-work'))).toEqual(['key_backfill:media_items.id', 'reference_reconcile:classification_log.media_id'])
      expect(items[0].text()).toContain('New record keys for media_items')
      expect(items[0].text()).toContain('Running · 40 of 100 records checked')
      expect(items[1].text()).toContain('2 records link to a missing record')
      expect(items[1].get('[data-test="resume-work"]').attributes('aria-label')).toBe('Resume Links from classification_log.media_id')
      expect(wrapper.findAll('button[disabled]').map(button => button.text())).toEqual(['Cancel', 'Retry'])
    })

    it('pause sends the item and the revision shown, then refreshes', async () => {
      api.getUpgradeStatus.mockResolvedValue(withWork([row()]))
      api.setUpgradeWorkPaused.mockResolvedValue({ accepted: true, changed: true, work: row({ status: 'paused', revision: 4 }) })
      await render()
      await wrapper.get('[data-test="pause-work"]').trigger('click')
      await flushPromises()
      expect(api.setUpgradeWorkPaused).toHaveBeenCalledExactlyOnceWith('pause', { workKind: 'key_backfill', workKey: 'media_items.id', revision: 3 })
      expect(api.getUpgradeStatus).toHaveBeenCalledTimes(2)
      expect(wrapper.get('[data-test="work-message"]').text()).toBe('Paused. The update stays held until this is resumed.')
    })

    it('a stale revision explains the conflict without server detail', async () => {
      api.getUpgradeStatus.mockResolvedValue(withWork([row({ status: 'paused', actions: { pause: false, resume: true } })]))
      api.setUpgradeWorkPaused.mockRejectedValue(httpError(409, { code: 'UPGRADE_WORK_REVISION_CONFLICT', error: 'private' }))
      await render()
      await wrapper.get('[data-test="resume-work"]').trigger('click')
      await flushPromises()
      expect(wrapper.get('[data-test="work-message"]').text()).toBe('This work changed since it was shown. The list is refreshed; try again if it still applies.')
      expect(wrapper.text()).not.toContain('private')
    })

    it('shows no section when there is no work', async () => {
      await render()
      expect(wrapper.find('#upgrade-work-heading').exists()).toBe(false)
    })
  })

  it('without any answer yet, keeps the public reasons it has and keeps trying', async () => {
    api.getUpgradeModeSummary.mockRejectedValue(new Error('offline'))
    await render()
    expect(pageStatus().text()).toBe('Classifarr is not answering right now. This page keeps trying.')
    expect(api.getUpgradeStatus).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('No reason is reported right now.')
  })
})
