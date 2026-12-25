/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { policyDecisionLibraryIdentifier } from '../utils/policyDecisionAuthority.mjs';
import { createFoldInferredPolicyPurpose } from './foldInferredPolicyPurpose.mjs';
import { projectFreshInventoryMetadata } from './freshInventoryPolicyEvidence.mjs';
import { evaluateFreshInventoryPolicyCase } from './freshInventoryPolicyPreparation.mjs';
import { readLibraryObservationTraits } from './libraryProfileObservation.mjs';

const COMPARED_TITLES = 300;
const PROFILE_FIELDS = Object.freeze({ rating_distribution: 'rating', genre_distribution: 'genres', keyword_distribution: 'keywords' });

/**
 * Collects, while the library items are read, what the current scoring needs: the traits its library profiles are
 * made of, and a request for each of a few titles. The titles with the lowest draw are taken, which is a fair
 * sample, and the same one while they stay in the libraries. It holds titles and descriptions, in memory only.
 */
export function createCurrentScoringCollector(drawOf) {
  const items = [];
  let requests = new Map(), highest = 1;
  function keepLowest() {
    requests = new Map([...requests].sort(([, a], [, b]) => a.draw - b.draw).slice(0, COMPARED_TITLES));
    if (requests.size === COMPARED_TITLES) highest = [...requests.values()].at(-1).draw;
  }
  return {
    add(row, { key, libraryId }) {
      const { rating, genres, keywords } = readLibraryObservationTraits(row);
      items.push({ key, libraryId, traits: { rating, genres, keywords } });
      const draw = drawOf(key);
      if (draw > highest || requests.has(key)) return;
      const metadata = projectFreshInventoryMetadata({ ...row, evaluation_metadata: row.metadata });
      if (metadata) requests.set(key, { draw, request: { ...metadata, overview: row.overview } });
      if (requests.size > COMPARED_TITLES * 2) keepLowest();
    },
    finish() {
      keepLowest();
      return { items, requests: new Map([...requests].map(([key, { request }]) => [key, request])) };
    },
  };
}

/** The same numbers in the same order as a stored library profile. */
function describeDistribution(items, field) {
  const counts = new Map();
  for (const { traits } of items) for (const value of traits[field]) counts.set(value, (counts.get(value) ?? 0) + 1);
  return Object.fromEntries([...counts].sort(([a, inA], [b, inB]) => inB - inA || (a < b ? -1 : 1))
    .map(([value, count]) => [value, Math.round(count * 1000 / items.length) / 10]));
}

/**
 * Which library the current scoring puts first for a title, by its real rules and formulas, with library profiles
 * and derived rules that were made without the title's fold.
 *
 * It gets no similar titles, learned patterns or earlier placements: those are stored for the libraries as they are,
 * with the title in them, so they would give the answer away. Compare it only with a contents score that got no
 * similar titles either.
 */
export function createCurrentScoring({ policies, items, libraryIds, mediaType, folds }) {
  const purposes = createFoldInferredPolicyPurpose(policies);
  const libraries = libraryIds.map(id => ({ id, name: `Library ${id}`, media_type: mediaType }));
  let learned = { fold: null, profiles: null };

  function learnWithout(fold) {
    if (learned.fold === fold) return learned.profiles;
    const others = new Map(libraryIds.map(id => [id, []]));
    for (const item of items) if (folds.get(item.key) !== fold) others.get(item.libraryId).push(item);
    const profiles = new Map([...others].map(([id, held]) => [id, { profile: { media_type: mediaType, item_count: held.length,
      ...Object.fromEntries(Object.entries(PROFILE_FIELDS).map(([name, field]) => [name, describeDistribution(held, field)])) } }]));
    learned = { fold, profiles };
    return profiles;
  }

  /** @returns {Promise<number | null>} null when no library qualifies */
  return async function findLeader(request, fold) {
    const profiles = learnWithout(fold);
    const { common } = await evaluateFreshInventoryPolicyCase({ mediaType }, { policies: purposes.forProfiles(profiles), libraries }, {
      forCase: () => ({ metadata: request, profiles, retrieve: async () => ({ statusId: 'unavailable', candidates: [] }) }) });
    const leader = policyDecisionLibraryIdentifier(common.policyResult.ranked?.[0]);
    return leader === null ? null : Number(leader);
  };
}
