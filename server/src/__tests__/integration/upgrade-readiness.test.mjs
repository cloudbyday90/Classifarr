/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReconnectingPool } from './helpers/reconnectingPool.mjs';
import { getPool } from './setup.mjs';
import { readRuntime } from './runtime.mjs';
import { runDatabaseTransaction } from '../../utils/databaseTransaction.mjs';
import { readDumpCatalog } from '../../services/preContractDump/readiness.mjs';
import { createPreContractStorage } from '../../services/preContractDump/storage.mjs';
import { createUpgradeReadinessService } from '../../services/schemaUpgradeReadiness/service.mjs';

/*
 * The readiness checks and the backup rehearsal against a real PostgreSQL database and a real
 * backup directory. The backup tools are a stand-in that writes and lists an archive, so this
 * runs on every platform; the real pg_dump and pg_restore run in the lifecycle drill.
 */

const MIGRATIONS = path.resolve(import.meta.dirname, '../../../../database/migrations');
const WORK_SQL = fs.readFileSync(path.join(MIGRATIONS, '20261222_120100_add_schema_upgrade_work.sql'), 'utf8');
const TOOLS = Object.freeze({ pgDump: '/fixture/pg_dump', pgRestore: '/fixture/pg_restore' });
const ACTION = Object.freeze({ workKind: 'upgrade_readiness', workKey: 'backup_rehearsal' });
const GIB = 1024 ** 3;

function identifier(value) {
  if (!/^cf_schema_[a-f0-9]{32}$/.test(value)) throw new Error('unowned_fixture_identifier');
  return `"${value}"`;
}

