/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/**
 * Metadata of a title whose age rating could not be looked up. It says NR, like that of a title without a rating,
 * and stays exactly as it is. Whoever needs to tell the two apart can ask here while the metadata is in memory.
 */
const failedLookups = new WeakSet();

export function noteFailedRatingLookup(metadata) {
  failedLookups.add(metadata);
  return metadata;
}

export const hasFailedRatingLookup = metadata => failedLookups.has(metadata);
