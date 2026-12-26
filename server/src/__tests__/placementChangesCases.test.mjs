/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import { createMockModule, createNamedMockModule } from './helpers/mockFactory.mjs';

/*
 * Single cases beside the counts in placementChangesDeclaredRules.test.mjs and placementChangesPresetRules.test.mjs:
 * the changes with the update that no threshold explains, every row of the decision table, and every way that a
 * request can take.
 */

const opened = { database: null };
const query = (...args) => opened.database.query(...args);
const quiet = { debug() {}, info() {}, async warn() {}, async error() {} };
jest.unstable_mockModule('../utils/logger.mjs', () => createMockModule({ createLogger: () => quiet, setLoggerDb() {} }));
jest.unstable_mockModule('../config/database.mjs', () => createNamedMockModule('pool', { query, withTransaction: callback => callback({ query }) }));

const { PATHS } = await import('./fixtures/placementChangeDecisions.mjs');
const { OTHER_ROWS } = await import('./fixtures/placementChangeExpectations.mjs');
const { REQUEST_KIND_IDS } = await import('./fixtures/placementChangeInstallation.mjs');
const {
  THRESHOLDS, byContents, comparePaths, decideWith, isNew, isPlaced, list, openInstallation, testInstallation,
} = await import('./fixtures/placementChangeMeasurement.mjs');

/** Far more than a test takes: one with coverage on a busy computer is several times slower. */
const TIME_LIMIT_MS = 240_000;
const WITH_LIMITS = ['different_contents', 7, 'declared'], WITH_PRESETS = ['different_contents', 19, 'presets'];

const open = (installation, path) => openInstallation(installation, { path, onOpen: (database) => { opened.database = database; } });
/** Closes the installation also when a check in between fails. */
async function withTested(installation, check, path) {
  const tested = await testInstallation(open(installation, path));
  try { return await check(tested); } finally { await tested.runner.close(); }
}
const expectAsInTheTable = decided => expect(list(decided.filter(({ on, expected }) => on.placed !== expected.placed))).toEqual([]);

describe('with nothing turned on', () => {
  test('a score below 70 is asked on every path, whatever Settings and the policy say', async () => {
    const outcomes = await comparePaths(open(WITH_LIMITS), { policy: 60, settings: '60' });
    const changed = outcomes.filter(({ before, after }) => before.placed !== after.placed);
    expect(changed.length).toBeGreaterThan(0);
    // The queue asked about them before as well.
    expect(changed.filter(({ isQueued }) => isQueued)).toEqual([]);
    for (const { before, after } of changed) {
      expect(isPlaced(before)).toBe(true);
      expect(after).toMatchObject({ placed: null, reason: 'low_confidence' });
      expect(after.score).toBeLessThan(70);
    }
  }, TIME_LIMIT_MS);

  test.each([null, 'high'])('with %j in Settings, a title from an assigned media-server library is placed, and every title with a score is asked', async (settings) => {
    const outcomes = await comparePaths(open(WITH_LIMITS), { policy: 85, settings });
    const appeared = outcomes.filter(({ before, after }) => !isPlaced(before) && isPlaced(after));
    expect(appeared.map(({ kind, isQueued, hasAiProvider, before }) => [kind, isQueued, hasAiProvider, before.reason]))
      .toEqual(Array(8).fill([REQUEST_KIND_IDS.ASSIGNED, true, false, 'automatic_threshold_unknown']));

    const disappeared = outcomes.filter(({ before, after }) => isPlaced(before) && !isPlaced(after));
    expect(new Set(disappeared.map(({ kind, after }) => `${kind}: ${after.reason}`))).toEqual(new Set(['new: automatic_threshold_unknown']));
    expect(outcomes.filter(outcome => isNew(outcome) && isPlaced(outcome.after))).toEqual([]);
  }, TIME_LIMIT_MS);

  test('no other threshold places a title that was asked before', async () => {
    const installation = open(['split_by_rating', 7, 'declared']);
    for (const policy of [0, 60, 80, 95]) for (const settings of ['1', '60', '85', '100']) {
      const outcomes = await comparePaths(installation, { policy, settings });
      expect(outcomes.filter(({ before, after }) => isPlaced(after) && after.placed !== before.placed)).toEqual([]);
    }
  }, TIME_LIMIT_MS);

  test('the requests are placed and asked for every reason that the thresholds meet', async () => {
    const installation = open(WITH_LIMITS);
    for (const thresholds of [THRESHOLDS.settingsAbove, THRESHOLDS.policyBelow]) {
      const outcomes = await comparePaths(installation, thresholds), changed = outcomes.filter(({ before, after }) => before.placed !== after.placed);
      expect(new Set(changed.map(({ before }) => before.reason))).toEqual(new Set(['policy_auto', 'policy_threshold_met']));
      expect(new Set(changed.map(({ isQueued, hasAiProvider }) => `${isQueued} ${hasAiProvider}`)).size).toBe(3);
      expect([...new Set(outcomes.map(({ after }) => after.reason))].sort()).toEqual(['already_in_library', 'below_automatic_threshold',
        'hard_limit_unreadable', 'no_library', 'not_final', 'policy_auto', 'policy_threshold_met', 'remembered_placement']);
      expect(outcomes.some(({ after }) => after.method.startsWith('ai_'))).toBe(true);
      expect(outcomes.some(({ after }) => after.isRecovery)).toBe(true);
    }
  }, TIME_LIMIT_MS);
});

