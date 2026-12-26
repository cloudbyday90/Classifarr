/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReconnectingPool } from './helpers/reconnectingPool.mjs';
import { getPool } from './setup.mjs';
import { readRuntime } from './runtime.mjs';
import { createReconcileRegistry } from '../../services/uuidReconcile/registry.mjs';
import { recordReconcileFailure, runReconcileBatch, SWEEP_ORDINAL_BASE } from '../../services/uuidReconcile/batch.mjs';
import { createReconcileWorker, createUpgradeReconcileDriver } from '../../services/uuidReconcile/worker.mjs';
import { readUpgradeWork, setUpgradeWorkPaused } from '../../services/uuidReconcile/status.mjs';
import { createUpgradeCoordinator } from '../../services/upgradeCoordinator.mjs';
import { assessUpgradeHold } from '../../services/upgradeHoldAssessment.mjs';
import { describeServerVersion } from '../../services/databaseServerVersion.mjs';
import { RUNTIME_MAINTENANCE_LOCK_KEY } from '../../utils/backupRestoreSessionContract.mjs';
import { isUpgradeHoldReason } from '../../config/upgradeMaintenanceContract.mjs';
import { changePreContractDumpWork, ensurePreContractDumpWork, savePreContractDumpProgress }
  from '../../services/preContractDump/workRow.mjs';

const MIGRATIONS = path.resolve(import.meta.dirname, '../../../../database/migrations');
const CONSTRUCTOR_SQL = fs.readFileSync(path.join(MIGRATIONS, '20261222_120000_add_backfill_uuidv7_constructor.sql'), 'utf8');
const WORK_SQL = fs.readFileSync(path.join(MIGRATIONS, '20261222_120100_add_schema_upgrade_work.sql'), 'utf8');
const PARENT = 'uuid_reconcile_fixture_parent';
const CHILD = 'uuid_reconcile_fixture_child';
const PARENT_KEY = `${PARENT}.id`;
const CHILD_KEY = `${CHILD}.parent_id`;

const enrolments = ({ survives = false } = {}) => createReconcileRegistry([
  { referenceId: PARENT_KEY, domain: 'fixture', mode: 'fill_own_uid', table: PARENT, keyColumns: ['id'], uidColumn: 'uid',
    createdAt: { column: 'created_at', type: 'timestamptz' } },
  { referenceId: CHILD_KEY, domain: 'fixture', mode: 'fill_reference', table: CHILD, keyColumns: ['id'],
    uidColumn: 'parent_id_uid', sourceColumn: 'parent_id', target: { table: PARENT, legacyColumn: 'id', uidColumn: 'uid' },
    survivesTargetDeletion: survives },
]);
const REGISTRY = enrolments();
const [OWN, REFERENCE] = REGISTRY;
const SMALL = Object.freeze({ batchSize: 3, maxBatches: 50, maxMs: 5_000 });
const quiet = { warn: jest.fn(), info: jest.fn(), debug: jest.fn(), error: jest.fn() };

/** Field values read back from the canonical text, independent of the SQL that built it. */
function decode(uuid) {
  const hex = uuid.replaceAll('-', '');
  return {
    unixMs: BigInt(`0x${hex.slice(0, 12)}`),
    ordinal: (BigInt(`0x${hex.slice(13, 16)}`) << 20n) | ((BigInt(`0x${hex.slice(16, 20)}`) & 0x3fffn) << 6n) |
      (BigInt(`0x${hex.slice(20, 32)}`) >> 42n),
  };
}

const FIXTURE_DDL = `
  CREATE TABLE ${PARENT} (id bigserial PRIMARY KEY, created_at timestamptz, uid uuid UNIQUE);
  CREATE TABLE ${CHILD} (id bigserial PRIMARY KEY, parent_id bigint, parent_id_uid uuid)`;

/** What an expand file saves: the ceiling, once, with the key backfill's work row. */
const expandWork = (queryable, ceilingSql = "now() - interval '1 millisecond'") => queryable.query(`
  INSERT INTO public.schema_upgrade_work (work_kind, work_key, domain, backfill_ceiling, resume_after)
  VALUES ('key_backfill', $1, 'fixture', ${ceilingSql}, '{"phase":"fill","sweep":0,"after":null}')`, [PARENT_KEY]);

