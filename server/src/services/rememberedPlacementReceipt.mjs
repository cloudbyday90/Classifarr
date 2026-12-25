/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/** Results that repeat a destination an operator already chose for this exact title. */
export const REMEMBERED_PLACEMENT_METHODS = Object.freeze(['exact_match', 'manual_correction']);
/** Results that record where a title already is. There is nothing to send. */
export const ALREADY_PLACED_METHODS = Object.freeze(['existing_media', 'source_library']);

const rememberedMethods = new Set(REMEMBERED_PLACEMENT_METHODS);
const alreadyPlacedMethods = new Set(ALREADY_PLACED_METHODS);
const receiptKey = Symbol('rememberedPlacementReceipt');
const receipts = new WeakMap();
const identity = metadata => {
  const tmdbId = Number(metadata?.tmdb_id);
  return Number.isSafeInteger(tmdbId) && tmdbId > 0 && metadata?.media_type
    ? `${metadata.media_type}:${tmdbId}` : null;
};
const libraryId = result => result?.library?.id ?? result?.library?.library_id ?? null;

export function isRememberedPlacementMethod(method) {
  return rememberedMethods.has(method);
}

export function isAlreadyPlacedMethod(method) {
  return alreadyPlacedMethods.has(method);
}

/**
 * @internal Only the authoritative-signal lookup issues these, after it has read the
 * operator's saved decision and found its library among the active ones. The receipt
 * lives in this process only, so a method label, a saved row or a request body can
 * never stand in for it.
 */
export function issueRememberedPlacementReceipt(result, metadata) {
  const title = identity(metadata);
  if (!isRememberedPlacementMethod(result?.method) || libraryId(result) === null || title === null) return result;
  const token = Object.freeze({});
  receipts.set(token, { title, method: result.method, libraryId: libraryId(result), confidence: result.confidence });
  return { ...result, [receiptKey]: token };
}

export function hasRememberedPlacementReceipt(result, { metadata } = {}) {
  const receipt = receipts.get(result?.[receiptKey]);
  return Boolean(receipt) &&
    receipt.method === result.method &&
    receipt.libraryId === libraryId(result) &&
    receipt.confidence === result.confidence &&
    (metadata === undefined || identity(metadata) === receipt.title);
}
