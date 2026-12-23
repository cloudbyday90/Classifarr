/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMigrationRunner } from '../../config/migrations.mjs';
import { createContractGate } from '../../services/contractGate.mjs';
import { createPreContractDumpDriver } from '../../services/preContractDump/driver.mjs';
import { computeLedgerDigest, readPreContractEvidence } from '../../services/preContractDump/manifest.mjs';
import { createPreContractStorage } from '../../services/preContractDump/storage.mjs';
import { createReconcileRegistry } from '../../services/uuidReconcile/registry.mjs';
import { lintProgramMigration, rebuildTablesFromManifest } from '../../../../scripts/migration-rules.mjs';
import { preparePinnedReleaseExtensions, readPinnedReleaseSchema } from '../../scripts/pinnedReleaseSchema.mjs';
import { readReferenceCatalog } from '../../scripts/referenceManifest/catalogQueries.mjs';
import { diffReferenceManifest, formatReferenceManifestDiff } from '../../scripts/referenceManifest/manifestDiff.mjs';
import { loadReferenceManifest, validateReferenceManifest } from '../../scripts/referenceManifest/manifestSchema.mjs';
import { compareEvidenceHashes, hashImmutableEvidence } from '../../scripts/uuidRehearsal/evidenceHashes.mjs';
import { catalogDifference, runPendingFileInterruptions } from '../../scripts/uuidRehearsal/interruption.mjs';
import { migrateToCompletion, REHEARSAL_MIGRATIONS_DIR, reconcileToCompletion } from '../../scripts/uuidRehearsal/migrationStep.mjs';
import { poolDbClient, startRehearsalContainer } from '../../scripts/uuidRehearsal/rehearsalContainer.mjs';
import { createPreContractRestoreDriver } from '../../services/preContractRestore/driver.mjs';
import { assertKnownMigrations } from '../../services/databaseSchemaReadiness.mjs';
import { rehearsalBackupTools, rehearsalRestorePipeline } from './helpers/rehearsalBackupTools.mjs';

/*
 * One key replacement, end to end, on test-only tables (never packaged) in a disposable
 * PostgreSQL 18 container built from the pinned published release: a parent and a child with
 * integer keys, a foreign key, a loose reference, a JSONB link and an immutable evidence
 * column. The real runner applies test-only expand and contract files with the real contract
 * gate. New writers fill the uid columns; an older writer leaves them NULL. The real
 * reconciler fills them, the real pre-contract backup driver takes and verifies a backup with
 * the container's own pg_dump and pg_restore, the contract applies, and the backup restores
 * into a second database equal to the state before the contract. A second database then
 * skips the release that carries the expand file: from the pinned release, the base, expand
 * and contract files are pending together in one run, and the update converges through the
 * same holds to the same schema. The interruption driver then kills each of the two files
 * once on a copy and checks it converges. Finally the in-app restore (upgrade maintenance's
 * restore driver, started as from the upgrade page) puts the kept backup back over the
 * contracted and the rebuilt databases: the ledger is the backup's again, the release before
 * accepts it, and the update waits for an administrator. Nothing here depends on the host platform: every
 * PostgreSQL tool runs inside the container.
 */

const LICENCE = '-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0';
const program = (header, sql) => `${LICENCE}\n-- classifarr-migration: ${header}\n${sql}\n`;
const BASE = '20990101_000050_drill_base.sql';
const EXPAND = '20990101_000100_drill_expand.sql';
const CONTRACT = '20990101_000200_drill_contract.sql';
const DOMAIN = 'drill';
const REBUILD_BASE = '20990101_000300_drill_rebuild_base.sql';
const REBUILD = '20990101_000400_drill_rebuild.sql';
const REBUILD_DOMAIN = 'drill_rebuild';

