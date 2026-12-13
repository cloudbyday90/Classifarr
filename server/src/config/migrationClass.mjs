/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Migration classes for the UUIDv7 key replacement program: the regime boundary
// and the line-2 class header. One parser serves the runner
// (config/migrations.mjs) and the lint (scripts/check-migrations.mjs). No
// imports and no SQL: the lint runs in CI before server dependencies exist.

/**
 * First migration under the program rules: the exact name of the first program
 * file, the backfill UUIDv7 constructor. Every earlier file, through
 * 20261122_200000_widen_reclassification_history_links.sql, is exempt; this file
 * and every later one is in regime. Files sorting before it are never linted
 * against these rules or given session limits.
 */
export const UUID_PROGRAM_FIRST_MIGRATION = '20261211_202315_add_backfill_uuidv7_constructor.sql';

export const MIGRATION_CLASSES = Object.freeze(['additive', 'expand', 'contract', 'tighten', 'rebuild']);
/**
 * Classes the runner applies only through the contract gate (services/contractGate.mjs). A
 * `rebuild` file empties tables the reference manifest marks `strategy: "rebuild"` and gives
 * them a UUIDv7 key in place, in one release; it always requires a verified backup.
 */
export const GATED_MIGRATION_CLASSES = Object.freeze(['contract', 'tighten', 'rebuild']);
/** `dump` takes no argument; `reconcile:<domain>` names one domain. */
export const MIGRATION_GATE_KINDS = Object.freeze(['dump', 'reconcile']);
/**
 * Reserved SQLSTATE for a failed contract precondition (class CF is unused by
 * PostgreSQL). The lint requires it in every contract file; the contract gate
 * maps it to a held outcome.
 */
export const CONTRACT_PRECONDITION_SQLSTATE = 'CF001';
/**
 * What a precondition block counts, one value per raised message:
 * `uid_missing` (a row without its own uid), `reference_uid_missing` (a
 * `<ref>_uid` sibling still NULL while the target exists), `reference_uid_mismatch`
 * (a sibling that disagrees with the target's uid) and `reference_orphaned` (the
 * target row is gone and the reference does not survive its deletion).
 */
export const CONTRACT_PRECONDITION_CHECKS = Object.freeze([
  'uid_missing', 'reference_uid_missing', 'reference_uid_mismatch', 'reference_orphaned',
]);
/** Fixed start of a precondition message; the full grammar is in parseContractPreconditionMessage. */
export const CONTRACT_PRECONDITION_MESSAGE_PREFIX = 'contract_precondition_failed reference=';
// The checks are spelled out to keep the pattern literal; a test pins them to CONTRACT_PRECONDITION_CHECKS.
const PRECONDITION_MESSAGE = /^contract_precondition_failed reference=([a-z_][a-z0-9_]{0,62}\.[a-z_][a-z0-9_]{0,62}) check=(uid_missing|reference_uid_missing|reference_uid_mismatch|reference_orphaned) count=([1-9][0-9]{0,18})$/;
export const MIGRATION_CLASS_HEADER_PREFIX = '-- classifarr-migration:';

const TIMESTAMP_PREFIX = /^(\d{8}_\d{6})(?:_|$)/;
const DOMAIN_CHARACTERS = /^[a-z][a-z0-9_]*$/;
const MAX_DOMAIN_LENGTH = 63;
const LICENCE_LINE = /^--.*\bCopyright \(C\)/;
const HEADER_KEYS = new Set(['class', 'domain', 'requires']);
const DOMAIN_REQUIRED = new Set(['expand', 'contract', 'tighten', 'rebuild']);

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
    // A rebuild has nothing to reconcile: its tables are emptied, so no row waits for a uid.
    if (migrationClass === 'rebuild' && parsed.gates.some(gate => gate.startsWith('reconcile:'))) {
      return failure('requires_reconcile_not_allowed');
    }
    requires = parsed.gates;
  }
  return Object.freeze({
    ok: true,
    header: Object.freeze({
      migrationClass, domain, requires: Object.freeze(requires), gated: isGatedMigrationClass(migrationClass),
    }),
  });
}

