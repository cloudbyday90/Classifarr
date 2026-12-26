/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
let progress = null;

/**
 * How many descriptions have been prepared for finding similar titles. The refresh counts them again within minutes
 * after a start, so this is kept in memory only.
 *
 * @param {{ eligibleDescriptions: number, remainingDescriptions: number } | null} counts null when there is nothing to prepare
 */
export function reportInventoryDescriptionProgress(counts) {
  progress = counts && Object.freeze({ prepared: counts.eligibleDescriptions - counts.remainingDescriptions,
    total: counts.eligibleDescriptions, countedAt: new Date().toISOString() });
}

/** @returns {{ prepared: number, total: number, countedAt: string } | null} null until the first count after a start */
export function readInventoryDescriptionProgress() { return progress; }