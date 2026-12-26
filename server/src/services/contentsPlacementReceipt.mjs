/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { CONTENTS_PLACEMENT_REASONS, isContentsPlacementMethod } from './contentsPlacementIds.mjs';
import { EXCLUDED_LIBRARY_REASON_IDS, readContentsCandidates } from './libraryContentsCandidates.mjs';

const receiptKey = Symbol('contentsPlacementReceipt');
const receipts = new WeakMap();
const libraryIdOf = result => result?.library?.id ?? result?.library?.library_id ?? null;

/**
 * @internal Only the combination of both scorings issues these, right after it chose the library. The receipt lives in
 * this process only, so a method name in a saved row or in a request body can never stand in for it.
 *
 * @param {object} result the finished result
 * @param {object} metadata the title that was decided about; the receipt is good for this object only
 * @param {{ farBehindLibraryIds?: number[] }} [found] libraries that were left out for a limit that could not be read,
 *   and that hold too little like this title to matter
 */
export function issueContentsPlacementReceipt(result, metadata, { farBehindLibraryIds = [] } = {}) {
  if (!isContentsPlacementMethod(result?.method) || libraryIdOf(result) === null || !metadata) return result;
  const token = Object.freeze({});
  receipts.set(token, { metadata, method: result.method, libraryId: libraryIdOf(result), confidence: result.confidence,
    farBehindLibraryIds: Object.freeze([...farBehindLibraryIds]) });
  return { ...result, [receiptKey]: token };
}

/** The proof that this very decision chose the library, or null. Without `metadata` the title itself is not compared. */
export function readContentsPlacementReceipt(result, { metadata } = {}) {
  const receipt = receipts.get(result?.[receiptKey]);
  const isValid = receipt && receipt.method === result.method && receipt.libraryId === libraryIdOf(result) &&
    receipt.confidence === result.confidence && (metadata === undefined || receipt.metadata === metadata);
  return isValid ? { reason: CONTENTS_PLACEMENT_REASONS[receipt.method], farBehindLibraryIds: receipt.farBehindLibraryIds } : null;
}

/**
 * The libraries that may be the right one although they were left out, because one of their limits could not be checked
 * for the title. A title with any of them is asked. Only a placement from contents knows that such a library is far
 * behind, so for every other placement all of them count.
 */
export function listUnreadableLimits(result, metadata) {
  const { excluded = [] } = readContentsCandidates(result, metadata);
  const farBehind = readContentsPlacementReceipt(result, { metadata })?.farBehindLibraryIds ?? [];
  return excluded.filter(({ libraryId, reason }) => reason === EXCLUDED_LIBRARY_REASON_IDS.HARD_LIMIT_UNKNOWN && !farBehind.includes(libraryId))
    .map(({ libraryId }) => libraryId);
}
