/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, it } from 'vitest'
import {
  describeRestoreActionError,
  describeRestoreActionResult,
  describeRestoreCandidate,
  describeRestoreRequest,
  describeRestoreResult,
  describeRestoreRunning,
  describeRestoreTarget,
  describeUpgradeRestoreReason,
  UPGRADE_RESTORE_REASON_COPY,
} from '@/utils/upgradeRestorePresentation'

const HELD = '20261213_000000_contract_fixture.sql'
const candidate = (overrides = {}) => ({ dumpId: 'pcd-20261213T100000Z-0a1b2c3d', shortId: '0a1b2c3d', createdAt: '2026-12-13T10:00:00.000Z',
  bytes: 3 * 1024 * 1024, heldBefore: HELD, revision: 2, appliedAt: '2026-12-13T11:00:00.000Z',
  target: { mapAvailable: true, releases: ['v0.49.6-beta'], release: 'v0.49.6-beta', heldBefore: HELD, buildRevision: 'abc1234' }, ...overrides })
const httpError = (status, code) => ({ response: { status, data: { code } } })

describe('upgrade restore presentation', () => {
  it('has fixed copy for every reason, without commands, paths or tool names', () => {
    for (const [id, copy] of Object.entries(UPGRADE_RESTORE_REASON_COPY)) {
      expect(id).toMatch(/^[a-z][a-z0-9_]+$/)
      expect(copy).not.toMatch(/`|docker|psql|pg_dump|pg_restore|node |npm |\/app|CLASSIFARR_/i)
      expect(describeUpgradeRestoreReason(id)).toBe(copy)
    }
    expect(describeUpgradeRestoreReason('ERROR: relation users')).toBe('')
  })

  it('shows when the backup was taken, its size, the update it preceded, what is lost and the version to run', () => {
    const view = describeRestoreCandidate(candidate())
    expect(view).toMatchObject({ dumpId: 'pcd-20261213T100000Z-0a1b2c3d', shortId: '0a1b2c3d', revision: 2 })
    expect(view.summary).toContain('3.0 MiB')
    expect(view.summary).toContain(`before ${HELD}`)
    expect(view.loss).toMatch(/Everything Classifarr saved after this backup was taken .* cannot be undone\./)
    expect(view.target).toBe('Classifarr v0.49.6-beta matches the restored database.')
    expect(describeRestoreCandidate({})).toBeNull()
    expect(describeRestoreCandidate(candidate({ revision: undefined, shortId: undefined })))
      .toMatchObject({ revision: 0, shortId: '0a1b2c3d' })
  })

  it('says how much free space the restore needs when there is too little or Classifarr cannot see it', () => {
    const space = availableBytes => describeRestoreCandidate(candidate({ space: { neededBytes: 12 * 1024 ** 3, availableBytes } })).space
    expect(space(12 * 1024 ** 3)).toBe('')
    expect(space(3 * 1024 ** 3)).toBe('The restore needs 12 GiB of free disk space for the database; 3.0 GiB is free now. Free disk space first.')
    expect(space(null)).toBe('Classifarr cannot see the free disk space of this database server. Before you restore, make sure at least 12 GiB is free there.')
    expect(describeRestoreCandidate(candidate()).space).toBe('')
  })

  it('without a matching release, names the update and the build revision instead', () => {
    expect(describeRestoreTarget({ mapAvailable: false, releases: [], release: null, heldBefore: HELD, buildRevision: 'abc1234' }))
      .toBe(`This build does not list its releases. Use the Classifarr release that came before the one that added ${HELD}. `
        + 'The backup was taken by the build with revision abc1234.')
    expect(describeRestoreTarget({ mapAvailable: true, releases: [], release: null, heldBefore: '../x', buildRevision: 'unknown' }))
      .toBe('No published release ends exactly where this backup was taken. Use the Classifarr release that came before the one that added the update.')
  })

  it('describes the request, the restore in progress and the result with what to do next', () => {
    expect(describeRestoreRequest({ workKey: 'x', status: 'failed', reasonId: 'restore_timeout', requestedBy: 'admin',
      requestedAt: '2026-12-13T11:00:00.000Z' })).toMatchObject({ status: 'The last restore attempt did not complete',
      reason: UPGRADE_RESTORE_REASON_COPY.restore_timeout, unusable: false })
    expect(describeRestoreRequest({ workKey: 'x', status: 'pending' }).requested).toBe('An administrator asked for this restore.')
    expect(describeRestoreRunning({ phase: 'verify', elapsedMs: 4000 })).toBe('Checking the backup file again before anything is changed (4 s).')
    expect(describeRestoreRunning({ phase: 'restore', elapsedMs: 90_000, timeLimitMs: 600_000 }))
      .toBe('Replacing the database with the backup in one step: running for 1 min. It is stopped and rolled back if it takes longer than 10 min.')
    const done = describeRestoreResult({ dumpId: 'x', heldBefore: HELD, outcome: 'restored', recordsSaved: true, target: candidate().target })
    expect(done.status).toBe(`The database was restored to how it was before ${HELD}.`)
    expect(done.guidance).toContain('Classifarr v0.49.6-beta matches the restored database. To run it, start that version')
    expect(done.guidance).toContain('stays held until an administrator selects Retry the update')
    expect(describeRestoreResult({ dumpId: 'x', heldBefore: HELD, outcome: 'restored', recordsSaved: false, target: null }).status)
      .toContain('Save the restore records again')
    expect(describeRestoreResult({ dumpId: 'x', outcome: 'unknown' })).toMatchObject({ guidance: '' })
  })

  it('maps refused and accepted actions to fixed messages', () => {
    expect(describeRestoreActionError(httpError(400, 'UPGRADE_RESTORE_CONFIRMATION_REQUIRED'))).toBe('Type the backup\'s short id exactly as shown.')
    expect(describeRestoreActionError(httpError(409, 'UPGRADE_WORK_REVISION_CONFLICT'))).toMatch(/changed since it was shown/)
    expect(describeRestoreActionError(httpError(409, 'UPGRADE_RESTORE_SPACE_INSUFFICIENT'))).toMatch(/not enough free disk space/)
    expect(describeRestoreActionError(httpError(403))).toMatch(/Administrator access/)
    expect(describeRestoreActionError(httpError(429))).toMatch(/Too many/)
    expect(describeRestoreActionResult('restart_to_restore', { changed: true })).toMatch(/restarting/)
    expect(describeRestoreActionResult('start_restore', { changed: false })).toMatch(/Nothing changed/)
  })
})
