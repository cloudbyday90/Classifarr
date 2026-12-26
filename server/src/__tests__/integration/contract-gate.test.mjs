/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getPool } from './setup.mjs';
import { readRuntime } from './runtime.mjs';
import { ReconnectingPool } from './helpers/reconnectingPool.mjs';
import { trackDatabaseSessions } from './helpers/databaseSessionExit.mjs';
import { createMigrationRunner } from '../../config/migrations.mjs';
import { runDatabaseTransaction } from '../../utils/databaseTransaction.mjs';
import { runDatabaseSchemaMaintenance } from '../../services/databaseSchemaMaintenance.mjs';
import { createMigrationDiagnostics } from '../../services/migrationDiagnostics.mjs';
import { describeServerVersion } from '../../services/databaseServerVersion.mjs';
import { assessUpgradeHold } from '../../services/upgradeHoldAssessment.mjs';
import { createReconcileRegistry } from '../../services/uuidReconcile/registry.mjs';
import { createReconcileWorker } from '../../services/uuidReconcile/worker.mjs';
import { createContractGate } from '../../services/contractGate.mjs';
import { cancelContractGate, presentApplyStatus, readContractGate, retryContractGate }
  from '../../services/contractGateRecord.mjs';
import { buildDumpManifest, computeLedgerDigest, readPreContractEvidence } from '../../services/preContractDump/manifest.mjs';
import { newEntryId } from '../../services/preContractDump/storage.mjs';
import { lintProgramMigration } from '../../../../scripts/migration-rules.mjs';

/*
 * The contract gate end to end on a disposable template0 database, with test-only files
 * (never packaged): a base table, its expand file, a contract file whose precondition block
 * raises CF001, and a file after it. The packaged constructor and work-table files come first,
 * as in a real upgrade. Backup evidence comes from an in-memory backup directory, so no
 * pg_dump runs here (the real dump is covered by the pre-contract backup suite on Linux).
 */

const MIGRATIONS = path.resolve(import.meta.dirname, '../../../../database/migrations');
const CONSTRUCTOR = '20261222_120000_add_backfill_uuidv7_constructor.sql';
const WORK = '20261222_120100_add_schema_upgrade_work.sql';
const BASE = '20990101_000050_gate_probe_base.sql';
const EXPAND = '20990101_000100_gate_probe_expand.sql';
const EXTRA = '20990101_000150_gate_probe_extra.sql';
const CONTRACT = '20990101_000200_gate_probe_contract.sql';
const AFTER = '20990101_000300_gate_probe_after.sql';
const LICENCE = '-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0';
const program = (header, sql) => `${LICENCE}\n-- classifarr-migration: ${header}\n${sql}\n`;
const REFERENCE = 'gate_probe_parent.id';

const PRECONDITION = `DO $precondition$
DECLARE
  failures bigint;
BEGIN
  SELECT count(*) INTO failures FROM gate_probe_parent WHERE uid IS NULL;
  IF failures > 0 THEN
    RAISE EXCEPTION 'contract_precondition_failed reference=gate_probe_parent.id check=uid_missing count=%', failures
      USING ERRCODE = 'CF001';
  END IF;
END $precondition$;`;

const contract = (body = '') => program('class=contract domain=gate_probe',
  `${PRECONDITION}\n${body}\nALTER TABLE gate_probe_parent ALTER COLUMN uid SET NOT NULL;`);

const FILES = Object.freeze({
  [CONSTRUCTOR]: fs.readFileSync(path.join(MIGRATIONS, CONSTRUCTOR), 'utf8'),
  [WORK]: fs.readFileSync(path.join(MIGRATIONS, WORK), 'utf8'),
  [BASE]: program('class=additive', `CREATE TABLE gate_probe_parent (id bigserial PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now());
INSERT INTO gate_probe_parent (created_at) SELECT now() - make_interval(secs => g) FROM generate_series(1, 7) AS g;`),
  [EXPAND]: program('class=expand domain=gate_probe', `ALTER TABLE gate_probe_parent ADD COLUMN uid uuid;
CREATE UNIQUE INDEX gate_probe_parent_uid_key ON gate_probe_parent (uid);
INSERT INTO public.schema_upgrade_work (work_kind, work_key, domain, backfill_ceiling, resume_after)
VALUES ('key_backfill', 'gate_probe_parent.id', 'gate_probe', now(), '{"phase":"fill","sweep":0,"after":null}');`),
  [CONTRACT]: contract(),
  [AFTER]: program('class=additive', 'CREATE TABLE gate_probe_after (id integer);'),
});

