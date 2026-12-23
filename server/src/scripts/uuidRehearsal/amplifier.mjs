/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import pg from 'pg';
import { computeGroupSteps, offsetOverflowIssues, resolveAmplifierPlan } from './amplifierPlan.mjs';
import { readLiveCatalog } from './catalogShape.mjs';
import { HARNESS_INDEX_BUILD_SETTINGS } from './rehearsalContainer.mjs';

/**
 * Executes the amplifier plan on a rehearsal database: k − 1 copies of every row of every
 * cloned table in one `INSERT … SELECT … CROSS JOIN generate_series(1, k − 1)` per table, in
 * foreign-key order. The load runs with `session_replication_role = replica` (the container
 * role is a superuser): the ingestion compatibility fence and the evidence protection
 * triggers would otherwise reject or rewrite clones, and foreign keys are not re-checked row
 * by row (the verifier checks every reference afterwards). HNSW and IVFFlat indexes of cloned
 * tables are dropped before the load and created once after it with their original
 * definitions. Sequences are advanced past the largest written key.
 *
 * JSON paths are shifted by a temporary PL/pgSQL helper in its own schema, dropped again
 * before anything is measured, so the catalog the migration sees is the restored one.
 */

export const HELPER_SCHEMA = 'uuid_rehearsal_amplifier';
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

const HELPER_SQL = `CREATE SCHEMA ${HELPER_SCHEMA};
CREATE FUNCTION ${HELPER_SCHEMA}.shift(doc jsonb, path text[], delta bigint, encoding text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $shift$
DECLARE
  head text;
  rest text[];
  member text;
  result jsonb;
BEGIN
  IF doc IS NULL THEN
    RETURN NULL;
  END IF;
  IF cardinality(path) = 0 THEN
    IF jsonb_typeof(doc) = 'number' AND encoding IN ('number', 'number_or_text') AND doc::text ~ '^[0-9]{1,18}$' THEN
      RETURN to_jsonb(doc::text::bigint + delta);
    ELSIF jsonb_typeof(doc) = 'string' AND encoding IN ('decimal_text', 'number_or_text') AND (doc #>> '{}') ~ '^[0-9]{1,18}$' THEN
      RETURN to_jsonb(((doc #>> '{}')::bigint + delta)::text);
    END IF;
    RETURN doc;
  END IF;
  head := path[1];
  rest := path[2:cardinality(path)];
  IF head = 'e' THEN
    IF jsonb_typeof(doc) <> 'array' THEN
      RETURN doc;
    END IF;
    SELECT COALESCE(jsonb_agg(${HELPER_SCHEMA}.shift(element, rest, delta, encoding) ORDER BY position), '[]'::jsonb)
      INTO result FROM jsonb_array_elements(doc) WITH ORDINALITY AS a(element, position);
    RETURN result;
  ELSIF head = 'm' THEN
    IF jsonb_typeof(doc) <> 'object' THEN
      RETURN doc;
    END IF;
    SELECT COALESCE(jsonb_object_agg(key, ${HELPER_SCHEMA}.shift(value, rest, delta, encoding)), '{}'::jsonb)
      INTO result FROM jsonb_each(doc);
    RETURN result;
  END IF;
  member := substr(head, 3);
  IF jsonb_typeof(doc) <> 'object' OR NOT (doc ? member) THEN
    RETURN doc;
  END IF;
  RETURN jsonb_set(doc, ARRAY[member], ${HELPER_SCHEMA}.shift(doc -> member, rest, delta, encoding));
END
$shift$;`;

const quote = value => {
  if (!IDENTIFIER.test(value)) throw new Error('amplifier_identifier_invalid');
  return pg.escapeIdentifier(value);
};

/** `k:<name>` for a member, `e` for any array element, `m` for any object member. */
export function encodeJsonPathSegments(segments) {
  return segments.map(segment => {
    if (segment.kind === 'key') return `k:${segment.name}`;
    if (segment.kind === 'element') return 'e';
    if (segment.kind === 'member') return 'm';
    throw new Error('amplifier_json_segment_unsupported');
  });
}

