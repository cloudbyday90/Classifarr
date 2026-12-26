/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { isIntegerManifestType } from './catalogQueries.mjs';
import { parseColumnRef, referenceColumns } from './manifestSchema.mjs';
import { diffSurfaceSections, proposeSurfaceEntries } from './manifestSurfaceDiff.mjs';

/**
 * Compare a reference manifest with a catalog snapshot from
 * `readReferenceCatalog`. Every finding is `{ code, subject, detail }`.
 * An empty list means the manifest classifies the catalog exactly.
 *
 * The diff is pure so unit tests can feed it synthetic catalogs, and so the
 * reconciler registry test and rehearsal harness can reuse it.
 */

const UUIDV7_DEFAULT = 'uuidv7()';
const sameList = (left, right) => left.length === right.length && left.every((value, index) => value === right[index]);
const listText = values => values.join(',');

function indexCatalog(catalog) {
    const columns = new Map(catalog.columns.map(column => [`${column.table}.${column.column}`, column]));
    const primaryKeys = new Map(catalog.primaryKeys.map(key => [key.table, key]));
    const foreignKeysByName = new Map(catalog.foreignKeys.map(fk => [`${fk.table}.${fk.name}`, fk]));
    const sequencesByOwner = new Map(catalog.sequences.filter(seq => seq.table).map(seq => [`${seq.table}.${seq.column}`, seq]));
    return { columns, primaryKeys, foreignKeysByName, sequencesByOwner, tables: new Set(catalog.tables) };
}

const columnType = column => column?.type ?? column?.dataType ?? null;
const hasUuidV7Check = (catalog, table, column) => catalog.checks.some(check => check.table === table &&
    check.definition.replace(/\s+/g, '').includes(`uuid_extract_version(${column})=7)`));
const hasUniqueIndex = (catalog, table, columns, predicate = null) => catalog.indexes.some(index => index.table === table &&
    index.unique && sameList(index.columns, columns) &&
    (predicate === null ? index.predicate === null : typeof index.predicate === 'string' && predicate.test(index.predicate)));

/** Name of the UUID column that carries a key or reference while it is expanded. */
export const keyUidColumn = () => 'uid';
export const referenceUidColumn = column => `${column}_uid`;

function keyShapeFindings(key, catalog, index) {
    const findings = [];
    const subject = `${key.table}.${key.column}`;
    const add = (code, detail) => findings.push({ code, subject, detail });
    if (!index.tables.has(key.table)) return [{ code: 'key_stale', subject, detail: 'table is not in the catalog' }];
    const column = index.columns.get(subject);
    const uid = index.columns.get(`${key.table}.${keyUidColumn()}`);
    const legacyColumn = index.columns.get(`${key.table}.legacy_id`);
    const primary = index.primaryKeys.get(key.table);
    const integerKeyShape = () => {
        if (!column) return add('key_stale', 'column is not in the catalog');
        if (columnType(column) !== key.type) add('key_type_mismatch', `manifest ${key.type}, catalog ${columnType(column)}`);
        if (!primary || !sameList(primary.columns, [key.column])) add('key_not_primary', `primary key is (${listText(primary?.columns ?? [])})`);
        const sequence = index.sequencesByOwner.get(subject);
        if (!sequence || sequence.name !== key.sequence) add('key_sequence_mismatch', `manifest ${key.sequence}, catalog ${sequence?.name ?? 'none'}`);
        else if (sequence.ownership !== key.generator) add('key_generator_mismatch', `manifest ${key.generator}, catalog ${sequence.ownership}`);
    };
    switch (key.state) {
        case 'legacy':
        case 'retained':
            integerKeyShape();
            if (uid) add('state_shape', `${key.state} key must not have a ${keyUidColumn()} column yet`);
            break;
        case 'expanded':
        case 'reconciled':
            integerKeyShape();
            if (!uid || uid.type !== 'uuid') { add('state_shape', `${key.state} key needs a uuid ${keyUidColumn()} column`); break; }
            if (uid.defaultExpression !== UUIDV7_DEFAULT) add('state_shape', `${keyUidColumn()} default must be ${UUIDV7_DEFAULT}`);
            if (!hasUniqueIndex(catalog, key.table, [keyUidColumn()])) add('state_shape', `${keyUidColumn()} needs a non-partial unique index`);
            if (!hasUuidV7Check(catalog, key.table, keyUidColumn())) add('state_shape', `${keyUidColumn()} needs a uuid_extract_version(...) = 7 check`);
            break;
        case 'contracted':
            if (!column || column.type !== 'uuid') add('state_shape', 'contracted key column must be uuid');
            if (!primary || !sameList(primary.columns, [key.column])) add('state_shape', 'contracted key must be the primary key');
            if (column?.defaultExpression !== UUIDV7_DEFAULT) add('state_shape', `contracted key default must be ${UUIDV7_DEFAULT}`);
            if (!hasUuidV7Check(catalog, key.table, key.column)) add('state_shape', 'contracted key needs a uuid_extract_version(...) = 7 check');
            if (uid) add('state_shape', `contracted key must not keep a ${keyUidColumn()} column`);
            if (key.legacy === 'retain') {
                if (!legacyColumn || legacyColumn.type !== key.type) add('state_shape', `retained legacy_id must be ${key.type}`);
                else {
                    if (legacyColumn.notNull) add('state_shape', 'legacy_id must be nullable');
                    if (legacyColumn.defaultExpression !== null || legacyColumn.identity) add('state_shape', 'legacy_id must have no default');
                    if (!hasUniqueIndex(catalog, key.table, ['legacy_id'], /legacy_id IS NOT NULL/)) add('state_shape', 'legacy_id needs a partial unique index WHERE legacy_id IS NOT NULL');
                }
            } else if (legacyColumn) add('state_shape', 'a dropped legacy key must not keep legacy_id');
            break;
        default:
            add('state_unknown', key.state);
    }
    return findings;
}

