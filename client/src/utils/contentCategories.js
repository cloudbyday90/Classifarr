/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { parseClassificationMetadata } from './ragLoopUi'

const LABELS = Object.freeze({
  standup: 'Stand-up',
  concert: 'Concert',
  kdrama: 'Korean drama',
  anime: 'Anime',
  adultAnimation: 'Adult animation',
  halloween: 'Halloween',
  holiday: 'Holiday (Christmas and Hanukkah)',
  realityTV: 'Reality TV',
  documentary: 'Documentary',
})

/** The data a check can use, by the name the API gives it. */
export const CONTENT_CATEGORY_EVIDENCE = Object.freeze({
  genre_ids: 'TMDB genres',
  keywords: 'TMDB keywords',
  original_language: 'Original language',
  certificate_band: 'Known age rating',
})

export const contentCategoryLabel = type => LABELS[type] || String(type)

/**
 * What a request saved about its content categories, or null when it saved nothing that can be read.
 * A failed check and "nothing found" are different states.
 */
export function readContentCategories(metadata) {
  const analysis = parseClassificationMetadata(metadata)?.contentAnalysis
  if (analysis?.status === 'error') return { state: 'failed', categories: [], missing: [] }
  if (!['detected', 'none'].includes(analysis?.status) || !Array.isArray(analysis.detections)) return null
  const available = analysis.evidenceAvailable
  return {
    state: analysis.detections.length > 0 ? 'detected' : 'none',
    categories: analysis.detections.map(({ type, strength }) => ({
      type,
      label: contentCategoryLabel(type) + (strength === 'strong' ? '' : ', weaker evidence'),
    })),
    missing: available
      ? Object.keys(CONTENT_CATEGORY_EVIDENCE).filter(key => !available[key]).map(key => CONTENT_CATEGORY_EVIDENCE[key])
      : [],
  }
}

/** One line for a request that waits for a decision; null when there is nothing worth a line. */
export function contentCategoryLine(metadata) {
  const found = readContentCategories(metadata)
  if (found?.state === 'failed') return 'Content categories could not be checked for this request.'
  if (found?.state === 'detected') return `Detected categories: ${found.categories.map(({ label }) => label).join('; ')}`
  return null
}