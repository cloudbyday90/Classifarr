/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeAll, describe, expect, test } from '@jest/globals';
import { OTHER_ROWS } from './placementChangeExpectations.mjs';
import { MEASURED_INSTALLATIONS, REQUEST_KIND_IDS } from './placementChangeInstallation.mjs';
import {
  THRESHOLDS, addUp, byContents, countEach, countPlacements, formatShare, isNew, isPlaced, isRight, list, measureInstallation, printTableRow,
} from './placementChangeMeasurement.mjs';

/** Far more than a test takes: one with coverage on a busy computer is several times slower. */
const TIME_LIMIT_MS = 240_000;
const REQUESTS = 300;
/** What the test of a library shows at least before the library can be turned on. */
const PROMISED_SHARE = 0.95;
const SAME_CONTENTS = new Set(['same_contents_halves', 'same_contents_80_20', 'different_contents_each_halved', 'twins']);

/** A queued title without an AI provider was the only one that the value of Settings counted for. */
const countedBefore = ({ isQueued, hasAiProvider }) => isQueued && !hasAiProvider;
const isDirect = ({ isQueued, hasAiProvider }) => !isQueued && !hasAiProvider;
const countNew = (outcomes, side) => outcomes.filter(outcome => isNew(outcome) && isPlaced(outcome[side])).length;
/** Where each title goes is what counts here; the reason that is shown for a question has its own tests. */
const expectAsInTheTable = decided => expect(list(decided.filter(({ on, expected }) => on.placed !== expected.placed))).toEqual([]);

function expectOnlyThresholdsToAsk(outcomes, { policy, settings }) {
  const changed = outcomes.filter(({ before, after }) => before.placed !== after.placed), needed = Math.max(policy, Number(settings));
  // Fewer placements only, and only of titles whose score lies between the two thresholds.
  const isExplained = ({ before, after, ...path }) => !countedBefore(path) && isPlaced(before) && !isPlaced(after) &&
    after.reason === 'below_automatic_threshold' && after.score >= policy && after.score < needed;
  expect(changed.filter(outcome => !isExplained(outcome))).toEqual([]);
  if (needed === policy) expect(changed).toEqual([]);

  // Nobody turned anything on, so nothing was compared with the libraries.
  expect(outcomes.filter(({ after }) => after.isCompared)).toEqual([]);
  // A title that is known needs no score: only one that a library holds already is not sent.
  expect(outcomes.filter(({ kind, after }) => !isNew({ kind }) && isPlaced(after) === (kind === REQUEST_KIND_IDS.HELD))).toEqual([]);
}

/**
 * The tests of every generated installation with one kind of rules. It takes a while for each, so every kind has a file.
 *
 * @param {string} rules one of RULE_KIND_IDS
 * @param {{ onOpen: (database: object) => void }} options
 */
