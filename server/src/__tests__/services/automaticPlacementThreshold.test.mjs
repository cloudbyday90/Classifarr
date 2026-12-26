/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, jest, test } from '@jest/globals';
import { AutomaticThresholdUnknown, readAutomaticThreshold, readAutomaticThresholdDetails, readAutomaticThresholdOverview,
  readAutomaticThresholds, reachesAutomaticThreshold } from '../../services/automaticPlacementThreshold.mjs';

const policyRow = (libraryId, auto, settings, prompt = 0) =>
  ({ library_id: libraryId, auto_classify_threshold: auto, prompt_threshold: prompt, setting_value: settings });
const answering = (...rows) => ({ query: jest.fn(async () => ({ rows })) });

test.each([
  ['the policy asks for more', 90, '85', 90], ['Settings asks for more', 80, '95', 95], ['both ask for the same', 85, '85', 85],
  ['neither asks for the general limit', 60, '60', 70], ['nothing is asked for', 0, '1', 70], ['Settings has a fraction', 70, '88.5', 88.5],
])('the higher value counts when %s', async (_name, policy, settings, automatic) => {
  expect(await readAutomaticThreshold(answering(policyRow(6, policy, settings)), 6)).toBe(automatic);
  expect(await readAutomaticThresholdDetails(answering(policyRow(6, policy, settings)), [6]))
    .toEqual(new Map([[6, { settings: Number(settings), policy, automatic }]]));
});

test('a policy that was saved with impossible values counts as the policy engine reads it', async () => {
  expect(await readAutomaticThreshold(answering(policyRow(6, 100, '85')), 6)).toBe(95);
  expect(await readAutomaticThreshold(answering(policyRow(6, 80, '70', 90)), 6)).toBe(90);
});

test.each([
  ['a higher value', { auto: '90' }, 90], ['a lower value', { auto: '75' }, 75], ['no value', { auto: null }, 85], ['no number', { auto: 'high' }, 85],
  ['a review from a higher score on', { auto: '75', prompt: '80' }, 80],
])('a policy with an active intent that holds %s counts as the policy engine reads it', async (_name, { auto, prompt = null }, expected) => {
  const row = { ...policyRow(6, 85, '70'), intent_auto_classify_threshold: auto, intent_prompt_threshold: prompt };
  expect((await readAutomaticThresholdDetails(answering(row), [6])).get(6)).toEqual({ settings: 70, policy: expected, automatic: expected });
});

test.each([null, undefined, '', ' ', 'high', '85%', '-85', 'NaN', 'Infinity', 'true', '0', '0.85', '101', '850'])(
  'no value stands in when Settings holds %j', async (settings) => {
    for (const read of [readAutomaticThresholdDetails, readAutomaticThresholds]) {
      await expect(read(answering(policyRow(6, 85, settings)), [6])).rejects.toThrow(AutomaticThresholdUnknown);
    }
  });

test('a library whose policy has no threshold is left out of the details, and unknown to a placement', async () => {
  const db = answering(policyRow(6, 85, '85'), policyRow(7, null, '85'));
  expect([...(await readAutomaticThresholdDetails(db, [6, 7, 8])).keys()]).toEqual([6]);
  expect(await readAutomaticThresholds(db, ['6'])).toEqual(new Map([[6, 85]]));
  for (const libraryIds of [[6, 7], [6, 8], [null]]) {
    await expect(readAutomaticThresholds(db, libraryIds)).rejects.toThrow(AutomaticThresholdUnknown);
  }
  await expect(readAutomaticThreshold(db, 7)).rejects.toThrow(AutomaticThresholdUnknown);
});

