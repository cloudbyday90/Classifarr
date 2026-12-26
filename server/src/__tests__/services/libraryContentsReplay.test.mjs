/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeAll, describe, expect, jest, test } from '@jest/globals';
import { replayLibraryContents } from '../../services/libraryContentsReplay.mjs';
import { readReplayReport } from '../../services/libraryContentsReplayReport.mjs';
import { chooseTestedTitles, collectReplayTitles } from '../../services/libraryContentsReplaySample.mjs';
import { countAtLevels, findWeaknesses } from '../../services/libraryContentsStrength.mjs';
import { learnLibraryContents } from '../../services/libraryContentsProfiles.mjs';
import { CONTENTS_FIELDS, projectRequestContents } from '../../services/libraryContentsProjection.mjs';
import { findPairWeaknesses } from '../../services/libraryContentsReplayCounts.mjs';
import { SMALL_LIBRARY_ITEMS } from '../../services/libraryContentsScore.mjs';
import { findPairLevel } from '../../services/libraryTieRules.mjs';
import { GENERATED_SETUPS } from '../fixtures/generatedInstallations.mjs';
import { isRight, judgeReplay, learnFromReplay, replayInstallation, rescoreReplay, shareRight } from '../fixtures/libraryContentsReplay.mjs';
import { MODEL } from '../fixtures/libraryContentsDatabase.mjs';
import { finishReplay, toReplayInput } from '../fixtures/libraryContentsReplayInput.mjs';

// Whole installations are scored twice here, which is all calculation: no test waits for anything.
jest.setTimeout(60_000);

/** The replay in memory deals the titles out in turn. */
const dealtInTurn = entries => collectReplayTitles(entries).map((title, index) => ({ ...title, fold: index % 5 }));
const replay = async (installation, mediaType, options = {}) => {
  const input = toReplayInput(installation, mediaType);
  return finishReplay(replayLibraryContents({ ...input, titles: dealtInTurn(input.entries), ...options }));
};

/** As jsonb gives it back: the keys of an object by length, then by letter. */
const throughDatabase = value => JSON.parse(JSON.stringify(value), (_key, part) => (part === null || typeof part !== 'object' || Array.isArray(part) ? part
  : Object.fromEntries(Object.entries(part).sort(([a], [b]) => a.length - b.length || (a < b ? -1 : 1)))));

/** Whether the fields and the similar titles speak for the first library rather than for the other one. */
function favours(first, other) {
  const lead = (...terms) => terms.reduce((sum, term) => sum + (first.contributions[term] ?? 0) - (other.contributions[term] ?? 0), 0);
  return first.contributions.neighborShare === null ? CONTENTS_FIELDS.filter(field => lead(field) > 0).length >= 2
    : lead(...CONTENTS_FIELDS) > 0 && lead('neighborMax', 'neighborShare') > 0;
}

/** The levels of a pair, counted title by title: those that belong to one of the two as far as the evidence goes. */
function countPairLevels(outcomes, libraryIds) {
  return countAtLevels(outcomes.filter(({ result: { status, failed, candidates } }) => {
    const [first, second, ...others] = candidates;
    return status === 'scored' && failed.length === 0 && [first, second].every(({ libraryId, itemCount }) => libraryIds.includes(libraryId) && itemCount >= SMALL_LIBRARY_ITEMS) &&
      others.every(({ itemCount, score }) => itemCount >= SMALL_LIBRARY_ITEMS || score < 5) && (others.length === 0 || favours(first, others[0]));
  }).map(({ title, result: { candidates: [first, second] } }) => ({ score: Math.round((first.score + second.score) * 1e4) / 1e4,
    agreed: title.libraryIds.some(id => libraryIds.includes(id)) })));
}

