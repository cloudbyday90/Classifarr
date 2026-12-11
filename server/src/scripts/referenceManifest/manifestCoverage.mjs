/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/**
 * Read-only views over a parsed reference manifest for later program steps:
 * the entry check of each planned conversion phase, the rehearsal harness
 * (immutable evidence to hash) and the path-existence checks.
 */

const columnKey = entry => `${entry.table}.${entry.column}`;
const targetsOf = target => (Array.isArray(target) ? target : [target]);

/**
 * Everything still marked unreviewed for one planned phase: JSON columns with
 * `ids: "unreviewed"`, references whose writers are unreviewed, and external
 * surfaces with `review: "unreviewed"`. A phase cannot start while this list
 * is non-empty. Only the exact phase is listed, because phases 3 to 6 may be
 * reordered; an earlier phase's own entry check covers its entries.
 */
export function unreviewedEntriesForPhase(manifest, phase) {
    const entries = [];
    for (const entry of manifest.jsonColumns) {
        if (entry.phase === phase && entry.ids === 'unreviewed') {
            entries.push({ section: 'jsonColumns', subject: columnKey(entry), detail: 'JSON paths are not reviewed' });
        }
    }
    for (const reference of manifest.references) {
        if (reference.phase === phase && reference.writers === 'unreviewed') {
            entries.push({ section: 'references', subject: reference.id, detail: 'writers are not reviewed' });
        }
    }
    for (const surface of manifest.externalSurfaces) {
        if (surface.phase === phase && surface.review === 'unreviewed') {
            entries.push({ section: 'externalSurfaces', subject: surface.id, detail: 'surface is not reviewed' });
        }
    }
    return entries;
}

/**
 * Every declared JSON path that may hold a value of `target`, from reviewed
 * and unreviewed columns alike. A column that mirrors another (`mirrorOf`)
 * also inherits the source column's matching paths, marked `mirroredFrom`.
 */
export function jsonPathsForTarget(manifest, target) {
    const byKey = new Map(manifest.jsonColumns.map(entry => [columnKey(entry), entry]));
    const found = [];
    for (const entry of manifest.jsonColumns) {
        const own = (entry.paths ?? []).filter(path => targetsOf(path.target).includes(target));
        for (const path of own) found.push({ table: entry.table, column: entry.column, ...path });
        const source = entry.mirrorOf ? byKey.get(entry.mirrorOf) : null;
        const ownPaths = new Set(own.map(path => path.path));
        for (const path of source?.paths ?? []) {
            if (targetsOf(path.target).includes(target) && !ownPaths.has(path.path)) {
                found.push({ table: entry.table, column: entry.column, ...path, mirroredFrom: entry.mirrorOf });
            }
        }
    }
    return found;
}

/**
 * The evidence the program must never rewrite: each immutable JSON scope and
 * each immutable text column, deduplicated. The rehearsal harness hashes these
 * before and after a conversion.
 */
export function immutableEvidence(manifest) {
    const seen = new Set();
    const evidence = [];
    const add = item => {
        const key = `${item.table}.${item.column}#${item.scope}`;
        if (seen.has(key)) return;
        seen.add(key);
        evidence.push(item);
    };
    for (const entry of manifest.jsonColumns) {
        for (const path of entry.paths ?? []) {
            if (path.immutable) add({ table: entry.table, column: entry.column, scope: path.evidenceScope, kind: 'json_scope' });
        }
    }
    for (const entry of manifest.textIdColumns) {
        if (entry.immutable) add({ table: entry.table, column: entry.column, scope: '$', kind: 'text_column' });
    }
    return evidence.sort((left, right) => `${left.table}.${left.column}${left.scope}`.localeCompare(`${right.table}.${right.column}${right.scope}`));
}

/** Every repository path the manifest cites, with where it is cited. */
export function manifestRepositoryPaths(manifest) {
    const cited = [];
    const add = (list, where) => {
        for (const path of Array.isArray(list) ? list : []) cited.push({ path, where });
    };
    for (const reference of manifest.references) add(reference.writers, `references.${reference.id}.writers`);
    for (const reference of manifest.gateway.references) add(reference.writers, `gateway.${reference.id}.writers`);
    for (const entry of manifest.textIdColumns) add(entry.writers, `textIdColumns.${columnKey(entry)}.writers`);
    for (const entry of manifest.jsonColumns) {
        add(entry.writers, `jsonColumns.${columnKey(entry)}.writers`);
        add(entry.readers, `jsonColumns.${columnKey(entry)}.readers`);
        for (const path of entry.paths ?? []) {
            add(path.writers, `jsonColumns.${columnKey(entry)}${path.path}.writers`);
            add(path.readers, `jsonColumns.${columnKey(entry)}${path.path}.readers`);
        }
    }
    for (const cursor of manifest.cursors) add(cursor.consumers, `cursors.${cursor.id}.consumers`);
    for (const surface of manifest.externalSurfaces) {
        add(surface.producers, `externalSurfaces.${surface.id}.producers`);
        add(surface.parsers, `externalSurfaces.${surface.id}.parsers`);
    }
    return cited;
}
