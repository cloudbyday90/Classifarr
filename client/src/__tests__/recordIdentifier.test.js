/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, it, expect } from 'vitest'
import { canonicalDatabaseBigintId } from '../utils/databaseBigintId'
import { canonicalDatabaseUuid, canonicalDatabaseUuidV7 } from '../utils/databaseUuid'
import { parseRecordIdentifier } from '../utils/recordIdentifier'
import { canonicalDatabaseBigintId as serverBigintId } from '../../../server/src/services/databaseIntegerValues.mjs'
import {
  canonicalDatabaseUuid as serverUuid, canonicalDatabaseUuidV7 as serverUuidV7,
} from '../../../server/src/services/databaseUuidValues.mjs'
import { parseRecordIdentifier as serverParseRecordIdentifier } from '../../../server/src/services/databaseRecordIdentifiers.mjs'
import {
  RECORD_IDENTIFIER_ACCEPT_MODES, RECORD_IDENTIFIER_PARITY_CASES, expectedRecordIdentifier,
} from '../../../server/src/__tests__/fixtures/recordIdentifierParityFixture.mjs'

describe('record identifier codecs', () => {
  it.each(RECORD_IDENTIFIER_PARITY_CASES)('$label', testCase => {
    expect(canonicalDatabaseUuid(testCase.input)).toBe(testCase.uuid)
    expect(canonicalDatabaseUuidV7(testCase.input)).toBe(testCase.uuidV7)
    expect(canonicalDatabaseBigintId(testCase.input)).toBe(testCase.legacy)
    for (const accept of RECORD_IDENTIFIER_ACCEPT_MODES) {
      const parsed = parseRecordIdentifier(testCase.input, { accept })
      expect(parsed).toEqual(expectedRecordIdentifier(testCase, accept))
      if (parsed !== null) expect(Object.isFrozen(parsed)).toBe(true)
    }
  })

  it('refuses a missing or unknown accept mode', () => {
    expect(() => parseRecordIdentifier('1')).toThrow('record_identifier_accept_invalid')
    expect(() => parseRecordIdentifier('1', { accept: 'any' })).toThrow('record_identifier_accept_invalid')
  })

  it('keeps the separately deployed client and server codecs aligned', () => {
    for (const { input } of RECORD_IDENTIFIER_PARITY_CASES) {
      expect(canonicalDatabaseUuid(input)).toBe(serverUuid(input))
      expect(canonicalDatabaseUuidV7(input)).toBe(serverUuidV7(input))
      expect(canonicalDatabaseBigintId(input)).toBe(serverBigintId(input))
      for (const accept of RECORD_IDENTIFIER_ACCEPT_MODES) {
        expect(parseRecordIdentifier(input, { accept })).toEqual(serverParseRecordIdentifier(input, { accept }))
      }
    }
  })
})
