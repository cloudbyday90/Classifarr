/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { projectPolicyCandidateDecision } from '../../services/policyCandidateDecisionProjection.mjs';
import { projectRankedPolicyCandidates } from '../../services/policyCandidateRankingProjection.mjs';
import { policyDecisionBuilder } from '../../services/policyDecisionBuilder.mjs';
import { evaluateItem, evaluatePolicy } from '../../services/policyEngineEvaluation.mjs';
import { scorePresets, scoreProfileWithDiagnostics, scoreRAGWithDiagnostics } from '../../services/policyEngineSourceScoring.mjs';
import { computeProfileScoreDetails } from '../../services/libraryProfileComputations.mjs';
import { buildLibraryProfileObservation, observationDistribution } from '../../services/libraryProfileObservation.mjs';
import { createRandom, toLibraryRow, toRequestMetadata } from './generatedInstallations.mjs';

/**
 * The formulas of the current scoring as the server runs them, with what the database would give passed in. `onRanking`
 * gets the libraries in their order, once for each time that the decision needed them.
 */
export const scoreRequest = ({ metadata, policies, matches, profileOf = () => ({}), scorePatterns = () => 0, scoreHistory = () => 0, onRanking = () => {}, options = {}, ...deps }) =>
  evaluateItem(metadata, { ragCache: { matches, timestamp: 1 }, relatedEvidence: [], ...options }, {
    checkAuthoritativeSignals: async () => null,
    getActivePolicies: async () => policies,
    evaluatePolicy: (policy, item, cache, related) => evaluatePolicy(policy, item, cache, related, {
      scorePresets, scoreRAGWithDiagnostics, scorePatterns, scoreHistory,
      scoreProfileWithDiagnostics: (id, value) => scoreProfileWithDiagnostics(id, value,
        { getProfileScoreDetails: () => computeProfileScoreDetails(profileOf(id), value) }),
    }),
    applyInventoryEvidence: ({ evaluations }) => evaluations,
    rankResults: (evaluations) => {
      const ranked = projectRankedPolicyCandidates(evaluations);
      onRanking(ranked);
      return ranked;
    },
    determineAction: ranked => policyDecisionBuilder.buildPolicyDecision(projectPolicyCandidateDecision({ ranked })),
    ...deps,
  });

export const createPolicy = (libraryId, mediaType, change = {}) => ({
  id: libraryId, name: `Rules ${libraryId}`, library_id: libraryId, library_name: `Library ${libraryId}`, library_media_type: mediaType,
  enabled: true, combination_mode: 'best_match', presets: [], auto_classify_threshold: 85, prompt_threshold: 60,
  preset_weight: 0.35, profile_weight: 0.25, pattern_weight: 0.15, rag_weight: 0.15, history_weight: 0.10,
  trust_patterns: true, trust_rag: true, trust_history: true, ...change });

const SIMILAR_TITLES = 5, SIMILARITY_NEEDED = 0.70;

/** The most similar titles as a search returns them. Generated descriptions of one kind are about 0.55 alike, stored ones about 0.78. */
function findSimilar(title, saved) {
  if (!title.description) return [];
  return saved.filter(({ description, mediaType }) => description && mediaType === title.mediaType)
    .map(({ description, ...match }) => ({ ...match, similarity: 0.5 + description.reduce((sum, value, index) => sum + value * title.description[index], 0) / 2 }))
    .filter(({ similarity }) => similarity >= SIMILARITY_NEEDED)
    .sort((left, right) => right.similarity - left.similarity).slice(0, SIMILAR_TITLES);
}

function describeLibrary(rows, declared) {
  const observation = buildLibraryProfileObservation(rows);
  const genres = observation.traits.genres.entries.slice(0, 3).map(({ value }) => value);
  return {
    profile: { rating_distribution: observationDistribution(observation, 'rating'), genre_distribution: observationDistribution(observation, 'genres'),
      keyword_distribution: observationDistribution(observation, 'keywords') },
    presets: declared && genres.length > 0 ? [{ weight: 1, signals: { genres: { require_any: genres, weight: 1 } } }] : [],
  };
}

/**
 * Sends some titles of a generated installation through the current scoring, one after the other. Each is scored twice
 * from the same saved titles: with unreviewed placements counted like any other title, and with them lowered. What the
 * second says is what happens: the title is placed, right or wrong, or an operator chooses its library.
 *
 * @param {object} installation from generateInstallation
 * @param {object} options
 * @param {boolean} options.declared whether each library asks for its three most frequent genres
 * @param {number} options.requests how many titles are requested; none of them is in a library yet
 * @param {number} [options.unreviewed] share of the saved titles that Classifarr placed lately and nobody reviewed
 * @param {number} [options.wrong] share of those that are in a random library
 * @returns {Promise<{ title: object, before: object, after: object, rankings: object[][] }[]>} the two results for every
 *   request, and the rankings that the second one needed
 */
export async function compareScoring({ titles, libraryIds }, { seed, declared, requests, unreviewed = 0, wrong = 0 }) {
  const random = createRandom(seed), requested = new Set(random.sample(titles, requests));
  const toMatch = (title, libraryId, unreviewedPlacement) => ({ description: title.description, mediaType: title.mediaType,
    libraryId, libraryName: `Library ${libraryId}`, title: title.key, status: unreviewedPlacement ? 'routed' : 'completed',
    method: unreviewedPlacement ? 'policy_auto' : 'source_library', ...(unreviewedPlacement && { unreviewedAutomaticPlacement: true }) });
  const held = titles.filter(title => !requested.has(title));
  const saved = held.flatMap(title => title.libraryIds.map((libraryId) => {
    const waits = random.chance(unreviewed);
    return toMatch(title, waits && random.chance(wrong) ? random.pick(libraryIds) : libraryId, waits);
  }));
  const libraries = new Map(libraryIds.flatMap((id) => {
    const rows = held.filter(title => title.libraryIds.includes(id)).map(title => toLibraryRow(title, id));
    return rows.length > 0 ? [[id, { mediaType: rows[0].media_type, ...describeLibrary(rows, declared) }]] : [];
  }));
  const policies = [...libraries].map(([id, { mediaType, presets }]) => createPolicy(id, mediaType, { presets }));
  const results = [];
  for (const title of requested) {
    const matches = findSimilar(title, saved);
    const rankings = [];
    const score = (found, onRanking) => scoreRequest({ metadata: { title: title.key, ...toRequestMetadata(title) }, policies, matches: found,
      profileOf: id => libraries.get(id).profile, onRanking });
    const before = await score(matches.map(({ unreviewedAutomaticPlacement: _lowered, ...match }) => match));
    const after = await score(matches, ranked => rankings.push(ranked));
    results.push({ title, before, after, rankings });
    const placed = after.action === 'auto_classify';
    saved.push(toMatch(title, placed ? after.library.library_id : title.libraryIds[0], placed));
  }
  return results;
}