/** SQL for one transform of `value` (a text expression) for copy `copy` (an integer expression). */
export function transformExpression(transform, value, copy, { maxLength = null } = {}) {
  const seed = `convert_to(${value}::text || ':' || ${copy}::text, 'UTF8')`;
  switch (transform.kind) {
    case 'suffix': {
      const suffix = `'_c' || ${copy}::text`;
      const kept = maxLength ? `left(${value}::text, ${Number(maxLength)} - length(${suffix}))` : `${value}::text`;
      return `${kept} || ${suffix}`;
    }
    case 'hex': {
      const prefix = transform.prefix ? `${pg.escapeLiteral(transform.prefix)} || ` : '';
      return `${prefix}left(encode(sha256(${seed}), 'hex'), ${Number(transform.length ?? 64)})`;
    }
    case 'token':
      return `${pg.escapeLiteral(transform.prefix)} || left(translate(encode(sha256(${seed}), 'base64'), '+/=', '-_'), ${Number(transform.length)})`;
    case 'uuid':
      return `md5(${seed})::uuid`;
    default:
      throw new Error('amplifier_transform_unknown');
  }
}

function columnExpression(column, steps, copy) {
  const source = `src.${quote(column.name)}`;
  const { rule } = column;
  if (rule.kind === 'offset') return `${source} + ${copy} * ${steps.get(rule.group)}::bigint`;
  if (rule.kind === 'offsetArray') {
    const element = column.elementType;
    if (!['smallint', 'integer', 'bigint'].includes(element)) throw new Error('amplifier_array_type_unsupported');
    return `CASE WHEN ${source} IS NULL THEN NULL ELSE COALESCE((SELECT array_agg(element + ${copy} * ${steps.get(rule.group)}::bigint ORDER BY position)
      FROM unnest(${source}) WITH ORDINALITY AS u(element, position)), '{}')::${element}[] END`;
  }
  if (rule.kind === 'transform') {
    return `CASE WHEN ${source} IS NULL THEN NULL ELSE (${transformExpression(rule.transform, source, copy, { maxLength: column.maxLength })}) END`;
  }
  return source;
}

function jsonExpression(table, column, expression, steps, copy) {
  const shifts = table.jsonShifts.get(column.name) ?? [];
  const members = table.memberTransforms.get(column.name) ?? [];
  if (shifts.length === 0 && members.length === 0) return expression;
  let value = `(${expression})::jsonb`;
  for (const shift of shifts) {
    const path = `ARRAY[${encodeJsonPathSegments(shift.segments).map(segment => pg.escapeLiteral(segment)).join(', ')}]::text[]`;
    value = `${HELPER_SCHEMA}.shift(${value}, ${path}, ${copy} * ${steps.get(shift.group)}::bigint, ${pg.escapeLiteral(shift.encoding)})`;
  }
  for (const transform of members) {
    const key = pg.escapeLiteral(transform.key);
    const changed = transformExpression(transform, `(${value} ->> ${key})`, copy);
    value = `CASE WHEN jsonb_typeof(${value} -> ${key}) = 'string' THEN jsonb_set(${value}, ARRAY[${key}], to_jsonb(${changed})) ELSE ${value} END`;
  }
  return column.type === 'json' ? `(${value})::json` : value;
}

/** The single clone statement of one table, or null when the table is not cloned. */
export function buildCloneStatement(table, { steps, copies }) {
  if (!table.amplify || copies < 2) return null;
  const copy = 'c.n';
  const columns = table.columns.filter(column => column.rule.kind !== 'generated');
  const expressions = columns.map(column => jsonExpression(table, column, columnExpression(column, steps, copy), steps, copy));
  return `INSERT INTO public.${quote(table.name)} (${columns.map(column => quote(column.name)).join(', ')})` +
    `${table.identityAlways ? ' OVERRIDING SYSTEM VALUE' : ''}\n` +
    `SELECT ${expressions.join(',\n  ')}\nFROM public.${quote(table.name)} AS src CROSS JOIN generate_series(1, ${Number(copies) - 1}) AS c(n)`;
}

async function countRows(client, tables) {
  const counts = new Map();
  for (const name of tables) {
    const { rows } = await client.query(`SELECT count(*)::text AS count FROM public.${quote(name)}`);
    counts.set(name, BigInt(rows[0].count));
  }
  return counts;
}

/** The largest key each sequence-keyed table has issued: max(key) or the sequence position. */
async function readMaxKeys(client, plan, manifest) {
  const maxKeys = new Map();
  for (const key of manifest.keys) {
    if (!plan.tables.get(key.table)?.amplify) continue;
    const { rows } = await client.query(`SELECT GREATEST(
        COALESCE((SELECT max(${quote(key.column)}) FROM public.${quote(key.table)}), 0),
        (SELECT CASE WHEN is_called THEN last_value ELSE 0 END FROM public.${quote(key.sequence)}))::text AS largest`);
    maxKeys.set(key.table, BigInt(rows[0].largest));
  }
  return maxKeys;
}

