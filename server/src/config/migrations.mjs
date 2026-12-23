/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import * as db from './database.mjs';
import { isGatedMigrationClass, isUuidProgramMigration, parseMigrationClassHeader, readMigrationGates } from './migrationClass.mjs';
import { MIGRATION_REHEARSAL_BUDGET_MS, migrationSessionLimitsSql, resolveMigrationTimeBudget } from './migrationTimeBudget.mjs';
import { createLogger } from '../utils/logger.mjs';
import { createMigrationDiagnostics } from '../services/migrationDiagnostics.mjs';
import { assertKnownMigrations } from '../services/databaseSchemaReadiness.mjs';
import { POSTGRES_VERSION_UNSUPPORTED, formatServerVersion, readDatabaseServerVersion } from '../services/databaseServerVersion.mjs';
import { classifyContractFailure, ContractGateChangedError, createContractGate } from '../services/contractGate.mjs';
import { readOpenRestoreRequest } from '../services/preContractRestore/workRow.mjs';

const logger = createLogger('Migrations');

const NEWER_LEDGER_GUIDANCE = '[Migrations] Refusing to migrate: the database ledger lists migrations this build does not ' +
    'include. A newer Classifarr build, or another branch sharing this database, applied them. Run the build that ' +
    'applied them, or give this checkout its own database (POSTGRES_DB). Do not delete schema_migrations rows: ' +
    'the schema changes they record stay applied.';

/**
 * Extract version key from migration filename for sorting
 *
 * @param {string} filename - Migration filename
 * @returns {string} Sort key for the migration
 *
 * @example
 * getMigrationSortKey('001_initial.sql') // => '00000000_000000_0000000001'
 * getMigrationSortKey('20260201_150000_feature.sql') // => '20260201_150000'
 */
export function getMigrationSortKey(filename) {
    // Timestamp format: 20260201_150000_description.sql
    const timestampMatch = filename.match(/^(\d{8}_\d{6})_/);
    if (timestampMatch) {
        return timestampMatch[1];
    }

    // Numeric format: 076_description.sql
    const numericMatch = filename.match(/^(\d+)_/);
    if (numericMatch) {
        // Pad to ensure numeric sorts before timestamps
        return '00000000_000000_' + numericMatch[1].padStart(10, '0');
    }

    return filename;
}

/**
 * Compare two migration filenames for sorting
 *
 * @param {string} a - First migration filename
 * @param {string} b - Second migration filename
 * @returns {number} -1, 0, or 1 for sort ordering
 */
export function compareMigrations(a, b) {
    const versionA = getMigrationSortKey(a);
    const versionB = getMigrationSortKey(b);

    // Primary sort by version
    const versionCompare = versionA.localeCompare(versionB);

    // If versions are the same (e.g., duplicate prefixes like 011_*, 044_*),
    // use filename as tie-breaker for deterministic ordering
    if (versionCompare === 0) {
        return a.localeCompare(b);
    }

    return versionCompare;
}

/**
 * Database Migration Runner
 */