const work = async (queryable, kind, key) => (await queryable.query(
  'SELECT * FROM public.schema_upgrade_work WHERE work_kind = $1 AND work_key = $2', [kind, key])).rows[0];

/** The reconciler's pinned session: one client, the same `query` every batch uses. */
async function pinned(pool) {
  const client = await pool.connect();
  return { client, query: (...args) => client.query(...args), release: () => client.release() };
}

/** Database module stand-in with the session lock lease the reconciler expects. */
function databaseFor(pool) {
  return {
    query: (...args) => pool.query(...args),
    DB_ADVISORY_LOCKS: { UUID_RECONCILE: 2030 },
    async withTransaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const value = await fn(client);
        await client.query('COMMIT');
        return value;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
    async withSessionAdvisoryLock(key, fn) {
      const client = await pool.connect();
      const lease = new AbortController();
      try {
        const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS acquired', [key]);
        if (!rows[0].acquired) return false;
        try {
          await fn({ signal: lease.signal, query: (...args) => client.query(...args) });
        } finally {
          await client.query('SELECT pg_advisory_unlock($1)', [key]);
        }
        return true;
      } finally {
        client.release();
      }
    },
  };
}

async function runUntilSettled(worker, session, maxTicks = 40) {
  const outcomes = [];
  for (let tick = 0; tick < maxTicks; tick += 1) {
    const result = await worker.tick({ query: session.query });
    outcomes.push(result);
    if (result.status === 'idle') return outcomes;
  }
  throw new Error('reconcile_did_not_settle');
}

