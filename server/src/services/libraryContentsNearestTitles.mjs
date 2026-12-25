/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { SIMILAR_TITLES_STATUS_IDS } from './libraryContentsScore.mjs';

const NEAREST_TITLES = 5;
/** Several titles can share a description, and one title can have several. This leaves room to find five different ones. */
const RANKED_DESCRIPTIONS = 25;

/** Four sums at once: a processor can work on them side by side, which one running sum prevents. */
function compareDescriptions(left, right) {
  let first = 0, second = 0, third = 0, fourth = 0, index = 0;
  for (const end = left.length - 3; index < end; index += 4) {
    first += left[index] * right[index];
    second += left[index + 1] * right[index + 1];
    third += left[index + 2] * right[index + 2];
    fourth += left[index + 3] * right[index + 3];
  }
  for (; index < left.length; index++) first += left[index] * right[index];
  return first + second + third + fourth;
}

/**
 * Finds the nearest titles by description among all titles of the media type, without the title itself, its copies
 * under other IDs and identical descriptions. createSimilarTitlesFinder does the same for one live request with a
 * database query, which would take hours for a whole library. Both must rank alike.
 *
 * @param {object[]} titles from collectReplayTitles
 * @param {object} descriptions
 * @param {string} descriptions.status how the comparison of a live request would end on this installation
 * @param {string[]} descriptions.hashes sorted, one per row of `vectors`
 * @param {Float32Array} descriptions.vectors rows of `dimensions` numbers, each row of length 1
 * @returns {(title: object) => { status: string, items?: { libraryIds: number[], similarity: number }[] }}
 */
export function createNearestTitlesFinder(titles, { status, hashes, vectors, dimensions }) {
  const rows = new Map(hashes.map((hash, row) => [hash, row]));
  const views = hashes.map((_, row) => vectors.subarray(row * dimensions, (row + 1) * dimensions));
  const owners = hashes.map(() => []);
  const copies = new Map();
  for (const title of [...titles].sort((a, b) => (a.key < b.key ? -1 : 1))) {
    for (const hash of title.hashes) if (rows.has(hash)) owners[rows.get(hash)].push(title);
    copies.set(title.group, [...copies.get(title.group) ?? [], title]);
  }

  function rank(query, heldOut) {
    const ranked = [];
    for (let row = 0; row < views.length; row++) {
      if (heldOut.has(row)) continue;
      const similarity = compareDescriptions(views[row], query);
      if (ranked.length === RANKED_DESCRIPTIONS) {
        if (similarity <= ranked[RANKED_DESCRIPTIONS - 1].similarity) continue;
        ranked.pop();
      }
      ranked.splice(ranked.findLastIndex(entry => entry.similarity >= similarity) + 1, 0, { row, similarity });
    }
    return ranked;
  }

  return function findNearestTitles(title) {
    if (title.hashes.length === 0) return { status: SIMILAR_TITLES_STATUS_IDS.MISSING };
    if (status !== SIMILAR_TITLES_STATUS_IDS.AVAILABLE || hashes.length === 0) return { status, items: [] };
    const own = title.hashes.find(hash => rows.has(hash));
    // For a live request the description would be prepared on the spot. Here this title has none to compare yet.
    if (!own) return { status: SIMILAR_TITLES_STATUS_IDS.MISSING };
    const heldOut = new Set(copies.get(title.group).flatMap(copy => copy.hashes).map(hash => rows.get(hash)));
    const items = new Map();
    for (const { row, similarity } of rank(views[rows.get(own)], heldOut)) {
      for (const owner of owners[row]) {
        if (items.size < NEAREST_TITLES && !items.has(owner.key)) {
          items.set(owner.key, { libraryIds: owner.libraryIds, similarity: Math.max(-1, Math.min(1, similarity)) });
        }
      }
      if (items.size === NEAREST_TITLES) break;
    }
    return { status, items: [...items.values()] };
  };
}
