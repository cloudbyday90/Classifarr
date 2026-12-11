/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

import {
    immutableEvidence, manifestRepositoryPaths, unreviewedEntriesForPhase,
} from '../../scripts/referenceManifest/manifestCoverage.mjs';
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

    test('every declared writer, reader, consumer, producer and parser path is a real repository file', () => {
        const cited = manifestRepositoryPaths(manifest);
        expect(cited.length).toBeGreaterThan(0);
        const missing = cited.filter(({ path }) => {
            const absolute = resolve(REPOSITORY_ROOT, path);
            return !existsSync(absolute) || !lstatSync(absolute).isFile();
        }).map(({ path, where }) => `${where}: ${path}`);
        expect(missing).toEqual([]);
    });

    test('leaves nothing unreviewed for the pilot, queue and History phases', () => {
        for (const phase of [1, 3, 4]) expect({ phase, entries: unreviewedEntriesForPhase(manifest, phase) }).toEqual({ phase, entries: [] });
        // Later phases still have review work; each must clear its own list before it starts.
        expect([2, 5, 6, 7].every(phase => unreviewedEntriesForPhase(manifest, phase).length > 0)).toBe(true);
        // A table's phase is its key's phase, else the earliest phase among its references.
        const keyPhase = new Map(manifest.keys.map(key => [key.table, key.phase]));
        const tablePhase = table => keyPhase.get(table) ??
            Math.min(...manifest.references.filter(reference => reference.table === table).map(reference => reference.phase));
        const inDomains = table => [1, 3, 4].includes(tablePhase(table));
        expect(manifest.jsonColumns.filter(entry => inDomains(entry.table) && entry.ids === 'unreviewed')
            .map(entry => `${entry.table}.${entry.column}`)).toEqual([]);
        // References on pilot, queue and History tables list writers even when their target converts later.
        expect(manifest.references.filter(reference => inDomains(reference.table) && reference.writers === 'unreviewed')
            .map(reference => reference.id)).toEqual([]);
    });

    test('records the text, JSON, cursor and surface inventory', () => {
        const count = (list, field) => list.reduce((counts, entry) => ({ ...counts, [entry[field]]: (counts[entry[field]] ?? 0) + 1 }), {});
        expect(manifest.textIdColumns).toHaveLength(105);
        expect(count(manifest.textIdColumns, 'class')).toEqual({ external: 18, internal_ref: 14, symbolic: 64, token: 9 });
        expect(manifest.jsonColumns).toHaveLength(125);
        expect(count(manifest.jsonColumns, 'ids')).toEqual({ none: 37, opaque: 2, paths: 21, unreviewed: 65 });
        expect(count(manifest.cursors, 'storage')).toEqual({ column: 8, text_column: 2, transient: 6 });
        expect(manifest.externalSurfaces).toHaveLength(16);
        expect(manifest.externalSurfaces.filter(surface => surface.review === 'unreviewed').map(surface => surface.phase).sort()).toEqual([5, 6, 7]);
    });

    test('pairs each column cursor with exactly one kind cursor reference', () => {
        const cursorReferences = manifest.references.filter(reference => reference.kind === 'cursor').map(reference => reference.id).sort();
        const columnCursors = manifest.cursors.filter(cursor => cursor.storage === 'column').map(cursor => cursor.reference).sort();
        expect(cursorReferences).toHaveLength(8);
        expect(columnCursors).toEqual(cursorReferences);
    });

    test('marks the never-rewritten evidence immutable', () => {
        const evidence = immutableEvidence(manifest).map(entry => `${entry.table}.${entry.column}`);
        expect(evidence).toEqual(expect.arrayContaining([
            'classification_queue_decision_witnesses.witness',
            'classification_intake_receipts.decision_context',
            'classification_policy_evaluation_captures.payload',
            'classification_history.metadata',
        ]));
        const answerReceipts = immutableEvidence(manifest).filter(entry => entry.scope.endsWith('.runtime_question_answer'));
        expect(answerReceipts.length).toBeGreaterThan(0);
        const immutableSurfaces = manifest.externalSurfaces.filter(surface => surface.immutable).map(surface => surface.id);
        expect(immutableSurfaces).toEqual(expect.arrayContaining([
            'discord.receipt-marker-v1', 'configuration-archive-2.0', 'gateway.source-task-id', 'discord.completed-controls',
        ]));
        expect(manifest.externalSurfaces.find(surface => surface.id === 'discord.completed-controls').legacyResolution).toBe('legacy_id');
    });

    test('ties the gateway surface to the gateway source task reference only', () => {
        const gatewaySurfaces = manifest.externalSurfaces.filter(surface => surface.kind === 'gateway_column');
        expect(gatewaySurfaces.map(surface => surface.gatewayReference)).toEqual(['ollama_gateway.request_binding.source_task_id']);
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
