/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/**
 * One table-shape description for the rehearsal amplifier, read either from the
 * checked-in schema snapshot (`database/schema/current.sql`, for unit tests) or
 * from a rehearsal database's catalog. Both readers produce:
 *
 * `{ tables: Map<name, { name, columns: Map<name, column>, primaryKey: string[] | null,
 *    uniqueIndexes: [{ name, primary, partial, nullsNotDistinct, elements }] }> }`
 *
 * where a column is `{ name, type, elementType, maxLength, generated, identity }` and an
 * index element is `{ column }`, `{ column, jsonKey }` for `(column ->> 'key')`, or
 * `{ expression }` for anything else.
 */

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;
const COLUMN_NAME = /^"?([a-z_][a-z0-9_]*)"?$/;
const COLUMN_MODIFIER = /^(?:[a-z_][a-z0-9_.]*|ASC|DESC|NULLS|FIRST|LAST)$/;

/** `column [opclass] [ASC|DESC] [NULLS FIRST|LAST]` to the column name, or null. */
function columnElement(text) {
  const [name, ...modifiers] = text.split(/\s+/);
  const match = COLUMN_NAME.exec(name);
  return match && modifiers.every(modifier => COLUMN_MODIFIER.test(modifier)) ? match[1] : null;
}
const JSON_KEY_ELEMENT = /^\(*"?([a-z_][a-z0-9_]*)"? ->> '([^']{1,120})'(?:::text)?\)*$/;

