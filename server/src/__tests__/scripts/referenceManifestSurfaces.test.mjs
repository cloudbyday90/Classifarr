/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';

import {
    analyseSampledValues, clampSampleRows, declaredPatterns, formatJsonSampleReport, MAX_SAMPLE_ROWS, sampleJsonColumns,
} from '../../scripts/referenceManifest/jsonKeySampling.mjs';
import {
    collectIdLikeKeyPaths, isJsonPathPrefix, jsonPathMatches, parseJsonPath,
} from '../../scripts/referenceManifest/jsonPaths.mjs';
import {
    immutableEvidence, jsonPathsForTarget, manifestRepositoryPaths, unreviewedEntriesForPhase,
} from '../../scripts/referenceManifest/manifestCoverage.mjs';
import { diffReferenceManifest, proposeReferenceManifestChanges } from '../../scripts/referenceManifest/manifestDiff.mjs';
import { JSON_ID_KEY, TEXT_ID_COLUMN_NAME, validateReferenceManifest } from '../../scripts/referenceManifest/manifestSchema.mjs';
import {
    renderReferenceManifestSampleReport, runReferenceManifestSampleReport,
} from '../../scripts/runReferenceManifestSampleReport.mjs';

const WRITER = 'server/src/scripts/runReferenceManifestReport.mjs';
const column = (table, name, type, dataType = type) => ({
    table, column: name, position: 1, dataType, type, notNull: false, identity: null, generated: null, defaultExpression: null,
});
const codes = findings => findings.map(finding => `${finding.code} ${finding.subject}`);

/** Synthetic catalog: parent(id serial), child(id identity) with text, JSON and cursor columns. */
function surfaceCatalog() {
    return {
        tables: ['child', 'parent'],
        columns: [
            column('parent', 'id', 'integer'),
            column('child', 'id', 'bigint'),
            column('child', 'cursor_parent_id', 'bigint'),
            column('child', 'external_id', null, 'character varying(64)'),
            column('child', 'actor_id', null, 'text'),
            column('child', 'event_key', null, 'text'),
            column('child', 'label', null, 'text'),
            column('child', 'payload', null, 'jsonb'),
            column('child', 'mirror', null, 'jsonb'),
            column('child', 'settings', null, 'jsonb'),
        ],
        primaryKeys: [
            { table: 'child', name: 'child_pkey', columns: ['id'] },
            { table: 'parent', name: 'parent_pkey', columns: ['id'] },
        ],
        uniqueConstraints: [],
        foreignKeys: [],
        checks: [],
        indexes: [],
        sequences: [
            { name: 'child_id_seq', dataType: 'bigint', table: 'child', column: 'id', ownership: 'identity' },
            { name: 'parent_id_seq', dataType: 'integer', table: 'parent', column: 'id', ownership: 'serial' },
        ],
    };
}