describe('the self-check and the replay in memory', () => {
  test.each(Object.keys(GENERATED_SETUPS))('agree on %s', async (setup) => {
    const installation = GENERATED_SETUPS[setup](11);
    const expected = replayInstallation(installation);
    for (const mediaType of new Set(installation.titles.map(title => title.mediaType))) {
      const outcomes = expected.filter(({ title }) => title.mediaType === mediaType);
      const { report } = await replay(installation, mediaType);
      expect(readReplayReport(JSON.parse(JSON.stringify(report)))).toEqual(report);

      expect(report.contents.titles).toBe(outcomes.length);
      expect(report.contents.right / outcomes.length).toBe(shareRight(outcomes));
      const strong = judgeReplay(outcomes).filter(({ match }) => match.strong);
      expect(report.strong).toEqual({ titles: strong.length, right: strong.filter(isRight).length });

      const compared = outcomes.filter(({ result: { missing, failed, unusable } }) => ![...missing, ...failed, ...unusable].includes('category'));
      const without = rescoreReplay(compared, ({ contents }) => ({ contents: { ...contents, category: [] } }));
      const count = check => compared.filter((outcome, index) => check(isRight(outcome), isRight(without[index]))).length;
      expect(report.categories).toEqual({ titles: compared.length, right: count(right => right), rightWithout: count((_, right) => right),
        gained: count((right, rightWithout) => right && !rightWithout), lost: count((right, rightWithout) => !right && rightWithout) });

      const { pairs } = learnFromReplay(outcomes);
      expect(new Map(report.pairs.map(pair => [pair.libraryIds.join(':'), pair])).size).toBe(pairs.size);
      for (const { libraryIds: [left, right], titles, correct } of report.pairs) {
        const sides = pairs.get(`${left}:${right}`);
        expect([sides.get(left), sides.get(right)]).toEqual(titles.map((count, side) => ({ titles: count, correct: correct[side] })));
      }
      for (const { libraryId, levels } of report.libraries) {
        expect(levels).toEqual(countAtLevels(outcomes
          .filter(({ result }) => result.ranking[0].libraryId === libraryId && findWeaknesses(result).length === 0)
          .map(outcome => ({ score: outcome.result.ranking[0].score, agreed: isRight(outcome) }))));
      }

      const alike = report.pairs.filter(({ separable }) => !separable)
        .map(({ libraryIds }) => ({ libraryIds, titles: outcomes.filter(({ title }) => title.libraryIds.some(id => libraryIds.includes(id))).length,
          levels: countPairLevels(outcomes, libraryIds) }));
      expect(report.pairLevels).toEqual(alike.filter(({ levels }) => levels[0].titles > 0));
    }
  });
});

describe('two libraries together', () => {
  const [halves, pairs, different, small] = ['same_contents_halves', 'different_contents_each_halved', 'different_contents', 'new_5_per_library'].map(setup => GENERATED_SETUPS[setup](7));

  test('are sure to hold a title that neither of them is sure to hold alone', async () => {
    const { report } = await replay(halves);
    expect(report.libraries.map(({ verified }) => verified.level)).toEqual([null, null]);
    expect(findPairLevel(report, 1, 2)).toBe(85);
    expect(report.pairLevels).toEqual([{ libraryIds: [1, 2], titles: 900, levels: [85, 90, 95, 98, 99].map(level => ({ level, titles: expect.any(Number), agreed: expect.any(Number) })) }]);
    expect(report.pairLevels[0].levels[0]).toEqual({ level: 85, titles: 900, agreed: 900 });
  });

  test('are counted only when they cannot be told apart', async () => {
    const { report } = await replay(pairs);
    expect(report.pairLevels.length).toBeGreaterThan(0);
    for (const { libraryIds } of report.pairLevels) expect(report.pairs.find(pair => pair.libraryIds.join() === libraryIds.join()).separable).toBe(false);
    expect((await replay(different)).report.pairLevels).toEqual([]);
  });

  test('have no level while they have too few titles', async () => {
    const { report } = await replay(small);
    expect(report.pairs.some(({ separable }) => !separable)).toBe(true);
    expect(report.pairLevels).toEqual([]);
  });

  test('are judged like one library, against the third', () => {
    const neighbours = (share, count) => ({ ...Object.fromEntries(CONTENTS_FIELDS.map(field => [field, share])), neighborMax: share, neighborShare: count });
    const candidate = (libraryId, score, share, itemCount = 200) => ({ libraryId, score, itemCount, contributions: neighbours(share, share) });
    const result = (...candidates) => ({ status: 'scored', failed: [], candidates });
    expect(findPairWeaknesses(result(candidate(1, 48, 1), candidate(2, 45, 1), candidate(3, 7, 0)))).toEqual([]);
    expect(findPairWeaknesses(result(candidate(1, 50, 1), candidate(2, 50, 1)))).toEqual([]);
    expect(findPairWeaknesses(result(candidate(1, 44, 1), candidate(2, 40, 1), candidate(3, 16, 0)))).toEqual(['below_floor']);
    expect(findPairWeaknesses(result(candidate(1, 48, 1), candidate(2, 45, 1, 5), candidate(3, 7, 0)))).toEqual(['small_library']);
    expect(findPairWeaknesses(result(candidate(1, 48, 1), candidate(2, 45, 1), candidate(3, 7, 0, 5)))).toEqual(['small_competitor']);
    expect(findPairWeaknesses(result(candidate(1, 48, 1), candidate(2, 45, 1), candidate(3, 7, 2)))).toEqual(['evidence_disagrees']);
    expect(findPairWeaknesses(result(candidate(1, 100, 1)))).toEqual(['one_candidate']);
    expect(findPairWeaknesses({ ...result(candidate(1, 50, 1), candidate(2, 50, 1)), failed: ['similar_titles'] })).toEqual(['source_failed']);
    expect(findPairWeaknesses({ ...result(candidate(1, 50, 1), candidate(2, 50, 1)), status: 'too_little' })).toEqual(['too_little_evidence']);
  });
});

