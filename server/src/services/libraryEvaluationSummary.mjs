/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { projectRepresentativeShadowSummary } from './inventoryRepresentativeShadowSummary.mjs';

/** Public, read-only projection of the background library-profile comparison. */
export function readLibraryEvaluationSummary(readRepresentativeShadow) {
  const unavailable = { version: 'library_evaluation_summary_v2', status: 'unavailable', routingAffected: false };
  try {
    const representative = projectRepresentativeShadowSummary(readRepresentativeShadow());
    return representative ? { ...unavailable, status: 'available', representative } : unavailable;
  } catch {
    return unavailable;
  }
}
