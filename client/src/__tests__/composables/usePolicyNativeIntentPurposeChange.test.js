/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 */

import { describe, expect, it, vi } from 'vitest'
import { usePolicyNativeIntentPurposeChange } from '@/composables/usePolicyNativeIntentPurposeChange'

function purposeRead(revision = 3, term = 'Animation') {
  return {
    version: 'policy.native_intent_purpose_change_read.v2',
    statusId: 'native_intent_purpose_change_available',
    policyId: 17,
    revision,
    changeCommand: {
      command_id: 'update_purpose',
      values: [{
        signal_type: 'genres',
        operator: 'require_any',
        values: { require_any: [term] },
        constraint_mode: 'advisory',
        semantics: 'identity',
      }],
    },
    purposeProvenance: {
      id: 'declared_native',
      declarationRequired: false,
      rawRuleProvenanceExposed: false,
    },
    authority: {
      source: 'server_owned_native_intent',
      purposeChangeAllowed: true,
      browserAuthorityAccepted: false,
    },
    compatibilityDataExposed: false,
    aiDataExposed: false,
    routingDataExposed: false,
    learningDataExposed: false,
  }
}

function recentReceiptDiscovery(recentChange = null) {
  return {
    version: 'policy.native_intent_change_recent_receipt_discovery.v1',
    statusId: 'native_intent_change_recent_receipt_discovery_complete',
    mode: 'read_only',
    policyId: 17,
    recentChange,
    scope: {
      actorBound: true,
      policyBound: true,
      browserAuthorityAccepted: false,
      mutationAuthorized: false,
    },
    sideEffects: {
      storedReceiptRead: true,
      providerAccessed: false,
      policyStorageMutated: false,
      routingAffected: false,
      learningAffected: false,
      databaseWritten: false,
    },
    idempotencyKeyExposed: false,
    commandFingerprintExposed: false,
    commandValuesExposed: false,
    receiptHistoryExposed: false,
    receiptIdentifierExposed: false,
    receiptTimestampExposed: false,
    rawPolicyDataExposed: false,
    compatibilityDataExposed: false,
    aiDataExposed: false,
    routingDataExposed: false,
    learningDataExposed: false,
  }
}

