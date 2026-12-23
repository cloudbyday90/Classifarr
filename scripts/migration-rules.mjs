/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * Lint rules for migrations under the UUIDv7 key replacement program, applied by
 * scripts/check-migrations.mjs to files at or after UUID_PROGRAM_FIRST_MIGRATION.
 * Text checks over comment-stripped SQL; they are guard rails for review, not a
 * SQL parser. Imports only dependency-free server modules, because CI runs the
 * lint before server dependencies are installed.
 */

import {
  CONTRACT_PRECONDITION_CHECKS,
  CONTRACT_PRECONDITION_MESSAGE_PREFIX,
  CONTRACT_PRECONDITION_SQLSTATE,
  effectiveMigrationRequires,
  findGatedOrderViolation,
  isGatedMigrationClass,
  parseMigrationClassHeader,
  readMigrationGates,
  requiresPreContractWork,
} from '../server/src/config/migrationClass.mjs';
import { MIGRATION_TIME_BUDGET } from '../server/src/config/migrationTimeBudget.mjs';

const DOLLAR_TAG = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/;
const UNIT_MS = { us: 0.001, ms: 1, s: 1_000, min: 60_000, h: 3_600_000, d: 86_400_000 };
const TIMEOUT_NAMES = 'lock_timeout|statement_timeout|transaction_timeout';
const UID_COLUMN = /^(?:uid|[a-z0-9_]+_uid)$/i;

/** Removes `--` and nested block comments; quoted text is kept, dollar bodies are code. */
export function stripSqlComments(sql) {
  let output = '';
  let index = 0;
  while (index < sql.length) {
    const char = sql[index];
    const next = sql[index + 1];
    if (char === "'" || char === '"') {
      let end = index + 1;
      while (end < sql.length) {
        if (sql[end] === char && sql[end + 1] === char) { end += 2; continue; }
        if (sql[end] === char) break;
        end++;
      }
      output += sql.slice(index, end + 1);
      index = end + 1;
      continue;
    }
    if (char === '$' && !/[A-Za-z0-9_]/.test(sql[index - 1] ?? '')) {
      const tag = DOLLAR_TAG.exec(sql.slice(index))?.[0];
      const close = tag ? sql.indexOf(tag, index + tag.length) : -1;
      if (tag && close !== -1) {
        output += tag + stripSqlComments(sql.slice(index + tag.length, close)) + tag;
        index = close + tag.length;
        continue;
      }
    }
    if (char === '-' && next === '-') {
      while (index < sql.length && sql[index] !== '\n') index++;
      output += ' ';
      continue;
    }
    if (char === '/' && next === '*') {
      let depth = 1;
      index += 2;
      while (index < sql.length && depth > 0) {
        if (sql[index] === '/' && sql[index + 1] === '*') { depth++; index += 2; }
        else if (sql[index] === '*' && sql[index + 1] === '/') { depth--; index += 2; }
        else index++;
      }
      output += ' ';
      continue;
    }
    output += char;
    index++;
  }
  return output;
}

/** PostgreSQL time setting value to milliseconds; null when it cannot be read. */
export function parsePostgresDurationMs(raw) {
  const value = String(raw).trim().replace(/^'(.*)'$/s, '$1').trim();
  const match = /^(\d+(?:\.\d+)?)\s*(us|ms|s|min|h|d)?$/.exec(value);
  if (!match) return null;
  return Number(match[1]) * UNIT_MS[match[2] ?? 'ms'];
}

function checkTimeoutValue(setting, rawValue, problems) {
  if (/^default$/i.test(String(rawValue).trim())) {
    problems.push(`${setting} is reset to its session default; only lower it with SET LOCAL`);
    return;
  }
  const valueMs = parsePostgresDurationMs(rawValue);
  if (valueMs === null) problems.push(`${setting} value ${rawValue} is not a literal duration`);
  else if (valueMs === 0) problems.push(`${setting} = 0 disables the bound; the budget is ${MIGRATION_TIME_BUDGET[setting]} ms`);
  else if (valueMs > MIGRATION_TIME_BUDGET[setting]) {
    problems.push(`${setting} ${rawValue} raises the ${MIGRATION_TIME_BUDGET[setting]} ms budget; files may only lower it`);
  }
}

const TRANSACTION_TIMEOUT_MESSAGE = 'transaction_timeout must not be set in a migration: the runner arms it per file, ' +
  'PostgreSQL ignores a later change except 0, which disables the bound. Lower statement_timeout instead';

