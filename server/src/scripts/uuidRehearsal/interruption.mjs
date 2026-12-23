/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import fs from 'node:fs';
import { createMigrationRunner } from '../../config/migrations.mjs';
import { createContractGate } from '../../services/contractGate.mjs';
import { parseToolVersion } from '../../services/preContractDump/readiness.mjs';
import { UUID_RECONCILE_REGISTRY } from '../../services/uuidReconcile/registry.mjs';
import { normalizeCatalogDump } from '../schemaReleaseReplay.mjs';
import { connectTolerant, poolDbClient } from './rehearsalContainer.mjs';
import { REHEARSAL_MIGRATIONS_DIR, createRehearsalEvidenceReader, filteredMigrationFileSystem, memoryMigrationFileSystem,
  migrateToCompletion, readPackagedMigration, reconcileToCompletion } from './migrationStep.mjs';
import { BOUNDARY_LOCK_KEY, GATED_CONTRACT, GATED_CONTRACT_STATEMENTS, GATED_REBUILD, GATED_REBUILD_STATEMENTS, GATED_REGISTRY,
  contractWithBoundaryWait, gatedFixtureFiles, rebuildWithBoundaryWait } from './gatedFixtures.mjs';

/**
 * Interrupted migrations. (a) Every pending file is started and its session terminated at a
 * seeded random point (before its SQL, while its SQL runs, before its ledger row, or before
 * its commit); the ledger and catalog must be unchanged, the rerun must apply it, and the
 * final ledger and catalog must equal the uninterrupted run's. (b) The test-only gated files (a
 * contract and a rebuild) are each terminated at every statement boundary: a wait on an
 * advisory lock is placed at the boundary, and the session is terminated once it is seen
 * waiting there.
 */

export const KILL_POINTS = Object.freeze(['before_sql', 'during_sql', 'before_ledger', 'before_commit']);
const LEDGER_INSERT = 'INSERT INTO schema_migrations (filename)';
const WAIT_LIMIT_MS = 15_000;

