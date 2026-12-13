/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeEach, expect, it, vi } from 'vitest'
const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('@/api/core', () => ({ getDataRequest: get, apiClient: { post }, unwrapResponseData: response => response?.data }))
import {
  getUpgradeModeSummary, getUpgradeStatus, resumeUpgradeSession, runUpgradeApplyAction, runUpgradeBackupAction, runUpgradeRestoreAction,
  setUpgradeWorkPaused,
} from '@/api/upgradeApi'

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

it('pauses or resumes one work item with only its kind, key and revision, without retry or redirect', async () => {
  post.mockResolvedValue({ data: { accepted: true, changed: false } })
  const target = { workKind: 'reference_reconcile', workKey: 'classification_log.media_id', revision: 0 }
  expect(await setUpgradeWorkPaused('pause', { ...target, status: 'paused' })).toEqual({ accepted: true, changed: false })
  expect(post).toHaveBeenLastCalledWith('/upgrade/work/pause', target, OPTIONS)
  await setUpgradeWorkPaused('resume', target)
  expect(post).toHaveBeenLastCalledWith('/upgrade/work/resume', target, OPTIONS)
  expect(() => setUpgradeWorkPaused('cancel', target)).toThrow('upgrade_work_action_invalid')
})

it('sends each backup action with only the backup, the revision shown and its own field', async () => {
  post.mockResolvedValue({ data: { accepted: true, changed: true } })
  const backup = { workKey: '20990101_000000_contract.sql', revision: 5, dumpId: 'pcd-20261001T000000Z-00000001', confirmation: 'I HAVE A BACKUP' }
  const base = { workKind: 'pre_contract_dump', workKey: backup.workKey, revision: 5 }
  expect(await runUpgradeBackupAction('cancel', backup)).toEqual({ accepted: true, changed: true })
  expect(post).toHaveBeenLastCalledWith('/upgrade/backup/cancel', base, OPTIONS)
  await runUpgradeBackupAction('retry', backup)
  expect(post).toHaveBeenLastCalledWith('/upgrade/backup/retry', base, OPTIONS)
  await runUpgradeBackupAction('delete_oldest', backup)
  expect(post).toHaveBeenLastCalledWith('/upgrade/backup/delete-oldest', { ...base, dumpId: backup.dumpId }, OPTIONS)
  await runUpgradeBackupAction('attest', backup)
  expect(post).toHaveBeenLastCalledWith('/upgrade/backup/attest', { ...base, confirmation: 'I HAVE A BACKUP' }, OPTIONS)
  expect(() => runUpgradeBackupAction('pause', backup)).toThrow('upgrade_backup_action_invalid')
})

it('sends each apply action with only the update and the revision shown', async () => {
  post.mockResolvedValue({ data: { accepted: true, changed: true } })
  const update = { workKey: '20990101_000200_pilot_contract.sql', revision: 7, status: 'failed' }
  const body = { workKind: 'contract_gate', workKey: update.workKey, revision: 7 }
  expect(await runUpgradeApplyAction('cancel_apply', update)).toEqual({ accepted: true, changed: true })
  expect(post).toHaveBeenLastCalledWith('/upgrade/apply/cancel', body, OPTIONS)
  await runUpgradeApplyAction('retry_apply', update)
  expect(post).toHaveBeenLastCalledWith('/upgrade/apply/retry', body, OPTIONS)
  expect(() => runUpgradeApplyAction('cancel', update)).toThrow('upgrade_apply_action_invalid')
})
it('sends each restore action with only the backup, the revision shown and, to start, the typed short id', async () => {
  post.mockResolvedValue({ data: { accepted: true, changed: true } })
  const restore = { workKey: 'pcd-20261213T100000Z-0a1b2c3d', revision: 3, confirmation: '0a1b2c3d', status: 'failed' }
  const body = { workKind: 'pre_contract_restore', workKey: restore.workKey, revision: 3 }
  expect(await runUpgradeRestoreAction('start_restore', restore)).toEqual({ accepted: true, changed: true })
  expect(post).toHaveBeenLastCalledWith('/upgrade/restore/start', { ...body, confirmation: '0a1b2c3d' }, OPTIONS)
  await runUpgradeRestoreAction('cancel_restore', restore)
  expect(post).toHaveBeenLastCalledWith('/upgrade/restore/cancel', body, OPTIONS)
  await runUpgradeRestoreAction('retry_restore_records', restore)
  expect(post).toHaveBeenLastCalledWith('/upgrade/restore/retry-records', body, OPTIONS)
  expect(() => runUpgradeRestoreAction('restart_to_restore', restore)).toThrow('upgrade_restore_action_invalid')
})