describe('a replay', () => {
  const input = toReplayInput(GENERATED_SETUPS.different_contents(5));
  const outcome = change => finishReplay(replayLibraryContents({ ...input, ...change }));
  const answer = (number, selected_library_id, change = {}) => ({ media_type: 'movie', tmdb_id: number, identity_key: null, selected_library_id,
    was_correction: true, origin: 'feedback', observed_at: new Date(), ...change });

  test('that goes on after an interruption ends like one that was not interrupted', async () => {
    const { report } = await outcome({});
    for (const steps of [1, 3]) {
      const interrupted = replayLibraryContents({ ...input, stepTitles: 200 });
      let step;
      for (let count = 0; count < steps; count++) ({ value: step } = await interrupted.next());
      expect(step).toMatchObject({ next: steps * 200, total: report.titles.tested, counts: { tested: steps * 200 } });
      expect((await outcome({ resume: throughDatabase(step) })).report).toEqual(report);
    }
  });

  test('reports the largest library, and which facts the titles lacked', async () => {
    const { report } = await outcome({});
    const [largest] = [...report.libraries].sort((a, b) => b.titles - a.titles);
    expect(report.alternatives).toEqual({ largestLibrary: { libraryId: largest.libraryId, titles: report.titles.total, right: largest.titles,
      averagePerLibrary: 0.25 }, earlierAnswers: null });
    expect(report.operatorAnswers).toEqual({ status: 'none', kinds: {} });
    const lacking = input.entries.filter(({ contents }) => contents.keywords.length === 0).length;
    expect(report.sources.find(({ source }) => source === 'keywords')).toEqual({ source: 'keywords', missing: lacking, failed: 0, unusable: 0 });
    expect(report.bands.map(({ from, to }) => [from, to])).toEqual([[0, 40], [40, 60], [60, 85], [85, 95], [95, 100]]);
  });

  test('shows what categories add exactly as the formula has it, and nothing where no title has one', async () => {
    const installation = GENERATED_SETUPS.same_contents_halves(11);
    const { report } = await replay(installation);
    const leaderWithout = ({ result: { candidates } }) => [...candidates].sort((a, b) =>
      (b.evidence - b.contributions.category) - (a.evidence - a.contributions.category) || a.libraryId - b.libraryId)[0].libraryId;
    const compared = replayInstallation(installation).filter(({ result }) => result.candidates.every(({ contributions }) => contributions.category !== null));
    expect(report.categories).toMatchObject({ titles: compared.length,
      rightWithout: compared.filter(outcome => outcome.title.libraryIds.includes(leaderWithout(outcome))).length });
    expect(report.categories.gained).toBeGreaterThan(0);
    expect(report.categories.lost).toBeGreaterThan(0);

    const uncategorized = input.entries.map(entry => ({ ...entry, contents: { ...entry.contents, category: [] } }));
    const { report: none } = await outcome({ entries: uncategorized });
    expect(none.categories).toEqual({ titles: 0, right: 0, rightWithout: 0, gained: 0, lost: 0 });
    expect(readReplayReport(none)).toEqual(none);
  });

  test('looks for the similar titles of each title once', async () => {
    let looked = 0;
    // The finder starts with the descriptions of the title it is asked about.
    const titles = collectReplayTitles(input.entries);
    const counting = titles.map(title => ({ ...title, get hashes() { looked++; return title.hashes; } }));
    await outcome({ titles: counting });
    const withCategories = looked;
    looked = 0;
    await outcome({ titles: counting.map((title, index) => Object.defineProperties({}, { ...Object.getOwnPropertyDescriptors(title),
      contents: { value: { ...titles[index].contents, category: [] }, enumerable: true } })) });
    expect(looked).toBe(withCategories);
  });

  test('counts operator answers on their own, each compared with the other answers', async () => {
    const numberIn = (libraryId, position) => Number(input.entries.filter(entry => entry.libraryId === libraryId)[position].key.split(':')[1]);
    const answerRows = [answer(numberIn(2, 0), 2), answer(numberIn(2, 1), 2), answer(numberIn(2, 2), 2, { was_correction: false }),
      answer(numberIn(3, 0), 3), answer(999_999, 1)];
    const { report } = await outcome({ answerRows });
    expect(report.operatorAnswers).toEqual({ status: 'scored', kinds: {
      correction: { contents: { titles: 3, right: expect.any(Number) }, largestLibrary: { titles: 3, right: 0 }, earlierAnswers: { titles: 3, right: 2 } },
      confirmation: { contents: { titles: 1, right: expect.any(Number) }, largestLibrary: { titles: 1, right: 0 }, earlierAnswers: { titles: 1, right: 1 } } } });
    expect(report.alternatives.earlierAnswers).toMatchObject({ libraryId: 2, right: report.libraries[1].titles });
    const { report: without } = await outcome({});
    const others = ({ operatorAnswers: _answers, alternatives: { largestLibrary }, ...rest }) => ({ ...rest, largestLibrary });
    expect(others(report)).toEqual(others(without));
  });

  test('says so when the answers cannot be read, and tests the titles all the same', async () => {
    const { report } = await outcome({ answerRows: [{ origin: 'authorized_outcome', authorized_snapshot: null }] });
    expect(report.operatorAnswers).toEqual({ status: 'not_readable', kinds: {} });
    expect(report.contents.titles).toBe(report.titles.total);
  });

  test('without prepared descriptions counts the source as failed and verifies nothing', async () => {
    const { report } = await outcome({ descriptions: { ...input.descriptions, status: 'failed' } });
    const described = new Set(input.entries.filter(({ descriptionHash }) => descriptionHash).map(({ key }) => key)).size;
    expect(report.sources.at(-1)).toEqual({ source: 'similar_titles', missing: report.titles.total - described, failed: described, unusable: 0 });
    expect(report.libraries.map(({ verified }) => verified.status)).toEqual(Array(4).fill('too_few_titles'));
    expect(report.strong).toEqual({ titles: 0, right: 0 });
  });

  test('says which model the descriptions were prepared with, or that there was none', async () => {
    const { report } = await outcome({});
    expect(report.descriptions.representation).toEqual({ model: MODEL.model, digest: MODEL.digest, dimensions: 24 });
    const none = { status: 'available', hashes: [], vectors: new Float32Array(0), dimensions: 0, representation: null };
    const { report: without } = await outcome({ descriptions: none });
    expect(without.descriptions).toMatchObject({ prepared: 0, representation: null });
    expect(readReplayReport(without)).toEqual(without);
  });

  test('reports more content than the learner accepts as a limit', async () => {
    const libraryIds = Array.from({ length: 65 }, (_, index) => index + 1);
    expect(await outcome({ libraryIds })).toEqual({ limit: expect.any(String) });
  });

  test('reports the limit also when the libraries are within it only without the titles of one fold', async () => {
    const contents = projectRequestContents({ media_type: 'movie' });
    const large = Array.from({ length: 260 }, (_, n) => ({ ...input.entries[0], key: `movie:${n + 1}`, libraryId: n % 2 + 1,
      contents: { ...contents, keywords: Array.from({ length: 500 }, (_unused, k) => `word ${n} ${k}`) } }));
    const libraryIds = [1, 2], isOverLimit = entries => learnLibraryContents({ entries, libraryIds, mediaType: 'movie' }).limit !== null;
    expect([isOverLimit(large), isOverLimit(large.slice(52))]).toEqual([true, false]);
    expect(await outcome({ entries: large, libraryIds, titles: dealtInTurn(large), answerRows: [] })).toEqual({ limit: expect.any(String) });
  });

  test('in a large installation adds up only titles of the equal share, and still tests a small library completely', async () => {
    const small = 5;
    const entries = input.entries.map((entry, index) => (index % 45 === 0 ? { ...entry, libraryId: small } : entry));
    const titles = collectReplayTitles(entries);
    const { tested, share } = chooseTestedTitles(titles, { maximum: 300 });
    const { report } = await outcome({ libraryIds: [1, 2, 3, 4, small], entries, maximumTested: 300 });
    expect(share).toBeLessThan(0.4);
    expect(report.titles).toEqual({ total: titles.length, tested: tested.length, comparable: tested.filter(({ common }) => common).length });
    expect(report.contents.titles).toBe(report.titles.comparable);
    expect(report.libraries.at(-1)).toMatchObject({ libraryId: small, titles: 20, tested: 20, small: true });
    expect(readReplayReport(report)).toEqual(report);
  });
});