class MigrationRunner {
    constructor({
        dbClient = db,
        env = process.env,
        fileSystem = fs,
        pathModule = path,
        currentDir = import.meta.dirname,
        onEvent = () => {},
        diagnostics,
        timeBudget,
        monotonicNow = () => performance.now(),
        readServerVersion = readDatabaseServerVersion,
        returnHeldOutcome = false,
        contractGate = createContractGate(),
        readRestoreRequest = readOpenRestoreRequest,
    } = {}) {
        this.db = dbClient;
        this.env = env;
        this.fs = fileSystem;
        this.path = pathModule;
        this.currentDir = currentDir;
        this.onEvent = onEvent;
        this.diagnostics = diagnostics;
        // Lower-only override for tests and the rehearsal harness; production uses the budget module.
        this.timeBudget = resolveMigrationTimeBudget(timeBudget);
        this.monotonicNow = monotonicNow;
        this.readServerVersion = readServerVersion;
        // Callers that can serve the held outcome opt in; every other caller gets it as a thrown error.
        this.returnHeldOutcome = returnHeldOutcome;
        // Gated files (class contract or tighten) are applied only through the contract gate.
        this.contractGate = contractGate;
        // An administrator's open request to restore a pre-update backup holds every start.
        this.readRestoreRequest = readRestoreRequest;

        // Resolve paths intelligently for both Local development and Docker environments
        // Local:  server/src/config/migrations.mjs -> ../../../database/migrations
        // Docker: /app/src/config/migrations.mjs   -> ../../database/migrations
        const localMigrationsPath = this.path.resolve(this.currentDir, '../../../database/migrations');
        const dockerMigrationsPath = this.path.resolve(this.currentDir, '../../database/migrations');

        const localSchemaPath = this.path.resolve(this.currentDir, '../../../database/schema/current.sql');
        const dockerSchemaPath = this.path.resolve(this.currentDir, '../../database/schema/current.sql');

        if (this.env.MIGRATIONS_DIR) {
            this.migrationsDir = this.env.MIGRATIONS_DIR;
        } else if (this.fs.existsSync(dockerMigrationsPath)) {
            this.migrationsDir = dockerMigrationsPath;
        } else {
            this.migrationsDir = localMigrationsPath;
        }

        if (this.env.SCHEMA_FILE) {
            this.schemaFile = this.env.SCHEMA_FILE;
        } else if (this.fs.existsSync(dockerSchemaPath)) {
            this.schemaFile = dockerSchemaPath;
        } else {
            this.schemaFile = localSchemaPath;
        }

        logger.debug('[Migrations] Migrations directory: ' + this.migrationsDir);
        logger.debug('[Migrations] Schema file: ' + this.schemaFile);
    }