describe('reconciler batches on PostgreSQL', () => {
  let session;
  beforeAll(async () => {
    await getPool().query(FIXTURE_DDL);
    session = await pinned(getPool());
  });
  afterAll(async () => {
    session?.release();
    await getPool().query(`DROP TABLE IF EXISTS ${CHILD}, ${PARENT}`);
  });
  beforeEach(async () => {
    await getPool().query(`TRUNCATE ${CHILD}, ${PARENT} RESTART IDENTITY`);
    await getPool().query('DELETE FROM public.schema_upgrade_work WHERE domain = $1', ['fixture']);
  });

  async function seedParents() {
    // Shared milliseconds, a missing creation time (ceiling), a future time (clamped to the
    // ceiling) and a time before the epoch (clamped to it), in an order unlike the ids.
    await getPool().query(`INSERT INTO ${PARENT} (created_at) VALUES
      ('2026-01-01T00:00:00.005Z'), ('2026-01-01T00:00:00.001Z'), ('2026-01-01T00:00:00.001Z'),
      (NULL), ('2999-01-01T00:00:00Z'), ('1960-01-01T00:00:00Z'), ('2026-01-01T00:00:00.0019Z'),
      ('2026-01-01T00:00:00.005Z'), ('2026-01-01T00:00:00.001Z'), ('2026-03-01T00:00:00Z')`);
  }

  test('fill_own_uid gives every row the uid the one-statement backfill would, in bounded batches', async () => {
    await seedParents();
    await expandWork(getPool());
    const worker = createReconcileWorker({ registry: REGISTRY, fence: 'exclusive', bounds: SMALL, logger: quiet });
    const outcomes = await runUntilSettled(worker, session);
    expect(outcomes[0]).toMatchObject({ status: 'ran', referenceId: PARENT_KEY });
    // The same expression the backfill design pins: clamped millisecond, dense ordinal by legacy id.
    const { rows: expected } = await getPool().query(`
      SELECT p.id, p.uid::text AS uid,
             (extract(epoch FROM date_trunc('milliseconds', b.at AT TIME ZONE 'UTC')) * 1000)::bigint::text AS ms,
             (row_number() OVER (PARTITION BY date_trunc('milliseconds', b.at AT TIME ZONE 'UTC') ORDER BY p.id) - 1)::text AS ordinal
      FROM ${PARENT} p
      CROSS JOIN (SELECT backfill_ceiling AS ceiling FROM public.schema_upgrade_work WHERE work_key = $1) w
      CROSS JOIN LATERAL (SELECT GREATEST(LEAST(COALESCE(p.created_at, w.ceiling), w.ceiling), timestamptz 'epoch') AS at) b
      ORDER BY p.id`, [PARENT_KEY]);
    expect(expected).toHaveLength(10);
    for (const row of expected) {
      expect(row.uid).not.toBeNull();
      expect(decode(row.uid)).toEqual({ unixMs: BigInt(row.ms), ordinal: BigInt(row.ordinal) });
    }
    const saved = await work(getPool(), 'key_backfill', PARENT_KEY);
    expect(saved).toMatchObject({ status: 'complete', rows_total: 10, rows_done: 10, rows_unresolved: 0, attempts: 0,
      reason_id: null, resume_after: { phase: 'verify', sweep: 0 } });
    expect(saved.verified_at.getTime()).toBeGreaterThan(saved.last_fill_at.getTime());
    expect(saved.completed_at).not.toBeNull();
  });

  test('fill_reference copies the target uid, keeps NULL references NULL and verifies', async () => {
    await seedParents();
    await getPool().query(`INSERT INTO ${CHILD} (parent_id) SELECT id FROM ${PARENT} UNION ALL SELECT NULL`);
    await expandWork(getPool());
    const worker = createReconcileWorker({ registry: REGISTRY, fence: 'exclusive', bounds: SMALL, logger: quiet });
    await runUntilSettled(worker, session);
    const { rows } = await getPool().query(`SELECT c.parent_id, c.parent_id_uid, p.uid FROM ${CHILD} c
      LEFT JOIN ${PARENT} p ON p.id = c.parent_id ORDER BY c.id`);
    expect(rows).toHaveLength(11);
    for (const row of rows) expect(row.parent_id_uid).toBe(row.uid ?? null);
    expect(await work(getPool(), 'reference_reconcile', CHILD_KEY)).toMatchObject({ status: 'complete', rows_total: 11,
      rows_unresolved: 0, domain: 'fixture' });
  });

  test('rows a concurrent writer inserts mid-run are filled; rows behind the position by a later sweep', async () => {
    await seedParents();
    await expandWork(getPool());
    const worker = createReconcileWorker({ registry: REGISTRY, fence: 'exclusive',
      bounds: { ...SMALL, maxBatches: 2 }, logger: quiet });
    expect(await worker.tick({ query: session.query })).toMatchObject({ status: 'ran', batches: 2, outcome: 'filled' });
    // A writer that does not dual-write yet: one row behind the saved position, one ahead.
    const { rows: [behind] } = await getPool().query(`INSERT INTO ${PARENT} (created_at) VALUES ('1999-06-01T00:00:00.007Z') RETURNING id`);
    const { rows: [ahead] } = await getPool().query(`INSERT INTO ${PARENT} (created_at) VALUES ('2026-02-01T00:00:00Z') RETURNING id`);
    await runUntilSettled(worker, session);
    const { rows } = await getPool().query(`SELECT id, uid::text AS uid FROM ${PARENT} ORDER BY id`);
    expect(rows.every(row => row.uid !== null)).toBe(true);
    expect(new Set(rows.map(row => row.uid)).size).toBe(rows.length);
    const uidOf = id => rows.find(row => row.id === id).uid;
    expect(decode(uidOf(ahead.id))).toEqual({ unixMs: BigInt(Date.parse('2026-02-01T00:00:00Z')), ordinal: 0n });
    expect(decode(uidOf(behind.id))).toEqual({ unixMs: BigInt(Date.parse('1999-06-01T00:00:00.007Z')), ordinal: BigInt(SWEEP_ORDINAL_BASE) });
    expect(await work(getPool(), 'key_backfill', PARENT_KEY)).toMatchObject({ status: 'complete', resume_after: { phase: 'verify', sweep: 1 } });
  });

  test('a reference to a deleted target is unresolved: blocking unless the reference survives deletion', async () => {
    await seedParents();
    await getPool().query(`INSERT INTO ${CHILD} (parent_id) VALUES (1), (2), (999)`);
    await expandWork(getPool());
    await runUntilSettled(createReconcileWorker({ registry: REGISTRY, fence: 'exclusive', bounds: SMALL, logger: quiet }), session);
    const failed = await work(getPool(), 'reference_reconcile', CHILD_KEY);
    expect(failed).toMatchObject({ status: 'failed', reason_id: 'unresolved_references', rows_unresolved: 1 });
    expect((await getPool().query(`SELECT parent_id_uid FROM ${CHILD} WHERE parent_id = 999`)).rows[0].parent_id_uid).toBeNull();
    // A failed row is not walked again until an administrator resumes it.
    const survives = enrolments({ survives: true });
    const resumed = await setUpgradeWorkPaused({ database: databaseFor(getPool()), registry: survives,
      action: { workKind: 'reference_reconcile', workKey: CHILD_KEY, revision: Number(failed.revision) }, paused: false });
    expect(resumed).toMatchObject({ outcome: 'changed', work: { status: 'running', reasonId: null } });
    await runUntilSettled(createReconcileWorker({ registry: survives, fence: 'exclusive', bounds: SMALL, logger: quiet }), session);
    expect(await work(getPool(), 'reference_reconcile', CHILD_KEY)).toMatchObject({ status: 'complete', rows_unresolved: 1 });
  });

  test('pause holds across a restart, a stale revision changes nothing, and resume continues', async () => {
    await seedParents();
    await expandWork(getPool());
    const database = databaseFor(getPool());
    const first = createReconcileWorker({ registry: REGISTRY, fence: 'exclusive', bounds: { ...SMALL, maxBatches: 1 }, logger: quiet });
    await first.tick({ query: session.query });
    const [row] = (await readUpgradeWork({ database, registry: REGISTRY })).filter(item => item.workKey === PARENT_KEY);
    expect(row).toMatchObject({ status: 'running', rowsDone: 3, actions: { pause: true, resume: false } });
    const action = { workKind: 'key_backfill', workKey: PARENT_KEY, revision: row.revision };
    const paused = await setUpgradeWorkPaused({ database, registry: REGISTRY, action, paused: true });
    expect(paused).toMatchObject({ outcome: 'changed', work: { status: 'paused', reasonId: 'paused_by_administrator', revision: row.revision + 1 } });
    // The same request again is a no-op; a request for the old revision cannot resume a newer state.
    expect((await setUpgradeWorkPaused({ database, registry: REGISTRY, action, paused: true })).outcome).toBe('unchanged');
    expect((await setUpgradeWorkPaused({ database, registry: REGISTRY, action, paused: false })).outcome).toBe('conflict');
    first.stop();
    // A new process: the saved pause holds the work.
    const restarted = createReconcileWorker({ registry: REGISTRY, fence: 'exclusive', bounds: SMALL, logger: quiet });
    expect(await runReconcileBatch({ query: session.query, enrolment: OWN, fence: 'exclusive', batchSize: 3 })).toEqual({ outcome: 'paused' });
    await restarted.tick({ query: session.query });
    expect(await work(getPool(), 'key_backfill', PARENT_KEY)).toMatchObject({ status: 'paused', rows_done: 3 });
    const resumed = await setUpgradeWorkPaused({ database, registry: REGISTRY,
      action: { ...action, revision: paused.work.revision }, paused: false });
    expect(resumed).toMatchObject({ outcome: 'changed', work: { status: 'running', reasonId: null } });
    await runUntilSettled(restarted, session);
    expect(await work(getPool(), 'key_backfill', PARENT_KEY)).toMatchObject({ status: 'complete', rows_done: 10 });
  });

  test('losing the lock session mid-batch rolls that batch back and records nothing', async () => {
    await seedParents();
    await expandWork(getPool());
    const victim = await pinned(getPool());
    const { rows: [{ pid }] } = await victim.query('SELECT pg_backend_pid() AS pid');
    const lease = new AbortController();
    let batches = 0;
    const query = async (text, params) => {
      if (typeof text === 'string' && text.startsWith('WITH work AS') && (batches += 1) === 2) {
        await getPool().query('SELECT pg_terminate_backend($1)', [pid]);
        lease.abort();
      }
      return victim.client.query(text, params);
    };
    victim.client.on('error', () => { /* The terminated session reports its end here. */ });
    const worker = createReconcileWorker({ registry: REGISTRY, fence: 'exclusive', bounds: SMALL, logger: quiet });
    await expect(worker.tick({ query, signal: lease.signal })).rejects.toThrow();
    victim.client.release(true);
    expect(await work(getPool(), 'key_backfill', PARENT_KEY)).toMatchObject({ status: 'running', rows_done: 3, attempts: 0, reason_id: null });
    expect((await getPool().query(`SELECT count(uid)::int AS filled FROM ${PARENT}`)).rows[0].filled).toBe(3);
  });

  test('a failed batch rolls back and counts an attempt; the fifth stops the work as failed', async () => {
    await seedParents();
    await expandWork(getPool());
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await recordReconcileFailure({ query: session.query, enrolment: OWN, reasonId: 'database_busy' });
    }
    expect(await work(getPool(), 'key_backfill', PARENT_KEY)).toMatchObject({ status: 'failed', attempts: 5,
      reason_id: 'database_busy', revision: 1 });
  });

  describe('the normal runtime fence', () => {
    let holder;
    afterEach(async () => {
      holder?.release(true);
      holder = null;
      await getPool().query(`UPDATE public.policy_native_intent_reconciliation_restore_gates
        SET gate_state = 'ready', reason_id = 'fixture_ready' WHERE gate_id = 1`);
    });

    test('defers while maintenance or a restore holds the runtime lock, and while the restore gate is not ready', async () => {
      await seedParents();
      await expandWork(getPool());
      await getPool().query(`INSERT INTO public.policy_native_intent_reconciliation_restore_gates (gate_id, gate_state, reason_id)
        VALUES (1, 'ready', 'fixture_ready') ON CONFLICT (gate_id) DO UPDATE SET gate_state = 'ready'`);
      holder = await getPool().connect();
      await holder.query('SELECT pg_advisory_lock($1)', [RUNTIME_MAINTENANCE_LOCK_KEY]);
      expect(await runReconcileBatch({ query: session.query, enrolment: OWN, fence: 'shared', batchSize: 3 }))
        .toEqual({ outcome: 'deferred', reason: 'runtime_or_restore_active' });
      await holder.query('SELECT pg_advisory_unlock($1)', [RUNTIME_MAINTENANCE_LOCK_KEY]);
      await getPool().query(`UPDATE public.policy_native_intent_reconciliation_restore_gates
        SET gate_state = 'requires_maintenance', reason_id = 'fixture_hold' WHERE gate_id = 1`);
      expect(await runReconcileBatch({ query: session.query, enrolment: OWN, fence: 'shared', batchSize: 3 }))
        .toEqual({ outcome: 'deferred', reason: 'restore_verification_required' });
      expect((await getPool().query(`SELECT count(uid)::int AS filled FROM ${PARENT}`)).rows[0].filled).toBe(0);
      await getPool().query(`UPDATE public.policy_native_intent_reconciliation_restore_gates
        SET gate_state = 'ready', reason_id = 'fixture_ready' WHERE gate_id = 1`);
      expect(await runReconcileBatch({ query: session.query, enrolment: OWN, fence: 'shared', batchSize: 3 }))
        .toMatchObject({ outcome: 'filled', filled: 3 });
    });
  });

  test('upgrade maintenance: the coordinator drives batches until the held update is no longer held', async () => {
    await seedParents();
    await getPool().query(`INSERT INTO ${CHILD} (parent_id) SELECT id FROM ${PARENT}`);
    await expandWork(getPool());
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'classifarr-reconcile-'));
    // A tighten file requires only the gates it lists; a contract file would also require a backup.
    const contract = '20991231_000000_fixture_tighten.sql';
    fs.writeFileSync(path.join(directory, contract),
      '-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0\n-- classifarr-migration: class=tighten domain=fixture requires=reconcile:fixture\nSELECT 1;\n');
    try {
      const ledger = (await getPool().query('SELECT filename FROM public.schema_migrations ORDER BY filename')).rows.map(row => row.filename);
      const runnerFactory = () => ({ getMigrationFiles: () => [...ledger, contract], fs, path, migrationsDir: directory });
      const assess = ({ database, environment }) => assessUpgradeHold({ database, environment, runnerFactory, registry: REGISTRY,
        readServerVersion: async () => describeServerVersion(180004) });
      const database = databaseFor(getPool());
      const reasons = [];
      const state = { setReasons: next => { expect(next.every(isUpgradeHoldReason)).toBe(true); reasons.push([...next]); },
        getState: () => ({ reasons: reasons.at(-1) ?? ['reconcile_incomplete'], signInAvailable: true }) };
      const requestRerun = jest.fn(() => true);
      const coordinator = createUpgradeCoordinator({ database: { pool: getPool() }, state, requestRerun, rerun: 'supervisor', assess,
        reconcile: createUpgradeReconcileDriver({ database, registry: REGISTRY,
          worker: createReconcileWorker({ registry: REGISTRY, fence: 'exclusive', bounds: { ...SMALL, maxBatches: 2 }, logger: quiet }) }) });
      await coordinator.checkNow();
      expect(reasons[0]).toEqual(['reconcile_incomplete']);
      expect(coordinator.getStatus().steps[0]).toMatchObject({ id: 'reconcile', status: 'running', progress: { done: 6, total: 10 } });
      const paused = await coordinator.pauseWork({ workKind: 'key_backfill', workKey: PARENT_KEY,
        revision: coordinator.getStatus().work.find(row => row.workKey === PARENT_KEY).revision });
      expect(paused.outcome).toBe('changed');
      await coordinator.checkNow();
      // The reference waits for its paused target instead of walking ahead of it.
      expect(reasons.at(-1)).toEqual(['reconcile_paused']);
      expect(coordinator.getStatus().work.find(row => row.workKey === CHILD_KEY)).toMatchObject({ saved: false, status: 'pending' });
      await coordinator.resumeWork({ workKind: 'key_backfill', workKey: PARENT_KEY, revision: paused.work.revision });
      for (let check = 0; check < 20 && requestRerun.mock.calls.length === 0; check += 1) await coordinator.checkNow();
      expect(requestRerun.mock.calls).toEqual([['cleared']]);
      expect(reasons.at(-1)).toEqual([]);
      const status = coordinator.getStatus();
      expect(status).toMatchObject({ state: 'ready', progress: { stepsComplete: 1 } });
      expect(status.steps[0]).toMatchObject({ id: 'reconcile', status: 'complete', progress: { done: 20, total: 20 } });
      coordinator.stop();
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('the restricted runtime role', () => {
  let name, role, owner, pool;
  const hex = () => randomUUID().replaceAll('-', '');
  function identifier(value, pattern) {
    if (!pattern.test(value)) throw new Error('unowned_fixture_identifier');
    return `"${value}"`;
  }
  const database = () => identifier(name, /^cf_reconcile_[a-f0-9]{32}$/);
  const roleName = () => identifier(role, /^cf_reconcile_rt_[a-f0-9]{20}$/);

  /** A connection acting as the runtime role, as `cf_runtime` would connect. */
  async function asRuntime() {
    const client = await pool.connect();
    await client.query(`SET ROLE ${roleName()}`);
    return client;
  }

  beforeAll(async () => {
    const runtime = readRuntime();
    name = `cf_reconcile_${hex()}`;
    role = `cf_reconcile_rt_${hex().slice(0, 20)}`;
    owner = runtime.user;
    await getPool().query(`CREATE DATABASE ${database()} TEMPLATE template0`);
    await getPool().query(`CREATE ROLE ${roleName()} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`);
    pool = new ReconnectingPool({ host: runtime.host, port: runtime.port, database: name, user: runtime.user, password: runtime.password, max: 4 });
    // The grants the embedded identity setup gives cf_runtime: schema usage, no CREATE, and
    // DML on every table the maintenance owner creates later, by default privileges.
    await pool.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC;
      GRANT USAGE ON SCHEMA public TO ${roleName()};
      ALTER DEFAULT PRIVILEGES FOR ROLE ${identifier(owner, /^[a-z_][a-z0-9_]{0,62}$/)} IN SCHEMA public
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${roleName()};
      ALTER DEFAULT PRIVILEGES FOR ROLE ${identifier(owner, /^[a-z_][a-z0-9_]{0,62}$/)} IN SCHEMA public
        GRANT USAGE, SELECT ON SEQUENCES TO ${roleName()}`);
    // Then the schema as maintenance builds it: ledger, constructor, restore gate, work table.
    await pool.query(`CREATE TABLE schema_migrations (id SERIAL PRIMARY KEY, filename VARCHAR(255) UNIQUE NOT NULL, applied_at TIMESTAMP DEFAULT NOW())`);
    await pool.query(CONSTRUCTOR_SQL);
    await pool.query(`CREATE TABLE policy_native_intent_reconciliation_restore_gates (gate_id smallint PRIMARY KEY,
      gate_state varchar(40) NOT NULL, reason_id varchar(80) NOT NULL);
      INSERT INTO policy_native_intent_reconciliation_restore_gates VALUES (1, 'ready', 'fixture_ready')`);
    await pool.query(WORK_SQL);
    await pool.query(`INSERT INTO schema_migrations (filename) VALUES
      ('20261222_120000_add_backfill_uuidv7_constructor.sql'), ('20261222_120100_add_schema_upgrade_work.sql')`);
    await pool.query(FIXTURE_DDL);
    await pool.query(`INSERT INTO ${PARENT} (created_at) SELECT timestamptz '2026-01-01Z' + g * interval '1 millisecond' FROM generate_series(1, 7) g`);
    await pool.query(`INSERT INTO ${CHILD} (parent_id) VALUES (1), (2), (NULL)`);
    await expandWork(pool);
  });

  afterAll(async () => {
    await pool?.end();
    // Only the generated, validated fixture database and role created above are removed.
    if (name) await getPool().query(`DROP DATABASE IF EXISTS ${database()} WITH (FORCE)`);
    if (role) await getPool().query(`DROP ROLE IF EXISTS ${roleName()}`);
  });

  test('every reconciler, status, action and assessment statement runs as a non-owner without CREATE', async () => {
    const client = await asRuntime();
    try {
      const { rows: [identity] } = await client.query(`SELECT current_user AS who,
        has_schema_privilege(current_user, 'public', 'CREATE') AS can_create,
        has_table_privilege(current_user, 'public.schema_upgrade_work', 'SELECT') AS can_select,
        has_table_privilege(current_user, 'public.schema_upgrade_work', 'INSERT') AS can_insert,
        has_table_privilege(current_user, 'public.schema_upgrade_work', 'UPDATE') AS can_update,
        has_table_privilege(current_user, 'public.schema_upgrade_work', 'TRUNCATE') AS can_truncate`);
      expect(identity).toEqual({ who: role, can_create: false, can_select: true, can_insert: true, can_update: true, can_truncate: false });
      // The role is restricted: it cannot change the table it uses.
      await expect(client.query('TRUNCATE public.schema_upgrade_work')).rejects.toMatchObject({ code: '42501' });
      await expect(client.query('ALTER TABLE public.schema_upgrade_work ADD COLUMN extra integer')).rejects.toMatchObject({ code: '42501' });

      const query = (...args) => client.query(...args);
      const worker = createReconcileWorker({ registry: REGISTRY, fence: 'shared', bounds: SMALL, logger: quiet });
      await runUntilSettled(worker, { query });
      expect((await client.query(`SELECT count(*)::int AS missing FROM ${PARENT} WHERE uid IS NULL`)).rows[0].missing).toBe(0);
      expect((await client.query(`SELECT status FROM public.schema_upgrade_work ORDER BY work_kind`)).rows)
        .toEqual([{ status: 'complete' }, { status: 'complete' }]);

      const runtimeDatabase = {
        query,
        async withTransaction(fn) {
          await client.query('BEGIN');
          try {
            const value = await fn(client);
            await client.query('COMMIT');
            return value;
          } catch (error) {
            await client.query('ROLLBACK');
            throw error;
          }
        },
      };
      const listed = await readUpgradeWork({ database: runtimeDatabase, registry: REGISTRY });
      expect(listed.map(row => row.status)).toEqual(['complete', 'complete']);
      await recordReconcileFailure({ query, enrolment: REFERENCE, reasonId: 'batch_failed' });
      const [, reference] = await readUpgradeWork({ database: runtimeDatabase, registry: REGISTRY });
      expect(reference.status).toBe('complete');

      await client.query(`UPDATE public.schema_upgrade_work SET status = 'running', completed_at = NULL, revision = revision + 1
        WHERE work_kind = 'reference_reconcile'`);
      const running = (await readUpgradeWork({ database: runtimeDatabase, registry: REGISTRY }))[1];
      const action = { workKind: 'reference_reconcile', workKey: CHILD_KEY, revision: running.revision };
      const paused = await setUpgradeWorkPaused({ database: runtimeDatabase, registry: REGISTRY, action, paused: true });
      expect(paused.outcome).toBe('changed');
      const resumed = await setUpgradeWorkPaused({ database: runtimeDatabase, registry: REGISTRY,
        action: { ...action, revision: paused.work.revision }, paused: false });
      expect(resumed.outcome).toBe('changed');

      // The hold assessment's reads, on a fresh runtime-role connection it destroys afterwards.
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'classifarr-reconcile-'));
      const contract = '20991231_000000_fixture_contract.sql';
      fs.writeFileSync(path.join(directory, contract),
        '-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0\n-- classifarr-migration: class=contract domain=fixture requires=reconcile:fixture,dump\nSELECT 1;\n');
      try {
        const files = ['20261222_120000_add_backfill_uuidv7_constructor.sql', '20261222_120100_add_schema_upgrade_work.sql', contract];
        const readDumpEvidence = async () => ({ status: 'none', readable: true, evidence: null, stale: null, dumps: [] });
        const assess = () => assessUpgradeHold({ database: { pool: { connect: asRuntime } }, registry: REGISTRY,
          runnerFactory: () => ({ getMigrationFiles: () => files, fs, path, migrationsDir: directory }),
          readServerVersion: async () => describeServerVersion(180004), readDumpEvidence });
        const result = await assess();
        expect(result).toMatchObject({ reasons: ['reconcile_incomplete', 'dump_required'], heldBefore: contract,
          postgres: describeServerVersion(180004), dump: { heldBefore: contract, domain: 'fixture' } });

        // The pre-contract backup's work row: created, changed and progressed by the runtime role.
        const identity = { workKey: contract, domain: 'fixture', ledgerDigest: result.dump.ledgerDigest, ledgerCount: result.dump.ledgerCount };
        const created = await ensurePreContractDumpWork(runtimeDatabase, identity);
        expect(created).toMatchObject({ workKind: 'pre_contract_dump', status: 'pending', revision: 0 });
        const failed = await changePreContractDumpWork(runtimeDatabase, { workKey: contract, revision: 0, from: ['pending'],
          change: () => ({ status: 'failed', reasonId: 'storage_unavailable', attempts: 0, resumeAfter: { ledgerDigest: identity.ledgerDigest } }) });
        expect(failed).toMatchObject({ outcome: 'changed', work: { status: 'failed', reasonId: 'storage_unavailable', revision: 1 } });
        expect(await savePreContractDumpProgress(runtimeDatabase, { workKey: contract, revision: 1,
          resumeAfter: { ledgerDigest: identity.ledgerDigest, availableBytes: 10 } })).toMatchObject({ revision: 1, availableBytes: 10 });
        expect((await assess()).reasons).toEqual(['reconcile_incomplete', 'dump_unavailable']);
        // The reconcile work list does not show the backup row.
        expect((await readUpgradeWork({ database: runtimeDatabase, registry: REGISTRY })).map(row => row.workKind))
          .toEqual(['key_backfill', 'reference_reconcile']);
        const complete = await changePreContractDumpWork(runtimeDatabase, { workKey: contract, revision: 1, from: ['failed'],
          change: () => ({ status: 'complete', reasonId: null, attempts: 0, resumeAfter: { ledgerDigest: identity.ledgerDigest, evidence: 'dump' } }) });
        expect(complete.work).toMatchObject({ status: 'complete', completedAt: expect.any(String) });
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    } finally {
      await client.query('RESET ROLE');
      client.release();
    }
  });
});
