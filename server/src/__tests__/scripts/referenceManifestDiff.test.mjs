/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';

import { manifestColumnType, normaliseCatalogRows, readReferenceCatalog } from '../../scripts/referenceManifest/catalogQueries.mjs';
import {
    diffReferenceManifest, formatReferenceManifestDiff, proposeReferenceManifestChanges,
} from '../../scripts/referenceManifest/manifestDiff.mjs';
import { validateReferenceManifest } from '../../scripts/referenceManifest/manifestSchema.mjs';
import { renderReferenceManifestReport, runReferenceManifestReport } from '../../scripts/runReferenceManifestReport.mjs';

const clone = value => structuredClone(value);
const column = (table, name, type, extra = {}) => ({
    table, column: name, position: 1, dataType: type ?? 'text', type, notNull: false, identity: null, generated: null, defaultExpression: null, ...extra,
});

/** Synthetic catalog: parent(id serial), child(id identity, parent_id FK, note_parent_id loose, attempts). */
function legacyCatalog() {
    return {
        tables: ['child', 'parent'],
        columns: [
            column('parent', 'id', 'integer', { notNull: true, defaultExpression: "nextval('parent_id_seq'::regclass)" }),
            column('parent', 'name', null),
            column('child', 'id', 'bigint', { notNull: true, identity: 'a' }),
            column('child', 'parent_id', 'integer'),
            column('child', 'note_parent_id', 'bigint'),
            column('child', 'attempts', 'integer'),
        ],
        primaryKeys: [
            { table: 'child', name: 'child_pkey', columns: ['id'] },
            { table: 'parent', name: 'parent_pkey', columns: ['id'] },
        ],
        uniqueConstraints: [],
        foreignKeys: [{
            table: 'child', name: 'child_parent_id_fkey', columns: ['parent_id'], targetSchema: 'public', targetTable: 'parent',
            targetColumns: ['id'], onDelete: 'CASCADE', onUpdate: 'NO ACTION',
        }],
        checks: [],
        indexes: [
            { table: 'child', name: 'child_pkey', unique: true, primary: true, columns: ['id'], predicate: null },
            { table: 'parent', name: 'parent_pkey', unique: true, primary: true, columns: ['id'], predicate: null },
        ],
        sequences: [
            { name: 'child_id_seq', dataType: 'bigint', table: 'child', column: 'id', ownership: 'identity' },
            { name: 'parent_id_seq', dataType: 'integer', table: 'parent', column: 'id', ownership: 'serial' },
        ],
    };
}

function legacyManifest() {
    return {
        contract: 'classifarr.reference-manifest.v1',
        snapshotMigration: '20261122_200000_example.sql',
        keys: [
            { table: 'child', column: 'id', type: 'bigint', sequence: 'child_id_seq', generator: 'identity', exposure: 'D', legacy: 'drop', phase: 2, state: 'legacy' },
            { table: 'parent', column: 'id', type: 'integer', sequence: 'parent_id_seq', generator: 'serial', exposure: 'C', legacy: 'retain', phase: 7, state: 'legacy' },
        ],
        references: [
            { id: 'child.note_parent_id', table: 'child', column: 'note_parent_id', type: 'bigint', kind: 'loose', target: 'parent.id',
                onDelete: null, survivesTargetDeletion: true, role: 'evidence', writers: 'unreviewed', phase: 7, state: 'legacy' },
            { id: 'child.parent_id', table: 'child', column: 'parent_id', type: 'integer', kind: 'fk', target: 'parent.id',
                constraint: 'child_parent_id_fkey', onDelete: 'CASCADE', survivesTargetDeletion: false, role: 'link',
                writers: ['server/src/scripts/runReferenceManifestReport.mjs'], phase: 7, state: 'legacy' },
        ],
        nonReferenceIntegers: { child: ['attempts'] },
        sharedKeys: [],
        compositeKeys: [],
        existingUuidKeys: [],
        gateway: {
            diffed: false,
            schemas: ['ollama_gateway'],
            keys: 'Gateway tables are already keyed by uuidv7.',
            frozenArchiveRule: 'Frozen gateway catalogs are never rewritten.',
            references: [{
                id: 'ollama_gateway.request_binding.source_task_id', schema: 'ollama_gateway', table: 'request_binding', column: 'source_task_id',
                type: 'text', encoding: 'decimal_text', kind: 'loose', target: 'task_queue.id', constraint: 'request_binding_task_source',
                survivesTargetDeletion: true, writers: ['server/src/ollamaGateway/requestBindingRepository.mjs'], phase: 3, state: 'legacy',
            }],
        },
        textIdColumns: [],
        jsonColumns: [],
        cursors: [],
        externalSurfaces: [],
    };
}

