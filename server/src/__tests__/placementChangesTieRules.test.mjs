/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeAll, describe, expect, jest, test } from '@jest/globals';
import { createMockModule, createNamedMockModule } from './helpers/mockFactory.mjs';

/*
 * Counts what an operator's rules for two libraries with the same contents change, for generated installations whose
 * libraries hold the same. Set PLACEMENT_CHANGE_TABLE=1 to see the counts.
 */

const opened = { database: null };
const query = (...args) => opened.database.query(...args);
const quiet = { debug() {}, info() {}, async warn() {}, async error() {} };
jest.unstable_mockModule('../utils/logger.mjs', () => createMockModule({ createLogger: () => quiet, setLoggerDb() {} }));
jest.unstable_mockModule('../config/database.mjs', () => createNamedMockModule('pool', { query, withTransaction: callback => callback({ query }) }));

const { TIE_ROWS } = await import('./fixtures/placementChangeExpectations.mjs');
const { REQUEST_KIND_IDS } = await import('./fixtures/placementChangeInstallation.mjs');
const {
  addUp, countEach, countPlacements, decideWith, formatShare, isNew, isPlaced, list, openInstallation, printTableRow, testInstallation,
} = await import('./fixtures/placementChangeMeasurement.mjs');

/** Far more than a test takes: one with coverage on a busy computer is several times slower. */
const TIME_LIMIT_MS = 240_000;
const PROMISED_SHARE = 0.95;
const QUALITIES = ['4k', 'standard', 'unknown'];
/** Two libraries that hold the same, and four kinds of titles that are each divided over two libraries. */
const INSTALLATIONS = [['same_contents_80_20', 7, 'declared'], ['same_contents_80_20', 19, 'presets'],
  ['twins', 19, 'presets'], ['different_contents_each_halved', 7, 'declared'], ['different_contents_each_halved', 19, 'presets']];

/** One rule for every pair that the test could not tell apart. */
function setRules({ runner }, rule) {
  const alike = [...runner.state.reports.values()].flatMap(({ pairs }) => pairs).filter(({ separable }) => !separable);
  runner.state.tieRules = alike.map(({ libraryIds }, index) => {
    const [first, second] = libraryIds.toSorted((a, b) => a - b);
    return { id: `00000000-0000-7000-8000-${String(index).padStart(12, '0')}`, first_library_id: first, second_library_id: second, rule, chosen_library_id: second };
  });
  return runner.state.tieRules;
}

const open = installation => testInstallation(openInstallation(installation, { onOpen: (database) => { opened.database = database; } }));
const onlyChosen = (ids, rules) => ids.filter(id => rules.some(({ chosen_library_id: chosen }) => chosen === id));
/** Each kind of rule with every library turned on that it lets in, and one with only the library that it chooses for 4K. */
const SELECTIONS = [['by_request_quality', ids => ids], ['always', ids => ids], ['by_request_quality', onlyChosen]];

/** Decides every request with each of these. A request says 4K, standard or nothing, in turn. */
async function measure(installation) {
  const tested = await open(installation), results = [];
  try {
    for (const [rule, select] of SELECTIONS) {
      const rules = setRules(tested, rule), states = await tested.runner.readStates();
      const passing = [...states].filter(([, { canEnable }]) => canEnable).map(([id]) => id), switchedOn = select(passing, rules);
      const decided = await decideWith(tested, switchedOn, { qualityOf: index => QUALITIES[index % QUALITIES.length] });
      const placed = decided.filter(({ on }) => on.reason === 'library_tie_rule')
        .map(outcome => ({ ...outcome, tieRule: rules.find(({ first_library_id: a, second_library_id: b }) => [a, b].includes(outcome.on.placed)) }));
      const fresh = placed.filter(isNew), isOfPair = ({ own, tieRule }) => own.includes(tieRule.first_library_id) || own.includes(tieRule.second_library_id);
      results.push({ rule, rules, passing, switchedOn, decided, placed, counts: { placed: fresh.length, right: fresh.filter(isOfPair).length }, libraries: tested.libraries.length });
    }
  } finally { await tested.runner.close(); }
  return results;
}
const measurements = new Map();
/** Each is measured once, whichever test needs it first. */
function measureOnce(installation) {
  const name = installation.join();
  if (!measurements.has(name)) measurements.set(name, measure(installation));
  return measurements.get(name);
}