function surfaceManifest() {
    return {
        contract: 'classifarr.reference-manifest.v1',
        snapshotMigration: '20261122_200000_example.sql',
        keys: [
            { table: 'child', column: 'id', type: 'bigint', sequence: 'child_id_seq', generator: 'identity', exposure: 'D', legacy: 'drop', phase: 2, state: 'legacy' },
            { table: 'parent', column: 'id', type: 'integer', sequence: 'parent_id_seq', generator: 'serial', exposure: 'C', legacy: 'retain', phase: 7, state: 'legacy' },
        ],
        references: [
            { id: 'child.cursor_parent_id', table: 'child', column: 'cursor_parent_id', type: 'bigint', kind: 'cursor', target: 'parent.id',
                onDelete: null, survivesTargetDeletion: true, role: 'cursor', writers: [WRITER], phase: 7, state: 'legacy' },
        ],
        nonReferenceIntegers: {},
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
                type: 'text', encoding: 'decimal_text', kind: 'loose', target: 'parent.id', constraint: 'request_binding_task_source',
                survivesTargetDeletion: true, writers: [WRITER], phase: 3, state: 'legacy',
            }],
        },
        textIdColumns: [
            { table: 'child', column: 'actor_id', type: 'text', class: 'internal_ref', target: 'parent.id', encoding: 'embedded_text',
                format: 'user:<parent.id>', role: 'actor', immutable: true, phase: 7, writers: [WRITER], note: 'Actor written as user:<id>.' },
            { table: 'child', column: 'event_key', type: 'text', class: 'internal_ref', target: 'parent.id', encoding: 'embedded_text',
                format: 'scan:<parent.id>', role: 'cursor', immutable: false, phase: 7, writers: [WRITER], note: 'Embeds the scan position.' },
            { table: 'child', column: 'external_id', type: 'character varying(64)', class: 'external', writers: [WRITER], note: 'Provider item identifier.' },
        ],
        jsonColumns: [
            { table: 'child', column: 'mirror', type: 'jsonb', phase: 2, ids: 'unreviewed', mirrorOf: 'child.payload' },
            { table: 'child', column: 'payload', type: 'jsonb', phase: 7, ids: 'paths', writers: [WRITER], readers: [WRITER],
                paths: [
                    { path: '$.parentId', target: 'parent.id', encoding: 'number', role: 'link', immutable: false },
                    { path: '$.frame.parent_id', target: 'parent.id', encoding: 'number', role: 'evidence', immutable: true, evidenceScope: '$.frame' },
                    { path: '$.items[*].owner_id', target: 'parent.id', encoding: 'decimal_text', role: 'link', immutable: false },
                ],
                nonReferenceKeys: ['$.provider_id'] },
            { table: 'child', column: 'settings', type: 'jsonb', phase: 7, ids: 'none', writers: [WRITER] },
        ],
        cursors: [
            { id: 'child.cursor_parent_id', storage: 'column', reference: 'child.cursor_parent_id', target: 'parent.id',
                ordering: 'Exclusive lower bound of a parent.id scan.', consumers: [WRITER], phase: 7 },
            { id: 'child.event_key', storage: 'text_column', column: 'child.event_key', target: 'parent.id',
                ordering: 'The scan position embedded in the event key.', consumers: [WRITER], phase: 7 },
            { id: 'api.parent-page', storage: 'transient', target: 'parent.id', ordering: 'API page cursor over parent.id.', consumers: [WRITER], phase: 7 },
        ],
        externalSurfaces: [
            { id: 'discord.parent-controls', kind: 'discord_custom_id', format: 'open_<parent.id>', carries: ['parent.id'], producers: [WRITER],
                parsers: [WRITER], legacyResolution: 'legacy_id', immutable: true, phase: 7, storedIn: ['child.payload#$.parentId', 'child.actor_id'],
                note: 'Sent buttons stay clickable for ever.' },
            { id: 'gateway.source-task', kind: 'gateway_column', format: 'decimal text', carries: ['parent.id'], producers: [WRITER], parsers: [],
                legacyResolution: 'versioned_reader', immutable: false, phase: 3, gatewayReference: 'ollama_gateway.request_binding.source_task_id',
                note: 'Frozen archives keep decimal text.' },
            { id: 'rest.parent', kind: 'rest_path', format: '/api/parents/:id', carries: ['parent.id'], producers: [], parsers: [],
                legacyResolution: 'ephemeral', immutable: false, phase: 2, review: 'unreviewed', note: 'Route parameter, not yet reviewed.' },
        ],
    };
}

const json = (manifest, key) => manifest.jsonColumns.find(entry => `${entry.table}.${entry.column}` === key);
const text = (manifest, key) => manifest.textIdColumns.find(entry => `${entry.table}.${entry.column}` === key);

describe('name rules', () => {
    test('text column names with an id word must be classified', () => {
        expect(['id', 'task_id', 'source_ids', 'event_id_hash'].every(name => TEXT_ID_COLUMN_NAME.test(name))).toBe(true);
        expect(['provider', 'idle', 'valid', 'paid_amount', 'event_key'].some(name => TEXT_ID_COLUMN_NAME.test(name))).toBe(false);
    });

    test('JSON keys use the sampling rule', () => {
        expect(['id', 'task_id', 'ids', 'taskId', 'libraryIds'].every(key => JSON_ID_KEY.test(key))).toBe(true);
        expect(['identity', 'paid', 'Id', 'valid', 'id_hash'].some(key => JSON_ID_KEY.test(key))).toBe(false);
    });
});

