/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describeContentsValues, scoreContentsField } from './libraryContentsProfiles.mjs';
import { CONTENTS_FIELDS } from './libraryContentsProjection.mjs';

/** Raise this when a weight, a term or the way titles are compared changes. Results of two versions are never mixed. */
export const LIBRARY_CONTENTS_SCORE_VERSION = 'library_contents_score_v1';

export const SIMILAR_TITLES_STATUS_IDS = Object.freeze({
  AVAILABLE: 'available',
  /** The title has no description to compare. */
  MISSING: 'missing',
  /** The comparison could not run. */
  FAILED: 'failed',
});
export const CONTENTS_RESULT_STATUS_IDS = Object.freeze({
  SCORED: 'scored',
  TOO_LITTLE_EVIDENCE: 'too_little_evidence',
});
/** Names of the two sources that are not fields of the title. */
const SIMILAR_TITLES = 'similar_titles';
const LIBRARY_PROFILES = 'library_profiles';

const TERM_WEIGHTS = Object.freeze({
  genres: 0.5, studio: 0.5, rating: 0.5, keywords: 1, language: 0.5, decade: 0.5, category: 0.75,
  neighborMax: 3, neighborShare: 1,
});
const NEIGHBOR_COUNT = 5;
const SINGLE_CANDIDATE_EVIDENCE = 1;
const DESCRIBED_CANDIDATES = 4;
const FACTS_PER_SIDE = 6;
const SEPARATING_TERMS = 3;
const SAME_CONTRIBUTION = 1e-9;
/** Below this many titles a library is too small to judge by. */
export const SMALL_LIBRARY_ITEMS = 30;

const rounded = value => Number(value.toFixed(6));

/**
 * The formula: E is the weighted sum of a candidate's terms, and its score is its softmax share times 100.
 * A term that is null adds nothing. Scores are 0 when the evidence is too weak to name a leader.
 */
export function combineContentsTerms(rows) {
  const ranking = rows.map(({ libraryId, terms }) => {
    const contributions = Object.fromEntries(Object.entries(TERM_WEIGHTS)
      .map(([term, weight]) => [term, Number.isFinite(terms[term]) ? weight * terms[term] : null]));
    return { libraryId, contributions, evidence: Object.values(contributions).reduce((sum, value) => sum + (value ?? 0), 0) };
  }).sort((a, b) => b.evidence - a.evidence || a.libraryId - b.libraryId);

  const best = ranking[0]?.evidence ?? 0;
  const enough = ranking.length === 1 ? best >= SINGLE_CANDIDATE_EVIDENCE : best > 0;
  const total = ranking.reduce((sum, { evidence }) => sum + Math.exp(evidence - best), 0);
  return {
    status: enough ? CONTENTS_RESULT_STATUS_IDS.SCORED : CONTENTS_RESULT_STATUS_IDS.TOO_LITTLE_EVIDENCE,
    // Rounded down, so the shares never add up to more than 100.
    ranking: ranking.map(entry => ({ ...entry,
      score: enough ? Math.floor(Math.exp(entry.evidence - best) / total * 1e6) / 1e4 : 0 })),
  };
}

/** The five nearest titles, however many the caller found. */
function nearestTitles({ status, items = [] }) {
  if (status !== SIMILAR_TITLES_STATUS_IDS.AVAILABLE) return [];
  return items.filter(({ similarity }) => Number.isFinite(similarity))
    .sort((a, b) => b.similarity - a.similarity).slice(0, NEIGHBOR_COUNT);
}

function neighborTerms(nearest, libraryId) {
  if (nearest.length === 0) return { neighborMax: null, neighborShare: null };
  const inside = nearest.filter(({ libraryIds }) => libraryIds.includes(libraryId));
  return { neighborMax: Math.max(0, ...inside.map(({ similarity }) => similarity)), neighborShare: inside.length / NEIGHBOR_COUNT };
}

