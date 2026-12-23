/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
/* eslint-disable security/detect-non-literal-fs-filename -- Reads the checked-in reference manifest and amplifier hints only. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
// eslint-disable-next-line n/no-unpublished-import -- Disposable offline rehearsal only.
import { getContainerRuntimeClient } from 'testcontainers';
import { MIGRATION_REHEARSAL_BUDGET_MS } from '../../config/migrationTimeBudget.mjs';
import { isUuidProgramMigration } from '../../config/migrationClass.mjs';
import { compareMigrations } from '../../config/migrations.mjs';
import { computeLedgerDigest } from '../../services/preContractDump/manifest.mjs';
import { BASELINE_COMMIT, BASELINE_TAG, preparePinnedReleaseExtensions, readPinnedReleaseSchema } from '../pinnedReleaseSchema.mjs';
import { DEFAULT_REFERENCE_MANIFEST_PATH, loadReferenceManifest, validateReferenceManifest } from '../referenceManifest/manifestSchema.mjs';
import { amplifyDatabase } from './amplifier.mjs';
import { DEFAULT_REFERENCE_AMPLIFIER_PATH, loadReferenceAmplifier } from './amplifierHints.mjs';
import { decideDiskAdmission, formatBytes, measureRehearsalFreeBytes } from './diskAdmission.mjs';
import { compareEvidenceHashes, hashImmutableEvidence, immutableEvidenceColumns } from './evidenceHashes.mjs';
import { assessIdScan, scanJsonIdFields } from './idScan.mjs';
import { catalogDifference, readPgDumpVersion, runGatedBoundaryInterruptions, runPendingFileInterruptions } from './interruption.mjs';
import { REHEARSAL_MIGRATIONS_DIR, assessReconcileSteps, createRehearsalEvidenceReader, filteredMigrationFileSystem, migrateToCompletion }
  from './migrationStep.mjs';
import { createReceipt } from './receipt.mjs';
import { DUMP_DIRECTORY, poolDbClient, startRehearsalContainer } from './rehearsalContainer.mjs';
import { seedSyntheticInstallation, supplementEmptySurfaces } from './syntheticFixtures.mjs';
import { captureVerificationSnapshot, compareSnapshots, rebuiltTables, summarizeSnapshot } from './verifier.mjs';

/**
 * The whole rehearsal, start to finish, inside one disposable container:
 *
 * 1. Build the previous-release reference: the pinned release snapshot plus the source's
 *    ledger replayed by the real runner (for the synthetic source, every file before the
 *    key-replacement files).
 * 2. Source: the synthetic installation on a copy of the reference, or the dump restored.
 * 3. Supplement empty surfaces, scan stored JSON for unlisted ID fields, admit disk, amplify to `copies` copies.
 * 4. Evidence digests, a verification snapshot, then a verified pre-migration dump.
 * 5. The real migration runner with the contract gate and reconciler, to completion; per-file
 *    durations; on 10 or more copies a file over the rehearsal budget fails the run.
 * 6. Digests and verification again; drop the migrated copy.
 * 7. Restore the pre-migration dump into a second database: its catalog must equal the
 *    previous-release reference and its digests and counts the source's.
 * 8. Interrupt every pending file at a seeded random point on the restored copy and the
 *    test-only gated file at every statement boundary; both must converge.
 *
 * Returns the receipt (not yet written). Never connects to anything but its own container.
 */

const REFERENCE_DB = 'uuid_rehearsal_reference';
const SOURCE_DB = 'uuid_rehearsal_source';
const RESTORED_DB = 'uuid_rehearsal_restored';
const SOURCE_DUMP = 'source.dump';
const PREMIGRATION_DUMP = 'premigration.dump';
const BUDGET_ENFORCED_FROM_COPIES = 10;
/** A dump's restored size is not known before restoring; this much free space per dump byte is asked first. */
const DUMP_RESTORE_FACTOR = 4n;
const EXTENSION_NAME = /^[a-z_][a-z0-9_]{0,62}$/;
const EXTENSION_VERSION = /^[0-9][0-9A-Za-z._-]{0,30}$/;