const codes = findings => findings.map(finding => `${finding.code} ${finding.subject}`);
const key = (manifest, table) => manifest.keys.find(entry => entry.table === table);
const reference = (manifest, id) => manifest.references.find(entry => entry.id === id);

function addUid(catalog, table, { defaultExpression = 'uuidv7()', unique = true, check = true } = {}) {
    catalog.columns.push(column(table, 'uid', 'uuid', { defaultExpression }));
    if (unique) catalog.indexes.push({ table, name: `${table}_uid_key`, unique: true, primary: false, columns: ['uid'], predicate: null });
    if (check) catalog.checks.push({ table, name: `${table}_uid_v7`, definition: 'CHECK ((uuid_extract_version(uid) = 7))' });
}

describe('manifest structure rules', () => {
    test('accepts the synthetic manifest', () => {
        expect(validateReferenceManifest(legacyManifest())).toEqual([]);
    });

    test('rejects duplicate ids, double classification and inconsistent fields', () => {
        const manifest = legacyManifest();
        manifest.references.push(clone(manifest.references[0]));
        manifest.nonReferenceIntegers.child.push('note_parent_id');
        manifest.nonReferenceIntegers.child.sort();
        reference(manifest, 'child.parent_id').survivesTargetDeletion = true;
        key(manifest, 'child').legacy = 'retain';
        const issues = validateReferenceManifest(manifest);
        expect(issues).toEqual(expect.arrayContaining([
            'references: id child.note_parent_id is listed more than once',
            'classification: child.note_parent_id is classified more than once',
            'child.parent_id: a constrained reference cannot survive target deletion',
            'child.id: class D and rebuilt keys drop the legacy value and every other key retains it',
        ]));
    });

    test('requires a reason for retained entries, discriminators for polymorphic references and sharedKeys for loose keys', () => {
        const manifest = legacyManifest();
        key(manifest, 'parent').state = 'retained';
        Object.assign(reference(manifest, 'child.note_parent_id'), { kind: 'polymorphic', target: ['parent.id', 'child.id'] });
        manifest.references.push({ id: 'child.id', table: 'child', column: 'id', type: 'bigint', kind: 'loose_pk', target: 'parent.id',
            onDelete: null, survivesTargetDeletion: true, role: 'evidence', writers: 'unreviewed', phase: 7, state: 'legacy' });
        const issues = validateReferenceManifest(manifest);
        expect(issues).toEqual(expect.arrayContaining([
            'parent.id: reason is required for, and only for, state retained',
            'child.note_parent_id: polymorphic reference needs a discriminator',
            'child.id: a loose_pk reference needs a sharedKeys entry',
            'classification: child.id is classified more than once',
        ]));
    });

    test('the rebuild marker is accepted on a key nothing points at, with legacy drop', () => {
        const manifest = legacyManifest();
        // child is a class D leaf: no reference, JSON path, cursor, text ID column or surface targets it.
        key(manifest, 'child').strategy = 'rebuild';
        expect(validateReferenceManifest(manifest)).toEqual([]);
        key(manifest, 'child').state = 'contracted';
        expect(validateReferenceManifest(manifest)).toEqual([]);
        // A class C key may be rebuilt, but it then drops its legacy value too.
        const configuration = legacyManifest();
        Object.assign(key(configuration, 'child'), { exposure: 'C', legacy: 'drop', strategy: 'rebuild' });
        expect(validateReferenceManifest(configuration)).toEqual([]);
        key(configuration, 'child').legacy = 'retain';
        expect(validateReferenceManifest(configuration)).toEqual(expect.arrayContaining([
            'child.id: class D and rebuilt keys drop the legacy value and every other key retains it',
            'child.id: strategy rebuild drops the legacy value; legacy must be drop',
        ]));
        key(manifest, 'child').strategy = 'migrate';
        expect(validateReferenceManifest(manifest).some(issue => issue.startsWith('keys.0.strategy'))).toBe(true);
    });

    test('the rebuild marker is refused on a table anything kept points at', () => {
        const manifest = legacyManifest();
        // parent is the target of a foreign key and a loose reference.
        Object.assign(key(manifest, 'parent'), { strategy: 'rebuild', exposure: 'D', legacy: 'drop' });
        expect(validateReferenceManifest(manifest)).toEqual([
            'parent.id: strategy rebuild is refused: reference child.note_parent_id (loose) points at it',
            'parent.id: strategy rebuild is refused: reference child.parent_id (fk) points at it',
        ]);

        const refused = issues => validateReferenceManifest(issues).filter(issue => issue.startsWith('child.id: strategy rebuild'));
        const marked = () => {
            const value = legacyManifest();
            key(value, 'child').strategy = 'rebuild';
            return value;
        };
        const json = (paths, table = 'parent') => ({ table, column: 'payload', type: 'jsonb', phase: 7, ids: 'paths',
            writers: ['server/src/scripts/runReferenceManifestReport.mjs'], paths });
        const path = extra => ({ path: '$.child', target: 'child.id', encoding: 'number', role: 'link', immutable: false, ...extra });

        let manifestWith = marked();
        manifestWith.jsonColumns.push(json([path({ role: 'idempotency_key' })]));
        expect(refused(manifestWith)).toEqual(['child.id: strategy rebuild is refused: JSON path parent.payload#$.child (idempotency_key) points at it']);

        manifestWith = marked();
        manifestWith.jsonColumns.push(json([{ path: '$.note', target: 'parent.id', encoding: 'number', role: 'evidence', immutable: true,
            evidenceScope: '$' }], 'child'));
        expect(refused(manifestWith)).toEqual(['child.id: strategy rebuild is refused: JSON path child.payload#$.note is immutable evidence']);

        manifestWith = marked();
        manifestWith.textIdColumns.push({ table: 'parent', column: 'child_ref', type: 'text', class: 'internal_ref', target: 'child.id',
            encoding: 'decimal_text', role: 'link', immutable: false, phase: 2, writers: [], note: 'A test-only text reference.' });
        manifestWith.textIdColumns.push({ table: 'child', column: 'proof', type: 'text', class: 'internal_ref', target: 'parent.id',
            encoding: 'decimal_text', role: 'evidence', immutable: true, phase: 7, writers: [], note: 'A test-only immutable column.' });
        expect(refused(manifestWith)).toEqual([
            'child.id: strategy rebuild is refused: text ID column parent.child_ref points at it',
            'child.id: strategy rebuild is refused: text ID column child.proof is immutable evidence',
        ]);

        manifestWith = marked();
        manifestWith.cursors.push({ id: 'parent.child_scan', storage: 'transient', target: 'child.id', ordering: 'Ascending child id.',
            consumers: ['server/src/scripts/runReferenceManifestReport.mjs'], phase: 2 });
        manifestWith.externalSurfaces.push({ id: 'child.route', kind: 'rest_path', format: '/api/child/:id', carries: ['child.id'],
            producers: [], parsers: ['server/src/scripts/runReferenceManifestReport.mjs'], legacyResolution: 'none_historical',
            immutable: false, phase: 2, note: 'A test-only route carrying child ids.' });
        manifestWith.gateway.references[0].target = 'child.id';
        expect(refused(manifestWith)).toEqual([
            'child.id: strategy rebuild is refused: gateway reference ollama_gateway.request_binding.source_task_id points at it',
            'child.id: strategy rebuild is refused: cursor parent.child_scan points at it',
            'child.id: strategy rebuild is refused: external surface child.route carries its IDs',
        ]);

        for (const exposure of ['A', 'B', 'E']) {
            manifestWith = marked();
            Object.assign(key(manifestWith, 'child'), { exposure, legacy: 'drop' });
            expect(refused(manifestWith)).toEqual([expect.stringContaining(`is refused for exposure ${exposure}`)]);
        }
        manifestWith = marked();
        key(manifestWith, 'child').state = 'expanded';
        expect(refused(manifestWith)).toEqual(['child.id: strategy rebuild moves from legacy straight to contracted; state expanded is refused']);
    });

    test('rejects malformed writer paths and unknown fields through zod', () => {
        const manifest = legacyManifest();
        reference(manifest, 'child.parent_id').writers = ['../outside.mjs'];
        manifest.extra = true;
        const issues = validateReferenceManifest(manifest);
        expect(issues.some(issue => issue.startsWith('references.1.writers.0'))).toBe(true);
        expect(issues.some(issue => issue.includes('extra'))).toBe(true);
    });
});