/** The strongest facts for and against one candidate, from numbers and the title's own values only. */
function describeCandidate(candidate, { contents, profiles, nearest, declared }) {
  const { libraryId } = candidate;
  const values = CONTENTS_FIELDS.flatMap(field => describeContentsValues(profiles, libraryId, contents, field)
    .map(({ value, score, insideShare, elsewhereShare }) => ({ strength: Math.abs(TERM_WEIGHTS[field] * score), fact: {
      code: score > 0 ? 'value_typical' : 'value_atypical', field, value,
      insideShare: rounded(insideShare), elsewhereShare: rounded(elsewhereShare) } })))
    .sort((a, b) => b.strength - a.strength).map(({ fact }) => fact);
  const inside = nearest.filter(({ libraryIds }) => libraryIds.includes(libraryId));
  const share = { code: 'similar_titles_share', count: inside.length, of: NEIGHBOR_COUNT };
  const itemCount = profiles.itemCounts.get(libraryId) ?? 0;

  const supports = [
    ...(declared === 'match' ? [{ code: 'declared_rule_match' }] : []),
    ...(inside.length > 0 ? [share, { code: 'similar_title_closeness', similarity: rounded(inside[0].similarity) }] : []),
    ...values.filter(({ code }) => code === 'value_typical'),
  ];
  const against = [
    ...(declared === 'conflict' ? [{ code: 'declared_rule_conflict' }] : []),
    ...(itemCount < SMALL_LIBRARY_ITEMS ? [{ code: 'library_size', count: itemCount, of: SMALL_LIBRARY_ITEMS }] : []),
    ...(nearest.length > 0 && inside.length === 0 ? [share] : []),
    ...values.filter(({ code }) => code === 'value_atypical'),
  ];
  const evidenceKinds = [candidate.evidence > 0 && 'contents', declared === 'match' && 'declared'].filter(Boolean);
  return {
    ...candidate, itemCount, declared,
    evidenceKind: evidenceKinds.length === 2 ? 'both' : evidenceKinds[0] ?? 'none',
    supports: supports.slice(0, FACTS_PER_SIDE), against: against.slice(0, FACTS_PER_SIDE),
  };
}

/** The terms that differ most between the first two candidates. */
function findSeparatingTerms([leader, runnerUp]) {
  if (!runnerUp) return [];
  return Object.keys(TERM_WEIGHTS)
    .map(term => ({ term, difference: (leader.contributions[term] ?? 0) - (runnerUp.contributions[term] ?? 0) }))
    .filter(({ difference }) => Math.abs(difference) > SAME_CONTRIBUTION)
    .sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference)).slice(0, SEPARATING_TERMS)
    .map(({ term, difference }) => ({ term, difference: rounded(difference) }));
}

/**
 * Why a field or source added nothing: the title has no value that can be compared (missing), the source did not
 * answer (failed), or no candidate library has values to compare with (unusable). None counts against a candidate.
 */
function describeGaps({ contents, profiles, similarTitles, nearest, ranking }) {
  const failed = [
    ...contents.failed,
    ...(profiles.model ? [] : [LIBRARY_PROFILES]),
    ...(similarTitles.status === SIMILAR_TITLES_STATUS_IDS.FAILED ? [SIMILAR_TITLES] : []),
  ];
  const fields = CONTENTS_FIELDS.filter(field => !failed.includes(field));
  const missing = [
    ...fields.filter(field => [contents[field] ?? []].flat().length === 0),
    ...(similarTitles.status === SIMILAR_TITLES_STATUS_IDS.MISSING ? [SIMILAR_TITLES] : []),
  ];
  const unusable = fields.filter(field => !missing.includes(field) && profiles.model &&
    ranking.every(({ contributions }) => contributions[field] === null));
  if (similarTitles.status === SIMILAR_TITLES_STATUS_IDS.AVAILABLE && nearest.length === 0) unusable.push(SIMILAR_TITLES);
  return { missing, failed, unusable };
}

/**
 * How well a title matches what each eligible library already holds. Pure: a live request and a background
 * replay with the same inputs get the same answer. A share of 100, never a permission to place anything.
 *
 * @param {object} input
 * @param {object} input.contents from projectRequestContents or projectLibraryContents
 * @param {object} input.profiles from learnLibraryContents, for the title's media type
 * @param {{ status: string, items?: { libraryIds: number[], similarity: number }[] }} input.similarTitles
 *   the nearest library items of the media type by description, without the title itself and identical descriptions
 * @param {{ libraryId: number, declared?: 'match' | 'conflict' }[]} input.candidates
 *   the libraries left after hard limits, avoid rules and safety exclusions; `declared` is what the operator's
 *   own rules say about this title
 */
export function scoreLibraryContents({ contents, profiles, similarTitles, candidates }) {
  const nearest = nearestTitles(similarTitles);
  const { status, ranking } = combineContentsTerms(candidates.map(({ libraryId }) => ({
    libraryId,
    terms: {
      ...Object.fromEntries(CONTENTS_FIELDS.map(field => [field, scoreContentsField(profiles, libraryId, contents, field)])),
      ...neighborTerms(nearest, libraryId),
    },
  })));
  const declaredBy = new Map(candidates.map(({ libraryId, declared = null }) => [libraryId, declared]));
  return {
    version: LIBRARY_CONTENTS_SCORE_VERSION,
    status,
    ranking: ranking.map(({ libraryId, evidence, score }) => (
      { libraryId, evidence: rounded(evidence), score, declared: declaredBy.get(libraryId) })),
    candidates: ranking.slice(0, DESCRIBED_CANDIDATES).map(candidate => describeCandidate(candidate,
      { contents, profiles, nearest, declared: declaredBy.get(candidate.libraryId) })),
    separating: findSeparatingTerms(ranking),
    ...describeGaps({ contents, profiles, similarTitles, nearest, ranking }),
    limit: profiles.limit,
  };
}
