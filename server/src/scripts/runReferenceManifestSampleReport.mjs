/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { clampSampleRows, formatJsonSampleReport, sampleJsonColumns } from './referenceManifest/jsonKeySampling.mjs';
import { loadReferenceManifest, validateReferenceManifest } from './referenceManifest/manifestSchema.mjs';

async function loadRuntime() {
    const db = await import('../config/database.mjs');
    return { withTransaction: db.withTransaction, close: () => db.pool.end() };
}

/**
 * Developer report: sample the JSON columns of the database named by the
 * usual POSTGRES_* variables and compare their keys with the reference
 * manifest's declared paths. Never part of CI and never an in-app check.
 * Read-only and bounded: one REPEATABLE READ READ ONLY transaction, a row
 * limit per column, a statement timeout and a lock timeout. The manifest file
 * is never written.
 *
 * Options: `--rows N` (default 200, at most 2000), `--table NAME` (repeatable)
 * and `--json`.
 */
export async function runReferenceManifestSampleReport({
    argv = process.argv.slice(2), load = loadRuntime, readManifest = loadReferenceManifest,
} = {}) {
    const { values } = parseArgs({
        args: argv,
        options: {
            json: { type: 'boolean', default: false },
            rows: { type: 'string' },
            table: { type: 'string', multiple: true },
        },
    });
    const rows = clampSampleRows(values.rows ?? undefined);
    const manifest = readManifest();
    const structural = validateReferenceManifest(manifest);
    if (structural.length > 0) return { ok: false, json: values.json, rows, structural, results: [] };
    const runtime = await load();
    let results;
    try {
        results = await runtime.withTransaction(async client => {
            await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
            await client.query("SET LOCAL statement_timeout = '15s'");
            await client.query("SET LOCAL lock_timeout = '1s'");
            return sampleJsonColumns(client, manifest, { rows, tables: values.table ?? null });
        });
    } finally {
        await runtime.close();
    }
    const ok = results.every(result => result.undeclared.length === 0 && !result.error);
    return { ok, json: values.json, rows, structural, results };
}

export function renderReferenceManifestSampleReport(result) {
    if (result.json) {
        return `${JSON.stringify({ ok: result.ok, rows: result.rows, structural: result.structural, results: result.results }, null, 2)}\n`;
    }
    if (result.structural.length > 0) {
        return `Reference manifest is not structurally valid:\n${result.structural.map(issue => `  ${issue}`).join('\n')}\n`;
    }
    return `${formatJsonSampleReport(result.results, result.rows)}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    runReferenceManifestSampleReport()
        .then(result => {
            process.stdout.write(renderReferenceManifestSampleReport(result));
            if (!result.ok) process.exitCode = 1;
        })
        .catch(error => {
            process.stderr.write(`reference_manifest_sample_report_failed: ${error?.message ?? 'unknown'}\n`);
            process.exitCode = 1;
        });
}