describe('catalog diff: legacy state', () => {
    test('a matching manifest has no findings', () => {
        expect(diffReferenceManifest(legacyManifest(), legacyCatalog())).toEqual([]);
        expect(formatReferenceManifestDiff([])).toBe('Reference manifest matches the catalog.');
    });

    test('reports unlisted and stale keys, constraints and integer columns', () => {
        const catalog = legacyCatalog();
        catalog.tables.push('extra');
        catalog.columns.push(column('extra', 'id', 'integer'), column('child', 'retries', 'smallint'));
        catalog.primaryKeys.push({ table: 'extra', name: 'extra_pkey', columns: ['id'] });
        catalog.sequences.push({ name: 'extra_id_seq', dataType: 'integer', table: 'extra', column: 'id', ownership: 'serial' });
        catalog.foreignKeys.push({ table: 'child', name: 'child_extra_fkey', columns: ['retries'], targetSchema: 'public',
            targetTable: 'extra', targetColumns: ['id'], onDelete: 'SET NULL', onUpdate: 'NO ACTION' });
        catalog.columns = catalog.columns.filter(entry => entry.column !== 'attempts');
        const manifest = legacyManifest();
        manifest.keys.push({ table: 'gone', column: 'id', type: 'integer', sequence: 'gone_id_seq', generator: 'serial', exposure: 'D', legacy: 'drop', phase: 2, state: 'legacy' });
        const findings = diffReferenceManifest(manifest, catalog);
        expect(codes(findings)).toEqual([
            'column_stale child.attempts',
            'column_unclassified child.retries',
            'column_unclassified extra.id',
            'fk_unlisted child.retries',
            'key_stale gone.id',
            'key_unlisted extra.id',
        ]);
        const text = formatReferenceManifestDiff(findings);
        expect(text).toContain('fk_unlisted (1)');
        expect(text).toContain('child_extra_fkey -> extra.id ON DELETE SET NULL');
        const proposal = proposeReferenceManifestChanges(manifest, catalog, findings);
        expect(proposal.add.keys).toEqual([expect.objectContaining({ table: 'extra', sequence: 'extra_id_seq', generator: 'serial', exposure: '?' })]);
        expect(proposal.add.references).toEqual([expect.objectContaining({ id: 'child.retries', kind: 'fk', constraint: 'child_extra_fkey', onDelete: 'SET NULL' })]);
        expect(proposal.remove).toEqual(['child.attempts: nonReferenceIntegers column is not in the catalog', 'gone.id: table is not in the catalog']);
    });

    test('reports mis-typed constraints: columns, target and ON DELETE', () => {
        const catalog = legacyCatalog();
        Object.assign(catalog.foreignKeys[0], { onDelete: 'SET NULL', targetTable: 'child' });
        catalog.columns.find(entry => entry.column === 'parent_id').type = 'bigint';
        const findings = diffReferenceManifest(legacyManifest(), catalog);
        expect(findings.map(finding => finding.detail)).toEqual(expect.arrayContaining([
            'target: manifest parent.id, catalog child.id',
            'ON DELETE: manifest CASCADE, catalog SET NULL',
            'parent_id: manifest integer, catalog bigint',
        ]));
        catalog.foreignKeys[0].name = 'renamed_fkey';
        expect(codes(diffReferenceManifest(legacyManifest(), catalog))).toEqual(expect.arrayContaining([
            'fk_stale child.parent_id', 'fk_unlisted child.parent_id',
        ]));
    });

    test('checks a multi-column constraint and a constraint to a non-key unique column', () => {
        const catalog = legacyCatalog();
        catalog.columns.push(column('child', 'code', null), column('parent', 'code', null), column('parent', 'rank', 'integer'),
            column('child', 'parent_ref', 'integer'), column('child', 'parent_rank', 'integer'));
        catalog.foreignKeys.push(
            { table: 'child', name: 'child_code_fkey', columns: ['code'], targetSchema: 'public', targetTable: 'parent', targetColumns: ['code'], onDelete: 'CASCADE', onUpdate: 'NO ACTION' },
            { table: 'child', name: 'child_pair_fkey', columns: ['parent_ref', 'parent_rank'], targetSchema: 'public', targetTable: 'parent', targetColumns: ['id', 'rank'], onDelete: 'RESTRICT', onUpdate: 'NO ACTION' },
        );
        const manifest = legacyManifest();
        manifest.nonReferenceIntegers.parent = ['rank'];
        manifest.references.push(
            { id: 'child.code', table: 'child', column: 'code', type: 'text', kind: 'fk', target: 'parent.code', constraint: 'child_code_fkey',
                onDelete: 'CASCADE', survivesTargetDeletion: false, role: 'link', writers: 'unreviewed', phase: 4, state: 'legacy' },
            { id: 'child.parent_ref+parent_rank', table: 'child', columns: ['parent_ref', 'parent_rank'], type: 'integer', kind: 'fk', target: 'parent.id+rank',
                constraint: 'child_pair_fkey', onDelete: 'RESTRICT', survivesTargetDeletion: false, role: 'link', writers: 'unreviewed', phase: 7, state: 'legacy' },
        );
        expect(validateReferenceManifest(manifest)).toEqual([]);
        expect(diffReferenceManifest(manifest, catalog)).toEqual([]);
        Object.assign(catalog.foreignKeys[2], { targetColumns: ['id', 'code'], onDelete: 'CASCADE' });
        catalog.foreignKeys[1].targetColumns = ['name'];
        expect(diffReferenceManifest(manifest, catalog).map(finding => finding.detail)).toEqual([
            'target: manifest parent.code, catalog parent.name',
            'target: manifest parent.id+rank, catalog parent.id,code',
            'ON DELETE: manifest RESTRICT, catalog CASCADE',
        ]);
        reference(manifest, 'child.code').type = 'character(64)';
        expect(diffReferenceManifest(manifest, catalog).map(finding => finding.detail)).toContain('code: manifest character(64), catalog text');
    });

    test('a loose reference that has a constraint must change kind', () => {
        const manifest = legacyManifest();
        const catalog = legacyCatalog();
        catalog.foreignKeys.push({ table: 'child', name: 'child_note_fkey', columns: ['note_parent_id'], targetSchema: 'public',
            targetTable: 'parent', targetColumns: ['id'], onDelete: 'NO ACTION', onUpdate: 'NO ACTION' });
        expect(codes(diffReferenceManifest(manifest, catalog))).toEqual(expect.arrayContaining([
            'reference_kind_mismatch child.note_parent_id',
        ]));
    });

    test('legacy entries must not have UUID siblings yet', () => {
        const catalog = legacyCatalog();
        addUid(catalog, 'parent');
        catalog.columns.push(column('child', 'note_parent_id_uid', 'uuid'));
        expect(codes(diffReferenceManifest(legacyManifest(), catalog))).toEqual([
            'state_shape child.note_parent_id', 'state_shape parent.id',
        ]);
    });
});

