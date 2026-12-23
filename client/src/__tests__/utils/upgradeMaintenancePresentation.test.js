/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, it } from 'vitest'
import {
  describeUpgradeAction,
  describeUpgradeReason,
  describeUpgradeRerun,
  describeUpgradeStep,
  UPGRADE_REASON_COPY,
} from '@/utils/upgradeMaintenancePresentation'

describe('upgrade maintenance presentation', () => {
  it('uses fixed copy for reason ids, and the server version only when a signed-in status supplies it', () => {
    expect(describeUpgradeReason('dump_required')).toBe(UPGRADE_REASON_COPY.dump_required)
    expect(describeUpgradeReason('postgres_version_unsupported')).toBe(UPGRADE_REASON_COPY.postgres_version_unsupported)
    expect(describeUpgradeReason({ id: 'postgres_version_unsupported', postgres: { versionNum: 170004, major: 17, minimumMajor: 18, supported: false } }))
      .toBe('PostgreSQL 18 or newer is required. This server reports 17.4. Embedded installs upgrade automatically; for an external server, upgrade PostgreSQL and restart Classifarr.')
    for (const postgres of [undefined, null, { versionNum: 'x' }, { versionNum: 180001, major: 18, minimumMajor: 18, supported: true }]) {
      expect(describeUpgradeReason({ id: 'postgres_version_unsupported', postgres })).toBe(UPGRADE_REASON_COPY.postgres_version_unsupported)
    }
    expect(describeUpgradeReason('constructor')).toContain('does not recognize')
    expect(describeUpgradeReason({ id: 'private' })).toContain('does not recognize')
  })

  it('never puts commands in the reason copy', () => {
    for (const text of Object.values(UPGRADE_REASON_COPY)) expect(text).not.toMatch(/node |npm |docker |psql|--|\.mjs|CLASSIFARR_/)
  })

  it('labels steps, progress and actions, with safe fallbacks', () => {
    expect(describeUpgradeStep({ id: 'backup', status: 'running', progress: { done: 3, total: 10 } }))
      .toEqual({ id: 'backup', label: 'Back up the database', status: 'Running', progress: '3 of 10' })
    expect(describeUpgradeStep({ id: 'other', status: 'odd', progress: { done: 1, total: 0 } }))
      .toEqual({ id: 'other', label: 'Upgrade step', status: 'Unknown', progress: '' })
    expect(describeUpgradeAction({ id: 'retry', available: false, unavailableReason: 'nothing_to_retry' }))
      .toEqual({ id: 'retry', label: 'Retry', available: false, explanation: 'Nothing has failed that can be retried.' })
    expect(describeUpgradeAction({ id: 'pause', available: 'yes' }))
      .toEqual({ id: 'pause', label: 'Action', available: false, explanation: 'This action is not available right now.' })
  })

  it('describes what happens after the hold clears for each re-run mode', () => {
    expect(describeUpgradeRerun('supervisor')).toContain('starts normally on its own')
    expect(describeUpgradeRerun('restart')).toContain('continue at its next start')
    expect(describeUpgradeRerun(undefined)).toBe(describeUpgradeRerun('restart'))
  })
})
