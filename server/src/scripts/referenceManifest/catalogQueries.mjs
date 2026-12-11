/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/**
 * Read-only catalog reader for the UUIDv7 reference manifest.
 *
 * Every statement is literal SQL against pg_catalog only, so the module reads
 * no row data and needs no ownership review entry. The result is a plain,
 * normalised snapshot of base tables in `public`: columns, primary key,
 * unique, foreign key and check constraints, indexes and owned sequences.
 * The manifest diff, the reconciler registry test and the rehearsal harness
 * all consume this snapshot instead of querying the catalog themselves.
 */

const INTEGER_TYPES = Object.freeze({ int2: 'smallint', int4: 'integer', int8: 'bigint' });
const ON_DELETE_ACTIONS = Object.freeze({
    a: 'NO ACTION', r: 'RESTRICT', c: 'CASCADE', n: 'SET NULL', d: 'SET DEFAULT',
});

/** Manifest type label for a catalog column, or null when the column is not integer or UUID typed. */
export function manifestColumnType(baseTypeName, elementTypeName) {
    if (Object.hasOwn(INTEGER_TYPES, baseTypeName)) return INTEGER_TYPES[baseTypeName];
    if (baseTypeName === 'uuid') return 'uuid';
    if (typeof baseTypeName === 'string' && baseTypeName.startsWith('_')) {
        if (Object.hasOwn(INTEGER_TYPES, elementTypeName)) return `${INTEGER_TYPES[elementTypeName]}[]`;
        if (elementTypeName === 'uuid') return 'uuid[]';
    }
    return null;
}

export const isIntegerManifestType = type =>
    type === 'smallint' || type === 'integer' || type === 'bigint' ||
    type === 'smallint[]' || type === 'integer[]' || type === 'bigint[]';

export function onDeleteAction(code) {
    if (!Object.hasOwn(ON_DELETE_ACTIONS, code)) throw new Error('reference_manifest_unknown_fk_action');
    return ON_DELETE_ACTIONS[code];
}

const sortBy = (rows, key) => [...rows].sort((left, right) => key(left).localeCompare(key(right)));

/**
 * Normalise raw catalog rows into the snapshot shape. Exported separately so
 * unit tests can build synthetic catalogs without a database.
 */
export function normaliseCatalogRows({ tables, columns, constraints, indexes, sequences }) {
    const tableNames = tables.map(row => row.table_name).sort();
    const normalisedColumns = sortBy(columns.map(row => ({
        table: row.table_name,
        column: row.column_name,
        position: Number(row.position),
        dataType: row.data_type,
        type: manifestColumnType(row.base_type_name, row.element_type_name),
        notNull: row.not_null === true,
        identity: row.identity || null,
        generated: row.generated || null,
        defaultExpression: row.default_expression ?? null,
    })), row => `${row.table}\u0000${String(row.position).padStart(5, '0')}`);
    const byType = type => sortBy(constraints.filter(row => row.contype === type),
        row => `${row.table_name}\u0000${row.constraint_name}`);
    const primaryKeys = byType('p').map(row => ({ table: row.table_name, name: row.constraint_name, columns: row.columns }));
    const uniqueConstraints = byType('u').map(row => ({ table: row.table_name, name: row.constraint_name, columns: row.columns }));
    const foreignKeys = byType('f').map(row => ({
        table: row.table_name,
        name: row.constraint_name,
        columns: row.columns,
        targetSchema: row.foreign_schema,
        targetTable: row.foreign_table,
        targetColumns: row.foreign_columns,
        onDelete: onDeleteAction(row.confdeltype),
        onUpdate: onDeleteAction(row.confupdtype),
    }));
    const checks = byType('c').map(row => ({ table: row.table_name, name: row.constraint_name, definition: row.definition }));
    return {
        tables: tableNames,
        columns: normalisedColumns,
        primaryKeys,
        uniqueConstraints,
        foreignKeys,
        checks,
        indexes: sortBy(indexes.map(row => ({
            table: row.table_name,
            name: row.index_name,
            unique: row.is_unique === true,
            primary: row.is_primary === true,
            columns: row.columns,
            predicate: row.predicate ?? null,
        })), row => `${row.table}\u0000${row.name}`),
        sequences: sortBy(sequences.map(row => ({
            name: row.sequence_name,
            dataType: row.data_type,
            table: row.owner_table ?? null,
            column: row.owner_column ?? null,
            ownership: row.dependency === 'i' ? 'identity' : row.dependency === 'a' ? 'serial' : null,
        })), row => row.name),
    };
}

/**
 * Read the catalog snapshot through any client with a `query(text)` method.
 * The caller owns the transaction; a REPEATABLE READ READ ONLY transaction
 * gives one consistent snapshot across the five statements.
 */