describe('a rule for two libraries that hold the same', () => {
  beforeAll(() => printTableRow(['installation', 'seed', 'rules', 'rule', 'turned on', 'placed before (own library)', 'placed after (own library)',
    'by the rule (belongs to one of its two libraries)', 'by the rule, known titles', 'asked by reason', 'requests by row of the table']));

  test.each(INSTALLATIONS)('%s, seed %i, %s rules: decides only within its two libraries, by what the request says', async (...installation) => {
    for (const { rule, rules, passing, switchedOn, decided, placed, counts, libraries } of await measureOnce(installation)) {
      expect(rules.length).toBeGreaterThan(0);
      expect(list(decided.filter(({ on, expected }) => on.placed !== expected.placed))).toEqual([]);
      for (const { quality, on, tieRule: { first_library_id: first, chosen_library_id: chosen } } of placed) {
        expect(on.placed).toBe(rule === 'always' || quality === '4k' ? chosen : first);
        expect(switchedOn).toContain(on.placed);
        if (rule === 'by_request_quality') expect(quality).not.toBe('unknown');
      }
      // Only a request for 4K can change where a known title goes.
      expect(list(decided.filter(({ kind, quality, off, on }) => !isNew({ kind }) && quality !== '4k' && off.placed !== on.placed))).toEqual([]);
      printTableRow([...installation, rule, `${switchedOn.length} of ${passing.length} that pass, ${libraries} in all`, formatShare(countPlacements(decided, 'off')),
        formatShare(countPlacements(decided, 'on')), formatShare(counts), placed.length - counts.placed,
        countEach(decided.filter(outcome => isNew(outcome) && !isPlaced(outcome.on)).map(({ on }) => on.asked)), countEach(decided.map(({ expected }) => expected.row))]);
    }
  }, TIME_LIMIT_MS);

  test('what a rule places belongs to one of its two libraries as often as the test of the two promises', async () => {
    const results = [];
    for (const installation of INSTALLATIONS) results.push(...await measureOnce(installation));
    const total = addUp(results.map(({ counts }) => counts)), rows = new Set(results.flatMap(({ decided }) => decided.map(({ expected }) => expected.row)));
    expect(total.placed).toBeGreaterThan(200);
    expect(total.right / total.placed).toBeGreaterThanOrEqual(PROMISED_SHARE);
    expect([...rows]).toEqual(expect.arrayContaining(Object.values(TIE_ROWS)));
  }, TIME_LIMIT_MS);
  test('a request for 4K of a title that only the library for standard requests holds goes to the one for 4K', async () => {
    const tested = await open(['same_contents_80_20', 19, 'presets']);
    try {
      const [{ first_library_id: standard, second_library_id: for4k }] = setRules(tested, 'by_request_quality');
      const isHeldForStandard = ({ kind, own }) => kind === REQUEST_KIND_IDS.HELD && String(own) === String(standard);
      for (const [quality, switchedOn, placed] of [['4k', [for4k], for4k], ['4k', [standard], null], ['standard', [standard, for4k], null], ['unknown', [standard, for4k], null]]) {
        const known = (await decideWith(tested, switchedOn, { qualityOf: () => quality })).filter(isHeldForStandard);
        expect(known.length).toBeGreaterThan(0);
        expect(known.map(({ on }) => on.placed)).toEqual(known.map(() => placed));
      }
    } finally { await tested.runner.close(); }
  }, TIME_LIMIT_MS);
});
