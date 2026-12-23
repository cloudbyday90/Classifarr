/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import UpgradeMaintenance from '@/views/UpgradeMaintenance.vue'
import { UPGRADE_REASON_COPY } from '@/utils/upgradeMaintenancePresentation'

const { api, router } = vi.hoisted(() => ({
  api: { getUpgradeModeSummary: vi.fn(), getUpgradeStatus: vi.fn(), resumeUpgradeSession: vi.fn(), setUpgradeWorkPaused: vi.fn(),
    runUpgradeBackupAction: vi.fn(), runUpgradeApplyAction: vi.fn(), runUpgradeRestoreAction: vi.fn() },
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
    api.runUpgradeBackupAction.mockReset()
    api.runUpgradeApplyAction.mockReset()
    api.runUpgradeRestoreAction.mockReset()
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
    expect(buttons.map(button => [button.text(), button.attributes('disabled') !== undefined])).toEqual([['Cancel backup', true], ['Retry', true]])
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
      expect(wrapper.findAll('button[disabled]').map(button => button.text())).toEqual(['Cancel backup', 'Retry'])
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

  describe('the database backup', () => {
    const backup = (overrides = {}) => ({ workKind: 'pre_contract_dump', workKey: '20990101_000000_program.sql', revision: 5,
      status: 'running', phase: 'dump', reasonId: null, attempts: 0, maxAttempts: 4, nextAttemptAt: null, bytesWritten: 1536 * 1024,
      databaseBytes: 50 * 1024 * 1024, elapsedMs: 65_000, timeLimitMs: 600_000, neededBytes: null, availableBytes: null,
      location: '/app/data/schema-upgrade-backups', evidence: null, oldest: null, attestation: null, confirmationPhrase: 'I HAVE A BACKUP',
      freshnessMinutes: 60, ...overrides })
    const withBackup = (backupState, available = []) => heldStatus({
      reasons: [{ id: 'dump_required' }],
      backup: backupState,
      actions: ['cancel', 'retry', 'delete_oldest', 'attest'].map(id => ({ id, available: available.includes(id),
        unavailableReason: available.includes(id) ? null : { cancel: 'nothing_running', retry: 'nothing_to_retry',
          delete_oldest: 'storage_not_full', attest: 'backup_possible' }[id] })),
    })

    it('shows live progress, where backups are kept in plain words, and a cancel that names the revision shown', async () => {
      api.getUpgradeStatus.mockResolvedValue(withBackup(backup(), ['cancel']))
      api.runUpgradeBackupAction.mockResolvedValue({ accepted: true, changed: true, work: { status: 'cancelled', revision: 6 } })
      await render()
      expect(wrapper.get('[data-test="backup-progress"]').text())
        .toBe('Writing the backup: 1.5 MiB so far (the database uses 50 MiB). Running for 1 min. It is stopped if it takes longer than 10 min.')
      expect(wrapper.get('[data-test="backup-location"]').text()).toContain('/app/data/schema-upgrade-backups')
      expect(wrapper.get('[data-test="backup-location"]').text()).toContain('not encrypted')
      // Only the actions that are not available stay in the general list.
      expect(wrapper.findAll('#upgrade-actions-heading ~ div button').map(button => button.text()))
        .toEqual(['Retry', 'Delete oldest upgrade backup', 'Confirm a backup taken by other means'])
      await wrapper.get('[data-test="backup-cancel"]').trigger('click')
      await flushPromises()
      expect(api.runUpgradeBackupAction).toHaveBeenCalledExactlyOnceWith('cancel', { workKey: '20990101_000000_program.sql', revision: 5 })
      expect(wrapper.get('[data-test="backup-message"]').text()).toBe('The backup was cancelled. The update stays held until an administrator selects Retry.')
      expect(api.getUpgradeStatus).toHaveBeenCalledTimes(2)
    })

    it('not enough space shows the needed and available bytes; a stale revision is explained without server detail', async () => {
      api.getUpgradeStatus.mockResolvedValue(withBackup(backup({ status: 'failed', phase: null, reasonId: 'space_insufficient',
        neededBytes: 3 * 1024 ** 3, availableBytes: 2 * 1024 ** 3 }), ['retry']))
      api.runUpgradeBackupAction.mockRejectedValue(httpError(409, { code: 'UPGRADE_WORK_REVISION_CONFLICT', error: 'server-detail-sentinel' }))
      await render()
      expect(wrapper.get('[data-test="backup-reason"]').text()).toContain('not enough free disk space')
      expect(wrapper.get('[data-test="backup-space"]').text()).toBe('The backup needs 3.0 GiB of free disk space; 2.0 GiB is free now.')
      await wrapper.get('[data-test="backup-retry"]').trigger('click')
      await flushPromises()
      expect(wrapper.get('[data-test="backup-message"]').text()).toBe('The backup changed since it was shown. The page is refreshed; try again if it still applies.')
      expect(wrapper.text()).not.toContain('server-detail-sentinel')
    })

    it('storage full: deleting the oldest backup states the consequence and takes two steps', async () => {
      const oldest = { dumpId: 'pcd-20261001T000000Z-00000001', createdAt: '2026-10-01T00:00:00.000Z', heldBefore: '20980101_000000_first.sql', bytes: 1024 }
      api.getUpgradeStatus.mockResolvedValue(withBackup(backup({ status: 'failed', phase: null, reasonId: 'storage_full', oldest }),
        ['retry', 'delete_oldest']))
      api.runUpgradeBackupAction.mockResolvedValue({ accepted: true, changed: true, work: { status: 'pending' } })
      await render()
      const panel = wrapper.get('[data-test="backup-storage-full"]')
      expect(panel.text()).toContain('before the update 20980101_000000_first.sql')
      expect(panel.text()).toContain('you can no longer restore the database to how it was before that earlier update')
      await wrapper.get('[data-test="backup-delete-oldest"]').trigger('click')
      expect(api.runUpgradeBackupAction).not.toHaveBeenCalled()
      await wrapper.get('[data-test="backup-delete-oldest-keep"]').trigger('click')
      expect(wrapper.find('[data-test="backup-delete-oldest-confirm"]').exists()).toBe(false)
      await wrapper.get('[data-test="backup-delete-oldest"]').trigger('click')
      await wrapper.get('[data-test="backup-delete-oldest-confirm"]').trigger('click')
      await flushPromises()
      expect(api.runUpgradeBackupAction).toHaveBeenCalledExactlyOnceWith('delete_oldest',
        { workKey: '20990101_000000_program.sql', revision: 5, dumpId: oldest.dumpId })
    })

    it('after a backup that keeps failing: offers Retry and the attestation together', async () => {
      api.getUpgradeStatus.mockResolvedValue(withBackup(backup({ status: 'failed', phase: null, reasonId: 'dump_failed' }), ['retry', 'attest']))
      await render()
      expect(wrapper.find('[data-test="backup-retry"]').exists()).toBe(true)
      expect(wrapper.get('[data-test="backup-attest"]').text()).toMatch(/Select Retry to try again, or confirm below/)
    })

    it('when Classifarr cannot back up here: explains why and accepts an attestation only with the exact typed phrase', async () => {
      api.getUpgradeStatus.mockResolvedValue(withBackup(backup({ status: 'failed', phase: null, reasonId: 'pg_dump_missing' }), ['retry', 'attest']))
      api.runUpgradeBackupAction.mockResolvedValue({ accepted: true, changed: true, work: { status: 'complete' } })
      await render()
      expect(wrapper.get('[data-test="backup-reason"]').text()).toBe('The PostgreSQL backup tools are missing from this installation.')
      const form = wrapper.get('[data-test="backup-attest"]')
      expect(form.text()).toContain('I have a current backup of this database taken by other means.')
      expect(form.text()).toContain('expires after 60 minutes')
      await wrapper.get('[data-test="backup-confirmation"]').setValue('i have a backup')
      expect(wrapper.get('[data-test="backup-attest-submit"]').attributes('aria-disabled')).toBe('true')
      await form.trigger('submit')
      expect(api.runUpgradeBackupAction).not.toHaveBeenCalled()
      await wrapper.get('[data-test="backup-confirmation"]').setValue('I HAVE A BACKUP')
      await form.trigger('submit')
      await flushPromises()
      expect(api.runUpgradeBackupAction).toHaveBeenCalledExactlyOnceWith('attest',
        { workKey: '20990101_000000_program.sql', revision: 5, confirmation: 'I HAVE A BACKUP' })
      expect(wrapper.get('[data-test="backup-message"]').text()).toBe('Your confirmation was saved. The update continues if nothing else holds it.')
    })

    it('names the last backup problem by its fixed copy', async () => {
      api.getUpgradeStatus.mockResolvedValue({ ...withBackup(backup({ status: 'pending', phase: null, reasonId: 'verify_read_failed', attempts: 1,
        nextAttemptAt: '2026-12-11T12:01:00.000Z' })), lastError: { step: 'verify', reasonId: 'verify_read_failed', at: '2026-12-11T12:00:00.000Z' } })
      await render()
      expect(wrapper.get('[data-test="last-error"]').text()).toContain('The finished backup could not be read in full.')
      expect(wrapper.get('[data-test="backup-progress"]').text()).toContain('Attempt 1 of 4 did not complete. Classifarr tries again at')
    })
  })

  describe('applying the update', () => {
    const CONTRACT = '20990101_000200_pilot_contract.sql'
    const apply = (overrides = {}) => ({ workKind: 'contract_gate', workKey: CONTRACT, revision: 7, status: 'failed',
      reasonId: 'contract_attempt_failed', attempts: 1, maxAttempts: 3, failure: 'timeout', sqlstate: '57014', referenceId: null,
      check: null, count: null, retryAt: '2026-12-11T12:01:00.000Z', waitingForAdministrator: false,
      updatedAt: '2026-12-11T12:00:00.000Z', appliedAt: null, ...overrides })
    const withApply = (applyState, available = []) => heldStatus({
      reasons: [{ id: applyState?.reasonId ?? 'contract_attempt_failed' }],
      heldBefore: CONTRACT,
      apply: applyState,
      actions: [...heldStatus().actions, ...['cancel_apply', 'retry_apply'].map(id => ({ id, available: available.includes(id),
        unavailableReason: available.includes(id) ? null : { cancel_apply: 'apply_not_waiting', retry_apply: 'apply_nothing_to_retry' }[id] }))],
    })

    it('a failed attempt shows why, its attempts and when it is tried again; Cancel names the revision shown', async () => {
      api.getUpgradeStatus.mockResolvedValue(withApply(apply(), ['cancel_apply', 'retry_apply']))
      api.runUpgradeApplyAction.mockResolvedValue({ accepted: true, changed: true, work: { status: 'cancelled', revision: 8 } })
      await render()
      expect(wrapper.get('[data-test="apply-status"]').text())
        .toContain('Attempt 1 of 3 did not complete and was rolled back, so the database is unchanged. Classifarr tries again after')
      expect(wrapper.get('[data-test="apply-failure"]').text()).toBe('The update took longer than its time limit.')
      expect(wrapper.get('[data-test="apply-code"]').text()).toBe('Database error code: 57014. The saved migration report has the details.')
      expect(wrapper.get('[data-test="apply-attempts"]').text()).toBe('Attempts used: 1 of 3.')
      // Available apply actions are operated in their section, not in the general list.
      expect(wrapper.findAll('#upgrade-actions-heading ~ div button').map(button => button.text())).toEqual(['Cancel backup', 'Retry'])
      await wrapper.get('[data-test="apply-cancel"]').trigger('click')
      await flushPromises()
      expect(api.runUpgradeApplyAction).toHaveBeenCalledExactlyOnceWith('cancel_apply', { workKey: CONTRACT, revision: 7 })
      expect(wrapper.get('[data-test="apply-message"]').text())
        .toBe('Cancelled. The update is not applied automatically and stays held until an administrator selects Retry.')
      expect(api.getUpgradeStatus).toHaveBeenCalledTimes(2)
    })

    it('a failed final check names the reference id, what it counted and how many, by fixed copy only', async () => {
      api.getUpgradeStatus.mockResolvedValue(withApply(apply({ reasonId: 'contract_precondition_failed', failure: 'precondition',
        sqlstate: 'CF001', referenceId: 'rag_logs.error_log_id', check: 'reference_orphaned', count: 12, retryAt: null })))
      await render()
      expect(wrapper.get('[data-test="apply-precondition"]').text())
        .toBe('The final check found links to records that no longer exist in rag_logs.error_log_id (12 in total). Classifarr prepares them again, then tries the update again.')
      expect(wrapper.find('[data-test="apply-code"]').exists()).toBe(false)
      expect(wrapper.get('[data-test="apply-status"]').text()).toContain('Classifarr tries again once the records are prepared.')
    })

    it('a final check that does not follow the fixed form shows no detail', async () => {
      api.getUpgradeStatus.mockResolvedValue(withApply(apply({ reasonId: 'contract_precondition_failed', failure: 'precondition',
        referenceId: 'Robert; DROP TABLE', check: 'uid_missing', count: 3 })))
      await render()
      expect(wrapper.find('[data-test="apply-precondition"]').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('DROP TABLE')
    })

    it('after the third failure the update waits for Retry; a stale revision is explained without server detail', async () => {
      api.getUpgradeStatus.mockResolvedValue(withApply(apply({ attempts: 3, retryAt: null, waitingForAdministrator: true }), ['retry_apply']))
      api.runUpgradeApplyAction.mockRejectedValue(httpError(409, { code: 'UPGRADE_WORK_REVISION_CONFLICT', error: 'server-detail-sentinel' }))
      await render()
      expect(wrapper.get('[data-test="apply-status"]').text()).toContain('does not try again on its own after 3 failed attempts. Select Retry once the cause is resolved.')
      expect(wrapper.find('[data-test="apply-cancel"]').exists()).toBe(false)
      expect(wrapper.findAll('#upgrade-actions-heading ~ div button').map(button => button.text()))
        .toEqual(['Cancel backup', 'Retry', 'Cancel applying the update'])
      await wrapper.get('[data-test="apply-retry"]').trigger('click')
      await flushPromises()
      expect(api.runUpgradeApplyAction).toHaveBeenCalledExactlyOnceWith('retry_apply', { workKey: CONTRACT, revision: 7 })
      expect(wrapper.get('[data-test="apply-message"]').text()).toBe('The update changed since it was shown. The page is refreshed; try again if it still applies.')
      expect(wrapper.text()).not.toContain('server-detail-sentinel')
    })

    it('a cancelled update says it waits for an administrator', async () => {
      api.getUpgradeStatus.mockResolvedValue(withApply(apply({ status: 'cancelled', reasonId: 'operator_confirmation_required',
        failure: null, sqlstate: null, retryAt: null, waitingForAdministrator: true }), ['retry_apply']))
      await render()
      expect(wrapper.get('[data-test="apply-status"]').text())
        .toBe('An administrator cancelled applying this update. It stays held until an administrator selects Retry.')
      expect(reasonTexts()).toEqual([UPGRADE_REASON_COPY.operator_confirmation_required])
    })

    it('without an apply step there is no section and the apply actions are not listed', async () => {
      api.getUpgradeStatus.mockResolvedValue({ ...withApply(null), reasons: [{ id: 'postgres_version_unsupported' }] })
      await render()
      expect(wrapper.find('#upgrade-apply-heading').exists()).toBe(false)
      expect(wrapper.findAll('button').map(button => button.text())).toEqual(['Cancel backup', 'Retry'])
    })
  })

  describe('restoring the backup taken before the update', () => {
    const DUMP_ID = 'pcd-20261213T100000Z-0a1b2c3d'
    const HELD = '20990101_000200_pilot_contract.sql'
    const restoreAction = (id, available) => ({ id, available, unavailableReason: available ? null : 'restore_not_available' })
    const withRestore = (restore, available = []) => {
      const actions = ['start_restore', 'cancel_restore', 'retry_restore_records'].map(id => restoreAction(id, available.includes(id)))
      return heldStatus({ reasons: [{ id: 'restore_requested' }], heldBefore: HELD, restore: { available: true, unavailableReason: null,
        shortIdLength: 8, candidates: [{ dumpId: DUMP_ID, shortId: '0a1b2c3d', createdAt: '2026-12-13T10:00:00.000Z', bytes: 2048,
          heldBefore: HELD, revision: 2, target: { mapAvailable: true, releases: ['v0.49.6-beta'], release: 'v0.49.6-beta', heldBefore: HELD } }],
        request: { workKey: DUMP_ID, revision: 2, status: 'pending', requestedBy: 'admin' }, running: null, result: null,
        actions, ...restore }, actions: [...heldStatus().actions, ...actions] })
    }

    it('starts the restore from its own section after the typed short id; restore actions are not listed again', async () => {
      api.getUpgradeStatus.mockResolvedValue(withRestore({}, ['start_restore', 'cancel_restore']))
      api.runUpgradeRestoreAction.mockResolvedValue({ accepted: true, changed: true })
      await render()
      expect(wrapper.get('#upgrade-restore-heading').text()).toBe('Restore the backup taken before this update')
      expect(wrapper.findAll('#upgrade-actions-heading ~ div button').map(button => button.text())).toEqual(['Cancel backup', 'Retry'])
      await wrapper.get('[data-test="restore-open"]').trigger('click')
      await wrapper.get('[data-test="restore-confirmation"]').setValue('0a1b2c3d')
      await wrapper.get('[data-test="restore-confirm"]').trigger('submit')
      await flushPromises()
      expect(api.runUpgradeRestoreAction).toHaveBeenCalledExactlyOnceWith('start_restore',
        { workKey: DUMP_ID, revision: 2, confirmation: '0a1b2c3d' })
      expect(wrapper.get('[data-test="restore-message"]').text()).not.toBe('')
      expect(api.getUpgradeStatus).toHaveBeenCalledTimes(2)
    })

    it('a refused restore action shows fixed copy without server detail', async () => {
      api.getUpgradeStatus.mockResolvedValue(withRestore({}, ['start_restore']))
      api.runUpgradeRestoreAction.mockRejectedValue(httpError(400, { code: 'UPGRADE_RESTORE_CONFIRMATION_REQUIRED', error: 'server-detail-sentinel' }))
      await render()
      await wrapper.get('[data-test="restore-open"]').trigger('click')
      await wrapper.get('[data-test="restore-confirmation"]').setValue('0a1b2c3d')
      await wrapper.get('[data-test="restore-confirm"]').trigger('submit')
      await flushPromises()
      expect(wrapper.get('[data-test="restore-message"]').text()).toBe('Type the backup\'s short id exactly as shown.')
      expect(wrapper.text()).not.toContain('server-detail-sentinel')
    })

    it('while a restore runs, sign-in waits and the page keeps checking', async () => {
      api.getUpgradeStatus.mockRejectedValueOnce(httpError(401)).mockResolvedValue(withRestore({
        running: { workKey: DUMP_ID, phase: 'restore', elapsedMs: 1000, timeLimitMs: 600_000 } }, ['cancel_restore']))
      api.resumeUpgradeSession.mockRejectedValueOnce(httpError(503, { code: 'UPGRADE_RESTORE_RUNNING' })).mockResolvedValue({ data: {} })
      await render()
      expect(pageStatus().text()).toBe('A database backup is being restored. Sign-in returns when it finishes; this page keeps checking.')
      expect(wrapper.find('[data-test="restore-running"]').exists()).toBe(false)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(api.resumeUpgradeSession).toHaveBeenCalledTimes(1)
      expect(api.getUpgradeStatus).toHaveBeenCalledTimes(2)
      expect(wrapper.get('[data-test="restore-running"]').text()).toContain('Replacing the database with the backup in one step')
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
