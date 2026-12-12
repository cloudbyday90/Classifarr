/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 * Licensed under GPL-3.0 - See LICENSE file for details.
 */

import fs from 'node:fs';
import path from 'node:path';
import { jest } from '@jest/globals';
import { describeServerVersion } from '../services/databaseServerVersion.mjs';
import {
    compareMigrations,
    createMigrationRunner,
    getMigrationSortKey
} from '../config/migrations.mjs';
import {
    MIGRATION_REHEARSAL_BUDGET_MS,
    MIGRATION_TIME_BUDGET,
    migrationSessionLimitsSql,
    resolveMigrationTimeBudget
} from '../config/migrationTimeBudget.mjs';

const __dirname = import.meta.dirname;

const LICENCE = '-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0';
const LEGACY_FILE = '20261122_200000_widen_reclassification_history_links.sql';
const PROGRAM_FILE = '20990101_000000_program_fixture.sql';
const PROGRAM_SQL = `${LICENCE}\n-- classifarr-migration: class=expand domain=pilot_logs\nSELECT 'program';\n`;

/** Records every statement, and which ran inside a migration transaction. */
function createRecordingRunner({ files, ledger = [], contents = {}, clock = [], ledgerExists = true, serverVersionNum = 180007, ...options } = {}) {
    const statements = [];
    let transactions = 0;
    const query = async (sql) => {
        statements.push({ sql, inTransaction: transactions > 0 });
        if (sql.includes('SELECT EXISTS')) return { rows: [{ exists: ledgerExists }] };
        if (sql.startsWith('SELECT filename')) return { rows: ledger.map(filename => ({ filename })) };
        if (sql.includes('server_version_num')) return { rows: [{ version_num: serverVersionNum }] };
        return { rows: [] };
    };
    const dbClient = {
        query,
        withTransaction: async (callback) => {
            transactions++;
            try { return await callback({ query }); } finally { transactions--; }
        },
    };
    const events = [];
    const ticks = [...clock];
    const runner = createMigrationRunner({
        dbClient,
        fileSystem: {
            existsSync: () => true,
            readdirSync: () => files,
            readFileSync: (file) => contents[path.basename(file)] ?? `${LICENCE}\nSELECT 'legacy';\n`,
        },
        onEvent: (step, details = {}) => events.push({ step, ...details }),
        monotonicNow: () => (ticks.length ? ticks.shift() : 0),
        ...options,
    });
    return { runner, statements, events };
}

describe('Migration Path Resolution', () => {
    test('should resolve migrations directory to absolute path', () => {
        const migrationRunner = createMigrationRunner();

        expect(path.isAbsolute(migrationRunner.migrationsDir)).toBe(true);

        const expectedPath = path.resolve(__dirname, '../../../database/migrations');
        expect(migrationRunner.migrationsDir).toBe(expectedPath);
    });

    test('should support MIGRATIONS_DIR environment variable override', () => {
        const customPath = '/custom/migrations/path';
        const migrationRunner = createMigrationRunner({
            env: { ...process.env, MIGRATIONS_DIR: customPath }
        });

        expect(migrationRunner.migrationsDir).toBe(customPath);
    });

    test('should support SCHEMA_FILE environment variable override', () => {
        const customSchemaPath = '/custom/schema/current.sql';
        const migrationRunner = createMigrationRunner({
            env: { ...process.env, SCHEMA_FILE: customSchemaPath }
        });

        expect(migrationRunner.schemaFile).toBe(customSchemaPath);
    });

    test('uses an injected database connection for isolated upgrade rehearsals', async () => {
        const queries = [];
        const dbClient = { query: async sql => {
            queries.push(sql);
            return { rows: [{ filename: 'fixture.sql' }] };
        } };
        const migrationRunner = createMigrationRunner({ dbClient });

        expect(await migrationRunner.getAppliedMigrations()).toEqual(['fixture.sql']);
        expect(queries).toEqual(['SELECT filename FROM schema_migrations ORDER BY filename']);
    });

    test('init.sql should use script-relative migration includes', () => {
        const initSqlPath = path.resolve(__dirname, '../../../database/init.sql');
        const initSql = fs.readFileSync(initSqlPath, 'utf8');

        expect(initSql).toContain('\\ir migrations/001_add_arr_settings.sql');
        expect(initSql).not.toContain('/app/database/migrations/');
    });
});

describe('Migration runner rules', () => {
    test('the time budget is 5 s for locks and 90 s per statement and per file, with a 30 s rehearsal budget', () => {
        expect(MIGRATION_TIME_BUDGET).toEqual({ lock_timeout: 5000, statement_timeout: 90000, transaction_timeout: 90000 });
        expect(Object.isFrozen(MIGRATION_TIME_BUDGET)).toBe(true);
        expect(MIGRATION_REHEARSAL_BUDGET_MS).toBe(30000);
        expect(migrationSessionLimitsSql()).toBe(
            "SET LOCAL lock_timeout = '5000ms'; SET LOCAL statement_timeout = '90000ms'; SET LOCAL transaction_timeout = '90000ms'"
        );
    });

    test('a budget may be lowered but never raised, disabled or extended', () => {
        expect(resolveMigrationTimeBudget({ transaction_timeout: 1000 })).toEqual({ ...MIGRATION_TIME_BUDGET, transaction_timeout: 1000 });
        expect(() => resolveMigrationTimeBudget({ transaction_timeout: 90001 })).toThrow('migration_time_budget_out_of_range');
        expect(() => resolveMigrationTimeBudget({ lock_timeout: 0 })).toThrow('migration_time_budget_out_of_range');
        expect(() => resolveMigrationTimeBudget({ statement_timeout: 1.5 })).toThrow('migration_time_budget_out_of_range');
        expect(() => resolveMigrationTimeBudget({ idle_in_transaction_session_timeout: 1000 })).toThrow('migration_time_budget_setting_unknown');
        expect(() => createMigrationRunner({ timeBudget: { transaction_timeout: 120000 } })).toThrow('migration_time_budget_out_of_range');
    });

    test('the older-image guard refuses an unknown ledger row before computing or applying anything', async () => {
        const { runner, statements, events } = createRecordingRunner({
            files: [LEGACY_FILE, PROGRAM_FILE],
            ledger: [LEGACY_FILE, '20990101_000009_from_another_branch.sql'],
            contents: { [PROGRAM_FILE]: PROGRAM_SQL },
        });
        await expect(runner.run()).rejects.toThrow('schema_version_not_supported');
        expect(statements.some(statement => statement.inTransaction)).toBe(false);
        expect(events.map(event => event.step)).toEqual(['ledger_probe', 'ledger_ensure', 'migration_discovery']);
    });

    test('a ledger with no packaged migration files refuses with the missing-files reason', async () => {
        const { runner } = createRecordingRunner({ files: [], ledger: [LEGACY_FILE] });
        await expect(runner.run()).rejects.toThrow('schema_migration_files_unavailable');
    });

    test('session limits are issued only inside in-regime file transactions, before the file SQL', async () => {
        const { runner, statements } = createRecordingRunner({
            files: [LEGACY_FILE, PROGRAM_FILE],
            contents: { [PROGRAM_FILE]: PROGRAM_SQL },
        });
        await expect(runner.run()).resolves.toMatchObject({ applied: 2 });
        const inTransaction = statements.filter(statement => statement.inTransaction).map(statement => statement.sql);
        expect(inTransaction).toEqual([
            `${LICENCE}\nSELECT 'legacy';\n`,
            'INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT (filename) DO NOTHING',
            migrationSessionLimitsSql(),
            PROGRAM_SQL,
            'INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT (filename) DO NOTHING',
        ]);
        expect(statements.filter(statement => statement.sql.includes('SET LOCAL') && !statement.inTransaction)).toEqual([]);
    });

    test('a lowered runner budget is what the file transaction receives', async () => {
        const { runner, statements } = createRecordingRunner({
            files: [PROGRAM_FILE], contents: { [PROGRAM_FILE]: PROGRAM_SQL }, timeBudget: { transaction_timeout: 1000 },
        });
        await runner.run();
        expect(statements.map(statement => statement.sql)).toContain(
            "SET LOCAL lock_timeout = '5000ms'; SET LOCAL statement_timeout = '90000ms'; SET LOCAL transaction_timeout = '1000ms'"
        );
    });

    test('migration_committed reports durationMs, the over-budget flag and the class', async () => {
        const { runner, events } = createRecordingRunner({
            files: [LEGACY_FILE, PROGRAM_FILE],
            contents: { [PROGRAM_FILE]: PROGRAM_SQL },
            clock: [1000, 1250.4, 5000, 5000 + MIGRATION_REHEARSAL_BUDGET_MS + 1],
        });
        await runner.run();
        const committed = events.filter(event => event.step === 'migration_committed');
        expect(committed).toEqual([
            expect.objectContaining({ migration: LEGACY_FILE, durationMs: 250, overBudget: false, migrationClass: null }),
            expect.objectContaining({ migration: PROGRAM_FILE, durationMs: MIGRATION_REHEARSAL_BUDGET_MS + 1, overBudget: true, migrationClass: 'expand' }),
        ]);
        expect(committed.every(event => /^[a-f0-9]{64}$/.test(event.contentHash))).toBe(true);
        expect(events.filter(event => event.step === 'migration_execute').every(event => event.durationMs === undefined)).toBe(true);
    });

    test('an in-regime file without a valid class header fails before its transaction opens', async () => {
        const { runner, statements, events } = createRecordingRunner({
            files: [PROGRAM_FILE], contents: { [PROGRAM_FILE]: `${LICENCE}\nSELECT 'no header';\n` },
        });
        await expect(runner.run()).rejects.toMatchObject({
            message: `Migration failed: ${PROGRAM_FILE}`, cause: { message: 'migration_class_header_invalid' },
        });
        expect(statements.some(statement => statement.inTransaction)).toBe(false);
        expect(events.map(event => event.step)).toContain('migration_failed');
        expect(events.map(event => event.step)).not.toContain('migration_execute');
    });

    test('a legacy file needs no header and runs exactly as before', async () => {
        const { runner, statements } = createRecordingRunner({ files: [LEGACY_FILE] });
        await expect(runner.run()).resolves.toMatchObject({ applied: 1 });
        expect(statements.some(statement => statement.sql.includes('SET LOCAL'))).toBe(false);
    });
});

