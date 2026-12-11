/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { isJsonType, isTextIdType, parseColumnRef, TEXT_ID_COLUMN_NAME } from './manifestSchema.mjs';

/**
 * Catalog agreement for the manifest sections no constraint can find. Fails
 * closed: a new JSON column, or a new text column with an ID-like name, is a
 * finding until it is classified, and an entry whose column is gone is stale.
 * Text columns without an ID-like name may still be listed when they embed an
 * ID (an event key, for example); they are checked for staleness only.
 */

const columnKey = entry => `${entry.table}.${entry.column}`;
const targetsOf = target => (Array.isArray(target) ? target : [target]);

function targetFindings(subject, targets, columns) {
    const findings = [];
    for (const target of targets) {
        const { table, columns: parts } = parseColumnRef(target);
        const missing = parts.filter(part => !columns.has(`${table}.${part}`));
        if (missing.length) findings.push({ code: 'target_unknown', subject, detail: `${target} is not a catalog column` });
    }
    return findings;
}

/** Findings for textIdColumns, jsonColumns, cursors and externalSurfaces. */
export function diffSurfaceSections(manifest, catalog) {
    const columns = new Map(catalog.columns.map(column => [columnKey(column), column]));
    const findings = [];
    const add = (code, subject, detail) => findings.push({ code, subject, detail });

    const textListed = new Map(manifest.textIdColumns.map(entry => [columnKey(entry), entry]));
    const jsonListed = new Map(manifest.jsonColumns.map(entry => [columnKey(entry), entry]));
    for (const column of catalog.columns) {
        const subject = columnKey(column);
        if (isJsonType(column.dataType) && !jsonListed.has(subject)) {
            add('json_column_unclassified', subject, `${column.dataType} column is not listed in jsonColumns`);
        }
        if (isTextIdType(column.dataType) && TEXT_ID_COLUMN_NAME.test(column.column) && !textListed.has(subject)) {
            add('text_column_unclassified', subject, `${column.dataType} column with an ID-like name is not listed in textIdColumns`);
        }
    }

    for (const [subject, entry] of textListed) {
        const column = columns.get(subject);
        if (!column) { add('text_column_stale', subject, 'textIdColumns column is not in the catalog'); continue; }
        if (column.dataType !== entry.type) add('text_column_type_mismatch', subject, `manifest ${entry.type}, catalog ${column.dataType}`);
        if (entry.target !== undefined) findings.push(...targetFindings(subject, targetsOf(entry.target), columns));
    }

    for (const [subject, entry] of jsonListed) {
        const column = columns.get(subject);
        if (!column) { add('json_column_stale', subject, 'jsonColumns column is not in the catalog'); continue; }
        if (column.dataType !== entry.type) add('json_column_type_mismatch', subject, `manifest ${entry.type}, catalog ${column.dataType}`);
        for (const path of entry.paths ?? []) findings.push(...targetFindings(`${subject}#${path.path}`, targetsOf(path.target), columns));
    }

    for (const cursor of manifest.cursors) {
        const subject = `cursor ${cursor.id}`;
        findings.push(...targetFindings(subject, [cursor.target], columns));
        if (cursor.column !== undefined && !columns.has(cursor.column)) add('cursor_stale', subject, `${cursor.column} is not in the catalog`);
    }

    for (const surface of manifest.externalSurfaces) {
        const subject = `surface ${surface.id}`;
        findings.push(...targetFindings(subject, surface.carries, columns));
        for (const ref of surface.storedIn ?? []) {
            const column = ref.split('#')[0];
            if (!columns.has(column)) add('surface_stale', subject, `storedIn ${column} is not in the catalog`);
        }
    }
    return findings;
}

/** Skeleton entries for the new unclassified codes; placeholders (`"?"`) are filled by hand. */
export function proposeSurfaceEntries(catalog, findings) {
    const columns = new Map(catalog.columns.map(column => [columnKey(column), column]));
    const textIdColumns = [];
    const jsonColumns = [];
    for (const finding of findings) {
        const column = columns.get(finding.subject);
        if (!column) continue;
        if (finding.code === 'text_column_unclassified') {
            textIdColumns.push({ table: column.table, column: column.column, type: column.dataType, class: '?', writers: [], note: '?' });
        } else if (finding.code === 'json_column_unclassified') {
            jsonColumns.push({ table: column.table, column: column.column, type: column.dataType, phase: '?', ids: 'unreviewed' });
        }
    }
    return { textIdColumns, jsonColumns };
}
