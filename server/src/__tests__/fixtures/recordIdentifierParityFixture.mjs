/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Shared by server jest and client vitest so both codecs are held to one table.
// Expected values are canonical outputs: `uuid` from canonicalDatabaseUuid,
// `uuidV7` from canonicalDatabaseUuidV7, `legacy` from canonicalDatabaseBigintId.
const V7 = '01890a5d-ac96-774b-bcce-b302099a8057';
const none = { uuid: null, uuidV7: null, legacy: null };
const v7 = text => ({ uuid: text, uuidV7: text, legacy: null });
const otherUuid = text => ({ uuid: text, uuidV7: null, legacy: null });
const legacy = text => ({ uuid: null, uuidV7: null, legacy: text });

export const RECORD_IDENTIFIER_PARITY_CASES = Object.freeze([
  ['UUIDv7 lowercase', V7, v7(V7)],
  ['UUIDv7 uppercase', V7.toUpperCase(), v7(V7)],
  ['UUIDv7 mixed case', '01890A5D-ac96-774B-bcce-B302099A8057', v7(V7)],
  ['UUIDv7 variant 8', '01890a5d-ac96-774b-8cce-b302099a8057', v7('01890a5d-ac96-774b-8cce-b302099a8057')],
  ['UUIDv7 variant 9', '01890a5d-ac96-774b-9cce-b302099a8057', v7('01890a5d-ac96-774b-9cce-b302099a8057')],
  ['UUIDv7 variant a', '01890a5d-ac96-774b-acce-b302099a8057', v7('01890a5d-ac96-774b-acce-b302099a8057')],
  ['UUIDv7 made only of digits', '12345678-1234-7234-8234-123456789012', v7('12345678-1234-7234-8234-123456789012')],
  ['UUID version 4', '550e8400-e29b-41d4-a716-446655440000', otherUuid('550e8400-e29b-41d4-a716-446655440000')],
  ['UUID version 8', '01890a5d-ac96-874b-bcce-b302099a8057', otherUuid('01890a5d-ac96-874b-bcce-b302099a8057')],
  ['UUIDv7 NCS variant 0', '01890a5d-ac96-774b-0cce-b302099a8057', otherUuid('01890a5d-ac96-774b-0cce-b302099a8057')],
  ['UUIDv7 NCS variant 7', '01890a5d-ac96-774b-7cce-b302099a8057', otherUuid('01890a5d-ac96-774b-7cce-b302099a8057')],
  ['UUIDv7 Microsoft variant c', '01890a5d-ac96-774b-ccce-b302099a8057', otherUuid('01890a5d-ac96-774b-ccce-b302099a8057')],
  ['UUIDv7 reserved variant f', '01890a5d-ac96-774b-fcce-b302099a8057', otherUuid('01890a5d-ac96-774b-fcce-b302099a8057')],
  ['nil UUID', '00000000-0000-0000-0000-000000000000', none],
  ['max UUID', 'ffffffff-ffff-ffff-ffff-ffffffffffff', none],
  ['max UUID uppercase', 'FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF', none],
  ['braced UUIDv7', `{${V7}}`, none],
  ['URN UUIDv7', `urn:uuid:${V7}`, none],
  ['unhyphenated UUIDv7', V7.replaceAll('-', ''), none],
  ['misplaced hyphens', '01890a5dac96-774b-bcce-b302-099a8057', none],
  ['non-hex digit', '01890a5d-ac96-774b-bcce-b302099a805g', none],
  ['leading space before UUIDv7', ` ${V7}`, none],
  ['trailing newline after UUIDv7', `${V7}\n`, none],
  ['decimal 1', '1', legacy('1')],
  ['number 1', 1, legacy('1')],
  ['decimal 0', '0', none],
  ['number 0', 0, none],
  ['negative decimal', '-1', none],
  ['negative number', -1, none],
  ['leading zeros', '007', none],
  ['plus sign', '+1', none],
  ['decimal point', '1.0', none],
  ['exponent', '1e3', none],
  ['fractional number', 1.5, none],
  ['largest safe number', Number.MAX_SAFE_INTEGER, legacy('9007199254740991')],
  ['unsafe number', 2 ** 53, none],
  ['2^53+1 as text', '9007199254740993', legacy('9007199254740993')],
  ['19-digit decimal', '1000000000000000000', legacy('1000000000000000000')],
  ['BIGINT max', '9223372036854775807', legacy('9223372036854775807')],
  ['BIGINT max + 1', '9223372036854775808', none],
  ['20-digit decimal', '10000000000000000000', none],
  ['leading space before decimal', ' 42', none],
  ['trailing space after decimal', '42 ', none],
  ['36 decimal digits', '1'.repeat(36), none],
  ['empty string', '', none],
  ['bigint value', 1n, none],
  ['boolean', true, none],
  ['null', null, none],
  ['undefined', undefined, none],
  ['object', {}, none],
  ['array holding a UUIDv7', [V7], none],
].map(([label, input, expected]) => Object.freeze({ label, input, ...expected })));

/** Expected parseRecordIdentifier result for one case and accept mode. */
export function expectedRecordIdentifier(testCase, accept) {
  if (accept !== 'legacy' && testCase.uuidV7 !== null) return { kind: 'uuid', value: testCase.uuidV7 };
  if (accept !== 'uuid' && testCase.legacy !== null) return { kind: 'legacy', value: testCase.legacy };
  return null;
}

export const RECORD_IDENTIFIER_ACCEPT_MODES = Object.freeze(['either', 'uuid', 'legacy']);