describe('PostgreSQL admission for program migrations', () => {
    const SECOND_PROGRAM_FILE = '20990101_000001_program_fixture_two.sql';
    const UNSUPPORTED = { versionNum: 170004, major: 17, minimumMajor: 18, supported: false };
    const versionQueries = statements => statements.filter(statement => statement.sql.includes('server_version_num'));
    const executed = statements => statements.filter(statement => statement.inTransaction).map(statement => statement.sql);
    const twoProgramFiles = {
        files: [LEGACY_FILE, PROGRAM_FILE, SECOND_PROGRAM_FILE],
        contents: { [PROGRAM_FILE]: PROGRAM_SQL, [SECOND_PROGRAM_FILE]: PROGRAM_SQL },
    };

    test('below 18, pending legacy files still apply and nothing from the first program file on is applied', async () => {
        const { runner, statements, events } = createRecordingRunner({ ...twoProgramFiles, serverVersionNum: 170004 });
        const error = await runner.run().catch(failure => failure);
        expect(error).toBeInstanceOf(Error);
        expect(error.message).toBe('postgres_version_unsupported');
        expect(error.outcome).toEqual({
            status: 'held', heldBefore: PROGRAM_FILE, reasons: ['postgres_version_unsupported'], applied: 1, total: 1, postgres: UNSUPPORTED,
        });
        expect(Object.isFrozen(error.outcome) && Object.isFrozen(error.outcome.reasons)).toBe(true);
        expect(executed(statements)).toEqual([
            `${LICENCE}\nSELECT 'legacy';\n`,
            'INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT (filename) DO NOTHING',
        ]);
        // Read once, outside any transaction, and nothing else is written by the check.
        expect(versionQueries(statements)).toEqual([{ sql: "SELECT current_setting('server_version_num')::int AS version_num", inTransaction: false }]);
        expect(events.filter(event => event.step === 'migration_committed').map(event => event.migration)).toEqual([LEGACY_FILE]);
        expect(events.map(event => event.step)).not.toContain('migration_failed');
    });

    test('a caller that opts in receives the held outcome instead of an error', async () => {
        const { runner, statements } = createRecordingRunner({ ...twoProgramFiles, ledger: [LEGACY_FILE], serverVersionNum: 170004, returnHeldOutcome: true });
        await expect(runner.run()).resolves.toEqual({
            status: 'held', heldBefore: PROGRAM_FILE, reasons: ['postgres_version_unsupported'], applied: 0, total: 1, postgres: UNSUPPORTED,
        });
        expect(executed(statements)).toEqual([]);
    });

    test('at 18 the program files apply normally after one version read', async () => {
        const { runner, statements } = createRecordingRunner({ ...twoProgramFiles, serverVersionNum: 180000 });
        await expect(runner.run()).resolves.toEqual({ applied: 3, total: 3, method: 'migrations' });
        expect(versionQueries(statements)).toHaveLength(1);
        expect(executed(statements).filter(sql => sql === PROGRAM_SQL)).toHaveLength(2);
    });

    test('newer majors have no upper bound', async () => {
        const { runner } = createRecordingRunner({ ...twoProgramFiles, serverVersionNum: 230001 });
        await expect(runner.run()).resolves.toMatchObject({ applied: 3 });
    });

    test('without a pending program file the version is never read, even below 18', async () => {
        const readServerVersion = jest.fn();
        const { runner, statements } = createRecordingRunner({
            files: [LEGACY_FILE, PROGRAM_FILE], ledger: [PROGRAM_FILE], serverVersionNum: 170004, readServerVersion,
        });
        await expect(runner.run()).resolves.toMatchObject({ applied: 1 });
        expect(readServerVersion).not.toHaveBeenCalled();
        expect(versionQueries(statements)).toEqual([]);
    });

    test('an injected reader replaces the query', async () => {
        const readServerVersion = jest.fn(async () => describeServerVersion(160010));
        const { runner, statements } = createRecordingRunner({ ...twoProgramFiles, readServerVersion, returnHeldOutcome: true });
        await expect(runner.run()).resolves.toMatchObject({ status: 'held', postgres: { major: 16, supported: false } });
        expect(readServerVersion).toHaveBeenCalledTimes(1);
        expect(versionQueries(statements)).toEqual([]);
    });

    test('an unreadable version fails closed before the first program file', async () => {
        const { runner, statements } = createRecordingRunner({ ...twoProgramFiles, serverVersionNum: null });
        await expect(runner.run()).rejects.toThrow('postgres_version_unreadable');
        expect(executed(statements)).not.toContain(PROGRAM_SQL);
    });

    test('a fresh install below 18 holds before the schema snapshot and writes nothing', async () => {
        const { runner, statements, events } = createRecordingRunner({ ...twoProgramFiles, ledgerExists: false, serverVersionNum: 170004, returnHeldOutcome: true });
        await expect(runner.run()).resolves.toEqual({
            status: 'held', heldBefore: 'current.sql', reasons: ['postgres_version_unsupported'], applied: 0, total: 0, postgres: UNSUPPORTED,
        });
        expect(statements.map(statement => statement.sql).filter(sql => !sql.includes('SELECT'))).toEqual([]);
        expect(events.map(event => event.step)).toEqual(['ledger_probe']);
    });

    test('a fresh install without a packaged program file never reads the version', async () => {
        const readServerVersion = jest.fn();
        const { runner } = createRecordingRunner({ files: [LEGACY_FILE], ledgerExists: false, readServerVersion });
        await runner.run();
        expect(readServerVersion).not.toHaveBeenCalled();
    });
});

