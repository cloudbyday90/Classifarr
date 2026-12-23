/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadReferenceManifest } from '../scripts/referenceManifest/manifestSchema.mjs';
import { isUuidProgramMigration, parseMigrationClassHeader } from '../config/migrationClass.mjs';
import {
  createReconcileRegistry, enrolmentsForDomain, quoteRegistryIdentifier, UUID_RECONCILE_REGISTRY,
} from '../services/uuidReconcile/registry.mjs';

const MIGRATIONS = resolve(import.meta.dirname, '../../../database/migrations');
const own = (overrides = {}) => ({ referenceId: 'media_items.id', domain: 'media', mode: 'fill_own_uid', table: 'media_items',
  keyColumns: ['id'], uidColumn: 'uid', createdAt: { column: 'created_at', type: 'timestamptz' }, ...overrides });
const reference = (overrides = {}) => ({ referenceId: 'classification_log.media_id', domain: 'media', mode: 'fill_reference',
  table: 'classification_log', keyColumns: ['id'], uidColumn: 'media_id_uid', sourceColumn: 'media_id',
  target: { table: 'media_items', legacyColumn: 'id', uidColumn: 'uid' }, survivesTargetDeletion: true, ...overrides });

describe('registry validation', () => {
  test('accepts a key backfill followed by a reference to it, frozen, with work kinds', () => {
    const registry = createReconcileRegistry([own(), reference()]);
    expect(registry.map(entry => [entry.referenceId, entry.workKind])).toEqual([
      ['media_items.id', 'key_backfill'], ['classification_log.media_id', 'reference_reconcile']]);
    expect(Object.isFrozen(registry)).toBe(true);
    expect(Object.isFrozen(registry[1].target)).toBe(true);
    expect(enrolmentsForDomain(registry, 'media')).toHaveLength(2);
    expect(enrolmentsForDomain(registry, 'other')).toEqual([]);
  });

  test.each([
    ['a non-array', null, 'list_required'],
    ['an unknown mode', [own({ mode: 'copy' })], 'mode_invalid'],
    ['a bad domain', [own({ domain: 'Media' })], 'domain_invalid'],
    ['a quoted table name', [own({ table: 'media"items', referenceId: 'media"items.id' })], 'table_invalid'],
    ['no key columns', [own({ keyColumns: [] })], 'key_columns_invalid'],
    ['five key columns', [reference({ keyColumns: ['a', 'b', 'c', 'd', 'e'] })], 'key_columns_invalid'],
    ['duplicate key columns', [reference({ keyColumns: ['id', 'id'] })], 'key_columns_duplicate'],
    ['a composite own key', [own({ keyColumns: ['id', 'other'] })], 'own_uid_needs_one_legacy_key'],
    ['an own uid not named uid', [own({ uidColumn: 'media_uid' })], 'own_uid_column_must_be_uid'],
    ['an own uid with a target', [own({ target: { table: 'x', legacyColumn: 'id', uidColumn: 'uid' } })], 'own_uid_has_no_target'],
    ['a creation type other than a timestamp', [own({ createdAt: { column: 'created_at', type: 'date' } })], 'created_at_type_invalid'],
    ['a mismatched own reference id', [own({ referenceId: 'media_items.uid' })], 'reference_id_mismatch'],
    ['a reference sibling with another name', [reference({ uidColumn: 'media_uid' })], 'reference_uid_column_must_be_source_uid'],
    ['a reference without a target', [reference({ target: null })], 'target_invalid'],
    ['a reference without its deletion rule', [reference({ survivesTargetDeletion: undefined })], 'survives_target_deletion_invalid'],
    ['a reference with a creation time', [reference({ createdAt: { column: 'created_at', type: 'timestamptz' } })], 'reference_has_no_created_at'],
    ['a duplicate enrolment', [own(), own()], 'reference_id_duplicate'],
    ['a reference before its target backfill', [reference(), own()], 'reference_before_target_backfill'],
  ])('refuses %s', (_label, entries, reason) => {
    expect(() => createReconcileRegistry(entries)).toThrow(`uuid_reconcile_registry_invalid:${reason}`);
  });

  test('quotes only identifiers the registry pattern allows', () => {
    expect(quoteRegistryIdentifier('media_items')).toBe('"media_items"');
    for (const value of ['Media', 'a"b', 'a b', '', 'x'.repeat(64), 1]) {
      expect(() => quoteRegistryIdentifier(value)).toThrow('uuid_reconcile_identifier_invalid');
    }
  });
});

describe('production registry and the reference manifest', () => {
  const manifest = loadReferenceManifest();
  const keys = new Map(manifest.keys.map(key => [`${key.table}.${key.column}`, key]));
  const references = new Map(manifest.references.map(entry => [entry.id, entry]));
  const ENROLLED_STATES = ['expanded', 'reconciled'];

  test('every enrolment names a manifest key or reference that a phase expanded, with the same target and deletion rule', () => {
    for (const enrolment of UUID_RECONCILE_REGISTRY) {
      if (enrolment.mode === 'fill_own_uid') {
        const key = keys.get(enrolment.referenceId);
        expect(key && ENROLLED_STATES.includes(key.state)).toBe(true);
        continue;
      }
      const entry = references.get(enrolment.referenceId);
      expect(entry && ENROLLED_STATES.includes(entry.state)).toBe(true);
      expect(entry.target).toBe(`${enrolment.target.table}.${enrolment.target.legacyColumn}`);
      expect(entry.survivesTargetDeletion).toBe(enrolment.survivesTargetDeletion);
    }
  });

  test('every expanded manifest key and reference is enrolled', () => {
    const enrolled = new Set(UUID_RECONCILE_REGISTRY.map(enrolment => enrolment.referenceId));
    const expandedKeys = [...keys].filter(([, key]) => key.state === 'expanded').map(([id]) => id);
    const expandedReferences = [...references].filter(([, entry]) => entry.state === 'expanded').map(([id]) => id);
    expect([...expandedKeys, ...expandedReferences].filter(id => !enrolled.has(id))).toEqual([]);
  });

  test('every packaged gate on reconcile:<domain> names a domain with enrolments', () => {
    const missing = [];
    for (const filename of readdirSync(MIGRATIONS).filter(name => name.endsWith('.sql') && isUuidProgramMigration(name)).sort()) {
      const parsed = parseMigrationClassHeader(readFileSync(resolve(MIGRATIONS, filename), 'utf8'));
      for (const gate of parsed.ok ? parsed.header.requires : []) {
        const domain = gate.startsWith('reconcile:') ? gate.slice('reconcile:'.length) : null;
        if (domain && enrolmentsForDomain(UUID_RECONCILE_REGISTRY, domain).length === 0) missing.push(`${filename}:${domain}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