test('what is shown is what counts, with null for what is unknown', async () => {
  const native = { ...policyRow(7, 85, '88', 60), intent_auto_classify_threshold: '75', intent_prompt_threshold: '65', intent_version: 4 };
  expect(await readAutomaticThresholdOverview(answering(policyRow(6, 60, '65', 50), native, policyRow(8, null, '85', null)), [6, 7, 8]))
    .toEqual(new Map([
      [6, { policy: 60, settings: 65, automatic: 70, confirmation: 50, revision: null }],
      [7, { policy: 75, settings: 88, automatic: 88, confirmation: 65, revision: 4 }],
      [8, { policy: null, settings: 85, automatic: null, confirmation: null, revision: null }],
    ]));
  expect((await readAutomaticThresholdOverview(answering(policyRow(6, 80, null, 60)), [6])).get(6))
    .toEqual({ policy: 80, settings: null, automatic: null, confirmation: 60, revision: null });
  await expect(readAutomaticThresholdOverview({ query: async () => { throw new Error('invented outage'); } }, [6]))
    .rejects.toThrow(AutomaticThresholdUnknown);
});

test('all libraries are read at once, each only once', async () => {
  const db = answering(policyRow(6, 85, '85'), policyRow(7, 90, '85'));
  expect(await readAutomaticThresholds(db, [6, 7, 6])).toEqual(new Map([[6, 85], [7, 90]]));
  expect(db.query.mock.calls).toEqual([[expect.stringContaining('LIMIT $2'), [[6, 7], 2]]]);
});

test('an outage is unknown, and so is an answer that does not come in time', async () => {
  const outage = new Error('invented outage');
  await expect(readAutomaticThreshold({ query: async () => { throw outage; } }, 6))
    .rejects.toMatchObject({ name: 'AutomaticThresholdUnknown', cause: outage });
  await expect(readAutomaticThreshold({ query: async () => undefined }, 6)).rejects.toThrow(AutomaticThresholdUnknown);

  jest.useFakeTimers();
  try {
    const waiting = expect(readAutomaticThreshold({ query: () => new Promise(() => {}) }, 6)).rejects.toThrow(AutomaticThresholdUnknown);
    await jest.advanceTimersByTimeAsync(5000);
    await waiting;
  } finally { jest.useRealTimers(); }
});

const library = { id: 6 };
const ranked = (...scores) => scores.map(([libraryId, score]) => ({ library_id: libraryId, score }));
test.each([
  ['the confidence and the score are high enough', { library, confidence: 90, policyResult: { ranked: ranked([6, 85]) } }, true],
  ['the score of the library itself is lower than the confidence', { library, confidence: 95, policyResult: { ranked: ranked([6, 84]) } }, false],
  ['the confidence is lower than the score', { library, confidence: 84, policyResult: { ranked: ranked([6, 95]) } }, false],
  ['the policies lead with it and give no score', { library, confidence: 90, policyResult: { library: { library_id: '6' } } }, true],
  ['the policies lead with another library and do not score it', { library, confidence: 100, policyResult: { ranked: ranked([7, 100]) } }, false],
  ['no policy was asked', { library, confidence: 100 }, false],
  ['there is no confidence', { library, policyResult: { ranked: ranked([6, 95]) } }, false],
  ['the confidence is text', { library, confidence: '95', policyResult: { ranked: ranked([6, 95]) } }, false],
])('when %s', (_name, result, isReached) => {
  expect(reachesAutomaticThreshold({ result, threshold: 85 })).toBe(isReached);
});

test('no threshold lets a title through below the general limit, and an unknown one lets nothing through', () => {
  const result = { library, confidence: 69.9, policyResult: { ranked: ranked([6, 69.9]) } };
  expect(reachesAutomaticThreshold({ result, threshold: 50 })).toBe(false);
  expect(reachesAutomaticThreshold({ result: { ...result, confidence: 70, policyResult: { ranked: ranked([6, 70]) } }, threshold: 50 })).toBe(true);
  for (const threshold of [undefined, null, NaN, '50']) {
    expect(reachesAutomaticThreshold({ result: { ...result, confidence: 100, policyResult: { ranked: ranked([6, 100]) } }, threshold })).toBe(false);
  }
});