describe('catalog diff: later states (synthetic, no table is there yet)', () => {
    test('expanded key needs uid with uuidv7() default, unique index and version check', () => {
        const manifest = legacyManifest();
        key(manifest, 'parent').state = 'expanded';
        const catalog = legacyCatalog();
        expect(diffReferenceManifest(manifest, catalog).map(finding => finding.detail)).toEqual(['expanded key needs a uuid uid column']);
        addUid(catalog, 'parent', { defaultExpression: null, unique: false, check: false });
        expect(diffReferenceManifest(manifest, catalog).map(finding => finding.detail)).toEqual([
            'uid default must be uuidv7()', 'uid needs a non-partial unique index', 'uid needs a uuid_extract_version(...) = 7 check',
        ]);
        const complete = legacyCatalog();
        addUid(complete, 'parent');
        expect(diffReferenceManifest(manifest, complete)).toEqual([]);
        key(manifest, 'parent').state = 'reconciled';
        expect(diffReferenceManifest(manifest, complete)).toEqual([]);
    });

    test('expanded constrained reference needs a uid sibling and a constraint to the parent uid', () => {
        const manifest = legacyManifest();
        key(manifest, 'parent').state = 'expanded';
        reference(manifest, 'child.parent_id').state = 'expanded';
        reference(manifest, 'child.note_parent_id').state = 'expanded';
        const catalog = legacyCatalog();
        addUid(catalog, 'parent');
        catalog.columns.push(column('child', 'parent_id_uid', 'uuid'), column('child', 'note_parent_id_uid', 'uuid'));
        expect(diffReferenceManifest(manifest, catalog).map(finding => finding.detail))
            .toEqual(['expanded reference needs a constraint (parent_id_uid) -> parent.uid']);
        catalog.foreignKeys.push({ table: 'child', name: 'child_parent_id_uid_fkey', columns: ['parent_id_uid'], targetSchema: 'public',
            targetTable: 'parent', targetColumns: ['uid'], onDelete: 'CASCADE', onUpdate: 'NO ACTION' });
        expect(diffReferenceManifest(manifest, catalog)).toEqual([]);
        catalog.columns = catalog.columns.filter(entry => entry.column !== 'note_parent_id_uid');
        expect(diffReferenceManifest(manifest, catalog).map(finding => finding.detail))
            .toEqual(['expanded reference needs a uuid note_parent_id_uid column']);
    });

    test('contracted key that retains legacy_id needs the partial unique index and no default', () => {
        const manifest = legacyManifest();
        key(manifest, 'parent').state = 'contracted';
        const catalog = legacyCatalog();
        catalog.columns = catalog.columns.filter(entry => entry.table !== 'parent' || entry.column !== 'id');
        catalog.columns.push(column('parent', 'id', 'uuid', { notNull: true, defaultExpression: 'uuidv7()' }),
            column('parent', 'legacy_id', 'integer', { defaultExpression: "nextval('parent_id_seq'::regclass)" }));
        catalog.checks.push({ table: 'parent', name: 'parent_id_v7', definition: 'CHECK ((uuid_extract_version(id) = 7))' });
        catalog.sequences.find(entry => entry.name === 'parent_id_seq').column = 'legacy_id';
        expect(diffReferenceManifest(manifest, catalog).map(finding => finding.detail)).toEqual([
            'legacy_id must have no default', 'legacy_id needs a partial unique index WHERE legacy_id IS NOT NULL',
        ]);
        catalog.columns.find(entry => entry.column === 'legacy_id').defaultExpression = null;
        catalog.indexes.push({ table: 'parent', name: 'parent_legacy_id_key', unique: true, primary: false, columns: ['legacy_id'], predicate: '(legacy_id IS NOT NULL)' });
        expect(diffReferenceManifest(manifest, catalog)).toEqual([]);
    });

    test('contracted key that drops the legacy value must not keep legacy_id', () => {
        const manifest = legacyManifest();
        key(manifest, 'child').state = 'contracted';
        const catalog = legacyCatalog();
        catalog.columns.find(entry => entry.table === 'child' && entry.column === 'id').type = 'uuid';
        catalog.columns.find(entry => entry.table === 'child' && entry.column === 'id').defaultExpression = 'uuidv7()';
        catalog.checks.push({ table: 'child', name: 'child_id_v7', definition: 'CHECK ((uuid_extract_version(id) = 7))' });
        catalog.sequences = catalog.sequences.filter(entry => entry.table !== 'child');
        expect(diffReferenceManifest(manifest, catalog)).toEqual([]);
        catalog.columns.push(column('child', 'legacy_id', 'bigint'));
        expect(codes(diffReferenceManifest(manifest, catalog))).toEqual(['column_unclassified child.legacy_id', 'state_shape child.id']);
    });

    test('contracted reference is uuid and keeps no sibling; retained entries keep the integer shape', () => {
        const manifest = legacyManifest();
        reference(manifest, 'child.note_parent_id').state = 'contracted';
        const catalog = legacyCatalog();
        expect(diffReferenceManifest(manifest, catalog).map(finding => finding.detail))
            .toEqual(['contracted reference note_parent_id must be uuid']);
        catalog.columns.find(entry => entry.column === 'note_parent_id').type = 'uuid';
        expect(diffReferenceManifest(manifest, catalog)).toEqual([]);
        Object.assign(reference(manifest, 'child.note_parent_id'), { state: 'retained', reason: 'A proven-necessary ordinal kept as an integer.' });
        expect(codes(diffReferenceManifest(manifest, catalog))).toEqual(['reference_type_mismatch child.note_parent_id']);
    });
});

