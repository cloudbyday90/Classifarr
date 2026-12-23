/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, it } from 'vitest'
import {
  describeUpgradeWork, describeUpgradeWorkActionError, hasFailedUpgradeWork, UPGRADE_WORK_REASON_COPY,
} from '@/utils/upgradeWorkPresentation'

describe('upgrade work presentation', () => {
  it('labels a key backfill and a reference, with progress and unresolved counts', () => {
    expect(describeUpgradeWork({ workKind: 'key_backfill', workKey: 'media_items.id', status: 'running', rowsTotal: 10, rowsDone: 12,
      actions: { pause: true } })).toEqual({ key: 'key_backfill:media_items.id', label: 'New record keys for media_items', status: 'Running',
      failed: false, progress: '10 of 10 records checked', unresolved: '', reason: '', canPause: true, canResume: false })
    const reference = describeUpgradeWork({ workKind: 'reference_reconcile', workKey: 'classification_log.media_id', status: 'failed',
      rowsTotal: null, rowsDone: 0, rowsUnresolved: 1, reasonId: 'unresolved_references', actions: { resume: true } })
    expect(reference).toMatchObject({ label: 'Links from classification_log.media_id', status: 'Failed', failed: true, progress: '',
      unresolved: '1 record links to a missing record', reason: UPGRADE_WORK_REASON_COPY.unresolved_references, canResume: true })
  })

  it('never shows unknown reasons, keys or statuses as given', () => {
    expect(describeUpgradeWork({ workKind: 'key_backfill', workKey: '<b>x</b>', status: 'secret', reasonId: 'private' }))
      .toMatchObject({ label: 'Upgrade preparation', status: 'Unknown', reason: '' })
  })

  it.each([
    [{ response: { status: 409, data: { code: 'UPGRADE_WORK_REVISION_CONFLICT' } } }, 'changed since it was shown'],
    [{ response: { status: 404, data: { code: 'UPGRADE_WORK_NOT_FOUND' } } }, 'no longer exists'],
    [{ response: { status: 403 } }, 'Administrator access is required'],
    [{ response: { status: 429 } }, 'Wait a minute'],
    [new Error('private'), 'could not be saved'],
  ])('explains %j', (error, text) => {
    expect(describeUpgradeWorkActionError(error)).toContain(text)
  })

  it('finds failed work', () => {
    expect(hasFailedUpgradeWork([{ status: 'running' }, { status: 'failed' }])).toBe(true)
    expect(hasFailedUpgradeWork([{ status: 'paused' }])).toBe(false)
    expect(hasFailedUpgradeWork(null)).toBe(false)
  })
})
