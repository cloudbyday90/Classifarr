/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { fuseInventoryCandidateRanks } from './inventoryCandidateRankFusion.mjs';
import { meanInventoryProfileFields, scoreInventoryProfileFields } from './inventoryProfileScoring.mjs';
import { createEvidenceBudgetError, INVENTORY_PROFILE_FEATURE_BUDGET, INVENTORY_PROFILE_SIZE_BUDGET } from './evaluationEvidenceBudget.mjs';
import { finishAtOnce } from '../utils/pausingWork.mjs';

export const INVENTORY_LEARNED_PROFILE_VERSION = 'contrastive_profile_v1';
/** The supported size of everything that learns from the titles of one media type. */
export const INVENTORY_PROFILE_TITLE_LIMIT = 50_000;
export const INVENTORY_PROFILE_LIBRARY_LIMIT = 64;
const TITLES_PER_TURN = 2000;
const defaultFields = ['genres', 'studio', 'rating'];
const empty = fields => Object.fromEntries(fields.map(field => [field, { total: 0, counts: new Map() }]));
const terms = (metadata, field) => [...new Set(Array.isArray(metadata?.[field]) ? metadata[field] : metadata?.[field] ? [metadata[field]] : [])];

function observe(profile, metadata, weight, budget) {
  for (const field of Object.keys(profile)) {
    const values = terms(metadata, field);
    if (!values.length) continue;
    profile[field].total += weight;
    for (const term of values) {
      if (!profile[field].counts.has(term) && ++budget.entries > 250000) {
        throw createEvidenceBudgetError(INVENTORY_PROFILE_FEATURE_BUDGET);
      }
      profile[field].counts.set(term, (profile[field].counts.get(term) ?? 0) + weight);
    }
  }
}

/** Caller supplies normalized private metadata; all held-out copies are excluded before fitting. */
export function learnInventoryProfiles(...input) {
  return finishAtOnce(learnInventoryProfileSteps(...input));
}

/** The same work with pauses, for libraries so large that a request must not wait for all of it at once. */
export function* learnInventoryProfileSteps(documents, metadata, libraries, heldHashes = new Set(),
  { fields = defaultFields, version = INVENTORY_LEARNED_PROFILE_VERSION } = {}) {
  if (documents.length > INVENTORY_PROFILE_TITLE_LIMIT || libraries.length > INVENTORY_PROFILE_LIBRARY_LIMIT) {
    throw createEvidenceBudgetError(INVENTORY_PROFILE_SIZE_BUDGET);
  }
  let handled = 0;
  const profiles = new Map(libraries.map(library => [library.id, { mediaType: library.media_type, fields: empty(fields) }]));
  const background = new Map(['movie', 'tv'].map(type => [type, empty(fields)]));
  const budget = { entries: 0 };
  const groups = new Map();
  for (const doc of documents) {
    if (++handled % TITLES_PER_TURN === 0) yield;
    if (heldHashes.has(doc.hash)) continue;
    const key = `${doc.type}:${doc.hash}`, value = metadata?.get(doc.key) ?? null;
    if (!groups.has(key)) groups.set(key, { type: doc.type, metadata: value, libraries: new Set() });
    const group = groups.get(key);
    if (JSON.stringify(group.metadata) !== JSON.stringify(value)) group.metadata = null;
    for (const id of doc.libraryIds) if (profiles.get(id)?.mediaType === doc.type) group.libraries.add(id);
  }
  let trainingDescriptions = 0, sharedDescriptions = 0, missingOrConflictingMetadata = 0;
  for (const [, group] of [...groups].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    if (++handled % TITLES_PER_TURN === 0) yield;
    if (!group.libraries.size) continue;
    if (!group.metadata || fields.every(field => !terms(group.metadata, field).length)) { missingOrConflictingMetadata++; continue; }
    trainingDescriptions++;
    if (group.libraries.size > 1) sharedDescriptions++;
    observe(background.get(group.type), group.metadata, 1, budget);
    for (const id of [...group.libraries].sort((a, b) => a - b)) observe(profiles.get(id).fields, group.metadata, 1 / group.libraries.size, budget);
  }
  return { profiles, background, summary: { version, trainingDescriptions,
    sharedDescriptions, missingOrConflictingMetadata,
    trainedLibraries: [...profiles.values()].filter(profile => fields.some(field => profile.fields[field].total > 0)).length } };
}

export function scoreInventoryProfile(model, libraryId, metadata) {
  return meanInventoryProfileFields(scoreInventoryProfileFields(model, libraryId, metadata));
}

export function rankInventoryLearnedCandidates(ranked, metadata, model) {
  return fuseInventoryCandidateRanks(ranked, ranked.map(candidate => ({ id: candidate.id, score: scoreInventoryProfile(model, candidate.id, metadata) })));
}
