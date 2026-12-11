/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Migration classes for the UUIDv7 key replacement program: the regime boundary
// and the line-2 class header. One parser serves the runner
// (config/migrations.mjs) and the lint (scripts/check-migrations.mjs). No
// imports and no SQL: the lint runs in CI before server dependencies exist.

/**
 * First migration under the program rules. Until the first program file exists
 * this is the filename prefix one second after the newest pre-program file
 * (20261122_200000_widen_reclassification_history_links.sql), so every existing
 * file is exempt and any later file is in regime. The trailing underscore makes
 * it sort like a filename under compareMigrations. The first program migration
 * replaces it with its own exact file name. Files sorting before it are never linted against
 * these rules or given session limits.
 */
export const UUID_PROGRAM_FIRST_MIGRATION = '20261122_200001_';

export const MIGRATION_CLASSES = Object.freeze(['additive', 'expand', 'contract', 'tighten']);
/** Gate behaviour belongs to the contract gate; the runner and lint only parse the class. */
export const GATED_MIGRATION_CLASSES = Object.freeze(['contract', 'tighten']);
/** `dump` takes no argument; `reconcile:<domain>` names one domain. */
export const MIGRATION_GATE_KINDS = Object.freeze(['dump', 'reconcile']);
/**
 * Reserved SQLSTATE for a failed contract precondition (class CF is unused by
 * PostgreSQL). The lint requires it in every contract file; the contract gate
 * maps it to a held outcome.
 */
export const CONTRACT_PRECONDITION_SQLSTATE = 'CF001';
export const MIGRATION_CLASS_HEADER_PREFIX = '-- classifarr-migration:';

const TIMESTAMP_PREFIX = /^(\d{8}_\d{6})(?:_|$)/;
const DOMAIN_CHARACTERS = /^[a-z][a-z0-9_]*$/;
const MAX_DOMAIN_LENGTH = 63;
const LICENCE_LINE = /^--.*\bCopyright \(C\)/;
const HEADER_KEYS = new Set(['class', 'domain', 'requires']);
const DOMAIN_REQUIRED = new Set(['expand', 'contract', 'tighten']);

/** Numeric legacy names and names without a timestamp are never in regime. */
export function isUuidProgramMigration(filename, firstMigration = UUID_PROGRAM_FIRST_MIGRATION) {
  const key = TIMESTAMP_PREFIX.exec(String(filename))?.[1];
  const boundary = TIMESTAMP_PREFIX.exec(firstMigration)?.[1];
  if (!key || !boundary) return false;
  if (key !== boundary) return key > boundary;
  return String(filename) >= firstMigration;
}

export function isGatedMigrationClass(migrationClass) {
  return GATED_MIGRATION_CLASSES.includes(migrationClass);
}

function failure(reason) {
  return Object.freeze({ ok: false, reason });
}

function parseRequires(value) {
  const gates = value.split(',');
  if (gates.some(gate => gate === '')) return { reason: 'requires_invalid' };
  if (new Set(gates).size !== gates.length) return { reason: 'requires_duplicate' };
  for (const gate of gates) {
    const [kind, argument, extra] = gate.split(':');
    if (!MIGRATION_GATE_KINDS.includes(kind)) return { reason: 'gate_unknown' };
    if (extra !== undefined) return { reason: 'requires_invalid' };
    if (kind === 'dump' && argument !== undefined) return { reason: 'requires_invalid' };
    if (kind === 'reconcile' && !isDomainSlug(argument)) return { reason: 'requires_invalid' };
  }
  return { gates };
}

/** snake_case: lowercase words of letters and digits joined by single underscores. */
function isDomainSlug(value) {
  return typeof value === 'string' && value.length <= MAX_DOMAIN_LENGTH && DOMAIN_CHARACTERS.test(value) &&
    !value.includes('__') && !value.endsWith('_');
}

/**
 * Reads the class header from line 2 of a migration file (line 1 is the licence).
 * Returns `{ ok: true, header }` or `{ ok: false, reason }` with a fixed reason id.
 *
 * Grammar: `-- classifarr-migration: class=<class> [domain=<slug>] [requires=<gate>,...]`
 */
export function parseMigrationClassHeader(contents) {
  if (typeof contents !== 'string') return failure('header_missing');
  const lines = contents.replace(/^﻿/, '').split(/\r?\n/, 3);
  if (!LICENCE_LINE.test(lines[0] ?? '')) return failure('licence_line_missing');
  const line = (lines[1] ?? '').trimEnd();
  if (!line.startsWith(MIGRATION_CLASS_HEADER_PREFIX)) return failure('header_missing');
  const body = line.slice(MIGRATION_CLASS_HEADER_PREFIX.length);
  if (!/^ \S/.test(body)) return failure('header_malformed');
  const fields = new Map();
  for (const token of body.trim().split(/ +/)) {
    const separator = token.indexOf('=');
    if (separator <= 0 || separator === token.length - 1) return failure('header_malformed');
    const key = token.slice(0, separator);
    if (!HEADER_KEYS.has(key)) return failure('key_unknown');
    if (fields.has(key)) return failure('key_duplicate');
    fields.set(key, token.slice(separator + 1));
  }
  const migrationClass = fields.get('class');
  if (migrationClass === undefined) return failure('class_missing');
  if (!MIGRATION_CLASSES.includes(migrationClass)) return failure('class_unknown');
  const domain = fields.get('domain') ?? null;
  if (domain !== null && !isDomainSlug(domain)) return failure('domain_invalid');
  if (domain === null && DOMAIN_REQUIRED.has(migrationClass)) return failure('domain_required');
  let requires = [];
  if (fields.has('requires')) {
    if (!isGatedMigrationClass(migrationClass)) return failure('requires_not_gated');
    const parsed = parseRequires(fields.get('requires'));
    if (parsed.reason) return failure(parsed.reason);
    requires = parsed.gates;
  }
  return Object.freeze({
    ok: true,
    header: Object.freeze({
      migrationClass, domain, requires: Object.freeze(requires), gated: isGatedMigrationClass(migrationClass),
    }),
  });
}
