/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { collectIdLikeKeyPaths, jsonPathMatches } from './jsonPaths.mjs';
import { JSON_ID_KEY } from './manifestSchema.mjs';

/**
 * Developer sampling of JSON columns against the manifest's declared paths.
 * It reads at most `rows` non-null values per column from the database the
 * caller's client is connected to, inside the caller's read-only transaction,
 * and reports:
 *
 * - undeclared keys: sampled keys with an ID-like name (`id`, `*_id`, `*_ids`,
 *   `*Id`, `*Ids`) that no declared path or nonReferenceKeys entry covers;
 * - unseen paths: declared paths that no sampled value contains. Sampled data
 *   may simply not reach a rare path, so these are listed for review only.
 *
 * Opaque columns are skipped. Each column runs under its own savepoint so a
 * statement timeout on one large table does not end the run.
 */

export const DEFAULT_SAMPLE_ROWS = 200;
export const MAX_SAMPLE_ROWS = 2000;

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;
const columnKey = entry => `${entry.table}.${entry.column}`;
const quoteIdentifier = name => {
    if (!IDENTIFIER.test(name)) throw new Error('reference_manifest_sample_identifier_invalid');
    return `"${name}"`;
};

/** Declared patterns for one column: its paths, nonReferenceKeys and a mirrored column's paths. */
export function declaredPatterns(entry, jsonByKey) {
    const source = entry.mirrorOf ? jsonByKey.get(entry.mirrorOf) : null;
    return [...new Set([
        ...(entry.paths ?? []).map(path => path.path),
        ...(entry.nonReferenceKeys ?? []),
        ...(source?.paths ?? []).map(path => path.path),
        ...(source?.nonReferenceKeys ?? []),
    ])];
}

const covered = (patterns, observed) => patterns.some(pattern => jsonPathMatches(pattern, observed));
const seen = (pattern, observedPaths) => {
    const candidates = [pattern, pattern.endsWith('[*]') ? pattern.slice(0, -3) : null].filter(Boolean);
    return [...observedPaths].some(observed => candidates.some(candidate => jsonPathMatches(candidate, observed)));
};

/** Compare sampled values of one column with its declared patterns. Pure, for unit tests. */
export function analyseSampledValues(entry, values, jsonByKey = new Map()) {
    const patterns = declaredPatterns(entry, jsonByKey);
    const idLike = new Set();
    const allKeys = new Set();
    for (const value of values) {
        for (const path of collectIdLikeKeyPaths(value, key => JSON_ID_KEY.test(key))) idLike.add(path);
        for (const path of collectIdLikeKeyPaths(value, () => true)) allKeys.add(path);
    }
    const undeclared = [...idLike].filter(path => !covered(patterns, path)).sort();
    const unseen = (entry.paths ?? []).map(path => path.path).filter(path => !seen(path, allKeys)).sort();
    return { undeclared, unseen };
}

export function clampSampleRows(rows) {
    const value = Number(rows);
    if (!Number.isInteger(value) || value < 1) return DEFAULT_SAMPLE_ROWS;
    return Math.min(value, MAX_SAMPLE_ROWS);
}

/**
 * Sample every listed JSON column (or only `tables`) with the caller's client.
 * The caller owns the read-only transaction and its timeouts.
 */
export async function sampleJsonColumns(client, manifest, { rows = DEFAULT_SAMPLE_ROWS, tables = null } = {}) {
    const limit = clampSampleRows(rows);
    const jsonByKey = new Map(manifest.jsonColumns.map(entry => [columnKey(entry), entry]));
    const wanted = tables && tables.length ? new Set(tables) : null;
    const results = [];
    for (const entry of manifest.jsonColumns) {
        if (wanted && !wanted.has(entry.table)) continue;
        const base = { table: entry.table, column: entry.column, ids: entry.ids, phase: entry.phase };
        if (entry.ids === 'opaque') { results.push({ ...base, skipped: 'opaque', sampledRows: 0, undeclared: [], unseen: [] }); continue; }
        // Identifiers come from the validated manifest and are checked again before quoting.
        const columnName = quoteIdentifier(entry.column);
        const tableName = quoteIdentifier(entry.table);
        await client.query('SAVEPOINT reference_manifest_sample');
        try {
            const { rows: sampled } = await client.query(
                `SELECT ${columnName} AS value FROM public.${tableName} WHERE ${columnName} IS NOT NULL LIMIT $1`, [limit]);
            await client.query('RELEASE SAVEPOINT reference_manifest_sample');
            const values = sampled.map(row => row.value);
            results.push({ ...base, sampledRows: values.length, ...analyseSampledValues(entry, values, jsonByKey) });
        } catch (error) {
            await client.query('ROLLBACK TO SAVEPOINT reference_manifest_sample');
            results.push({ ...base, sampledRows: 0, undeclared: [], unseen: [], error: error?.code ?? error?.message ?? 'unknown' });
        }
    }
    return results;
}

/** Readable text for the developer report. */
export function formatJsonSampleReport(results, rows) {
    const undeclared = results.filter(result => result.undeclared.length);
    const failed = results.filter(result => result.error);
    const unseen = results.filter(result => result.unseen.length);
    const sampled = results.filter(result => !result.skipped);
    const lines = [`Sampled ${sampled.length} JSON column(s), up to ${rows} row(s) each; skipped ${results.length - sampled.length} opaque column(s).`];
    lines.push(undeclared.length ? `Undeclared ID-like keys (${undeclared.length} column(s)):` : 'No undeclared ID-like keys.');
    for (const result of undeclared) lines.push(`  ${result.table}.${result.column} [${result.ids}]: ${result.undeclared.join(', ')}`);
    if (failed.length) {
        lines.push(`Columns that could not be sampled (${failed.length}):`);
        for (const result of failed) lines.push(`  ${result.table}.${result.column}: ${result.error}`);
    }
    if (unseen.length) {
        lines.push(`Declared paths not present in the sample (${unseen.length} column(s); review only):`);
        for (const result of unseen) lines.push(`  ${result.table}.${result.column}: ${result.unseen.join(', ')}`);
    }
    return lines.join('\n');
}