describe('the contract gate in the runner', () => {
    const CONTRACT_FILE = '20990101_000200_pilot_contract.sql';
    const AFTER_FILE = '20990101_000300_pilot_after.sql';
    const CONTRACT_SQL = `${LICENCE}\n-- classifarr-migration: class=contract domain=pilot\nSELECT 'contract';\n`;
    const AFTER_SQL = `${LICENCE}\n-- classifarr-migration: class=additive\nSELECT 'after';\n`;
    const files = {
        files: [LEGACY_FILE, PROGRAM_FILE, CONTRACT_FILE, AFTER_FILE],
        contents: { [PROGRAM_FILE]: PROGRAM_SQL, [CONTRACT_FILE]: CONTRACT_SQL, [AFTER_FILE]: AFTER_SQL },
    };
    const executed = statements => statements.filter(statement => statement.inTransaction).map(statement => statement.sql);

    function stubGate({ admit = { proceed: true, revision: 7, attempts: 1 }, lockForApply = async () => {},
        recordFailure = async () => ({ reopened: 0 }) } = {}) {
        return {
            admit: jest.fn(async () => (admit instanceof Error ? Promise.reject(admit) : admit)),
            lockForApply: jest.fn(lockForApply),
            markApplied: jest.fn(async () => {}),
            recordFailure: jest.fn(recordFailure),
        };
    }

    /** A recording runner whose contract file fails with `error` when its SQL runs. */
    function failingRunner(error, gate, options = {}) {
        const run = createRecordingRunner({ ...files, contractGate: gate, ...options });
        const query = run.runner.db.withTransaction;
        run.runner.db.withTransaction = callback => query(client => callback({
            query: async (sql, params) => {
                if (sql === CONTRACT_SQL) throw error;
                return client.query(sql, params);
            },
        }));
        return run;
    }

    test('a held gate stops the runner before the gated file: nothing at or after it is applied', async () => {
        const gate = stubGate({ admit: { proceed: false, reasons: ['reconcile_incomplete', 'dump_required'] } });
        const { runner, statements, events } = createRecordingRunner({ ...files, contractGate: gate, returnHeldOutcome: true });
        await expect(runner.run()).resolves.toEqual({ status: 'held', heldBefore: CONTRACT_FILE,
            reasons: ['reconcile_incomplete', 'dump_required'], applied: 2, total: 2 });
        expect(gate.admit).toHaveBeenCalledWith(expect.anything(), { filename: CONTRACT_FILE,
            gates: expect.objectContaining({ requires: ['reconcile:pilot', 'dump'], reconcileDomains: ['pilot'], dump: true }) });
        expect(executed(statements)).not.toContain(CONTRACT_SQL);
        expect(executed(statements)).not.toContain(AFTER_SQL);
        expect(events.map(event => event.step)).not.toContain('migration_failed');
    });

    test('a caller that did not opt in receives the hold as an error with the outcome attached', async () => {
        const gate = stubGate({ admit: { proceed: false, reasons: ['dump_stale'] } });
        const { runner } = createRecordingRunner({ ...files, contractGate: gate });
        await expect(runner.run()).rejects.toMatchObject({ message: 'dump_stale',
            outcome: { status: 'held', heldBefore: CONTRACT_FILE, reasons: ['dump_stale'] } });
    });

    test('an admitted file runs with its record locked and completes it in the same transaction, then continues', async () => {
        const gate = stubGate();
        const { runner, statements } = createRecordingRunner({ ...files, contractGate: gate });
        await expect(runner.run()).resolves.toMatchObject({ applied: 4 });
        expect(gate.lockForApply).toHaveBeenCalledWith(expect.anything(), { filename: CONTRACT_FILE, revision: 7 });
        expect(gate.markApplied).toHaveBeenCalledWith(expect.anything(), { filename: CONTRACT_FILE, revision: 7 });
        expect(executed(statements)).toEqual(expect.arrayContaining([CONTRACT_SQL, AFTER_SQL]));
        expect(gate.admit).toHaveBeenCalledTimes(1);
    });

    test('SQLSTATE CF001 from the precondition block holds with contract_precondition_failed and saves the failure', async () => {
        const error = Object.assign(new Error('contract_precondition_failed reference=pilot_parent.id check=uid_missing count=3'),
            { code: 'CF001' });
        const gate = stubGate();
        const { runner, statements, events } = failingRunner(error, gate, { returnHeldOutcome: true });
        await expect(runner.run()).resolves.toEqual({ status: 'held', heldBefore: CONTRACT_FILE,
            reasons: ['contract_precondition_failed'], applied: 2, total: 2 });
        expect(gate.recordFailure).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ filename: CONTRACT_FILE, revision: 7,
            failure: { reasonId: 'contract_precondition_failed', failure: 'precondition', sqlstate: 'CF001',
                referenceId: 'pilot_parent.id', check: 'uid_missing', count: 3 } }));
        expect(gate.markApplied).not.toHaveBeenCalled();
        const failed = events.find(event => event.step === 'migration_failed');
        expect(failed).toMatchObject({ migration: CONTRACT_FILE, error: { message: 'contract_precondition_failed', cause: { code: 'CF001' } } });
        expect(executed(statements)).not.toContain(AFTER_SQL);
    });

    test.each([
        ['57014', 'timeout'], ['55P03', 'lock_timeout'], ['42P01', 'sql_error'],
    ])('any other failure (SQLSTATE %s) holds with contract_attempt_failed instead of failing the run', async (code, failure) => {
        const gate = stubGate();
        const { runner, events } = failingRunner(Object.assign(new Error('x'), { code }), gate, { returnHeldOutcome: true });
        await expect(runner.run()).resolves.toMatchObject({ status: 'held', reasons: ['contract_attempt_failed'] });
        expect(gate.recordFailure.mock.calls[0][1].failure).toEqual({ reasonId: 'contract_attempt_failed', failure, sqlstate: code });
        expect(events.find(event => event.step === 'migration_failed').error.message).toBe('contract_attempt_failed');
    });

    test('a failure that cannot be saved still holds; the record stays running and counts as interrupted', async () => {
        const gate = stubGate({ recordFailure: async () => { throw new Error('Connection terminated'); } });
        const { runner } = failingRunner(Object.assign(new Error('x'), { code: '25P04' }), gate, { returnHeldOutcome: true });
        await expect(runner.run()).resolves.toMatchObject({ status: 'held', reasons: ['contract_attempt_failed'] });
    });

    test('an administrator Cancel that wins the race holds with operator_confirmation_required and saves no failure', async () => {
        const { ContractGateChangedError } = await import('../services/contractGate.mjs');
        const gate = stubGate({ lockForApply: async () => { throw new ContractGateChangedError('operator_confirmation_required'); } });
        const { runner, statements } = createRecordingRunner({ ...files, contractGate: gate, returnHeldOutcome: true });
        await expect(runner.run()).resolves.toMatchObject({ status: 'held', reasons: ['operator_confirmation_required'] });
        expect(gate.recordFailure).not.toHaveBeenCalled();
        expect(executed(statements)).not.toContain(CONTRACT_SQL);
    });

    test('a gate that cannot be evaluated fails the run like any file', async () => {
        const gate = stubGate({ admit: new Error('contract_gate_work_table_missing') });
        const { runner, events } = createRecordingRunner({ ...files, contractGate: gate, returnHeldOutcome: true });
        await expect(runner.run()).rejects.toMatchObject({ message: `Migration failed: ${CONTRACT_FILE}`,
            cause: { message: 'contract_gate_work_table_missing' } });
        expect(events.map(event => event.step)).toContain('migration_failed');
    });

    test('a failing ungated file still fails the run', async () => {
        const gate = stubGate();
        const { runner } = createRecordingRunner({ files: [PROGRAM_FILE], contents: { [PROGRAM_FILE]: PROGRAM_SQL }, contractGate: gate,
            returnHeldOutcome: true });
        const query = runner.db.withTransaction;
        runner.db.withTransaction = callback => query(() => callback({ query: async sql => {
            if (sql === PROGRAM_SQL) throw Object.assign(new Error('x'), { code: '57014' });
            return { rows: [] };
        } }));
        await expect(runner.run()).rejects.toThrow(`Migration failed: ${PROGRAM_FILE}`);
        expect(gate.admit).not.toHaveBeenCalled();
    });

    test('applying a gated file directly, without the gate, is refused before its transaction opens', async () => {
        const gate = stubGate();
        const { runner, statements } = createRecordingRunner({ ...files, contractGate: gate });
        await expect(runner.applyMigration(CONTRACT_FILE)).rejects.toThrow('contract_gate_required');
        expect(statements.some(statement => statement.inTransaction)).toBe(false);
    });

    test('the packaged migration set never reaches the gate', async () => {
        const directory = path.resolve(__dirname, '../../../database/migrations');
        const packaged = fs.readdirSync(directory).filter(name => name.endsWith('.sql'));
        const contents = Object.fromEntries(packaged.map(name => [name, fs.readFileSync(path.join(directory, name), 'utf8')]));
        const gate = stubGate({ admit: new Error('the gate must not be called') });
        const { runner } = createRecordingRunner({ files: packaged, contents, contractGate: gate });
        await expect(runner.run()).resolves.toMatchObject({ applied: packaged.length });
        expect(gate.admit).not.toHaveBeenCalled();
    });
});

