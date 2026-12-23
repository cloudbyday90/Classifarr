/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { canonicalDatabaseBigintId } from '../../services/databaseIntegerValues.mjs';
import { canonicalDatabaseUuid, canonicalDatabaseUuidV7 } from '../../services/databaseUuidValues.mjs';
import { parseRecordIdentifier } from '../../services/databaseRecordIdentifiers.mjs';
import { canonicalDatabaseBigintId as clientBigintId } from '../../../../client/src/utils/databaseBigintId.js';
import {
  canonicalDatabaseUuid as clientUuid, canonicalDatabaseUuidV7 as clientUuidV7,
} from '../../../../client/src/utils/databaseUuid.js';
import { parseRecordIdentifier as clientParseRecordIdentifier } from '../../../../client/src/utils/recordIdentifier.js';
import {
  RECORD_IDENTIFIER_ACCEPT_MODES, RECORD_IDENTIFIER_PARITY_CASES, expectedRecordIdentifier,
} from '../fixtures/recordIdentifierParityFixture.mjs';

describe('database record identifiers', () => {
  test.each(RECORD_IDENTIFIER_PARITY_CASES)('$label', testCase => {
    expect(canonicalDatabaseBigintId(testCase.input)).toBe(testCase.legacy);
    for (const accept of RECORD_IDENTIFIER_ACCEPT_MODES) {
      const parsed = parseRecordIdentifier(testCase.input, { accept });
      expect(parsed).toEqual(expectedRecordIdentifier(testCase, accept));
      if (parsed !== null) expect(Object.isFrozen(parsed)).toBe(true);
    }
  });

  test('no input is both a UUIDv7 and a canonical decimal BIGINT', () => {
    const generated = [];
    for (let length = 1; length <= 40; length += 1) generated.push('9'.repeat(length), '1'.repeat(length));
    for (const { input } of RECORD_IDENTIFIER_PARITY_CASES) {
      const legacy = canonicalDatabaseBigintId(input);
      const uuid = canonicalDatabaseUuid(input);
      expect(legacy === null || uuid === null).toBe(true);
      if (legacy !== null) expect(legacy).toMatch(/^[1-9][0-9]{0,18}$/);
      if (uuid !== null) expect(uuid.split('-').map(part => part.length)).toEqual([8, 4, 4, 4, 12]);
    }
    for (const text of generated) {
      expect(canonicalDatabaseBigintId(text) === null || canonicalDatabaseUuid(text) === null).toBe(true);
    }
  });

  test('a missing or unknown accept mode is a programming error', () => {
    expect(() => parseRecordIdentifier('1')).toThrow('record_identifier_accept_invalid');
    expect(() => parseRecordIdentifier('1', { accept: 'any' })).toThrow('record_identifier_accept_invalid');
    expect(() => clientParseRecordIdentifier('1')).toThrow('record_identifier_accept_invalid');
  });

  test('the separately deployed client codecs agree with the server on every case', () => {
    for (const { input } of RECORD_IDENTIFIER_PARITY_CASES) {
      expect(clientUuid(input)).toBe(canonicalDatabaseUuid(input));
      expect(clientUuidV7(input)).toBe(canonicalDatabaseUuidV7(input));
      expect(clientBigintId(input)).toBe(canonicalDatabaseBigintId(input));
      for (const accept of RECORD_IDENTIFIER_ACCEPT_MODES) {
        expect(clientParseRecordIdentifier(input, { accept })).toEqual(parseRecordIdentifier(input, { accept }));
      }
    }
  });
});
