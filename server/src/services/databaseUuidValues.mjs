/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
const HYPHENATED_UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const NIL_UUID = '00000000-0000-0000-0000-000000000000';
const MAX_UUID = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

/**
 * Canonical lowercase UUID text from the hyphenated 8-4-4-4-12 form only.
 * Braces, `urn:uuid:`, unhyphenated hex, surrounding whitespace, the nil and max
 * UUIDs and every non-string are refused, although PostgreSQL accepts some of them.
 */
export function canonicalDatabaseUuid(value) {
  if (typeof value !== 'string' || !HYPHENATED_UUID.test(value)) return null;
  const text = value.toLowerCase();
  return text === NIL_UUID || text === MAX_UUID ? null : text;
}

/** Record-ID contract: canonical UUID with version 7 and the RFC 9562 variant (10xx). */
export function canonicalDatabaseUuidV7(value) {
  const text = canonicalDatabaseUuid(value);
  return text !== null && text[14] === '7' && '89ab'.includes(text[19]) ? text : null;
}
