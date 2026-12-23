/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import pg from 'pg';
import { declaredPatterns } from '../referenceManifest/jsonKeySampling.mjs';
import { collectIdLikeKeyPaths, jsonPathCovers } from '../referenceManifest/jsonPaths.mjs';
import { JSON_ID_KEY } from '../referenceManifest/manifestSchema.mjs';
import { columnExists } from './evidenceHashes.mjs';

/**
 * Every stored JSON value of the source, checked for ID-like fields the reference manifest
 * does not list. The catalog diff proves that each JSON column is listed; only stored data
 * shows a path nobody declared. Unlike the developer sampling report it reads every row.
 *
 * The result names fields, never values: a member name that is free text or a number is
 * written as `.*`. It cannot see a field that this source's data does not contain, so it
 * adds to the review of a phase's writers and does not replace it.
 */

/** Phases whose JSON paths are fully reviewed: the pilot, the queue and History. */
export const BLOCKING_PHASES = Object.freeze([1, 3, 4]);
const FETCH_ROWS = 500;
const WALK_LIMITS = Object.freeze({ maxDepth: 64, maxNodes: 1_000_000 });
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;
const NUMBERED_MEMBER = /^[1-9][0-9]{0,18}$/;
const isIdKey = key => JSON_ID_KEY.test(key);
const isNumbered = key => NUMBERED_MEMBER.test(key);

/**
 * `$["My library"].id` becomes `$.*.id`: only plain names and the application's own dotted
 * attribute names (`classifarr.…`) are kept; any other dotted name could be a host or a title.
 */
const isOwnAttribute = name => {
  const [owner, ...parts] = name.split('.');
  return owner === 'classifarr' && parts.length > 0 && parts.every(part => /^[a-z_][a-z0-9_]*$/.test(part));
};
const maskMembers = path => path.replace(/\["([^"]*)"\]/g, (written, name) => (isOwnAttribute(name) ? written : '.*'));

/** The observed paths no declared pattern covers, masked, unique and sorted. */
const uncovered = (observed, patterns) =>
  [...new Set([...observed].filter(path => !patterns.some(pattern => jsonPathCovers(pattern, path))).map(maskMembers))].sort();

async function scanColumn(client, { table, column }, fetchRows) {
  const ids = new Set();
  const numbered = new Set();
  let rows = 0;
  let incomplete = false;
  const limits = { ...WALK_LIMITS, onLimit: () => { incomplete = true; } };
  await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await client.query(`DECLARE uuid_rehearsal_id_scan NO SCROLL CURSOR FOR
      SELECT ${pg.escapeIdentifier(column)} AS value FROM public.${pg.escapeIdentifier(table)}
      WHERE ${pg.escapeIdentifier(column)} IS NOT NULL`);
    for (;;) {
      const batch = await client.query(`FETCH FORWARD ${Number(fetchRows)} FROM uuid_rehearsal_id_scan`);
      for (const { value } of batch.rows) {
        for (const path of collectIdLikeKeyPaths(value, isIdKey, limits)) ids.add(path);
        for (const path of collectIdLikeKeyPaths(value, isNumbered, limits)) numbered.add(path);
      }
      rows += batch.rows.length;
      if (batch.rows.length < fetchRows) break;
    }
    await client.query('COMMIT');
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // The original error is the diagnostic.
    }
    throw error;
  }
  return { ids, numbered, rows, incomplete };
}

export async function scanJsonIdFields(pool, manifest, { fetchRows = FETCH_ROWS } = {}) {
  const byColumn = new Map(manifest.jsonColumns.map(entry => [`${entry.table}.${entry.column}`, entry]));
  const result = { columns: 0, rows: 0, absent: [], opaque: [], incomplete: [], undeclared: [], numberedMembers: [] };
  const client = await pool.connect();
  try {
    for (const [name, entry] of byColumn) {
      if (!IDENTIFIER.test(entry.table) || !IDENTIFIER.test(entry.column)) throw new Error('id_scan_identifier_invalid');
      if (entry.ids === 'opaque') {
        result.opaque.push(name);
        continue;
      }
      if (!(await columnExists(client, entry.table, entry.column))) {
        result.absent.push(name);
        continue;
      }
      const scanned = await scanColumn(client, entry, fetchRows);
      const patterns = declaredPatterns(entry, byColumn);
      const fields = uncovered(scanned.ids, patterns);
      const numbered = uncovered(scanned.numbered, patterns);
      result.columns += 1;
      result.rows += scanned.rows;
      if (scanned.incomplete) result.incomplete.push({ column: name, phase: entry.phase });
      if (fields.length) result.undeclared.push({ column: name, phase: entry.phase, fields });
      if (numbered.length) result.numberedMembers.push({ column: name, phase: entry.phase, fields: numbered });
    }
    return result;
  } finally {
    client.release();
  }
}

/** Fails for a reviewed phase; later phases still owe their own review, so theirs are only reported. */
export function assessIdScan(scan) {
  const blocks = entry => BLOCKING_PHASES.includes(entry.phase);
  const problems = [
    ...scan.undeclared.filter(blocks).map(entry => `${entry.column}: ${entry.fields.join(', ')}`),
    ...scan.incomplete.filter(blocks).map(entry => `${entry.column}: a value is too large or too deep to read fully`),
  ];
  if (problems.length) return { status: 'failed', detail: `Not in the reference manifest: ${problems.join('; ')}` };
  const later = scan.undeclared.length;
  return { status: 'passed', detail: `${scan.rows} JSON values in ${scan.columns} columns; every ID-like field of the reviewed phases is listed`
    + (later ? `; ${later} column(s) of later phases hold unlisted fields (see idScan)` : '')
    + (scan.numberedMembers.length ? `; ${scan.numberedMembers.length} column(s) use numbers as member names (review only)` : '') };
}
