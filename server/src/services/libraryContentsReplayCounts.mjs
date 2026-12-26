/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { CONTENTS_SCORE_LEVELS, WEAK_MATCH_REASON_IDS, assessLibraryPair, countAtLevels, findVerifiedLevel, findWeaknesses, libraryPairKey,
} from './libraryContentsStrength.mjs';

/** Where the score bands start. Each ends where the next one begins. */
export const SCORE_BANDS = Object.freeze([0, 40, 60, 85, 95]);
/** A report has a maximum size, and 64 libraries make 2,016 pairs. A pair that is left out has no level, so its titles are asked. */
const MAXIMUM_PAIR_LEVELS = 256;

const tally = (counts, key, right) => {
  const entry = counts[key] ??= { titles: 0, right: 0 };
  entry.titles++;
  entry.right += Number(right);
};
const increase = (counts, names) => { for (const name of names) counts[name] = (counts[name] ?? 0) + 1; };

/**
 * What a replay counts: sums only, so that a replay which was interrupted can add to what it had. It holds library
 * IDs and numbers, never a title. `leads` and `pairs` are kept per fold, because a title must not vouch for itself
 * when the strong matches are counted. `pairLeads` is not: no strong match depends on it. `shared` has the titles
 * that both libraries of a pair hold.
 */
export function createReplayCounts() {
  return { tested: 0, common: { titles: 0, right: 0 }, libraries: {}, bands: {}, leads: {}, pairLeads: {}, pairs: {}, shared: {},
    baselines: {}, missing: {}, failed: {}, unusable: {},
    categories: { titles: 0, right: 0, rightWithout: 0, gained: 0, lost: 0 },
    current: { titles: 0, right: 0, withoutLibrary: 0, contentsRight: 0, libraries: {}, contentsLibraries: {} }, answers: {} };
}

/** The share of 100 that the first two candidates hold together. */
export function sumPairShare({ candidates: [leader, runnerUp] }) {
  return Math.round((leader.score + runnerUp.score) * 1e4) / 1e4;
}

/**
 * What speaks against the title belonging to one of the first two candidates, whichever of them it is. These are the
 * conditions of findWeaknesses with the two counted as one library: together they reach the floor, each has enough
 * titles, and the evidence favours the leader over the third candidate. Empty when nothing does.
 */
export function findPairWeaknesses(result) {
  const [leader, runnerUp, ...others] = result.candidates;
  if (!runnerUp) return [WEAK_MATCH_REASON_IDS.ONE_CANDIDATE];
  const pair = { ...leader, score: sumPairShare(result), itemCount: Math.min(leader.itemCount, runnerUp.itemCount) };
  if (others.length > 0) return findWeaknesses({ ...result, candidates: [pair, ...others] });
  // There is no other library that the evidence could favour.
  return findWeaknesses({ ...result, candidates: [pair, { ...pair, score: 0 }] }).filter(id => id !== WEAK_MATCH_REASON_IDS.EVIDENCE_DISAGREES);
}

function countPairs(pairs, { libraryIds, fold }, ranking) {
  const evidence = new Map(ranking.map(entry => [entry.libraryId, entry.evidence]));
  for (const own of libraryIds) {
    for (const [other, value] of evidence) {
      if (other === own) continue;
      const sides = pairs[`${fold}:${libraryPairKey(own, other)}`] ??= [0, 0, 0, 0];
      const side = own < other ? 0 : 2;
      sides[side]++;
      sides[side + 1] += Number(!libraryIds.includes(other) && evidence.get(own) > value);
    }
  }
}