    async ensureMigrationsTable() {
        const { rows } = await this.db.query(`
            SELECT EXISTS (
                SELECT FROM information_schema.tables
                WHERE table_name = 'schema_migrations'
                  AND table_schema = 'public'
            ) AS exists
        `);

        if (rows[0]?.exists) {
            return;
        }

        await this.db.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id SERIAL PRIMARY KEY,
        filename VARCHAR(255) UNIQUE NOT NULL,
        applied_at TIMESTAMP DEFAULT NOW()
      )
    `);
    }

    async initializeFreshInstall(onEvent = this.onEvent) {
        if (!this.fs.existsSync(this.schemaFile)) {
            logger.warn('[Migrations] Schema snapshot not found, using legacy migrations');
            return false;
        }

        logger.info('[Migrations] 🆕 Fresh install detected - loading schema snapshot');
        logger.info('[Migrations] ⚡ This is much faster than running 76+ individual migrations');

        try {
            onEvent('snapshot_read', { migration: 'current.sql' });
            const schemaSQL = this.fs.readFileSync(this.schemaFile, 'utf8').replace(/^\uFEFF/, '');
            onEvent('snapshot_execute', { migration: 'current.sql', contentHash: createHash('sha256').update(schemaSQL).digest('hex') });
            await this.db.withTransaction(async (client) => {
                await client.query(schemaSQL);
            });
            onEvent('snapshot_complete', { migration: 'current.sql' });
            logger.info('[Migrations] ✅ Database initialized from schema snapshot');
            return true;
        } catch (error) {
            onEvent('snapshot_failed', { migration: 'current.sql', error });
            logger.error('[Migrations] Schema snapshot failed; see migration diagnostics');
            return false;
        }
    }

    async getAppliedMigrations() {
        const result = await this.db.query('SELECT filename FROM schema_migrations ORDER BY filename');
        return result.rows.map(row => row.filename);
    }

    getMigrationFiles() {
        if (!this.fs.existsSync(this.migrationsDir)) {
            logger.error('[Migrations] ❌ Migrations directory not found: ' + this.migrationsDir);
            logger.error('[Migrations] 💡 Tip: If running in Docker, set MIGRATIONS_DIR env var or check container path mounting');
            logger.error('[Migrations] 💡 __dirname resolves to: ' + this.currentDir);
            return [];
        }

        const files = this.fs.readdirSync(this.migrationsDir)
            .filter(f => f.endsWith('.sql'))
            .sort(compareMigrations);

        logger.debug('[Migrations] Found ' + files.length + ' migration files in ' + this.migrationsDir);
        return files;
    }

    /**
     * Files before UUID_PROGRAM_FIRST_MIGRATION run exactly as before. Program files
     * must carry a valid class header and run under the per-file time budget.
     */
    planMigration(filename, sql) {
        if (!isUuidProgramMigration(filename)) return { migrationClass: null, sessionLimitsSql: null };
        const parsed = parseMigrationClassHeader(sql);
        if (!parsed.ok) {
            logger.error('[Migrations] ' + filename + ' has no valid class header (' + parsed.reason +
                '). This is a packaging defect; the file was not applied.');
            throw new Error('migration_class_header_invalid');
        }
        return { migrationClass: parsed.header.migrationClass, sessionLimitsSql: migrationSessionLimitsSql(this.timeBudget) };
    }

    /** `gate` is `{ revision }` for a gated file the contract gate admitted; its record completes in the same commit. */
    async applyMigration(filename, onEvent = this.onEvent, { gate = null } = {}) {
        onEvent('migration_read', { migration: filename });
        const filepath = this.path.join(this.migrationsDir, filename);
        const sql = this.fs.readFileSync(filepath, 'utf8').replace(/^\uFEFF/, '');
        const context = { migration: filename, contentHash: createHash('sha256').update(sql).digest('hex') };
        const plan = this.planMigration(filename, sql);
        // No caller applies a gated file except through the contract gate (applyGatedMigration).
        if (isGatedMigrationClass(plan.migrationClass) && !gate) throw new Error('contract_gate_required');

        const startedAt = this.monotonicNow();
        await this.db.withTransaction(async (client) => {
            onEvent('migration_execute', context);
            // Inside the file's own transaction, before its SQL. The file may lower the lock and
            // statement limits; PostgreSQL keeps an armed transaction_timeout (the lint forbids changing it).
            if (plan.sessionLimitsSql) await client.query(plan.sessionLimitsSql);
            if (gate) await this.contractGate.lockForApply(client, { filename, revision: gate.revision });
            await client.query(sql);
            onEvent('migration_ledger', context);
            await client.query(
                'INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT (filename) DO NOTHING',
                [filename]
            );
            if (gate) await this.contractGate.markApplied(client, { filename, revision: gate.revision });
        });
        const durationMs = Math.max(0, Math.round(this.monotonicNow() - startedAt));
        const overBudget = durationMs > MIGRATION_REHEARSAL_BUDGET_MS;
        if (overBudget) {
            logger.warn('[Migrations] ' + filename + ' took ' + durationMs + ' ms, over the ' +
                MIGRATION_REHEARSAL_BUDGET_MS + ' ms rehearsal budget', { migration: filename, durationMs });
        }
        logger.info('[Migrations] Applied: ' + filename + ' (' + durationMs + ' ms)');
        onEvent('migration_committed', { ...context, durationMs, overBudget, migrationClass: plan.migrationClass });
        return true;
    }

    /** The in-process older-image guard: the same refusal as the supervised and external paths. */
    assertLedgerKnown(applied, allFiles) {
        if (applied.length > 0 && allFiles.length === 0) throw new Error('schema_migration_files_unavailable');
        const known = new Set(allFiles);
        const unknown = applied.filter(filename => !known.has(filename));
        if (unknown.length > 0) {
            logger.error(NEWER_LEDGER_GUIDANCE, { unknownCount: unknown.length, unknownMigrations: unknown.slice(0, 10) });
        }
        assertKnownMigrations(applied, allFiles);
    }

    /**
     * PostgreSQL admission for program migrations: nothing from heldBefore on is applied.
     * The outcome is returned to callers that opted in and thrown, as `error.outcome`, to the rest.
     */
    holdForServerVersion({ heldBefore, version, applied, total, notApplied }) {
        const outcome = Object.freeze({
            status: 'held', heldBefore, reasons: Object.freeze([POSTGRES_VERSION_UNSUPPORTED]), applied, total, postgres: version,
        });
        logger.error('[Migrations] PostgreSQL ' + version.minimumMajor + ' or newer is required. This server reports ' +
            formatServerVersion(version.versionNum) + '. ' + notApplied + ' migration(s) from ' + heldBefore +
            ' on were not applied. Embedded installs upgrade automatically; for an external server, upgrade ' +
            'PostgreSQL and restart Classifarr.', { heldBefore, notApplied, versionNum: version.versionNum });
        if (this.returnHeldOutcome) return outcome;
        throw Object.assign(new Error(POSTGRES_VERSION_UNSUPPORTED), { outcome });
    }

    /** A pending program file's gates, or null (legacy, ungated, or an invalid header that applyMigration refuses). */
    readGates(filename) {
        if (!isUuidProgramMigration(filename)) return null;
        const sql = this.fs.readFileSync(this.path.join(this.migrationsDir, filename), 'utf8').replace(/^\uFEFF/, '');
        return readMigrationGates(sql);
    }

    /** The contract gate held a gated file: nothing from heldBefore on is applied. */
    holdForContractGate({ heldBefore, reasons, applied, total, notApplied }) {
        const outcome = Object.freeze({ status: 'held', heldBefore, reasons: Object.freeze([...reasons]), applied, total });
        logger.warn('[Migrations] ' + heldBefore + ' is held (' + reasons.join(', ') + '). ' + notApplied +
            ' migration(s) from it on were not applied; upgrade maintenance shows why and continues on its own.',
        { heldBefore, reasons, notApplied });
        if (this.returnHeldOutcome) return outcome;
        throw Object.assign(new Error(reasons[0]), { outcome });
    }

    /**
     * An administrator asked to restore the backup taken before `request.heldBefore` and the
     * request is still open (waiting, running or failed): nothing is applied, and upgrade
     * maintenance runs the restore before any normal start.
     */
    holdForRestoreRequest({ request, total, notApplied }) {
        const outcome = Object.freeze({ status: 'held', heldBefore: request.heldBefore ?? null,
            reasons: Object.freeze(['restore_requested']), applied: 0, total });
        logger.warn('[Migrations] A restore of the backup taken before an update was requested; upgrade maintenance ' +
            'runs it before Classifarr starts normally. ' + notApplied + ' pending migration(s) were not applied.',
        { dumpId: request.workKey, heldBefore: request.heldBefore ?? null, status: request.status });
        if (this.returnHeldOutcome) return outcome;
        throw Object.assign(new Error('restore_requested'), { outcome });
    }

    /**
     * A gated file runs only when the contract gate admits it, right before its own
     * transaction. A failed attempt rolled back, so it is a hold, not a failure:
     * SQLSTATE CF001 from the file's precondition block holds with
     * `contract_precondition_failed` and re-opens the reconcile work; anything else
     * (time limits, lock waits, lost connection, SQL errors) holds with
     * `contract_attempt_failed`. The failure is saved for the page and the migration
     * diagnostic. If the gate itself cannot be evaluated the runner fails as for any file.
     */
    async applyGatedMigration(filename, gates, onEvent) {
        let admission;
        try {
            admission = await this.db.withTransaction(client => this.contractGate.admit(client, { filename, gates }));
        } catch (error) {
            onEvent('migration_failed', { migration: filename, error });
            logger.error('[Migrations] Could not check whether ' + filename + ' may be applied; see migration diagnostics');
            throw new Error('Migration failed: ' + filename, { cause: error });
        }
        if (!admission.proceed) return { held: true, reasons: admission.reasons };
        logger.info('[Migrations] Applying gated update ' + filename + ' (attempt ' + admission.attempts + ')');
        try {
            await this.applyMigration(filename, onEvent, { gate: { revision: admission.revision } });
            return { held: false };
        } catch (error) {
            if (error instanceof ContractGateChangedError) {
                logger.warn('[Migrations] ' + filename + ' changed underneath its attempt and was not applied', { reason: error.reasonId });
                return { held: true, reasons: [error.reasonId] };
            }
            const failure = classifyContractFailure(error);
            // The saved diagnostic names the hold reason with the database error as its cause.
            onEvent('migration_failed', { migration: filename, error: new Error(failure.reasonId, { cause: error }) });
            logger.error('[Migrations] ' + filename + ' did not complete and was rolled back; the database is unchanged. ' +
                'See migration diagnostics.', { migration: filename, failure: failure.failure, sqlstate: failure.sqlstate,
                referenceId: failure.referenceId ?? null, count: failure.count ?? null });
            try {
                await this.db.withTransaction(client => this.contractGate.recordFailure(client, { filename, gates,
                    revision: admission.revision, failure }));
            } catch {
                // A terminated session cannot save it; the record stays running and counts as interrupted.
                logger.warn('[Migrations] The failed attempt of ' + filename + ' could not be saved; it counts as interrupted');
            }
            return { held: true, reasons: [failure.reasonId] };
        }
    }

    async run() {
        if (this.diagnostics) return this.diagnostics.run(onEvent => this.runSteps(onEvent));
        return this.runSteps(this.onEvent);
    }

    async runSteps(onEvent) {
        try {
            logger.info('[Migrations] Checking for pending database migrations...');

            onEvent('ledger_probe');
            const { rows } = await this.db.query(`
                SELECT EXISTS (
                    SELECT FROM information_schema.tables 
                    WHERE table_name = 'schema_migrations'
                ) as exists
            `);

            // Read once per run, and only when a program migration would otherwise be applied.
            let serverVersion = null;
            const readServerVersion = async () => (serverVersion ??= await this.readServerVersion(this.db));

            let usedSnapshot = false;
            if (!rows[0].exists) {
                // The snapshot marks every packaged file applied, program files included.
                const packaged = this.getMigrationFiles();
                if (packaged.some(filename => isUuidProgramMigration(filename))) {
                    const version = await readServerVersion();
                    if (!version.supported) {
                        return this.holdForServerVersion({ heldBefore: 'current.sql', version, applied: 0, total: 0, notApplied: packaged.length });
                    }
                }
                try {
                    usedSnapshot = await this.initializeFreshInstall(onEvent);
                } catch (error) {
                    onEvent('snapshot_failed', { migration: 'current.sql', error });
                    logger.error('[Migrations] Fresh install snapshot threw unexpectedly; see migration diagnostics');
                    usedSnapshot = false;
                }
            }

            onEvent('ledger_ensure');
            await this.ensureMigrationsTable();

            onEvent('migration_discovery');
            const applied = await this.getAppliedMigrations();
            const allFiles = this.getMigrationFiles();
            this.assertLedgerKnown(applied, allFiles);
            const pending = allFiles.filter(f => !applied.includes(f));
            const restoreRequest = await this.readRestoreRequest(this.db);
            if (restoreRequest) {
                return this.holdForRestoreRequest({ request: restoreRequest, total: applied.length, notApplied: pending.length });
            }

            if (pending.length === 0) {
                logger.info('[Migrations] Database is up to date (' + applied.length + ' migrations applied)');
                return { applied: 0, total: applied.length, method: usedSnapshot ? 'snapshot' : 'migrations' };
            }

            logger.info('[Migrations] Found ' + pending.length + ' pending migration(s)');

            let successCount = 0;
            for (const filename of pending) {
                if (isUuidProgramMigration(filename)) {
                    const version = await readServerVersion();
                    if (!version.supported) {
                        return this.holdForServerVersion({ heldBefore: filename, version, applied: successCount,
                            total: applied.length + successCount, notApplied: pending.length - successCount });
                    }
                }
                const gates = this.readGates(filename);
                if (gates) {
                    const gated = await this.applyGatedMigration(filename, gates, onEvent);
                    if (gated.held) {
                        return this.holdForContractGate({ heldBefore: filename, reasons: gated.reasons, applied: successCount,
                            total: applied.length + successCount, notApplied: pending.length - successCount });
                    }
                    successCount++;
                    continue;
                }
                try {
                    logger.info('[Migrations] Applying: ' + filename);
                    await this.applyMigration(filename, onEvent);
                    successCount++;
                } catch (error) {
                    onEvent('migration_failed', { migration: filename, error });
                    logger.error('[Migrations] Failed to apply ' + filename + '; see migration diagnostics');
                    throw new Error('Migration failed: ' + filename, { cause: error });
                }
            }

            logger.info('[Migrations] Successfully applied ' + successCount + ' migration(s)');
            return { applied: successCount, total: applied.length + successCount, method: usedSnapshot ? 'snapshot+migrations' : 'migrations' };
        } catch (error) {
            logger.error('[Migrations] Migration runner failed; see migration diagnostics');
            throw error;
        }
    }
}

export function createMigrationRunner(options) {
    return new MigrationRunner(options);
}

// The bare in-process start serves a held outcome through upgrade maintenance mode.
const migrationRunner = createMigrationRunner({ diagnostics: createMigrationDiagnostics(), returnHeldOutcome: true });

export { migrationRunner };
