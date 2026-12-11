/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';

import { getPool } from './setup.mjs';
import { isIntegerManifestType, readReferenceCatalog } from '../../scripts/referenceManifest/catalogQueries.mjs';
import { diffReferenceManifest, formatReferenceManifestDiff } from '../../scripts/referenceManifest/manifestDiff.mjs';
import { sampleJsonColumns } from '../../scripts/referenceManifest/jsonKeySampling.mjs';
import {
    isJsonType, isTextIdType, loadReferenceManifest, TEXT_ID_COLUMN_NAME, validateReferenceManifest,
} from '../../scripts/referenceManifest/manifestSchema.mjs';

/**
 * Fail-closed catalog check for the UUIDv7 reference manifest, run against the
 * suite database (template = init.sql + every migration). A new key, FK or
 * integer column fails here until it is classified in the manifest.
 */
describe('reference manifest agrees with the migrated catalog', () => {
    const manifest = loadReferenceManifest();
    let client;
    let catalog;

    beforeAll(async () => {
        client = await getPool().connect();
        await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        catalog = await readReferenceCatalog(client);
        await client.query('COMMIT');
    });

    afterAll(() => client?.release());

    test('the manifest is structurally valid', () => {
        expect(validateReferenceManifest(manifest)).toEqual([]);
    });

    test('every key, foreign key and integer column is classified, with no stale entries or shape mismatches', () => {
        // Compare readable text so a failure lists each finding by code and subject.
        expect(formatReferenceManifestDiff(diffReferenceManifest(manifest, catalog)))
            .toBe('Reference manifest matches the catalog.');
    });

    test('every catalog integer column has exactly one home in the manifest', () => {
        const homes = new Set([
            ...manifest.keys.map(key => `${key.table}.${key.column}`),
            ...manifest.references.flatMap(reference => (reference.columns ?? [reference.column]).map(column => `${reference.table}.${column}`)),
            ...Object.entries(manifest.nonReferenceIntegers).flatMap(([table, columns]) => columns.map(column => `${table}.${column}`)),
        ]);
        const integerColumns = catalog.columns.filter(column => isIntegerManifestType(column.type)).map(column => `${column.table}.${column.column}`);
        expect(integerColumns.filter(column => !homes.has(column))).toEqual([]);
        expect(catalog.sequences.length).toBe(manifest.keys.length);
        expect(catalog.foreignKeys.length).toBe(manifest.references.filter(reference => reference.constraint).length);
    });

    test('the diff notices an unclassified column added by a later migration', async () => {
        await client.query('BEGIN');
        try {
            await client.query('ALTER TABLE error_log ADD COLUMN reference_manifest_probe_id bigint');
            const changed = await readReferenceCatalog(client);
            const findings = diffReferenceManifest(manifest, changed);
            expect(findings).toEqual([{ code: 'column_unclassified', subject: 'error_log.reference_manifest_probe_id', detail: 'bigint column is not classified' }]);
        } finally {
            await client.query('ROLLBACK');
        }
    });

    test('every catalog JSON column and ID-like text column is listed', () => {
        const json = new Set(manifest.jsonColumns.map(entry => `${entry.table}.${entry.column}`));
        const text = new Set(manifest.textIdColumns.map(entry => `${entry.table}.${entry.column}`));
        const catalogJson = catalog.columns.filter(column => isJsonType(column.dataType)).map(column => `${column.table}.${column.column}`);
        const catalogText = catalog.columns.filter(column => isTextIdType(column.dataType) && TEXT_ID_COLUMN_NAME.test(column.column))
            .map(column => `${column.table}.${column.column}`);
        expect(catalogJson.filter(column => !json.has(column))).toEqual([]);
        expect(catalogText.filter(column => !text.has(column))).toEqual([]);
        expect(catalogJson).toHaveLength(manifest.jsonColumns.length);
    });

    test('the diff notices a new JSON column and a new ID-like text column', async () => {
        await client.query('BEGIN');
        try {
            await client.query('ALTER TABLE error_log ADD COLUMN reference_manifest_probe jsonb');
            await client.query('ALTER TABLE error_log ADD COLUMN reference_manifest_probe_ids text');
            await client.query('ALTER TABLE error_log ADD COLUMN reference_manifest_probe_label text');
            const findings = diffReferenceManifest(manifest, await readReferenceCatalog(client));
            expect(findings).toEqual([
                { code: 'json_column_unclassified', subject: 'error_log.reference_manifest_probe', detail: 'jsonb column is not listed in jsonColumns' },
                { code: 'text_column_unclassified', subject: 'error_log.reference_manifest_probe_ids', detail: 'text column with an ID-like name is not listed in textIdColumns' },
            ]);
        } finally {
            await client.query('ROLLBACK');
        }
    });

    test('the JSON key sampler reads every listed column and flags an undeclared key', async () => {
        await client.query('BEGIN');
        try {
            await client.query(`INSERT INTO error_log (level, module, message, metadata)
                VALUES ('ERROR', 'reference-manifest-probe', 'probe', '{"taskId": 1, "probeOrphanId": 2}'::jsonb)`);
            await client.query("SET LOCAL statement_timeout = '15s'");
            const results = await sampleJsonColumns(client, manifest, { rows: 50 });
            expect(results).toHaveLength(manifest.jsonColumns.length);
            const metadata = results.find(result => result.table === 'error_log' && result.column === 'metadata');
            expect(metadata.error).toBeUndefined();
            expect(metadata.sampledRows).toBeGreaterThan(0);
            expect(metadata.undeclared).toContain('$.probeOrphanId');
            expect(metadata.undeclared).not.toContain('$.taskId');
            expect(results.every(result => !result.error)).toBe(true);
        } finally {
            await client.query('ROLLBACK');
        }
    });
});