function checkTimeouts(sql, problems) {
  const setPattern = new RegExp(`\\bSET\\s+(?:(SESSION|LOCAL)\\s+)?(${TIMEOUT_NAMES})\\s*(?:=|\\bTO\\b)\\s*('(?:[^']|'')*'|[^\\s;,)]+)`, 'gi');
  for (const [, scope, name, value] of sql.matchAll(setPattern)) {
    const setting = name.toLowerCase();
    if (setting === 'transaction_timeout') { problems.push(TRANSACTION_TIMEOUT_MESSAGE); continue; }
    if (scope?.toUpperCase() !== 'LOCAL') problems.push(`${setting} must be set with SET LOCAL, which ends with the file's transaction`);
    checkTimeoutValue(setting, value, problems);
  }
  const configPattern = new RegExp(`\\bset_config\\s*\\(\\s*'(${TIMEOUT_NAMES})'\\s*,\\s*([^,]+?)\\s*,\\s*([^)]+?)\\s*\\)`, 'gi');
  for (const [, name, value, isLocal] of sql.matchAll(configPattern)) {
    const setting = name.toLowerCase();
    if (setting === 'transaction_timeout') { problems.push(TRANSACTION_TIMEOUT_MESSAGE); continue; }
    if (!/^true$/i.test(isLocal)) problems.push(`set_config('${setting}', ...) must be transaction-local (true)`);
    checkTimeoutValue(setting, value, problems);
  }
  for (const [, name] of sql.matchAll(new RegExp(`\\bRESET\\s+(${TIMEOUT_NAMES}|ALL)\\b`, 'gi'))) {
    problems.push(`RESET ${name.toLowerCase()} restores the session value and removes the per-file bound`);
  }
}

/** Fragments that begin at an ALTER TABLE, including those inside DO bodies. */
function alterTableFragments(sql) {
  return sql.split(';').flatMap(piece => {
    const start = piece.search(/\bALTER\s+TABLE\b/i);
    return start === -1 ? [] : [piece.slice(start)];
  });
}

const NON_COLUMN_DROP = new Set(['COLUMN', 'CONSTRAINT', 'DEFAULT', 'NOT', 'IDENTITY', 'EXPRESSION']);

function checkExpand(sql, problems) {
  let drops = /\bDROP\s+COLUMN\b/i.test(sql);
  let renames = /\bRENAME\s+COLUMN\b/i.test(sql);
  for (const fragment of alterTableFragments(sql)) {
    for (const [, word] of fragment.matchAll(/\bDROP\s+(?:IF\s+EXISTS\s+)?("?[A-Za-z_][\w$]*"?)/gi)) {
      if (!NON_COLUMN_DROP.has(word.replaceAll('"', '').toUpperCase()) || word.startsWith('"')) drops = true;
    }
    if (/\bRENAME\s+(?!TO\b|CONSTRAINT\b|COLUMN\b)"?[A-Za-z_][\w$]*"?\s+TO\b/i.test(fragment)) renames = true;
  }
  if (drops) problems.push('an expand file may not drop a column; dropping belongs to a contract file');
  if (renames) problems.push('an expand file may not rename a column; renaming belongs to a contract file');
}

function checkUidTightening(sql, problems) {
  for (const [, column] of sql.matchAll(/\bALTER\s+(?:COLUMN\s+)?"?([A-Za-z_][\w$]*)"?\s+SET\s+NOT\s+NULL\b/gi)) {
    if (UID_COLUMN.test(column)) problems.push(`SET NOT NULL on ${column} needs a gated class (contract or tighten)`);
  }
  for (const [, name] of sql.matchAll(/\bVALIDATE\s+CONSTRAINT\s+"?([A-Za-z_][\w$]*)"?/gi)) {
    if (/(?:^|_)uid(?:_|$)/i.test(name)) problems.push(`VALIDATE CONSTRAINT ${name} on a uid column needs a gated class (contract or tighten)`);
  }
  for (const [, columns] of sql.matchAll(/\bADD\s+(?:CONSTRAINT\s+"?[A-Za-z_][\w$]*"?\s+)?PRIMARY\s+KEY\s*\(([^)]*)\)/gi)) {
    if (columns.split(',').some(column => UID_COLUMN.test(column.trim().replaceAll('"', '')))) {
      problems.push('a primary key on a uid column needs a gated class (contract or tighten)');
    }
  }
}

