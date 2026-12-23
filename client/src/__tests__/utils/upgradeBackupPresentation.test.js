/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, it } from 'vitest'
import {
  describeUpgradeBackup,
  describeUpgradeBackupActionError,
  describeUpgradeBackupActionResult,
  describeUpgradeLastError,
  formatBytes,
  UPGRADE_BACKUP_REASON_COPY,
} from '@/utils/upgradeBackupPresentation'
import { UPGRADE_REASON_COPY } from '@/utils/upgradeMaintenancePresentation'

const backup = (overrides = {}) => ({ workKey: '20990101_000000_contract.sql', revision: 2, status: 'pending', phase: null, reasonId: null,
  attempts: 0, maxAttempts: 4, nextAttemptAt: null, bytesWritten: null, databaseBytes: null, elapsedMs: null, timeLimitMs: null,
  neededBytes: null, availableBytes: null, location: '/app/data/schema-upgrade-backups', evidence: null, oldest: null, attestation: null,
  confirmationPhrase: 'I HAVE A BACKUP', freshnessMinutes: 60, ...overrides })

describe('upgrade backup presentation', () => {
  it('formats byte counts', () => {
    expect(formatBytes(0)).toBe('0 bytes')
    expect(formatBytes(1536)).toBe('1.5 KiB')
    expect(formatBytes(50 * 1024 * 1024)).toBe('50 MiB')
    expect(formatBytes(-1)).toBe('')
    expect(formatBytes('12')).toBe('')
  })

  it('never puts commands or tool names in the reason copy', () => {
    for (const text of Object.values(UPGRADE_BACKUP_REASON_COPY)) expect(text).not.toMatch(/node |npm |docker |psql|pg_dump|--|\.mjs|CLASSIFARR_/)
  })

  it('describes each state in plain words', () => {
    expect(describeUpgradeBackup(null)).toBeNull()
    expect(describeUpgradeBackup(backup()).progress).toBe('The backup starts automatically at the next check.')
    expect(describeUpgradeBackup(backup({ status: 'running', phase: 'verify', bytesWritten: 2048 })).progress)
      .toBe('Checking the finished backup (2.0 KiB): its table of contents, a full read-through and its checksum.')
    expect(describeUpgradeBackup(backup({ status: 'complete', bytesWritten: 4096,
      evidence: { kind: 'dump', id: 'x', createdAt: '2026-12-11T12:00:00.000Z' } })).progress).toMatch(/^A verified backup of 4.0 KiB was saved at /)
    expect(describeUpgradeBackup(backup({ status: 'complete', attestation: { attestedAt: '2026-12-11T12:00:00.000Z', username: 'admin' } })).progress)
      .toMatch(/^admin confirmed a backup taken by other means at .+ This confirmation applies to this update only and expires after 60 minutes\.$/)
    const unavailable = describeUpgradeBackup(backup({ status: 'failed', reasonId: 'role_cannot_read_all_tables' }))
    expect(unavailable).toMatchObject({ reason: UPGRADE_BACKUP_REASON_COPY.role_cannot_read_all_tables })
    expect(unavailable.attestationHelp).toMatch(/^Fix the cause above and Classifarr checks again on its own/)
    // A backup that keeps failing: retry, or confirm one's own backup.
    for (const reasonId of ['dump_timeout', 'dump_failed']) {
      expect(describeUpgradeBackup(backup({ status: 'failed', reasonId })).attestationHelp).toMatch(/^Select Retry to try again, or confirm below/)
    }
    expect(describeUpgradeBackup(backup({ status: 'failed', reasonId: 'storage_full' })).storageFull).toBeNull()
  })

  it('names the standard folder only when backups are kept there', () => {
    expect(describeUpgradeBackup(backup()).location).toMatch(/In the standard setup this is the schema-upgrade-backups folder/)
    const custom = describeUpgradeBackup(backup({ location: '/backups/upgrade' })).location
    expect(custom).toMatch(/^Classifarr saves upgrade backups in \/backups\/upgrade\. Backups are not encrypted/)
  })

  it('names the last problem from either reason set', () => {
    expect(describeUpgradeLastError({ reasonId: 'dump_unverified' })).toBe(UPGRADE_REASON_COPY.dump_unverified)
    expect(describeUpgradeLastError({ reasonId: 'no_space_left' })).toBe(UPGRADE_BACKUP_REASON_COPY.no_space_left)
    expect(describeUpgradeLastError({ reasonId: 'private' })).toContain('does not recognize')
    expect(describeUpgradeLastError(null)).toBe('')
  })

  it('explains refused and accepted actions without server detail', () => {
    const error = (status, code) => ({ response: { status, data: { code, error: 'private' } } })
    expect(describeUpgradeBackupActionError(error(400, 'UPGRADE_BACKUP_CONFIRMATION_REQUIRED'))).toBe('Type the confirmation phrase exactly as shown.')
    expect(describeUpgradeBackupActionError(error(409, 'UPGRADE_WORK_ACTION_UNAVAILABLE'))).toContain('not available right now')
    expect(describeUpgradeBackupActionError(error(404, 'UPGRADE_WORK_NOT_FOUND'))).toContain('no longer needed')
    expect(describeUpgradeBackupActionError(error(403))).toContain('Administrator access')
    expect(describeUpgradeBackupActionError(error(429))).toContain('Wait a minute')
    expect(describeUpgradeBackupActionError(new Error('network'))).toBe('The change could not be saved. Try again.')
    expect(describeUpgradeBackupActionResult('retry', { changed: true })).toBe('The backup starts again now.')
    expect(describeUpgradeBackupActionResult('retry', { changed: false })).toBe('Nothing changed: the backup was already in that state.')
  })
})
