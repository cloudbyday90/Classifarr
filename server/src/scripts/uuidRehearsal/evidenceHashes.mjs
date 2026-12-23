/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createHash } from 'node:crypto';
import pg from 'pg';

/**
 * Evidence byte-hash equality. Every reference-manifest entry marked `immutable: true` (an
 * ID-like text column, a JSON path, or an external surface stored in a column) names stored
 * evidence that the key replacement must never rewrite. For each distinct column behind
 * those entries the digest is sha256 over one line per row, `JSON.stringify([key, value])`,
 * where `key` is the primary key as text and `value` is `column::text` (JSON is hashed from
 * its stored text), in primary-key order. Rows are read with a server-side cursor so a large
 * table never sits in memory. A changed digest names the table and column.
 */

export const EVIDENCE_HASH_FETCH_ROWS = 2_000;
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

/**
 * The immutable manifest entries and the distinct columns they live in. Each entry lists the
 * `table.column` locations it is stored in; an external surface without `storedIn` (a Discord
 * message, an exported archive) has none and is listed in `externalOnly`.
 */
export function immutableEvidenceColumns(manifest) {
  const entries = [];
  for (const entry of manifest.textIdColumns) {
    if (entry.immutable === true) entries.push({ entry: `${entry.table}.${entry.column}`, locations: [`${entry.table}.${entry.column}`] });
  }
  for (const entry of manifest.jsonColumns) {
    for (const path of entry.paths ?? []) {
      if (path.immutable === true) entries.push({ entry: `${entry.table}.${entry.column}#${path.path}`, locations: [`${entry.table}.${entry.column}`] });
    }
  }
  for (const surface of manifest.externalSurfaces) {
    if (surface.immutable !== true) continue;
    entries.push({ entry: `surface:${surface.id}`, locations: (surface.storedIn ?? []).map(stored => stored.split('#')[0]) });
  }
  const columns = [...new Set(entries.flatMap(item => item.locations))].sort();
  const externalOnly = entries.filter(item => item.locations.length === 0).map(item => item.entry.slice('surface:'.length)).sort();
  return { entries, columns, externalOnly };
}

async function primaryKeyColumns(client, table) {
  const { rows } = await client.query(`SELECT a.attname AS name
    FROM pg_catalog.pg_index x
    JOIN pg_catalog.pg_class c ON c.oid = x.indrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL unnest(x.indkey) WITH ORDINALITY AS k(attnum, position)
    JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
    WHERE n.nspname = 'public' AND c.relname = $1 AND x.indisprimary
    ORDER BY k.position`, [table]);
  return rows.map(row => row.name);
}

export async function columnExists(client, table, column) {
  const { rows } = await client.query(`SELECT 1 FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = $1 AND a.attname = $2 AND a.attnum > 0 AND NOT a.attisdropped`, [table, column]);
  return rows.length === 1;
}

/** Digest of one column. `client` is a dedicated connection (a cursor needs a transaction). */
export async function hashEvidenceColumn(client, { table, column, fetchRows = EVIDENCE_HASH_FETCH_ROWS }) {
  if (!IDENTIFIER.test(table) || !IDENTIFIER.test(column)) throw new Error('evidence_hash_identifier_invalid');
  if (!(await columnExists(client, table, column))) return { table, column, status: 'absent', rows: 0, sha256: null };
  const keys = await primaryKeyColumns(client, table);
  if (keys.length === 0) throw new Error(`Immutable evidence ${table}.${column} has no primary key to order by`);
  const quotedKeys = keys.map(key => pg.escapeIdentifier(key));
  const keyText = keys.length === 1 ? `${quotedKeys[0]}::text` : `ROW(${quotedKeys.join(', ')})::text`;
  const digest = createHash('sha256');
  let rows = 0;
  await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await client.query(`DECLARE uuid_rehearsal_evidence NO SCROLL CURSOR FOR
      SELECT ${keyText} AS key, ${pg.escapeIdentifier(column)}::text AS value
      FROM public.${pg.escapeIdentifier(table)} ORDER BY ${quotedKeys.join(', ')}`);
    for (;;) {
      const batch = await client.query(`FETCH FORWARD ${Number(fetchRows)} FROM uuid_rehearsal_evidence`);
      for (const row of batch.rows) digest.update(`${JSON.stringify([row.key, row.value])}\n`);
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
  return { table, column, status: 'hashed', rows, sha256: digest.digest('hex') };
}

/** `{ 'table.column': { status, rows, sha256 } }` for every immutable evidence column. */
export async function hashImmutableEvidence(pool, manifest) {
  const { columns } = immutableEvidenceColumns(manifest);
  const client = await pool.connect();
  try {
    const result = {};
    for (const name of columns) {
      const [table, column] = name.split('.');
      const { status, rows, sha256 } = await hashEvidenceColumn(client, { table, column });
      result[name] = { status, rows, sha256 };
    }
    return result;
  } finally {
    client.release();
  }
}

/** Names every column whose digest, row count or presence differs; empty means equal. */
export function compareEvidenceHashes(before, after) {
  const changed = [];
  for (const name of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
    const left = before[name];
    const right = after[name];
    if (!left || !right || left.status !== right.status || left.sha256 !== right.sha256 || left.rows !== right.rows) changed.push(name);
  }
  return changed;
}
