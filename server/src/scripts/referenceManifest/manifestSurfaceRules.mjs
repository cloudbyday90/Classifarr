/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { isJsonPathPrefix, jsonPathMatches } from './jsonPaths.mjs';

/**
 * File-only rules for the manifest sections that no catalog constraint can
 * find: text ID columns, JSON columns and their paths, cursors and external
 * surfaces. Each rule returns readable issues; the catalog diff checks the
 * same sections against the live columns separately.
 */

const REVIEWED_JSON = new Set(['none', 'opaque', 'paths']);
const INTERNAL_REF_FIELDS = ['target', 'encoding', 'format', 'role', 'immutable', 'phase'];

function duplicates(values) {
    const seen = new Set(), repeated = new Set();
    for (const value of values) (seen.has(value) ? repeated : seen).add(value);
    return [...repeated].sort();
}

const columnKey = entry => `${entry.table}.${entry.column}`;

function textIdColumnIssues(entry) {
    const issues = [];
    const add = message => issues.push(`textIdColumns.${columnKey(entry)}: ${message}`);
    if (entry.class === 'internal_ref') {
        for (const field of ['target', 'encoding', 'role', 'immutable', 'phase']) {
            if (entry[field] === undefined) add(`internal_ref needs ${field}`);
        }
        if ((entry.encoding === 'embedded_text') !== (entry.format !== undefined)) add('format is required for, and only for, embedded_text');
    } else {
        const present = INTERNAL_REF_FIELDS.filter(field => entry[field] !== undefined);
        if (present.length) add(`only internal_ref entries carry ${present.join(', ')}`);
    }
    return issues;
}

function jsonColumnIssues(entry, jsonByKey, cursorPaths) {
    const issues = [];
    const subject = `jsonColumns.${columnKey(entry)}`;
    const add = message => issues.push(`${subject}: ${message}`);
    const reviewed = REVIEWED_JSON.has(entry.ids);
    if (reviewed && entry.writers === undefined) add(`a reviewed column (ids ${entry.ids}) lists its writers`);
    if (Array.isArray(entry.writers) && entry.writers.length === 0 && !entry.note) add('an empty writers list needs a note');
    if (entry.ids === 'paths' && !entry.paths) add('ids paths needs at least one path');
    if ((entry.ids === 'none' || entry.ids === 'opaque') && entry.paths) add(`ids ${entry.ids} cannot list paths`);
    if (entry.ids === 'opaque' && !entry.note) add('an opaque column needs a note');
    if (entry.mirrorOf !== undefined) {
        if (entry.mirrorOf === columnKey(entry)) add('a column cannot mirror itself');
        else if (!jsonByKey.has(entry.mirrorOf)) add(`mirrorOf ${entry.mirrorOf} is not a listed JSON column`);
    }
    const paths = entry.paths ?? [];
    for (const path of duplicates(paths.map(item => item.path))) add(`path ${path} is listed more than once`);
    const scopes = paths.filter(item => item.immutable && item.evidenceScope).map(item => item.evidenceScope);
    for (const item of paths) {
        const where = `path ${item.path}`;
        if ((item.encoding === 'embedded_text') !== (item.format !== undefined)) add(`${where}: format is required for, and only for, embedded_text`);
        if (item.immutable !== (item.evidenceScope !== undefined)) add(`${where}: evidenceScope is required for, and only for, immutable paths`);
        if (item.evidenceScope !== undefined && !isJsonPathPrefix(item.evidenceScope, item.path)) {
            add(`${where}: evidenceScope ${item.evidenceScope} must contain the path`);
        }
        if (!item.immutable) {
            const scope = scopes.find(candidate => isJsonPathPrefix(candidate, item.path));
            if (scope) add(`${where}: lies inside the immutable scope ${scope} and must be immutable too`);
        }
        if (item.role === 'cursor' && !cursorPaths.has(`${columnKey(entry)}#${item.path}`)) add(`${where}: a cursor path needs a cursors entry`);
    }
    const declared = new Set(paths.map(item => item.path));
    for (const key of duplicates(entry.nonReferenceKeys ?? [])) add(`nonReferenceKeys ${key} is listed more than once`);
    for (const key of entry.nonReferenceKeys ?? []) {
        if (declared.has(key)) add(`${key} is both a declared path and a nonReferenceKey`);
    }
    return issues;
}

