/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { canonicalDatabaseUuid, canonicalDatabaseUuidV7 } from '../../services/databaseUuidValues.mjs';
import { RECORD_IDENTIFIER_PARITY_CASES } from '../fixtures/recordIdentifierParityFixture.mjs';

describe('database UUID values', () => {
  test.each(RECORD_IDENTIFIER_PARITY_CASES)('$label', ({ input, uuid, uuidV7 }) => {
    expect(canonicalDatabaseUuid(input)).toBe(uuid);
    expect(canonicalDatabaseUuidV7(input)).toBe(uuidV7);
  });

  test('every accepted value is canonical lowercase text that maps to itself', () => {
    for (const { input } of RECORD_IDENTIFIER_PARITY_CASES) {
      const text = canonicalDatabaseUuid(input);
      if (text === null) continue;
      expect(text).toHaveLength(36);
      expect(text).toBe(text.toLowerCase());
      expect(canonicalDatabaseUuid(text)).toBe(text);
    }
  });

  test('a version 7 record ID needs both the version nibble and the 10xx variant', () => {
    const base = '01890a5d-ac96-774b-bcce-b302099a8057';
    for (const version of '0123456789abcdef') {
      for (const variant of '0123456789abcdef') {
        const text = `${base.slice(0, 14)}${version}${base.slice(15, 19)}${variant}${base.slice(20)}`;
        expect(canonicalDatabaseUuid(text)).toBe(text);
        expect(canonicalDatabaseUuidV7(text)).toBe(version === '7' && '89ab'.includes(variant) ? text : null);
      }
    }
  });
});
