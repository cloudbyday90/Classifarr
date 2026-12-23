/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { jest } from '@jest/globals';
import {
  UPGRADE_HOLD_REASONS, UPGRADE_HOLD_REASON_COPY, SCHEMA_MAINTENANCE_HELD_EXIT, UPGRADE_READY_EXIT, UPGRADE_RESTORE_RESTART_EXIT,
  isUpgradeHoldReason, readHeldOutcome, SchemaMaintenanceHeldError,
} from '../config/upgradeMaintenanceContract.mjs';
import { readOperatingMode } from '../config/operatingMode.mjs';
import { createMigrationRunner, migrationRunner } from '../config/migrations.mjs';
import { RESTORE_VERIFICATION_REQUIRED_EXIT } from '../utils/schemaMaintenanceFailure.mjs';
import { runDatabaseSchemaMaintenance } from '../services/databaseSchemaMaintenance.mjs';
import { runSchemaMaintenanceCommand } from '../scripts/runDatabaseSchemaMaintenance.mjs';
import { verifyRuntimeSchemaReadiness } from '../services/databaseSchemaReadiness.mjs';
import { assessUpgradeHold } from '../services/upgradeHoldAssessment.mjs';
import { runStartupPreflight } from '../bootstrap/startupPreflight.mjs';
import { runStartupSchemaMigrations, hasCompletedStartupSchemaMigrations } from '../bootstrap/startupSchemaMigrations.mjs';
import { createMigrationDiagnostics } from '../services/migrationDiagnostics.mjs';
import { createMigrationDiagnosticStore } from '../services/migrationDiagnosticStore.mjs';
import { readMigrationDiagnostic } from '../services/migrationDiagnosticReader.mjs';
import { migrationDiagnosticGuidance, migrationDiagnosticKind, sanitizeMigrationError } from '../services/migrationDiagnosticContract.mjs';
import { IMAGE_INDEX_RESULTS } from '../utils/imageIndexResultProtocol.mjs';

const LICENCE = '-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0';
const LEGACY = '20261122_200000_widen_reclassification_history_links.sql';
const PROGRAM = '20990101_000000_upgrade_plumbing_program_fixture.sql';
const VERSION_SQL = "SELECT current_setting('server_version_num')::int AS version_num";
const held = Object.freeze({ status: 'held', heldBefore: PROGRAM, reasons: Object.freeze(['postgres_version_unsupported']),
  applied: 1, total: 1, postgres: { versionNum: 170004, major: 17, minimumMajor: 18, supported: false } });

