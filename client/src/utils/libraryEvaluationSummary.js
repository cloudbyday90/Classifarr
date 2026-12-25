/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { normalizeRepresentativeShadowSummary } from './representativeShadowSummary'

const FIELDS = ['version', 'status', 'routingAffected', 'representative']

/** Returns the background comparison to show, or null when there is nothing trustworthy to show. */
export function normalizeLibraryEvaluationSummary(value) {
  if (!value || value.version !== 'library_evaluation_summary_v2' || value.status !== 'available' || value.routingAffected !== false) return null
  if (Object.keys(value).some(key => !FIELDS.includes(key))) return null
  return normalizeRepresentativeShadowSummary(value.representative)
}
