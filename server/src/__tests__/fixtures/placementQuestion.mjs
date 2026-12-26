/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { LIBRARY_CONTENTS_SCORE_VERSION } from '../../services/libraryContentsScore.mjs';
import { libraryPairKey } from '../../services/libraryContentsStrength.mjs';

/** Made-up results in the shape that scoreLibraryContents gives them. Libraries are numbered from 1, best first. */
export function contentsRecord({ shares = [96, 3], declared = [], items = [], supports = [], against = [], status = 'scored',
  excluded = [], ...change } = {}) {
  const ranking = shares.map((score, index) => ({ libraryId: index + 1, evidence: 6 - index,
    score: status === 'scored' ? score : 0, declared: declared[index] ?? null }));
  return {
    status, reasonCode: null, scoreVersion: LIBRARY_CONTENTS_SCORE_VERSION,
    request: { candidates: ranking.map(({ libraryId }) => ({ libraryId, declared: null })), excluded, decision: null },
    result: {
      version: LIBRARY_CONTENTS_SCORE_VERSION, status, ranking,
      candidates: ranking.slice(0, 4).map((entry, index) => ({ ...entry, itemCount: items[index] ?? 200, evidenceKind: 'contents',
        contributions: { genres: 1 - index, rating: null, neighborMax: 3 - index, neighborShare: 1 - index / 4 },
        supports: supports[index] ?? [], against: against[index] ?? [] })),
      separating: ranking.length > 1 ? [{ term: 'neighborMax', difference: 1 }, { term: 'genres', difference: 1 }] : [],
      missing: [], failed: [], unusable: [], limit: null, weaknesses: [], unreadable: [],
      similarTitles: { status: 'available', reason: null }, ...change,
    },
  };
}

/** What a test showed for which every leader above 90 is a strong match. */
export function learnedAbout(count, change = {}) {
  const ids = Array.from({ length: count }, (_, index) => index + 1);
  return {
    verifiedLevels: new Map(ids.map(id => [id, 90])),
    separablePairs: new Map(ids.flatMap(left => ids.filter(right => right > left).map(right => [libraryPairKey(left, right), true]))),
    tested: new Map(ids.map(id => [id, 200])), unreliable: new Set(), ...change,
  };
}
export const NOT_SEPARABLE = { separablePairs: new Map([['1:2', false]]) };

const current = { leadingLibraryId: 1, reasonId: null };
const strong = { current, contents: contentsRecord(), learned: learnedAbout(4) };

/** For every reason, one title that is asked about because of it, in the order in which the reasons are checked. */
export const REASON_EXAMPLES = Object.freeze({
  destination_unavailable: { ...strong, hold: 'destination_unavailable' },
  source_failed: { ...strong, contents: contentsRecord({ failed: ['rating'] }) },
  hard_limit_unreadable: { ...strong, contents: contentsRecord({ excluded: [{ libraryId: 9, reason: 'hard_limit_unknown' }],
    unreadable: [{ libraryId: 9, share: 70, standing: 'leads' }] }) },
  library_paused: { ...strong, hold: 'library_paused' },
  confirmation_required: { ...strong, hold: 'confirmation_required' },
  declared_vs_observed: { ...strong, contents: contentsRecord({ declared: [null, 'match'] }) },
  new_library: { ...strong, contents: contentsRecord({ items: [12] }) },
  not_separable: { ...strong, learned: learnedAbout(4, NOT_SEPARABLE) },
  close_candidates: { ...strong, contents: contentsRecord({ shares: [60, 40] }) },
  not_strong_enough: { ...strong, learned: null },
  too_little_evidence: { ...strong, contents: contentsRecord({ status: 'too_little_evidence', missing: ['keywords', 'similar_titles'] }) },
  automatic_placement_off: strong,
});