describe('with placement from contents turned on', () => {
  test('every row of the table is right, also when only one library is on, or some are on that do not pass', async () => {
    const rows = new Set();
    const decide = async (tested, switchedOn) => {
      const decided = await decideWith(tested, switchedOn);
      expectAsInTheTable(decided);
      for (const { expected } of decided) rows.add(String(expected.row));
    };
    for (const installation of [WITH_PRESETS, WITH_LIMITS, ['split_by_rating', 7, 'declared'], ['split_by_language', 7, 'declared']]) {
      await withTested(installation, async (tested) => {
        for (const switchedOn of [...tested.passing.map(id => [id]), tested.runner.libraryIds]) await decide(tested, switchedOn);
        if (installation !== WITH_PRESETS) return;
        tested.runner.setComparison(false);
        await decide(tested, tested.passing);
      });
    }
    expect([...rows].sort()).toEqual([...Array.from({ length: 13 }, (_, index) => String(index + 1)), ...Object.values(OTHER_ROWS)].sort());
  }, TIME_LIMIT_MS);

  test('it makes no difference which way a request takes', async () => {
    const ways = [];
    for (const path of PATHS) {
      ways.push(await withTested(WITH_PRESETS, async (tested) => {
        const decided = await decideWith(tested, tested.passing);
        expectAsInTheTable(decided);
        expect(byContents(decided).length).toBeGreaterThan(100);
        return list(decided);
      }, path));
    }
    const [queued, queuedAlone, direct, directAlone] = ways;
    expect(direct).toEqual(queued);
    expect(directAlone).toEqual(queuedAlone);
    // A title whose AI provider did not answer waits for that first. Everything else is the same without a provider.
    const isStopped = ({ expected }) => expected.row === OTHER_ROWS.STOPPED;
    expect(queuedAlone.filter((_, index) => !isStopped(queued[index]))).toEqual(queued.filter(outcome => !isStopped(outcome)));
  }, TIME_LIMIT_MS);

  test('"Ask me before every placement" places nothing when current scoring asks about every title as well', async () => {
    const installation = open(WITH_LIMITS);
    installation.runner.state.asksAlways = true;
    const tested = await testInstallation(installation), decided = await decideWith(tested, tested.passing);
    await tested.runner.close();
    expect(decided.filter(({ expected }) => isPlaced(expected)).length).toBeGreaterThan(0);
    expect(list(decided.filter(({ on }) => isPlaced(on)))).toEqual([]);
  }, TIME_LIMIT_MS);
});
