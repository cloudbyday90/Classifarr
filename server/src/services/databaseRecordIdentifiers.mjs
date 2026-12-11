/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { canonicalDatabaseBigintId } from './databaseIntegerValues.mjs';
import { canonicalDatabaseUuidV7 } from './databaseUuidValues.mjs';

const ACCEPTED_KINDS = new Set(['either', 'uuid', 'legacy']);

/**
 * One record identifier during the UUIDv7 key transition. `accept` is required:
 * `'uuid'` (UUIDv7 only), `'legacy'` (canonical decimal BIGINT only) or `'either'`.
 * Returns a frozen `{ kind: 'uuid' | 'legacy', value }` with canonical text, or null.
 * Canonical decimal text never contains a hyphen and is at most 19 characters, so no
 * input satisfies both kinds. A JavaScript number can only be legacy.
 */
export function parseRecordIdentifier(value, { accept } = {}) {
  if (!ACCEPTED_KINDS.has(accept)) throw new TypeError('record_identifier_accept_invalid');
  if (accept !== 'legacy') {
    const uuid = canonicalDatabaseUuidV7(value);
    if (uuid !== null) return Object.freeze({ kind: 'uuid', value: uuid });
  }
  if (accept !== 'uuid') {
    const legacy = canonicalDatabaseBigintId(value);
    if (legacy !== null) return Object.freeze({ kind: 'legacy', value: legacy });
  }
  return null;
}
