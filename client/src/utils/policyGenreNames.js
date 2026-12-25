/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */

import { applyPolicyIntentDraftToSelectedPresets } from './policyIntentDraftBridge'
import { buildPolicyIntentView } from './policyIntentModel'

const MAX_GENRES = 100

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function genreValues(entry) {
  if (entry?.signal_type !== 'genres' || !entry.values || typeof entry.values !== 'object') return []
  return Object.values(entry.values).filter(Array.isArray).flat()
}

function uniqueGenres(values) {
  const genres = values
    .filter(value => typeof value === 'string')
    .map(value => value.trim())
    .filter(Boolean)
  return [...new Set(genres)].slice(0, MAX_GENRES)
}

/** Genre names in a preset policy as it would be saved: the presets' own rules plus the draft's changes. */
export function listPolicyDraftGenres({ selectedPresets, intentDraft, allPresets }) {
  const view = buildPolicyIntentView(
    applyPolicyIntentDraftToSelectedPresets(asArray(selectedPresets), intentDraft),
    asArray(allPresets),
  )
  return uniqueGenres(Object.values(view).flatMap(asArray).flatMap(genreValues))
}

/** Genre names in a stored policy intent. A newer purpose read replaces the stored purpose. */
export function listStoredIntentGenres(policy, purposeChangeCommand = null) {
  const contract = policy?.policy_intent_contract || {}
  const purpose = Array.isArray(purposeChangeCommand?.values) ? purposeChangeCommand.values : contract.purpose
  return uniqueGenres([purpose, contract.hard_limits, contract.helpful_hints, contract.avoid]
    .flatMap(asArray)
    .flatMap(genreValues))
}

/** Genre names chosen so far for a new policy. */
export function listAcceptedSignalGenres(acceptedSignals) {
  return uniqueGenres(asArray(acceptedSignals)
    .filter(signal => signal?.signalType === 'genres')
    .map(signal => signal.value))
}