describe('catalog diff: other primary-key shapes', () => {
    test('shared, composite and existing UUID keys are listed and checked', () => {
        const catalog = legacyCatalog();
        catalog.tables.push('ext', 'pair', 'token');
        catalog.columns.push(column('ext', 'parent_id', 'integer'), column('pair', 'parent_id', 'integer'), column('pair', 'slot', 'smallint'),
            column('token', 'id', 'uuid'));
        catalog.primaryKeys.push({ table: 'ext', name: 'ext_pkey', columns: ['parent_id'] },
            { table: 'pair', name: 'pair_pkey', columns: ['parent_id', 'slot'] }, { table: 'token', name: 'token_pkey', columns: ['id'] });
        catalog.foreignKeys.push({ table: 'ext', name: 'ext_parent_id_fkey', columns: ['parent_id'], targetSchema: 'public',
            targetTable: 'parent', targetColumns: ['id'], onDelete: 'CASCADE', onUpdate: 'NO ACTION' });
        const manifest = legacyManifest();
        manifest.references.push(
            { id: 'ext.parent_id', table: 'ext', column: 'parent_id', type: 'integer', kind: 'fk', target: 'parent.id', constraint: 'ext_parent_id_fkey',
                onDelete: 'CASCADE', survivesTargetDeletion: false, role: 'link', writers: 'unreviewed', phase: 7, state: 'legacy' },
            { id: 'pair.parent_id', table: 'pair', column: 'parent_id', type: 'integer', kind: 'loose', target: 'parent.id',
                onDelete: null, survivesTargetDeletion: true, role: 'link', writers: 'unreviewed', phase: 7, state: 'legacy' },
        );
        manifest.nonReferenceIntegers.pair = ['slot'];
        expect(codes(diffReferenceManifest(manifest, catalog))).toEqual([
            'composite_key_unlisted pair.parent_id,slot', 'reference_kind_mismatch ext.parent_id', 'uuid_key_unlisted token.id',
        ]);
        reference(manifest, 'ext.parent_id').kind = 'shared_pk';
        manifest.sharedKeys.push({ table: 'ext', column: 'parent_id', reference: 'ext.parent_id' });
        manifest.compositeKeys.push({ table: 'pair', constraint: 'pair_pkey', columns: ['parent_id', 'slot'] });
        manifest.existingUuidKeys.push({ table: 'token', column: 'id', generator: 'application', version: 4 });
        expect(validateReferenceManifest(manifest)).toEqual([]);
        expect(diffReferenceManifest(manifest, catalog)).toEqual([]);
        catalog.columns.find(entry => entry.table === 'token').defaultExpression = 'gen_random_uuid()';
        catalog.primaryKeys = catalog.primaryKeys.filter(entry => entry.table !== 'ext');
        expect(codes(diffReferenceManifest(manifest, catalog))).toEqual([
            'reference_kind_mismatch ext.parent_id', 'shared_key_stale ext.parent_id', 'uuid_key_mismatch token.id',
        ]);
        const token = manifest.existingUuidKeys.at(-1), mismatches = () => codes(diffReferenceManifest(manifest, catalog)).filter(code => code.startsWith('uuid_key'));
        Object.assign(token, { generator: 'database', version: 7 });
        expect(validateReferenceManifest(manifest)).toEqual([]);
        expect(mismatches()).toEqual(['uuid_key_mismatch token.id']);
        catalog.columns.find(entry => entry.table === 'token').defaultExpression = 'uuidv7()';
        expect(mismatches()).toEqual([]);
        token.version = 4;
        expect(validateReferenceManifest(manifest)).not.toEqual([]);
    });

    test('a sequence that backs no listed key is reported', () => {
        const catalog = legacyCatalog();
        catalog.sequences.push({ name: 'child_attempts_seq', dataType: 'integer', table: 'child', column: 'attempts', ownership: 'serial' });
        expect(codes(diffReferenceManifest(legacyManifest(), catalog))).toEqual(['sequence_outside_key child.attempts']);
    });
});

