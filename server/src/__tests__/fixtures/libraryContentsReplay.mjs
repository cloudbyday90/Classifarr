/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { learnLibraryContents } from '../../services/libraryContentsProfiles.mjs';
import { projectLibraryContents, projectRequestContents } from '../../services/libraryContentsProjection.mjs';
import { SIMILAR_TITLES_STATUS_IDS, scoreLibraryContents } from '../../services/libraryContentsScore.mjs';
import { assessLibraryPair, assessStrongMatch, countAtLevels, findVerifiedLevel, findWeaknesses, libraryPairKey,
} from '../../services/libraryContentsStrength.mjs';
import { toLibraryRow, toRequestMetadata } from './generatedInstallations.mjs';

const FOLDS = 5;

function findSimilarTitles(title, titles) {
  if (!title.description) return { status: SIMILAR_TITLES_STATUS_IDS.MISSING };
  const items = [];
  for (const { key, description, libraryIds } of titles) {
    if (key === title.key || !description) continue;
    let similarity = 0;
    for (let index = 0; index < description.length; index++) similarity += description[index] * title.description[index];
    if (items.length === 5 && similarity <= items[4].similarity) continue;
    items.splice(4, 1);
    items.push({ libraryIds, similarity });
    items.sort((a, b) => b.similarity - a.similarity);
  }
  return { status: SIMILAR_TITLES_STATUS_IDS.AVAILABLE, items };
}

/**
 * A replay in memory, for tests: every title is scored as a request, with libraries learned without its fold
 * and similar titles found without itself.
 */
export function replayInstallation({ titles }, { row = toLibraryRow, request = toRequestMetadata, ratingCountry = 'US' } = {}) {
  return [...new Set(titles.map(({ mediaType }) => mediaType))].flatMap((mediaType) => {
    const group = titles.filter(title => title.mediaType === mediaType);
    const libraryIds = [...new Set(group.flatMap(title => title.libraryIds))].sort((a, b) => a - b);
    const entries = group.flatMap((title, index) => title.libraryIds.map(libraryId => ({ key: title.key, fold: index % FOLDS,
      libraryId, contents: projectLibraryContents(row(title, libraryId), { ratingCountry }) })));
    const profiles = Array.from({ length: FOLDS }, (_, fold) => learnLibraryContents({
      entries: entries.filter(entry => entry.fold !== fold), libraryIds, mediaType }));
    return group.map((title, index) => {
      const input = {
        contents: projectRequestContents(request(title), { ratingCountry }),
        profiles: profiles[index % FOLDS],
        similarTitles: findSimilarTitles(title, group),
        candidates: libraryIds.map(libraryId => ({ libraryId })),
      };
      return { title, fold: index % FOLDS, input, result: scoreLibraryContents(input) };
    });
  });
}

/** The same replay with every request changed in the same way. */
export function rescoreReplay(outcomes, change) {
  return outcomes.map((outcome) => {
    const input = { ...outcome.input, ...change(outcome.input, outcome.title) };
    return { ...outcome, input, result: scoreLibraryContents(input) };
  });
}

const leaderOf = ({ result }) => result.ranking[0].libraryId;
export const isRight = outcome => outcome.title.libraryIds.includes(leaderOf(outcome));
export const shareRight = outcomes => (outcomes.length ? outcomes.filter(isRight).length / outcomes.length : null);

/** What a replay learns: a verified level per library and the answer per pair of libraries. */
export function learnFromReplay(outcomes) {
  const levels = new Map(), pairs = new Map();
  for (const libraryId of new Set(outcomes.map(leaderOf))) {
    levels.set(libraryId, findVerifiedLevel(countAtLevels(outcomes
      .filter(outcome => leaderOf(outcome) === libraryId && findWeaknesses(outcome.result).length === 0)
      .map(outcome => ({ score: outcome.result.ranking[0].score, agreed: isRight(outcome) })))));
  }
  for (const { title, result } of outcomes) {
    const evidence = new Map(result.ranking.map(entry => [entry.libraryId, entry.evidence]));
    for (const own of title.libraryIds) {
      for (const [other, value] of evidence) {
        const shared = title.libraryIds.includes(other);
        if (other === own) continue;
        const key = libraryPairKey(own, other);
        const sides = pairs.get(key) ?? new Map([[own, { titles: 0, correct: 0 }], [other, { titles: 0, correct: 0 }]]);
        sides.get(own).titles++;
        sides.get(own).correct += Number(!shared && evidence.get(own) > value);
        pairs.set(key, sides);
      }
    }
  }
  return { levels, pairs,
    verifiedLevels: new Map([...levels].filter(([, { level }]) => level !== null).map(([id, { level }]) => [id, level])),
    separablePairs: new Map([...pairs].map(([key, sides]) => [key, assessLibraryPair([...sides.values()]).separable])) };
}

/** Each title is judged with what the other folds showed, so no title vouches for itself. */
export function judgeReplay(outcomes) {
  const learned = Array.from({ length: FOLDS }, (_, fold) => learnFromReplay(outcomes.filter(outcome => outcome.fold !== fold)));
  return outcomes.map(outcome => ({ ...outcome, match: assessStrongMatch(outcome.result, learned[outcome.fold]) }));
}
