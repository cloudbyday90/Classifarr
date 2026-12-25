/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */

import { describe, expect, it } from 'vitest'
import {
  listAcceptedSignalGenres,
  listPolicyDraftGenres,
  listStoredIntentGenres,
} from '@/utils/policyGenreNames'
import { buildPolicyIntentDraft } from '@/utils/policyIntentDraftBridge'

const genreRule = values => ({ signal_type: 'genres', values })

describe('policy genre names', () => {
  it('reads the rules a preset policy inherits together with its unsaved changes', () => {
    const selectedPresets = [{ id: 4, name: 'Evenings', customSignals: { genres: { exclude: ['Krimi'] } } }]
    const intentDraft = buildPolicyIntentDraft(selectedPresets)
    intentDraft.presets[0].buckets.exclusions[0].values.exclude = ['Terror']

    expect(listPolicyDraftGenres({
      selectedPresets,
      intentDraft,
      allPresets: [{
        id: 4,
        signals: { genres: { require_any: ['Drama', ' Comédie '], prefer: ['Drama'] }, keywords: { prefer: ['heist'] } },
      }],
    }).toSorted()).toEqual(['Comédie', 'Drama', 'Terror'])
  })

  it('reads purpose, limits, hints and avoid rules of a stored intent', () => {
    const policy = {
      policy_intent_contract: {
        purpose: [genreRule({ require_any: ['Drama'] })],
        hard_limits: [genreRule({ exclude: ['Horror'] })],
        helpful_hints: [genreRule({ prefer: ['Mystery'] })],
        avoid: [genreRule({ exclude: ['Kids'] })],
      },
    }

    expect(listStoredIntentGenres(policy)).toEqual(['Drama', 'Horror', 'Mystery', 'Kids'])
    expect(listStoredIntentGenres(policy, { values: [genreRule({ require_any: ['Comedy'] })] }))
      .toEqual(['Comedy', 'Horror', 'Mystery', 'Kids'])
  })

  it('reads the genres accepted for a new policy', () => {
    expect(listAcceptedSignalGenres([
      { signalType: 'genres', value: 'Drama' },
      { signalType: 'keywords', value: 'heist' },
    ])).toEqual(['Drama'])
  })

  it('tolerates missing and malformed input', () => {
    expect(listPolicyDraftGenres({})).toEqual([])
    expect(listStoredIntentGenres({ policy_intent_contract: { purpose: [null, genreRule(null), genreRule({ require_any: [7, ''] })] } }))
      .toEqual([])
    expect(listStoredIntentGenres(undefined)).toEqual([])
    expect(listAcceptedSignalGenres(null)).toEqual([])
  })
})