test('an empty library does not keep the others from strong matches', async () => {
  const input = toReplayInput(GENERATED_SETUPS.different_contents(3));
  const { report } = await finishReplay(replayLibraryContents(input));
  const { report: withEmpty } = await finishReplay(replayLibraryContents({ ...input, libraryIds: [...input.libraryIds, 99] }));
  expect(report.strong.titles).toBeGreaterThan(report.contents.titles * 0.9);
  // As one more candidate it takes a small share of every score, so a few titles fall just below the level.
  expect(withEmpty.strong.titles).toBeGreaterThan(report.strong.titles * 0.95);
  expect(withEmpty.contents).toEqual(report.contents);
  expect(withEmpty.libraries.slice(0, -1).map(({ verified }) => verified.status)).toEqual(report.libraries.map(({ verified }) => verified.status));
  expect(withEmpty.libraries.at(-1)).toMatchObject({ libraryId: 99, titles: 0, small: true, verified: { level: null, status: 'too_few_titles' } });
  expect(withEmpty.pairs.every(({ separable }) => separable)).toBe(true);
});

describe('readReplayReport', () => {
  let report;
  beforeAll(async () => { ({ report } = await finishReplay(replayLibraryContents(toReplayInput(GENERATED_SETUPS.different_contents_each_halved(7))))); });

  test('holds numbers, library IDs and fixed words only', () => {
    const { descriptions: { representation, ...descriptions }, ...others } = report;
    expect(JSON.stringify({ ...others, descriptions })).not.toMatch(/movie:\d|topic|Studio|category-/);
    expect(Object.keys(representation)).toEqual(['model', 'digest', 'dimensions']);
  });

  test.each([
    ['another version', value => { value.version = 'other'; }],
    ['a report from before pairs had levels', value => { value.version = 'library_contents_self_check.v1'; delete value.pairLevels; delete value.descriptions.representation; }],
    ['levels of a pair twice', value => { value.pairLevels.push(value.pairLevels[0]); }],
    ['levels of a pair that is not listed', value => { value.pairLevels[0].libraryIds = [1, 99]; }],
    ['levels of a pair with more agreeing titles than titles', value => { value.pairLevels[0].levels[0].agreed = value.pairLevels[0].levels[0].titles + 1; }],
    ['a pair with more titles than were tested', value => { value.pairLevels[0].titles = value.titles.tested + 1; }],
    ['a pair with fewer titles than were right', value => { value.pairLevels[0].titles = value.pairLevels[0].levels[0].agreed - 1; }],
    ['levels of a pair with a level missing', value => { value.pairLevels[0].levels.pop(); }],
    ['more titles for pairs than were compared', value => { value.pairLevels[0].levels[0].titles = value.titles.comparable + 1; }],
    ['a description model without a digest', value => { value.descriptions.representation.digest = 'unknown'; }],
    ['a description model without dimensions', value => { delete value.descriptions.representation.dimensions; }],
    ['an unknown field', value => { value.title = 'PRIVATE'; }],
    ['more right titles than titles', value => { value.contents.right = value.contents.titles + 1; }],
    ['bands that do not add up', value => { value.bands[4].titles++; }],
    ['a library that is not listed', value => { value.libraries[0].libraryId = 99; }],
    ['another level', value => { value.libraries[0].levels[0].level = 50; }],
    ['a pair twice', value => { value.pairs[1] = value.pairs[0]; }],
    ['a pair with a library that is not listed', value => { value.pairs[0].libraryIds = [1, 99]; }],
    ['more titles with a category than there can be', value => { value.categories.titles++; }],
    ['categories that do not add up', value => { value.categories.gained++; }],
    ['a report from before categories were counted', value => { delete value.categories; }],
    ['an unknown reason', value => { value.currentScoring.reason = 'PRIVATE'; }],
    ['libraries out of order', value => { value.libraryIds.reverse(); }],
  ])('refuses %s', (_, change) => {
    const value = structuredClone(report);
    change(value);
    expect(readReplayReport(value)).toBeNull();
  });

  test('works out the levels and pairs from the counts', () => {
    const value = structuredClone(report);
    value.libraries[0].verified = { level: 85, status: 'verified' };
    value.pairs[0].separable = !value.pairs[0].separable;
    expect(readReplayReport(value)).toEqual(report);
  });

  test('leaves out the levels of a pair that can be told apart now', () => {
    const value = structuredClone(report);
    const [{ libraryIds }, ...others] = value.pairLevels;
    const pair = value.pairs.find(entry => entry.libraryIds.join() === libraryIds.join());
    pair.correct = [...pair.titles];
    expect(readReplayReport(value).pairLevels).toEqual(others);
  });

  test('refuses anything that is not a report', () => {
    for (const value of [null, undefined, [], 'text', {}]) expect(readReplayReport(value)).toBeNull();
  });
});
