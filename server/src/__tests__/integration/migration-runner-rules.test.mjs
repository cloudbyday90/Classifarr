/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, beforeAll, afterAll, beforeEach, test, expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { getPool } from './setup.mjs';
import { readRuntime } from './runtime.mjs';
import { ReconnectingPool } from './helpers/reconnectingPool.mjs';
import { trackDatabaseSessions } from './helpers/databaseSessionExit.mjs';
import { createMigrationRunner } from '../../config/migrations.mjs';
import { runDatabaseTransaction } from '../../utils/databaseTransaction.mjs';
import { runDatabaseSchemaMaintenance } from '../../services/databaseSchemaMaintenance.mjs';
import { createMigrationDiagnostics } from '../../services/migrationDiagnostics.mjs';
import { describeServerVersion, readDatabaseServerVersion } from '../../services/databaseServerVersion.mjs';

const LICENCE = '-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0';
const program = (migrationClass, sql) => `${LICENCE}\n-- classifarr-migration: class=${migrationClass}\n${sql}\n`;

function identifier(value) {
  if (!/^cf_schema_[a-f0-9]{32}$/.test(value)) throw new Error('unowned_fixture_identifier');
  return `"${value}"`;
}

function fixtureFileSystem(files) {
  return {
    existsSync: () => true,
    readdirSync: () => Object.keys(files),
    readFileSync: file => {
      const name = String(file).split(/[\\/]/).at(-1);
      if (!Object.hasOwn(files, name)) throw new Error('fixture_migration_missing');
      return files[name];
    },
  };
}

function errorCodes(error) {
  const codes = [];
  for (let current = error, depth = 0; current && depth < 8; current = current.cause, depth++) {
    if (current.code) codes.push(current.code);
  }
  return codes;
}

