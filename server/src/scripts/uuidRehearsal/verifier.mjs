/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import pg from 'pg';
import { parseJsonPath } from '../referenceManifest/jsonPaths.mjs';
import { referenceColumns } from '../referenceManifest/manifestSchema.mjs';
import { SHIFTED_JSON_ENCODINGS, SHIFTED_JSON_ROLES } from './amplifierPlan.mjs';

/**
 * Manifest-driven verification of one rehearsal database. A snapshot holds, for the
 * tables present: row counts; for every manifest reference, how many non-null values do
 * not resolve to a target row; for every declared JSON `link` and `idempotency_key` path,
 * how many integral values it holds and how many do not resolve; and a few sampled keys
 * per sequence-keyed table. `compareSnapshots` turns two snapshots into named findings:
 * a constrained reference with any orphan, a loose reference or JSON path with more
 * unresolved values than before, a row count that changed, a sampled legacy key that no
 * longer finds its row, or a `uid` / `legacy_id` lookup that disagrees with the legacy key.
 * A table a `rebuild` file converted is expected to be empty with a `uuidv7()` key instead.
 */

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;
const CONSTRAINED = new Set(['fk', 'shared_pk']);
/** Bookkeeping the migration under test is expected to change; the ledger is compared on its own. */
export const COUNT_EXEMPT_TABLES = Object.freeze(['schema_migrations', 'schema_upgrade_work']);

const q = value => {
  if (!IDENTIFIER.test(value)) throw new Error('verifier_identifier_invalid');
  return pg.escapeIdentifier(value);
};

function splitColumnRef(value) {
  const dot = value.indexOf('.');
  return { table: value.slice(0, dot), columns: value.slice(dot + 1).split('+') };
}

/** Manifest JSON path to a PostgreSQL SQL/JSON path (lax mode). */
export function toSqlJsonPath(path) {
  const text = parseJsonPath(path).map(segment => {
    if (segment.kind === 'key') return `."${segment.name.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
    if (segment.kind === 'descend') return `.**."${segment.name.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
    if (segment.kind === 'member') return '.*';
    return '[*]';
  }).join('');
  return `$${text}`;
}

async function readShape(client) {
  const { rows } = await client.query(`SELECT c.relname AS table_name, a.attname AS column_name
    FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped`);
  const shape = new Map();
  for (const row of rows) {
    if (!shape.has(row.table_name)) shape.set(row.table_name, new Set());
    shape.get(row.table_name).add(row.column_name);
  }
  return shape;
}

const has = (shape, table, columns) => shape.has(table) && columns.every(column => shape.get(table).has(column));

function referenceSql(reference, shape) {
  const columns = referenceColumns(reference);
  const targets = (Array.isArray(reference.target) ? reference.target : [reference.target]).map(splitColumnRef);
  if (!has(shape, reference.table, columns) || !targets.every(target => has(shape, target.table, target.columns))) return null;
  if (reference.kind === 'array') {
    const target = targets[0];
    return `SELECT count(*)::text AS orphans FROM public.${q(reference.table)} AS r CROSS JOIN LATERAL unnest(r.${q(columns[0])}) AS e(value)
      WHERE e.value IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.${q(target.table)} AS t WHERE t.${q(target.columns[0])} = e.value)`;
  }
  const missing = targets.map(target => `NOT EXISTS (SELECT 1 FROM public.${q(target.table)} AS t WHERE ${
    target.columns.map((column, index) => `t.${q(column)} = r.${q(columns[index])}`).join(' AND ')})`).join(' AND ');
  return `SELECT count(*)::text AS orphans FROM public.${q(reference.table)} AS r
    WHERE ${columns.map(column => `r.${q(column)} IS NOT NULL`).join(' AND ')} AND ${missing}`;
}

const INTEGRAL = {
  number: "jsonb_typeof(v.value) = 'number' AND v.value::text ~ '^[0-9]{1,18}$'",
  decimal_text: "jsonb_typeof(v.value) = 'string' AND (v.value #>> '{}') ~ '^[0-9]{1,18}$'",
  number_or_text: "(v.value #>> '{}') ~ '^[0-9]{1,18}$' AND jsonb_typeof(v.value) IN ('number', 'string')",
};

function jsonPathSql({ table, column, path, encoding, targets }) {
  const missing = targets.map(target => `NOT EXISTS (SELECT 1 FROM public.${q(target.table)} AS t WHERE t.${q(target.columns[0])} = (v.value #>> '{}')::bigint)`).join(' AND ');
  return `SELECT count(*)::text AS total, count(*) FILTER (WHERE ${missing})::text AS unresolved
    FROM public.${q(table)} AS s CROSS JOIN LATERAL jsonb_path_query(s.${q(column)}::jsonb, ${pg.escapeLiteral(toSqlJsonPath(path))}) AS v(value)
    WHERE ${INTEGRAL[encoding]}`;
}

const INTEGER_KEY_TYPES = new Set(['smallint', 'integer', 'bigint']);