export async function readReferenceCatalog(client) {
    const tables = await client.query(`
        SELECT c.relname AS table_name
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p')
          AND NOT c.relispartition
          AND NOT EXISTS (
              SELECT 1 FROM pg_catalog.pg_depend dep
              WHERE dep.classid = 'pg_catalog.pg_class'::pg_catalog.regclass
                AND dep.objid = c.oid AND dep.deptype = 'e'
          )
        ORDER BY c.relname
    `);
    const columns = await client.query(`
        SELECT c.relname AS table_name,
               a.attname AS column_name,
               a.attnum AS position,
               pg_catalog.format_type(a.atttypid, a.atttypmod) AS data_type,
               bt.typname AS base_type_name,
               et.typname AS element_type_name,
               a.attnotnull AS not_null,
               NULLIF(a.attidentity, '') AS identity,
               NULLIF(a.attgenerated, '') AS generated,
               pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS default_expression
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
        JOIN pg_catalog.pg_type bt ON bt.oid = CASE WHEN t.typtype = 'd' THEN t.typbasetype ELSE t.oid END
        LEFT JOIN pg_catalog.pg_type et ON et.oid = bt.typelem AND bt.typcategory = 'A'
        LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p')
          AND NOT c.relispartition
          AND NOT EXISTS (
              SELECT 1 FROM pg_catalog.pg_depend dep
              WHERE dep.classid = 'pg_catalog.pg_class'::pg_catalog.regclass
                AND dep.objid = c.oid AND dep.deptype = 'e'
          )
        ORDER BY c.relname, a.attnum
    `);
    const constraints = await client.query(`
        SELECT con.conname AS constraint_name,
               con.contype::text AS contype,
               rel.relname AS table_name,
               ARRAY(
                   SELECT a.attname::text
                   FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
                   JOIN pg_catalog.pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
                   ORDER BY k.ord
               ) AS columns,
               fn.nspname AS foreign_schema,
               frel.relname AS foreign_table,
               ARRAY(
                   SELECT a.attname::text
                   FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
                   JOIN pg_catalog.pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum
                   ORDER BY k.ord
               ) AS foreign_columns,
               con.confdeltype::text AS confdeltype,
               con.confupdtype::text AS confupdtype,
               pg_catalog.pg_get_constraintdef(con.oid) AS definition
        FROM pg_catalog.pg_constraint con
        JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = rel.relnamespace
        LEFT JOIN pg_catalog.pg_class frel ON frel.oid = con.confrelid
        LEFT JOIN pg_catalog.pg_namespace fn ON fn.oid = frel.relnamespace
        WHERE n.nspname = 'public'
          AND rel.relkind IN ('r', 'p')
          AND NOT rel.relispartition
          AND con.contype IN ('p', 'u', 'f', 'c')
          AND con.conparentid = 0
        ORDER BY rel.relname, con.conname
    `);
    const indexes = await client.query(`
        SELECT t.relname AS table_name,
               i.relname AS index_name,
               ix.indisunique AS is_unique,
               ix.indisprimary AS is_primary,
               ARRAY(
                   SELECT CASE WHEN k.attnum = 0 THEN NULL ELSE a.attname::text END
                   FROM unnest(ix.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
                   LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = ix.indrelid AND a.attnum = k.attnum
                   WHERE k.ord <= ix.indnkeyatts
                   ORDER BY k.ord
               ) AS columns,
               pg_catalog.pg_get_expr(ix.indpred, ix.indrelid) AS predicate
        FROM pg_catalog.pg_index ix
        JOIN pg_catalog.pg_class i ON i.oid = ix.indexrelid
        JOIN pg_catalog.pg_class t ON t.oid = ix.indrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public'
          AND t.relkind IN ('r', 'p')
          AND NOT t.relispartition
        ORDER BY t.relname, i.relname
    `);
    const sequences = await client.query(`
        SELECT s.relname AS sequence_name,
               pg_catalog.format_type(seq.seqtypid, NULL) AS data_type,
               owner.relname AS owner_table,
               a.attname AS owner_column,
               dep.deptype::text AS dependency
        FROM pg_catalog.pg_class s
        JOIN pg_catalog.pg_namespace n ON n.oid = s.relnamespace
        JOIN pg_catalog.pg_sequence seq ON seq.seqrelid = s.oid
        LEFT JOIN pg_catalog.pg_depend dep
               ON dep.classid = 'pg_catalog.pg_class'::pg_catalog.regclass
              AND dep.objid = s.oid
              AND dep.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass
              AND dep.refobjsubid > 0
              AND dep.deptype IN ('a', 'i')
        LEFT JOIN pg_catalog.pg_class owner ON owner.oid = dep.refobjid
        LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = dep.refobjid AND a.attnum = dep.refobjsubid
        WHERE n.nspname = 'public' AND s.relkind = 'S'
        ORDER BY s.relname
    `);
    return normaliseCatalogRows({
        tables: tables.rows,
        columns: columns.rows,
        constraints: constraints.rows,
        indexes: indexes.rows,
        sequences: sequences.rows,
    });
}