function targetUidColumns(target, keyColumns) {
    const { table, columns } = parseColumnRef(target);
    return columns.map(column => (keyColumns.get(table) === column ? keyUidColumn() : referenceUidColumn(column)));
}

function referenceShapeFindings(reference, catalog, index, keyColumns) {
    const findings = [];
    const subject = reference.id;
    const add = (code, detail) => findings.push({ code, subject, detail });
    if (!index.tables.has(reference.table)) return [{ code: 'reference_stale', subject, detail: 'table is not in the catalog' }];
    const columns = referenceColumns(reference);
    const catalogColumns = columns.map(column => index.columns.get(`${reference.table}.${column}`));
    const missing = columns.filter((_, position) => !catalogColumns[position]);
    if (missing.length) return [{ code: 'reference_stale', subject, detail: `column ${listText(missing)} is not in the catalog` }];
    const siblings = columns.map(column => index.columns.get(`${reference.table}.${referenceUidColumn(column)}`));
    const uuidType = reference.kind === 'array' ? 'uuid[]' : 'uuid';
    const constrained = reference.kind === 'fk' || reference.kind === 'shared_pk';
    const primary = index.primaryKeys.get(reference.table);
    const integerShape = () => {
        for (const column of catalogColumns) {
            if (columnType(column) !== reference.type) add('reference_type_mismatch', `${column.column}: manifest ${reference.type}, catalog ${columnType(column)}`);
        }
    };
    const foreignKeyMatches = (fk, fkColumns, target, targetColumns) => fk.table === reference.table &&
        sameList(fk.columns, fkColumns) && fk.targetTable === target && sameList(fk.targetColumns, targetColumns);
    if (constrained) {
        const fk = index.foreignKeysByName.get(`${reference.table}.${reference.constraint}`);
        const { table: targetTable, columns: targetColumns } = parseColumnRef(reference.target);
        if (!fk) add('fk_stale', `constraint ${reference.constraint} is not in the catalog`);
        else {
            if (!sameList(fk.columns, columns)) add('fk_mismatch', `columns: manifest (${listText(columns)}), catalog (${listText(fk.columns)})`);
            if (fk.targetSchema !== 'public' || fk.targetTable !== targetTable || !sameList(fk.targetColumns, targetColumns)) {
                add('fk_mismatch', `target: manifest ${reference.target}, catalog ${fk.targetTable}.${listText(fk.targetColumns)}`);
            }
            if (fk.onDelete !== reference.onDelete) add('fk_mismatch', `ON DELETE: manifest ${reference.onDelete}, catalog ${fk.onDelete}`);
        }
    }
    const isSinglePrimary = Boolean(primary && sameList(primary.columns, columns));
    if ((reference.kind === 'shared_pk' || reference.kind === 'loose_pk') !== isSinglePrimary) {
        add('reference_kind_mismatch', isSinglePrimary
            ? `column is the whole primary key; kind must be shared_pk or loose_pk, not ${reference.kind}`
            : `kind ${reference.kind} requires the column to be the whole primary key`);
    }
    if (!constrained) {
        const covering = catalog.foreignKeys.find(fk => fk.table === reference.table && sameList(fk.columns, columns));
        if (covering) add('reference_kind_mismatch', `constraint ${covering.name} exists; kind must be fk or shared_pk, not ${reference.kind}`);
    }
    switch (reference.state) {
        case 'legacy':
        case 'retained':
            integerShape();
            siblings.forEach((sibling, position) => {
                if (sibling) add('state_shape', `${reference.state} reference must not have ${referenceUidColumn(columns[position])} yet`);
            });
            break;
        case 'expanded':
        case 'reconciled':
            integerShape();
            siblings.forEach((sibling, position) => {
                if (!sibling || sibling.type !== uuidType) add('state_shape', `${reference.state} reference needs a ${uuidType} ${referenceUidColumn(columns[position])} column`);
            });
            if (constrained && siblings.every(Boolean)) {
                const { table: targetTable } = parseColumnRef(reference.target);
                const uidColumns = columns.map(referenceUidColumn);
                const targetUids = targetUidColumns(reference.target, keyColumns);
                if (!catalog.foreignKeys.some(fk => foreignKeyMatches(fk, uidColumns, targetTable, targetUids))) {
                    add('state_shape', `${reference.state} reference needs a constraint (${listText(uidColumns)}) -> ${targetTable}.${listText(targetUids)}`);
                }
            }
            break;
        case 'contracted':
            for (const column of catalogColumns) {
                if (column.type !== uuidType) add('state_shape', `contracted reference ${column.column} must be ${uuidType}`);
            }
            siblings.forEach((sibling, position) => {
                if (sibling) add('state_shape', `contracted reference must not keep ${referenceUidColumn(columns[position])}`);
            });
            break;
        default:
            add('state_unknown', reference.state);
    }
    return findings;
}