describe('usePolicyNativeIntentPurposeChange', () => {
  it('loads server-owned authority, preflights the exact command, applies it, and reloads the new revision', async () => {
    const loadPurposeChangeRequest = vi.fn()
      .mockResolvedValueOnce(purposeRead(3, 'Animation'))
      .mockResolvedValueOnce(purposeRead(4, 'Comedy'))
    const preflightPurposeChangeRequest = vi.fn().mockResolvedValue({
      data: {
        advisory: true,
        commandId: 'update_purpose',
        expectedRevision: 3,
        currentRevision: 3,
      },
    })
    const applyPurposeChangeRequest = vi.fn().mockResolvedValue({
      data: {
        statusId: 'applied',
        change: { applied: true, newIntentVersion: 4 },
      },
    })
    const loadRecentReceiptRequest = vi.fn().mockResolvedValue(recentReceiptDiscovery())
    const purposeChange = usePolicyNativeIntentPurposeChange({
      loadPurposeChangeRequest,
      loadRecentReceiptRequest,
      preflightPurposeChangeRequest,
      applyPurposeChangeRequest,
      createIdempotencyKey: () => '6fe3d170-9390-4ec5-95f7-42ad6f8ec777',
    })

    await expect(purposeChange.load(17)).resolves.toBe(true)
    expect(purposeChange.startEditing()).toBe(true)
    await expect(purposeChange.runPreflight(17)).resolves.toBe(true)
    await expect(purposeChange.apply(17)).resolves.toBe(true)

    expect(preflightPurposeChangeRequest).toHaveBeenCalledWith(17, 3, {
      command_id: 'update_purpose',
      values: expect.any(Array),
    })
    expect(applyPurposeChangeRequest).toHaveBeenCalledWith(
      17,
      3,
      { command_id: 'update_purpose', values: expect.any(Array) },
      { idempotencyKey: '6fe3d170-9390-4ec5-95f7-42ad6f8ec777' },
    )
    expect(purposeChange.currentRevision.value).toBe(4)
    expect(purposeChange.draftRules.value[0].values).toEqual({ require_any: ['Comedy'] })
    expect(loadRecentReceiptRequest).toHaveBeenCalledWith(17)
  })

  describe('when the same policy was changed beside this one', () => {
    const start = async (...reads) => {
      const loadPurposeChangeRequest = vi.fn().mockResolvedValueOnce(purposeRead(3, 'Animation'))
      for (const read of reads) loadPurposeChangeRequest.mockImplementationOnce(async () => read())
      const applyPurposeChangeRequest = vi.fn().mockRejectedValue(new Error('invented outage'))
      const purposeChange = usePolicyNativeIntentPurposeChange({
        loadPurposeChangeRequest,
        loadRecentReceiptRequest: vi.fn().mockResolvedValue(recentReceiptDiscovery()),
        applyPurposeChangeRequest,
        createIdempotencyKey: () => '6fe3d170-9390-4ec5-95f7-42ad6f8ec777',
      })
      await purposeChange.load(17)
      return { purposeChange, applyPurposeChangeRequest }
    }

    it('keeps what is being edited and names the new revision with the next change', async () => {
      const { purposeChange, applyPurposeChangeRequest } = await start(() => purposeRead(4, 'Animation'))
      purposeChange.startEditing()
      purposeChange.draftRules.value[0].values = { require_any: ['Comedy'] }
      await purposeChange.refresh(17)
      await purposeChange.apply(17)
      expect(applyPurposeChangeRequest.mock.calls[0].slice(0, 3)).toMatchObject([17, 4, { values: [{ values: { require_any: ['Comedy'] } }] }])
    })

    it('shows another purpose at once when nothing is being edited', async () => {
      const { purposeChange } = await start(() => purposeRead(5, 'Comedy'))
      await purposeChange.refresh(17)
      expect(purposeChange.currentRevision.value).toBe(5)
      expect(purposeChange.draftRules.value[0].values).toEqual({ require_any: ['Comedy'] })
    })

    it.each([['another purpose', () => purposeRead(5, 'Comedy')], ['nothing', () => { throw new Error('invented outage') }]])(
      'leaves it to the server to refuse the next change when it reads %s while editing', async (_name, read) => {
        const { purposeChange, applyPurposeChangeRequest } = await start(read)
        purposeChange.startEditing()
        await purposeChange.refresh(17)
        await purposeChange.apply(17)
        expect(applyPurposeChangeRequest.mock.calls[0][1]).toBe(3)
      })
  })

  it('reloads the server-owned authority on a stale revision instead of retaining the stale draft', async () => {
    const loadPurposeChangeRequest = vi.fn()
      .mockResolvedValueOnce(purposeRead(3, 'Animation'))
      .mockResolvedValueOnce(purposeRead(4, 'Comedy'))
    const purposeChange = usePolicyNativeIntentPurposeChange({
      loadPurposeChangeRequest,
      loadRecentReceiptRequest: vi.fn().mockResolvedValue(recentReceiptDiscovery()),
      applyPurposeChangeRequest: vi.fn().mockRejectedValue({
        response: { data: { code: 'POLICY_NATIVE_INTENT_CHANGE_STALE_REVISION' } },
      }),
      createIdempotencyKey: () => '6fe3d170-9390-4ec5-95f7-42ad6f8ec777',
    })

    await purposeChange.load(17)
    purposeChange.startEditing()
    await expect(purposeChange.apply(17)).resolves.toBe(false)

    expect(purposeChange.editing.value).toBe(true)
    expect(purposeChange.currentRevision.value).toBe(4)
    expect(purposeChange.draftRules.value[0].values).toEqual({ require_any: ['Comedy'] })
    expect(purposeChange.applyError.value).toContain('revision changed')
  })

  it('reuses the same in-memory key after an ambiguous request failure and clears it after a committed replay', async () => {
    const loadPurposeChangeRequest = vi.fn()
      .mockResolvedValueOnce(purposeRead(3, 'Animation'))
      .mockResolvedValueOnce(purposeRead(4, 'Comedy'))
    const applyPurposeChangeRequest = vi.fn()
      .mockRejectedValueOnce(new Error('network response lost'))
      .mockResolvedValueOnce({
        data: {
          statusId: 'applied',
          change: { applied: true, replayed: true, newIntentVersion: 4 },
        },
      })
    const createIdempotencyKey = vi.fn(() => '6fe3d170-9390-4ec5-95f7-42ad6f8ec777')
    const purposeChange = usePolicyNativeIntentPurposeChange({
      loadPurposeChangeRequest,
      loadRecentReceiptRequest: vi.fn().mockResolvedValue(recentReceiptDiscovery()),
      applyPurposeChangeRequest,
      createIdempotencyKey,
    })

    await purposeChange.load(17)
    purposeChange.startEditing()
    await expect(purposeChange.apply(17)).resolves.toBe(false)
    await expect(purposeChange.apply(17)).resolves.toBe(true)

    expect(createIdempotencyKey).toHaveBeenCalledTimes(1)
    expect(applyPurposeChangeRequest.mock.calls.map(call => call[3])).toEqual([
      { idempotencyKey: '6fe3d170-9390-4ec5-95f7-42ad6f8ec777' },
      { idempotencyKey: '6fe3d170-9390-4ec5-95f7-42ad6f8ec777' },
    ])
    expect(purposeChange.feedback.value).toContain('earlier declared-purpose change was confirmed')
  })

  it('presents only a validated actor- and policy-bound revision fact after a reload', async () => {
    const loadRecentReceiptRequest = vi.fn().mockResolvedValue(recentReceiptDiscovery({
      resultStatusId: 'applied',
      sourceIntentVersion: 3,
      targetIntentVersion: 4,
    }))
    const purposeChange = usePolicyNativeIntentPurposeChange({
      loadPurposeChangeRequest: vi.fn().mockResolvedValue(purposeRead()),
      loadRecentReceiptRequest,
    })

    await expect(purposeChange.load(17)).resolves.toBe(true)

    expect(loadRecentReceiptRequest).toHaveBeenCalledWith(17)
    expect(purposeChange.recentReceiptNotice.value).toContain('revision 4')
    expect(purposeChange.recentReceiptNotice.value).not.toContain('idempotency')
  })

  it('reports the automatic aggregate re-audit follow-up only after an explicit profile-derived declaration', async () => {
    const loadPurposeChangeRequest = vi.fn()
      .mockResolvedValueOnce({
        ...purposeRead(),
        purposeProvenance: {
          id: 'profile_derived',
          declarationRequired: true,
          rawRuleProvenanceExposed: false,
        },
      })
      .mockResolvedValueOnce(purposeRead(4, 'Animation'))
    const purposeChange = usePolicyNativeIntentPurposeChange({
      loadPurposeChangeRequest,
      loadRecentReceiptRequest: vi.fn().mockResolvedValue(recentReceiptDiscovery()),
      applyPurposeChangeRequest: vi.fn().mockResolvedValue({
        data: { statusId: 'applied', change: { applied: true, newIntentVersion: 4 } },
      }),
      createIdempotencyKey: () => '6fe3d170-9390-4ec5-95f7-42ad6f8ec777',
    })

    await purposeChange.load(17)
    expect(purposeChange.purposeProvenance.value).toEqual(expect.objectContaining({
      id: 'profile_derived',
      declarationRequired: true,
    }))
    purposeChange.startEditing()
    await expect(purposeChange.apply(17)).resolves.toBe(true)

    expect(purposeChange.feedback.value).toContain('passive lifecycle re-audit')
  })
})