/** @param {Record<string, number | null>} baselines the library that each simple alternative would always choose */
export function countReplayedTitle(counts, title, result, baselines) {
  const [leader, runnerUp] = result.ranking;
  const isRight = libraryId => title.libraryIds.includes(libraryId);
  const right = isRight(leader.libraryId);
  counts.tested++;
  for (const id of title.libraryIds) tally(counts.libraries, id, right);
  countPairs(counts.pairs, title, result.ranking);
  increase(counts.shared, title.libraryIds.flatMap((id, index) => title.libraryIds.slice(index + 1).map(other => libraryPairKey(id, other))));
  const alternatives = Object.entries(baselines).filter(([, libraryId]) => libraryId !== null);
  for (const [name, libraryId] of alternatives) {
    const baseline = counts.baselines[name] ??= { common: { titles: 0, right: 0 }, libraries: {} };
    for (const id of title.libraryIds) tally(baseline.libraries, id, isRight(libraryId));
    if (title.common) tally(baseline, 'common', isRight(libraryId));
  }
  if (!title.common) return;

  tally(counts, 'common', right);
  tally(counts.bands, SCORE_BANDS.findLast(start => leader.score >= start), right);
  for (const source of ['missing', 'failed', 'unusable']) increase(counts[source], result[source]);
  if (findWeaknesses(result).length === 0) {
    const level = CONTENTS_SCORE_LEVELS.findLast(value => leader.score >= value);
    tally(counts.leads, [title.fold, leader.libraryId, runnerUp.libraryId, level].join(':'), right);
  }
  if (findPairWeaknesses(result).length === 0) {
    const level = CONTENTS_SCORE_LEVELS.findLast(value => sumPairShare(result) >= value);
    tally(counts.pairLeads, `${libraryPairKey(leader.libraryId, runnerUp.libraryId)}:${level}`, right || isRight(runnerUp.libraryId));
  }
}

/**
 * One title with a content category that could be compared. The titles that only one of the two answers gets right
 * are counted as well: the difference alone does not show whether it rests on a handful of titles.
 *
 * @param {number} leader the library that the contents score puts first
 * @param {number} leaderWithout the library that it puts first when the category is left out
 */
export function countCategoryTitle({ categories }, title, leader, leaderWithout) {
  const right = title.libraryIds.includes(leader), rightWithout = title.libraryIds.includes(leaderWithout);
  categories.titles++;
  categories.right += Number(right);
  categories.rightWithout += Number(rightWithout);
  categories.gained += Number(right && !rightWithout);
  categories.lost += Number(!right && rightWithout);
}

/**
 * One title that both scorings were asked about with the same facts.
 *
 * @param {number | null} currentLeader the library that the current scoring puts first
 * @param {number} contentsLeader the library that the contents score puts first
 */
export function countComparedTitle({ current }, title, currentLeader, contentsLeader) {
  const right = title.libraryIds.includes(currentLeader), contentsRight = title.libraryIds.includes(contentsLeader);
  current.titles++;
  current.right += Number(right);
  current.withoutLibrary += Number(currentLeader === null);
  current.contentsRight += Number(contentsRight);
  for (const id of title.libraryIds) {
    tally(current.libraries, id, right);
    tally(current.contentsLibraries, id, contentsRight);
  }
}

/**
 * One title that an operator chose a library for. Kept apart from everything above, which asks where a title is.
 *
 * @param {{ libraryId: number, kind: string }} answer
 * @param {Record<string, number | null>} choices the library that the contents score and each simple alternative chose
 */
export function countOperatorAnswer({ answers }, { libraryId, kind }, choices) {
  const counts = answers[kind] ??= {};
  for (const [name, choice] of Object.entries(choices)) if (choice !== null) tally(counts, name, choice === libraryId);
}

const readLeads = leads => Object.entries(leads).map(([key, { titles, right }]) => {
  const [fold, libraryId, runnerUpId, level] = key.split(':').map(Number);
  return { fold, libraryId, runnerUpId, level, titles, right };
});

/** How many titles reached each level, and how many of those were right. */
function countLevels(leads) {
  const sum = (level, field) => leads.reduce((total, lead) => total + (lead.level >= level ? lead[field] : 0), 0);
  return countAtLevels([]).map(({ level }) => ({ level, titles: sum(level, 'titles'), agreed: sum(level, 'right') }));
}