/** Diff a parsed manifest against a catalog snapshot. */
export function diffReferenceManifest(manifest, catalog) {
    const index = indexCatalog(catalog);
    const findings = [];
    const keyColumns = new Map(manifest.keys.map(key => [key.table, key.column]));

    // Keys: every owned sequence must belong to a listed key.
    const keysBySequence = new Map(manifest.keys.map(key => [key.sequence, key]));
    for (const sequence of catalog.sequences) {
        const owner = sequence.table ? `${sequence.table}.${sequence.column}` : null;
        const key = keysBySequence.get(sequence.name);
        if (key) continue;
        const primary = sequence.table ? index.primaryKeys.get(sequence.table) : null;
        if (owner && primary && sameList(primary.columns, [sequence.column])) {
            findings.push({ code: 'key_unlisted', subject: owner, detail: `${sequence.ownership} ${sequence.dataType} primary key with sequence ${sequence.name}` });
        } else {
            findings.push({ code: 'sequence_outside_key', subject: owner ?? sequence.name, detail: `sequence ${sequence.name} does not back a listed key` });
        }
    }
    for (const key of manifest.keys) findings.push(...keyShapeFindings(key, catalog, index));

    // References and foreign keys.
    const listedConstraints = new Set(manifest.references.filter(r => r.constraint).map(r => `${r.table}.${r.constraint}`));
    // While expanded, a constrained reference also owns the constraint on its uid siblings.
    const expandedSiblingConstraints = new Set(manifest.references
        .filter(r => (r.kind === 'fk' || r.kind === 'shared_pk') && (r.state === 'expanded' || r.state === 'reconciled'))
        .map(r => `${r.table}.${listText(referenceColumns(r).map(referenceUidColumn))}`));
    for (const fk of catalog.foreignKeys) {
        if (listedConstraints.has(`${fk.table}.${fk.name}`)) continue;
        if (expandedSiblingConstraints.has(`${fk.table}.${listText(fk.columns)}`)) continue;
        findings.push({
            code: 'fk_unlisted',
            subject: `${fk.table}.${listText(fk.columns)}`,
            detail: `${fk.name} -> ${fk.targetTable}.${listText(fk.targetColumns)} ON DELETE ${fk.onDelete}`,
        });
    }
    for (const reference of manifest.references) findings.push(...referenceShapeFindings(reference, catalog, index, keyColumns));

    // Integer columns: every one classified exactly once; nothing stale.
    const classified = new Map();
    const classify = (subject, home) => classified.set(subject, [...(classified.get(subject) ?? []), home]);
    for (const key of manifest.keys) {
        classify(`${key.table}.${key.column}`, 'keys');
        if (key.state === 'contracted' && key.legacy === 'retain') classify(`${key.table}.legacy_id`, 'keys');
    }
    for (const reference of manifest.references) {
        for (const column of referenceColumns(reference)) classify(`${reference.table}.${column}`, 'references');
    }
    for (const [table, columns] of Object.entries(manifest.nonReferenceIntegers)) {
        for (const column of columns) {
            const subject = `${table}.${column}`;
            classify(subject, 'nonReferenceIntegers');
            const catalogColumn = index.columns.get(subject);
            if (!catalogColumn) findings.push({ code: 'column_stale', subject, detail: 'nonReferenceIntegers column is not in the catalog' });
            else if (!isIntegerManifestType(catalogColumn.type)) findings.push({ code: 'column_not_integer', subject, detail: `catalog type ${columnType(catalogColumn)}` });
        }
    }
    for (const column of catalog.columns) {
        if (!isIntegerManifestType(column.type)) continue;
        const subject = `${column.table}.${column.column}`;
        const homes = classified.get(subject) ?? [];
        if (homes.length === 0) findings.push({ code: 'column_unclassified', subject, detail: `${column.type} column is not classified` });
        else if (homes.length > 1) findings.push({ code: 'column_classified_twice', subject, detail: homes.join(', ') });
    }

    // Primary-key shapes beyond sequence keys.
    const sharedByTable = new Map(manifest.sharedKeys.map(entry => [entry.table, entry]));
    const compositeByTable = new Map(manifest.compositeKeys.map(entry => [entry.table, entry]));
    const uuidByTable = new Map(manifest.existingUuidKeys.map(entry => [entry.table, entry]));
    const contractedTables = new Set(manifest.keys.filter(key => key.state === 'contracted').map(key => key.table));
    for (const primary of catalog.primaryKeys) {
        if (keyColumns.has(primary.table)) continue;
        const types = primary.columns.map(column => index.columns.get(`${primary.table}.${column}`)?.type ?? null);
        const subject = `${primary.table}.${listText(primary.columns)}`;
        if (primary.columns.length > 1) {
            if (!types.some(isIntegerManifestType)) continue;
            const entry = compositeByTable.get(primary.table);
            if (!entry) findings.push({ code: 'composite_key_unlisted', subject, detail: `${primary.name} (${listText(primary.columns)})` });
            else if (entry.constraint !== primary.name || !sameList(entry.columns, primary.columns)) {
                findings.push({ code: 'composite_key_mismatch', subject, detail: `manifest ${entry.constraint} (${listText(entry.columns)}), catalog ${primary.name} (${listText(primary.columns)})` });
            }
            continue;
        }
        const [column] = primary.columns;
        if (types[0] === 'uuid' && !contractedTables.has(primary.table)) {
            const entry = uuidByTable.get(primary.table);
            if (!entry) findings.push({ code: 'uuid_key_unlisted', subject, detail: 'uuid primary key is not listed in existingUuidKeys' });
            else if (entry.column !== column) findings.push({ code: 'uuid_key_mismatch', subject, detail: `manifest ${entry.column}` });
            continue;
        }
        const shared = sharedByTable.get(primary.table);
        const reference = manifest.references.find(r => r.table === primary.table && r.column === column);
        if (reference && (reference.kind === 'shared_pk' || reference.kind === 'loose_pk')) {
            if (!shared || shared.column !== column) findings.push({ code: 'shared_key_unlisted', subject, detail: `${reference.kind} reference needs a sharedKeys entry` });
        }
    }
    for (const entry of manifest.sharedKeys) {
        const primary = index.primaryKeys.get(entry.table);
        if (!primary || !sameList(primary.columns, [entry.column])) {
            findings.push({ code: 'shared_key_stale', subject: `${entry.table}.${entry.column}`, detail: `catalog primary key is (${listText(primary?.columns ?? [])})` });
        }
    }
    for (const entry of manifest.compositeKeys) {
        const primary = index.primaryKeys.get(entry.table);
        if (!primary || primary.columns.length < 2) findings.push({ code: 'composite_key_stale', subject: `${entry.table}.${listText(entry.columns)}`, detail: 'no composite primary key in the catalog' });
    }
    for (const entry of manifest.existingUuidKeys) {
        const subject = `${entry.table}.${entry.column}`;
        const primary = index.primaryKeys.get(entry.table);
        const column = index.columns.get(subject);
        if (!primary || !sameList(primary.columns, [entry.column]) || column?.type !== 'uuid') {
            findings.push({ code: 'uuid_key_stale', subject, detail: 'not a single-column uuid primary key in the catalog' });
        } else if (entry.generator === 'application' && column.defaultExpression !== null) {
            findings.push({ code: 'uuid_key_mismatch', subject, detail: `application-generated key has default ${column.defaultExpression}` });
        } else if (entry.generator === 'database' && column.defaultExpression !== 'uuidv7()') {
            findings.push({ code: 'uuid_key_mismatch', subject, detail: `database-generated key has default ${column.defaultExpression}, not uuidv7()` });
        }
    }
    // Text ID columns, JSON columns, cursors and external surfaces.
    findings.push(...diffSurfaceSections(manifest, catalog));
    return findings.sort((left, right) => left.code.localeCompare(right.code) || left.subject.localeCompare(right.subject));
}