describe('catalog reader', () => {
    test('maps catalog types to manifest labels', () => {
        expect(manifestColumnType('int4', null)).toBe('integer');
        expect(manifestColumnType('_int8', 'int8')).toBe('bigint[]');
        expect(manifestColumnType('_uuid', 'uuid')).toBe('uuid[]');
        expect(manifestColumnType('uuid', null)).toBe('uuid');
        expect(manifestColumnType('text', null)).toBeNull();
    });

    test('normalises rows and reads only pg_catalog in five literal statements', async () => {
        const queries = [];
        const rows = {
            tables: [{ table_name: 'parent' }],
            columns: [{ table_name: 'parent', column_name: 'id', position: 1, data_type: 'integer', base_type_name: 'int4', element_type_name: null,
                not_null: true, identity: null, generated: null, default_expression: "nextval('parent_id_seq'::regclass)" }],
            constraints: [{ constraint_name: 'parent_pkey', contype: 'p', table_name: 'parent', columns: ['id'] },
                { constraint_name: 'parent_self_fkey', contype: 'f', table_name: 'parent', columns: ['id'], foreign_schema: 'public',
                    foreign_table: 'parent', foreign_columns: ['id'], confdeltype: 'n', confupdtype: 'a' }],
            indexes: [{ table_name: 'parent', index_name: 'parent_pkey', is_unique: true, is_primary: true, columns: ['id'], predicate: null }],
            sequences: [{ sequence_name: 'parent_id_seq', data_type: 'integer', owner_table: 'parent', owner_column: 'id', dependency: 'a' }],
        };
        const order = ['tables', 'columns', 'constraints', 'indexes', 'sequences'];
        const client = { query: jest.fn(async sql => { queries.push(sql); return { rows: rows[order[queries.length - 1]] }; }) };
        const catalog = await readReferenceCatalog(client);
        expect(queries).toHaveLength(5);
        expect(queries.every(sql => !/\b(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP)\b/i.test(sql))).toBe(true);
        expect(queries.every(sql => [...sql.matchAll(/\b(?:FROM|JOIN)\s+([a-z_.]+)/gi)].every(match => match[1].startsWith('pg_catalog.') || match[1] === 'unnest'))).toBe(true);
        expect(catalog).toEqual(normaliseCatalogRows(rows));
        expect(catalog.foreignKeys[0]).toMatchObject({ onDelete: 'SET NULL', onUpdate: 'NO ACTION', targetTable: 'parent' });
        expect(catalog.sequences[0]).toMatchObject({ ownership: 'serial', table: 'parent', column: 'id' });
        expect(() => normaliseCatalogRows({ ...rows, constraints: [{ ...rows.constraints[1], confdeltype: 'x' }] })).toThrow('reference_manifest_unknown_fk_action');
    });
});