describe('surface section structure rules', () => {
    test('accepts the synthetic manifest and diffs clean against its catalog', () => {
        expect(validateReferenceManifest(surfaceManifest())).toEqual([]);
        expect(diffReferenceManifest(surfaceManifest(), surfaceCatalog())).toEqual([]);
    });

    test('internal_ref text columns need the conversion fields; other classes must not carry them', () => {
        const manifest = surfaceManifest();
        delete text(manifest, 'child.actor_id').format;
        Object.assign(text(manifest, 'child.external_id'), { target: 'parent.id' });
        manifest.textIdColumns.push(structuredClone(text(manifest, 'child.event_key')));
        expect(validateReferenceManifest(manifest)).toEqual(expect.arrayContaining([
            'textIdColumns.child.actor_id: format is required for, and only for, embedded_text',
            'textIdColumns.child.external_id: only internal_ref entries carry target',
            'textIdColumns: child.event_key is listed more than once',
        ]));
    });

    test('JSON columns: review kinds, mirrors, evidence scopes and cursor paths', () => {
        const manifest = surfaceManifest();
        json(manifest, 'child.settings').paths = [{ path: '$.x_id', target: 'parent.id', encoding: 'number', role: 'link', immutable: false }];
        json(manifest, 'child.mirror').mirrorOf = 'child.gone';
        const payload = json(manifest, 'child.payload');
        payload.paths.push(
            { path: '$.frame.child_id', target: 'parent.id', encoding: 'number', role: 'evidence', immutable: false },
            { path: '$.scan_id', target: 'parent.id', encoding: 'number', role: 'cursor', immutable: false },
            { path: '$.other_id', target: 'parent.id', encoding: 'number', role: 'link', immutable: true, evidenceScope: '$.frame' },
        );
        payload.nonReferenceKeys.push('$.parentId');
        manifest.jsonColumns.push({ table: 'child', column: 'blob', type: 'jsonb', phase: 7, ids: 'opaque', writers: [WRITER] });
        expect(validateReferenceManifest(manifest)).toEqual(expect.arrayContaining([
            'jsonColumns.child.settings: ids none cannot list paths',
            'jsonColumns.child.mirror: mirrorOf child.gone is not a listed JSON column',
            'jsonColumns.child.payload: path $.frame.child_id: lies inside the immutable scope $.frame and must be immutable too',
            'jsonColumns.child.payload: path $.scan_id: a cursor path needs a cursors entry',
            'jsonColumns.child.payload: path $.other_id: evidenceScope $.frame must contain the path',
            'jsonColumns.child.payload: $.parentId is both a declared path and a nonReferenceKey',
            'jsonColumns.child.blob: an opaque column needs a note',
        ]));
    });

    test('a reviewed JSON column lists its writers and rejects malformed paths', () => {
        const manifest = surfaceManifest();
        delete json(manifest, 'child.settings').writers;
        json(manifest, 'child.payload').paths[0].path = 'parentId';
        const issues = validateReferenceManifest(manifest);
        expect(issues.some(issue => issue.startsWith('jsonColumns.1.paths.0.path'))).toBe(true);
        const second = surfaceManifest();
        delete json(second, 'child.settings').writers;
        expect(validateReferenceManifest(second)).toEqual(['jsonColumns.child.settings: a reviewed column (ids none) lists its writers']);
    });

    test('cursors: one entry per cursor reference, matching target and storage fields', () => {
        const manifest = surfaceManifest();
        manifest.cursors[0].target = 'child.id';
        manifest.cursors.push({ ...structuredClone(manifest.cursors[0]), id: 'child.cursor_parent_id.copy', target: 'parent.id' });
        manifest.cursors[1].column = 'child.external_id';
        manifest.cursors[2].path = '$.x';
        expect(validateReferenceManifest(manifest)).toEqual(expect.arrayContaining([
            'cursors.child.cursor_parent_id: target must match the reference target parent.id',
            'cursors: reference child.cursor_parent_id has more than one cursors entry',
            'cursors.child.event_key: column child.external_id must be an internal_ref text ID column',
            'cursors.api.parent-page: storage transient has no path',
        ]));
        const missing = surfaceManifest();
        missing.cursors.shift();
        expect(validateReferenceManifest(missing)).toEqual(['child.cursor_parent_id: a kind cursor reference needs a cursors entry']);
    });

    test('external surfaces: gateway links, ephemeral evidence and storage locations', () => {
        const manifest = surfaceManifest();
        manifest.externalSurfaces[0].storedIn = ['child.payload#$.missing_id', 'child.external_id'];
        manifest.externalSurfaces[1].gatewayReference = 'ollama_gateway.request_binding.other_id';
        Object.assign(manifest.externalSurfaces[2], { immutable: true });
        delete manifest.externalSurfaces[2].review;
        expect(validateReferenceManifest(manifest)).toEqual(expect.arrayContaining([
            'externalSurfaces.discord.parent-controls: storedIn child.payload#$.missing_id must name an internal_ref text ID column or a declared JSON path',
            'externalSurfaces.discord.parent-controls: storedIn child.external_id must name an internal_ref text ID column or a declared JSON path',
            'externalSurfaces.gateway.source-task: gatewayReference ollama_gateway.request_binding.other_id is not declared in the gateway section',
            'externalSurfaces.rest.parent: an ephemeral surface cannot be immutable',
            'externalSurfaces.rest.parent: a reviewed surface names at least one producer or parser',
        ]));
    });
});