const PRECONDITION_CODE = CONTRACT_PRECONDITION_SQLSTATE;
const RAISES_PRECONDITION = new RegExp(`(?:\\bERRCODE\\s*=\\s*'${PRECONDITION_CODE}'|\\bSQLSTATE\\s+'${PRECONDITION_CODE}')`, 'i');
const PLACEHOLDER = '%[sIL]?';
// The raised text, before RAISE or format() fills the placeholders. The runner reads the
// filled message with parseContractPreconditionMessage; the reference may be literal or filled.
const PRECONDITION_TEMPLATE = new RegExp(`^${CONTRACT_PRECONDITION_MESSAGE_PREFIX}` +
  `(?:[a-z_][a-z0-9_]{0,62}\\.[a-z_][a-z0-9_]{0,62}|${PLACEHOLDER}) ` +
  `check=(?:${CONTRACT_PRECONDITION_CHECKS.join('|')}|${PLACEHOLDER}) count=(?:%[sL]?|[1-9][0-9]{0,18})$`);
const PRECONDITION_GRAMMAR = `'${CONTRACT_PRECONDITION_MESSAGE_PREFIX}<table>.<column> check=<` +
  `${CONTRACT_PRECONDITION_CHECKS.join('|')}> count=%'`;

/** RAISE statements that use the reserved SQLSTATE, with the DO body they sit in (null outside one). */
function preconditionRaises(sql) {
  const raises = [];
  const doBodies = [...sql.matchAll(/\bDO\s+(?:LANGUAGE\s+plpgsql\s+)?(\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$)([\s\S]*?)\1/gi)]
    .map(([, , body]) => body);
  for (const [statement] of sql.matchAll(/\bRAISE\b(?:'(?:[^']|'')*'|[^;'])*/gi)) {
    if (RAISES_PRECONDITION.test(statement)) raises.push({ statement, inDo: doBodies.some(body => body.includes(statement)) });
  }
  return raises;
}

/**
 * A gated file whose effective requirements (the same reading the runner's contract gate and the
 * upgrade assessment use) name a reconcile domain changes reconciled references: its precondition
 * block lets a failed final check hold the update and re-open the reconcile work. A contract file
 * always requires its own domain, whether or not its header lists it.
 */
function checkPreconditionRaises(sql, header, problems) {
  const gated = isGatedMigrationClass(header?.migrationClass);
  const raises = preconditionRaises(sql);
  const reconciles = effectiveMigrationRequires(header).some(gate => gate.startsWith('reconcile:'));
  if (reconciles && !raises.some(raise => raise.inDo)) {
    problems.push(`a ${header.migrationClass} file that requires reconciled data must contain a precondition DO block `
      + `that raises SQLSTATE '${PRECONDITION_CODE}'`);
  }
  if (raises.length && !gated) {
    problems.push(`SQLSTATE '${PRECONDITION_CODE}' is reserved for the precondition block of a gated file (contract or tighten)`);
    return;
  }
  for (const { statement } of raises) {
    const literals = [...statement.matchAll(/'((?:[^']|'')*)'/g)].map(([, text]) => text.replaceAll("''", "'"));
    if (!literals.some(text => PRECONDITION_TEMPLATE.test(text))) {
      problems.push(`a SQLSTATE '${PRECONDITION_CODE}' message must follow ${PRECONDITION_GRAMMAR}; ` +
        'the upgrade page shows only what this fixed form names');
    }
  }
}

/**
 * Splits comment-stripped SQL into top-level statements at semicolons outside quoted text and
 * dollar-quoted bodies. Each statement is trimmed; empty statements are dropped.
 */
export function splitSqlStatements(sql) {
  const statements = [];
  let start = 0;
  let index = 0;
  while (index < sql.length) {
    const char = sql[index];
    if (char === "'" || char === '"') {
      let end = index + 1;
      while (end < sql.length) {
        if (sql[end] === char && sql[end + 1] === char) { end += 2; continue; }
        if (sql[end] === char) break;
        end++;
      }
      index = end + 1;
      continue;
    }
    if (char === '$' && !/[A-Za-z0-9_]/.test(sql[index - 1] ?? '')) {
      const tag = DOLLAR_TAG.exec(sql.slice(index))?.[0];
      const close = tag ? sql.indexOf(tag, index + tag.length) : -1;
      if (tag && close !== -1) { index = close + tag.length; continue; }
    }
    if (char === ';') {
      statements.push(sql.slice(start, index));
      start = index + 1;
    }
    index++;
  }
  statements.push(sql.slice(start));
  return statements.map(statement => statement.trim()).filter(Boolean);
}