describe('Migration Sorting', () => {
    test('getMigrationSortKey should handle numeric migrations', () => {
        expect(getMigrationSortKey('001_initial.sql')).toBe('00000000_000000_0000000001');
        expect(getMigrationSortKey('076_latest.sql')).toBe('00000000_000000_0000000076');
    });

    test('getMigrationSortKey should handle timestamp migrations', () => {
        expect(getMigrationSortKey('20260201_150000_feature.sql')).toBe('20260201_150000');
        expect(getMigrationSortKey('20260201_160000_another.sql')).toBe('20260201_160000');
    });

    test('compareMigrations should sort numeric before timestamp', () => {
        const files = [
            '20260201_150000_feature.sql',
            '001_initial.sql',
            '076_latest.sql',
            '20260201_140000_another.sql'
        ];

        const sorted = files.sort(compareMigrations);

        expect(sorted[0]).toBe('001_initial.sql');
        expect(sorted[1]).toBe('076_latest.sql');
        expect(sorted[2]).toBe('20260201_140000_another.sql');
        expect(sorted[3]).toBe('20260201_150000_feature.sql');
    });
});

describe('AI model identifier migrations', () => {
    test('widen migration covers provider, embedding, usage, and Ollama model columns', () => {
        const migrationPath = path.resolve(
            __dirname,
            '../../../database/migrations/20260425_120000_widen_ai_model_identifiers.sql'
        );
        const migrationSql = fs.readFileSync(migrationPath, 'utf8');

        [
            "('ai_provider_config', 'model')",
            "('ai_provider_config', 'ollama_model')",
            "('ai_provider_config', 'embedding_model')",
            "('ai_provider_config', 'embedding_ollama_model')",
            "('ai_provider_config', 'embedding_cloud_model')",
            "('ai_provider_config', 'image_embedding_local_model')",
            "('ai_provider_config', 'image_embedding_cloud_model')",
            "('ai_usage_log', 'model')",
            "('classification_embeddings', 'model')",
            "('ollama_config', 'model')"
        ].forEach(columnPair => {
            expect(migrationSql).toContain(columnPair);
        });
        expect(migrationSql).toContain('ALTER COLUMN %I TYPE TEXT');
    });
});

describe('Image embedding default migrations', () => {
    test('corrective migration makes image embeddings opt-in on sidecar defaults', () => {
        const migrationPath = path.resolve(
            __dirname,
            '../../../database/migrations/20260425_121000_fix_image_embedding_defaults.sql'
        );
        const migrationSql = fs.readFileSync(migrationPath, 'utf8');

        expect(migrationSql).toContain("ALTER COLUMN image_embedding_provider_mode SET DEFAULT 'disabled'");
        expect(migrationSql).toContain('ALTER COLUMN image_embedding_local_port SET DEFAULT 8000');
        expect(migrationSql).toContain("image_embedding_provider_mode = 'same'");
        expect(migrationSql).toContain('image_embedding_local_port = 11434');
        expect(migrationSql).toContain("COALESCE(image_embedding_provider_mode, 'disabled') = 'disabled'");
    });
});

