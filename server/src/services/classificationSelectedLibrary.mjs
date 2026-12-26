/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { parseCanonicalDatabaseInt32Id } from './databaseIntegerValues.mjs';

/** The fixed pending reasons of a chosen library that could not be confirmed. Nothing else marks such a question. */
export const SELECTED_LIBRARY_PENDING_REASONS = Object.freeze({
  INVALID: 'Selected library is invalid. Retry Classification to refresh the destination.',
  NOT_VERIFIED: 'The selected library could not be verified. Retry Classification to refresh the destination.',
});

export function readSelectedClassificationLibraryId(library) {
  if (!library || typeof library !== 'object' || Array.isArray(library)) return null;
  return parseCanonicalDatabaseInt32Id(library.id ?? library.library_id);
}

export function holdInvalidSelectedClassificationLibrary(result) {
  if (result.library == null || readSelectedClassificationLibraryId(result.library) !== null) return result;

  return holdSelectedClassificationLibraryForReview(result, SELECTED_LIBRARY_PENDING_REASONS.INVALID);
}

export function holdSelectedClassificationLibraryForReview(result, pendingReason) {
  return {
    ...result,
    library: null,
    needs_clarification: true,
    pending_reason: result.pending_reason || pendingReason,
  };
}