function cursorIssues(cursor, context) {
    const issues = [];
    const add = message => issues.push(`cursors.${cursor.id}: ${message}`);
    const has = field => cursor[field] !== undefined;
    const expect = (fields, forbidden) => {
        for (const field of fields) if (!has(field)) add(`storage ${cursor.storage} needs ${field}`);
        for (const field of forbidden) if (has(field)) add(`storage ${cursor.storage} has no ${field}`);
    };
    if (cursor.storage === 'column') {
        expect(['reference'], ['column', 'path']);
        const reference = context.referencesById.get(cursor.reference);
        if (has('reference') && (!reference || reference.kind !== 'cursor')) add(`reference ${cursor.reference} must be a kind cursor reference`);
        else if (reference) {
            if (reference.target !== cursor.target) add(`target must match the reference target ${reference.target}`);
            if (reference.phase !== cursor.phase) add(`phase must match the reference phase ${reference.phase}`);
        }
    } else if (cursor.storage === 'text_column') {
        expect(['column'], ['reference', 'path']);
        const column = context.textByKey.get(cursor.column);
        if (has('column') && (!column || column.class !== 'internal_ref')) add(`column ${cursor.column} must be an internal_ref text ID column`);
    } else if (cursor.storage === 'json_path') {
        expect(['column', 'path'], ['reference']);
        const column = context.jsonByKey.get(cursor.column);
        const declared = column?.paths?.find(item => item.path === cursor.path);
        if (has('column') && has('path') && (!declared || declared.role !== 'cursor')) add(`${cursor.column} ${cursor.path} must be a declared path with role cursor`);
    } else {
        expect([], ['reference', 'column', 'path']);
    }
    return issues;
}

function storedInDeclared(ref, context) {
    const hash = ref.indexOf('#');
    if (hash < 0) return context.textByKey.get(ref)?.class === 'internal_ref';
    const column = context.jsonByKey.get(ref.slice(0, hash));
    const path = ref.slice(hash + 1);
    if (!column) return false;
    try {
        return (column.paths ?? []).some(item => item.path === path || jsonPathMatches(item.path, path));
    } catch {
        return false;
    }
}

function surfaceIssues(surface, context) {
    const issues = [];
    const add = message => issues.push(`externalSurfaces.${surface.id}: ${message}`);
    if (surface.review !== 'unreviewed' && surface.producers.length === 0 && surface.parsers.length === 0) {
        add('a reviewed surface names at least one producer or parser');
    }
    if ((surface.kind === 'gateway_column') !== (surface.gatewayReference !== undefined)) add('gatewayReference is required for, and only for, kind gateway_column');
    if (surface.gatewayReference !== undefined && !context.gatewayIds.has(surface.gatewayReference)) {
        add(`gatewayReference ${surface.gatewayReference} is not declared in the gateway section`);
    }
    if (surface.legacyResolution === 'ephemeral' && surface.immutable) add('an ephemeral surface cannot be immutable');
    for (const ref of surface.storedIn ?? []) {
        if (!storedInDeclared(ref, context)) add(`storedIn ${ref} must name an internal_ref text ID column or a declared JSON path`);
    }
    return issues;
}

/** Rules for textIdColumns, jsonColumns, cursors and externalSurfaces on a zod-parsed manifest. */
export function surfaceRuleIssues(manifest) {
    const issues = [];
    const textByKey = new Map(manifest.textIdColumns.map(entry => [columnKey(entry), entry]));
    const jsonByKey = new Map(manifest.jsonColumns.map(entry => [columnKey(entry), entry]));
    const referencesById = new Map(manifest.references.map(reference => [reference.id, reference]));
    const gatewayIds = new Set(manifest.gateway.references.map(reference => reference.id));
    const context = { textByKey, jsonByKey, referencesById, gatewayIds };

    for (const key of duplicates(manifest.textIdColumns.map(columnKey))) issues.push(`textIdColumns: ${key} is listed more than once`);
    for (const entry of manifest.textIdColumns) issues.push(...textIdColumnIssues(entry));

    const cursorPaths = new Set(manifest.cursors.filter(cursor => cursor.storage === 'json_path').map(cursor => `${cursor.column}#${cursor.path}`));
    for (const key of duplicates(manifest.jsonColumns.map(columnKey))) issues.push(`jsonColumns: ${key} is listed more than once`);
    for (const entry of manifest.jsonColumns) issues.push(...jsonColumnIssues(entry, jsonByKey, cursorPaths));

    for (const id of duplicates(manifest.cursors.map(cursor => cursor.id))) issues.push(`cursors: id ${id} is listed more than once`);
    for (const cursor of manifest.cursors) issues.push(...cursorIssues(cursor, context));
    const columnCursors = manifest.cursors.filter(cursor => cursor.storage === 'column').map(cursor => cursor.reference);
    for (const reference of duplicates(columnCursors)) issues.push(`cursors: reference ${reference} has more than one cursors entry`);
    const covered = new Set(columnCursors);
    for (const reference of manifest.references) {
        if (reference.kind === 'cursor' && !covered.has(reference.id)) issues.push(`${reference.id}: a kind cursor reference needs a cursors entry`);
    }

    for (const id of duplicates(manifest.externalSurfaces.map(surface => surface.id))) issues.push(`externalSurfaces: id ${id} is listed more than once`);
    for (const surface of manifest.externalSurfaces) issues.push(...surfaceIssues(surface, context));
    return issues;
}