describe('Schema snapshot freshness', () => {
    const migrationsDir = path.resolve(__dirname, '../../../database/migrations');
    const schemaPath = path.resolve(__dirname, '../../../database/schema/current.sql');

    function readSchemaSnapshot() {
        return fs.readFileSync(schemaPath, 'utf8');
    }

    function getCreateTableBlock(schemaSql, tableName) {
        const escapedTable = tableName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const match = schemaSql.match(new RegExp(`CREATE TABLE public\\.${escapedTable} \\([\\s\\S]*?\\n\\);`));
        return match?.[0] || '';
    }

    test('current.sql marks every migration as applied', () => {
        const schemaSql = readSchemaSnapshot();
        const migrationFiles = fs.readdirSync(migrationsDir)
            .filter(filename => filename.endsWith('.sql'));

        migrationFiles.forEach(filename => {
            expect(schemaSql).toContain(`'${filename}'`);
        });
    });

    test('current.sql reflects current AI model identifier and image defaults', () => {
        const schemaSql = readSchemaSnapshot();
        const aiProviderConfig = getCreateTableBlock(schemaSql, 'ai_provider_config');
        const aiUsageLog = getCreateTableBlock(schemaSql, 'ai_usage_log');
        const classificationEmbeddings = getCreateTableBlock(schemaSql, 'classification_embeddings');
        const ollamaConfig = getCreateTableBlock(schemaSql, 'ollama_config');

        [
            'model text',
            'ollama_model text',
            'embedding_model text',
            'embedding_ollama_model text',
            'embedding_cloud_model text',
            'image_embedding_local_model text',
            'image_embedding_cloud_model text',
            "image_embedding_provider_mode character varying(30) DEFAULT 'disabled'::character varying",
            'image_embedding_local_port integer DEFAULT 8000'
        ].forEach(expectedColumn => {
            expect(aiProviderConfig).toContain(expectedColumn);
        });

        expect(aiUsageLog).toContain('model text');
        expect(classificationEmbeddings).toContain('model text NOT NULL');
        expect(ollamaConfig).toContain("model text DEFAULT 'qwen3:14b'::character varying NOT NULL");
    });

    test('current.sql includes clarification seed reconciliation for fresh installs', () => {
        const schemaSql = readSchemaSnapshot();

        expect(schemaSql).toContain('-- === Seed: 20260517_235500_reconcile_clarification_seed_data.sql ===');
        expect(schemaSql).toContain("INSERT INTO confidence_thresholds (");
        expect(schemaSql).toContain("'clarify',");
        expect(schemaSql).toContain("INSERT INTO clarification_questions (");
        expect(schemaSql).toContain("What language is this content primarily in?");
    });

    test('current.sql includes bootstrap-sensitive singleton and settings seed reconciliation for fresh installs', () => {
        const schemaSql = readSchemaSnapshot();

        expect(schemaSql).toContain('-- === Seed: 20260518_011500_reconcile_bootstrap_sensitive_seed_data.sql ===');
        expect(schemaSql).toContain('INSERT INTO ai_provider_config (');
        expect(schemaSql).toContain("('weight_source_library', '100', 'Source library signal weight', '100')");
        expect(schemaSql).toContain("('classifarr_media_path', NULL)");
        expect(schemaSql).toContain("('pattern_sync_frequency', 'daily')");
        expect(schemaSql).toContain('INSERT INTO embedding_provider_availability (id)');
    });

    test('current.sql includes lower-priority confidence and retention seed reconciliation for fresh installs', () => {
        const schemaSql = readSchemaSnapshot();

        expect(schemaSql).toContain('-- === Seed: 20260518_013000_reconcile_low_priority_seed_data.sql ===');
        expect(schemaSql).toContain("VALUES ('rag_log_retention_days', '30')");
        expect(schemaSql).toContain("('policy_auto_classify_threshold', '85', 'Confidence % for auto-classification', '85')");
        expect(schemaSql).toContain("('discord_verify_threshold', '60', 'Discord Yes/No verification threshold', '60')");
        expect(schemaSql).toContain("('learning_lookback_days', '30', 'Days of feedback to consider', '30')");
    });

    test('current.sql includes web search provider storage tables and default providers', () => {
        const schemaSql = readSchemaSnapshot();
        const providerCache = getCreateTableBlock(schemaSql, 'web_search_provider_cache');
        const providerConfig = getCreateTableBlock(schemaSql, 'web_search_provider_config');
        const providerHealthEvents = getCreateTableBlock(schemaSql, 'web_search_provider_health_events');
        const providerRouteDecisions = getCreateTableBlock(schemaSql, 'web_search_provider_route_decisions');
        const providerUsage = getCreateTableBlock(schemaSql, 'web_search_provider_usage');
        const providerCalibrationPolicies = getCreateTableBlock(schemaSql, 'web_search_provider_calibration_policies');
        const providerGuardrailEvents = getCreateTableBlock(schemaSql, 'web_search_provider_guardrail_events');

        // Derive the latest migration dynamically so this assertion never needs a
        // manual update when new migration files are added.
        const allMigrationFiles = fs.readdirSync(migrationsDir)
            .filter(filename => filename.endsWith('.sql'))
            .sort(compareMigrations);
        const latestMigrationFilename = allMigrationFiles[allMigrationFiles.length - 1];
        expect(schemaSql).toContain(`-- Latest Migration: ${latestMigrationFilename}`);

        expect(schemaSql).toContain('-- === Seed: 20260614_110500_reconcile_web_search_provider_seed_data.sql ===');
        expect(providerCache).toContain('cache_key character(64) NOT NULL');
        expect(providerCache).toContain('response jsonb NOT NULL');
        expect(providerCache).toContain('expires_at timestamp with time zone NOT NULL');
        expect(providerCache).toContain('metadata jsonb DEFAULT \'{}\'::jsonb NOT NULL');
        expect(providerConfig).toContain('provider_key character varying(40) NOT NULL');
        expect(providerConfig).toContain("config jsonb DEFAULT '{}'::jsonb NOT NULL");
        expect(providerConfig).toContain('cooldown_until timestamp with time zone');
        expect(providerUsage).toContain('provider_key character varying(40) NOT NULL');
        expect(providerUsage).toContain("status character varying(40) NOT NULL");
        expect(providerUsage).toContain('retry_after_seconds integer');
        expect(providerRouteDecisions).toContain('route_id uuid NOT NULL');
        expect(providerRouteDecisions).toContain('candidates jsonb DEFAULT \'[]\'::jsonb NOT NULL');
        expect(providerRouteDecisions).toContain('attempts jsonb DEFAULT \'[]\'::jsonb NOT NULL');
        expect(providerRouteDecisions).toContain('web_search_provider_route_decisions_outcome_check');
        ['success', 'no_provider', 'failed', 'error'].forEach(outcome => {
            expect(providerRouteDecisions).toContain(outcome);
        });
        expect(providerHealthEvents).toContain('provider_key character varying(40) NOT NULL');
        expect(providerHealthEvents).toContain('event_type character varying(40) NOT NULL');
        expect(providerHealthEvents).toContain('health_status character varying(40) NOT NULL');
        expect(providerHealthEvents).toContain('cooldown_until timestamp with time zone');
        expect(providerHealthEvents).toContain('metadata jsonb DEFAULT \'{}\'::jsonb NOT NULL');
        expect(providerHealthEvents).toContain('web_search_provider_health_events_event_type_check');
        ['success', 'error', 'cooldown_started'].forEach(eventType => {
            expect(providerHealthEvents).toContain(eventType);
        });
        expect(providerCalibrationPolicies).toContain('purpose character varying(60) NOT NULL');
        expect(providerCalibrationPolicies).toContain('is_enabled boolean DEFAULT true NOT NULL');
        expect(providerCalibrationPolicies).toContain('lookback_days integer DEFAULT 14 NOT NULL');
        expect(providerCalibrationPolicies).toContain('minimum_samples integer DEFAULT 3');
        expect(providerCalibrationPolicies).toContain('minimum_samples_not_null NOT NULL');
        expect(providerCalibrationPolicies).toContain('maximum_priority_penalty integer DEFAULT 25');
        expect(providerCalibrationPolicies).toContain('maximum_priority_penalty_not_null NOT NULL');
        expect(providerCalibrationPolicies).toContain('outcome_weight integer DEFAULT 15');
        expect(providerCalibrationPolicies).toContain('outcome_weight_not_null NOT NULL');
        expect(providerCalibrationPolicies).toContain('web_search_provider_calibration_policies_purpose_check');
        expect(providerCalibrationPolicies).toContain('web_search_provider_calibration_policies_lookback_days_check');
        expect(providerGuardrailEvents).toContain('purpose character varying(60) DEFAULT \'classification\'::character varying NOT NULL');
        expect(providerGuardrailEvents).toContain('guardrail_code character varying(80) NOT NULL');
        expect(providerGuardrailEvents).toContain('severity character varying(20) NOT NULL');
        expect(providerGuardrailEvents).toContain('metadata jsonb DEFAULT \'{}\'::jsonb NOT NULL');
        expect(providerGuardrailEvents).toContain('web_search_provider_guardrail_events_severity_check');
        ['info', 'warning', 'critical'].forEach(severity => {
            expect(providerGuardrailEvents).toContain(severity);
        });
        expect(schemaSql).toContain("('tavily', 'Tavily', false, 10, '{}'::jsonb)");
        expect(schemaSql).toContain("('brave', 'Brave Search', false, 20, '{}'::jsonb)");
        expect(schemaSql).toContain("('serper', 'Serper.dev', false, 30, '{}'::jsonb)");
        expect(schemaSql).toContain("legacy_source = COALESCE(web_search_provider_config.legacy_source, EXCLUDED.legacy_source)");
        expect(schemaSql).toContain('idx_web_search_provider_cache_expiry');
        expect(schemaSql).toContain('idx_web_search_provider_cache_provider_purpose');
        expect(schemaSql).toContain('idx_web_search_provider_route_decisions_created');
        expect(schemaSql).toContain('idx_web_search_provider_route_decisions_classification');
        expect(schemaSql).toContain('idx_web_search_provider_health_events_provider_time');
        expect(schemaSql).toContain('idx_web_search_provider_health_events_cooldown');
        expect(schemaSql).toContain('idx_web_search_provider_guardrail_events_code_time');
        expect(schemaSql).toContain('idx_web_search_provider_guardrail_events_provider_time');
        expect(schemaSql).toContain('-- === Seed: 20260625_011500_reconcile_web_search_provider_retention_seed_data.sql ===');
        expect(schemaSql).toContain("VALUES ('web_search_provider_usage_retention_days', '62')");
        expect(schemaSql).toContain('-- === Seed: 20260625_030000_add_web_search_provider_route_decision_retention.sql ===');
        expect(schemaSql).toContain("VALUES ('web_search_provider_route_decision_retention_days', '30')");
        expect(schemaSql).toContain('-- === Seed: 20260625_041500_add_web_search_provider_health_retention.sql ===');
        expect(schemaSql).toContain("VALUES ('web_search_provider_health_event_retention_days', '30')");
        expect(schemaSql).toContain('-- === Seed: 20260625_051500_reconcile_web_search_provider_calibration_policy_seed_data.sql ===');
        expect(schemaSql).toContain("VALUES (");
        expect(schemaSql).toContain("'classification',");
        expect(schemaSql).toContain('-- === Seed: 20260625_060000_reconcile_web_search_provider_guardrail_threshold_seed_data.sql ===');
        expect(schemaSql).toContain("VALUES (");
        expect(schemaSql).toContain("'web_search_provider_guardrail_thresholds',");
    });

    test('current.sql includes native policy intent storage tables and indexes', () => {
        const schemaSql = readSchemaSnapshot();
        const migrationPath = path.resolve(
            __dirname,
            '../../../database/migrations/20260701_160000_add_policy_intent_native_storage.sql'
        );
        const integrityMigrationPath = path.resolve(
            __dirname,
            '../../../database/migrations/20260713_150000_enforce_single_active_policy_intent.sql'
        );
        const retentionMigrationPath = path.resolve(
            __dirname,
            '../../../database/migrations/20260714_090000_add_policy_rollback_snapshot_retention_event.sql'
        );
        const reconciliationStateMigrationPath = path.resolve(
            __dirname,
            '../../../database/migrations/20260715_140000_add_native_intent_reconciliation_state.sql'
        );
        const reconciliationLifecycleMigrationPath = path.resolve(
            __dirname,
            '../../../database/migrations/20260715_150000_add_native_intent_reconciliation_lifecycle_guards.sql'
        );
        const reconciliationControlMigrationPath = path.resolve(
            __dirname,
            '../../../database/migrations/20260715_160000_add_native_intent_reconciliation_control.sql'
        );
        const reconciliationRuntimeProvenanceMigrationPath = path.resolve(
            __dirname,
            '../../../database/migrations/20260716_030000_add_native_intent_reconciliation_runtime_provenance.sql'
        );
        const observedEvidenceProvenanceMigrationPath = path.resolve(
            __dirname,
            '../../../database/migrations/20260722_120000_add_policy_observed_evidence_provenance.sql'
        );
        const backupRestoreVerificationMigrationPath = path.resolve(
            __dirname,
            '../../../database/migrations/20260725_190000_add_policy_backup_restore_verifications.sql'
        );
        const authorizedOutcomeReceiptMigrationPath = path.resolve(
            __dirname,
            '../../../database/migrations/20260726_090000_add_policy_authorized_outcome_source_event_receipts.sql'
        );
        const migrationSql = fs.readFileSync(migrationPath, 'utf8');
        const integrityMigrationSql = fs.readFileSync(integrityMigrationPath, 'utf8');
        const retentionMigrationSql = fs.readFileSync(retentionMigrationPath, 'utf8');
        const reconciliationStateMigrationSql = fs.readFileSync(
            reconciliationStateMigrationPath,
            'utf8'
        );
        const reconciliationLifecycleMigrationSql = fs.readFileSync(
            reconciliationLifecycleMigrationPath,
            'utf8'
        );
        const reconciliationControlMigrationSql = fs.readFileSync(
            reconciliationControlMigrationPath,
            'utf8'
        );
        const reconciliationRuntimeProvenanceMigrationSql = fs.readFileSync(
            reconciliationRuntimeProvenanceMigrationPath,
            'utf8'
        );
        const observedEvidenceProvenanceMigrationSql = fs.readFileSync(
            observedEvidenceProvenanceMigrationPath,
            'utf8'
        );
        const backupRestoreVerificationMigrationSql = fs.readFileSync(
            backupRestoreVerificationMigrationPath,
            'utf8'
        );
        const authorizedOutcomeReceiptMigrationSql = fs.readFileSync(
            authorizedOutcomeReceiptMigrationPath,
            'utf8'
        );
        const policyIntents = getCreateTableBlock(schemaSql, 'policy_intents');
        const policyIntentRules = getCreateTableBlock(schemaSql, 'policy_intent_rules');
        const policyIntentRoutingTargets = getCreateTableBlock(schemaSql, 'policy_intent_routing_targets');
        const policyIntentTemplateApplications = getCreateTableBlock(
            schemaSql,
            'policy_intent_template_applications'
        );
        const policyIntentMigrationEvents = getCreateTableBlock(schemaSql, 'policy_intent_migration_events');
        const policyIntentRollbackSnapshots = getCreateTableBlock(
            schemaSql,
            'policy_intent_rollback_snapshots'
        );
        const policyIntentValidationStatus = getCreateTableBlock(
            schemaSql,
            'policy_intent_validation_status'
        );
        const observedEvidenceProvenanceSnapshots = getCreateTableBlock(
            schemaSql,
            'policy_observed_evidence_provenance_snapshots'
        );
        const reconciliationRuns = getCreateTableBlock(
            schemaSql,
            'policy_native_intent_reconciliation_runs'
        );
        const reconciliationOutcomes = getCreateTableBlock(
            schemaSql,
            'policy_native_intent_reconciliation_outcomes'
        );
        const reconciliationStates = getCreateTableBlock(
            schemaSql,
            'policy_native_intent_reconciliation_states'
        );
        const reconciliationHolds = getCreateTableBlock(
            schemaSql,
            'policy_native_intent_reconciliation_holds'
        );
        const reconciliationRestoreGates = getCreateTableBlock(
            schemaSql,
            'policy_native_intent_reconciliation_restore_gates'
        );
        const reconciliationControls = getCreateTableBlock(
            schemaSql,
            'policy_native_intent_reconciliation_controls'
        );
        const reconciliationControlEvents = getCreateTableBlock(
            schemaSql,
            'policy_native_intent_reconciliation_control_events'
        );
        const backupRestoreVerifications = getCreateTableBlock(
            schemaSql,
            'policy_backup_restore_verifications'
        );
        const authorizedOutcomeReceipts = getCreateTableBlock(
            schemaSql,
            'policy_authorized_outcome_source_event_receipts'
        );

        [
            'CREATE TABLE IF NOT EXISTS policy_intents',
            'CREATE TABLE IF NOT EXISTS policy_intent_rules',
            'CREATE TABLE IF NOT EXISTS policy_intent_routing_targets',
            'CREATE TABLE IF NOT EXISTS policy_intent_template_applications',
            'CREATE TABLE IF NOT EXISTS policy_intent_migration_events',
            'CREATE TABLE IF NOT EXISTS policy_intent_rollback_snapshots',
            'CREATE TABLE IF NOT EXISTS policy_intent_validation_status',
            'CREATE UNIQUE INDEX IF NOT EXISTS idx_policy_intents_active_version',
            'CREATE INDEX IF NOT EXISTS idx_policy_intent_rules_values_gin',
            'CREATE INDEX IF NOT EXISTS idx_policy_intent_rollback_snapshots_expiry'
        ].forEach(expectedSnippet => {
            expect(migrationSql).toContain(expectedSnippet);
        });

        expect(policyIntents).toContain('schema_version integer DEFAULT 1 NOT NULL');
        expect(policyIntents).toContain('intent_version integer DEFAULT 1 NOT NULL');
        expect(policyIntents).toContain('review_behavior jsonb DEFAULT \'{}\'::jsonb NOT NULL');
        expect(policyIntents).toContain('validation_status character varying(40) DEFAULT \'pending_validation\'::character varying NOT NULL');
        expect(policyIntents).toContain('policy_intents_schema_version_chk');
        expect(policyIntents).toContain('policy_intents_source_chk');
        expect(policyIntentRules).toContain('"values" jsonb DEFAULT \'{}\'::jsonb NOT NULL');
        expect(policyIntentRules).toContain('policy_intent_rules_collection_role_chk');
        expect(policyIntentRules).toContain('policy_intent_rules_signal_type_chk');
        expect(policyIntentRoutingTargets).toContain('target_status character varying(40) DEFAULT \'configured\'::character varying NOT NULL');
        expect(policyIntentTemplateApplications).toContain('link_state character varying(40) DEFAULT \'applied\'::character varying NOT NULL');
        expect(policyIntentMigrationEvents).toContain('metadata jsonb DEFAULT \'{}\'::jsonb NOT NULL');
        expect(policyIntentMigrationEvents).toContain('policy_intent_migration_events_event_type_chk');
        expect(policyIntentRollbackSnapshots).toContain('snapshot_payload jsonb DEFAULT \'{}\'::jsonb NOT NULL');
        expect(policyIntentRollbackSnapshots).toContain('policy_intent_rollback_snapshots_window_chk');
        expect(policyIntentValidationStatus).toContain('errors jsonb DEFAULT \'[]\'::jsonb NOT NULL');
        expect(policyIntentValidationStatus).toContain('warnings jsonb DEFAULT \'[]\'::jsonb NOT NULL');
        expect(observedEvidenceProvenanceSnapshots).toMatch(
            /establishment_id bigint(?: CONSTRAINT \S+)? NOT NULL/
        );
        expect(observedEvidenceProvenanceSnapshots).toMatch(
            /snapshot_payload jsonb DEFAULT '\{\}'::jsonb(?: CONSTRAINT \S+)? NOT NULL/
        );
        expect(observedEvidenceProvenanceSnapshots).toMatch(
            /payload_redacted boolean DEFAULT false(?: CONSTRAINT \S+)? NOT NULL/
        );
        expect(observedEvidenceProvenanceSnapshots).toContain(
            'policy_observed_evidence_provenance_capture_pair_chk'
        );
        expect(reconciliationRuns).toContain('run_key uuid NOT NULL');
        expect(reconciliationRuns).toContain('policy_native_intent_reconciliation_runs_state_chk');
        expect(reconciliationRuns).toContain('candidate_count integer DEFAULT 0');
        expect(reconciliationRuns).toMatch(
            /runtime_app_version character varying\(80\) DEFAULT 'unknown'::character varying(?: CONSTRAINT \S+)? NOT NULL/
        );
        expect(reconciliationRuns).toContain('runtime_build_revision character varying(64)');
        expect(reconciliationRuns).toContain('policy_native_intent_reconcile_runs_app_version_chk');
        expect(reconciliationRuns).toContain('policy_native_intent_reconcile_runs_build_revision_chk');
        expect(reconciliationRuns).toContain('candidate_count_not_null');
        expect(reconciliationRuns).toContain('policy_native_intent_reconciliation_runs_count_total_chk');
        expect(reconciliationOutcomes).toContain('candidate_fingerprint character varying(71)');
        expect(reconciliationOutcomes).toContain('candidate_fingerprint_not_null');
        expect(reconciliationOutcomes).toContain('policy_native_intent_reconciliation_outcomes_fingerprint_chk');
        expect(reconciliationOutcomes).toContain('policy_native_intent_reconciliation_outcomes_retry_after_evalua');
        expect(reconciliationOutcomes).toContain('retry_not_before timestamp with time zone');
        expect(reconciliationOutcomes).toContain("'requires_maintenance'::character varying");
        expect(reconciliationStates).toContain('policy_id integer NOT NULL');
        expect(reconciliationStates).toContain('candidate_fingerprint character varying(71)');
        expect(reconciliationStates).toContain('failure_count integer DEFAULT 0');
        expect(reconciliationStates).toContain('policy_native_intent_reconciliation_states_fingerprint_chk');
        expect(reconciliationStates).toContain('policy_native_intent_reconciliation_states_outcome_chk');
        expect(reconciliationStates).toContain('policy_native_intent_reconciliation_states_retry_state_chk');
        expect(reconciliationStates).toContain("'requires_maintenance'::character varying");
        expect(reconciliationHolds).toContain('source_event_id bigint');
        expect(reconciliationHolds).toContain('policy_native_intent_reconciliation_holds_release_shape_chk');
        expect(reconciliationRestoreGates).toContain('gate_id smallint');
        expect(reconciliationRestoreGates).toContain(
            'policy_native_intent_reconciliation_restore_gates_state_chk'
        );
        expect(backupRestoreVerifications).toMatch(
            /verification_version smallint DEFAULT 1(?: CONSTRAINT \S+)? NOT NULL/
        );
        expect(backupRestoreVerifications).toContain(
            'restore_mode character varying(16) NOT NULL'
        );
        expect(backupRestoreVerifications).toMatch(
            /schema_parity_verified boolean(?: CONSTRAINT \S+)? NOT NULL/
        );
        expect(backupRestoreVerifications).toMatch(
            /policy_library_mismatch_count integer(?: CONSTRAINT \S+)? NOT NULL/
        );
        expect(backupRestoreVerifications).toContain(
            'policy_backup_restore_verifications_verified_shape_chk'
        );
        expect(authorizedOutcomeReceipts).toMatch(
            /receipt_version smallint DEFAULT 1(?: CONSTRAINT \S+)? NOT NULL/
        );
        expect(authorizedOutcomeReceipts).toMatch(
            /source_event_id character varying\(160\)(?: CONSTRAINT \S+)? NOT NULL/
        );
        expect(authorizedOutcomeReceipts).toMatch(
            /command_fingerprint character\(64\)(?: CONSTRAINT \S+)? NOT NULL/
        );
        expect(schemaSql).toContain(
            'ADD CONSTRAINT policy_authorized_outcome_receipts_source_event_unique UNIQUE (source_id, source_event_id)'
        );
        expect(authorizedOutcomeReceipts).toContain(
            'policy_authorized_outcome_receipts_learning_shape_chk'
        );
        expect(integrityMigrationSql).toContain('LOCK TABLE policy_intents IN SHARE ROW EXCLUSIVE MODE');
        expect(integrityMigrationSql).toContain('active_intent_integrity_repaired');
        expect(integrityMigrationSql).toContain('CREATE UNIQUE INDEX idx_policy_intents_one_active_policy');
        expect(integrityMigrationSql).toContain('DROP INDEX idx_policy_intents_active_version');
        expect(retentionMigrationSql).toContain("'rollback_snapshot_payload_redacted'");
        expect(reconciliationStateMigrationSql).toContain(
            'CREATE TABLE IF NOT EXISTS policy_native_intent_reconciliation_states'
        );
        expect(reconciliationStateMigrationSql).toContain(
            'CREATE INDEX IF NOT EXISTS idx_policy_native_intent_reconciliation_states_retry'
        );
        expect(reconciliationLifecycleMigrationSql).toContain(
            'CREATE TABLE IF NOT EXISTS policy_native_intent_reconciliation_holds'
        );
        expect(reconciliationLifecycleMigrationSql).toContain(
            'CREATE TABLE IF NOT EXISTS policy_native_intent_reconciliation_restore_gates'
        );
        expect(reconciliationControlMigrationSql).toContain(
            'CREATE TABLE IF NOT EXISTS policy_native_intent_reconciliation_controls'
        );
        expect(reconciliationControlMigrationSql).toContain(
            'CREATE TABLE IF NOT EXISTS policy_native_intent_reconciliation_control_events'
        );
        expect(reconciliationControlMigrationSql).toContain(
            'CREATE INDEX IF NOT EXISTS idx_policy_native_intent_reconciliation_control_events_occurred'
        );
        expect(reconciliationControlMigrationSql).toContain(
            "VALUES (1, TRUE, 'closed', 'none')"
        );
        expect(reconciliationRuntimeProvenanceMigrationSql).toContain(
            'ADD COLUMN runtime_app_version VARCHAR(80) NOT NULL DEFAULT \'unknown\''
        );
        expect(reconciliationRuntimeProvenanceMigrationSql).toContain(
            'policy_native_intent_reconcile_runs_build_revision_chk'
        );
        expect(observedEvidenceProvenanceMigrationSql).toContain(
            'CREATE TABLE IF NOT EXISTS policy_observed_evidence_provenance_snapshots'
        );
        expect(backupRestoreVerificationMigrationSql).toContain(
            'CREATE TABLE IF NOT EXISTS policy_backup_restore_verifications'
        );
        expect(backupRestoreVerificationMigrationSql).toContain(
            'CREATE INDEX IF NOT EXISTS idx_policy_backup_restore_verifications_verified'
        );
        expect(backupRestoreVerificationMigrationSql).toContain(
            'guard_policy_backup_restore_verification_mutation'
        );
        expect(authorizedOutcomeReceiptMigrationSql).toContain(
            'CREATE TABLE IF NOT EXISTS policy_authorized_outcome_source_event_receipts'
        );
        expect(authorizedOutcomeReceiptMigrationSql).toContain(
            'idx_policy_authorized_outcome_receipts_classification'
        );
        expect(authorizedOutcomeReceiptMigrationSql).toContain(
            'guard_policy_authorized_outcome_receipt_mutation'
        );
        expect(observedEvidenceProvenanceMigrationSql).toContain(
            'idx_policy_observed_evidence_provenance_expiry'
        );
        expect(observedEvidenceProvenanceMigrationSql).toContain(
            'guard_policy_observed_evidence_provenance_snapshot_update'
        );
        expect(reconciliationControls).toContain(
            "automation_enabled boolean DEFAULT true"
        );
        expect(reconciliationControls).toContain(
            "circuit_state character varying(32) DEFAULT 'closed'::character varying"
        );
        expect(reconciliationControls).toContain(
            "recovery_requirement character varying(40) DEFAULT 'none'::character varying"
        );
        expect(reconciliationControls).toContain(
            'policy_native_intent_reconciliation_controls_circuit_shape_chk'
        );
        expect(reconciliationControls).toContain(
            'policy_native_intent_reconciliation_controls_disabled_shape_chk'
        );
        expect(reconciliationControlEvents).toContain(
            'event_type character varying(50)'
        );
        expect(reconciliationControlEvents).toContain(
            'reason_id character varying(80)'
        );
        expect(reconciliationControlEvents).toContain(
            'actor_id integer'
        );
        expect(reconciliationControlEvents).toContain(
            'policy_native_intent_reconciliation_control_events_actor_shape_'
        );
        expect(schemaSql).toContain('CREATE UNIQUE INDEX idx_policy_intents_one_active_policy');
        expect(schemaSql).not.toContain('CREATE UNIQUE INDEX idx_policy_intents_active_version');
        expect(schemaSql).toContain('CREATE INDEX idx_policy_intent_rules_values_gin');
        expect(schemaSql).toContain('CREATE INDEX idx_policy_intent_migration_events_state');
        expect(schemaSql).toContain("'rollback_snapshot_payload_redacted'");
        expect(schemaSql).toContain('CREATE INDEX idx_policy_intent_validation_status_lookup');
        expect(schemaSql).toContain('CREATE INDEX idx_policy_observed_evidence_provenance_expiry');
        expect(schemaSql).toContain('CREATE INDEX idx_policy_native_intent_reconciliation_runs_finished');
        expect(schemaSql).toContain('CREATE INDEX idx_policy_native_intent_reconciliation_outcomes_policy');
        expect(schemaSql).toContain('CREATE INDEX idx_policy_native_intent_reconciliation_states_retry');
        expect(schemaSql).toContain('CREATE INDEX idx_policy_native_intent_reconciliation_states_outcome');
        expect(schemaSql).toContain('CREATE INDEX idx_policy_native_intent_reconciliation_holds_active');
        expect(schemaSql).toContain(
            'CREATE INDEX idx_policy_native_intent_reconciliation_control_events_occurred'
        );
    });

    test('current.sql includes the library rebuild rollback execution and replacement gates', () => {
        const schemaSql = readSchemaSnapshot();
        const snapshotMigrationPath = path.resolve(
            __dirname,
            '../../../database/migrations/20260712_120000_add_policy_library_rebuild_execution_gates.sql'
        );
        const replacementMigrationPath = path.resolve(
            __dirname,
            '../../../database/migrations/20260712_130000_add_policy_library_rebuild_replacement_references.sql'
        );
        const verificationBindingMigrationPath = path.resolve(
            __dirname,
            '../../../database/migrations/20260729_150000_bind_policy_library_rebuild_verification_runs.sql'
        );
        const snapshotMigrationSql = fs.readFileSync(snapshotMigrationPath, 'utf8');
        const replacementMigrationSql = fs.readFileSync(replacementMigrationPath, 'utf8');
        const verificationBindingMigrationSql = fs.readFileSync(
            verificationBindingMigrationPath,
            'utf8'
        );
        const executionGates = getCreateTableBlock(
            schemaSql,
            'policy_library_rebuild_execution_gates'
        );
        const policyIntentMigrationEvents = getCreateTableBlock(
            schemaSql,
            'policy_intent_migration_events'
        );

        [
            'CREATE TABLE IF NOT EXISTS policy_library_rebuild_execution_gates',
            'idx_policy_library_rebuild_execution_gates_idempotency',
            'idx_policy_library_rebuild_execution_gates_transition',
            'idx_policy_library_rebuild_execution_gates_active_policy',
            'idx_policy_library_rebuild_execution_gates_snapshot',
        ].forEach(expectedSnippet => {
            expect(snapshotMigrationSql).toContain(expectedSnippet);
        });

        [
            'replacement_intent_id BIGINT',
            'replacement_event_id BIGINT',
            'replacement_applied_at TIMESTAMPTZ',
            'policy_library_rebuild_execution_gates_replacement_applied_chk',
            'idx_policy_library_rebuild_execution_gates_replacement_intent',
            'library_rebuild_replacement_applied',
        ].forEach(expectedSnippet => {
            expect(replacementMigrationSql).toContain(expectedSnippet);
        });

        [
            'verification_run_id BIGINT',
            'verification_run_fingerprint CHAR(64)',
            'policy_library_rebuild_execution_gates_verification_run_pair_chk',
            'policy_library_rebuild_execution_gates_verified_snapshot_chk',
            "SET state = 'invalidated'",
            'idx_policy_library_rebuild_execution_gates_verification_run',
        ].forEach(expectedSnippet => {
            expect(verificationBindingMigrationSql).toContain(expectedSnippet);
        });

        expect(executionGates).toContain('idempotency_key character varying(160) NOT NULL');
        expect(executionGates).toMatch(
            /transition_fingerprint character varying\(64\).*NOT NULL/
        );
        expect(executionGates).toContain('rollback_snapshot_id bigint');
        expect(executionGates).toContain('migration_event_id bigint');
        expect(executionGates).toContain('replacement_intent_id bigint');
        expect(executionGates).toContain('replacement_event_id bigint');
        expect(executionGates).toContain('replacement_applied_at timestamp with time zone');
        expect(executionGates).toContain('verification_run_id bigint');
        expect(executionGates).toMatch(
            /verification_run_fingerprint character\(64\)/
        );
        expect(executionGates).toContain('policy_library_rebuild_execution_gates_persisted_snapshot_chk');
        expect(executionGates).toContain('policy_library_rebuild_execution_gates_replacement_applied_chk');
        expect(executionGates).toContain('policy_library_rebuild_execution_gates_verification_run_pair_ch');
        expect(executionGates).toContain('policy_library_rebuild_execution_gates_verified_snapshot_chk');
        expect(schemaSql).toContain('CREATE UNIQUE INDEX idx_policy_library_rebuild_execution_gates_idempotency');
        expect(schemaSql).toContain('CREATE UNIQUE INDEX idx_policy_library_rebuild_execution_gates_active_policy');
        expect(schemaSql).toContain('CREATE INDEX idx_policy_library_rebuild_execution_gates_replacement_intent');
        expect(schemaSql).toContain('CREATE INDEX idx_policy_library_rebuild_execution_gates_verification_run');
        expect(policyIntentMigrationEvents).toContain('library_rebuild_replacement_applied');
    });

    test('current.sql includes immutable bounded policy migration verification runs', () => {
        const schemaSql = readSchemaSnapshot();
        const migrationPath = path.resolve(
            __dirname,
            '../../../database/migrations/20260729_140000_add_policy_migration_verification_runs.sql'
        );
        const migrationSql = fs.readFileSync(migrationPath, 'utf8');
        const verificationRuns = getCreateTableBlock(
            schemaSql,
            'policy_migration_verification_runs'
        );

        [
            'CREATE TABLE IF NOT EXISTS policy_migration_verification_runs',
            'idx_policy_migration_verification_runs_idempotency',
            'idx_policy_migration_verification_runs_transition',
            'idx_policy_migration_verification_runs_snapshot_gate',
            'guard_policy_migration_verification_run_mutation',
        ].forEach(expectedSnippet => {
            expect(migrationSql).toContain(expectedSnippet);
        });

        expect(verificationRuns).toMatch(
            /acceptance_transition_fingerprint character\(64\).*NOT NULL/
        );
        expect(verificationRuns).toMatch(
            /source_representative_classification_count smallint.*NOT NULL/
        );
        expect(verificationRuns).toMatch(
            /verifier_fingerprint character\(64\).*NOT NULL/
        );
        expect(verificationRuns).toMatch(
            /coordinator_audit_issue_count smallint.*NOT NULL/
        );
        expect(verificationRuns).not.toContain('representative_classifications');
        expect(verificationRuns).not.toContain('verifier_report');
        expect(schemaSql).toContain(
            'CREATE UNIQUE INDEX idx_policy_migration_verification_runs_idempotency'
        );
        expect(schemaSql).toContain(
            'CREATE TRIGGER policy_migration_verification_run_mutation_guard'
        );
    });

    test('pg_stat_statements is optional in both the schema snapshot and migration path', () => {
        const schemaSql = readSchemaSnapshot();
        const originalMigrationPath = path.resolve(
            __dirname,
            '../../../database/migrations/20260305_200000_enable_pg_stat_statements.sql'
        );
        const reconcileMigrationPath = path.resolve(
            __dirname,
            '../../../database/migrations/20260516_183500_reconcile_pg_stat_statements_state.sql'
        );
        const migrationSql = fs.readFileSync(originalMigrationPath, 'utf8');
        const reconcileMigrationSql = fs.readFileSync(reconcileMigrationPath, 'utf8');

        [
            'pg_available_extensions',
            "shared_preload_libraries",
            'Skipping pg_stat_statements extension install because the runtime is unavailable or not preloaded.'
        ].forEach(expectedSnippet => {
            expect(schemaSql).toContain(expectedSnippet);
            expect(migrationSql).toContain(expectedSnippet);
        });

        [
            'Applied versioned migrations should be treated as immutable',
            'pg_available_extensions',
            "shared_preload_libraries",
            'Skipping pg_stat_statements reconciliation because the runtime is unavailable or not preloaded.'
        ].forEach(expectedSnippet => {
            expect(reconcileMigrationSql).toContain(expectedSnippet);
        });
    });

    test('current.sql keeps a single canonical schema_migrations definition without orphan helper sequences', () => {
        const schemaSql = readSchemaSnapshot();

        expect(schemaSql).toContain('CREATE TABLE public.schema_migrations (');
        expect(schemaSql).toContain('migration_type character varying(50) DEFAULT \'sql\'::character varying');
        expect(schemaSql).toContain('description text');
        expect(schemaSql).toContain('CREATE SEQUENCE public.schema_migrations_id_seq');
        expect(schemaSql).not.toContain('CREATE SEQUENCE public.schema_migrations_id_seq1');
        expect(schemaSql).not.toContain('CREATE SEQUENCE public.schema_migrations_id_seq2');
        expect(schemaSql).not.toContain('CREATE SEQUENCE public.schema_migrations_new_id_seq');
        expect(schemaSql).not.toContain('ALTER SEQUENCE public.schema_migrations_id_seq1');
        expect(schemaSql).not.toContain('ALTER SEQUENCE public.schema_migrations_id_seq2');
    });
});
