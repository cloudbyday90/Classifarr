/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import { chooseByTieRule, findPairLevel, findTieRule, readTieRules } from '../../services/libraryTieRules.mjs';

const RULES = [
  { id: 'first', libraryIds: [3, 7], rule: 'by_request_quality', chosenLibraryId: 7 },
  { id: 'second', libraryIds: [3, 9], rule: 'always', chosenLibraryId: 3 },
];

describe('the rule for two libraries', () => {
  test('is found in either order, and only for exactly these two', () => {
    expect(findTieRule(RULES, 3, 7)).toBe(RULES[0]);
    expect(findTieRule(RULES, 9, 3)).toBe(RULES[1]);
    for (const pair of [[7, 9], [3, 3], [3, 4]]) expect(findTieRule(RULES, ...pair)).toBeNull();
    expect(findTieRule([], 3, 7)).toBeNull();
  });

  test('sends 4K requests to the chosen library and standard requests to the other one', () => {
    for (const [chosenLibraryId, other] of [[7, 3], [3, 7]]) {
      const rule = { ...RULES[0], chosenLibraryId };
      expect(chooseByTieRule({ rule, requestQuality: '4k' })).toEqual({ libraryId: chosenLibraryId });
      expect(chooseByTieRule({ rule, requestQuality: 'standard' })).toEqual({ libraryId: other });
    }
  });

  test.each(['unknown', undefined, null, 'other'])('asks when the quality is %s, and says why', (requestQuality) => {
    expect(chooseByTieRule({ rule: RULES[0], requestQuality })).toEqual({ ask: true, detail: 'The request does not say whether it is for 4K.' });
  });

  test('sends every title to one library, whatever the request says', () => {
    for (const requestQuality of ['4k', 'standard', 'unknown']) expect(chooseByTieRule({ rule: RULES[1], requestQuality })).toEqual({ libraryId: 3 });
  });

  test.each([null, undefined, { ...RULES[0], rule: 'another' }])('asks without a rule that it knows (%#)', (rule) => {
    expect(chooseByTieRule({ rule, requestQuality: '4k' })).toEqual({ ask: true, detail: null });
  });
});

describe('the level of two libraries together', () => {
  const levels = (titles, agreed) => [85, 90, 95, 98, 99].map(level => ({ level, titles, agreed }));
  const report = { pairLevels: [{ libraryIds: [3, 7], levels: levels(400, 398) }, { libraryIds: [3, 9], levels: levels(400, 300) }] };

  test('is the lowest that was shown to be reliable', () => {
    expect(findPairLevel(report, 7, 3)).toBe(85);
  });

  test('does not exist when it was not reliable, not counted or not tested', () => {
    expect(findPairLevel(report, 3, 9)).toBeNull();
    expect(findPairLevel(report, 7, 9)).toBeNull();
    expect(findPairLevel(null, 3, 7)).toBeNull();
  });
});

describe('reading the rules', () => {
  const rows = [{ id: 'first', first_library_id: 3, second_library_id: 7, rule: 'by_request_quality', chosen_library_id: 7 }];

  test('takes a time limit, or the transaction of the caller', async () => {
    const client = { query: jest.fn().mockResolvedValue({ rows }) };
    const withTransaction = jest.fn(read => read(client));
    await expect(readTieRules({ query: jest.fn(), withTransaction })).resolves.toEqual([RULES[0]]);
    expect(withTransaction).toHaveBeenCalledWith(expect.any(Function), { signal: expect.any(AbortSignal), readOnly: true, timeoutMs: 3000 });
    await expect(readTieRules(client)).resolves.toEqual([RULES[0]]);
    expect(client.query.mock.calls.every(([sql]) => /LIMIT \d+$/.test(sql))).toBe(true);
  });

  test('fails when the rules cannot be read, instead of answering that there are none', async () => {
    await expect(readTieRules({ query: jest.fn().mockRejectedValue(new Error('timeout')) })).rejects.toThrow('timeout');
  });
});
