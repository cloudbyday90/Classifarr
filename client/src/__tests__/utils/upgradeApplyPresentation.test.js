/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, it } from 'vitest'
import {
  describeUpgradeApply,
  describeUpgradeApplyActionError,
  describeUpgradeApplyActionResult,
  UPGRADE_APPLY_CHECK_COPY,
  UPGRADE_APPLY_FAILURE_COPY,
} from '@/utils/upgradeApplyPresentation'
import { describeUpgradeAction } from '@/utils/upgradeMaintenancePresentation'

const apply = (overrides = {}) => ({ workKind: 'contract_gate', workKey: '20990101_000200_pilot_contract.sql', revision: 7,
  status: 'failed', reasonId: 'contract_attempt_failed', attempts: 2, maxAttempts: 3, failure: 'lock_timeout', sqlstate: '55P03',
  referenceId: null, check: null, count: null, retryAt: '2026-12-11T12:02:00.000Z', waitingForAdministrator: false,
  updatedAt: '2026-12-11T12:00:00.000Z', appliedAt: null, ...overrides })

describe('upgrade apply presentation', () => {
  it('has fixed copy for every failure kind and check, without commands, SQL or paths', () => {
    expect(Object.keys(UPGRADE_APPLY_FAILURE_COPY)).toEqual(['precondition', 'timeout', 'lock_timeout', 'database_busy',
      'connection_lost', 'sql_error', 'interrupted'])
    expect(Object.keys(UPGRADE_APPLY_CHECK_COPY)).toEqual(['uid_missing', 'reference_uid_missing', 'reference_uid_mismatch',
      'reference_orphaned'])
    for (const text of [...Object.values(UPGRADE_APPLY_FAILURE_COPY), ...Object.values(UPGRADE_APPLY_CHECK_COPY)]) {
      expect(text).not.toMatch(/node |npm |docker |psql|SELECT|ALTER|\/app|CLASSIFARR_|`/)
    }
  })

  it('a failed attempt names the failure, the code, the attempts used and the automatic retry', () => {
    const view = describeUpgradeApply(apply())
    expect(view.status).toMatch(/^Attempt 2 of 3 did not complete and was rolled back, so the database is unchanged\. Classifarr tries again after .+ if nothing else holds the update\.$/)
    expect(view.failure).toBe(UPGRADE_APPLY_FAILURE_COPY.lock_timeout)
    expect(view.code).toBe('Database error code: 55P03. The saved migration report has the details.')
    expect(view.attempts).toBe('Attempts used: 2 of 3.')
    expect(view.precondition).toBe('')
  })

  it('a final check shows its finding only when every part has the fixed form', () => {
    const finding = { reasonId: 'contract_precondition_failed', failure: 'precondition', sqlstate: 'CF001', retryAt: null }
    expect(describeUpgradeApply(apply({ ...finding, referenceId: 'error_log.id', check: 'uid_missing', count: 1 })).precondition)
      .toBe('The final check found records without their new identifier in error_log.id (1 in total). Classifarr prepares them again, then tries the update again.')
    for (const bad of [{ referenceId: 'error log' }, { referenceId: 'error_log.id' , check: 'other' }, { count: 0 }, { count: '3' }, { referenceId: null }]) {
      expect(describeUpgradeApply(apply({ ...finding, referenceId: 'error_log.id', check: 'uid_missing', count: 3, ...bad })).precondition).toBe('')
    }
    expect(describeUpgradeApply(apply(finding)).code).toBe('')
  })

  it('waiting for Retry, cancelled, applied and pending each have their own line', () => {
    expect(describeUpgradeApply(apply({ attempts: 3, waitingForAdministrator: true, retryAt: null })).status)
      .toContain('does not try again on its own after 3 failed attempts. Select Retry once the cause is resolved.')
    expect(describeUpgradeApply(apply({ status: 'cancelled', failure: null, sqlstate: null })).status)
      .toBe('An administrator cancelled applying this update. It stays held until an administrator selects Retry.')
    expect(describeUpgradeApply(apply({ status: 'complete', appliedAt: '2026-12-11T12:05:00.000Z' })))
      .toMatchObject({ failure: '', code: '', attempts: '' })
    expect(describeUpgradeApply(apply({ status: 'complete', appliedAt: '2026-12-11T12:05:00.000Z' })).status).toMatch(/^The update was applied at /)
    expect(describeUpgradeApply(apply({ status: 'pending', attempts: 0, failure: null }))).toEqual({
      status: 'The update is applied automatically once nothing above holds it.', attempts: '', failure: '', precondition: '', code: '' })
    expect(describeUpgradeApply(null)).toBeNull()
  })

  it('labels the apply actions and why they are not available', () => {
    expect(describeUpgradeAction({ id: 'cancel_apply', available: false, unavailableReason: 'apply_not_waiting' }))
      .toEqual({ id: 'cancel_apply', label: 'Cancel applying the update', available: false,
        explanation: 'The update is not waiting to be applied automatically.' })
    expect(describeUpgradeAction({ id: 'retry_apply', available: false, unavailableReason: 'apply_nothing_to_retry' }).explanation)
      .toBe('The update has not failed and was not cancelled.')
  })

  it('action results and refusals use fixed copy only', () => {
    expect(describeUpgradeApplyActionResult('retry_apply', { changed: true })).toBe('The update is tried again as soon as nothing else holds it.')
    expect(describeUpgradeApplyActionResult('cancel_apply', { changed: false })).toBe('Nothing changed: the update was already in that state.')
    const refusal = (status, code) => ({ response: { status, data: { code, error: 'server-detail' } } })
    expect(describeUpgradeApplyActionError(refusal(404, 'UPGRADE_WORK_NOT_FOUND'))).toBe('This update is no longer the one waiting. The page is refreshed.')
    expect(describeUpgradeApplyActionError(refusal(409, 'UPGRADE_WORK_ACTION_UNAVAILABLE'))).toContain('not available right now')
    expect(describeUpgradeApplyActionError(refusal(403))).toBe('Administrator access is required to change how the update is applied.')
    expect(describeUpgradeApplyActionError(refusal(429))).toContain('Wait a minute')
    expect(describeUpgradeApplyActionError(new Error('x'))).toBe('The change could not be saved. Try again.')
  })
})