const sha256File = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const sorted = values => [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
const sameList = (left, right) => left.length === right.length && left.every((value, index) => value === right[index]);

function readSourceCommit(repoRoot) {
  try {
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
    return /^[a-f0-9]{40}$/.test(commit) ? commit : 'unknown';
  } catch {
    return 'unknown';
  }
}

async function readLedger(pool) {
  return (await pool.query('SELECT filename FROM schema_migrations ORDER BY filename')).rows.map(row => row.filename);
}

async function withClient(pool, work) {
  const client = await pool.connect();
  try {
    return await work(client);
  } finally {
    client.release();
  }
}

function snapshotCounts(snapshot) {
  return Object.fromEntries(Object.entries(snapshot.counts).map(([table, value]) => [table, Number(value)]));
}

function summaryForReceipt(snapshot) {
  return Object.fromEntries(Object.entries(summarizeSnapshot(snapshot)).map(([key, value]) => [key, typeof value === 'bigint' ? value.toString() : value]));
}

async function readExtensions(pool) {
  const { rows } = await pool.query(`SELECT e.extname AS name, e.extversion AS version, n.nspname AS schema
    FROM pg_extension AS e JOIN pg_namespace AS n ON n.oid = e.extnamespace ORDER BY e.extname`);
  return rows;
}

/** Creates the source's extensions at their versions first, so the restore cannot pick the image's newer default. */
async function prepareRestoreExtensions(pool, extensions) {
  for (const extension of extensions) {
    if (extension.name === 'plpgsql') continue;
    if (!EXTENSION_NAME.test(extension.name) || !EXTENSION_NAME.test(extension.schema) || !EXTENSION_VERSION.test(extension.version)) {
      throw new Error(`The source extension ${extension.name} cannot be prepared for the restore`);
    }
    await pool.query(`CREATE EXTENSION IF NOT EXISTS ${pg.escapeIdentifier(extension.name)} WITH SCHEMA ${
      pg.escapeIdentifier(extension.schema)} VERSION ${pg.escapeLiteral(extension.version)}`);
  }
}

export async function runUuidRehearsal({ source, copies, seed, interruption = true, runId, now = () => new Date(),
  monotonicNow = () => performance.now(), log = () => {}, startContainer = startRehearsalContainer, onContainer = () => {},
  manifestPath = DEFAULT_REFERENCE_MANIFEST_PATH, hintsPath = DEFAULT_REFERENCE_AMPLIFIER_PATH,
  repoRoot = path.resolve(import.meta.dirname, '../../../..'), readPinnedSchema = readPinnedReleaseSchema,
  measureFreeBytes = measureRehearsalFreeBytes }) {
  const receipt = createReceipt({ runId, startedAt: now().toISOString(), source, copies, seed });
  const check = (id, status, detail = '') => {
    receipt.checks.push({ id, status, detail: String(detail).slice(0, 4_000) });
    log(`${status === 'failed' ? 'FAIL' : status.toUpperCase()} ${id}${detail ? `: ${String(detail).slice(0, 300)}` : ''}`);
  };
  const timed = async (name, work) => {
    const started = monotonicNow();
    log(`${name}...`);
    try {
      return await work();
    } finally {
      receipt.timings[name] = Math.max(0, Math.round(monotonicNow() - started));
    }
  };
  let handle = null;
  const pools = [];
  const openPool = (database, options) => {
    const pool = handle.pool(database, options);
    pools.push(pool);
    return pool;
  };
  const closePool = async pool => {
    pools.splice(pools.indexOf(pool), 1);
    await pool.end();
  };
  const runStarted = monotonicNow();

  try {
    const manifest = loadReferenceManifest(manifestPath);
    const manifestIssues = validateReferenceManifest(manifest);
    if (manifestIssues.length) throw new Error(`The reference manifest is invalid: ${manifestIssues.slice(0, 5).join('; ')}`);
    const hints = loadReferenceAmplifier(hintsPath);
    const evidenceColumns = immutableEvidenceColumns(manifest);
    Object.assign(receipt.identifiers, { sourceCommit: readSourceCommit(repoRoot), referenceManifestSha256: sha256File(manifestPath),
      amplifierHintsSha256: sha256File(hintsPath), pinnedRelease: { tag: BASELINE_TAG, commit: BASELINE_COMMIT } });
    receipt.evidence.immutableEntries = evidenceColumns.entries.length;
    receipt.evidence.externalOnly = evidenceColumns.externalOnly;
    receipt.migration.budgetMs = MIGRATION_REHEARSAL_BUDGET_MS;
    receipt.migration.budgetEnforced = copies >= BUDGET_ENFORCED_FROM_COPIES;
    const pinnedSchema = readPinnedSchema({ repoRoot });
    const packaged = fs.readdirSync(REHEARSAL_MIGRATIONS_DIR).filter(name => name.endsWith('.sql')).sort(compareMigrations);

    handle = await timed('container_start', () => startContainer());
    onContainer(handle);
    const serverVersion = (await handle.adminPool.query('SELECT version() AS version')).rows[0].version;
    Object.assign(receipt.identifiers, { image: handle.image, containerId: handle.containerId, serverVersion,
      pgDumpVersion: await readPgDumpVersion(handle) });
    const serverVersionNum = Number((await handle.adminPool.query('SHOW server_version_num')).rows[0].server_version_num);
    let operatingSystem = null;
    try {
      operatingSystem = (await getContainerRuntimeClient()).info.containerRuntime.operatingSystem;
    } catch {
      operatingSystem = null;
    }
    const measure = async () => measureFreeBytes({ execInContainer: command => handle.exec(command, { allowFailure: true }),
      paths: [await handle.dataDirectory(), DUMP_DIRECTORY], operatingSystem });
    await handle.ensureDumpDirectory();

    // Source ledger first: a dump says which release it came from.
    let baseline;
    if (source.kind === 'dump') {
      const free = await measure();
      const needed = DUMP_RESTORE_FACTOR * BigInt(source.bytes);
      if (free.freeBytes === null || free.freeBytes < needed) {
        receipt.disk = { admitted: false, freeBytes: free.freeBytes, estimatedBytes: null, requiredBytes: needed,
          measurements: free.measurements, note: free.note, reason: free.freeBytes === null ? (free.note ?? 'Free space could not be measured')
            : `About ${formatBytes(needed)} must be free to restore the dump; ${formatBytes(free.freeBytes)} is free.` };
        receipt.outcome = 'refused';
        receipt.failure = receipt.disk.reason;
        return receipt;
      }
      receipt.source.dumpSha256 = sha256File(source.path);
      await timed('source_restore', async () => {
        await handle.createDatabase(SOURCE_DB, { template: 'template0' });
        await handle.copyFileIn(source.path, SOURCE_DUMP);
        await handle.restoreDump(SOURCE_DB, SOURCE_DUMP);
        await handle.removeDump(SOURCE_DUMP);
      });
      const pool = openPool(SOURCE_DB);
      baseline = await readLedger(pool);
      await closePool(pool);
      const unknown = baseline.filter(name => !packaged.includes(name));
      if (unknown.length) throw new Error(`The dump's ledger names ${unknown.length} file(s) this checkout does not package; rehearse with the matching checkout`);
    } else {
      baseline = packaged.filter(name => !isUuidProgramMigration(name));
    }
    baseline = sorted(baseline);
    Object.assign(receipt.identifiers, { baselineLedgerCount: baseline.length, baselineLedgerDigest: computeLedgerDigest(baseline) });

    // The previous release's pinned schema with the source's ledger replayed on it.
    const referenceCatalog = await timed('reference_build', async () => {
      await handle.createDatabase(REFERENCE_DB, { template: 'template0' });
      const pool = openPool(REFERENCE_DB);
      try {
        await preparePinnedReleaseExtensions(pool);
        await pool.query(pinnedSchema);
        const pinnedLedger = await readLedger(pool);
        if (!pinnedLedger.every(name => baseline.includes(name))) return null;
        await migrateToCompletion({ dbClient: poolDbClient(pool), pool, fileSystem: filteredMigrationFileSystem(baseline) });
        const ledger = sorted(await readLedger(pool));
        if (!sameList(ledger, baseline)) throw new Error('The previous-release reference did not reach the source ledger');
      } finally {
        await closePool(pool);
      }
      return handle.dumpCatalog(REFERENCE_DB);
    });
    if (referenceCatalog === null) {
      if (source.kind === 'synthetic') throw new Error('The synthetic baseline does not contain the pinned release ledger');
      check('reference_schema_available', 'skipped', `The source ledger predates the pinned release ${BASELINE_TAG}; no reference catalog is built`);
    }

    if (source.kind === 'synthetic') {
      await timed('synthetic_seed', async () => {
        await handle.createDatabase(SOURCE_DB, { template: REFERENCE_DB });
        const pool = openPool(SOURCE_DB);
        try {
          await seedSyntheticInstallation(pool);
        } finally {
          await closePool(pool);
        }
      });
    }

    let pool = openPool(SOURCE_DB);
    receipt.source.supplements = await timed('supplement', () => supplementEmptySurfaces(pool));
    const sourceCatalog = await handle.dumpCatalog(SOURCE_DB);
    if (referenceCatalog !== null) {
      const difference = catalogDifference(sourceCatalog, referenceCatalog);
      check('source_matches_pinned_release', difference ? 'failed' : 'passed',
        difference ? `catalog line ${difference.line}: ${difference.left} | ${difference.right}` : 'The source catalog equals the previous-release reference');
    }

    // Stored JSON against the manifest, on the source: copies would only repeat it.
    receipt.idScan = await timed('id_scan', () => scanJsonIdFields(pool, manifest));
    const idScan = assessIdScan(receipt.idScan);
    check('id_fields_declared', idScan.status, idScan.detail);

    // Disk admission on the restored size, before any copy is made.
    receipt.sizes.sourceDatabaseBytes = await handle.databaseBytes(SOURCE_DB);
    const free = await measure();
    const decision = decideDiskAdmission({ databaseBytes: receipt.sizes.sourceDatabaseBytes, copies, freeBytes: free.freeBytes });
    receipt.disk = { admitted: decision.admitted, freeBytes: decision.freeBytes, estimatedBytes: decision.estimatedBytes,
      requiredBytes: decision.requiredBytes, measurements: free.measurements, note: free.note, reason: decision.reason };
    if (!decision.admitted) {
      receipt.outcome = 'refused';
      receipt.failure = decision.reason;
      return receipt;
    }

    const preAmplification = copies > 1 ? summarizeSnapshot(await withClient(pool, client => captureVerificationSnapshot(client, manifest))) : null;
    const fidelity = await timed('amplify', () => amplifyDatabase({ pool, manifest, hints, copies }));
    receipt.fidelity = {
      copies, gap: fidelity.gap,
      amplifiedTables: fidelity.tables.filter(table => table.amplified).length,
      notAmplifiedTables: fidelity.notAmplified.length,
      rowsBefore: fidelity.tables.reduce((sum, table) => sum + BigInt(table.rowsBefore ?? 0n), 0n),
      rowsAfter: fidelity.tables.reduce((sum, table) => sum + BigInt(table.rowsAfter ?? 0n), 0n),
      vectorIndexesRebuilt: fidelity.vectorIndexesRebuilt,
      selfReferences: fidelity.selfReferences,
      notAmplified: fidelity.notAmplified.map(entry => ({ table: entry.table, category: entry.category,
        rows: fidelity.tables.find(table => table.table === entry.table)?.rowsBefore ?? 0n })),
      tables: fidelity.tables.map(table => ({ table: table.table, amplified: table.amplified, rowsBefore: table.rowsBefore ?? 0n,
        rowsAfter: table.rowsAfter ?? 0n })),
    };
    receipt.timings.amplify_load = fidelity.timings.loadMs;
    receipt.timings.amplify_vector_index = fidelity.timings.vectorIndexMs;
    receipt.sizes.amplifiedDatabaseBytes = await handle.databaseBytes(SOURCE_DB);

    // Evidence and verification before the migration.
    const before = await timed('verify_before', async () => ({
      hashes: await hashImmutableEvidence(pool, manifest),
      snapshot: await withClient(pool, client => captureVerificationSnapshot(client, manifest)),
    }));
    receipt.evidence.beforeMigration = before.hashes;
    receipt.counts.beforeMigration = snapshotCounts(before.snapshot);
    receipt.verification.beforeMigration = summaryForReceipt(before.snapshot);
    if (preAmplification) {
      const after = summarizeSnapshot(before.snapshot);
      const problems = [];
      if (after.constrainedOrphans !== 0n) problems.push(`${after.constrainedOrphans} constrained orphan(s)`);
      if (after.looseUnresolved > preAmplification.looseUnresolved * BigInt(copies)) problems.push('more unresolved loose references than the copies explain');
      if (after.jsonUnresolved > preAmplification.jsonUnresolved * BigInt(copies)) problems.push('more unresolved JSON links than the copies explain');
      check('amplified_references_resolve', problems.length ? 'failed' : 'passed',
        problems.length ? problems.join('; ') : `${copies} copies; every constrained reference resolves`);
    }

    const extensions = await readExtensions(pool);
    receipt.identifiers.extensions = extensions.map(extension => ({ name: extension.name, version: extension.version }));
    const ledgerBefore = await readLedger(pool);
    const dumpCreatedAt = now().toISOString();
    const dump = await timed('premigration_dump', () => handle.dumpDatabase(SOURCE_DB, PREMIGRATION_DUMP));
    receipt.sizes.preMigrationDumpBytes = dump.bytes;
    const readEvidence = createRehearsalEvidenceReader({ serverVersionNum, pgDumpVersion: receipt.identifiers.pgDumpVersion,
      dump: { createdAt: dumpCreatedAt, completedAt: now().toISOString(), bytes: dump.bytes, sha256: dump.sha256, databaseBytes: receipt.sizes.amplifiedDatabaseBytes,
        tableDataEntries: dump.tableDataEntries } });

    // The real runner, the contract gate and the reconciler, to completion.
    const migration = await timed('migrate', () => migrateToCompletion({ dbClient: poolDbClient(pool), pool, readEvidence }));
    const ledgerAfter = await readLedger(pool);
    const pending = ledgerAfter.filter(name => !ledgerBefore.includes(name)).sort(compareMigrations);
    receipt.identifiers.pendingMigrations = pending;
    receipt.migration.files = migration.files.map(file => ({ ...file, overBudget: file.durationMs > MIGRATION_REHEARSAL_BUDGET_MS }));
    Object.assign(receipt.migration, { rounds: migration.rounds, holds: migration.holds, reconcileTicks: migration.reconcileTicks,
      reconcileSteps: migration.reconcileSteps,
      evidenceRequests: [...readEvidence.requests] });
    const overBudget = receipt.migration.files.filter(file => file.overBudget);
    if (receipt.migration.budgetEnforced) {
      check('migration_time_budget', overBudget.length ? 'failed' : 'passed', overBudget.length
        ? overBudget.map(file => `${file.migration} took ${file.durationMs} ms (budget ${MIGRATION_REHEARSAL_BUDGET_MS} ms)`).join('; ')
        : `Every file finished within ${MIGRATION_REHEARSAL_BUDGET_MS} ms at ${copies} copies`);
    } else {
      check('migration_time_budget', 'recorded', `Durations recorded only; the budget is enforced from ${BUDGET_ENFORCED_FROM_COPIES} copies`);
    }
    const stepTime = assessReconcileSteps({ steps: migration.reconcileSteps, enforced: receipt.migration.budgetEnforced });
    check('preparation_step_time', stepTime.status, stepTime.detail);
    const missingFiles = packaged.filter(name => !ledgerAfter.includes(name));
    check('ledger_complete', missingFiles.length ? 'failed' : 'passed',
      missingFiles.length ? `Not applied: ${missingFiles.slice(0, 10).join(', ')}` : `${ledgerAfter.length} files in the ledger, ${pending.length} applied by the rehearsal`);

    const after = await timed('verify_after', async () => ({
      hashes: await hashImmutableEvidence(pool, manifest),
      snapshot: await withClient(pool, client => captureVerificationSnapshot(client, manifest, { sampleKeys: before.snapshot.keys })),
    }));
    receipt.evidence.afterMigration = after.hashes;
    receipt.counts.afterMigration = snapshotCounts(after.snapshot);
    receipt.verification.afterMigration = summaryForReceipt(after.snapshot);
    const changedByMigration = compareEvidenceHashes(before.hashes, after.hashes);
    check('evidence_unchanged_by_migration', changedByMigration.length ? 'failed' : 'passed',
      changedByMigration.length ? `Changed: ${changedByMigration.join(', ')}` : `${Object.keys(after.hashes).length} evidence columns hash the same`);
    // A rebuild file empties the tables the manifest marks for it; they are checked as empty with a UUIDv7 key instead.
    const rebuildTables = manifest.keys.filter(key => key.strategy === 'rebuild').map(key => key.table);
    const rebuilt = rebuiltTables(before.snapshot, after.snapshot, rebuildTables);
    const migrationFindings = compareSnapshots(before.snapshot, after.snapshot, { rebuildTables });
    check('references_after_migration', migrationFindings.length ? 'failed' : 'passed',
      migrationFindings.length ? migrationFindings.slice(0, 20).join('; ') : 'References resolve, counts are equal, and legacy lookups find their rows'
        + (rebuilt.length ? `; rebuilt and emptied with a UUIDv7 key: ${rebuilt.join(', ')}` : ''));
    const expected = { ledger: ledgerAfter, catalog: await handle.dumpCatalog(SOURCE_DB) };
    receipt.sizes.migratedDatabaseBytes = await handle.databaseBytes(SOURCE_DB);
    await closePool(pool);
    await handle.dropDatabase(SOURCE_DB);

    // Restore the pre-migration dump into a second database.
    await timed('restore', async () => {
      await handle.createDatabase(RESTORED_DB, { template: 'template0' });
      const restorePool = openPool(RESTORED_DB);
      try {
        await prepareRestoreExtensions(restorePool, extensions);
      } finally {
        await closePool(restorePool);
      }
      await handle.restoreDump(RESTORED_DB, PREMIGRATION_DUMP);
      await handle.removeDump(PREMIGRATION_DUMP);
    });
    pool = openPool(RESTORED_DB);
    receipt.sizes.restoredDatabaseBytes = await handle.databaseBytes(RESTORED_DB);
    const restoredCatalog = await handle.dumpCatalog(RESTORED_DB);
    const sourceDifference = catalogDifference(restoredCatalog, sourceCatalog);
    check('restore_matches_source', sourceDifference ? 'failed' : 'passed',
      sourceDifference ? `catalog line ${sourceDifference.line}: ${sourceDifference.left} | ${sourceDifference.right}` : 'The restored catalog equals the source catalog');
    if (referenceCatalog !== null) {
      const difference = catalogDifference(restoredCatalog, referenceCatalog);
      check('restore_matches_pinned_release', difference ? 'failed' : 'passed',
        difference ? `catalog line ${difference.line}: ${difference.left} | ${difference.right}` : `The restored catalog equals ${BASELINE_TAG} with the source ledger replayed`);
    }
    const restoredLedger = await readLedger(pool);
    check('restore_ledger', sameList(restoredLedger, ledgerBefore) ? 'passed' : 'failed', `${restoredLedger.length} files`);
    const restored = await timed('verify_restore', async () => ({
      hashes: await hashImmutableEvidence(pool, manifest),
      snapshot: await withClient(pool, client => captureVerificationSnapshot(client, manifest, { sampleKeys: before.snapshot.keys })),
    }));
    receipt.evidence.afterRestore = restored.hashes;
    receipt.counts.afterRestore = snapshotCounts(restored.snapshot);
    receipt.verification.afterRestore = summaryForReceipt(restored.snapshot);
    const changedByRestore = compareEvidenceHashes(before.hashes, restored.hashes);
    check('evidence_unchanged_by_restore', changedByRestore.length ? 'failed' : 'passed',
      changedByRestore.length ? `Changed: ${changedByRestore.join(', ')}` : `${Object.keys(restored.hashes).length} evidence columns hash the same`);
    const restoreFindings = compareSnapshots(before.snapshot, restored.snapshot);
    check('restore_counts_and_references', restoreFindings.length ? 'failed' : 'passed',
      restoreFindings.length ? restoreFindings.slice(0, 20).join('; ') : 'Counts and references equal the source');
    await closePool(pool);

    if (!interruption) {
      check('interruption_pending_files', 'skipped', 'Interruption checks were not requested');
      check('interruption_gated_boundaries', 'skipped', 'Interruption checks were not requested');
    } else {
      if (pending.length === 0) {
        check('interruption_pending_files', 'skipped', 'No file was pending');
      } else {
        const durations = new Map(migration.files.map(file => [file.migration, file.durationMs]));
        const drill = await timed('interrupt_pending', () => runPendingFileInterruptions({ handle, database: RESTORED_DB,
          baseline: ledgerBefore, pending, durations, seed, readEvidence, expected }));
        pool = openPool(RESTORED_DB);
        const changed = compareEvidenceHashes(before.hashes, await hashImmutableEvidence(pool, manifest));
        await closePool(pool);
        if (changed.length) drill.findings.push(`Evidence changed after the interrupted run: ${changed.join(', ')}`);
        receipt.interruption.pendingFiles = drill;
        check('interruption_pending_files', drill.findings.length ? 'failed' : 'passed', drill.findings.length
          ? drill.findings.slice(0, 20).join('; ')
          : `${drill.files.length} file(s) interrupted (${drill.files.map(file => file.actualPoint).join(', ')}) and converged`);
      }
      const gated = await timed('interrupt_gated', () => runGatedBoundaryInterruptions({ handle, prefix: 'uuid_rehearsal' }));
      receipt.interruption.gated = gated;
      check('interruption_gated_boundaries', gated.findings.length ? 'failed' : 'passed', gated.findings.length
        ? gated.findings.slice(0, 20).join('; ')
        : `Terminated at all ${gated.boundaries.length} contract and ${gated.rebuild.boundaries.length} rebuild statement boundaries; `
          + 'every attempt held and converged');
    }
    await handle.dropDatabase(RESTORED_DB);
    receipt.outcome = receipt.checks.some(entry => entry.status === 'failed') ? 'failed' : 'passed';
    if (receipt.outcome === 'failed') receipt.failure = `Failed checks: ${receipt.checks.filter(entry => entry.status === 'failed').map(entry => entry.id).join(', ')}`;
    return receipt;
  } catch (error) {
    receipt.outcome = 'failed';
    receipt.failure = String(error?.message ?? error).slice(0, 4_000);
    return receipt;
  } finally {
    receipt.timings.total = Math.max(0, Math.round(monotonicNow() - runStarted));
    receipt.finishedAt = now().toISOString();
    receipt.connectionRetries = handle?.connectionRetries?.() ?? 0;
    for (const pool of [...pools]) {
      try {
        await pool.end();
      } catch {
        // Stopping the container ends every session anyway.
      }
    }
    if (handle) {
      try {
        await handle.stop();
      } catch (error) {
        log(`The rehearsal container could not be stopped: ${error.message}`);
      }
    }
  }
}