/**
 * The gates a gated file must pass before it is applied. A `contract` file always
 * requires `reconcile:<its domain>` and `dump`, whether its header lists them or not;
 * a `rebuild` file always requires `dump` and never a reconcile domain (the header
 * parser refuses one); a `tighten` file requires exactly what it lists. Ungated classes
 * require nothing. The runner, the upgrade hold assessment and the lint all read
 * requirements through this one function, so they cannot disagree about what a file needs.
 */
export function effectiveMigrationRequires(header) {
  if (!header?.gated) return Object.freeze([]);
  const gates = [...header.requires];
  if (header.migrationClass === 'contract') {
    const own = `reconcile:${header.domain}`;
    if (!gates.includes(own)) gates.push(own);
  }
  if ((header.migrationClass === 'contract' || header.migrationClass === 'rebuild') && !gates.includes('dump')) gates.push('dump');
  return Object.freeze(gates);
}

/**
 * Whether a file needs pre-contract work before it applies: its effective requirements name a
 * backup (`dump`) or a reconcile domain. These are the files that must sort first among a
 * release's new files (the release ordering rule, checked in CI), so the backup taken before
 * the first of them holds exactly the previous release's schema.
 */
export function requiresPreContractWork(header) {
  return effectiveMigrationRequires(header).length > 0;
}

/**
 * The release ordering rule over files in apply order: every file that requires pre-contract
 * work must sort before every file that does not. `entries` is `[{ filename, gated }]` in the
 * order the runner applies them, `gated` meaning `requiresPreContractWork`. Returns the first
 * violation as `{ gated, before }` (the gated file and the first ungated file sorting before
 * it), or null. Only the migration check applies it, to a release's new files against the
 * previous release tag. The runner does not: it cannot see release boundaries, and an upgrade
 * that skips a release must still apply the skipped release's files and this one's in one run.
 */
export function findGatedOrderViolation(entries) {
  let firstUngated = null;
  for (const entry of entries) {
    if (!entry.gated) firstUngated ??= entry.filename;
    else if (firstUngated !== null) return Object.freeze({ gated: entry.filename, before: firstUngated });
  }
  return null;
}

/** Domains named by `reconcile:<domain>` gates, in order. */
export function migrationReconcileDomains(requires) {
  return requires.filter(gate => gate.startsWith('reconcile:')).map(gate => gate.slice('reconcile:'.length));
}

/**
 * A gated file's header and effective requirements, or null for an ungated file or
 * an invalid header (the runner refuses the latter when it applies the file).
 */
export function readMigrationGates(contents) {
  const parsed = parseMigrationClassHeader(contents);
  if (!parsed.ok || !parsed.header.gated) return null;
  const requires = effectiveMigrationRequires(parsed.header);
  return Object.freeze({
    header: parsed.header,
    requires,
    reconcileDomains: Object.freeze(migrationReconcileDomains(requires)),
    dump: requires.includes('dump'),
  });
}

/**
 * Reads the message a precondition block raised with SQLSTATE CF001. Strict grammar:
 * `contract_precondition_failed reference=<table>.<column> check=<check> count=<n>`, where
 * the reference is the reference manifest id the reconciler enrols (`error_log.id` for a
 * table's own uid, `rag_logs.error_log_id` for a reference). Anything else is `null`: the
 * message is never shown or stored as text.
 */
export function parseContractPreconditionMessage(message) {
  if (typeof message !== 'string' || !message.startsWith(CONTRACT_PRECONDITION_MESSAGE_PREFIX)) return null;
  const match = PRECONDITION_MESSAGE.exec(message);
  if (!match) return null;
  const count = Number(match[3]);
  return Object.freeze({ referenceId: match[1], check: match[2], count: Number.isSafeInteger(count) ? count : null });
}