describe('surface section catalog diff', () => {
    test('a new JSON column or ID-like text column fails until classified; other text columns do not', () => {
        const catalog = surfaceCatalog();
        catalog.columns.push(column('child', 'extra', null, 'json'), column('child', 'owner_ids', null, 'text'),
            column('child', 'source_id', null, 'character(64)'), column('child', 'title', null, 'character varying(200)'));
        const findings = diffReferenceManifest(surfaceManifest(), catalog);
        expect(codes(findings)).toEqual([
            'json_column_unclassified child.extra',
            'text_column_unclassified child.owner_ids',
            'text_column_unclassified child.source_id',
        ]);
        const proposal = proposeReferenceManifestChanges(surfaceManifest(), catalog, findings);
        expect(proposal.add.jsonColumns).toEqual([{ table: 'child', column: 'extra', type: 'json', phase: '?', ids: 'unreviewed' }]);
        expect(proposal.add.textIdColumns.map(entry => `${entry.column} ${entry.type}`)).toEqual(['owner_ids text', 'source_id character(64)']);
    });

    test('stale entries, type changes and unknown targets fail', () => {
        const catalog = surfaceCatalog();
        catalog.columns = catalog.columns.filter(entry => !['settings', 'event_key'].includes(entry.column));
        catalog.columns.find(entry => entry.column === 'external_id').dataType = 'text';
        catalog.columns.find(entry => entry.column === 'payload').dataType = 'json';
        const manifest = surfaceManifest();
        json(manifest, 'child.payload').paths[0].target = ['parent.id', 'parent.code'];
        manifest.externalSurfaces[0].carries.push('gone.id');
        expect(codes(diffReferenceManifest(manifest, catalog))).toEqual([
            'cursor_stale cursor child.event_key',
            'json_column_stale child.settings',
            'json_column_type_mismatch child.payload',
            'target_unknown child.payload#$.parentId',
            'target_unknown surface discord.parent-controls',
            'text_column_stale child.event_key',
            'text_column_type_mismatch child.external_id',
        ]);
    });
});

describe('coverage helpers', () => {
    test('lists unreviewed entries for exactly one phase', () => {
        const manifest = surfaceManifest();
        expect(unreviewedEntriesForPhase(manifest, 2)).toEqual([
            { section: 'jsonColumns', subject: 'child.mirror', detail: 'JSON paths are not reviewed' },
            { section: 'externalSurfaces', subject: 'rest.parent', detail: 'surface is not reviewed' },
        ]);
        expect(unreviewedEntriesForPhase(manifest, 7)).toEqual([]);
        manifest.references[0].writers = 'unreviewed';
        expect(unreviewedEntriesForPhase(manifest, 7)).toEqual([
            { section: 'references', subject: 'child.cursor_parent_id', detail: 'writers are not reviewed' },
        ]);
        expect(unreviewedEntriesForPhase(manifest, 3)).toEqual([]);
    });

    test('finds JSON paths for a target, including mirrored copies', () => {
        const found = jsonPathsForTarget(surfaceManifest(), 'parent.id');
        expect(found.map(entry => `${entry.table}.${entry.column}${entry.path}${entry.mirroredFrom ? ' (mirror)' : ''}`)).toEqual([
            'child.mirror$.parentId (mirror)', 'child.mirror$.frame.parent_id (mirror)', 'child.mirror$.items[*].owner_id (mirror)',
            'child.payload$.parentId', 'child.payload$.frame.parent_id', 'child.payload$.items[*].owner_id',
        ]);
        expect(jsonPathsForTarget(surfaceManifest(), 'child.id')).toEqual([]);
    });

    test('lists immutable evidence scopes and every cited repository path', () => {
        expect(immutableEvidence(surfaceManifest())).toEqual([
            { table: 'child', column: 'actor_id', scope: '$', kind: 'text_column' },
            { table: 'child', column: 'payload', scope: '$.frame', kind: 'json_scope' },
        ]);
        const cited = manifestRepositoryPaths(surfaceManifest());
        expect(new Set(cited.map(entry => entry.path))).toEqual(new Set([WRITER]));
        expect(cited.map(entry => entry.where)).toEqual(expect.arrayContaining([
            'cursors.api.parent-page.consumers', 'externalSurfaces.gateway.source-task.producers', 'jsonColumns.child.payload.readers',
            'textIdColumns.child.external_id.writers', 'gateway.ollama_gateway.request_binding.source_task_id.writers',
        ]));
    });
});

