/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

import {
    loadReferenceManifest, referenceColumns, referenceManifestSchema, validateReferenceManifest,
} from '../../scripts/referenceManifest/manifestSchema.mjs';

const REPOSITORY_ROOT = resolve(import.meta.dirname, '../../../..');
const manifest = loadReferenceManifest();

describe('checked-in reference manifest', () => {
    test('matches the v1 structure', () => {
        const parsed = referenceManifestSchema.safeParse(manifest);
        expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
    });

    test('has unique ids and classifies every listed column exactly once', () => {
        expect(validateReferenceManifest(manifest)).toEqual([]);
    });

    test('names the newest packaged migration as its snapshot', () => {
        const newest = readdirSync(resolve(REPOSITORY_ROOT, 'database/migrations'))
            .filter(name => /^[0-9]{8}_[0-9]{6}_.+\.sql$/.test(name)).sort().at(-1);
        expect(manifest.snapshotMigration).toBe(newest);
    });

    test('every declared writer path is a real repository file', () => {
        const paths = new Set([
            ...manifest.references.flatMap(reference => (Array.isArray(reference.writers) ? reference.writers : [])),
            ...manifest.gateway.references.flatMap(reference => reference.writers),
        ]);
        expect(paths.size).toBeGreaterThan(0);
        const missing = [...paths].filter(path => {
            const absolute = resolve(REPOSITORY_ROOT, path);
            return !existsSync(absolute) || !lstatSync(absolute).isFile();
        });
        expect(missing).toEqual([]);
    });

    test('records the program inventory and starts every entry in the legacy state', () => {
        expect(manifest.keys).toHaveLength(114);
        expect(manifest.references.filter(reference => reference.constraint)).toHaveLength(165);
        expect([...manifest.keys, ...manifest.references].every(entry => entry.state === 'legacy')).toBe(true);
        const pilot = manifest.keys.filter(key => key.phase === 1).map(key => key.table).sort();
        expect(pilot).toEqual(['app_log', 'error_log', 'rag_logs', 'task_queue_cleanup_history']);
    });

    test('never lets a loose reference that outlives its target become a cascading constraint', () => {
        const loose = manifest.references.filter(reference => !reference.constraint);
        expect(loose.length).toBeGreaterThan(0);
        expect(loose.every(reference => reference.onDelete === null)).toBe(true);
        expect(loose.every(reference => typeof reference.survivesTargetDeletion === 'boolean')).toBe(true);
    });

    test('keeps the two special constraints: the multi-column FK and the FK to a non-key unique column', () => {
        const multi = manifest.references.filter(reference => referenceColumns(reference).length > 1);
        expect(multi.map(reference => reference.id)).toEqual(['media_source_observations.library_id+media_server_id']);
        expect(multi[0]).toMatchObject({ kind: 'fk', target: 'media_source_capture_state.library_id+media_server_id', onDelete: 'CASCADE' });
        // The outbox nonce is its table's whole primary key and targets the unique, non-key nonce of the deliveries table.
        expect(manifest.references.find(reference => reference.id === 'discord_delivery_outbox.nonce'))
            .toMatchObject({ kind: 'shared_pk', type: 'text', target: 'discord_notification_deliveries.nonce', onDelete: 'CASCADE' });
    });

    test('declares the gateway source task reference without diffing the gateway catalogs', () => {
        expect(manifest.gateway.diffed).toBe(false);
        expect(manifest.gateway.references.map(reference => reference.id)).toEqual(['ollama_gateway.request_binding.source_task_id']);
    });
});