/** A small seeded generator (mulberry32) so a drill's kill points can be replayed from the receipt's seed. */
export function seededRandom(seed) {
  let state = Number(seed) >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** The first differing line of two normalized catalog dumps, or null when they match. */
export function catalogDifference(left, right) {
  const a = normalizeCatalogDump(left).split('\n');
  const b = normalizeCatalogDump(right).split('\n');
  const index = a.findIndex((line, position) => line !== b[position]);
  if (index === -1 && a.length === b.length) return null;
  const line = index === -1 ? Math.min(a.length, b.length) : index;
  return { line: line + 1, left: (a[line] ?? '<end>').slice(0, 240), right: (b[line] ?? '<end>').slice(0, 240) };
}

async function terminateBackend(adminPool, pid) {
  const { rows } = await adminPool.query('SELECT pg_terminate_backend($1, 5000) AS terminated', [pid]);
  return rows[0]?.terminated === true;
}

/**
 * A runner `dbClient` that terminates its own session once, at `point`, inside the
 * transaction that applies `target`. `record` receives what happened.
 */
export function interruptingDbClient({ pool, adminPool, sql, point, delayMs, record }) {
  if (!KILL_POINTS.includes(point)) throw new Error('Unknown interruption point');
  Object.assign(record, { point, delayMs, actualPoint: null, terminated: false });
  let armed = true;
  let pendingPoint = point;

  return {
    query: (...args) => pool.query(...args),
    withTransaction: async fn => {
      const client = await connectTolerant(pool);
      let broken = false;
      let sawTarget = false;
      let pid = null;
      const backendPid = async () => (pid ??= (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
      const kill = async actual => {
        armed = false;
        record.actualPoint = actual;
        record.terminated = await terminateBackend(adminPool, await backendPid());
      };
      const query = async (text, params) => {
        if (armed && text === sql) {
          sawTarget = true;
          if (pendingPoint === 'before_sql') {
            await kill('before_sql');
            return client.query(text, params);
          }
          if (pendingPoint === 'during_sql') {
            await backendPid();
            let settled = false;
            let killing = null;
            const running = client.query(text, params).finally(() => { settled = true; });
            const timer = setTimeout(() => {
              if (!settled && armed) killing = kill('during_sql').catch(() => {}); // swallow-error: the record keeps terminated as false.
            }, delayMs);
            try {
              return await running;
            } finally {
              clearTimeout(timer);
              // The SQL can finish while the session is being ended: wait for that, or the attempt could commit first.
              await killing;
              // The SQL finished before the timer: interrupt at the ledger row instead.
              if (armed) pendingPoint = 'before_ledger';
            }
          }
        }
        if (armed && sawTarget && pendingPoint === 'before_ledger' && typeof text === 'string' && text.startsWith(LEDGER_INSERT)) {
          await kill('before_ledger');
        }
        return client.query(text, params);
      };
      const wrapped = new Proxy(client, {
        get: (object, property) => (property === 'query' ? query : Reflect.get(object, property, object)),
      });
      try {
        await client.query('BEGIN');
        const result = await fn(wrapped);
        if (armed && sawTarget && pendingPoint === 'before_commit') await kill('before_commit');
        await client.query('COMMIT');
        return result;
      } catch (error) {
        broken = true;
        try {
          await client.query('ROLLBACK');
        } catch {
          // The session was terminated; there is nothing to roll back on it.
        }
        throw error;
      } finally {
        client.release(broken || pid !== null ? true : undefined);
      }
    },
  };
}

async function readLedger(pool) {
  return (await pool.query('SELECT filename FROM schema_migrations ORDER BY filename')).rows.map(row => row.filename);
}

const sameList = (left, right) => left.length === right.length && left.every((value, index) => value === right[index]);

/**
 * (a) On `database` (the restored pre-migration copy): each pending file in order is
 * interrupted once and rerun. `expected` is the uninterrupted run's `{ ledger, catalog }`.
 */
export async function runPendingFileInterruptions({ handle, database, baseline, pending, durations = new Map(), seed,
  readEvidence, expected, registry = UUID_RECONCILE_REGISTRY, fileSystem = fs }) {
  const random = seededRandom(seed);
  const pool = handle.pool(database);
  const files = [];
  const findings = [];
  try {
    const applied = [...baseline];
    for (const migration of pending) {
      applied.push(migration);
      const view = filteredMigrationFileSystem(applied, fileSystem);
      const sql = readPackagedMigration(migration, fileSystem);
      const point = KILL_POINTS[Math.floor(random() * KILL_POINTS.length)];
      const delayMs = Math.max(1, Math.round(random() * Math.max(1, durations.get(migration) ?? 1)));
      const ledgerBefore = await readLedger(pool);
      const catalogBefore = await handle.dumpCatalog(database);
      const record = {};
      let attempt;
      try {
        const runner = createMigrationRunner({ fileSystem: view, returnHeldOutcome: true, env: { MIGRATIONS_DIR: REHEARSAL_MIGRATIONS_DIR },
          dbClient: interruptingDbClient({ pool, adminPool: handle.adminPool, sql, point, delayMs, record }),
          contractGate: createContractGate({ registry, readEvidence, backoffMs: [0, 0] }) });
        const outcome = await runner.run();
        attempt = outcome?.status === 'held' ? `held:${outcome.reasons.join(',')}` : 'completed';
      } catch (error) {
        attempt = `failed:${String(error?.message ?? error)}`.slice(0, 400);
      }
      const ledgerUnchanged = sameList(await readLedger(pool), ledgerBefore);
      const catalogDiff = catalogDifference(await handle.dumpCatalog(database), catalogBefore);
      const rerun = await migrateToCompletion({ dbClient: poolDbClient(pool), pool, fileSystem: view, registry, readEvidence });
      const recovered = (await readLedger(pool)).includes(migration);
      const entry = { migration, point, actualPoint: record.actualPoint, delayMs, terminated: record.terminated, attempt,
        ledgerUnchanged, catalogUnchanged: catalogDiff === null, recovered, rerunRounds: rerun.rounds };
      files.push(entry);
      if (!record.terminated) findings.push(`${migration}: the session was not terminated`);
      if (attempt === 'completed') findings.push(`${migration}: the interrupted attempt reported success`);
      if (!ledgerUnchanged) findings.push(`${migration}: the interrupted attempt changed the ledger`);
      if (catalogDiff) findings.push(`${migration}: the interrupted attempt changed the catalog at line ${catalogDiff.line}`);
      if (!recovered) findings.push(`${migration}: the rerun did not apply it`);
    }
    const ledger = await readLedger(pool);
    const catalogDiff = catalogDifference(await handle.dumpCatalog(database), expected.catalog);
    const ledgerConverged = sameList(ledger, expected.ledger);
    if (!ledgerConverged) findings.push('The interrupted run\'s ledger differs from the uninterrupted run\'s');
    if (catalogDiff) findings.push(`The interrupted run's catalog differs from the uninterrupted run's at line ${catalogDiff.line}: ${catalogDiff.left} | ${catalogDiff.right}`);
    return { seed, files, ledgerConverged, catalogConverged: catalogDiff === null, findings };
  } finally {
    await pool.end();
  }
}

async function waitForAdvisoryWaiter(pool, key, isDone) {
  const deadline = Date.now() + WAIT_LIMIT_MS;
  while (Date.now() < deadline) {
    const { rows } = await pool.query(`SELECT l.pid FROM pg_locks AS l JOIN pg_database AS d ON d.oid = l.database
      WHERE l.locktype = 'advisory' AND NOT l.granted AND d.datname = current_database()
        AND l.classid = 0 AND l.objid = $1 AND l.objsubid = 1`, [key]);
    if (rows[0]?.pid) return rows[0].pid;
    if (isDone()) return null;
    await new Promise(resolve => { setTimeout(resolve, 20); });
  }
  return null;
}

/** The container's pg_dump version as the backup manifest records it (`18.6`). */
export async function readPgDumpVersion(handle) {
  const parsed = parseToolVersion(String((await handle.exec(['pg_dump', '--version'])).output));
  if (!parsed) throw new Error('The rehearsal container did not report its pg_dump version');
  return parsed.version;
}

async function prepareLedgerOnly(handle, name) {
  await handle.createDatabase(name, { template: 'template0' });
  const pool = handle.pool(name);
  await pool.query(`CREATE TABLE schema_migrations (id SERIAL PRIMARY KEY,
    filename VARCHAR(255) UNIQUE NOT NULL, applied_at TIMESTAMP DEFAULT NOW())`);
  return pool;
}

const filesBefore = (files, target) => Object.fromEntries(Object.entries(files).filter(([name]) => name < target));

/**
 * (b) The test-only gated files, the contract and the rebuild, each terminated at every statement
 * boundary. Returns one entry per boundary and whether each converged to the uninterrupted reference.
 */
export async function runGatedBoundaryInterruptions({ handle, prefix }) {
  const files = gatedFixtureFiles();
  const ready = `${prefix}_gated_ready`;
  const readyRebuild = `${prefix}_gated_ready_rebuild`;
  const reference = `${prefix}_gated_reference`;
  const findings = [];
  const boundaries = [];
  const rebuildBoundaries = [];
  const created = [];
  try {
    created.push(ready);
    let pool = await prepareLedgerOnly(handle, ready);
    try {
      await migrateToCompletion({ dbClient: poolDbClient(pool), pool, fileSystem: memoryMigrationFileSystem(filesBefore(files, GATED_CONTRACT)),
        registry: GATED_REGISTRY, readEvidence: async () => ({ status: 'none' }) });
      await reconcileToCompletion({ pool, registry: GATED_REGISTRY });
    } finally {
      await pool.end();
    }
    const dumpCreatedAt = new Date().toISOString();
    const dump = await handle.dumpDatabase(ready, 'gated_ready.dump');
    await handle.removeDump('gated_ready.dump');
    const serverVersionNum = Number((await handle.adminPool.query('SHOW server_version_num')).rows[0].server_version_num);
    const readEvidence = createRehearsalEvidenceReader({ serverVersionNum, pgDumpVersion: await readPgDumpVersion(handle),
      dump: { createdAt: dumpCreatedAt, completedAt: new Date().toISOString(), bytes: dump.bytes, sha256: dump.sha256,
        databaseBytes: await handle.databaseBytes(ready), tableDataEntries: dump.tableDataEntries } });

    created.push(reference);
    await handle.createDatabase(reference, { template: ready });
    pool = handle.pool(reference);
    let expected;
    try {
      await migrateToCompletion({ dbClient: poolDbClient(pool), pool, fileSystem: memoryMigrationFileSystem(files),
        registry: GATED_REGISTRY, readEvidence });
      expected = { ledger: await readLedger(pool), catalog: await handle.dumpCatalog(reference) };
    } finally {
      await pool.end();
    }
    if (!expected.ledger.includes(GATED_CONTRACT)) throw new Error('The uninterrupted gated reference did not apply its contract file');
    if (!expected.ledger.includes(GATED_REBUILD)) throw new Error('The uninterrupted gated reference did not apply its rebuild file');

    const contract = { file: GATED_CONTRACT, label: 'contract', variant: contractWithBoundaryWait };
    for (let boundary = 0; boundary <= GATED_CONTRACT_STATEMENTS.length; boundary += 1) {
      const name = `${prefix}_gated_b${boundary}`;
      created.push(name);
      await handle.createDatabase(name, { template: ready });
      boundaries.push(await interruptAtBoundary({ handle, name, boundary, files, target: contract, readEvidence, expected, findings }));
      await handle.dropDatabase(name);
    }

    // The rebuild runs after the contract: its starting point has every earlier file applied.
    created.push(readyRebuild);
    await handle.createDatabase(readyRebuild, { template: ready });
    pool = handle.pool(readyRebuild);
    try {
      await migrateToCompletion({ dbClient: poolDbClient(pool), pool, fileSystem: memoryMigrationFileSystem(filesBefore(files, GATED_REBUILD)),
        registry: GATED_REGISTRY, readEvidence });
    } finally {
      await pool.end();
    }
    const rebuild = { file: GATED_REBUILD, label: 'rebuild', variant: rebuildWithBoundaryWait };
    for (let boundary = 0; boundary <= GATED_REBUILD_STATEMENTS.length; boundary += 1) {
      const name = `${prefix}_gated_r${boundary}`;
      created.push(name);
      await handle.createDatabase(name, { template: readyRebuild });
      rebuildBoundaries.push(await interruptAtBoundary({ handle, name, boundary, files, target: rebuild, readEvidence, expected, findings }));
      await handle.dropDatabase(name);
    }
    return { contract: GATED_CONTRACT, statements: GATED_CONTRACT_STATEMENTS.length, boundaries,
      rebuild: { file: GATED_REBUILD, statements: GATED_REBUILD_STATEMENTS.length, boundaries: rebuildBoundaries }, findings };
  } finally {
    for (const name of created.reverse()) {
      try {
        await handle.dropDatabase(name);
      } catch {
        // Stopping the container removes anything left behind.
      }
    }
  }
}

async function interruptAtBoundary({ handle, name, boundary, files, target, readEvidence, expected, findings }) {
  const pool = handle.pool(name, { max: 6 });
  const holder = await connectTolerant(pool);
  const label = `${target.label} boundary ${boundary}`;
  try {
    const ledgerBefore = await readLedger(pool);
    const catalogBefore = await handle.dumpCatalog(name);
    await holder.query('SELECT pg_advisory_lock($1)', [BOUNDARY_LOCK_KEY]);
    const variant = { ...files, [target.file]: target.variant(boundary) };
    let done = false;
    const run = createMigrationRunner({ dbClient: poolDbClient(pool), fileSystem: memoryMigrationFileSystem(variant),
      returnHeldOutcome: true, contractGate: createContractGate({ registry: GATED_REGISTRY, readEvidence, backoffMs: [0, 0] }) })
      .run().then(outcome => ({ outcome }), error => ({ error })).finally(() => { done = true; });
    const pid = await waitForAdvisoryWaiter(pool, BOUNDARY_LOCK_KEY, () => done);
    const terminated = pid ? await terminateBackend(handle.adminPool, pid) : false;
    const result = await run;
    await holder.query('SELECT pg_advisory_unlock($1)', [BOUNDARY_LOCK_KEY]);
    const reasons = result.outcome?.status === 'held' ? [...result.outcome.reasons] : [];
    const ledgerUnchanged = sameList(await readLedger(pool), ledgerBefore);
    const catalogDiff = catalogDifference(await handle.dumpCatalog(name), catalogBefore);
    const gate = (await pool.query(`SELECT status, reason_id, resume_after->>'failure' AS failure FROM schema_upgrade_work
      WHERE work_kind = 'contract_gate' AND work_key = $1`, [target.file])).rows[0] ?? null;
    await migrateToCompletion({ dbClient: poolDbClient(pool), pool, fileSystem: memoryMigrationFileSystem(files),
      registry: GATED_REGISTRY, readEvidence });
    const ledgerConverged = sameList(await readLedger(pool), expected.ledger);
    const convergedDiff = catalogDifference(await handle.dumpCatalog(name), expected.catalog);
    if (!terminated) findings.push(`${label}: the session was not seen waiting at the boundary`);
    if (!reasons.includes('contract_attempt_failed')) findings.push(`${label}: the interrupted attempt was not held as a failed attempt`);
    if (!ledgerUnchanged) findings.push(`${label}: the interrupted attempt changed the ledger`);
    if (catalogDiff) findings.push(`${label}: the interrupted attempt changed the catalog at line ${catalogDiff.line}`);
    if (gate?.failure !== 'connection_lost') findings.push(`${label}: the gate saved ${gate?.failure ?? 'nothing'} instead of a lost connection`);
    if (!ledgerConverged) findings.push(`${label}: the rerun ledger differs from the uninterrupted reference`);
    if (convergedDiff) findings.push(`${label}: the rerun catalog differs from the uninterrupted reference at line ${convergedDiff.line}`);
    return { boundary, terminated, held: reasons, gateFailure: gate?.failure ?? null, ledgerUnchanged,
      catalogUnchanged: catalogDiff === null, ledgerConverged, catalogConverged: convergedDiff === null };
  } finally {
    holder.release(true);
    await pool.end();
  }
}