/** Type and default of each manifest key column present: `{ table: { type, default } }`. */
async function readKeyShapes(client, manifest, shape) {
  const keyShapes = {};
  for (const key of manifest.keys) {
    if (!has(shape, key.table, [key.column])) continue;
    const { rows } = await client.query(`SELECT format_type(a.atttypid, a.atttypmod) AS type, pg_get_expr(d.adbin, d.adrelid) AS default_expression
      FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE n.nspname = 'public' AND c.relname = $1 AND a.attname = $2 AND NOT a.attisdropped`, [key.table, key.column]);
    keyShapes[key.table] = { type: rows[0]?.type ?? null, default: rows[0]?.default_expression ?? null };
  }
  return keyShapes;
}

/** One verification snapshot. `client` is a dedicated connection. */
export async function captureVerificationSnapshot(client, manifest, { sampleKeys = null } = {}) {
  const shape = await readShape(client);
  const keyShapes = await readKeyShapes(client, manifest, shape);
  const counts = {};
  for (const table of [...shape.keys()].sort()) {
    counts[table] = (await client.query(`SELECT count(*)::text AS count FROM public.${q(table)}`)).rows[0].count;
  }
  const references = {};
  for (const reference of manifest.references) {
    const sql = referenceSql(reference, shape);
    references[reference.id] = sql === null
      ? { kind: reference.kind, status: 'absent', orphans: null }
      : { kind: reference.kind, status: 'checked', orphans: (await client.query(sql)).rows[0].orphans };
  }
  const jsonPaths = {};
  for (const entry of manifest.jsonColumns) {
    for (const path of entry.paths ?? []) {
      if (!SHIFTED_JSON_ROLES.includes(path.role) || !SHIFTED_JSON_ENCODINGS.includes(path.encoding)) continue;
      const id = `${entry.table}.${entry.column}#${path.path}`;
      const targets = (Array.isArray(path.target) ? path.target : [path.target]).map(splitColumnRef);
      if (!has(shape, entry.table, [entry.column]) || !targets.every(target => has(shape, target.table, target.columns))) {
        jsonPaths[id] = { status: 'absent', total: null, unresolved: null };
        continue;
      }
      const { rows } = await client.query(jsonPathSql({ table: entry.table, column: entry.column, path: path.path, encoding: path.encoding, targets }));
      jsonPaths[id] = { status: 'checked', total: rows[0].total, unresolved: rows[0].unresolved };
    }
  }
  const keys = {};
  // A key that is no longer an integer (a rebuilt or contracted table) has no legacy key to sample or look up here.
  const integerKey = key => has(shape, key.table, [key.column]) && INTEGER_KEY_TYPES.has(keyShapes[key.table]?.type);
  for (const key of manifest.keys) {
    if (!integerKey(key)) continue;
    if (sampleKeys) {
      keys[key.table] = sampleKeys[key.table] ?? [];
      continue;
    }
    const { rows } = await client.query(`SELECT DISTINCT value::text AS value FROM (
        (SELECT ${q(key.column)} AS value FROM public.${q(key.table)} ORDER BY 1 ASC LIMIT 1)
        UNION ALL (SELECT ${q(key.column)} FROM public.${q(key.table)} ORDER BY 1 DESC LIMIT 1)) AS sampled ORDER BY 1`);
    keys[key.table] = rows.map(row => row.value);
  }
  const lookups = {};
  for (const key of manifest.keys) {
    if (!integerKey(key)) continue;
    const found = [];
    for (const value of keys[key.table] ?? []) {
      const legacy = Number((await client.query(`SELECT count(*) AS count FROM public.${q(key.table)} WHERE ${q(key.column)} = $1::bigint`, [value])).rows[0].count);
      const result = { key: value, legacy };
      if (has(shape, key.table, ['uid'])) {
        const { rows } = await client.query(`SELECT count(*) AS count FROM public.${q(key.table)} AS t
          WHERE t.uid = (SELECT s.uid FROM public.${q(key.table)} AS s WHERE s.${q(key.column)} = $1::bigint) AND t.${q(key.column)} = $1::bigint`, [value]);
        result.uid = Number(rows[0].count);
      }
      if (has(shape, key.table, ['legacy_id'])) {
        const { rows } = await client.query(`SELECT count(*) AS count FROM public.${q(key.table)} WHERE legacy_id = $1::bigint`, [value]);
        result.legacyId = Number(rows[0].count);
      }
      found.push(result);
    }
    lookups[key.table] = found;
  }
  return { counts, references, jsonPaths, keys, lookups, keyShapes };
}

const UUIDV7_DEFAULT = 'uuidv7()';

/**
 * Tables a rebuild file converted between `before` and `after`: marked for rebuild in the
 * manifest (`rebuildTables`), with an integer key before and a uuid key after.
 */
export function rebuiltTables(before, after, rebuildTables = []) {
  return [...rebuildTables].filter(table => INTEGER_KEY_TYPES.has(before.keyShapes?.[table]?.type)
    && after.keyShapes?.[table]?.type === 'uuid').sort();
}

