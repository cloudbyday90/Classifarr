/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createContentsEvaluationCollector } from '../../services/libraryContentsCandidates.mjs';
import { assessStrongMatch } from '../../services/libraryContentsStrength.mjs';
import { POLICY_NATIVE_INTENT_RUNTIME_STATUS_IDS as RUNTIME } from '../../services/policyNativeIntentRuntimeEvaluator.mjs';
import { learnedAbout } from './placementQuestion.mjs';

/*
 * Titles as current scoring leaves them, and what the comparison with the libraries' contents answers for them. All
 * libraries are invented and numbered from 1.
 */

const SCORE_ELSEWHERE = 40;

export const libraryRow = (id, { enabled = false, mediaType = 'movie' } = {}) => ({ id, name: `Invented Shelf ${id}`, media_type: mediaType,
  is_active: true, contents_placement_enabled_at: enabled ? new Date('2026-12-01T00:00:00Z') : null });

const AVOID_RULE = { avoid: [{ signal_type: 'genres', operator: 'exclude', values: { exclude: ['Horror'] } }] };
/** What the rules of one library can say about a title, beside making it a candidate. */
const RULES = {
  hard_limit: { limits: { failed: true } },
  hard_limit_unknown: { limits: { unknown_count: 1 }, suppressed: ['policy_constraint_unknown'] },
  avoid_rule: { contract: AVOID_RULE },
  rules_not_valid: { statusId: RUNTIME.AUTHORITY_BLOCKED },
  not_evaluated: { limits: null },
};

/**
 * A title after current scoring.
 *
 * @param {object} title
 * @param {number | null} title.chosen the library that the policies place it in, or suggest
 * @param {'policy_auto' | 'signal_calculation'} [title.method]
 * @param {boolean} [title.asks] the policies are not certain enough
 * @param {Record<number, 'matched' | 'not_matched'>} [title.declared] the libraries whose own rules (do not) match
 * @param {Record<number, string>} [title.excluded] the libraries that are no candidates, with the reason
 * @param {number[]} [title.unchecked] the libraries with a rule that nobody could check
 */
export function policyTitle({ chosen, method = 'policy_auto', asks = false, score = asks ? 55 : 88, declared = {}, excluded = {}, unchecked = [],
  libraryIds = [1, 2, 3], mediaType = 'movie', tvdbId = null, ...change }) {
  const metadata = { title: 'Invented title', year: 2024, media_type: mediaType, tmdb_id: 7, tvdb_id: tvdbId, genres: ['Horror'], keywords: [],
    original_language: 'en' };
  const collector = createContentsEvaluationCollector(metadata);
  for (const id of libraryIds) {
    const { limits = {}, suppressed = [], contract, statusId = RUNTIME.ACTIVE } = RULES[excluded[id]] ?? {};
    collector.record({ id: 10 + id, library_id: id, policy_intent_contract: contract }, {
      candidate_diagnostics: { policy_constraints: limits && { failed: false, unknown_count: 0, ...limits },
        suppression_reasons: unchecked.includes(id) ? ['policy_rule_not_checkable'] : suppressed },
      native_intent_runtime: { statusId, purposeEvidence: { declaredMatch: declared[id] ?? 'unknown' } } });
  }
  const ranked = libraryIds.filter(id => !excluded[id] || id === chosen)
    .map(id => ({ library_id: id, library_name: `Invented Shelf ${id}`, policy_id: 10 + id, policy_name: `Invented policy ${id}`,
      score: id === chosen ? score : SCORE_ELSEWHERE, auto_classify_threshold: 85, prompt_threshold: 60 }))
    .sort((a, b) => b.score - a.score);
  const policyResult = collector.attachTo({ action: asks ? 'prompt_select' : 'auto_classify', confidence: score, library: asks ? null : ranked[0], ranked });
  const library = chosen === null ? null : libraryRow(chosen, { mediaType });
  return { metadata, result: { method, library, confidence: score, reason: 'Invented reason', policyResult, needs_clarification: asks, ...change } };
}

/** What decideFromContents answers for a saved score, judged by the real rules for a strong match. */
export function contentsAnswer({ result }, { learned = learnedAbout(result.ranking.length), threshold = 85 } = {}) {
  const knowledge = learned ?? { verifiedLevels: new Map(), separablePairs: new Map(), tested: new Map(), unreliable: new Set(), pairLevels: [] };
  const strength = assessStrongMatch(result, { ...knowledge, automaticThresholds: new Map(result.ranking.map(({ libraryId }) => [libraryId, threshold])) });
  return { status: strength.strong ? 'strong' : 'weak', libraryId: strength.libraryId, score: strength.score, reasons: strength.reasons, unavailable: null,
    result, strength, knowledge, inventoryRevision: 'a'.repeat(64) };
}

export const noAnswer = (reason = 'deadline') => ({ status: 'unavailable', unavailable: reason, libraryId: null, score: 0, reasons: [], result: null,
  strength: null, knowledge: null, inventoryRevision: null });

/**
 * The entry of readContentsPlacementStates for a library, or undefined for one that is switched off. `pair` is a rule for
 * it and a library that holds the same.
 */
export const placementEntry = (state, { neededShare = 90, pair = null } = {}) => (state === 'off' ? undefined
  : { enabled: true, state, neededShare: state === 'in_use' ? neededShare : null, pair });

/** A rule as readTieRules gives it. The library for requests for 4K, or for every title, is the second one. */
export const tieRule = (rule, { libraryIds = [1, 2], chosenLibraryId = libraryIds[1] } = {}) => ({ id: `invented-rule-${libraryIds}`, libraryIds, rule, chosenLibraryId });