const REGISTRY = createReconcileRegistry([{ referenceId: REFERENCE, domain: 'gate_probe', mode: 'fill_own_uid',
  table: 'gate_probe_parent', keyColumns: ['id'], uidColumn: 'uid', createdAt: { column: 'created_at', type: 'timestamptz' } }]);

// A second domain whose expand file sorts after the first domain's contract, as when an administrator skips a release.
const LATER_BASE = '20990101_000400_gate_probe_later_base.sql';
const LATER_EXPAND = '20990101_000500_gate_probe_later_expand.sql';
const LATER_CONTRACT = '20990101_000600_gate_probe_later_contract.sql';
const forLater = sql => sql.replaceAll('gate_probe', 'gate_probe_later');
const SKIPPED_RELEASE_FILES = Object.freeze({ ...FILES, [LATER_BASE]: forLater(FILES[BASE]), [LATER_EXPAND]: forLater(FILES[EXPAND]),
  [LATER_CONTRACT]: forLater(FILES[CONTRACT]) });
const SKIPPED_RELEASE_REGISTRY = createReconcileRegistry([...REGISTRY, { ...REGISTRY[0], referenceId: 'gate_probe_later_parent.id',
  domain: 'gate_probe_later', table: 'gate_probe_later_parent' }]);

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

/** In-memory backup directory: the manifests the evidence reader lists, each with its dump file. */
function memoryStorage(manifests) {
  return {
    list: async () => manifests.flatMap(manifest => [
      { name: `${manifest.dumpId}.dump`, id: manifest.dumpId, kind: 'dump' },
      { name: `${manifest.dumpId}.manifest.json`, id: manifest.dumpId, kind: 'manifest' },
    ]),
    readJson: async name => manifests.find(manifest => `${manifest.dumpId}.manifest.json` === name) ?? null,
    stat: async name => {
      const manifest = manifests.find(entry => `${entry.dumpId}.dump` === name);
      return manifest ? { bytes: manifest.bytes } : null;
    },
  };
}