describe('JSON path dialect', () => {
    test('parses, rejects and compares prefixes', () => {
        expect(parseJsonPath('$..taskId.list[*].*["a.b"]')).toEqual([
            { kind: 'descend', name: 'taskId' }, { kind: 'key', name: 'list' }, { kind: 'element' }, { kind: 'member' }, { kind: 'key', name: 'a.b' },
        ]);
        expect(() => parseJsonPath('$.a b')).toThrow('reference_manifest_json_path_invalid');
        expect(() => parseJsonPath('a')).toThrow('reference_manifest_json_path_invalid');
        expect(isJsonPathPrefix('$.frame', '$.frame.parent_id')).toBe(true);
        expect(isJsonPathPrefix('$.frame', '$.frames.parent_id')).toBe(false);
    });

    test('matches observed paths with members, elements and any-depth keys', () => {
        expect(jsonPathMatches('$.items[*].owner_id', '$.items[*].owner_id')).toBe(true);
        expect(jsonPathMatches('$.*.owner_id', '$.a.owner_id')).toBe(true);
        expect(jsonPathMatches('$..owner_id', '$.a[*].b.owner_id')).toBe(true);
        expect(jsonPathMatches('$..owner_id', '$.a.owner_id.c')).toBe(false);
        expect(jsonPathMatches('$.items[*].owner_id', '$.items.owner_id')).toBe(false);
    });

    test('collects ID-like key paths within bounds', () => {
        const value = { taskId: 1, items: [{ owner_id: '2' }, { owner_id: '3', 'odd.key_id': 4 }], nested: { deep: { library_ids: [1] } }, 'quote"_id': 1 };
        expect([...collectIdLikeKeyPaths(value, key => JSON_ID_KEY.test(key))].sort()).toEqual([
            '$.items[*].owner_id', '$.items[*]["odd.key_id"]', '$.nested.deep.library_ids', '$.taskId',
        ]);
        expect([...collectIdLikeKeyPaths(value, () => true, { maxDepth: 0 })].sort()).toEqual(['$.items', '$.nested', '$.taskId']);
        expect(collectIdLikeKeyPaths('text', () => true).size).toBe(0);
    });
});

