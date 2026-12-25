/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { groupSameTitles } from './libraryContentsInventory.mjs';
import { learnLibraryContents } from './libraryContentsProfiles.mjs';

/**
 * What the libraries hold, for each request without the requested title itself. A title that no library holds, as
 * most requests, shares one result with the others.
 *
 * @param {object} input
 * @param {object[]} input.entries from readLibraryContentsInventory
 * @param {{ key: string, identity: object }[]} input.titles the requested titles, named as the entries are
 * @param {boolean} input.sharedKnown the caller still has the shared result for these entries
 * @returns {{ shared: object | null, titles: { sameTitleKeys: string[], own: object | null }[] }}
 *   in the order of the requests. `sameTitleKeys` are the entries that are the title itself; `own` is set when there are any
 */
export function learnForRequests({ mediaType, libraryIds, entries, titles, sharedKnown }) {
  const groups = groupSameTitles([...entries, ...titles]);
  const keysByGroup = new Map();
  for (const { key } of entries) {
    const group = groups.get(key);
    keysByGroup.set(group, (keysByGroup.get(group) ?? new Set()).add(key));
  }
  const learned = titles.map(({ key }) => {
    const same = keysByGroup.get(groups.get(key)) ?? new Set();
    return { sameTitleKeys: [...same], own: same.size === 0 ? null
      : learnLibraryContents({ entries: entries.filter(entry => !same.has(entry.key)), libraryIds, mediaType }) };
  });
  const sharedNeeded = !sharedKnown && learned.some(({ own }) => !own);
  return { shared: sharedNeeded ? learnLibraryContents({ entries, libraryIds, mediaType }) : null, titles: learned };
}
