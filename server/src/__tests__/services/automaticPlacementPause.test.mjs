/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import { PLACEMENT_PAUSE_LIMIT, isPlacementPaused, readPlacementPauses } from '../../services/automaticPlacementPause.mjs';

const answer = (corrected, placements = 20, resumedAt = null) => ({ rows: [{ corrected, placements, resumed_at: resumedAt }] });
const databaseWith = answers => ({ query: jest.fn(async (_sql, [libraryId]) => answers[libraryId] ?? { rows: [] }) });

test('a library is paused after more than two corrections, with or without twenty placements', async () => {
  expect(PLACEMENT_PAUSE_LIMIT).toEqual({ corrected: 2, of: 20 });
  const resumedAt = new Date('2026-01-01T00:00:00Z');
  const database = databaseWith({ 1: answer(0), 2: answer(2), 3: answer(3), 4: answer(3, 3, resumedAt) });
  expect([...await readPlacementPauses(database, { libraryIds: [1, 2, 3, '4', 5, 1] })]).toEqual([
    [1, { paused: false, corrected: 0, placements: 20, resumedAt: null }],
    [2, { paused: false, corrected: 2, placements: 20, resumedAt: null }],
    [3, { paused: true, corrected: 3, placements: 20, resumedAt: null }],
    [4, { paused: true, corrected: 3, placements: 3, resumedAt }],
  ]);
  // One query for each library that was asked about.
  expect(database.query.mock.calls.map(([, values]) => values)).toEqual([[1], [2], [3], [4], [5]]);
});

test('all libraries are read when none is named', async () => {
  const query = jest.fn().mockResolvedValueOnce({ rows: [{ id: 7 }, { id: 9 }] }).mockResolvedValueOnce(answer(3)).mockResolvedValueOnce(answer(1, 4));
  expect([...(await readPlacementPauses({ query })).keys()]).toEqual([7, 9]);
});

describe('whether a library is paused', () => {
  test('is read from its own placements, and a library that was deleted is not', async () => {
    const database = databaseWith({ 1: answer(0), 3: answer(3) });
    expect(await isPlacementPaused(database, 1)).toBe(false);
    expect(await isPlacementPaused(database, 3)).toBe(true);
    expect(await isPlacementPaused(database, 5)).toBe(false);
  });

  test.each([
    ['the database refuses', () => Promise.reject(new Error('invented outage'))],
    ['the database fails at once', () => { throw new Error('invented outage'); }],
    ['the answer cannot be read', async () => ({})],
    ['there is no answer', async () => undefined],
    ['the answer comes too late', () => new Promise(() => {})],
  ])('stays unknown when %s', async (_name, query) => {
    await expect(isPlacementPaused({ query }, 1, { timeoutMs: 20 })).rejects.toThrow();
  });

  test.each([null, undefined, 0, -1, 1.5, '01', 'shelf', 2147483648])('stays unknown for the library ID %p', async (libraryId) => {
    const query = jest.fn();
    await expect(isPlacementPaused({ query }, libraryId)).rejects.toThrow(TypeError);
    expect(query).not.toHaveBeenCalled();
  });

  test('an answer that fails after it was given up on disturbs nothing', async () => {
    let refuse;
    const late = isPlacementPaused({ query: () => new Promise((_resolve, reject) => { refuse = reject; }) }, 1, { timeoutMs: 10 });
    await expect(late).rejects.toThrow('not read in time');
    refuse(new Error('invented late outage'));
    await new Promise(resolve => { setImmediate(resolve); });
  });
});
