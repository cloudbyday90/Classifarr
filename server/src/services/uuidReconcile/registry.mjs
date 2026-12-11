/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import pg from 'pg';

/**
 * Enrolments of the background UUID reconciler. Each one names a column that a
 * conversion phase has expanded and that the reconciler fills and verifies:
 *
 * - `fill_own_uid`: a table's own `uid`, backfilled with
 *   classifarr_backfill_uuidv7 in (creation millisecond, legacy id) order, clamped
 *   to the ceiling the expand file saved. Work kind `key_backfill`.
 * - `fill_reference`: a `<column>_uid` sibling, copied from the target row's `uid`
 *   by joining on the legacy value. Work kind `reference_reconcile`.
 *
 * `referenceId` is the reference manifest id (`table.column`) and the work key.
 * Identifiers come only from this frozen list, are checked against a strict
 * pattern here and are quoted again where SQL is built. No request input ever
 * reaches them. The list is empty until a phase enrols its first column.
 */

export const RECONCILE_MODES = Object.freeze(['fill_own_uid', 'fill_reference']);
export const WORK_KIND_BY_MODE = Object.freeze({ fill_own_uid: 'key_backfill', fill_reference: 'reference_reconcile' });
const CREATED_AT_TYPES = new Set(['timestamptz', 'timestamp']);
const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;
const DOMAIN = /^[a-z][a-z0-9_]{0,62}$/;
const MAX_KEY_COLUMNS = 4;

function fail(index, reason) {
  throw new Error(`uuid_reconcile_registry_invalid:${reason}`, { cause: { index } });
}

function identifier(value, index, field) {
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) fail(index, `${field}_invalid`);
  return value;
}

/** Quotes an identifier that the registry already validated. Never called with request input. */
export function quoteRegistryIdentifier(value) {
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) throw new Error('uuid_reconcile_identifier_invalid');
  return pg.escapeIdentifier(value);
}

function normaliseEnrolment(entry, index) {
  if (!entry || typeof entry !== 'object') fail(index, 'entry_invalid');
  const mode = entry.mode;
  if (!RECONCILE_MODES.includes(mode)) fail(index, 'mode_invalid');
  if (typeof entry.domain !== 'string' || !DOMAIN.test(entry.domain)) fail(index, 'domain_invalid');
  const table = identifier(entry.table, index, 'table');
  if (!Array.isArray(entry.keyColumns) || entry.keyColumns.length < 1 || entry.keyColumns.length > MAX_KEY_COLUMNS) {
    fail(index, 'key_columns_invalid');
  }
  const keyColumns = entry.keyColumns.map(column => identifier(column, index, 'key_column'));
  if (new Set(keyColumns).size !== keyColumns.length) fail(index, 'key_columns_duplicate');
  const uidColumn = identifier(entry.uidColumn, index, 'uid_column');
  const base = { domain: entry.domain, mode, workKind: WORK_KIND_BY_MODE[mode], table, keyColumns: Object.freeze(keyColumns), uidColumn };
  if (mode === 'fill_own_uid') {
    if (keyColumns.length !== 1) fail(index, 'own_uid_needs_one_legacy_key');
    if (uidColumn !== 'uid') fail(index, 'own_uid_column_must_be_uid');
    if (entry.sourceColumn != null || entry.target != null) fail(index, 'own_uid_has_no_target');
    let createdAt = null;
    if (entry.createdAt != null) {
      if (!CREATED_AT_TYPES.has(entry.createdAt.type)) fail(index, 'created_at_type_invalid');
      createdAt = Object.freeze({ column: identifier(entry.createdAt.column, index, 'created_at_column'), type: entry.createdAt.type });
    }
    const referenceId = `${table}.${keyColumns[0]}`;
    if (entry.referenceId !== referenceId) fail(index, 'reference_id_mismatch');
    return Object.freeze({ ...base, referenceId, createdAt, sourceColumn: null, target: null, survivesTargetDeletion: false });
  }
  const sourceColumn = identifier(entry.sourceColumn, index, 'source_column');
  if (uidColumn !== `${sourceColumn}_uid`) fail(index, 'reference_uid_column_must_be_source_uid');
  if (!entry.target || typeof entry.target !== 'object') fail(index, 'target_invalid');
  const target = Object.freeze({
    table: identifier(entry.target.table, index, 'target_table'),
    legacyColumn: identifier(entry.target.legacyColumn, index, 'target_legacy_column'),
    uidColumn: identifier(entry.target.uidColumn, index, 'target_uid_column'),
  });
  if (typeof entry.survivesTargetDeletion !== 'boolean') fail(index, 'survives_target_deletion_invalid');
  if (entry.createdAt != null) fail(index, 'reference_has_no_created_at');
  const referenceId = `${table}.${sourceColumn}`;
  if (entry.referenceId !== referenceId) fail(index, 'reference_id_mismatch');
  return Object.freeze({ ...base, referenceId, createdAt: null, sourceColumn, target, survivesTargetDeletion: entry.survivesTargetDeletion });
}

/**
 * Validates and freezes a registry. Order is the order work runs in: a table's own
 * uid must come before every reference that copies it, so a reference never walks
 * while its target is still being backfilled.
 */
export function createReconcileRegistry(entries) {
  if (!Array.isArray(entries)) throw new Error('uuid_reconcile_registry_invalid:list_required');
  const enrolments = entries.map(normaliseEnrolment);
  const ids = new Set();
  enrolments.forEach((enrolment, index) => {
    if (ids.has(enrolment.referenceId)) fail(index, 'reference_id_duplicate');
    ids.add(enrolment.referenceId);
  });
  enrolments.forEach((enrolment, index) => {
    if (enrolment.mode !== 'fill_reference') return;
    const ownIndex = enrolments.findIndex(other => other.mode === 'fill_own_uid' && other.table === enrolment.target.table);
    if (ownIndex > index) fail(index, 'reference_before_target_backfill');
  });
  return Object.freeze(enrolments);
}

/** Production enrolments. Empty until a conversion phase expands its first column. */
export const UUID_RECONCILE_REGISTRY = createReconcileRegistry([]);

export function enrolmentsForDomain(registry, domain) {
  return registry.filter(enrolment => enrolment.domain === domain);
}
