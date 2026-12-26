/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { prepareInventoryOutcomeLabels } from './inventoryOutcomeLabels.mjs';
import { createCurrentScoring } from './libraryContentsCurrentScoring.mjs';
import { createNearestTitlesFinder } from './libraryContentsNearestTitles.mjs';
import { learnLibraryContents } from './libraryContentsProfiles.mjs';
import { countCategoryTitle, countComparedTitle, countOperatorAnswer, countReplayedTitle, createReplayCounts } from './libraryContentsReplayCounts.mjs';
import { buildReplayReport } from './libraryContentsReplayReport.mjs';
import { chooseTestedTitles, collectReplayTitles } from './libraryContentsReplaySample.mjs';
import { SIMILAR_TITLES_STATUS_IDS, scoreLibraryContents } from './libraryContentsScore.mjs';

/** Counts can be saved after this many titles. In a large installation comparing them takes about fifteen seconds. */
const TITLES_PER_STEP = 250;
/** The newest ones. Each is one more title to compare with all others. */
const MAXIMUM_ANSWERS = 1000;

/**
 * Scores titles as if they were requested now: with libraries learned without the title's fold, and the nearest
 * titles found without the title itself. Only the libraries without the latest fold are kept, so ask fold by fold.
 */
export function createTitleScorer({ entries, titles, libraryIds, mediaType, descriptions }) {
  const findNearestTitles = createNearestTitlesFinder(titles, descriptions);
  const folds = new Map(titles.map(({ key, fold }) => [key, fold]));
  const candidates = libraryIds.map(libraryId => ({ libraryId }));
  let learned = { fold: null, profiles: null };

  function learnWithout(fold) {
    if (learned.fold !== fold) {
      learned = { fold, profiles: learnLibraryContents({ entries: entries.filter(({ key }) => folds.get(key) !== fold), libraryIds, mediaType }) };
    }
    return learned.profiles;
  }
  const scoreWith = (title, similarTitles, contents = title.contents) => scoreLibraryContents(
    { contents, profiles: learnWithout(title.fold), similarTitles, candidates });
  return {
    /** Nearly all the time goes into this, so look once per title and score with what was found. */
    findSimilarTitles: findNearestTitles,
    score: scoreWith,
    scoreWithoutCategory: (title, similarTitles) => scoreWith(title, similarTitles, { ...title.contents, category: [] }),
    scoreWithoutSimilarTitles: title => scoreWith(title, { status: SIMILAR_TITLES_STATUS_IDS.MISSING }),
  };
}

const hasComparableCategory = ({ missing, failed, unusable }) => ![missing, failed, unusable].some(fields => fields.includes('category'));

/** Where operators said that titles belong, the newest first. Null when the records cannot be read as answers. */
function readOperatorAnswers(rows, titles, { libraryIds, mediaType }) {
  try {
    const { labels } = prepareInventoryOutcomeLabels(rows, titles, libraryIds.map(id => ({ id, media_type: mediaType })));
    return new Map([...labels].slice(0, MAXIMUM_ANSWERS));
  } catch { return null; }
}

function mostOften(libraryIds) {
  const counts = new Map();
  for (const id of libraryIds) counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...counts].sort(([a, inA], [b, inB]) => inB - inA || a - b)[0]?.[0] ?? null;
}

/**
 * Tests the contents score on the titles that the libraries hold, and yields its counts after every step, so that
 * the work can stop there and go on later.
 *
 * @param {object} input
 * @param {string} input.mediaType
 * @param {number[]} input.libraryIds
 * @param {object[]} input.entries from readLibraryContentsInventory
 * @param {object} input.descriptions see createNearestTitlesFinder
 * @param {object[]} input.answerRows from INVENTORY_OUTCOME_LABEL_SQL, for this media type
 * @param {object[] | null} input.policies the active rules, for the current scoring; null when there are too many to hold
 * @param {{ items: object[], requests: Map<string, object> }} input.current from createCurrentScoringCollector
 * @param {{ next: number, counts: object }} [input.resume] the last step of a replay with the same input
 * @param {object[]} [input.titles] for tests, like the next two: the titles with other folds
 * @param {number} [input.maximumTested]
 * @param {number} [input.stepTitles]
 * @returns {AsyncGenerator<{ next: number, total: number, counts: object }, { report: object } | { limit: string }>}
 *   `limit` when the libraries hold more than the learner accepts
 */
export async function* replayLibraryContents({ mediaType, libraryIds, entries, descriptions, answerRows = [], policies = [],
  current = { items: [], requests: new Map() }, resume = null, titles = collectReplayTitles(entries), maximumTested, stepTitles = TITLES_PER_STEP }) {
  const { sizes, tested } = chooseTestedTitles(titles, { maximum: maximumTested });
  const answers = readOperatorAnswers(answerRows, titles, { libraryIds, mediaType });
  const chosen = [...answers?.values() ?? []].map(({ libraryId }) => libraryId);
  const alternatives = { largestLibrary: [...sizes].sort(([a, inA], [b, inB]) => inB - inA || a - b)[0]?.[0] ?? null,
    earlierAnswers: mostOften(chosen) };

  const inTest = new Set(tested.map(({ key }) => key));
  const work = [...tested, ...titles.filter(({ key }) => answers?.has(key) && !inTest.has(key))].sort((a, b) => a.fold - b.fold);
  const scorer = createTitleScorer({ entries, titles, libraryIds, mediaType, descriptions });
  if (!resume) {
    // A requested title is scored with all of them, but a fold leaves a fifth out and could stay within the limit.
    const { limit } = learnLibraryContents({ entries, libraryIds, mediaType });
    if (limit) return { limit };
  }
  let findCurrentLeader = null;
  const counts = resume?.counts ?? createReplayCounts();

  async function compareWithCurrentScoring(title) {
    const request = current.requests.get(title.key);
    if (!request || !title.common || !policies?.length || counts.current.failed) return;
    const { ranking: [{ libraryId }] } = scorer.scoreWithoutSimilarTitles(title);
    try {
      findCurrentLeader ??= createCurrentScoring({ policies, items: current.items, libraryIds, mediaType,
        folds: new Map(titles.map(({ key, fold }) => [key, fold])) });
      countComparedTitle(counts, title, await findCurrentLeader(request, title.fold), libraryId);
    }
    // The current scoring is only compared with here. A test of the contents score is worth having without it.
    catch { counts.current.failed = true; }
  }

  for (let next = resume?.next ?? 0; next < work.length; next++) {
    const title = work[next];
    const similarTitles = scorer.findSimilarTitles(title);
    const result = scorer.score(title, similarTitles);
    if (result.limit) return { limit: result.limit };
    if (inTest.has(title.key)) {
      countReplayedTitle(counts, title, result, alternatives);
      if (title.common && hasComparableCategory(result)) {
        countCategoryTitle(counts, title, result.ranking[0].libraryId, scorer.scoreWithoutCategory(title, similarTitles).ranking[0].libraryId);
      }
      await compareWithCurrentScoring(title);
    }
    const answer = answers?.get(title.key);
    if (answer) {
      countOperatorAnswer(counts, answer, { contents: result.ranking[0].libraryId, largestLibrary: alternatives.largestLibrary,
        earlierAnswers: mostOften(chosen.toSpliced(chosen.indexOf(answer.libraryId), 1)) });
    }
    if ((next + 1) % stepTitles === 0) yield { next: next + 1, total: work.length, counts };
  }
  return { report: buildReplayReport({ mediaType, libraryIds, titles, tested, sizes, descriptions, alternatives, counts,
    answersReadable: answers !== null, policies }) };
}