/**
 * The text the destructive-statement rule reads: top-level single-quoted literals are emptied
 * (they are data, such as a COMMENT ON text), while dollar-quoted bodies are kept whole,
 * literals included, because a DO block runs at migration time and EXECUTE runs its strings.
 */
function destructiveScanText(sql) {
  let output = '';
  let index = 0;
  while (index < sql.length) {
    const char = sql[index];
    if (char === "'") {
      let end = index + 1;
      while (end < sql.length) {
        if (sql[end] === "'" && sql[end + 1] === "'") { end += 2; continue; }
        if (sql[end] === "'") break;
        end++;
      }
      output += "''";
      index = end + 1;
      continue;
    }
    if (char === '$' && !/[A-Za-z0-9_]/.test(sql[index - 1] ?? '')) {
      const tag = DOLLAR_TAG.exec(sql.slice(index))?.[0];
      const close = tag ? sql.indexOf(tag, index + tag.length) : -1;
      if (tag && close !== -1) {
        output += ` ${sql.slice(index, close + tag.length)} `;
        index = close + tag.length;
        continue;
      }
    }
    output += char;
    index++;
  }
  return output;
}

/** The depth-0 text of a DELETE statement from `from` to its end (a semicolon, a closing parenthesis or a dollar tag). */
function deleteStatementTail(text, from) {
  let depth = 0;
  let tail = '';
  for (let index = from; index < text.length; index++) {
    const char = text[index];
    if (char === ';') break;
    if (char === '$' && DOLLAR_TAG.test(text.slice(index))) break;
    if (char === '(') { depth++; continue; }
    if (char === ')') { if (depth === 0) break; depth--; continue; }
    tail += depth === 0 ? char : ' ';
  }
  return tail;
}

