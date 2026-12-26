/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { hasFailedRatingLookup } from '../utils/ratingLookupFailures.mjs';
import { inventoryDescriptionQueryAliases, inventorySourceDescriptionKey } from './inventorySourceDescriptionIdentity.mjs';
import { EXCLUDED_LIBRARY_REASON_IDS } from './libraryContentsCandidates.mjs';
import { readLibraryContentsInventory, readLibraryContentsView } from './libraryContentsInventory.mjs';
import { projectRequestContents } from './libraryContentsProjection.mjs';
import { learnForRequestsInThread } from './libraryContentsRequestThreadClient.mjs';
import { CONTENTS_RESULT_STATUS_IDS, scoreLibraryContents } from './libraryContentsScore.mjs';
import { createSimilarTitlesFinder } from './libraryContentsSimilarTitles.mjs';
import { findWeaknesses } from './libraryContentsStrength.mjs';
import { createLiveInventoryModelCache, estimateInventoryProfileWeight } from './liveInventoryModelCache.mjs';
import { isCloseShare } from './placementQuestionReason.mjs';

/** Why a request gets no score, however often it is tried. */
export const UNSCORABLE_REASON_IDS = Object.freeze({
  REQUEST_UNREADABLE: 'request_unreadable',
  /** A library that could have received the title is gone or switched off. Without it, it would be another comparison. */
  LIBRARIES_CHANGED: 'libraries_changed',
});

/** The fields of a request that a source could not be asked for. The metadata itself does not say so. */
export const readFailedLookups = metadata => (hasFailedRatingLookup(metadata) ? ['rating'] : []);

function nameTitle({ classificationId, mediaType, tmdbId, metadata }) {
  return { identity: inventoryDescriptionQueryAliases(metadata),
    // Without a TMDB ID the title can still be recognised by its other IDs.
    key: tmdbId ? inventorySourceDescriptionKey({ media_type: mediaType, tmdb_id: tmdbId }) : `request:${classificationId}` };
}

/** A rating that TMDB could not be asked for looks like a title without one, so the request says which it was. */
function projectContents({ metadata, failed }, ratingCountry) {
  const contents = projectRequestContents(metadata, { ratingCountry });
  return { ...contents, failed: [...contents.failed, ...failed.filter(field => (contents[field] ?? null) === null)] };
}

/**
 * A request in the form in which it is compared. Throws when its data cannot be read.
 *
 * @param {{ classificationId?: string, mediaType: string, tmdbId: number | null, metadata: object, failed: string[] }} request
 */
export const projectRequest = (request, ratingCountry) => ({ ...request, title: nameTitle(request), contents: projectContents(request, ratingCountry) });

/**
 * Where the libraries would stand that were left out because the title gives no value for one of their limits. They are
 * compared in a second scoring, so that the ranking of the request stays what it is.
 *
 * @returns {{ libraryId: number, share: number, standing: 'leads' | 'close' | 'behind' }[]}
 */
function placeUnreadableLibraries(input, { ranking: [leader] }, unreadableIds) {
  if (unreadableIds.length === 0) return [];
  const { status, ranking } = scoreLibraryContents({ ...input,
    candidates: [...input.candidates, ...unreadableIds.map(libraryId => ({ libraryId, declared: null }))] });
  const shares = new Map(ranking.map(({ libraryId, score }) => [libraryId, score]));
  const leading = shares.get(leader.libraryId);
  return unreadableIds.map((libraryId) => {
    const share = shares.get(libraryId);
    // Without a leader there is nothing to be close to.
    if (status !== CONTENTS_RESULT_STATUS_IDS.SCORED || !isCloseShare(leading, share)) return { libraryId, share, standing: 'behind' };
    return { libraryId, share, standing: share > leading ? 'leads' : 'close' };
  });
}

/**
 * Compares one request with what the libraries hold. A decision and the scoring in the background both use this, so
 * the same request and the same contents get the same result, in the form in which it is saved.
 *
 * @param {object} request from projectRequest, with `candidates` and `excluded` from readContentsCandidates
 * @param {{ libraryIds: number[], profiles: object, sameTitleKeys: string[], findSimilarTitles: Function }} learned
 *   `profiles` from learnLibraryContents without the title itself, whose entries are `sameTitleKeys`
 */