/** Split a parenthesised list at its top-level commas. */
function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let quoted = false;
  let current = '';
  for (const character of text) {
    if (character === "'") quoted = !quoted;
    if (!quoted && character === '(') depth += 1;
    if (!quoted && character === ')') depth -= 1;
    if (!quoted && depth === 0 && character === ',') {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += character;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

/** The text inside the parentheses that open at `start`, or null. */
function balancedFrom(text, start) {
  if (text[start] !== '(') return null;
  let depth = 0;
  let quoted = false;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (character === "'") quoted = !quoted;
    if (quoted) continue;
    if (character === '(') depth += 1;
    if (character === ')') {
      depth -= 1;
      if (depth === 0) return { inner: text.slice(start + 1, index), end: index + 1 };
    }
  }
  return null;
}

export function parseIndexElement(text) {
  const trimmed = text.trim();
  const json = JSON_KEY_ELEMENT.exec(trimmed);
  if (json && trimmed.startsWith('(')) return { column: json[1], jsonKey: json[2] };
  const column = columnElement(trimmed);
  if (column) return { column };
  return { expression: trimmed };
}

/**
 * Parse `CREATE UNIQUE INDEX name ON public.table USING btree (...) [NULLS NOT DISTINCT] [WHERE ...]`
 * as printed by pg_dump and pg_get_indexdef. Returns null for anything else.
 */
export function parseIndexDefinition(definition) {
  const head = /^CREATE UNIQUE INDEX "?([a-z_][a-z0-9_]*)"? ON (?:ONLY )?(?:public\.)?"?([a-z_][a-z0-9_]*)"? USING [a-z]+ /.exec(String(definition));
  if (!head) return null;
  const list = balancedFrom(definition, head[0].length);
  if (!list) return null;
  const rest = definition.slice(list.end);
  return {
    name: head[1],
    table: head[2],
    elements: splitTopLevel(list.inner).map(parseIndexElement),
    nullsNotDistinct: /^\s*NULLS NOT DISTINCT/.test(rest),
    partial: /\bWHERE\b/.test(rest),
  };
}

function parseColumnType(rawType) {
  const type = rawType.trim().replace(/^public\./, '');
  const isArray = type.endsWith('[]');
  const base = isArray ? type.slice(0, -2) : type;
  const length = /^(?:character varying|character|varchar|char)\((\d+)\)$/.exec(base);
  const unsized = base.replace(/\([0-9,]+\)$/, '');
  return {
    type: unsized + (isArray ? '[]' : ''),
    elementType: isArray ? unsized : null,
    maxLength: length ? Number(length[1]) : null,
  };
}

function newTable(name) {
  return { name, columns: new Map(), primaryKey: null, uniqueIndexes: [] };
}

const COLUMN_LINE = /^ {4}"?([a-z_][a-z0-9_]*)"? (.+)$/;

/** Shapes from a pg_dump schema snapshot. Only the public schema's ordinary tables are read. */
export function parseSnapshotCatalog(sql) {
  const tables = new Map();
  const text = String(sql).replace(/\r\n/g, '\n');
  for (const match of text.matchAll(/^CREATE TABLE public\.([a-z_][a-z0-9_]*) \(\n([\s\S]*?)\n\)/gm)) {
    const table = newTable(match[1]);
    for (const line of match[2].split('\n')) {
      if (/^ {4}CONSTRAINT /.test(line)) continue;
      const column = COLUMN_LINE.exec(line);
      if (!column) continue;
      const typeText = column[2].replace(/,$/, '').replace(/ (?:CONSTRAINT|DEFAULT|NOT NULL|GENERATED|COLLATE)\b.*$/, '');
      table.columns.set(column[1], {
        name: column[1], ...parseColumnType(typeText),
        generated: / GENERATED ALWAYS AS \(/.test(line), identity: null,
      });
    }
    tables.set(table.name, table);
  }
  for (const match of text.matchAll(/^ALTER TABLE ONLY public\.([a-z_][a-z0-9_]*)\n {4}ADD CONSTRAINT ([a-z0-9_]+) (PRIMARY KEY|UNIQUE(?: NULLS NOT DISTINCT)?) \(([^)]*)\)/gm)) {
    const table = tables.get(match[1]);
    if (!table) continue;
    const columns = match[4].split(',').map(column => column.trim().replace(/"/g, ''));
    if (match[3] === 'PRIMARY KEY') table.primaryKey = columns;
    table.uniqueIndexes.push({ name: match[2], primary: match[3] === 'PRIMARY KEY', partial: false,
      nullsNotDistinct: match[3].includes('NULLS NOT DISTINCT'), elements: columns.map(column => ({ column })) });
  }
  for (const match of text.matchAll(/^CREATE UNIQUE INDEX .*;$/gm)) {
    const parsed = parseIndexDefinition(match[0].replace(/;$/, ''));
    const table = parsed && tables.get(parsed.table);
    if (table) table.uniqueIndexes.push({ name: parsed.name, primary: false, partial: parsed.partial,
      nullsNotDistinct: parsed.nullsNotDistinct, elements: parsed.elements });
  }
  for (const match of text.matchAll(/^ALTER TABLE public\.([a-z_][a-z0-9_]*) ALTER COLUMN ([a-z_][a-z0-9_]*) ADD GENERATED (ALWAYS|BY DEFAULT) AS IDENTITY/gm)) {
    const column = tables.get(match[1])?.columns.get(match[2]);
    if (column) column.identity = match[3] === 'ALWAYS' ? 'always' : 'default';
  }
  return { tables };
}

/** Shapes from a rehearsal database's catalog (public schema, ordinary and partitioned tables). */
export async function readLiveCatalog(client) {
  const tables = new Map();
  const columns = await client.query(`SELECT c.relname AS table_name, a.attname AS column_name,
      format_type(a.atttypid, a.atttypmod) AS column_type, a.attgenerated <> '' AS generated, a.attidentity AS identity
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY c.relname, a.attnum`);
  for (const row of columns.rows) {
    if (!IDENTIFIER.test(row.table_name) || !IDENTIFIER.test(row.column_name)) continue;
    if (!tables.has(row.table_name)) tables.set(row.table_name, newTable(row.table_name));
    tables.get(row.table_name).columns.set(row.column_name, {
      name: row.column_name, ...parseColumnType(row.column_type), generated: row.generated === true,
      identity: row.identity === 'a' ? 'always' : row.identity === 'd' ? 'default' : null,
    });
  }
  const indexes = await client.query(`SELECT c.relname AS table_name, x.indisprimary AS is_primary,
      pg_catalog.pg_get_indexdef(x.indexrelid) AS definition
    FROM pg_catalog.pg_index x
    JOIN pg_catalog.pg_class c ON c.oid = x.indrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND x.indisunique
    ORDER BY c.relname, x.indexrelid`);
  for (const row of indexes.rows) {
    const table = tables.get(row.table_name);
    const parsed = parseIndexDefinition(row.definition);
    if (!table || !parsed) continue;
    if (row.is_primary) table.primaryKey = parsed.elements.map(element => element.column ?? null);
    table.uniqueIndexes.push({ name: parsed.name, primary: row.is_primary === true, partial: parsed.partial,
      nullsNotDistinct: parsed.nullsNotDistinct, elements: parsed.elements });
  }
  return { tables };
}