/** Readable, grouped text for test failures and the developer report. */
export function formatReferenceManifestDiff(findings) {
    if (findings.length === 0) return 'Reference manifest matches the catalog.';
    const groups = new Map();
    for (const finding of findings) groups.set(finding.code, [...(groups.get(finding.code) ?? []), finding]);
    const lines = [`Reference manifest differs from the catalog (${findings.length} finding${findings.length === 1 ? '' : 's'}):`];
    for (const [code, items] of groups) {
        lines.push(`  ${code} (${items.length})`);
        for (const item of items) lines.push(`    ${item.subject}: ${item.detail}`);
    }
    return lines.join('\n');
}

/**
 * Skeleton entries a reviewer could add for unlisted catalog objects. The
 * placeholders (`"?"`) must be replaced by hand; nothing here is written to
 * disk, and the manifest is never regenerated from it.
 */
export function proposeReferenceManifestChanges(manifest, catalog, findings = diffReferenceManifest(manifest, catalog)) {
    const index = indexCatalog(catalog);
    const add = { keys: [], references: [], nonReferenceIntegers: {}, ...proposeSurfaceEntries(catalog, findings) };
    const remove = [];
    for (const finding of findings) {
        if (finding.code === 'key_unlisted') {
            const sequence = index.sequencesByOwner.get(finding.subject);
            const [table, column] = finding.subject.split('.');
            add.keys.push({ table, column, type: index.columns.get(finding.subject)?.type, sequence: sequence?.name, generator: sequence?.ownership,
                exposure: '?', legacy: '?', phase: '?', state: 'legacy' });
        } else if (finding.code === 'fk_unlisted') {
            const fk = catalog.foreignKeys.find(candidate => `${candidate.table}.${listText(candidate.columns)}` === finding.subject &&
                finding.detail.startsWith(`${candidate.name} `));
            if (!fk) continue;
            const primary = index.primaryKeys.get(fk.table);
            const single = fk.columns.length === 1;
            add.references.push({
                id: `${fk.table}.${fk.columns.join('+')}`, table: fk.table, ...(single ? { column: fk.columns[0] } : { columns: fk.columns }),
                type: columnType(index.columns.get(`${fk.table}.${fk.columns[0]}`)),
                kind: primary && sameList(primary.columns, fk.columns) ? 'shared_pk' : 'fk',
                target: `${fk.targetTable}.${fk.targetColumns.join('+')}`, constraint: fk.name, onDelete: fk.onDelete,
                survivesTargetDeletion: false, role: '?', writers: 'unreviewed', phase: '?', state: 'legacy',
            });
        } else if (finding.code === 'column_unclassified') {
            const [table, column] = finding.subject.split('.');
            (add.nonReferenceIntegers[table] ??= []).push(`${column} (or a references entry)`);
        } else if (finding.code.endsWith('_stale')) {
            remove.push(`${finding.subject}: ${finding.detail}`);
        }
    }
    return { add, remove };
}