describe('developer report', () => {
    const fakeRuntime = catalogRows => {
        const statements = [];
        const close = jest.fn();
        let call = 0;
        const order = ['tables', 'columns', 'constraints', 'indexes', 'sequences'];
        return {
            statements, close,
            load: async () => ({ close, withTransaction: callback => callback({ query: async sql => {
                statements.push(sql);
                if (/^SET /.test(sql)) return { rows: [] };
                return { rows: catalogRows[order[call++]] };
            } }) }),
        };
    };
    const rowsFor = catalog => ({
        tables: catalog.tables.map(table_name => ({ table_name })),
        columns: catalog.columns.map(entry => ({ table_name: entry.table, column_name: entry.column, position: entry.position, data_type: entry.dataType,
            base_type_name: { integer: 'int4', bigint: 'int8', smallint: 'int2', uuid: 'uuid' }[entry.type] ?? 'text', element_type_name: null,
            not_null: entry.notNull, identity: entry.identity, generated: null, default_expression: entry.defaultExpression })),
        constraints: [
            ...catalog.primaryKeys.map(entry => ({ constraint_name: entry.name, contype: 'p', table_name: entry.table, columns: entry.columns })),
            ...catalog.foreignKeys.map(entry => ({ constraint_name: entry.name, contype: 'f', table_name: entry.table, columns: entry.columns,
                foreign_schema: entry.targetSchema, foreign_table: entry.targetTable, foreign_columns: entry.targetColumns, confdeltype: 'c', confupdtype: 'a' })),
        ],
        indexes: catalog.indexes.map(entry => ({ table_name: entry.table, index_name: entry.name, is_unique: entry.unique, is_primary: entry.primary,
            columns: entry.columns, predicate: entry.predicate })),
        sequences: catalog.sequences.map(entry => ({ sequence_name: entry.name, data_type: entry.dataType, owner_table: entry.table,
            owner_column: entry.column, dependency: entry.ownership === 'identity' ? 'i' : 'a' })),
    });

    test('reads one read-only snapshot, closes the pool and reports a clean match', async () => {
        const runtime = fakeRuntime(rowsFor(legacyCatalog()));
        const result = await runReferenceManifestReport({ argv: [], load: runtime.load, readManifest: legacyManifest });
        expect(result).toMatchObject({ ok: true, findings: [], proposal: null });
        expect(runtime.statements[0]).toBe('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        expect(runtime.close).toHaveBeenCalledTimes(1);
        expect(renderReferenceManifestReport(result)).toBe('Reference manifest matches the catalog.\n');
    });

    test('prints findings and a proposal, and JSON on request', async () => {
        const catalog = legacyCatalog();
        catalog.columns.push(column('child', 'retries', 'integer'));
        const runtime = fakeRuntime(rowsFor(catalog));
        const result = await runReferenceManifestReport({ argv: ['--json'], load: runtime.load, readManifest: legacyManifest });
        expect(result.ok).toBe(false);
        expect(JSON.parse(renderReferenceManifestReport(result)).proposal.add.nonReferenceIntegers).toEqual({ child: ['retries (or a references entry)'] });
        const text = renderReferenceManifestReport({ ...result, json: false });
        expect(text).toContain('column_unclassified (1)');
        expect(text).toContain('never writes the manifest');
    });

    test('stops before connecting when the manifest is structurally invalid', async () => {
        const load = jest.fn();
        const result = await runReferenceManifestReport({ argv: [], load, readManifest: () => ({ contract: 'wrong' }) });
        expect(load).not.toHaveBeenCalled();
        expect(result.ok).toBe(false);
        expect(renderReferenceManifestReport(result)).toContain('not structurally valid');
    });
});