describe('JSON key sampling', () => {
    const jsonByKey = manifest => new Map(manifest.jsonColumns.map(entry => [`${entry.table}.${entry.column}`, entry]));

    test('reports undeclared ID-like keys and declared paths missing from the sample', () => {
        const manifest = surfaceManifest();
        const payload = json(manifest, 'child.payload');
        const result = analyseSampledValues(payload, [
            { parentId: 1, provider_id: 'x', items: [{ owner_id: '3' }], stray_id: 9 },
            { nested: { libraryIds: [1] } },
        ], jsonByKey(manifest));
        expect(result).toEqual({ undeclared: ['$.nested.libraryIds', '$.stray_id'], unseen: ['$.frame.parent_id'] });
        expect(declaredPatterns(json(manifest, 'child.mirror'), jsonByKey(manifest))).toEqual([
            '$.parentId', '$.frame.parent_id', '$.items[*].owner_id', '$.provider_id',
        ]);
        expect(analyseSampledValues(json(manifest, 'child.settings'), [{ theme_id: 1 }]).undeclared).toEqual(['$.theme_id']);
    });

    test('samples each column under a savepoint with a bounded limit and skips opaque columns', async () => {
        const manifest = surfaceManifest();
        manifest.jsonColumns.push({ table: 'child', column: 'blob', type: 'jsonb', phase: 7, ids: 'opaque', writers: [WRITER], note: 'Provider payload kept verbatim.' });
        const statements = [];
        const client = { query: jest.fn(async (sql, params) => {
            statements.push({ sql, params });
            if (sql.includes('"settings"')) throw Object.assign(new Error('canceling statement'), { code: '57014' });
            if (sql.includes('"payload"')) return { rows: [{ value: { parentId: 1, frame: { parent_id: 2 }, items: [{ owner_id: '1' }] } }] };
            return { rows: [] };
        }) };
        const results = await sampleJsonColumns(client, manifest, { rows: 99999 });
        const selects = statements.filter(entry => entry.sql.startsWith('SELECT'));
        expect(selects.map(entry => entry.sql)).toEqual([
            'SELECT "mirror" AS value FROM public."child" WHERE "mirror" IS NOT NULL LIMIT $1',
            'SELECT "payload" AS value FROM public."child" WHERE "payload" IS NOT NULL LIMIT $1',
            'SELECT "settings" AS value FROM public."child" WHERE "settings" IS NOT NULL LIMIT $1',
        ]);
        expect(selects.every(entry => entry.params[0] === MAX_SAMPLE_ROWS)).toBe(true);
        expect(statements.filter(entry => /INSERT|UPDATE|DELETE|ALTER|CREATE|DROP/i.test(entry.sql))).toEqual([]);
        expect(statements.map(entry => entry.sql)).toContain('ROLLBACK TO SAVEPOINT reference_manifest_sample');
        expect(results.map(entry => [entry.column, entry.sampledRows, entry.undeclared.length, entry.skipped ?? entry.error ?? 'ok'])).toEqual([
            ['mirror', 0, 0, 'ok'], ['payload', 1, 0, 'ok'], ['settings', 0, 0, '57014'], ['blob', 0, 0, 'opaque'],
        ]);
        const only = await sampleJsonColumns(client, manifest, { tables: ['nothing'] });
        expect(only).toEqual([]);
        expect(formatJsonSampleReport(results, 2000)).toContain('settings: 57014');
    });

    test('rejects unsafe identifiers and clamps the row limit', async () => {
        const manifest = surfaceManifest();
        manifest.jsonColumns = [{ ...json(manifest, 'child.settings'), column: 'Bad"Name' }];
        const client = { query: jest.fn(async () => ({ rows: [] })) };
        await expect(sampleJsonColumns(client, manifest)).rejects.toThrow('reference_manifest_sample_identifier_invalid');
        expect(clampSampleRows(undefined)).toBe(200);
        expect(clampSampleRows('0')).toBe(200);
        expect(clampSampleRows('50')).toBe(50);
        expect(clampSampleRows(10_000)).toBe(MAX_SAMPLE_ROWS);
    });
});

describe('JSON key sampling report', () => {
    const fakeRuntime = rowsFor => {
        const statements = [];
        const close = jest.fn();
        return {
            statements, close,
            load: async () => ({ close, withTransaction: callback => callback({ query: async sql => {
                statements.push(sql);
                return { rows: rowsFor(sql) };
            } }) }),
        };
    };

    test('runs in one read-only bounded transaction and closes the pool', async () => {
        const runtime = fakeRuntime(sql => (sql.includes('"payload"') ? [{ value: { parentId: 1, frame: { parent_id: 1 }, items: [] } }] : []));
        const result = await runReferenceManifestSampleReport({ argv: ['--rows', '5'], load: runtime.load, readManifest: surfaceManifest });
        expect(runtime.statements.slice(0, 3)).toEqual([
            'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY', "SET LOCAL statement_timeout = '15s'", "SET LOCAL lock_timeout = '1s'",
        ]);
        expect(runtime.close).toHaveBeenCalledTimes(1);
        expect(result).toMatchObject({ ok: true, rows: 5 });
        const rendered = renderReferenceManifestSampleReport(result);
        expect(rendered).toContain('No undeclared ID-like keys.');
        expect(rendered).toContain('child.payload: $.items[*].owner_id');
        expect(rendered).not.toMatch(/phase\s*\d/i);
    });

    test('fails on undeclared keys, prints JSON and filters tables', async () => {
        const runtime = fakeRuntime(sql => (sql.includes('"settings"') ? [{ value: { theme_id: 4 } }] : []));
        const result = await runReferenceManifestSampleReport({ argv: ['--json', '--table', 'child'], load: runtime.load, readManifest: surfaceManifest });
        expect(result.ok).toBe(false);
        const parsed = JSON.parse(renderReferenceManifestSampleReport(result));
        expect(parsed.results.find(entry => entry.column === 'settings').undeclared).toEqual(['$.theme_id']);
        expect(renderReferenceManifestSampleReport({ ...result, json: false })).toContain('child.settings [none]: $.theme_id');
    });

    test('stops before connecting when the manifest is structurally invalid', async () => {
        const load = jest.fn();
        const result = await runReferenceManifestSampleReport({ argv: [], load, readManifest: () => ({ contract: 'wrong' }) });
        expect(load).not.toHaveBeenCalled();
        expect(renderReferenceManifestSampleReport(result)).toContain('not structurally valid');
    });
});