async function vectorIndexes(client, tables) {
  const { rows } = await client.query(`SELECT c.relname AS table_name, i.relname AS index_name, pg_catalog.pg_get_indexdef(x.indexrelid) AS definition
    FROM pg_catalog.pg_index x
    JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
    JOIN pg_catalog.pg_class c ON c.oid = x.indrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_am am ON am.oid = i.relam
    WHERE n.nspname = 'public' AND am.amname IN ('hnsw', 'ivfflat') ORDER BY 1, 2`);
  return rows.filter(row => tables.has(row.table_name) && IDENTIFIER.test(row.index_name));
}

/**
 * Plans and loads `copies` copies. Returns the fidelity record for the receipt. Throws with
 * every plan issue named when the plan is not safe to run.
 */
export async function amplifyDatabase({ pool, manifest, hints, copies, monotonicNow = () => performance.now() }) {
  const client = await pool.connect();
  try {
    const catalog = await readLiveCatalog(client);
    const plan = resolveAmplifierPlan({ manifest, hints, catalog });
    const tableNames = [...catalog.tables.keys()].sort();
    const before = await countRows(client, tableNames);
    const maxKeys = await readMaxKeys(client, plan, manifest);
    const steps = computeGroupSteps({ groups: plan.groups, maxKeys, gap: hints.gap });
    const issues = [...plan.issues, ...(copies > 1 ? offsetOverflowIssues({ plan, steps, k: copies }) : [])];
    if (issues.length) {
      throw new Error(`The amplifier plan is not safe to run (${issues.length} issue(s)): ` +
        issues.slice(0, 8).map(entry => `${entry.code} ${entry.subject}`).join('; '));
    }
    const timings = { loadMs: 0, vectorIndexMs: 0 };
    const cloned = new Set([...plan.tables.values()].filter(table => table.amplify && (before.get(table.name) ?? 0n) > 0n).map(table => table.name));
    let rebuilt = [];
    if (copies > 1 && cloned.size > 0) {
      const indexes = await vectorIndexes(client, cloned);
      await client.query(HELPER_SQL);
      await client.query('SET session_replication_role = replica');
      // The ingestion fence triggers are ENABLE ALWAYS; the copies are written as a protocol-aware writer.
      await client.query("SELECT set_config('classifarr.ingestion_protocol', '1', false)");
      try {
        for (const index of indexes) await client.query(`DROP INDEX public.${quote(index.index_name)}`);
        const loadStarted = monotonicNow();
        for (const name of plan.order) {
          if (!cloned.has(name)) continue;
          await client.query(buildCloneStatement(plan.tables.get(name), { steps, copies }));
        }
        timings.loadMs = Math.round(monotonicNow() - loadStarted);
        for (const key of manifest.keys) {
          if (!cloned.has(key.table)) continue;
          await client.query(`SELECT setval($1::regclass, (SELECT max(${quote(key.column)}) FROM public.${quote(key.table)}), true)`,
            [`public.${quote(key.sequence)}`]);
        }
        const indexStarted = monotonicNow();
        for (const [name, value] of Object.entries(HARNESS_INDEX_BUILD_SETTINGS)) await client.query(`SET ${name} = '${value}'`);
        for (const index of indexes) await client.query(index.definition);
        timings.vectorIndexMs = Math.round(monotonicNow() - indexStarted);
        rebuilt = indexes.map(index => `${index.table_name}.${index.index_name}`);
      } finally {
        await client.query('RESET session_replication_role');
        for (const name of Object.keys(HARNESS_INDEX_BUILD_SETTINGS)) await client.query(`RESET ${name}`);
        await client.query("SELECT set_config('classifarr.ingestion_protocol', '', false)");
        await client.query(`DROP SCHEMA IF EXISTS ${HELPER_SCHEMA} CASCADE`);
      }
      await client.query('ANALYZE');
    }
    const after = await countRows(client, tableNames);
    const tables = tableNames.map(name => {
      const table = plan.tables.get(name);
      return { table: name, amplified: table.amplify, category: table.category, rowsBefore: before.get(name), rowsAfter: after.get(name) };
    });
    return {
      copies,
      gap: hints.gap,
      steps: Object.fromEntries([...steps].map(([group, step]) => [group, step])),
      order: plan.order.filter(name => cloned.has(name)),
      selfReferences: plan.selfReferences,
      vectorIndexesRebuilt: rebuilt,
      timings,
      tables,
      notAmplified: [...plan.tables.values()].filter(table => !table.amplify)
        .map(table => ({ table: table.name, category: table.category, reason: table.reason })),
    };
  } finally {
    client.release();
  }
}
