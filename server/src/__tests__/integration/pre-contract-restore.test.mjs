/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { createMigrationRunner } from '../../config/migrations.mjs';
import { createContractGate } from '../../services/contractGate.mjs';
import { assertKnownMigrations } from '../../services/databaseSchemaReadiness.mjs';
import { createPreContractDumpDriver } from '../../services/preContractDump/driver.mjs';
import { computeLedgerDigest, readPreContractEvidence } from '../../services/preContractDump/manifest.mjs';
import { createPreContractStorage } from '../../services/preContractDump/storage.mjs';
import { createPreContractRestoreDriver } from '../../services/preContractRestore/driver.mjs';
import { changeRestoreWork } from '../../services/preContractRestore/workRow.mjs';
import { createReconcileRegistry } from '../../services/uuidReconcile/registry.mjs';
import { preparePinnedReleaseExtensions, readPinnedReleaseSchema } from '../../scripts/pinnedReleaseSchema.mjs';
import { catalogDifference } from '../../scripts/uuidRehearsal/interruption.mjs';
import { migrateToCompletion, REHEARSAL_MIGRATIONS_DIR } from '../../scripts/uuidRehearsal/migrationStep.mjs';
import { poolDbClient, startRehearsalContainer } from '../../scripts/uuidRehearsal/rehearsalContainer.mjs';
import { rehearsalBackupTools, rehearsalRestorePipeline, replayRestoreInput } from './helpers/rehearsalBackupTools.mjs';

/*
 * The pre-update backup restore with the real tools, in a disposable PostgreSQL 18 container
 * built from the pinned published release. A test-only release rebuilds a table (emptied and
 * re-keyed); the real backup driver takes the backup it needs, the update applies, and
 * upgrade maintenance's restore driver puts the backup back through the application's own
 * pipeline (pg_restore writing SQL into one psql transaction that first drops and recreates
 * `public`). First a role the backup's policy needs is gone, so the replay fails late inside its
 * transaction: the database is exactly as it was and the request is saved as failed. Then a
 * retry restores it, over a view created after the backup that depends on the replaced table and
 * with a changed collation version, which psql warns about when it connects:
 * the ledger, schema, rows, pgvector data and the schema's access list are the backup's, the
 * release before accepts it, and the update waits for an administrator. Then psql gets that
 * restore's own input again, cut off where Classifarr could have died: nothing is committed.
 * Every PostgreSQL tool runs inside the container.
 */

const LICENCE = '-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0';
const program = (header, sql) => `${LICENCE}\n-- classifarr-migration: ${header}\n${sql}\n`;
const BASE = '20990101_000500_restore_fixture_base.sql';
const REBUILD = '20990101_000600_restore_fixture_rebuild.sql';
const DOMAIN = 'restore_fixture';
const FILES = Object.freeze({
  [BASE]: program('class=additive', `CREATE TABLE restore_fixture_item (id bigserial PRIMARY KEY, note text NOT NULL, embedding vector(3));
CREATE INDEX restore_fixture_item_embedding_idx ON restore_fixture_item USING hnsw (embedding vector_l2_ops);
CREATE INDEX restore_fixture_item_note_idx ON restore_fixture_item USING gin (note gin_trgm_ops);`),
  [REBUILD]: program(`class=rebuild domain=${DOMAIN}`, `TRUNCATE restore_fixture_item;
ALTER TABLE restore_fixture_item ALTER COLUMN id DROP DEFAULT;
ALTER TABLE restore_fixture_item ALTER COLUMN id TYPE uuid USING NULL::uuid;
ALTER TABLE restore_fixture_item ALTER COLUMN id SET DEFAULT uuidv7();
DROP SEQUENCE restore_fixture_item_id_seq;`),
});
const PACKAGED = fs.readdirSync(REHEARSAL_MIGRATIONS_DIR).filter(name => name.endsWith('.sql'));
const NO_LOG = Object.freeze({ info() {}, warn() {}, error() {}, debug() {} });
const DATABASE = 'uuid_rehearsal_restore_main';

function releaseFiles(extra) {
  const names = [...PACKAGED, ...extra];
  return {
    existsSync: target => fs.existsSync(target),
    readdirSync: () => names,
    readFileSync: (file, ...rest) => {
      const name = String(file).split(/[\\/]/).at(-1);
      return Object.hasOwn(FILES, name) ? FILES[name] : fs.readFileSync(file, ...rest);
    },
  };
}

const ledger = async pool => (await pool.query('SELECT filename FROM schema_migrations ORDER BY filename')).rows.map(row => row.filename);
/** Extensions with their version and schema. */
const extensions = async pool => (await pool.query(`SELECT e.extname, e.extversion, n.nspname FROM pg_extension e
  JOIN pg_namespace n ON n.oid = e.extnamespace ORDER BY e.extname`)).rows;
