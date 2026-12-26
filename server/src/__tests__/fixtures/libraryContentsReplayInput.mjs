/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createHash } from 'node:crypto';
import { validateDescriptionRepresentation } from '../../services/inventoryDescriptionVectorCache.mjs';
import { projectLibraryContents } from '../../services/libraryContentsProjection.mjs';
import { toLibraryRow } from './generatedInstallations.mjs';
import { MODEL } from './libraryContentsDatabase.mjs';

const hashOf = description => createHash('sha256').update(JSON.stringify(description)).digest('hex');

/** What the self-check reads from the database, for one media type of a generated installation. */
export function toReplayInput({ titles }, mediaType = titles[0].mediaType, { onItem } = {}) {
  const group = titles.filter(title => title.mediaType === mediaType);
  const vectors = new Map(group.filter(({ description }) => description).map(({ description }) => [hashOf(description), description]));
  const hashes = [...vectors.keys()].sort();
  const entries = group.flatMap(title => title.libraryIds.map((libraryId) => {
    const row = toLibraryRow(title, libraryId);
    const entry = { key: title.key, libraryId, contents: projectLibraryContents(row, { ratingCountry: 'US' }),
      descriptionHash: title.description && hashOf(title.description), identity: { imdbId: null, tvdbId: null, sourceKey: null } };
    onItem?.({ ...row, title: `Title ${title.tmdbId}`, overview: 'A story.' }, entry);
    return entry;
  }));
  return {
    mediaType, libraryIds: [...new Set(group.flatMap(({ libraryIds }) => libraryIds))].sort((a, b) => a - b), entries,
    descriptions: { status: 'available', hashes, dimensions: hashes.length > 0 ? vectors.get(hashes[0]).length : 0,
      vectors: Float32Array.from(hashes.flatMap(hash => vectors.get(hash))),
      representation: hashes.length > 0 ? validateDescriptionRepresentation({ ...MODEL, dimensions: vectors.get(hashes[0]).length }) : null },
  };
}

/** Runs a replay to its end. */
export async function finishReplay(replay) {
  for (;;) {
    const { done, value } = await replay.next();
    if (done) return value;
  }
}