export async function scoreProjectedRequest({ metadata, contents, candidates, excluded = [] }, { libraryIds, profiles, sameTitleKeys, findSimilarTitles }) {
  const { items, ...similarTitles } = await findSimilarTitles({ overview: metadata.overview, sameTitleKeys });
  const input = { contents, profiles, similarTitles: { status: similarTitles.status, items }, candidates };
  const result = scoreLibraryContents(input);
  // One that was removed or switched off since could not receive the title any more, and is left out here.
  const unreadableIds = excluded.filter(({ libraryId, reason }) => reason === EXCLUDED_LIBRARY_REASON_IDS.HARD_LIMIT_UNKNOWN &&
    libraryIds.includes(libraryId)).map(({ libraryId }) => libraryId);
  return { ...result, weaknesses: findWeaknesses(result), similarTitles, unreadable: placeUnreadableLibraries(input, result, unreadableIds) };
}

/**
 * Scores saved requests of one media type against what the libraries hold now, each without the title itself, so
 * it makes no difference whether the title has been added to a library since the decision.
 *
 * @param {{ withTransaction: Function }} database
 */
export function createContentsRequestScorer(database, { readInventory = readLibraryContentsInventory,
  learn = learnForRequestsInThread, createFinder = createSimilarTitlesFinder,
  // One result per media type is current; the revision in the key covers everything that it was learned from.
  modelCache = createLiveInventoryModelCache({ maxEntries: 2, maxWeight: 32 * 1024 * 1024, ttlMs: 6 * 60 * 60 * 1000 }) } = {}) {
  /**
   * @param {{ mediaType: string, embeddingConfig: object | null, signal: AbortSignal, requests: { classificationId: string,
   *   mediaType: string, tmdbId: number | null, metadata: object, candidates: object[], excluded?: object[], failed: string[] }[] }} input
   * @returns {AsyncGenerator<{ classificationId: string, inventoryRevision: string, result: object } |
   *   { classificationId: string, reasonCode: string } | { classificationId: string, error: Error }>} an error can be tried again
   */
  return async function* scoreRequests({ mediaType, requests, embeddingConfig, signal }) {
    const readDatabase = callback => database.withTransaction(callback, { signal, readOnly: true, isolationLevel: 'repeatable_read' });
    const inventory = await readLibraryContentsView(database, client => readInventory(client, { mediaType, signal }));
    const { revision, ratingCountry, libraryIds, entries } = inventory;
    const readable = [];
    for (const request of requests) {
      const { classificationId, candidates } = request;
      if (candidates.some(({ libraryId }) => !libraryIds.includes(libraryId))) {
        yield { classificationId, reasonCode: UNSCORABLE_REASON_IDS.LIBRARIES_CHANGED };
        continue;
      }
      try { readable.push(projectRequest(request, ratingCountry)); } catch {
        // The same data would fail again, and must not keep the other requests from being scored.
        yield { classificationId, reasonCode: UNSCORABLE_REASON_IDS.REQUEST_UNREADABLE };
      }
    }
    if (readable.length === 0) return;

    const cached = modelCache.get(revision);
    const learned = await learn({ mediaType, libraryIds, entries, titles: readable.map(({ title }) => title), sharedKnown: Boolean(cached) }, { signal });
    if (learned.shared?.model) modelCache.set(revision, learned.shared, estimateInventoryProfileWeight(learned.shared.model));
    const findSimilarTitles = createFinder({ inventory, embeddingConfig, readDatabase, signal });

    for (const [index, request] of readable.entries()) {
      signal.throwIfAborted();
      const { classificationId } = request;
      const { sameTitleKeys, own } = learned.titles[index];
      let scored;
      try {
        const result = await scoreProjectedRequest(request, { libraryIds, profiles: own ?? cached ?? learned.shared, sameTitleKeys, findSimilarTitles });
        scored = { classificationId, inventoryRevision: revision, result };
      } catch (error) {
        signal.throwIfAborted();
        scored = { classificationId, error };
      }
      yield scored;
    }
  };
}