const FILES = Object.freeze({
  [BASE]: program('class=additive', `CREATE TABLE drill_parent (id bigserial PRIMARY KEY, name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE drill_child (id bigserial PRIMARY KEY, parent_id bigint NOT NULL REFERENCES drill_parent (id),
  loose_parent_id bigint, payload jsonb NOT NULL DEFAULT '{}'::jsonb, evidence text NOT NULL);`),
  [EXPAND]: program(`class=expand domain=${DOMAIN}`, `ALTER TABLE drill_parent ADD COLUMN uid uuid;
ALTER TABLE drill_parent ALTER COLUMN uid SET DEFAULT uuidv7();
CREATE UNIQUE INDEX drill_parent_uid_key ON drill_parent (uid);
ALTER TABLE drill_child ADD COLUMN parent_id_uid uuid;
ALTER TABLE drill_child ADD COLUMN loose_parent_id_uid uuid;
INSERT INTO public.schema_upgrade_work (work_kind, work_key, domain, backfill_ceiling, resume_after)
VALUES ('key_backfill', 'drill_parent.id', '${DOMAIN}', now() - interval '1 millisecond', '{"phase":"fill","sweep":0,"after":null}');`),
  [CONTRACT]: program(`class=contract domain=${DOMAIN}`, `DO $precondition$
DECLARE
  missing bigint;
BEGIN
  SELECT count(*) INTO missing FROM drill_parent WHERE uid IS NULL;
  IF missing > 0 THEN
    RAISE EXCEPTION 'contract_precondition_failed reference=drill_parent.id check=uid_missing count=%', missing USING ERRCODE = 'CF001';
  END IF;
  SELECT count(*) INTO missing FROM drill_child WHERE parent_id_uid IS NULL;
  IF missing > 0 THEN
    RAISE EXCEPTION 'contract_precondition_failed reference=drill_child.parent_id check=reference_uid_missing count=%', missing
      USING ERRCODE = 'CF001';
  END IF;
END $precondition$;
ALTER TABLE drill_parent ALTER COLUMN uid SET NOT NULL;
ALTER TABLE drill_child ALTER COLUMN parent_id_uid SET NOT NULL;
ALTER TABLE drill_child ADD CONSTRAINT drill_child_parent_id_uid_fkey FOREIGN KEY (parent_id_uid) REFERENCES drill_parent (uid);`),
  // A disposable table that nothing points at, rebuilt in one release: emptied and re-keyed in place.
  [REBUILD_BASE]: program('class=additive', `CREATE TABLE drill_disposable (id bigserial PRIMARY KEY, note text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX drill_disposable_note_idx ON drill_disposable (note);`),
  [REBUILD]: program(`class=rebuild domain=${REBUILD_DOMAIN}`, `TRUNCATE drill_disposable;
ALTER TABLE drill_disposable ALTER COLUMN id DROP DEFAULT;
ALTER TABLE drill_disposable ALTER COLUMN id TYPE uuid USING NULL::uuid;
ALTER TABLE drill_disposable ALTER COLUMN id SET DEFAULT uuidv7();
ALTER TABLE drill_disposable ADD CONSTRAINT drill_disposable_id_v7 CHECK (uuid_extract_version(id) = 7);
DROP SEQUENCE drill_disposable_id_seq;`),
});

/** The packaged reference manifest plus the disposable table, marked for rebuild, in `state`. */
function rebuildManifest(state) {
  const manifest = structuredClone(loadReferenceManifest());
  manifest.keys.push({ table: 'drill_disposable', column: 'id', type: 'bigint', sequence: 'drill_disposable_id_seq', generator: 'serial',
    exposure: 'D', legacy: 'drop', phase: 2, state, strategy: 'rebuild' });
  return manifest;
}
const REBUILD_TABLES = rebuildTablesFromManifest(rebuildManifest('legacy'));

const REGISTRY = createReconcileRegistry([
  { referenceId: 'drill_parent.id', domain: DOMAIN, mode: 'fill_own_uid', table: 'drill_parent', keyColumns: ['id'], uidColumn: 'uid',
    createdAt: { column: 'created_at', type: 'timestamptz' } },
  { referenceId: 'drill_child.parent_id', domain: DOMAIN, mode: 'fill_reference', table: 'drill_child', keyColumns: ['id'],
    sourceColumn: 'parent_id', uidColumn: 'parent_id_uid', target: { table: 'drill_parent', legacyColumn: 'id', uidColumn: 'uid' },
    survivesTargetDeletion: false },
  { referenceId: 'drill_child.loose_parent_id', domain: DOMAIN, mode: 'fill_reference', table: 'drill_child', keyColumns: ['id'],
    sourceColumn: 'loose_parent_id', uidColumn: 'loose_parent_id_uid', target: { table: 'drill_parent', legacyColumn: 'id', uidColumn: 'uid' },
    survivesTargetDeletion: true },
]);

/** Immutable evidence in the reference manifest's form, for the shared evidence digests. */
const EVIDENCE_MANIFEST = Object.freeze({
  textIdColumns: [{ table: 'drill_child', column: 'evidence', immutable: true }],
  jsonColumns: [{ table: 'drill_child', column: 'payload', paths: [{ path: '$.parent', immutable: true }] }],
  externalSurfaces: [],
});

const PACKAGED = fs.readdirSync(REHEARSAL_MIGRATIONS_DIR).filter(name => name.endsWith('.sql'));

/** The packaged directory plus test-only files: what a release that ships `extra` would list. */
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

/** Every drill row as JSON, in key order. */
async function drillRows(pool) {
  const { rows } = await pool.query(`SELECT
      (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM drill_parent p) AS parents,
      (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM drill_child c) AS children`);
  return rows[0];
}

const NO_LOG = Object.freeze({ info() {}, warn() {}, error() {}, debug() {} });