describe('held-upgrade vocabulary', () => {
  test('reasons are a closed set of fixed ids, each with fixed copy that contains no command or path', () => {
    expect(UPGRADE_HOLD_REASONS).toEqual(['postgres_version_unsupported', 'reconcile_incomplete', 'reconcile_paused', 'dump_required',
      'dump_unverified', 'dump_stale', 'dump_unavailable', 'dump_space_insufficient', 'dump_storage_full', 'dump_timeout',
      'dump_failed', 'dump_cancelled', 'contract_precondition_failed', 'contract_attempt_failed', 'operator_confirmation_required',
      'restore_requested']);
    expect(Object.isFrozen(UPGRADE_HOLD_REASONS)).toBe(true);
    expect(Object.keys(UPGRADE_HOLD_REASON_COPY)).toEqual(UPGRADE_HOLD_REASONS);
    for (const copy of Object.values(UPGRADE_HOLD_REASON_COPY)) {
      expect(copy.length).toBeGreaterThan(30);
      expect(copy).not.toMatch(/`|docker|psql|node |npm |\/app|\bsrc\/|CLASSIFARR_/i);
    }
    expect(isUpgradeHoldReason('postgres_version_unsupported')).toBe(true);
    expect(isUpgradeHoldReason('unknown')).toBe(false);
  });

  test('exit codes are distinct from every other maintenance and worker code', () => {
    const taken = [0, 1, 2, 10, 20, 75, RESTORE_VERIFICATION_REQUIRED_EXIT, ...Object.keys(IMAGE_INDEX_RESULTS).map(Number)];
    expect(taken).not.toContain(SCHEMA_MAINTENANCE_HELD_EXIT);
    expect(taken).not.toContain(UPGRADE_READY_EXIT);
    expect(SCHEMA_MAINTENANCE_HELD_EXIT).not.toBe(UPGRADE_READY_EXIT);
    expect([...taken, SCHEMA_MAINTENANCE_HELD_EXIT, UPGRADE_READY_EXIT]).not.toContain(UPGRADE_RESTORE_RESTART_EXIT);
    expect(UPGRADE_RESTORE_RESTART_EXIT).toBe(84);
  });

  test('a hold is read from a result or an error, and anything malformed is not a hold', () => {
    expect(readHeldOutcome(held)).toEqual({ status: 'held', heldBefore: PROGRAM, reasons: ['postgres_version_unsupported'] });
    expect(readHeldOutcome(Object.assign(new Error('x'), { outcome: { ...held, heldBefore: null } }))?.heldBefore).toBeNull();
    for (const value of [null, undefined, 'held', { status: 'complete' }, { status: 'held' }, { ...held, reasons: [] },
      { ...held, reasons: ['private'] }, { ...held, heldBefore: 3 }, { ...held, heldBefore: undefined },
      Object.defineProperty({}, 'status', { get() { throw new Error('getter'); } })]) {
      expect(readHeldOutcome(value)).toBeNull();
    }
    const error = new SchemaMaintenanceHeldError(readHeldOutcome(held));
    expect(error.message).toBe('schema_maintenance_held');
    expect(readHeldOutcome(error)?.reasons).toEqual(['postgres_version_unsupported']);
  });

  test('upgrade mode cannot be selected by hand', () => {
    expect(() => readOperatingMode({ CLASSIFARR_RUNTIME_MODE: 'upgrade' })).toThrow('cannot be selected');
    expect(() => readOperatingMode({ CLASSIFARR_RUNTIME_MODE: 'upgrade' })).toThrow('must be normal or restore');
  });

  test('the bare in-process runner opts in to the held outcome', () => {
    expect(migrationRunner.returnHeldOutcome).toBe(true);
    expect(createMigrationRunner().returnHeldOutcome).toBe(false);
  });
});

describe('schema maintenance', () => {
  const files = createMigrationRunner().getMigrationFiles();
  function setup({ ledgerAfter = files.slice(0, -1), gateAfter = 'ready', result = held } = {}) {
    const state = { ledger: files.slice(0, -1), gate: 'ready' };
    const client = new EventEmitter();
    client.release = jest.fn();
    client.query = jest.fn(async sql => {
      if (sql.includes('pg_try_advisory_lock')) return { rows: [{ acquired: true }] };
      if (sql.includes("to_regclass('public.schema_migrations')")) return { rows: [{ ledger: state.ledger ? 'schema_migrations' : null }] };
      if (sql.startsWith('SELECT filename')) return { rows: state.ledger.map(filename => ({ filename })) };
      if (sql.includes('AS gate_table')) return { rows: [{ gate_table: 'gates' }] };
      if (sql.startsWith('SELECT gate_state')) return { rows: [{ gate_state: state.gate }] };
      return { rows: [] };
    });
    const database = { pool: { connect: jest.fn().mockResolvedValue(client) } };
    const runner = { getMigrationFiles: () => files, run: jest.fn(async () => { state.ledger = ledgerAfter; state.gate = gateAfter; return result; }) };
    const runnerFactory = jest.fn(() => runner);
    return { client, runnerFactory, maintain: () => runDatabaseSchemaMaintenance({ database, runnerFactory, environment: {} }) };
  }

  test('a held run is returned without the completeness refusal, and the session is destroyed', async () => {
    const s = setup();
    await expect(s.maintain()).resolves.toBe(held);
    expect(s.runnerFactory).toHaveBeenCalledWith(expect.objectContaining({ returnHeldOutcome: true, env: {} }));
    expect(s.client.release).toHaveBeenCalledWith(true);
  });

  test('a held run still verifies the ledger and the restore gate afterwards', async () => {
    await expect(setup({ ledgerAfter: [...files, '20990102_000000_unknown.sql'] }).maintain()).rejects.toThrow('schema_version_not_supported');
    await expect(setup({ gateAfter: 'blocked' }).maintain()).rejects.toThrow('restore_verification_required');
  });

  test('a malformed hold is treated as incomplete, never as held', async () => {
    await expect(setup({ result: { status: 'held', reasons: ['private'] } }).maintain()).rejects.toThrow('schema_maintenance_incomplete');
  });

  test('the explicit maintenance command reports a hold with its own exit code', async () => {
    const database = { pool: { end: jest.fn() } }, output = jest.fn();
    expect(await runSchemaMaintenanceCommand({ args: ['--apply'], loadDatabase: async () => database,
      loadMaintenance: async () => ({ runDatabaseSchemaMaintenance: async () => held }), output })).toBe(SCHEMA_MAINTENANCE_HELD_EXIT);
    expect(database.pool.end).toHaveBeenCalledTimes(1);
    expect(await runSchemaMaintenanceCommand({ args: ['--apply'], loadDatabase: async () => database,
      loadMaintenance: async () => ({ runDatabaseSchemaMaintenance: async () => ({ status: 'held' }) }), output })).toBe(75);
  });
});

describe('external readiness and the read-only hold assessment', () => {
  let directory;
  beforeAll(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'classifarr-upgrade-plumbing-'));
    fs.writeFileSync(path.join(directory, LEGACY), `${LICENCE}\nSELECT 1;\n`);
    fs.writeFileSync(path.join(directory, PROGRAM), `${LICENCE}\n-- classifarr-migration: class=additive\nSELECT 1;\n`);
  });
  afterAll(() => fs.rmSync(directory, { recursive: true, force: true }));
  const restricted = Object.fromEntries(['direct_login', 'restricted', 'no_membership',
    'no_database_create', 'no_schema_create', 'no_ownership'].map(key => [key, true]));
  function database({ ledger, versionNum }) {
    const client = new EventEmitter();
    client.release = jest.fn();
    client.query = jest.fn(async sql => {
      if (sql.includes('AS direct_login')) return { rows: [restricted] };
      if (sql.includes("to_regclass('public.schema_migrations')")) return { rows: [{ ledger: ledger ? 'schema_migrations' : null }] };
      if (sql.startsWith('SELECT filename')) return { rows: ledger.map(filename => ({ filename })) };
      if (sql === VERSION_SQL) return { rows: [{ version_num: versionNum }] };
      return { rows: [] };
    });
    return { client, pool: { connect: jest.fn().mockResolvedValue(client) } };
  }

  test.each([
    ['pending', [LEGACY], PROGRAM], ['applied', [LEGACY, PROGRAM], null], ['fresh', null, 'current.sql'],
  ])('readiness below 18 carries a held outcome when the program file is %s', async (_state, ledger, heldBefore) => {
    const db = database({ ledger, versionNum: 170004 });
    const error = await verifyRuntimeSchemaReadiness({ database: db, environment: { MIGRATIONS_DIR: directory } }).catch(failure => failure);
    expect(error.message).toBe('postgres_version_unsupported');
    expect(readHeldOutcome(error)).toEqual({ status: 'held', heldBefore, reasons: ['postgres_version_unsupported'] });
    expect(error.outcome.postgres).toMatchObject({ major: 17, supported: false });
    expect(db.client.release).toHaveBeenCalledWith(true);
  });

  test.each([
    ['pending below 18', [LEGACY], 170004, ['postgres_version_unsupported'], PROGRAM],
    ['fresh below 18', null, 170004, ['postgres_version_unsupported'], 'current.sql'],
    ['pending at 18', [LEGACY], 180007, [], PROGRAM],
    ['applied at 18', [LEGACY, PROGRAM], 180007, [], null],
  ])('assessment %s', async (_name, ledger, versionNum, reasons, heldBefore) => {
    const db = database({ ledger, versionNum });
    const result = await assessUpgradeHold({ database: db, environment: { MIGRATIONS_DIR: directory } });
    expect(result).toMatchObject({ reasons, heldBefore });
    const statements = db.client.query.mock.calls.map(([sql]) => sql);
    expect(statements[0]).toBe('BEGIN READ ONLY');
    expect(statements.at(-1)).toBe('COMMIT');
    expect(statements.some(sql => /\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b/.test(sql))).toBe(false);
    expect(db.client.release).toHaveBeenCalledWith(true);
  });

  test('assessment reads no version when no program migration is packaged', async () => {
    fs.mkdirSync(path.join(directory, 'legacy-only'), { recursive: true });
    fs.writeFileSync(path.join(directory, 'legacy-only', LEGACY), `${LICENCE}\nSELECT 1;\n`);
    const db = database({ ledger: [LEGACY], versionNum: 170004 });
    await expect(assessUpgradeHold({ database: db, environment: { MIGRATIONS_DIR: path.join(directory, 'legacy-only') } }))
      .resolves.toEqual({ reasons: [], heldBefore: null, postgres: null, dump: null, gate: null, restore: null });
    expect(db.client.query.mock.calls.map(([sql]) => sql)).not.toContain(VERSION_SQL);
  });

  test('an unreadable version fails the assessment closed and discards the session', async () => {
    const db = database({ ledger: [LEGACY], versionNum: 'x' });
    await expect(assessUpgradeHold({ database: db, environment: { MIGRATIONS_DIR: directory } })).rejects.toThrow('postgres_version_unreadable');
    expect(db.client.release).toHaveBeenCalledWith(true);
  });
});

describe('in-process start', () => {
  const services = () => ({
    database: { query: jest.fn().mockResolvedValue(), prewarmHnswIndexes: jest.fn().mockResolvedValue({}), checkPgStatStatements: jest.fn().mockResolvedValue({ active: true }) },
    setLoggerDb: jest.fn(), runtimeSettings: { ensureRuntimeSettingsFile: jest.fn(), refreshFromDatabase: jest.fn(), getOmdbRuntimeConfig: jest.fn() },
    avxGuard: { run: jest.fn().mockResolvedValue({}) }, clarificationService: { auditSeedIntegrity: jest.fn() },
    aiEmbeddingProviderIntegrityService: { auditPersistedConfigs: jest.fn() }, discordConfigIntegrityService: { auditPersistedConfigs: jest.fn() },
    metadataProviderIntegrityService: { auditPersistedConfigs: jest.fn() }, policyThresholdIntegrityService: { auditPersistedThresholds: jest.fn() },
    routingConfigIntegrityService: { auditPersistedMappings: jest.fn() }, postUpgradeTaskService: { runPendingTasks: jest.fn().mockResolvedValue({}) },
  });

  test('preflight refuses to continue on a held schema before binding the logger to the database', async () => {
    const s = services();
    const runner = { run: jest.fn().mockResolvedValue(held) };
    const error = await runStartupPreflight({ ...s, environment: {}, migrationRunnerService: runner }).catch(failure => failure);
    expect(error).toBeInstanceOf(SchemaMaintenanceHeldError);
    expect(readHeldOutcome(error)?.heldBefore).toBe(PROGRAM);
    expect(s.setLoggerDb).not.toHaveBeenCalled();
    expect(s.postUpgradeTaskService.runPendingTasks).not.toHaveBeenCalled();
    expect(hasCompletedStartupSchemaMigrations(runner)).toBe(false);
  });

  test('the schema step returns a hold, and a completed step is not repeated by preflight', async () => {
    const heldRunner = { run: jest.fn().mockResolvedValue(held) };
    await expect(runStartupSchemaMigrations({ migrationRunnerService: heldRunner })).resolves.toBe(held);
    const runner = { run: jest.fn().mockResolvedValue({ applied: 0, total: 2, method: 'migrations' }) };
    await runStartupSchemaMigrations({ migrationRunnerService: runner });
    expect(hasCompletedStartupSchemaMigrations(runner)).toBe(true);
    const s = services();
    await runStartupPreflight({ ...s, environment: {}, migrationRunnerService: runner });
    expect(runner.run).toHaveBeenCalledTimes(1);
    expect(s.setLoggerDb).toHaveBeenCalledWith(s.database);
  });
});

describe('saved migration diagnostics', () => {
  let directory, environment, store;
  beforeEach(async () => {
    directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'classifarr-upgrade-diagnostic-'));
    environment = { LOG_DIR: directory, POSTGRES_DB: 'synthetic_test' };
    store = createMigrationDiagnosticStore({ environment });
  });
  afterEach(async () => { await fsp.rm(directory, { recursive: true, force: true }); });

  test.each(UPGRADE_HOLD_REASONS)('%s is kept as a safe reason with fixed guidance and no issue request', async reason => {
    expect(sanitizeMigrationError(new Error(reason)).errors[0].reason).toBe(reason);
    const error = new Error(reason);
    await expect(createMigrationDiagnostics({ environment, store, enabled: true }).run(async record => {
      record('migration_failed', { migration: PROGRAM, error });
      throw error;
    })).rejects.toBe(error);
    const result = await readMigrationDiagnostic({ environment, store });
    expect(result.status).toBe('available');
    expect(migrationDiagnosticKind(result.report)).toBe('upgrade_held');
    expect(result.guidance).toBe(migrationDiagnosticGuidance(result.report));
    expect(result.guidance.startsWith(UPGRADE_HOLD_REASON_COPY[reason])).toBe(true);
    expect(result.needsIssue).toBe(false);
    expect(result.issueUrl).toBeUndefined();
  });

  test('a returned hold records no failure report', async () => {
    await createMigrationDiagnostics({ environment, store, enabled: true }).run(async () => held);
    expect(await store.read()).toEqual({ status: 'none' });
  });
});