describe('migration runner rules on a disposable template0 database', () => {
  let name, pool, runtime;
  const ledger = async () => (await pool.query('SELECT filename FROM schema_migrations ORDER BY filename')).rows.map(row => row.filename);
  const relation = async table => (await pool.query('SELECT to_regclass($1) AS object', [`public.${table}`])).rows[0].object;
  // PostgreSQL may still see the last idle client after pool.end(). Forcing a drop
  // can send 57P01 to that client and fail the test that originally opened it.
  const dropFixture = admin => admin.query(`DROP DATABASE IF EXISTS ${identifier(name)}`);

  // In-process path: the database module's transaction helper and pool default
  // (statement_timeout 30 s), as bare `node src/index.mjs` uses them. The
  // integration setup replaces config/database.mjs itself with a facade.
  async function withInProcessDatabase(work) {
    const inProcessPool = new ReconnectingPool({ host: runtime.host, port: runtime.port, database: name,
      user: runtime.user, password: runtime.password, max: 2, statement_timeout: 30_000 });
    inProcessPool.on('error', () => {});
    const database = {
      query: (text, params) => inProcessPool.query(text, params),
      withTransaction: async callback => runDatabaseTransaction(await inProcessPool.connect(), callback),
    };
    try { return await work(database); } finally { await inProcessPool.end(); }
  }

  // Supervised path: the pinned maintenance session, as the shipped image uses it.
  async function maintain(options) {
    const sessions = trackDatabaseSessions(pool);
    try {
      return await runDatabaseSchemaMaintenance({ database: sessions.database, environment: {}, ...options });
    } finally {
      try { await sessions.waitForExit(); } finally { await sessions.cleanup(); }
    }
  }

  beforeAll(async () => {
    runtime = readRuntime();
    name = `cf_schema_${randomUUID().replaceAll('-', '')}`;
    await getPool().query(`CREATE DATABASE ${identifier(name)} TEMPLATE template0`);
    pool = new ReconnectingPool({ host: runtime.host, port: runtime.port, database: name,
      user: runtime.user, password: runtime.password, max: 3 });
  });
  afterAll(async () => {
    await pool?.end();
    if (name) await dropFixture(getPool());
  });
  beforeEach(async () => {
    await pool.query('DROP SCHEMA public CASCADE');
    await pool.query('CREATE SCHEMA public');
    await pool.query(`CREATE TABLE schema_migrations (id SERIAL PRIMARY KEY,
      filename VARCHAR(255) UNIQUE NOT NULL, applied_at TIMESTAMP DEFAULT NOW())`);
  });

  test('PostgreSQL 18 provides transaction_timeout', async () => {
    const { rows } = await pool.query("SELECT current_setting('server_version_num')::int AS version, current_setting('transaction_timeout') AS value");
    expect(rows[0].version).toBeGreaterThanOrEqual(180000);
    expect(rows[0].value).toBe('0');
  });

  test('the version reader reports the Testcontainers server as PostgreSQL 18 and supported', async () => {
    const version = await readDatabaseServerVersion(pool);
    expect(version).toMatchObject({ major: 18, minimumMajor: 18, supported: true });
    expect(Math.floor(version.versionNum / 10000)).toBe(18);
  });

  describe('a server reported below PostgreSQL 18', () => {
    const legacy = '20261122_195959_admission_legacy.sql';
    const first = '20990101_000010_admission_program.sql';
    const files = {
      [legacy]: `${LICENCE}\nCREATE TABLE admission_legacy (id integer);`,
      [first]: program('additive', 'CREATE TABLE admission_program (id integer);'),
      '20990101_000011_admission_program_two.sql': program('additive', 'CREATE TABLE admission_program_two (id integer);'),
    };
    const reportedBelow = async () => describeServerVersion(170004);
    const unsupported = { status: 'held', heldBefore: first, reasons: ['postgres_version_unsupported'], applied: 1, total: 1,
      postgres: { versionNum: 170004, major: 17, minimumMajor: 18, supported: false } };
    const nothingFromTheBoundary = async () => {
      expect(await relation('admission_legacy')).toBe('admission_legacy');
      expect(await relation('admission_program')).toBeNull();
      expect(await relation('admission_program_two')).toBeNull();
      expect(await ledger()).toEqual([legacy]);
    };

    test('the in-process runner applies the legacy file and refuses with the held outcome attached', async () => {
      const error = await withInProcessDatabase(database => createMigrationRunner({ dbClient: database,
        fileSystem: fixtureFileSystem(files), readServerVersion: reportedBelow }).run()).catch(failure => failure);
      expect(error).toMatchObject({ message: 'postgres_version_unsupported', outcome: unsupported });
      await nothingFromTheBoundary();
    });

    test('a runner that opts in returns the held outcome on the maintenance session', async () => {
      const requested = [];
      const runnerFactory = options => {
        requested.push(options.returnHeldOutcome);
        return createMigrationRunner({ ...options, fileSystem: fixtureFileSystem(files), readServerVersion: reportedBelow });
      };
      // Schema maintenance opts in itself and returns the hold for upgrade maintenance mode,
      // instead of refusing the partial ledger as incomplete.
      await expect(maintain({ runnerFactory })).resolves.toEqual(unsupported);
      expect(requested).toEqual([true]);
      await nothingFromTheBoundary();
    });
  });

  test('an in-regime file commits under the budget and reports durationMs; a legacy file gets no session limits', async () => {
    const files = {
      '20260101_000000_runner_rules_legacy.sql': `${LICENCE}\nCREATE TABLE runner_rules_legacy AS SELECT
        current_setting('lock_timeout') AS lock_value, current_setting('statement_timeout') AS statement_value,
        current_setting('transaction_timeout') AS transaction_value;`,
      '20990101_000000_runner_rules_commit.sql': program('additive', `CREATE TABLE runner_rules_commit AS SELECT
        current_setting('lock_timeout') AS lock_value, current_setting('statement_timeout') AS statement_value,
        current_setting('transaction_timeout') AS transaction_value;`),
    };
    const events = [];
    const result = await withInProcessDatabase(database => createMigrationRunner({ dbClient: database,
      fileSystem: fixtureFileSystem(files), onEvent: (step, details) => events.push({ step, ...details }) }).run());
    expect(result).toMatchObject({ applied: 2, total: 2 });
    expect(await ledger()).toEqual(Object.keys(files).sort());
    const inRegime = (await pool.query('SELECT * FROM runner_rules_commit')).rows[0];
    expect(inRegime).toEqual({ lock_value: '5s', statement_value: '90s', transaction_value: '90s' });
    const legacy = (await pool.query('SELECT * FROM runner_rules_legacy')).rows[0];
    expect(legacy).toEqual({ lock_value: '0', statement_value: '30s', transaction_value: '0' });
    const committed = events.filter(event => event.step === 'migration_committed');
    expect(committed.map(event => event.migration)).toEqual(Object.keys(files));
    for (const event of committed) {
      expect(Number.isInteger(event.durationMs) && event.durationMs >= 0).toBe(true);
      expect(event.overBudget).toBe(false);
    }
    expect(committed.map(event => event.migrationClass)).toEqual([null, 'additive']);
  });

  test('transaction_timeout terminates an over-budget file in the maintenance session and rolls it back', async () => {
    const slow = '20990101_000001_runner_rules_slow.sql';
    const files = { [slow]: program('additive', 'CREATE TABLE runner_rules_slow (id integer); SELECT pg_sleep(10);') };
    let report;
    const diagnostics = createMigrationDiagnostics({ enabled: true, store: { write: async value => { report = value; } } });
    const startedAt = performance.now();
    const error = await maintain({ diagnostics, runnerFactory: options => createMigrationRunner({ ...options,
      fileSystem: fixtureFileSystem(files), timeBudget: { transaction_timeout: 1_000 } }) }).catch(failure => failure);
    const elapsedMs = performance.now() - startedAt;

    expect(error).toBeInstanceOf(Error);
    expect(errorCodes(error)).toContain('25P04');
    expect(elapsedMs).toBeLessThan(8_000);
    expect(report.outcome).toBe('failed');
    expect(report.events.some(event => event.step === 'migration_failed' && event.migration === slow)).toBe(true);
    expect(report.events.flatMap(event => event.errors ?? []).map(entry => entry.code)).toContain('25P04');
    expect(await relation('runner_rules_slow')).toBeNull();
    expect(await ledger()).toEqual([]);

    // The terminated session released the maintenance lock; the next attempt converges.
    const fast = { [slow]: program('additive', 'CREATE TABLE runner_rules_slow (id integer);') };
    await expect(maintain({ runnerFactory: options => createMigrationRunner({ ...options, fileSystem: fixtureFileSystem(fast) }) }))
      .resolves.toMatchObject({ status: 'complete', applied: 1 });
    expect(await ledger()).toEqual([slow]);
  });

  test('transaction_timeout terminates an over-budget file on the in-process path and leaves the ledger unchanged', async () => {
    const slow = '20990101_000002_runner_rules_slow_in_process.sql';
    const files = { [slow]: program('additive', 'CREATE TABLE runner_rules_slow_in_process (id integer); SELECT pg_sleep(10);') };
    const error = await withInProcessDatabase(database => createMigrationRunner({ dbClient: database,
      fileSystem: fixtureFileSystem(files), timeBudget: { transaction_timeout: 1_000 } }).run()).catch(failure => failure);
    expect(error).toMatchObject({ message: `Migration failed: ${slow}` });
    expect(errorCodes(error)).toContain('25P04');
    expect(await relation('runner_rules_slow_in_process')).toBeNull();
    expect(await ledger()).toEqual([]);
  });

  test('a file may lower statement_timeout and is rolled back when it fires', async () => {
    const file = '20990101_000003_runner_rules_statement.sql';
    const files = { [file]: program('additive', "SET LOCAL statement_timeout = '300ms';\nCREATE TABLE runner_rules_statement (id integer); SELECT pg_sleep(5);") };
    const error = await withInProcessDatabase(database => createMigrationRunner({ dbClient: database,
      fileSystem: fixtureFileSystem(files) }).run()).catch(failure => failure);
    expect(errorCodes(error)).toContain('57014');
    expect(await relation('runner_rules_statement')).toBeNull();
    expect(await ledger()).toEqual([]);
  });

  // PostgreSQL arms transaction_timeout only when no timer is running, so once the
  // runner has armed it a file cannot lower it; only 0 changes it, by disarming it.
  // These two cases are why the lint forbids setting transaction_timeout in a file.
  test('a file cannot lower transaction_timeout after the runner arms it', async () => {
    const file = '20990101_000004_runner_rules_transaction_lowered.sql';
    const files = { [file]: program('additive', "SET LOCAL transaction_timeout = '200ms';\nSELECT pg_sleep(1);") };
    const startedAt = performance.now();
    await withInProcessDatabase(database => createMigrationRunner({ dbClient: database,
      fileSystem: fixtureFileSystem(files) }).run());
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(1_000);
    expect(await ledger()).toEqual([file]);
  });

  test('a file setting transaction_timeout to 0 disarms the runner bound', async () => {
    const file = '20990101_000005_runner_rules_transaction_disabled.sql';
    const files = { [file]: program('additive', 'SET LOCAL transaction_timeout = 0;\nSELECT pg_sleep(1.5);') };
    await withInProcessDatabase(database => createMigrationRunner({ dbClient: database,
      fileSystem: fixtureFileSystem(files), timeBudget: { transaction_timeout: 500 } }).run());
    expect(await ledger()).toEqual([file]);
  });

  test('an unknown ledger row makes the runner refuse before applying anything', async () => {
    const file = '20990101_000006_runner_rules_known.sql';
    await pool.query('INSERT INTO schema_migrations (filename) VALUES ($1)', ['20990101_000009_runner_rules_from_other_branch.sql']);
    const files = { [file]: program('additive', 'CREATE TABLE runner_rules_known (id integer);') };
    await expect(withInProcessDatabase(database => createMigrationRunner({ dbClient: database,
      fileSystem: fixtureFileSystem(files) }).run())).rejects.toThrow('schema_version_not_supported');
    expect(await relation('runner_rules_known')).toBeNull();
    expect(await ledger()).toEqual(['20990101_000009_runner_rules_from_other_branch.sql']);
  });

  test('fixture cleanup leaves an open session usable when the drop times out', async () => {
    const session = await pool.connect();
    let admin;
    try {
      admin = await getPool().connect();
      // Bound only this probe. The real teardown runs after the fixture pool closes.
      await admin.query("SET statement_timeout = '300ms'");
      await expect(dropFixture(admin)).rejects.toMatchObject({ code: '57014' });
      const { rows } = await session.query('SELECT current_database() AS database');
      expect(rows[0].database).toBe(name);
    } finally {
      admin?.release(true);
      session.release();
    }
  });
});