describe('upgrade readiness on a real database and backup directory', () => {
  let name, pool, root, baseTables;
  let tool;
  const quiet = { warn: jest.fn(), info: jest.fn(), debug: jest.fn(), error: jest.fn() };
  const database = () => ({
    pool,
    query: (text, params) => pool.query(text, params),
    withTransaction: async callback => runDatabaseTransaction(await pool.connect(), callback),
  });
  const files = () => (fs.existsSync(root) ? fs.readdirSync(root) : []);
  const row = async () => (await pool.query(`SELECT status, reason_id, revision, resume_after FROM schema_upgrade_work
    WHERE work_kind = 'upgrade_readiness' AND work_key = $1`, ['backup_rehearsal'])).rows[0];

  /** Stand-in tools: `--version`, a dump into the named file, a table of contents and a read-through. */
  async function run(command, args, { onChunk, signal }) {
    if (args[0] === '--version') {
      await onChunk(Buffer.from(`${command.endsWith('pg_dump') ? 'pg_dump' : 'pg_restore'} (PostgreSQL) 18.1\n`));
      return;
    }
    if (command === TOOLS.pgDump) {
      const file = args.find(arg => arg.startsWith('--file=')).slice('--file='.length);
      fs.writeFileSync(file, Buffer.alloc(4096, 1));
      if (tool.hang) {
        tool.started?.();
        await new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(Object.assign(new Error('backup_cancelled'), { failure: 'cancelled' })), { once: true });
        });
      }
      return;
    }
    if (args[0] === '--list') {
      const entries = Array.from({ length: tool.tableDataEntries ?? baseTables }, (_, index) => `${index + 10}; 0 ${index + 100} TABLE DATA public t${index} owner`);
      await onChunk(Buffer.from([';', '; Archive created at 2026-12-12', ';     Format: CUSTOM', ';     TOC Entries: 40', ';', ...entries, ''].join('\n')));
    }
  }

  function service({ availableBytes = 100 * GIB, runner = 'direct' } = {}) {
    const storage = createPreContractStorage({ root });
    const readiness = createUpgradeReadinessService({ database: database(), storage, registry: [], platform: 'linux', tools: TOOLS,
      run, canExecute: async () => {}, statfs: async () => ({ bavail: availableBytes, bsize: 1 }), logger: quiet });
    const tasks = [];
    if (runner === 'direct') readiness.attachRunner(task => { const done = task().then(() => true); tasks.push(done); return done; });
    else readiness.attachRunner(async () => false);
    return { readiness, settle: async () => { await Promise.all(tasks); await new Promise(resolve => { setImmediate(resolve); }); } };
  }

  beforeAll(async () => {
    const runtime = readRuntime();
    name = `cf_schema_${randomUUID().replaceAll('-', '')}`;
    await getPool().query(`CREATE DATABASE ${identifier(name)} TEMPLATE template0`);
    pool = new ReconnectingPool({ host: runtime.host, port: runtime.port, database: name, user: runtime.user, password: runtime.password, max: 4 });
    pool.on('error', () => {});
  });
  afterAll(async () => {
    await pool?.end();
    // Only the generated, validated fixture database created above is removed.
    if (name) await getPool().query(`DROP DATABASE IF EXISTS ${identifier(name)} WITH (FORCE)`);
  });
  beforeEach(async () => {
    tool = {};
    root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cf-readiness-')), 'schema-upgrade-backups');
    await pool.query('DROP SCHEMA public CASCADE');
    await pool.query('CREATE SCHEMA public');
    await pool.query(WORK_SQL);
    await pool.query('CREATE TABLE readiness_probe (id bigserial PRIMARY KEY, label text)');
    baseTables = (await readDumpCatalog(pool)).baseTables;
  });

  // Only the temporary directory created for this test is removed.
  afterEach(() => { if (root) fs.rmSync(path.dirname(root), { recursive: true, force: true }); });

  test('the scheduled checks are saved and read back; too little space is the one blocker', async () => {
    const { readiness } = service({ availableBytes: 1024 });
    await readiness.runChecks();
    const status = await readiness.readStatus();
    expect(status.blockers).toEqual(['space_insufficient']);
    expect(Object.fromEntries(status.items.map(entry => [entry.id, [entry.state, entry.reasonId]]))).toEqual({
      postgres_version: ['ok', null], backup_tools: ['ok', null], table_access: ['ok', null],
      free_space: ['blocked', 'space_insufficient'], reconcile: ['ok', 'nothing_to_prepare'],
      last_backup: ['info', 'backup_never_taken'], backup_rehearsal: ['info', 'rehearsal_never_run'],
    });
    const saved = await pool.query(`SELECT status, reason_id, revision, pg_column_size(resume_after) AS bytes FROM schema_upgrade_work
      WHERE work_kind = 'upgrade_readiness' AND work_key = 'checks'`);
    expect(saved.rows[0]).toMatchObject({ status: 'complete', reason_id: 'space_insufficient', revision: 0 });
    expect(saved.rows[0].bytes).toBeLessThan(2048);
    await service().readiness.runChecks();
    expect((await service().readiness.readStatus()).blockers).toEqual([]);
    expect((await pool.query("SELECT revision, reason_id FROM schema_upgrade_work WHERE work_key = 'checks'")).rows[0])
      .toEqual({ revision: 1, reason_id: null });
  });

  test('a rehearsal dumps, verifies and deletes its file without a manifest; a replayed start changes nothing', async () => {
    const { readiness, settle } = service();
    const started = await readiness.startRehearsal({ ...ACTION, revision: 0 }, { userId: 1, username: 'admin' });
    expect(started).toMatchObject({ outcome: 'changed', work: { status: 'pending', revision: 0 } });
    await settle();
    expect(await row()).toMatchObject({ status: 'complete', reason_id: null, revision: 2,
      resume_after: { bytes: 4096, tableDataEntries: baseTables } });
    expect(files()).toEqual([]);
    // Never upgrade evidence: the checks still find no backup.
    await readiness.runChecks();
    const status = await readiness.readStatus();
    expect(status.rehearsal).toMatchObject({ status: 'complete', revision: 2, tableDataEntries: baseTables, canStart: true, canCancel: false });
    expect(status.items.at(-1)).toMatchObject({ id: 'backup_rehearsal', state: 'ok' });
    expect(status.items.find(entry => entry.id === 'last_backup')).toMatchObject({ reasonId: 'backup_never_taken' });
    // The start that was already answered acts on nothing newer.
    expect(await readiness.startRehearsal({ ...ACTION, revision: 0 })).toMatchObject({ outcome: 'conflict', work: { revision: 2 } });
  });

  test('cancel stops the running dump, removes its file and is answered once', async () => {
    const { readiness, settle } = service();
    const running = new Promise(resolve => { tool = { hang: true, started: resolve }; });
    await readiness.startRehearsal({ ...ACTION, revision: 0 });
    await running;
    expect(files().some(file => file.endsWith('.dump.partial'))).toBe(true);
    const { revision } = (await readiness.readStatus()).rehearsal;
    expect((await readiness.readStatus()).rehearsal).toMatchObject({ status: 'running', phase: 'dump', canCancel: true });
    expect(await readiness.cancelRehearsal({ ...ACTION, revision })).toMatchObject({ outcome: 'changed', work: { status: 'cancelled' } });
    await settle();
    expect(files()).toEqual([]);
    expect(await row()).toMatchObject({ status: 'cancelled', reason_id: 'cancelled_by_administrator' });
    expect((await readiness.cancelRehearsal({ ...ACTION, revision })).outcome).toBe('unchanged');
  });

  test('a short table of contents fails verification and still leaves no file', async () => {
    tool = { tableDataEntries: 1 };
    const { readiness, settle } = service();
    await readiness.startRehearsal({ ...ACTION, revision: 0 });
    await settle();
    expect(await row()).toMatchObject({ status: 'failed', reason_id: 'verify_table_count_mismatch', resume_after: { failedPhase: 'verify' } });
    expect(files()).toEqual([]);
  });

  test('restore or schema maintenance holding the runtime lock keeps the rehearsal from starting', async () => {
    const holder = await pool.connect();
    try {
      await holder.query('SELECT pg_advisory_lock(2024)');
      const { readiness, settle } = service();
      await readiness.startRehearsal({ ...ACTION, revision: 0 });
      await settle();
      expect(await row()).toMatchObject({ status: 'failed', reason_id: 'maintenance_active' });
      expect(files()).toEqual([]);
    } finally {
      await holder.query('SELECT pg_advisory_unlock(2024)');
      holder.release();
    }
  });

  test('a rehearsal the scheduler does not admit is saved as not admitted', async () => {
    const { readiness } = service({ runner: 'refuse' });
    await readiness.startRehearsal({ ...ACTION, revision: 0 });
    await new Promise(resolve => { setTimeout(resolve, 200); });
    expect(await row()).toMatchObject({ status: 'failed', reason_id: 'rehearsal_not_admitted' });
  });

  test('a rehearsal left running by a stopped process is shown interrupted, saved so by the next check, and may start again', async () => {
    await pool.query(`INSERT INTO schema_upgrade_work (work_kind, work_key, domain, status, revision, resume_after)
      VALUES ('upgrade_readiness', 'backup_rehearsal', 'upgrade_readiness', 'running', 5, '{"phase":"dump"}')`);
    const { readiness, settle } = service();
    expect((await readiness.readStatus()).rehearsal).toMatchObject({ status: 'failed', reasonId: 'rehearsal_interrupted', revision: 5, canStart: true });
    expect(await readiness.startRehearsal({ ...ACTION, revision: 5 })).toMatchObject({ outcome: 'changed', work: { status: 'pending', revision: 7 } });
    await settle();
    expect(await row()).toMatchObject({ status: 'complete' });
    await pool.query("UPDATE schema_upgrade_work SET status = 'running', completed_at = NULL, verified_at = NULL WHERE work_key = 'backup_rehearsal'");
    await service().readiness.runChecks();
    expect(await row()).toMatchObject({ status: 'failed', reason_id: 'rehearsal_interrupted' });
  });
});