describe('the contract gate on a disposable template0 database', () => {
  let name, pool, runtime;
  let manifests;
  const quiet = { warn: jest.fn(), info: jest.fn(), debug: jest.fn(), error: jest.fn() };

  const ledger = async () => (await pool.query('SELECT filename FROM schema_migrations ORDER BY filename')).rows.map(row => row.filename);
  const relation = async table => (await pool.query('SELECT to_regclass($1) AS object', [`public.${table}`])).rows[0].object;
  const gateRow = async () => (await pool.query(`SELECT status, reason_id, attempts, revision, resume_after, completed_at
    FROM schema_upgrade_work WHERE work_kind = 'contract_gate' AND work_key = $1`, [CONTRACT])).rows[0];
  const backfillRow = async () => (await pool.query(`SELECT status, resume_after FROM schema_upgrade_work
    WHERE work_kind = 'key_backfill' AND work_key = $1`, [REFERENCE])).rows[0];
  const database = () => ({
    query: (text, params) => pool.query(text, params),
    withTransaction: async callback => runDatabaseTransaction(await pool.connect(), callback),
  });
  const gate = options => createContractGate({ registry: REGISTRY,
    readEvidence: evidence => readPreContractEvidence({ storage: memoryStorage(manifests), ...evidence }), ...options });

  /** The in-process runner: the transaction helper bare startup uses, opted in to the held outcome. */
  const run = ({ files = FILES, contractGate = gate(), ...options } = {}) => createMigrationRunner({ dbClient: database(),
    fileSystem: fixtureFileSystem(files), contractGate, returnHeldOutcome: true, ...options }).run();

  /** The supervised path: the pinned maintenance session. */
  async function maintain(runnerOptions = {}, options = {}) {
    const sessions = trackDatabaseSessions(pool);
    try {
      return await runDatabaseSchemaMaintenance({ database: sessions.database, environment: {}, ...options,
        runnerFactory: factoryOptions => createMigrationRunner({ ...factoryOptions, fileSystem: fixtureFileSystem(FILES),
          contractGate: gate(), ...runnerOptions }) });
    } finally {
      try { await sessions.waitForExit(); } finally { await sessions.cleanup(); }
    }
  }

  const assess = ({ files = FILES, registry = REGISTRY } = {}) => assessUpgradeHold({ database: { pool }, registry,
    runnerFactory: options => createMigrationRunner({ ...options, fileSystem: fixtureFileSystem(files) }),
    readServerVersion: async () => describeServerVersion(180004),
    readDumpEvidence: evidence => readPreContractEvidence({ storage: memoryStorage(manifests), ...evidence }) });

  async function reconcile(registry = REGISTRY) {
    const client = await pool.connect();
    try {
      const worker = createReconcileWorker({ registry, fence: 'exclusive', logger: quiet,
        bounds: { batchSize: 3, maxBatches: 50, maxMs: 5_000 } });
      for (let tick = 0; tick < 40; tick += 1) {
        if ((await worker.tick({ query: (...args) => client.query(...args) })).status === 'idle') return;
      }
      throw new Error('reconcile_did_not_settle');
    } finally {
      client.release();
    }
  }

  /** A verified backup for the contract and the ledger as it is now, `minutesOld` old. */
  async function backUp(minutesOld = 1, heldBefore = CONTRACT) {
    const createdAt = new Date(Date.now() - minutesOld * 60_000);
    const current = await ledger();
    manifests.push(buildDumpManifest({ dumpId: newEntryId('pcd', createdAt), createdAt: createdAt.toISOString(),
      completedAt: createdAt.toISOString(), bytes: 4096,
      sha256: 'f'.repeat(64), serverVersionNum: 180004, pgDumpVersion: '18.4', databaseBytes: 1_000_000,
      ledgerCount: current.length, ledgerDigest: computeLedgerDigest(current), heldBefore, buildRevision: 'unknown',
      tableDataEntries: 3, verification: { list: 'ok', readThrough: 'ok' } }));
  }

  /** Base and expand applied, the domain reconciled and a fresh backup: only the contract remains. */
  async function readyForContract(files = FILES) {
    await expect(run({ files })).resolves.toMatchObject({ status: 'held', heldBefore: CONTRACT });
    await reconcile();
    await backUp();
  }

  beforeAll(async () => {
    runtime = readRuntime();
    name = `cf_schema_${randomUUID().replaceAll('-', '')}`;
    await getPool().query(`CREATE DATABASE ${identifier(name)} TEMPLATE template0`);
    pool = new ReconnectingPool({ host: runtime.host, port: runtime.port, database: name,
      user: runtime.user, password: runtime.password, max: 4 });
    pool.on('error', () => {});
  });
  afterAll(async () => {
    await pool?.end();
    // Only the generated, validated fixture database created above is removed.
    if (name) await getPool().query(`DROP DATABASE IF EXISTS ${identifier(name)} WITH (FORCE)`);
  });
  beforeEach(async () => {
    manifests = [];
    await pool.query('DROP SCHEMA public CASCADE');
    await pool.query('CREATE SCHEMA public');
    await pool.query(`CREATE TABLE schema_migrations (id SERIAL PRIMARY KEY,
      filename VARCHAR(255) UNIQUE NOT NULL, applied_at TIMESTAMP DEFAULT NOW())`);
  });

  test('the test-only files pass the migration rules the packaged files must pass', () => {
    for (const file of [BASE, EXPAND, CONTRACT, AFTER]) expect(lintProgramMigration(FILES[file])).toEqual([]);
    expect(lintProgramMigration(contract("SET LOCAL statement_timeout = '300ms';\nSELECT pg_sleep(2);"))).toEqual([]);
  });

  test('held until reconciled, then until backed up, then applied with the file after it; the page agrees at each step', async () => {
    const first = await run();
    expect(first).toEqual({ status: 'held', heldBefore: CONTRACT, reasons: ['reconcile_incomplete', 'dump_required'], applied: 4, total: 4 });
    expect(await ledger()).toEqual([CONSTRUCTOR, WORK, BASE, EXPAND]);
    expect(await relation('gate_probe_after')).toBeNull();
    expect(await gateRow()).toMatchObject({ status: 'pending', reason_id: 'reconcile_incomplete', attempts: 0 });
    expect(await assess()).toMatchObject({ reasons: ['reconcile_incomplete', 'dump_required'], heldBefore: CONTRACT,
      gate: { status: 'pending', attempts: 0 }, dump: { heldBefore: CONTRACT, domain: 'gate_probe' } });

    await reconcile();
    expect(await backfillRow()).toMatchObject({ status: 'complete' });
    expect(await run()).toMatchObject({ status: 'held', reasons: ['dump_required'] });
    expect((await assess()).reasons).toEqual(['dump_required']);

    await backUp();
    expect((await assess()).reasons).toEqual([]);
    await expect(run()).resolves.toEqual({ applied: 2, total: 6, method: 'migrations' });
    expect(await ledger()).toEqual([CONSTRUCTOR, WORK, BASE, EXPAND, CONTRACT, AFTER]);
    const { rows } = await pool.query(`SELECT is_nullable FROM information_schema.columns
      WHERE table_name = 'gate_probe_parent' AND column_name = 'uid'`);
    expect(rows[0].is_nullable).toBe('NO');
    expect(await gateRow()).toMatchObject({ status: 'complete', reason_id: null, attempts: 1 });
    const applied = presentApplyStatus(await readContractGate(pool, CONTRACT));
    expect(applied).toMatchObject({ status: 'complete', attempts: 1 });
    expect(Number.isNaN(Date.parse(applied.appliedAt))).toBe(false);
    expect(await assess()).toMatchObject({ reasons: [], heldBefore: null, gate: null });
  });

  test('a skipped release: each contract waits only for its own preparation and backup, so both are applied in turn', async () => {
    const files = SKIPPED_RELEASE_FILES;
    const registry = SKIPPED_RELEASE_REGISTRY;
    const step = () => run({ files, contractGate: gate({ registry }) });
    expect(await step()).toMatchObject({ status: 'held', heldBefore: CONTRACT, reasons: ['reconcile_incomplete', 'dump_required'] });
    await reconcile(registry);
    // The later domain cannot be prepared before this contract is applied, so it must not keep the backup from starting.
    expect(await assess({ files, registry })).toMatchObject({ heldBefore: CONTRACT, reasons: ['dump_required'] });
    await backUp();
    expect((await assess({ files, registry })).reasons).toEqual([]);

    expect(await step()).toMatchObject({ status: 'held', heldBefore: LATER_CONTRACT, reasons: ['reconcile_incomplete', 'dump_required'], applied: 4 });
    expect(await assess({ files, registry })).toMatchObject({ heldBefore: LATER_CONTRACT, reasons: ['reconcile_incomplete', 'dump_required'] });
    await reconcile(registry);
    await backUp(1, LATER_CONTRACT);
    expect((await assess({ files, registry })).reasons).toEqual([]);
    await expect(step()).resolves.toMatchObject({ applied: 1, method: 'migrations' });
    expect(await ledger()).toEqual(Object.keys(files));
  });

  test('a writer that adds a row after reconciling makes the precondition raise CF001: held, and the domain is re-opened', async () => {
    await readyForContract();
    await pool.query('INSERT INTO gate_probe_parent (created_at) VALUES (now())');
    const events = [];
    const held = await run({ onEvent: (step, details) => events.push({ step, ...details }) });
    expect(held).toEqual({ status: 'held', heldBefore: CONTRACT, reasons: ['contract_precondition_failed'], applied: 0, total: 4 });
    expect(await ledger()).toEqual([CONSTRUCTOR, WORK, BASE, EXPAND]);
    expect(await relation('gate_probe_after')).toBeNull();
    expect(await gateRow()).toMatchObject({ status: 'failed', reason_id: 'contract_precondition_failed', attempts: 1,
      resume_after: { failure: 'precondition', sqlstate: 'CF001', referenceId: REFERENCE, check: 'uid_missing', count: 1 } });
    expect(events.find(event => event.step === 'migration_failed')).toMatchObject({ migration: CONTRACT,
      error: { message: 'contract_precondition_failed', cause: { code: 'CF001' } } });
    expect(await backfillRow()).toMatchObject({ status: 'running', resume_after: { phase: 'verify', after: null } });

    // Until the reconciler has verified the domain again, both reasons hold, and no attempt is made.
    expect(await run()).toMatchObject({ status: 'held', reasons: ['reconcile_incomplete', 'contract_precondition_failed'] });
    expect((await assess()).reasons).toEqual(['reconcile_incomplete', 'contract_precondition_failed']);
    expect((await gateRow()).attempts).toBe(1);

    await reconcile();
    expect(await backfillRow()).toMatchObject({ status: 'complete' });
    await expect(run()).resolves.toMatchObject({ applied: 2 });
    expect(await gateRow()).toMatchObject({ status: 'complete', attempts: 2 });
  });

  test('a statement timeout holds with contract_attempt_failed and a saved diagnostic; the third failure waits for Retry', async () => {
    const files = { ...FILES, [CONTRACT]: contract("SET LOCAL statement_timeout = '300ms';\nSELECT pg_sleep(2);") };
    await readyForContract(files);
    let report;
    const diagnostics = createMigrationDiagnostics({ enabled: true, store: { write: async value => { report = value; } } });
    const noWait = gate({ backoffMs: [0, 0] });
    expect(await run({ files, diagnostics, contractGate: noWait }))
      .toMatchObject({ status: 'held', heldBefore: CONTRACT, reasons: ['contract_attempt_failed'] });
    expect(report.outcome).toBe('failed');
    expect(report.events.flatMap(event => event.errors ?? []).map(error => error.code)).toContain('57014');
    expect(await gateRow()).toMatchObject({ status: 'failed', reason_id: 'contract_attempt_failed', attempts: 1,
      resume_after: { failure: 'timeout', sqlstate: '57014' } });
    expect(await ledger()).not.toContain(CONTRACT);

    // With the production waits the next run is held without an attempt.
    expect(await run({ files })).toMatchObject({ status: 'held', reasons: ['contract_attempt_failed'] });
    expect((await gateRow()).attempts).toBe(1);

    await run({ files, contractGate: noWait });
    await run({ files, contractGate: noWait });
    expect((await gateRow()).attempts).toBe(3);
    expect(await run({ files, contractGate: noWait })).toMatchObject({ status: 'held', reasons: ['contract_attempt_failed'] });
    expect((await gateRow()).attempts).toBe(3);
    expect(presentApplyStatus(await readContractGate(pool, CONTRACT))).toMatchObject({ waitingForAdministrator: true, retryAt: null });

    // Retry and Cancel compare the revision shown; a stale or repeated request acts on nothing.
    const { revision } = await gateRow();
    expect((await cancelContractGate(database(), { workKey: CONTRACT, revision })).outcome).toBe('conflict');
    const retried = await retryContractGate(database(), { workKey: CONTRACT, revision });
    expect(retried).toMatchObject({ outcome: 'changed', work: { status: 'pending', attempts: 0, revision: revision + 1 } });
    expect((await retryContractGate(database(), { workKey: CONTRACT, revision })).outcome).toBe('unchanged');
    expect((await cancelContractGate(database(), { workKey: CONTRACT, revision })).outcome).toBe('conflict');
    const cancelled = await cancelContractGate(database(), { workKey: CONTRACT, revision: revision + 1 });
    expect(cancelled).toMatchObject({ outcome: 'changed', work: { status: 'cancelled', reasonId: 'operator_confirmation_required' } });
    expect(await run({ files: FILES })).toMatchObject({ status: 'held', reasons: ['operator_confirmation_required'] });
    expect((await assess()).reasons).toEqual(['operator_confirmation_required']);
    await retryContractGate(database(), { workKey: CONTRACT, revision: revision + 2 });
    await expect(run({ files: FILES })).resolves.toMatchObject({ applied: 2 });
    expect(await cancelContractGate(database(), { workKey: '20990101_000999_unknown.sql', revision: 0 }))
      .toEqual({ outcome: 'not_found', work: null });
  });

  test('a lock wait over the limit holds with contract_attempt_failed (lock_timeout) and leaves the schema unchanged', async () => {
    const files = { ...FILES, [CONTRACT]: program('class=contract domain=gate_probe',
      `SET LOCAL lock_timeout = '300ms';\n${PRECONDITION}\nALTER TABLE gate_probe_parent ALTER COLUMN uid SET NOT NULL;`) };
    await readyForContract(files);
    const holder = await pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('LOCK TABLE gate_probe_parent IN ACCESS EXCLUSIVE MODE');
      expect(await run({ files })).toMatchObject({ status: 'held', reasons: ['contract_attempt_failed'] });
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
    expect(await gateRow()).toMatchObject({ status: 'failed', resume_after: { failure: 'lock_timeout', sqlstate: '55P03' } });
    expect(await ledger()).not.toContain(CONTRACT);
  });

  test('a stale backup holds with dump_stale; a fresh one admits the update', async () => {
    await expect(run()).resolves.toMatchObject({ status: 'held' });
    await reconcile();
    await backUp(61);
    expect(await run()).toMatchObject({ status: 'held', reasons: ['dump_stale'] });
    expect((await assess()).reasons).toEqual(['dump_stale']);
    await backUp(1);
    await expect(run()).resolves.toMatchObject({ applied: 2 });
  });

  test('a backup taken before the ledger changed no longer admits the update', async () => {
    await readyForContract();
    const files = { ...FILES, [EXTRA]: program('class=additive', 'CREATE TABLE gate_probe_extra (id integer);') };
    expect(await run({ files })).toMatchObject({ status: 'held', heldBefore: CONTRACT, reasons: ['dump_required'], applied: 1 });
    expect(await ledger()).toContain(EXTRA);
    expect(await ledger()).not.toContain(CONTRACT);
  });

  test('a failing ungated file still fails the run', async () => {
    const files = { ...FILES, [EXTRA]: program('class=additive', 'SELECT * FROM gate_probe_missing_table;') };
    await expect(run({ files })).rejects.toMatchObject({ message: `Migration failed: ${EXTRA}` });
    expect(await ledger()).toEqual([CONSTRUCTOR, WORK, BASE, EXPAND]);
    expect(await gateRow()).toBeUndefined();
  });

  test('on the maintenance session, transaction_timeout ends the attempt and the session: held, and counted as interrupted', async () => {
    const files = { ...FILES, [CONTRACT]: contract('SELECT pg_sleep(10);') };
    await readyForContract(files);
    const sessions = trackDatabaseSessions(pool);
    let held;
    try {
      held = await runDatabaseSchemaMaintenance({ database: sessions.database, environment: {},
        diagnostics: createMigrationDiagnostics({ enabled: false }),
        runnerFactory: options => createMigrationRunner({ ...options, fileSystem: fixtureFileSystem(files), contractGate: gate(),
          timeBudget: { transaction_timeout: 1_000 } }) });
    } finally {
      try { await sessions.waitForExit(); } finally { await sessions.cleanup(); }
    }
    expect(held).toMatchObject({ status: 'held', heldBefore: CONTRACT, reasons: ['contract_attempt_failed'] });
    expect(await ledger()).not.toContain(CONTRACT);
    // The session was gone, so the failure could not be saved: the record still says running.
    expect(await gateRow()).toMatchObject({ status: 'running', attempts: 1 });
    expect(presentApplyStatus(await readContractGate(pool, CONTRACT))).toMatchObject({ status: 'failed', failure: 'interrupted' });
    expect((await assess()).reasons).toEqual(['contract_attempt_failed']);

    // The next maintenance run saves it as an interrupted attempt and stays held within the retry wait.
    await expect(maintain()).resolves.toMatchObject({ status: 'held', reasons: ['contract_attempt_failed'] });
    expect(await gateRow()).toMatchObject({ status: 'failed', attempts: 1, resume_after: { failure: 'interrupted' } });
  });
});