export function describePlacementChanges(rules, { onOpen }) {
  const installations = MEASURED_INSTALLATIONS.filter(([, , kind]) => kind === rules), measurements = new Map();
  /** Each is measured once, whichever test needs it first. */
  const measure = (...installation) => {
    const name = installation.join();
    if (!measurements.has(name)) measurements.set(name, measureInstallation(installation, { onOpen }));
    return measurements.get(name);
  };
  const measureAll = async () => {
    const found = [];
    for (const installation of installations) found.push(await measure(...installation));
    return found;
  };

  describe('with nothing turned on', () => {
    beforeAll(() => printTableRow(['installation', 'seed', 'rules', ...Object.values(THRESHOLDS).map(({ policy, settings }) =>
      `policy ${policy}, Settings ${settings}: before / before, queued without AI / after`)]));

    test.each(installations)('%s, seed %i, %s rules: only a threshold that counts now asks about more titles', async (...installation) => {
      const { switchedOff } = await measure(...installation), counts = [];
      for (const [key, thresholds] of Object.entries(THRESHOLDS)) {
        const outcomes = switchedOff[key];
        expect(outcomes.filter(outcome => isNew(outcome) && isDirect(outcome))).toHaveLength(REQUESTS);
        expectOnlyThresholdsToAsk(outcomes, thresholds);
        counts.push([countNew(outcomes.filter(isDirect), 'before'), countNew(outcomes.filter(countedBefore), 'before'), countNew(outcomes.filter(isDirect), 'after')]);
      }
      printTableRow([...installation, ...counts.map(count => count.join(' / '))]);
    }, TIME_LIMIT_MS);
  });

  describe('with placement from contents turned on for every library whose test passes', () => {
    beforeAll(() => printTableRow(['installation', 'seed', 'rules', 'turned on', 'placed before (own library)', 'after, nothing turned on', 'after, turned on',
      'by contents', 'was wrong, now asked', 'was right, now asked', 'asked by reason', 'requests by row of the table']));

    test.each(installations)('%s, seed %i, %s rules: every title goes where the table says', async (...installation) => {
      const { decided, passing, libraries } = await measure(...installation);
      expectAsInTheTable(decided);
      expect(list(decided.filter(({ before, off }) => before.placed !== off.placed))).toEqual([]);
      // What is known about a title already is not decided again.
      expect(list(decided.filter(outcome => !isNew(outcome) && outcome.on.placed !== outcome.off.placed))).toEqual([]);
      // Only into a library that was turned on, and only with the share that it needs.
      expect(list(byContents(decided).filter(({ on, needed }) => !passing.includes(on.placed) || !(needed >= 85) || on.confidence < needed))).toEqual([]);

      const lost = decided.filter(({ off, on }) => isPlaced(off) && !isPlaced(on));
      printTableRow([...installation, `${passing.length} of ${libraries}`, ...['before', 'off', 'on'].map(side => formatShare(countPlacements(decided, side))),
        formatShare(countPlacements(byContents(decided), 'on')), lost.filter(outcome => !isRight(outcome, outcome.off)).length, lost.filter(outcome => isRight(outcome, outcome.off)).length,
        countEach(decided.filter(outcome => isNew(outcome) && !isPlaced(outcome.on)).map(({ on }) => on.asked)), countEach(decided.map(({ expected }) => expected.row))]);
    }, TIME_LIMIT_MS);

    test('what is placed by contents is in the title\'s own library as often as the test of a library promises', async () => {
      const all = await measureAll(), counts = all.map(({ decided }) => countPlacements(byContents(decided), 'on')), total = addUp(counts);
      expect(total.placed).toBeGreaterThan(200);
      expect(total.right / total.placed).toBeGreaterThanOrEqual(PROMISED_SHARE);
      // Those of one installation can be worse by chance, but not by more than three standard deviations.
      for (const { placed, right } of counts) {
        expect(placed - right).toBeLessThanOrEqual((1 - PROMISED_SHARE) * placed + 3 * Math.sqrt(PROMISED_SHARE * (1 - PROMISED_SHARE) * placed));
      }
      const [off, on] = ['off', 'on'].map(side => addUp(all.map(({ decided }) => countPlacements(decided, side))));
      expect(on.right / on.placed).toBeGreaterThan(off.right / off.placed);
      printTableRow(['all installations', '', rules, '', formatShare(off), formatShare(off), formatShare(on), formatShare(total)]);
    }, TIME_LIMIT_MS);

    test('"Ask me before every placement" leaves nothing to be placed', async () => {
      for (const { decided } of await measureAll()) expect(list(decided.filter(({ alwaysAsked }) => isPlaced(alwaysAsked)))).toEqual([]);
    }, TIME_LIMIT_MS);

    test('a paused library receives nothing by a score, and the others receive what they did', async () => {
      let held = 0;
      for (const { decided, paused } of await measureAll()) {
        const isHeld = ({ on, kind }) => on.placed === paused && on.reason !== 'remembered_placement' && kind !== REQUEST_KIND_IDS.HELD;
        for (const outcome of decided) {
          const { on, whilePaused } = outcome;
          expect(whilePaused).toEqual(isPlaced(on) && isHeld(outcome) ? { placed: null, reason: 'library_paused' } : { placed: on.placed, reason: on.reason });
        }
        held += decided.filter(outcome => isPlaced(outcome.on) && isHeld(outcome)).length;
      }
      expect(held).toBeGreaterThan(200);
    }, TIME_LIMIT_MS);

    test('without an answer from the comparison nothing is placed by contents, and a title for a library that is in use is asked', async () => {
      const isWithoutChoice = ({ expected }) => expected.row === OTHER_ROWS.ONLY_POSSIBLE;
      let asked = 0;
      for (const { withoutComparison } of await measureAll()) {
        expectAsInTheTable(withoutComparison);
        expect(list(byContents(withoutComparison))).toEqual([]);
        expect(list(withoutComparison.filter(outcome => !isPlaced(outcome.off) && isPlaced(outcome.on) && !isWithoutChoice(outcome)))).toEqual([]);
        const intoUsed = withoutComparison.filter(outcome => isNew(outcome) && outcome.chosenInUse && !isWithoutChoice(outcome));
        expect(list(intoUsed.filter(({ on }) => isPlaced(on)))).toEqual([]);
        asked += intoUsed.length;
      }
      expect(asked).toBeGreaterThan(100);
    }, TIME_LIMIT_MS);

    test.each(installations.filter(([setup]) => SAME_CONTENTS.has(setup)))('%s, seed %i, %s rules: libraries with the same contents cannot be turned on, and nothing changes',
      async (...installation) => {
        const { decided, passing } = await measure(...installation);
        expect(passing).toEqual([]);
        expect(list(decided.filter(({ before, on }) => before.placed !== on.placed))).toEqual([]);
      }, TIME_LIMIT_MS);
  });
}