function addPairs(pairs, includesFold = () => true) {
  const sums = new Map();
  for (const [key, sides] of Object.entries(pairs)) {
    const [fold, left, right] = key.split(':').map(Number);
    if (!includesFold(fold)) continue;
    const sum = sums.get(libraryPairKey(left, right)) ?? { libraryIds: [left, right], titles: [0, 0], correct: [0, 0] };
    sum.titles = sum.titles.map((value, index) => value + sides[index * 2]);
    sum.correct = sum.correct.map((value, index) => value + sides[index * 2 + 1]);
    sums.set(libraryPairKey(left, right), sum);
  }
  // By library ID, because saved counts come back in another order.
  const inOrder = [...sums.values()].sort((a, b) => a.libraryIds[0] - b.libraryIds[0] || a.libraryIds[1] - b.libraryIds[1]);
  return inOrder.map(sum => ({ ...sum,
    ...assessLibraryPair(sum.titles.map((titles, index) => ({ titles, correct: sum.correct[index] }))) }));
}

/** What a replay shows about each library and each pair of them. */
export function readReplayFindings(counts, libraryIds, includesFold = () => true) {
  const leads = readLeads(counts.leads).filter(({ fold }) => includesFold(fold));
  return {
    libraries: libraryIds.map((libraryId) => {
      const levels = countLevels(leads.filter(lead => lead.libraryId === libraryId));
      return { libraryId, levels, verified: findVerifiedLevel(levels) };
    }),
    pairs: addPairs(counts.pairs, includesFold),
  };
}

/**
 * For the pairs that cannot be told apart: how many titles reached each level with the two libraries first and their
 * shares added up, and how many of those belong to either. `titles` counts a title once that both libraries hold.
 * A pair is left out when no title reached the lowest level.
 *
 * @param {{ libraryIds: number[], separable: boolean }[]} pairs from readReplayFindings
 */
export function readPairLevels({ pairLeads, libraries, shared }, pairs) {
  const countTitles = ([left, right]) => (libraries[left]?.titles ?? 0) + (libraries[right]?.titles ?? 0) - (shared[libraryPairKey(left, right)] ?? 0);
  const leads = Map.groupBy(Object.entries(pairLeads).map(([key, { titles, right }]) => {
    const [left, other, level] = key.split(':').map(Number);
    return { pair: libraryPairKey(left, other), level, titles, right };
  }), ({ pair }) => pair);
  const found = pairs.filter(({ libraryIds, separable }) => !separable && leads.has(libraryPairKey(...libraryIds)))
    .map(({ libraryIds }) => ({ libraryIds, titles: countTitles(libraryIds), levels: countLevels(leads.get(libraryPairKey(...libraryIds))) }));
  const kept = new Set(found.toSorted((a, b) => b.levels[0].titles - a.levels[0].titles).slice(0, MAXIMUM_PAIR_LEVELS));
  return found.filter(pair => kept.has(pair));
}

/** The findings in the form that assessStrongMatch takes. */
export function toStrongMatchKnowledge({ libraries, pairs }) {
  return {
    verifiedLevels: new Map(libraries.filter(({ verified }) => verified.level !== null).map(({ libraryId, verified }) => [libraryId, verified.level])),
    separablePairs: new Map(pairs.map(({ libraryIds: [left, right], separable }) => [libraryPairKey(left, right), separable])),
  };
}

/**
 * How many titles are strong matches, each judged by what the other folds showed. Gives what assessStrongMatch says
 * for a request without declared rules or operator thresholds.
 */
export function countStrongMatches(counts, libraryIds) {
  const leads = readLeads(counts.leads);
  const strong = { titles: 0, right: 0 };
  for (const fold of new Set(leads.map(lead => lead.fold))) {
    const { verifiedLevels, separablePairs } = toStrongMatchKnowledge(readReplayFindings(counts, libraryIds, other => other !== fold));
    for (const lead of leads.filter(value => value.fold === fold)) {
      const separable = id => separablePairs.get(libraryPairKey(lead.libraryId, id));
      if (lead.level < (verifiedLevels.get(lead.libraryId) ?? Infinity) || separable(lead.runnerUpId) !== true ||
          libraryIds.some(id => separable(id) === false)) continue;
      strong.titles += lead.titles;
      strong.right += lead.right;
    }
  }
  return strong;
}