// TRUNCATE as a statement: at the start, after a semicolon, opening a dollar body or a string
// (EXECUTE 'TRUNCATE ...'), or after a PL/pgSQL keyword. Trigger events (BEFORE TRUNCATE) and
// privileges (GRANT TRUNCATE) do not match.
const TRUNCATE_STATEMENT = /(?:^|[;']|\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$|\b(?:BEGIN|THEN|ELSE|LOOP|EXECUTE)\b)\s*TRUNCATE\b/i;

/**
 * Every program file except a `rebuild` file: no TRUNCATE, no DROP TABLE and no DELETE without a
 * WHERE clause. Emptying or dropping a table destroys rows, so it belongs only to the gated
 * rebuild class, which requires a verified backup and a table the manifest marks for it.
 */
function checkDestructiveStatements(sql, problems) {
  const text = destructiveScanText(sql);
  if (TRUNCATE_STATEMENT.test(text)) {
    problems.push('TRUNCATE empties a table; only a rebuild file may do that, for tables the reference manifest marks "strategy": "rebuild"');
  }
  if (/\bDROP\s+TABLE\b/i.test(text)) {
    problems.push('DROP TABLE destroys a table and its rows; it is not allowed in a program file');
  }
  for (const match of text.matchAll(/\bDELETE\s+FROM\b/gi)) {
    if (!/\bWHERE\b/i.test(deleteStatementTail(text, match.index + match[0].length))) {
      problems.push('DELETE without a WHERE clause empties a table; only a rebuild file may do that, with TRUNCATE');
      break;
    }
  }
}

const NAME_PART = '(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)';
const QUALIFIED_NAME = `${NAME_PART}(?:\\s*\\.\\s*${NAME_PART}){0,2}`;
const unquote = part => (part.startsWith('"') ? part.slice(1, -1).replaceAll('""', '"') : part.toLowerCase());

/** `public.t`, `"t"` and `t` are `t`; another schema keeps its prefix, so it never matches a manifest table. */
function normaliseRelationName(raw) {
  const parts = raw.match(new RegExp(NAME_PART, 'g')).map(unquote);
  if (parts.length === 2 && parts[0] === 'public') return parts[1];
  return parts.join('.');
}

/** The table of `COMMENT ON COLUMN [schema.]table.column`. */
function commentColumnTable(raw) {
  const parts = raw.match(new RegExp(NAME_PART, 'g')).map(unquote);
  if (parts.length === 3 && parts[0] === 'public') return parts[1];
  return parts.length === 2 ? parts[0] : parts.slice(0, -1).join('.');
}

const REBUILD_STATEMENTS = 'TRUNCATE, ALTER TABLE, CREATE INDEX, COMMENT ON, ALTER SEQUENCE, DROP SEQUENCE and SET LOCAL';

/** What one rebuild statement does: `{ kind, tables, sequences }`, or `{ kind: 'other' }`. */
function readRebuildStatement(statement) {
  const flat = statement.replace(/\s+/g, ' ');
  if (/^SET LOCAL\b/i.test(flat)) return { kind: 'set' };
  let match = new RegExp('^TRUNCATE (?:TABLE )?(.+?)((?: (?:RESTART|CONTINUE) IDENTITY)?(?: (?:CASCADE|RESTRICT))?)$', 'i').exec(flat);
  if (match) {
    const names = match[1].split(',').map(name => name.trim().replace(/^ONLY /i, '').replace(/ ?\*$/, ''));
    if (names.some(name => !new RegExp(`^${QUALIFIED_NAME}$`).test(name))) return { kind: 'other' };
    return { kind: 'truncate', tables: names.map(normaliseRelationName), cascade: /\bCASCADE$/i.test(match[2]) };
  }
  match = new RegExp(`^ALTER TABLE (?:IF EXISTS )?(?:ONLY )?(${QUALIFIED_NAME})(?: \\*)? `, 'i').exec(flat);
  if (match) return { kind: 'alter', tables: [normaliseRelationName(match[1])] };
  match = new RegExp(`^CREATE (?:UNIQUE )?INDEX (?:IF NOT EXISTS )?(?:${NAME_PART} )?ON (?:ONLY )?(${QUALIFIED_NAME})[ (]`, 'i').exec(flat);
  if (match) return { kind: 'index', tables: [normaliseRelationName(match[1])] };
  match = new RegExp(`^COMMENT ON TABLE (${QUALIFIED_NAME}) IS `, 'i').exec(flat);
  if (match) return { kind: 'comment', tables: [normaliseRelationName(match[1])] };
  match = new RegExp(`^COMMENT ON COLUMN (${QUALIFIED_NAME}) IS `, 'i').exec(flat);
  if (match) return { kind: 'comment', tables: [commentColumnTable(match[1])] };
  match = new RegExp(`^COMMENT ON CONSTRAINT ${NAME_PART} ON (${QUALIFIED_NAME}) IS `, 'i').exec(flat);
  if (match) return { kind: 'comment', tables: [normaliseRelationName(match[1])] };
  match = new RegExp(`^ALTER SEQUENCE (?:IF EXISTS )?(${QUALIFIED_NAME}) `, 'i').exec(flat);
  if (match) return { kind: 'sequence', sequences: [normaliseRelationName(match[1])], cascade: false };
  match = /^DROP SEQUENCE (?:IF EXISTS )?(.+?)( (?:CASCADE|RESTRICT))?$/i.exec(flat);
  if (match) {
    const names = match[1].split(',').map(name => name.trim());
    if (names.some(name => !new RegExp(`^${QUALIFIED_NAME}$`).test(name))) return { kind: 'other' };
    return { kind: 'sequence', sequences: names.map(normaliseRelationName), cascade: /CASCADE/i.test(match[2] ?? '') };
  }
  return { kind: 'other' };
}

/**
 * A `rebuild` file empties and re-keys tables the reference manifest marks `strategy: "rebuild"`.
 * It may run only plain statements of a fixed list, so every table it touches is visible here:
 * a table is touched when a statement names it as its target (TRUNCATE, ALTER TABLE, CREATE INDEX
 * ... ON, COMMENT ON TABLE/COLUMN/CONSTRAINT ... ON); a sequence is touched by ALTER or DROP
 * SEQUENCE. Every touched table must be marked and emptied by a TRUNCATE before any other
 * statement names it; every touched sequence must be a marked table's key sequence. CASCADE is
 * refused because it would reach tables the file does not name. Tables named only inside a
 * constraint definition (REFERENCES) are not counted as touched.
 */
function checkRebuild(sql, rebuildTables, problems) {
  const marked = rebuildTables ?? new Map();
  const sequences = new Set([...marked.values()].map(entry => entry?.sequence).filter(Boolean));
  const emptied = new Set();
  const unmarked = new Set();
  for (const statement of splitSqlStatements(sql)) {
    const read = readRebuildStatement(statement);
    if (read.kind === 'set') continue;
    if (read.kind === 'other') {
      problems.push(`a rebuild file may run only ${REBUILD_STATEMENTS} statements, so every table it touches can be checked; ` +
        `found: ${statement.replace(/\s+/g, ' ').slice(0, 80)}`);
      continue;
    }
    if (read.cascade) problems.push(`CASCADE is not allowed in a rebuild file; it reaches tables the file does not name: ${statement.replace(/\s+/g, ' ').slice(0, 80)}`);
    if (read.kind === 'sequence') {
      for (const name of read.sequences) {
        if (!sequences.has(name)) problems.push(`sequence ${name} is not the key sequence of a table marked "strategy": "rebuild" in the reference manifest`);
      }
      continue;
    }
    for (const table of read.tables) {
      if (!marked.has(table)) unmarked.add(table);
      if (read.kind === 'truncate') emptied.add(table);
      else if (!emptied.has(table)) problems.push(`${table} must be emptied by TRUNCATE before a rebuild file alters it`);
    }
  }
  for (const table of [...unmarked].sort()) {
    problems.push(`${table} is not marked "strategy": "rebuild" in the reference manifest; a rebuild file may touch only marked tables`);
  }
  if (emptied.size === 0) problems.push('a rebuild file must empty at least one marked table with TRUNCATE');
}

/**
 * Tables the reference manifest marks for rebuild, from the raw JSON (the lint runs before server
 * dependencies are installed, so it does not use the manifest's zod schema). Map of table to
 * `{ column, sequence }`.
 */
export function rebuildTablesFromManifest(manifest) {
  const keys = Array.isArray(manifest?.keys) ? manifest.keys : [];
  return new Map(keys.filter(key => key?.strategy === 'rebuild' && typeof key.table === 'string')
    .map(key => [key.table, { column: key.column, sequence: key.sequence }]));
}

function checkTransactionControl(sql, problems) {
  // Function and DO bodies have their own BEGIN/END; only top-level statements count.
  const topLevel = sql.replace(/(\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$)[\s\S]*?\1/g, '$1$1');
  const pieces = topLevel.split(';').map(piece => piece.trim());
  const control = pieces.some(piece => /^(?:BEGIN(?:\s+(?:WORK|TRANSACTION)\b.*)?|START\s+TRANSACTION\b.*|COMMIT\b.*|END(?:\s+(?:WORK|TRANSACTION))?|ROLLBACK(?!\s+(?:WORK\s+|TRANSACTION\s+)?TO\b).*|PREPARE\s+TRANSACTION\b.*)$/is.test(piece));
  if (control) problems.push('transaction control (BEGIN, COMMIT, ROLLBACK, END) is not allowed: the runner owns the transaction and its time bound');
}

/**
 * Problems for one in-regime file; an empty array means it passes. `rebuildTables` is the
 * manifest's rebuild-marked tables (`rebuildTablesFromManifest`); without it no table is marked,
 * so any rebuild file fails.
 */
export function lintProgramMigration(contents, { rebuildTables = new Map() } = {}) {
  const problems = [];
  const parsed = parseMigrationClassHeader(contents);
  if (!parsed.ok) {
    problems.push(`line 2 must be a valid class header (${parsed.reason}): ` +
      '-- classifarr-migration: class=<additive|expand|contract|tighten|rebuild> [domain=<slug>] [requires=<gate>,...]');
  }
  const migrationClass = parsed.ok ? parsed.header.migrationClass : null;
  const sql = stripSqlComments(String(contents).replace(/^﻿/, ''));

  if (/\b(?:CREATE\s+(?:UNIQUE\s+)?INDEX|DROP\s+INDEX|REINDEX\b[^;]*?|DETACH\s+PARTITION\b[^;]*?)\s+CONCURRENTLY\b/i.test(sql)) {
    problems.push('CONCURRENTLY cannot run inside the migration transaction');
  }
  for (const fragment of alterTableFragments(sql)) {
    if (/\bADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?[^,]*?\bDEFAULT\s+(?:(?:public|pg_catalog)\.)?(?:uuidv7|uuidv4|gen_random_uuid)\s*\(/i.test(fragment)) {
      problems.push('ADD COLUMN with a volatile UUID default rewrites the table; add the column nullable, then ALTER COLUMN ... SET DEFAULT');
      break;
    }
  }
  if (!isGatedMigrationClass(migrationClass)) checkUidTightening(sql, problems);
  checkTimeouts(sql, problems);
  checkTransactionControl(sql, problems);
  if (migrationClass === 'expand') checkExpand(sql, problems);
  if (migrationClass === 'rebuild') checkRebuild(sql, rebuildTables, problems);
  else checkDestructiveStatements(sql, problems);
  checkPreconditionRaises(sql, parsed.ok ? parsed.header : null, problems);
  return problems;
}

/*
 * Release ordering. A file that needs pre-contract work (effective requires include a reconciled
 * domain or a backup) must sort before every new file of the same release that does not: the
 * runner holds before applying anything otherwise. The release boundary is the newest `v*` tag
 * reachable from HEAD; files absent from that tag are this release's new files.
 */

const RELEASE_TAG = /^v(\d+)\.(\d+)\.(\d+)([a-z]?)(?:-([0-9A-Za-z.-]+))?$/;

function parseReleaseTag(tag) {
  const match = RELEASE_TAG.exec(tag);
  if (!match) return null;
  return { numbers: match.slice(1, 4).map(Number), letter: match[4], prerelease: match[5] ? match[5].split('.') : null };
}

function comparePrerelease(a, b) {
  if (a === null || b === null) return a === b ? 0 : (a === null ? 1 : -1);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    if (a[index] === undefined || b[index] === undefined) return a[index] === undefined ? -1 : 1;
    const [left, right] = [a[index], b[index]];
    const [leftNumber, rightNumber] = [/^\d+$/.test(left), /^\d+$/.test(right)];
    if (leftNumber && rightNumber && Number(left) !== Number(right)) return Number(left) - Number(right);
    if (leftNumber !== rightNumber) return leftNumber ? -1 : 1;
    if (!leftNumber && left !== right) return left < right ? -1 : 1;
  }
  return 0;
}

/** Semantic-version order for release tags (`v1.2.3`, `v1.2.3c-beta`); tags that do not parse sort first. */
export function compareReleaseTags(a, b) {
  const [left, right] = [parseReleaseTag(a), parseReleaseTag(b)];
  if (!left || !right) return (left ? 1 : 0) - (right ? 1 : 0);
  for (let index = 0; index < 3; index += 1) {
    if (left.numbers[index] !== right.numbers[index]) return left.numbers[index] - right.numbers[index];
  }
  if (left.letter !== right.letter) return left.letter < right.letter ? -1 : 1;
  return comparePrerelease(left.prerelease, right.prerelease);
}

/**
 * The previous release and its migration files, read through `git(args)` (returns { status, stdout }).
 * HEAD's own tags are excluded, so a release build is checked against the release before it.
 * Returns { tag, files } or { skipped: <reason> } when history or tags are unavailable.
 */
export function readReleaseBoundary(git) {
  const shallow = git(['rev-parse', '--is-shallow-repository']);
  if (shallow.status !== 0) return { skipped: 'git history is unavailable' };
  if (shallow.stdout.trim() === 'true') return { skipped: 'the checkout is shallow' };
  const lines = result => (result.status === 0 ? result.stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean) : null);
  const reachable = lines(git(['tag', '--merged', 'HEAD', '--list', 'v*']));
  const atHead = new Set(lines(git(['tag', '--points-at', 'HEAD'])) ?? []);
  const tags = (reachable ?? []).filter(tag => !atHead.has(tag) && parseReleaseTag(tag));
  if (tags.length === 0) return { skipped: 'no earlier release tag is reachable' };
  const tag = tags.sort(compareReleaseTags).at(-1);
  const listed = lines(git(['ls-tree', '--name-only', tag, '--', 'database/migrations/']));
  if (listed === null) return { skipped: `the files of ${tag} cannot be listed` };
  return { tag, files: listed.map(name => name.split('/').at(-1)).filter(name => name.endsWith('.sql')) };
}

/**
 * The first new file that needs pre-contract work but sorts after a new file that does not,
 * or null. `files` maps each current filename to its contents; `released` holds the boundary's.
 */
export function findReleaseOrderViolation(files, released) {
  const known = new Set(released);
  const fresh = Object.keys(files).filter(name => !known.has(name)).sort();
  return findGatedOrderViolation(fresh.map(filename => {
    const gates = readMigrationGates(files[filename]);
    return { filename, gated: Boolean(gates) && requiresPreContractWork(gates.header) };
  }));
}