/** The contracted shape, both lookups and the loose references, the same on every path. */
async function expectContracted(pool, { children, loose }) {
  const columns = (await pool.query(`SELECT table_name, column_name, is_nullable, column_default FROM information_schema.columns
    WHERE table_name IN ('drill_parent', 'drill_child') AND column_name IN ('id', 'uid', 'parent_id', 'parent_id_uid', 'loose_parent_id_uid')
    ORDER BY table_name, column_name`)).rows.map(row => [row.table_name, row.column_name, row.is_nullable, row.column_default?.includes('uuidv7') ?? false]);
  expect(columns).toEqual([
    ['drill_child', 'id', 'NO', false], ['drill_child', 'loose_parent_id_uid', 'YES', false],
    ['drill_child', 'parent_id', 'NO', false], ['drill_child', 'parent_id_uid', 'NO', false],
    ['drill_parent', 'id', 'NO', false], ['drill_parent', 'uid', 'NO', true]]);
  const constraints = (await pool.query(`SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
    WHERE conrelid = 'drill_child'::regclass AND contype = 'f' ORDER BY conname`)).rows;
  expect(constraints).toEqual([
    { conname: 'drill_child_parent_id_fkey', definition: 'FOREIGN KEY (parent_id) REFERENCES drill_parent(id)' },
    { conname: 'drill_child_parent_id_uid_fkey', definition: 'FOREIGN KEY (parent_id_uid) REFERENCES drill_parent(uid)' }]);
  const lookups = (await pool.query(`SELECT count(*)::int AS children,
      count(*) FILTER (WHERE legacy.id = byuid.id)::int AS same_parent,
      count(*) FILTER (WHERE (c.payload->>'parent')::bigint = byuid.id)::int AS json_link_resolves
    FROM drill_child c JOIN drill_parent legacy ON legacy.id = c.parent_id JOIN drill_parent byuid ON byuid.uid = c.parent_id_uid`)).rows[0];
  expect(lookups).toEqual({ children, same_parent: children, json_link_resolves: children });
  const matched = (await pool.query(`SELECT count(*)::int AS matched FROM drill_child c JOIN drill_parent p ON p.uid = c.loose_parent_id_uid
    WHERE p.id = c.loose_parent_id`)).rows[0];
  expect(matched.matched).toBe(loose);
}

