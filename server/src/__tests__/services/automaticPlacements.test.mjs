/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { CLASSIFICATION_METHODS } from '../../constants/classificationMethods.mjs';
import { automaticPlacementSql, correctedPlacementSql, firstLibraryOfPlacementSql, movedToLibrarySql, placementStateSql, PLACEMENT_STATES,
  unreviewedPlacementSql } from '../../services/automaticPlacements.mjs';
import { AUTOMATIC_METHODS, readLibraryContentsInventory, reviewedPlacementSql, UNREVIEWED_PLACEMENTS_SQL,
} from '../../services/libraryContentsInventory.mjs';

const fragments = { automaticPlacementSql, correctedPlacementSql, firstLibraryOfPlacementSql, movedToLibrarySql, placementStateSql,
  reviewedPlacementSql, unreviewedPlacementSql };
const oneLine = sql => sql.replace(/\s+/g, ' ');

test('every method that Classifarr decides with is automatic, and no other', () => {
  const others = ['authoritative_source_library', 'exact_match', 'existing_media', 'manual_classification', 'manual_correction', 'source_library'];
  expect([...AUTOMATIC_METHODS, ...others].sort()).toEqual(CLASSIFICATION_METHODS.map(({ value }) => value).sort());
  const named = automaticPlacementSql('h').match(/method IN \((.*?)\)/)[1].split(', ');
  expect(named).toEqual(AUTOMATIC_METHODS.map(method => `'${method}'`));
});

describe.each(Object.entries(fragments))('%s', (_name, fragment) => {
  test('reads only the row that the caller names, and takes no parameters', () => {
    expect(fragment('placed')).toBe(fragment('h').replaceAll(/\bh\./g, 'placed.'));
    expect(fragment('h')).not.toMatch(/\$\d/);
  });
});

test('the states are the documented ones', () => {
  expect([...placementStateSql('h').matchAll(/(?:THEN|ELSE) '(\w+)'/g)].map(([, state]) => state).sort()).toEqual([...PLACEMENT_STATES].sort());
});

test('the list and the examples ask the same review questions', () => {
  const [, reviewed] = oneLine(reviewedPlacementSql('h')).match(/^\((.*)\)$/);
  const tests = reviewed.split(/ OR (?=EXISTS)/);
  expect(tests).toHaveLength(3);
  expect(oneLine(UNREVIEWED_PLACEMENTS_SQL)).toContain(tests.map(one => `AND NOT ${one}`).join(' '));
});

test('the inventory passes one value for every parameter of its statements', async () => {
  const parameters = sql => new Set(sql.match(/\$\d+/g) ?? []).size;
  const client = { query: async (sql, values = []) => {
    expect([sql, values.length]).toEqual([sql, parameters(sql)]);
    return { rows: sql.includes('FROM libraries') ? [{ id: 1 }] : [] };
  } };
  await readLibraryContentsInventory(client, { mediaType: 'movie' });
});