/**
 * Findings when `after` is checked against `before` (`[]` means the check passes). Row
 * counts are compared for tables present in both, except upgrade bookkeeping. A table a
 * rebuild file converted (see `rebuiltTables`) must instead be empty with a `uuidv7()` key
 * default: a rebuild empties it on purpose, its old keys are never looked up, and its own
 * JSON paths hold nothing afterwards. Marked tables carry no immutable evidence and nothing
 * points at them (the manifest validator refuses the marker otherwise), so evidence digests
 * and references elsewhere are unaffected.
 */
export function compareSnapshots(before, after, { rebuildTables = [] } = {}) {
  const findings = [];
  const rebuilt = new Set(rebuiltTables(before, after, rebuildTables));
  for (const table of rebuilt) {
    if (after.counts[table] !== '0') findings.push(`rebuilt table ${table} holds ${after.counts[table]} row(s); a rebuild empties it`);
    if (after.keyShapes[table].default !== UUIDV7_DEFAULT) {
      findings.push(`rebuilt table ${table} key default is ${after.keyShapes[table].default ?? 'missing'}, not ${UUIDV7_DEFAULT}`);
    }
  }
  for (const [table, shape] of Object.entries(before.keyShapes ?? {})) {
    const next = after.keyShapes?.[table];
    if (rebuilt.has(table) || !INTEGER_KEY_TYPES.has(shape.type) || !next || next.type === shape.type) continue;
    // Fail closed: a converted key outside a rebuild would skip its legacy lookups here.
    findings.push(`key of ${table} changed from ${shape.type} to ${next.type} outside a rebuild; legacy lookups after a contract are not verified yet`);
  }
  for (const [table, count] of Object.entries(before.counts)) {
    if (COUNT_EXEMPT_TABLES.includes(table) || rebuilt.has(table)) continue;
    if (!(table in after.counts)) findings.push(`table ${table} is missing`);
    else if (after.counts[table] !== count) findings.push(`row count of ${table} changed from ${count} to ${after.counts[table]}`);
  }
  for (const [id, entry] of Object.entries(after.references)) {
    if (entry.status !== 'checked') continue;
    const previous = before.references[id];
    if (CONSTRAINED.has(entry.kind) && entry.orphans !== '0') findings.push(`constrained reference ${id} has ${entry.orphans} orphan(s)`);
    else if (previous?.status === 'checked' && BigInt(entry.orphans) > BigInt(previous.orphans)) {
      findings.push(`reference ${id} has ${entry.orphans} unresolved value(s), up from ${previous.orphans}`);
    }
  }
  for (const [id, entry] of Object.entries(after.jsonPaths)) {
    const previous = before.jsonPaths[id];
    if (entry.status !== 'checked' || previous?.status !== 'checked') continue;
    if (rebuilt.has(id.slice(0, id.indexOf('.')))) {
      if (entry.total !== '0') findings.push(`JSON path ${id} of a rebuilt table holds ${entry.total} value(s)`);
      continue;
    }
    if (entry.total !== previous.total) findings.push(`JSON path ${id} holds ${entry.total} value(s), not ${previous.total}`);
    if (BigInt(entry.unresolved) > BigInt(previous.unresolved)) findings.push(`JSON path ${id} has ${entry.unresolved} unresolved value(s), up from ${previous.unresolved}`);
  }
  for (const [table, results] of Object.entries(after.lookups)) {
    for (const result of results) {
      if (result.legacy !== 1) findings.push(`legacy key ${table}.${result.key} finds ${result.legacy} row(s)`);
      if (result.uid !== undefined && result.uid !== 1) findings.push(`uid lookup of ${table}.${result.key} disagrees with the legacy key`);
      if (result.legacyId !== undefined && result.legacyId > 1) findings.push(`legacy_id ${table}.${result.key} finds ${result.legacyId} rows`);
    }
  }
  return findings;
}

/** Totals for the receipt. */
export function summarizeSnapshot(snapshot) {
  const references = Object.values(snapshot.references).filter(entry => entry.status === 'checked');
  const paths = Object.values(snapshot.jsonPaths).filter(entry => entry.status === 'checked');
  const lookups = Object.values(snapshot.lookups).flat();
  return {
    tables: Object.keys(snapshot.counts).length,
    rows: Object.values(snapshot.counts).reduce((sum, count) => sum + BigInt(count), 0n),
    referencesChecked: references.length,
    constrainedOrphans: references.filter(entry => CONSTRAINED.has(entry.kind)).reduce((sum, entry) => sum + BigInt(entry.orphans), 0n),
    looseUnresolved: references.filter(entry => !CONSTRAINED.has(entry.kind)).reduce((sum, entry) => sum + BigInt(entry.orphans), 0n),
    jsonPathsChecked: paths.length,
    jsonValues: paths.reduce((sum, entry) => sum + BigInt(entry.total), 0n),
    jsonUnresolved: paths.reduce((sum, entry) => sum + BigInt(entry.unresolved), 0n),
    legacyLookups: lookups.length,
    uidLookups: lookups.filter(result => result.uid !== undefined).length,
    legacyIdLookups: lookups.filter(result => result.legacyId !== undefined).length,
  };
}