describe('the key replacement lifecycle on test-only tables', () => {
  const MAIN = 'uuid_rehearsal_drill_main';
  const COPY = 'uuid_rehearsal_drill_interrupt';
  const RESTORED = 'uuid_rehearsal_drill_restored';
  const SKIP = 'uuid_rehearsal_drill_skip';
  let handle, pool, root, storage;
  const readEvidence = evidence => readPreContractEvidence({ storage, ...evidence });
  /** The real gate over one backup directory (each database path keeps its own). */
  const gate = (store = storage) => createContractGate({ registry: REGISTRY, backoffMs: [0, 0],
    readEvidence: evidence => readPreContractEvidence({ storage: store, ...evidence }) });
  const run = (extra, { on = pool, store = storage } = {}) => createMigrationRunner({ dbClient: poolDbClient(on),
    env: { MIGRATIONS_DIR: REHEARSAL_MIGRATIONS_DIR }, fileSystem: releaseFiles(extra), contractGate: gate(store),
    returnHeldOutcome: true }).run();
  const state = {};

  /** A database at the pinned published release. */
  async function pinnedDatabase(name) {
    await handle.createDatabase(name, { template: 'template0' });
    const opened = handle.pool(name);
    await preparePinnedReleaseExtensions(opened);
    await opened.query(readPinnedReleaseSchema());
    return opened;
  }

  /** The real backup driver takes and verifies a backup for the held gated file; returns its valid evidence. */
  async function takeBackup(on, store, { heldBefore = CONTRACT, domain = DOMAIN } = {}) {
    const current = await ledger(on);
    const driver = createPreContractDumpDriver({ database: { ...poolDbClient(on), pool: on }, storage: store, platform: 'linux',
      run: rehearsalBackupTools(handle), canExecute: async () => {}, statfs: async () => ({ bavail: 1e12, bsize: 1 }), logger: NO_LOG });
    const target = { heldBefore, domain, ledgerDigest: computeLedgerDigest(current), ledgerCount: current.length,
      evidence: { status: 'missing', evidence: null } };
    await driver.refresh(target);
    expect(await driver.runIfDue(target)).toMatchObject({ ran: true, outcome: 'complete' });
    const evidence = await readPreContractEvidence({ storage: store, now: new Date(),
      identity: { heldBefore, ledgerDigest: target.ledgerDigest, ledgerCount: target.ledgerCount } });
    expect(evidence.status).toBe('valid');
    return { ledger: current, evidence: evidence.evidence };
  }

  /**
   * Upgrade maintenance's restore, as an administrator runs it from the upgrade page: the image
   * packages `extra`, the backup is the kept one for `heldBefore`, the short id is typed, and the
   * real driver verifies the file again and runs pg_restore in one transaction. Resolves the
   * driver once the restore and its records are finished.
   */
  async function restoreFromPage(on, store, extra, heldBefore) {
    const driver = createPreContractRestoreDriver({ database: { ...poolDbClient(on), pool: on }, storage: store, platform: 'linux',
      run: rehearsalBackupTools(handle), canExecute: async () => {}, runPipeline: rehearsalRestorePipeline(handle), releaseMap: () => null, logger: NO_LOG,
      sleep: async () => {},
      runnerFactory: () => createMigrationRunner({ env: { MIGRATIONS_DIR: REHEARSAL_MIGRATIONS_DIR }, fileSystem: releaseFiles(extra) }) });
    await driver.refresh({ heldBefore: null });
    const offered = driver.status().candidates.filter(candidate => candidate.heldBefore === heldBefore);
    expect(offered).toHaveLength(1);
    const { dumpId } = offered[0];
    expect(driver.status()).toMatchObject({ available: true, actions: expect.arrayContaining([
      { id: 'start_restore', available: true, unavailableReason: null }]) });
    expect((await driver.start({ workKind: 'pre_contract_restore', workKey: dumpId, revision: 0, confirmation: 'pcd-2026' },
      { userId: '1', username: 'drill' })).outcome).toBe('confirmation_mismatch');
    expect((await driver.start({ workKind: 'pre_contract_restore', workKey: dumpId, revision: 0, confirmation: dumpId.slice(-8) },
      { userId: '1', username: 'drill' })).outcome).toBe('changed');
    for (let waited = 0; driver.isRunning(); waited += 100) {
      if (waited > 240_000) throw new Error('The restore did not finish in time');
      await new Promise(resolve => { setTimeout(resolve, 100); });
    }
    return { driver, dumpId };
  }

  /** The restore row and the update's gate record after an in-app restore. */
  async function restoreRecords(on, { dumpId, heldBefore }) {
    const { rows } = await on.query(`SELECT work_kind, work_key, status, reason_id, resume_after FROM schema_upgrade_work
      WHERE (work_kind = 'pre_contract_restore' AND work_key = $1) OR (work_kind = 'contract_gate' AND work_key = $2) ORDER BY work_kind`,
    [dumpId, heldBefore]);
    return Object.fromEntries(rows.map(row => [row.work_kind, row]));
  }

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-lifecycle-'));
    storage = createPreContractStorage({ root: path.join(root, 'schema-upgrade-backups') });
    handle = await startRehearsalContainer();
    pool = await pinnedDatabase(MAIN);
    state.pinnedLedger = await ledger(pool);
  }, 300_000);

  afterAll(async () => {
    // Only this suite's container and temporary directory are removed.
    await handle?.stop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }, 120_000);

  test('the test-only files pass the rules packaged files must pass', () => {
    for (const file of Object.values(FILES)) expect(lintProgramMigration(file, { rebuildTables: REBUILD_TABLES })).toEqual([]);
    // The rebuild file passes only because the test manifest marks its table, and that mark is valid.
    expect(lintProgramMigration(FILES[REBUILD])).toEqual(expect.arrayContaining([
      expect.stringContaining('drill_disposable is not marked "strategy": "rebuild"')]));
    expect(validateReferenceManifest(rebuildManifest('legacy'))).toEqual([]);
  });

  test('release by release: the packaged files and the base table, then a copy for the interruption drill', async () => {
    const applied = await migrateToCompletion({ dbClient: poolDbClient(pool), pool, fileSystem: releaseFiles([BASE]), registry: REGISTRY });
    expect(applied.outcome).toMatchObject({ method: 'migrations' });
    expect((await ledger(pool)).at(-1)).toBe(BASE);
    await pool.query(`INSERT INTO drill_parent (name, created_at)
      SELECT 'parent ' || g, now() - make_interval(mins => 60 - g) FROM generate_series(1, 30) AS g`);
    await pool.query(`INSERT INTO drill_child (parent_id, loose_parent_id, payload, evidence)
      SELECT p.id, CASE WHEN p.id % 3 = 0 THEN p.id END, jsonb_build_object('parent', p.id), 'parent:' || p.id FROM drill_parent p`);
    // A loose reference whose target is gone survives as it is.
    await pool.query(`INSERT INTO drill_child (parent_id, loose_parent_id, payload, evidence) VALUES (1, 999999, '{"parent":1}', 'orphan')`);
    state.ledgerBeforeExpand = await ledger(pool);
    await pool.end();
    await handle.createDatabase(COPY, { template: MAIN });
    pool = handle.pool(MAIN);
  }, 300_000);

  test('expand applies alone; new writers fill the uid columns and an older writer leaves its reference NULL', async () => {
    expect(await run([BASE, EXPAND])).toEqual({ applied: 1, total: state.ledgerBeforeExpand.length + 1, method: 'migrations' });
    state.afterExpand = { ledger: await ledger(pool), catalog: await handle.dumpCatalog(MAIN) };
    await pool.query("INSERT INTO drill_parent (name) SELECT 'new ' || g FROM generate_series(1, 5) AS g");
    await pool.query(`INSERT INTO drill_child (parent_id, parent_id_uid, payload, evidence)
      SELECT id, uid, jsonb_build_object('parent', id), 'new:' || id FROM drill_parent WHERE name LIKE 'new %'`);
    await pool.query(`INSERT INTO drill_child (parent_id, payload, evidence)
      SELECT id, jsonb_build_object('parent', id), 'old-writer:' || id FROM drill_parent WHERE name LIKE 'new %'`);
    const { rows } = await pool.query(`SELECT count(*) FILTER (WHERE p.uid IS NULL)::int AS parents_missing,
      (SELECT count(*) FROM drill_child WHERE parent_id_uid IS NULL)::int AS references_missing FROM drill_parent p`);
    expect(rows[0]).toEqual({ parents_missing: 30, references_missing: 36 });
  });

  test('the contract is held until reconciled, then until backed up; the backup driver takes and verifies a real backup', async () => {
    expect(await run([BASE, EXPAND, CONTRACT])).toMatchObject({ status: 'held', heldBefore: CONTRACT,
      reasons: ['reconcile_incomplete', 'dump_required'], applied: 0 });
    await reconcileToCompletion({ pool, registry: REGISTRY });
    expect(await run([BASE, EXPAND, CONTRACT])).toMatchObject({ status: 'held', reasons: ['dump_required'] });

    const backup = await takeBackup(pool, storage);
    state.backupFile = storage.path(`${backup.evidence.id}.dump`);
    state.beforeContract = { ledger: backup.ledger, catalog: await handle.dumpCatalog(MAIN), rows: await drillRows(pool),
      evidence: await hashImmutableEvidence(pool, EVIDENCE_MANIFEST) };
    const { rows } = await pool.query(`SELECT (SELECT count(*) FROM drill_parent WHERE uid IS NULL)::int AS parents_missing,
      (SELECT count(*) FROM drill_child WHERE parent_id_uid IS NULL)::int AS references_missing,
      (SELECT loose_parent_id_uid FROM drill_child WHERE evidence = 'orphan') AS orphan_uid`);
    expect(rows[0]).toEqual({ parents_missing: 0, references_missing: 0, orphan_uid: null });
  }, 300_000);

  test('the contract applies; the shape, both lookups and the evidence digests hold', async () => {
    expect(await run([BASE, EXPAND, CONTRACT])).toEqual({ applied: 1, total: state.beforeContract.ledger.length + 1, method: 'migrations' });
    expect((await ledger(pool)).at(-1)).toBe(CONTRACT);
    await expectContracted(pool, { children: 41, loose: 10 });
    expect(compareEvidenceHashes(state.beforeContract.evidence, await hashImmutableEvidence(pool, EVIDENCE_MANIFEST))).toEqual([]);
    state.afterContract = { ledger: await ledger(pool), catalog: await handle.dumpCatalog(MAIN) };
  });

  test('the verified backup restores into a second database equal to the state before the contract', async () => {
    await handle.createDatabase(RESTORED, { template: 'template0' });
    await handle.copyFileIn(state.backupFile, 'drill_restore.dump');
    await handle.restoreDump(RESTORED, 'drill_restore.dump');
    const restored = handle.pool(RESTORED);
    try {
      expect(await ledger(restored)).toEqual(state.beforeContract.ledger);
      expect(catalogDifference(await handle.dumpCatalog(RESTORED), state.beforeContract.catalog)).toBeNull();
      expect(await drillRows(restored)).toEqual(state.beforeContract.rows);
      expect(compareEvidenceHashes(state.beforeContract.evidence, await hashImmutableEvidence(restored, EVIDENCE_MANIFEST))).toEqual([]);
    } finally {
      await restored.end();
    }
  }, 300_000);

  test('skipping the release that carries the expand file: one run from the pinned release converges to the same schema', async () => {
    const skip = await pinnedDatabase(SKIP);
    const skipStorage = createPreContractStorage({ root: path.join(root, 'skip-release-backups') });
    const options = { on: skip, store: skipStorage };
    try {
      // Base and expand (and any packaged file newer than the pinned release) sort before the contract and
      // apply in the same run; the contract is held for its own preparation and backup, as designed.
      const first = await run([BASE, EXPAND, CONTRACT], options);
      expect(first).toEqual({ status: 'held', heldBefore: CONTRACT, reasons: ['reconcile_incomplete', 'dump_required'],
        applied: state.ledgerBeforeExpand.length + 1 - state.pinnedLedger.length, total: state.ledgerBeforeExpand.length + 1 });
      expect(await ledger(skip)).toEqual([...state.ledgerBeforeExpand, EXPAND]);

      // While held: rows from new writers carry the uid; an older writer leaves its references NULL.
      await skip.query(`INSERT INTO drill_parent (name, created_at)
        SELECT 'parent ' || g, now() - make_interval(mins => 60 - g) FROM generate_series(1, 30) AS g`);
      await skip.query(`INSERT INTO drill_child (parent_id, loose_parent_id, payload, evidence)
        SELECT p.id, CASE WHEN p.id % 3 = 0 THEN p.id END, jsonb_build_object('parent', p.id), 'old-writer:' || p.id FROM drill_parent p`);
      await skip.query(`INSERT INTO drill_child (parent_id, loose_parent_id, payload, evidence) VALUES (1, 999999, '{"parent":1}', 'orphan')`);
      await skip.query(`INSERT INTO drill_child (parent_id, parent_id_uid, payload, evidence)
        SELECT id, uid, jsonb_build_object('parent', id), 'new:' || id FROM drill_parent WHERE id <= 5`);
      const missing = (await skip.query(`SELECT (SELECT count(*) FROM drill_child WHERE parent_id_uid IS NULL)::int AS references_missing,
        (SELECT count(*) FROM drill_child WHERE loose_parent_id IS NOT NULL AND loose_parent_id_uid IS NULL)::int AS loose_missing`)).rows[0];
      expect(missing).toEqual({ references_missing: 31, loose_missing: 11 });

      await reconcileToCompletion({ pool: skip, registry: REGISTRY });
      expect(await run([BASE, EXPAND, CONTRACT], options)).toMatchObject({ status: 'held', heldBefore: CONTRACT, reasons: ['dump_required'], applied: 0 });
      const backup = await takeBackup(skip, skipStorage);
      expect(fs.existsSync(skipStorage.path(`${backup.evidence.id}.dump`))).toBe(true);
      const evidenceBefore = await hashImmutableEvidence(skip, EVIDENCE_MANIFEST);

      expect(await run([BASE, EXPAND, CONTRACT], options)).toEqual({ applied: 1, total: backup.ledger.length + 1, method: 'migrations' });
      await expectContracted(skip, { children: 36, loose: 10 });
      expect((await skip.query("SELECT loose_parent_id_uid FROM drill_child WHERE evidence = 'orphan'")).rows[0].loose_parent_id_uid).toBeNull();
      expect(compareEvidenceHashes(evidenceBefore, await hashImmutableEvidence(skip, EVIDENCE_MANIFEST))).toEqual([]);
      // The same ledger and schema as the release-by-release path.
      expect(await ledger(skip)).toEqual(state.afterContract.ledger);
      expect(catalogDifference(await handle.dumpCatalog(SKIP), state.afterContract.catalog)).toBeNull();
    } finally {
      await skip.end();
    }
  }, 300_000);

  test('each file, interrupted once on a copy and run again, converges to the uninterrupted result', async () => {
    const expand = await runPendingFileInterruptions({ handle, database: COPY, baseline: state.ledgerBeforeExpand, pending: [EXPAND],
      seed: 12, readEvidence, registry: REGISTRY, fileSystem: releaseFiles([BASE, EXPAND, CONTRACT]), expected: state.afterExpand });
    expect(expand.findings).toEqual([]);
    expect(expand.files[0]).toMatchObject({ migration: EXPAND, terminated: true, ledgerUnchanged: true, catalogUnchanged: true, recovered: true });

    const copy = handle.pool(COPY);
    try {
      await reconcileToCompletion({ pool: copy, registry: REGISTRY });
    } finally {
      await copy.end();
    }
    const contract = await runPendingFileInterruptions({ handle, database: COPY, baseline: state.afterExpand.ledger, pending: [CONTRACT],
      seed: 12, readEvidence, registry: REGISTRY, fileSystem: releaseFiles([BASE, EXPAND, CONTRACT]),
      expected: { ledger: await ledger(pool), catalog: await handle.dumpCatalog(MAIN) } });
    expect(contract.findings).toEqual([]);
    expect(contract.files[0]).toMatchObject({ migration: CONTRACT, terminated: true, ledgerUnchanged: true, catalogUnchanged: true, recovered: true });
  }, 300_000);

  test('the in-app restore: the kept backup replaces the contracted database, the older set is accepted and the update waits', async () => {
    const { driver, dumpId } = await restoreFromPage(pool, storage, [BASE, EXPAND, CONTRACT], CONTRACT);
    expect(driver.status().result).toMatchObject({ dumpId, heldBefore: CONTRACT, outcome: 'restored', recordsSaved: true });
    expect(driver.blocking()).toBe(false);
    expect(await ledger(pool)).toEqual(state.beforeContract.ledger);
    expect(catalogDifference(await handle.dumpCatalog(MAIN), state.beforeContract.catalog)).toBeNull();
    expect(await drillRows(pool)).toEqual(state.beforeContract.rows);
    expect(compareEvidenceHashes(state.beforeContract.evidence, await hashImmutableEvidence(pool, EVIDENCE_MANIFEST))).toEqual([]);
    const records = await restoreRecords(pool, { dumpId, heldBefore: CONTRACT });
    expect(records.contract_gate).toMatchObject({ status: 'cancelled', reason_id: 'operator_confirmation_required' });
    expect(records.pre_contract_restore).toMatchObject({ status: 'complete', reason_id: null,
      resume_after: expect.objectContaining({ heldBefore: CONTRACT, origin: 'upgrade', recordsSaved: true,
        requestedBy: { userId: '1', username: 'drill' } }) });
    // The backup it came from is still kept and still a backup row.
    expect((await pool.query("SELECT status FROM schema_upgrade_work WHERE work_kind = 'pre_contract_dump' AND work_key = $1", [CONTRACT]))
      .rows).toEqual([{ status: 'complete' }]);
    expect(fs.existsSync(storage.path(`${dumpId}.dump`))).toBe(true);
    expect(fs.readdirSync(storage.root).filter(name => name.includes('.restore'))).toEqual([]);

    // The release before the contract accepts the restored ledger and finds nothing to apply.
    const older = createMigrationRunner({ dbClient: poolDbClient(pool), env: { MIGRATIONS_DIR: REHEARSAL_MIGRATIONS_DIR },
      fileSystem: releaseFiles([BASE, EXPAND]), contractGate: gate(), returnHeldOutcome: true });
    expect(() => assertKnownMigrations(state.beforeContract.ledger, older.getMigrationFiles())).not.toThrow();
    expect(await older.run()).toEqual({ applied: 0, total: state.beforeContract.ledger.length, method: 'migrations' });
    // The release with the contract holds it until an administrator retries.
    expect(await run([BASE, EXPAND, CONTRACT])).toMatchObject({ status: 'held', heldBefore: CONTRACT,
      reasons: ['operator_confirmation_required'], applied: 0 });
  }, 300_000);

  describe('a rebuild: a disposable table emptied and given a UUIDv7 key in one release', () => {
    const REBUILT = 'uuid_rehearsal_drill_rebuild';
    const REBUILT_COPY = 'uuid_rehearsal_drill_rebuild_interrupt';
    const REBUILT_RESTORED = 'uuid_rehearsal_drill_rebuild_restored';
    let rebuilt, rebuildStorage;
    const rebuildEvidence = evidence => readPreContractEvidence({ storage: rebuildStorage, ...evidence });
    const rebuildState = {};

    /** Rows, key shape and sequence of the disposable table. */
    async function disposable(on) {
      const { rows } = await on.query(`SELECT (SELECT count(*) FROM drill_disposable)::int AS rows,
          format_type(a.atttypid, a.atttypmod) AS type, pg_get_expr(d.adbin, d.adrelid) AS default_expression,
          to_regclass('public.drill_disposable_id_seq') IS NOT NULL AS sequence,
          EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'drill_disposable_id_v7') AS version_check,
          EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'drill_disposable_note_idx') AS note_index
        FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = 'drill_disposable'::regclass AND a.attname = 'id'`);
      return rows[0];
    }
    const disposableRows = async on => (await on.query('SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) AS rows FROM drill_disposable t')).rows[0].rows;

    beforeAll(async () => {
      rebuildStorage = createPreContractStorage({ root: path.join(root, 'rebuild-backups') });
      rebuilt = await pinnedDatabase(REBUILT);
    }, 300_000);

    afterAll(async () => {
      await rebuilt?.end();
    });

    test('the packaged files and the disposable table with rows, then a copy for the interruption drill', async () => {
      await migrateToCompletion({ dbClient: poolDbClient(rebuilt), pool: rebuilt, fileSystem: releaseFiles([REBUILD_BASE]), registry: REGISTRY });
      await rebuilt.query("INSERT INTO drill_disposable (note) SELECT 'disposable ' || g FROM generate_series(1, 40) AS g");
      expect(await disposable(rebuilt)).toEqual({ rows: 40, type: 'bigint', default_expression: "nextval('drill_disposable_id_seq'::regclass)",
        sequence: true, version_check: false, note_index: true });
      rebuildState.ledgerBefore = await ledger(rebuilt);
      await rebuilt.end();
      await handle.createDatabase(REBUILT_COPY, { template: REBUILT });
      rebuilt = handle.pool(REBUILT);
    }, 300_000);

    test('held for its backup alone (no reconcile work), then the backup driver takes and verifies a real backup', async () => {
      const options = { on: rebuilt, store: rebuildStorage };
      expect(await run([REBUILD_BASE, REBUILD], options)).toEqual({ status: 'held', heldBefore: REBUILD, reasons: ['dump_required'],
        applied: 0, total: rebuildState.ledgerBefore.length });
      expect(await disposable(rebuilt)).toMatchObject({ rows: 40, type: 'bigint' });
      const backup = await takeBackup(rebuilt, rebuildStorage, { heldBefore: REBUILD, domain: REBUILD_DOMAIN });
      rebuildState.backupFile = rebuildStorage.path(`${backup.evidence.id}.dump`);
      rebuildState.before = { ledger: backup.ledger, catalog: await handle.dumpCatalog(REBUILT), rows: await disposableRows(rebuilt) };
      expect(rebuildState.before.rows).toHaveLength(40);
    }, 300_000);

    test('applied through the gate: empty, id is a uuid defaulting to uuidv7(), the sequence is gone and new rows get UUIDv7 keys', async () => {
      expect(await run([REBUILD_BASE, REBUILD], { on: rebuilt, store: rebuildStorage }))
        .toEqual({ applied: 1, total: rebuildState.before.ledger.length + 1, method: 'migrations' });
      expect((await ledger(rebuilt)).at(-1)).toBe(REBUILD);
      expect(await disposable(rebuilt)).toEqual({ rows: 0, type: 'uuid', default_expression: 'uuidv7()', sequence: false,
        version_check: true, note_index: true });
      const gateRow = (await rebuilt.query(`SELECT status, domain, completed_at IS NOT NULL AS completed FROM schema_upgrade_work
        WHERE work_kind = 'contract_gate' AND work_key = $1`, [REBUILD])).rows[0];
      expect(gateRow).toEqual({ status: 'complete', domain: REBUILD_DOMAIN, completed: true });
      // The manifest's contracted shape (uuid primary key, uuidv7() default, version check, no uid, no legacy_id) holds
      // for the rebuilt key; the legacy shape no longer does. Other findings come from the pinned release's ledger table.
      const manifest = rebuildManifest('contracted');
      expect(validateReferenceManifest(manifest)).toEqual([]);
      const client = await rebuilt.connect();
      let catalog;
      try {
        await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        catalog = await readReferenceCatalog(client);
        await client.query('COMMIT');
      } finally {
        client.release();
      }
      const drillFindings = value => diffReferenceManifest(value, catalog).filter(finding => finding.subject.startsWith('drill_disposable'));
      expect(formatReferenceManifestDiff(drillFindings(manifest))).toBe(formatReferenceManifestDiff([]));
      expect(drillFindings(rebuildManifest('legacy')).length).toBeGreaterThan(0);
      rebuildState.after = { ledger: await ledger(rebuilt), catalog: await handle.dumpCatalog(REBUILT) };

      const inserted = (await rebuilt.query(`INSERT INTO drill_disposable (note) VALUES ('after rebuild')
        RETURNING id::text AS id, uuid_extract_version(id) AS version`)).rows[0];
      expect(inserted.version).toBe(7);
      expect(inserted.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      await expect(rebuilt.query("INSERT INTO drill_disposable (id, note) VALUES ('00000000-0000-4000-8000-000000000000', 'v4')"))
        .rejects.toMatchObject({ code: '23514' });
    }, 300_000);

    test('the verified backup restores the rows and the integer key as they were before the rebuild', async () => {
      await handle.createDatabase(REBUILT_RESTORED, { template: 'template0' });
      await handle.copyFileIn(rebuildState.backupFile, 'drill_rebuild_restore.dump');
      await handle.restoreDump(REBUILT_RESTORED, 'drill_rebuild_restore.dump');
      const restored = handle.pool(REBUILT_RESTORED);
      try {
        expect(await ledger(restored)).toEqual(rebuildState.before.ledger);
        expect(catalogDifference(await handle.dumpCatalog(REBUILT_RESTORED), rebuildState.before.catalog)).toBeNull();
        expect(await disposableRows(restored)).toEqual(rebuildState.before.rows);
        expect(await disposable(restored)).toMatchObject({ rows: 40, type: 'bigint', sequence: true, version_check: false });
      } finally {
        await restored.end();
      }
    }, 300_000);

    test('interrupted once on a copy and run again, the rebuild converges to the uninterrupted result', async () => {
      const drill = await runPendingFileInterruptions({ handle, database: REBUILT_COPY, baseline: rebuildState.ledgerBefore, pending: [REBUILD],
        seed: 12, readEvidence: rebuildEvidence, registry: REGISTRY, fileSystem: releaseFiles([REBUILD_BASE, REBUILD]),
        expected: rebuildState.after });
      expect(drill.findings).toEqual([]);
      expect(drill.files[0]).toMatchObject({ migration: REBUILD, terminated: true, ledgerUnchanged: true, catalogUnchanged: true, recovered: true });
      const copy = handle.pool(REBUILT_COPY);
      try {
        expect(await disposable(copy)).toMatchObject({ rows: 0, type: 'uuid', default_expression: 'uuidv7()', sequence: false });
      } finally {
        await copy.end();
      }
    }, 300_000);

    test('the in-app restore brings back the rows and the integer key, and the rebuild waits for an administrator', async () => {
      const { driver, dumpId } = await restoreFromPage(rebuilt, rebuildStorage, [REBUILD_BASE, REBUILD], REBUILD);
      expect(driver.status().result).toMatchObject({ outcome: 'restored', recordsSaved: true });
      expect(await ledger(rebuilt)).toEqual(rebuildState.before.ledger);
      expect(catalogDifference(await handle.dumpCatalog(REBUILT), rebuildState.before.catalog)).toBeNull();
      expect(await disposableRows(rebuilt)).toEqual(rebuildState.before.rows);
      const records = await restoreRecords(rebuilt, { dumpId, heldBefore: REBUILD });
      expect(records.contract_gate).toMatchObject({ status: 'cancelled', reason_id: 'operator_confirmation_required' });
      expect(records.pre_contract_restore).toMatchObject({ status: 'complete' });
      expect(await run([REBUILD_BASE, REBUILD], { on: rebuilt, store: rebuildStorage })).toMatchObject({ status: 'held',
        heldBefore: REBUILD, reasons: ['operator_confirmation_required'] });
    }, 300_000);
  });
});
