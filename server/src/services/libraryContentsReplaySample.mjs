/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createHash } from 'node:crypto';
import { groupSameTitles } from './libraryContentsInventory.mjs';
import { GENRE_SOURCES } from './libraryContentsProjection.mjs';

export const REPLAY_FOLDS = 5;
/**
 * Every tested title is compared with every other title, so testing all of them takes time that grows with the
 * square. This many comparisons take about ten minutes; up to 22,000 titles all are tested.
 */
const MAXIMUM_COMPARISONS = 500_000_000;

/** Evenly spread over 0 to 1, and always the same for one name and purpose. */
const drawNumber = (purpose, name) => createHash('sha256').update(`${purpose}:${name}`).digest().readUInt32BE(0) / 2 ** 32;

/** A title's place in the draw: every sample takes the titles with the lowest numbers. */
export const drawTitle = key => drawNumber('sample', key);

/** Copies that share a key are one title. Copies under other IDs stay titles of their own, but share a fold. */
export function collectReplayTitles(entries) {
  const groups = groupSameTitles(entries);
  const titles = new Map();
  for (const { key, libraryId, contents, descriptionHash } of entries) {
    const title = titles.get(key) ?? { key, group: groups.get(key), libraryIds: [], copies: [], hashes: [] };
    if (!title.libraryIds.includes(libraryId)) title.libraryIds.push(libraryId);
    if (descriptionHash && !title.hashes.includes(descriptionHash)) title.hashes.push(descriptionHash);
    title.copies.push(contents);
    titles.set(key, title);
  }
  return [...titles.values()].map(({ copies, ...title }) => ({ ...title,
    draw: drawTitle(title.key), fold: Math.floor(drawNumber('fold', title.group) * REPLAY_FOLDS),
    // A request brings one set of fields, read from TMDB. The copy that TMDB described is the closest to it.
    contents: copies.find(({ genresFrom }) => genresFrom === GENRE_SOURCES.CATALOGUE) ?? copies[0] }));
}

function titlesPerLibrary(titles) {
  const sizes = new Map();
  for (const { libraryIds } of titles) for (const id of libraryIds) sizes.set(id, (sizes.get(id) ?? 0) + 1);
  return sizes;
}

/** The largest common share that keeps the test within its maximum, after every library got its guaranteed titles. */
function findCommonShare(sizes, titleCount, guaranteed, maximum) {
  if (titleCount <= maximum) return 1;
  const tested = share => [...sizes.values()].reduce((sum, size) => sum + Math.max(Math.min(size, guaranteed), share * size), 0);
  let low = 0, high = 1;
  for (let step = 0; step < 30; step++) {
    const middle = (low + high) / 2;
    if (tested(middle) <= maximum) low = middle;
    else high = middle;
  }
  return low;
}

/**
 * Which titles are tested. All of them when there are few enough. Otherwise the same share of every library, plus
 * more of each small library until it has its guaranteed number or is covered completely.
 *
 * `common` marks the titles of the equal share. Anything that adds up titles of different libraries may count only
 * those: a small library tested in full beside a large one tested in part would hide most of the titles that the
 * large one wrongly sends to it. What is measured inside one library may use all its tested titles.
 *
 * The draw depends on the title only, so the same titles are tested again after a library changes.
 */
export function chooseTestedTitles(titles, { maximum = Math.floor(MAXIMUM_COMPARISONS / Math.max(1, titles.length)) } = {}) {
  const sizes = titlesPerLibrary(titles);
  const guaranteed = Math.floor(maximum / 2 / Math.max(1, sizes.size));
  const share = findCommonShare(sizes, titles.length, guaranteed, maximum);
  const drawn = new Map();
  const tested = [];
  for (const title of [...titles].sort((a, b) => a.draw - b.draw || (a.key < b.key ? -1 : 1))) {
    const common = title.draw < share;
    if (!common && title.libraryIds.every(id => (drawn.get(id) ?? 0) >= guaranteed)) continue;
    for (const id of title.libraryIds) drawn.set(id, (drawn.get(id) ?? 0) + 1);
    tested.push({ ...title, common });
  }
  return { sizes, share, tested };
}