/** The public schema's owner, access list and comment. */
const publicSchema = async pool => (await pool.query(`SELECT pg_get_userbyid(n.nspowner) AS owner, obj_description(n.oid, 'pg_namespace') AS comment,
  ARRAY(SELECT a::text FROM unnest(n.nspacl) a ORDER BY 1) AS acl FROM pg_namespace n WHERE n.nspname = 'public'`)).rows[0];
/**
 * The three nearest vectors, through the HNSW index. The query point is off-grid so no two
 * rows are equally near (items 2 and 4 tie at [3,6,3]) and the order is fixed.
 */
const nearest = async pool => {
  const client = await pool.connect();
  try {
    await client.query('SET enable_seqscan = off');
    return (await client.query(`SELECT id, note, embedding::text AS embedding FROM restore_fixture_item
      ORDER BY embedding <-> '[3,6,2.9]' LIMIT 3`)).rows;
  } finally {
    client.release(true);
  }
};
const items = async pool => (await pool.query(`SELECT count(*)::int AS rows, (SELECT format_type(atttypid, atttypmod) FROM pg_attribute
  WHERE attrelid = 'restore_fixture_item'::regclass AND attname = 'id') AS type FROM restore_fixture_item`)).rows[0];

describe('the pre-update backup restore with the real tools', () => {
  let handle, pool, root, storage, driver;
  const state = {};
  const run = extra => createMigrationRunner({ dbClient: poolDbClient(pool), env: { MIGRATIONS_DIR: REHEARSAL_MIGRATIONS_DIR },
    fileSystem: releaseFiles(extra), returnHeldOutcome: true, contractGate: createContractGate({ registry: createReconcileRegistry([]),
      backoffMs: [0, 0], readEvidence: evidence => readPreContractEvidence({ storage, ...evidence }) }) }).run();
  const restoreRow = async dumpId => (await pool.query(`SELECT status, reason_id, resume_after FROM schema_upgrade_work
    WHERE work_kind = 'pre_contract_restore' AND work_key = $1`, [dumpId])).rows[0];
  const gateRow = async () => (await pool.query(`SELECT status, reason_id FROM schema_upgrade_work
    WHERE work_kind = 'contract_gate' AND work_key = $1`, [REBUILD])).rows[0];
  async function settle() {
    for (let waited = 0; driver.isRunning(); waited += 100) {
      if (waited > 240_000) throw new Error('The restore did not finish in time');
      await new Promise(resolve => { setTimeout(resolve, 100); });
    }
  }

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-restore-'));
    storage = createPreContractStorage({ root: path.join(root, 'schema-upgrade-backups') });
    handle = await startRehearsalContainer();
    await handle.createDatabase(DATABASE, { template: 'template0' });
    pool = handle.pool(DATABASE);
    await preparePinnedReleaseExtensions(pool);
    await pool.query(readPinnedReleaseSchema());
    driver = createPreContractRestoreDriver({ database: { ...poolDbClient(pool), pool }, storage, platform: 'linux',
      run: rehearsalBackupTools(handle), canExecute: async () => {}, runPipeline: rehearsalRestorePipeline(handle, { onApply: applied => { state.applied = applied; } }), releaseMap: () => null, logger: NO_LOG,
      sleep: async () => {},
      runnerFactory: () => createMigrationRunner({ env: { MIGRATIONS_DIR: REHEARSAL_MIGRATIONS_DIR }, fileSystem: releaseFiles([BASE, REBUILD]) }) });
  }, 300_000);

  afterAll(async () => {
    await driver?.stop();
    await handle?.stop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }, 120_000);

  test('the release before, a backup for the rebuild, then the rebuild applies', async () => {
    await migrateToCompletion({ dbClient: poolDbClient(pool), pool, fileSystem: releaseFiles([BASE]), registry: createReconcileRegistry([]) });
    // A policy for a role: the backup can only be replayed while the role exists.
    await pool.query('CREATE ROLE restore_fixture_reader NOLOGIN');
    await pool.query('CREATE POLICY restore_fixture_policy ON restore_fixture_item TO restore_fixture_reader USING (true)');
    await pool.query(`INSERT INTO restore_fixture_item (note, embedding)
      SELECT 'item ' || g, ('['  || g || ',' || (g * 2) || ',' || (g % 5) || ']')::vector FROM generate_series(1, 25) AS g`);
    expect(await run([BASE, REBUILD])).toMatchObject({ status: 'held', heldBefore: REBUILD, reasons: ['dump_required'] });
    const current = await ledger(pool);
    const dump = createPreContractDumpDriver({ database: { ...poolDbClient(pool), pool }, storage, platform: 'linux',
      run: rehearsalBackupTools(handle), canExecute: async () => {}, statfs: async () => ({ bavail: 1e12, bsize: 1 }), logger: NO_LOG });
    const target = { heldBefore: REBUILD, domain: DOMAIN, ledgerDigest: computeLedgerDigest(current), ledgerCount: current.length,
      evidence: { status: 'missing', evidence: null } };
    await dump.refresh(target);
    expect(await dump.runIfDue(target)).toMatchObject({ ran: true, outcome: 'complete' });
    state.before = { ledger: current, catalog: await handle.dumpCatalog(DATABASE), items: await items(pool), extensions: await extensions(pool),
      schema: await publicSchema(pool), vectors: await nearest(pool) };
    expect(state.before.extensions.map(row => row.extname)).toEqual(expect.arrayContaining(['vector', 'pg_trgm', 'intarray']));
    expect(state.before.vectors).toHaveLength(3);
    expect(state.before.items).toEqual({ rows: 25, type: 'bigint' });

    expect(await run([BASE, REBUILD])).toMatchObject({ applied: 1 });
    expect(await items(pool)).toEqual({ rows: 0, type: 'uuid' });
    state.after = { ledger: await ledger(pool), catalog: await handle.dumpCatalog(DATABASE) };
    expect(state.after.ledger.at(-1)).toBe(REBUILD);
  }, 300_000);

  test('a restore that fails inside its transaction leaves the database exactly as it was', async () => {
    // The role the backup's policy names is gone: the replay fails late, after public was dropped and mostly rebuilt.
    await pool.query('DROP POLICY restore_fixture_policy ON restore_fixture_item');
    await pool.query('DROP ROLE restore_fixture_reader');
    // A view created after the backup that depends on the table the backup replaces.
    await pool.query('CREATE VIEW restore_fixture_dependent AS SELECT id FROM restore_fixture_item');
    const blocked = await handle.dumpCatalog(DATABASE);
    const schemaBefore = await publicSchema(pool);
    const extensionsBefore = await extensions(pool);
    await driver.refresh({ heldBefore: null }, { force: true });
    const [candidate] = driver.status().candidates;
    expect(candidate).toMatchObject({ heldBefore: REBUILD, ledgerDigest: computeLedgerDigest(state.before.ledger) });
    state.dumpId = candidate.dumpId;
    expect((await driver.start({ workKind: 'pre_contract_restore', workKey: state.dumpId, revision: 0,
      confirmation: state.dumpId.slice(-8) }, { userId: '1', username: 'fixture' })).outcome).toBe('changed');
    await settle();

    expect(await ledger(pool)).toEqual(state.after.ledger);
    expect(catalogDifference(await handle.dumpCatalog(DATABASE), blocked)).toBeNull();
    expect(await items(pool)).toEqual({ rows: 0, type: 'uuid' });
    expect(await publicSchema(pool)).toEqual(schemaBefore);
    expect(await extensions(pool)).toEqual(extensionsBefore);
    expect(await restoreRow(state.dumpId)).toMatchObject({ status: 'failed', reason_id: 'restore_failed',
      resume_after: expect.objectContaining({ failedPhase: 'restore', origin: 'upgrade' }) });
    expect(await gateRow()).toMatchObject({ status: 'complete' });
    expect(driver.blocking()).toBe(false);
    expect(fs.readdirSync(storage.root).filter(name => name.includes('.restore'))).toEqual([]);
    // No connection of the restore is left behind.
    expect((await pool.query("SELECT count(*)::int AS left FROM pg_stat_activity WHERE application_name = 'classifarr-pre-contract-restore'"))
      .rows[0].left).toBe(0);
  }, 300_000);

  test('a retry restores the backup: its ledger, schema and rows; the release before accepts it and the update waits', async () => {
    await pool.query('CREATE ROLE restore_fixture_reader NOLOGIN');
    // As after a move to another operating system: psql now warns on stderr when it connects.
    const collation = (await pool.query('SELECT datcollversion AS version FROM pg_database WHERE datname = current_database()')).rows[0].version;
    expect(collation).toEqual(expect.any(String));
    await pool.query("UPDATE pg_database SET datcollversion = '1.0' WHERE datname = current_database()");
    const saved = (await pool.query(`SELECT revision FROM schema_upgrade_work WHERE work_kind = 'pre_contract_restore' AND work_key = $1`,
      [state.dumpId])).rows[0];
    expect((await driver.start({ workKind: 'pre_contract_restore', workKey: state.dumpId, revision: Number(saved.revision),
      confirmation: state.dumpId.slice(-8) }, { userId: '1', username: 'fixture' })).outcome).toBe('changed');
    await settle();
    expect(driver.status().result).toMatchObject({ dumpId: state.dumpId, outcome: 'restored', recordsSaved: true });
    await pool.query('UPDATE pg_database SET datcollversion = $1 WHERE datname = current_database()', [collation]);

    expect(await ledger(pool)).toEqual(state.before.ledger);
    // The view created after the backup went with the old schema; the policy is back.
    expect(catalogDifference(await handle.dumpCatalog(DATABASE), state.before.catalog)).toBeNull();
    expect(await items(pool)).toEqual({ rows: 25, type: 'bigint' });
    // Extensions in public (pgvector among them) are created again, with the vectors, their index and the access list intact.
    expect(await extensions(pool)).toEqual(state.before.extensions);
    expect(await nearest(pool)).toEqual(state.before.vectors);
    expect(await publicSchema(pool)).toEqual(state.before.schema);
    expect(await gateRow()).toEqual({ status: 'cancelled', reason_id: 'operator_confirmation_required' });
    expect(await restoreRow(state.dumpId)).toMatchObject({ status: 'complete', reason_id: null,
      resume_after: expect.objectContaining({ heldBefore: REBUILD, recordsSaved: true, requestedBy: { userId: '1', username: 'fixture' } }) });

    const older = createMigrationRunner({ env: { MIGRATIONS_DIR: REHEARSAL_MIGRATIONS_DIR }, fileSystem: releaseFiles([BASE]) });
    const restored = await ledger(pool);
    expect(() => assertKnownMigrations(restored, older.getMigrationFiles())).not.toThrow();
    expect(await run([BASE])).toMatchObject({ applied: 0, total: state.before.ledger.length });
    expect(await run([BASE, REBUILD])).toMatchObject({ status: 'held', heldBefore: REBUILD, reasons: ['operator_confirmation_required'] });
  }, 300_000);

  test('input that stops before the end is never committed, wherever Classifarr died', async () => {
    const whole = Buffer.concat(state.applied.input).toString('utf8');
    const rows = whole.indexOf('COPY public.restore_fixture_item');
    const firstRow = whole.indexOf('\n', rows) + 1;
    expect(rows).toBeGreaterThan(0);
    // A row added since then shows whether the database was replaced.
    await pool.query("INSERT INTO restore_fixture_item (note, embedding) VALUES ('added later', '[1,1,1]')");
    const catalog = await handle.dumpCatalog(DATABASE);
    for (const [where, end] of [
      ['after the first statements', whole.indexOf('CREATE TABLE public.')],
      ['between two rows', whole.indexOf('\n', firstRow) + 1],
      ['inside a row', whole.indexOf('\n', firstRow) + 4],
      ['inside a statement', whole.indexOf('CREATE POLICY restore_fixture_policy') + 20],
      ['after the whole archive', whole.lastIndexOf('COMMIT;')],
    ]) {
      await replayRestoreInput(state.applied, whole.slice(0, end));
      expect({ where, ...await items(pool) }).toEqual({ where, rows: 26, type: 'bigint' });
      expect(catalogDifference(await handle.dumpCatalog(DATABASE), catalog)).toBeNull();
    }
    // The whole input does replace the database.
    expect(await replayRestoreInput(state.applied, whole)).toBe(0);
    expect(await items(pool)).toEqual({ rows: 25, type: 'bigint' });
  }, 300_000);

  test('two requests opened at the same moment: one is saved, the other is refused', async () => {
    const database = poolDbClient(pool);
    const [reopened, created] = ['pcd-20261213T100000Z-0a1b2c3d', 'pcd-20261212T100000Z-99aa88bb'];
    const change = (workKey, revision, from, status) => changeRestoreWork(database, { workKey, revision, from, create: true,
      // Both transactions are open together long enough for each to have looked for the other.
      change: async () => { await new Promise(resolve => { setTimeout(resolve, 400); }); return { status, reasonId: null, details: {} }; } });
    expect((await change(reopened, 0, [], 'cancelled')).outcome).toBe('changed');
    const outcomes = await Promise.all([change(reopened, 1, ['cancelled'], 'pending'), change(created, 0, [], 'pending')]);
    expect(outcomes.map(result => result.outcome).sort()).toEqual(['busy', 'changed']);
    expect((await pool.query(`SELECT count(*)::int AS open FROM schema_upgrade_work WHERE work_kind = 'pre_contract_restore'
      AND status IN ('pending', 'running', 'failed')`)).rows[0].open).toBe(1);
  }, 60_000);
});
