/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { readReferenceCatalog } from './referenceManifest/catalogQueries.mjs';
import { diffReferenceManifest, formatReferenceManifestDiff, proposeReferenceManifestChanges } from './referenceManifest/manifestDiff.mjs';
import { loadReferenceManifest, validateReferenceManifest } from './referenceManifest/manifestSchema.mjs';

async function loadRuntime() {
    const db = await import('../config/database.mjs');
    return { withTransaction: db.withTransaction, close: () => db.pool.end() };
}

/**
 * Developer report: diff the checked-in reference manifest against the
 * catalog of the database named by the usual POSTGRES_* variables and print
 * the findings plus proposed skeleton entries. Read-only: one REPEATABLE READ
 * READ ONLY transaction over pg_catalog, and the manifest file is never written.
 */
export async function runReferenceManifestReport({
    argv = process.argv.slice(2), load = loadRuntime, readManifest = loadReferenceManifest,
} = {}) {
    const { values } = parseArgs({ args: argv, options: { json: { type: 'boolean', default: false } } });
    const manifest = readManifest();
    const structural = validateReferenceManifest(manifest);
    if (structural.length > 0) {
        return { ok: false, json: values.json, structural, findings: [], proposal: null };
    }
    const runtime = await load();
    let catalog;
    try {
        catalog = await runtime.withTransaction(async client => {
            await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
            await client.query("SET LOCAL statement_timeout = '15s'");
            await client.query("SET LOCAL lock_timeout = '1s'");
            return readReferenceCatalog(client);
        });
    } finally {
        await runtime.close();
    }
    const findings = diffReferenceManifest(manifest, catalog);
    return {
        ok: findings.length === 0,
        json: values.json,
        structural,
        findings,
        proposal: findings.length ? proposeReferenceManifestChanges(manifest, catalog, findings) : null,
    };
}

export function renderReferenceManifestReport(result) {
    if (result.json) {
        return `${JSON.stringify({ ok: result.ok, structural: result.structural, findings: result.findings, proposal: result.proposal }, null, 2)}\n`;
    }
    if (result.structural.length > 0) {
        return `Reference manifest is not structurally valid:\n${result.structural.map(issue => `  ${issue}`).join('\n')}\n`;
    }
    const lines = [formatReferenceManifestDiff(result.findings)];
    if (result.proposal) {
        lines.push('', 'Proposed manifest changes (review by hand; this report never writes the manifest):',
            JSON.stringify(result.proposal, null, 2));
    }
    return `${lines.join('\n')}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    runReferenceManifestReport()
        .then(result => {
            process.stdout.write(renderReferenceManifestReport(result));
            if (!result.ok) process.exitCode = 1;
        })
        .catch(error => {
            process.stderr.write(`reference_manifest_report_failed: ${error?.message ?? 'unknown'}\n`);
            process.exitCode = 1;
        });
}
