/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { canonicalDatabaseBigintId } from './databaseBigintId'
import { canonicalDatabaseUuidV7 } from './databaseUuid'

const ACCEPTED_KINDS = new Set(['either', 'uuid', 'legacy'])

/** Same contract as server/src/services/databaseRecordIdentifiers.mjs. */
export function parseRecordIdentifier(value, { accept } = {}) {
  if (!ACCEPTED_KINDS.has(accept)) throw new TypeError('record_identifier_accept_invalid')
  if (accept !== 'legacy') {
    const uuid = canonicalDatabaseUuidV7(value)
    if (uuid !== null) return Object.freeze({ kind: 'uuid', value: uuid })
  }
  if (accept !== 'uuid') {
    const legacy = canonicalDatabaseBigintId(value)
    if (legacy !== null) return Object.freeze({ kind: 'legacy', value: legacy })
  }
  return null
}
