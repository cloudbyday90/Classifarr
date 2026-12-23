/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { buildDumpManifest, computeLedgerDigest, readPreContractEvidence } from '../services/preContractDump/manifest.mjs';
import { createPreContractStorage } from '../services/preContractDump/storage.mjs';
import { isRestoreConfirmation, listRestoreCandidates, readRestoreAuthority, restoreShortId, checkRestoreAvailability }
  from '../services/preContractRestore/availability.mjs';
import { isRestoreReason, PreContractRestoreError, RESTORE_RUN_REASONS, RESTORE_UNAVAILABLE_REASONS, RESTORE_UNUSABLE_REASONS }
  from '../services/preContractRestore/reasons.mjs';
import { buildRestoreMarker, parseRestoreMarker, readRestoreMarkers, removeRestoreMarker, rewriteRecordsAfterRestore,
  snapshotRecordRows, writeRestoreMarker } from '../services/preContractRestore/records.mjs';
import { describeRestoreTarget, parseReleaseMigrationMap, readReleaseMigrationMap, RELEASE_MAP_CONTRACT }
  from '../services/preContractRestore/releaseMap.mjs';
import { classifyRestoreFailure, PRE_CONTRACT_RESTORE_TOOLS, publicSchemaPreamble, readPublicSchemaState, restoreArguments,
  restoreConnectionEnvironment, restoreTimeLimitMs, runPgRestore, RESTORE_APPLICATION_NAME } from '../services/preContractRestore/restoreTool.mjs';
import { runRestorePipeline } from '../services/preContractRestore/restorePipeline.mjs';
import { readRestoreManifest, verifyRestoreSource } from '../services/preContractRestore/verifySource.mjs';
import { changeRestoreWork, presentRestoreWork, readOpenRestoreRequest, readRestoreDetails, readRestoreRows,
  writeRestoreDetails } from '../services/preContractRestore/workRow.mjs';
import { describeRelease, ledgerDigestOf } from '../../../scripts/generate-release-migration-map.mjs';
import { createRestoreWorkDatabase } from './helpers/restoreWorkDatabase.mjs';

const DUMP_ID = 'pcd-20261213T100000Z-0a1b2c3d';
const OTHER_ID = 'pcd-20261212T100000Z-99aa88bb';
const HELD = '20261213_000000_contract_fixture.sql';
const LEDGER = ['001_init.sql', '20261201_000000_previous.sql'];
const MINUTE = 60_000;

const details = (extra = {}) => ({ heldBefore: HELD, ledgerDigest: computeLedgerDigest(LEDGER), ledgerCount: LEDGER.length,
  bytes: 2048, databaseBytes: 4096, dumpCreatedAt: '2026-12-13T10:00:00.000Z', buildRevision: 'unknown',
  requestedBy: { userId: '7', username: 'admin' }, requestedAt: '2026-12-13T11:00:00.000Z', origin: 'normal', ...extra });

describe('reason vocabulary', () => {
  test('fixed snake_case ids in three disjoint groups; anything else becomes restore_failed', () => {
    const all = [...RESTORE_UNAVAILABLE_REASONS, ...RESTORE_UNUSABLE_REASONS, ...RESTORE_RUN_REASONS];
    expect(new Set(all).size).toBe(all.length);
    for (const id of all) { expect(id).toMatch(/^[a-z][a-z0-9_]+$/); expect(isRestoreReason(id)).toBe(true); }
    expect(new PreContractRestoreError('ERROR: relation "users" does not exist').reasonId).toBe('restore_failed');
    expect(new PreContractRestoreError('hash_mismatch').message).toBe('hash_mismatch');
  });
});

describe('restore request row', () => {
  test('details keep only known fields in their fixed shapes', () => {
    const read = readRestoreDetails({ ...details(), sql: 'DROP TABLE users', requestedBy: { userId: '7', username: 'x'.repeat(90) },
      phase: 'restore', bytes: -1, buildRevision: 'main' });
    expect(read).not.toHaveProperty('sql');
    expect(read.requestedBy.username).toHaveLength(64);
    expect(read).toMatchObject({ phase: 'restore', bytes: null, buildRevision: null });
    expect(JSON.parse(writeRestoreDetails(details()))).toEqual(details());
    expect(presentRestoreWork({ work_key: DUMP_ID, status: 'odd', reason_id: 'stderr text', attempts: 1, revision: 2,
      resume_after: {} })).toMatchObject({ status: 'failed', reasonId: 'restore_failed' });
  });

  test('a request is created at revision 0 only; a second open request elsewhere is refused', async () => {
    const database = createRestoreWorkDatabase();
    const change = () => ({ status: 'pending', reasonId: null, details: details() });
    expect(await changeRestoreWork(database, { workKey: DUMP_ID, revision: 1, create: true, from: [], change }))
      .toEqual({ outcome: 'not_found', work: null });
    const created = await changeRestoreWork(database, { workKey: DUMP_ID, revision: 0, create: true, from: [], change });
    expect(created.outcome).toBe('changed');
    expect(created.work).toMatchObject({ workKey: DUMP_ID, status: 'pending', revision: 1, heldBefore: HELD, origin: 'normal' });
    expect(await changeRestoreWork(database, { workKey: OTHER_ID, revision: 0, create: true, from: [], change }))
      .toEqual({ outcome: 'busy', work: null });
    expect((await readOpenRestoreRequest(database)).workKey).toBe(DUMP_ID);
    expect(await changeRestoreWork(database, { workKey: 'pcd-not-an-id', revision: 0, create: true, from: [], change }))
      .toEqual({ outcome: 'not_found', work: null });
  });

  test.each(['cancelled', 'complete'])('a %s request is not opened again while another backup\'s request is open', async status => {
    const row = (key, extra) => ({ work_kind: 'pre_contract_restore', work_key: key, domain: 'upgrade_restore', reason_id: null, attempts: 0,
      resume_after: details(), updated_at: '2026-12-13T11:00:00.000Z', ...extra });
    const database = createRestoreWorkDatabase({ rows: [row(DUMP_ID, { status, revision: 2 }), row(OTHER_ID, { status: 'failed', revision: 5 })] });
    const reopen = () => changeRestoreWork(database, { workKey: DUMP_ID, revision: 2, create: true, from: ['failed', 'cancelled', 'complete'],
      change: () => ({ status: 'pending', reasonId: null, details: details() }) });
    expect(await reopen()).toEqual({ outcome: 'busy', work: null });
    expect(database.row(DUMP_ID)).toMatchObject({ status, revision: 2 });
    // The open one can still be tried again or cancelled; once it is cancelled the other may be opened.
    const other = (from, to) => changeRestoreWork(database, { workKey: OTHER_ID, revision: database.row(OTHER_ID).revision, from: [from],
      change: () => ({ status: to, reasonId: null, details: details() }) });
    expect((await other('failed', 'pending')).outcome).toBe('changed');
    expect((await other('pending', 'cancelled')).outcome).toBe('changed');
    expect(await reopen()).toMatchObject({ outcome: 'changed', work: { status: 'pending', revision: 3 } });
  });

  test('compare-and-set: the revision shown must still be current; a repeat is unchanged, a stale one a conflict', async () => {
    const database = createRestoreWorkDatabase();
    await changeRestoreWork(database, { workKey: DUMP_ID, revision: 0, create: true, from: [],
      change: () => ({ status: 'pending', reasonId: null, details: details() }) });
    const cancel = { workKey: DUMP_ID, from: ['pending', 'failed'], settled: row => row.status === 'cancelled',
      change: current => ({ status: 'cancelled', reasonId: 'cancelled_by_administrator', details: current }) };
    const first = await changeRestoreWork(database, { ...cancel, revision: 1 });
    expect(first.work).toMatchObject({ status: 'cancelled', revision: 2, reasonId: 'cancelled_by_administrator' });
    expect((await changeRestoreWork(database, { ...cancel, revision: 1 })).outcome).toBe('unchanged');
    const retry = await changeRestoreWork(database, { workKey: DUMP_ID, revision: 1, from: ['cancelled'],
      change: () => ({ status: 'pending', reasonId: null, details: details() }) });
    expect(retry.outcome).toBe('conflict');
    expect(retry.work.revision).toBe(2);
    await expect(changeRestoreWork(database, { workKey: DUMP_ID, revision: 2, from: ['cancelled'],
      change: () => ({ status: 'pending', reasonId: 'raw error text' }) })).rejects.toThrow('pre_contract_restore_transition_invalid');
    expect(await readOpenRestoreRequest(database)).toBeNull();
    expect((await readRestoreRows(database)).map(row => row.workKey)).toEqual([DUMP_ID]);
  });
});

describe('restore tool', () => {
  test('time bound: max(10 min, size / 1 MiB/s), capped at 120 min', () => {
    expect(restoreTimeLimitMs(null)).toBe(10 * MINUTE);
    expect(restoreTimeLimitMs(100 * 1024 * 1024)).toBe(10 * MINUTE);
    expect(restoreTimeLimitMs(1200 * 1024 * 1024)).toBe(20 * MINUTE);
    expect(restoreTimeLimitMs(50 * 1024 * 1024 * 1024)).toBe(120 * MINUTE);
  });

  test('fixed arguments: the archive as SQL without owners or grants; psql without a transaction of its own, stopping at the first error', () => {
    expect(restoreArguments({ database: 'classifarr', file: '/app/data/schema-upgrade-backups/x.dump' })).toEqual({
      source: ['--file=-', '--no-owner', '--no-privileges', '/app/data/schema-upgrade-backups/x.dump'],
      apply: ['-X', '-q', '--no-password', '-v', 'ON_ERROR_STOP=1', '--dbname=classifarr', '--file=-'] });
    expect(restoreArguments({ database: 'classifarr', file: 'x' }).source).not.toContain('--clean');
    expect(() => restoreArguments({ database: 'host=evil dbname=x', file: 'x' })).toThrow('connection_unsupported');
    expect(PRE_CONTRACT_RESTORE_TOOLS).toEqual({ pgDump: '/usr/bin/pg_dump', pgRestore: '/usr/bin/pg_restore', psql: '/usr/bin/psql' });
  });

  test('explicit libpq environment: nothing inherited, the restore named, session limits lifted for it only', () => {
    process.env.PGPASSWORD_LEAK_CHECK = 'inherited';
    const environment = restoreConnectionEnvironment({ host: '127.0.0.1', port: 5432, user: 'classifarr', database: 'classifarr' },
      { serverMajor: 18 });
    delete process.env.PGPASSWORD_LEAK_CHECK;
    expect(environment).not.toHaveProperty('PGPASSWORD_LEAK_CHECK');
    expect(environment.PGAPPNAME).toBe(RESTORE_APPLICATION_NAME);
    expect(environment.PGOPTIONS).toBe('-c statement_timeout=0 -c lock_timeout=0 -c idle_in_transaction_session_timeout=0 '
      + '-c client_min_messages=warning -c max_parallel_maintenance_workers=0 -c transaction_timeout=0');
    expect(restoreConnectionEnvironment({ host: '127.0.0.1', user: 'u', database: 'd' }, { serverMajor: 16 }).PGOPTIONS)
      .not.toContain('transaction_timeout');
  });

  test('the preamble replaces public and gives back its owner, access list, comment and scoped defaults', async () => {
    const queryable = { query: jest.fn(async () => ({ rows: [{ owner: 'pg_database_owner', comment: "standard public schema's", default_acl: false,
      grants: [{ grantee: 'pg_database_owner', privilege: 'CREATE', grantable: false }, { grantee: 'pg_database_owner', privilege: 'USAGE',
        grantable: false }, { grantee: null, privilege: 'USAGE', grantable: false }],
      default_privileges: [{ role: 'classifarr', type: 'r', grantee: 'cf "runtime"', privilege: 'SELECT', grantable: false }] }] })) };
    const state = await readPublicSchemaState(queryable);
    expect(queryable.query.mock.calls[0][0]).toMatch(/aclexplode\(n\.nspacl\)/);
    expect(publicSchemaPreamble(state).split('\n').filter(Boolean)).toEqual([
      'DROP SCHEMA public CASCADE;',
      'CREATE SCHEMA public;',
      'ALTER SCHEMA public OWNER TO "pg_database_owner";',
      'REVOKE ALL ON SCHEMA public FROM PUBLIC;',
      'REVOKE ALL ON SCHEMA public FROM "pg_database_owner";',
      'GRANT CREATE ON SCHEMA public TO "pg_database_owner";',
      'GRANT USAGE ON SCHEMA public TO "pg_database_owner";',
      'GRANT USAGE ON SCHEMA public TO PUBLIC;',
      "COMMENT ON SCHEMA public IS 'standard public schema''s';",
      'ALTER DEFAULT PRIVILEGES FOR ROLE "classifarr" IN SCHEMA public GRANT SELECT ON TABLES TO "cf ""runtime""";',
    ]);
    // A schema still on its built-in access list keeps it; anything outside the fixed vocabulary is refused.
    expect(publicSchemaPreamble({ owner: 'classifarr', comment: null, defaultAcl: true, grants: [], defaultPrivileges: [] }))
      .toBe('DROP SCHEMA public CASCADE;\nCREATE SCHEMA public;\nALTER SCHEMA public OWNER TO "classifarr";\n');
    expect(() => publicSchemaPreamble({ ...state, grants: [{ grantee: null, privilege: 'ALL; DROP DATABASE x', grantable: false }] }))
      .toThrow('restore_failed');
    expect(() => publicSchemaPreamble({ ...state, defaultPrivileges: [{ role: 'r', type: 'n', grantee: null, privilege: 'USAGE' }] }))
      .toThrow('restore_failed');
    await expect(readPublicSchemaState({ query: async () => ({ rows: [] }) })).rejects.toThrow('restore_failed');
  });

  test('runs through the bounded pipeline and keeps only a fixed reason from a failure', async () => {
    const runPipeline = jest.fn(async () => {});
    const signal = new AbortController().signal;
    const publicSchema = { owner: 'classifarr', comment: null, defaultAcl: true, grants: [], defaultPrivileges: [] };
    await runPgRestore({ tools: PRE_CONTRACT_RESTORE_TOOLS, connection: { host: '127.0.0.1', user: 'u', password: 'p', database: 'classifarr' },
      file: '/backups/x.dump', signal, timeLimitMs: 600_000, serverMajor: 18, publicSchema, runPipeline });
    const [options] = runPipeline.mock.calls[0];
    expect(options.source).toEqual({ command: '/usr/bin/pg_restore', args: ['--file=-', '--no-owner', '--no-privileges', '/backups/x.dump'],
      environment: { PATH: '/usr/bin:/bin', LANG: 'C' } });
    expect(options.apply).toMatchObject({ command: '/usr/bin/psql', environment: { PGPASSWORD: 'p', PGAPPNAME: RESTORE_APPLICATION_NAME } });
    expect(options).toMatchObject({ signal, timeoutMs: 600_000, preamble: expect.stringMatching(/^DROP SCHEMA public CASCADE;/) });
    for (const [failure, reasonId] of [[{ failure: 'cancelled' }, 'cancelled_by_administrator'], [{ failure: 'timeout' }, 'restore_timeout'],
      [{ failure: 'spawn', spawnCode: 'ENOENT' }, 'pg_dump_missing'],
      [{ failure: 'stderr', message: 'ERROR: permission denied for table users' }, 'restore_failed']]) {
      runPipeline.mockRejectedValueOnce(Object.assign(new Error(failure.message ?? 'x'), failure));
      const error = await runPgRestore({ tools: PRE_CONTRACT_RESTORE_TOOLS, connection: { database: 'classifarr' }, file: 'f', publicSchema,
        runPipeline }).catch(caught => caught);
      expect(error).toBeInstanceOf(PreContractRestoreError);
      expect(error.reasonId).toBe(reasonId);
      expect(error.message).not.toMatch(/permission|users/);
    }
    expect(classifyRestoreFailure(new Error('backup_cancelled')).reasonId).toBe('cancelled_by_administrator');
  });
});

describe('restore pipeline', () => {
  /** A fake child: `exit(code)` closes it; writes to its stdin are recorded. */
  function fakeChild(name, log) {
    const child = new EventEmitter();
    child.name = name;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.received = [];
    child.ended = false;
    child.stdin = new Writable({ write(chunk, _encoding, callback) { child.received.push(String(chunk)); callback(); },
      final(callback) { child.ended = true; log.push(`${name}:stdin-end`); callback(); } });
    child.exit = (code, signal = null) => {
      if (child.closed) return;
      child.closed = true;
      child.stdout.end();
      log.push(`${name}:close:${code ?? signal}`);
      setImmediate(() => child.emit('close', code, signal));
    };
    child.kill = jest.fn(signal => { log.push(`${name}:kill`); child.exit(null, signal); });
    return child;
  }
  function setup() {
    const log = [];
    const children = {};
    const spawnFn = jest.fn((command, args, options) => {
      const child = fakeChild(command === 'psql' ? 'apply' : 'source', log);
      children[child.name] = child;
      child.options = options;
      return child;
    });
    const run = (extra = {}) => runRestorePipeline({ source: { command: 'pg_restore', args: ['--file=-', 'x.dump'], environment: { LANG: 'C' } },
      apply: { command: 'psql', args: ['--file=-'], environment: { PGUSER: 'u' } }, preamble: 'DROP SCHEMA public CASCADE;\n',
      spawnFn, timeoutMs: 5_000, ...extra });
    return { log, children, spawnFn, run };
  }
  const tick = () => new Promise(resolve => { setImmediate(resolve); });

  test('BEGIN, the preamble and the archive SQL; COMMIT is written only after the source exited cleanly', async () => {
    const s = setup();
    const done = s.run();
    await tick();
    expect(s.spawnFn.mock.calls.map(([command, , options]) => [command, options.shell, options.stdio[0]]))
      .toEqual([['psql', false, 'pipe'], ['pg_restore', false, 'ignore']]);
    s.children.source.stdout.write('CREATE TABLE t ();\n');
    await tick();
    expect(s.children.apply.ended).toBe(false);
    // What psql has if this process dies now: an open transaction, which psql rolls back when its input ends.
    expect(s.children.apply.received.join('')).toBe('BEGIN;\nDROP SCHEMA public CASCADE;\nCREATE TABLE t ();\n');
    s.children.source.exit(0);
    await tick();
    await tick();
    expect(s.children.apply.ended).toBe(true);
    expect(s.children.apply.received.join('')).toBe('BEGIN;\nDROP SCHEMA public CASCADE;\nCREATE TABLE t ();\nCOMMIT;\n');
    s.children.apply.exit(0);
    await expect(done).resolves.toBeUndefined();
  });

  test.each([
    ['the source fails', s => s.children.source.exit(1), 'exit'],
    ['the source writes to stderr', s => s.children.source.stderr.write('pg_restore: error: x'), 'stderr'],
    ['psql writes to stderr', s => s.children.apply.stderr.write('ERROR: x'), 'stderr'],
    ['psql prints too much', s => s.children.apply.stdout.write(Buffer.alloc(2048)), 'output_limit'],
  ])('%s: both children are killed and psql never gets COMMIT or the end of its input', async (_name, act, failure) => {
    const s = setup();
    const done = s.run({ maxOutputBytes: 1024 }).catch(error => error);
    await tick();
    act(s);
    const error = await done;
    expect(error).toMatchObject({ message: 'restore_process_failed', failure });
    expect(s.children.apply.ended).toBe(false);
    expect(s.children.apply.received.join('')).not.toContain('COMMIT');
    expect(s.log).toContain('apply:kill');
    expect(JSON.stringify(error)).not.toMatch(/ERROR|pg_restore: error/);
  });

  test('psql may report a changed collation version; anything else, or the same from pg_restore, still stops both', async () => {
    const warning = 'WARNING:  database "classifarr" has a collation version mismatch\n'
      + 'DETAIL:  The database was created using collation version 2.36, but the operating system provides version 2.41.\n';
    const s = setup();
    const done = s.run();
    await tick();
    s.children.apply.stderr.write(warning);
    await tick();
    s.children.source.exit(0);
    await tick();
    await tick();
    expect(s.children.apply.received.join('')).toContain('COMMIT;');
    s.children.apply.exit(0);
    await expect(done).resolves.toBeUndefined();

    for (const [child, text] of [['apply', `${warning}ERROR:  relation "users" does not exist\n`], ['source', warning]]) {
      const failing = setup();
      const failed = failing.run().catch(error => error);
      await tick();
      failing.children[child].stderr.write(text);
      expect(await failed).toMatchObject({ failure: 'stderr' });
      expect(failing.children.apply.received.join('')).not.toContain('COMMIT');
    }
  });

  test('cancel and the time limit kill both; a cancelled signal starts nothing', async () => {
    const s = setup();
    const controller = new AbortController();
    const done = s.run({ signal: controller.signal }).catch(error => error);
    await tick();
    controller.abort();
    expect(await done).toMatchObject({ failure: 'cancelled' });
    expect(s.log).toEqual(expect.arrayContaining(['apply:kill', 'source:kill']));
    expect(s.children.apply.ended).toBe(false);

    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const timed = setup();
      const pending = timed.run({ timeoutMs: 1000 }).catch(error => error);
      await jest.advanceTimersByTimeAsync(1000);
      expect(await pending).toMatchObject({ failure: 'timeout' });
    } finally {
      jest.useRealTimers();
    }
    const aborted = new AbortController();
    aborted.abort();
    const idle = setup();
    await expect(idle.run({ signal: aborted.signal })).rejects.toMatchObject({ failure: 'cancelled' });
    expect(idle.spawnFn).not.toHaveBeenCalled();
  });

  test('psql failing after the whole input still fails the restore', async () => {
    const s = setup();
    const done = s.run().catch(error => error);
    await tick();
    s.children.source.exit(0);
    await tick();
    s.children.apply.exit(3);
    expect(await done).toMatchObject({ failure: 'exit' });
  });
});
describe('release map', () => {
  const map = { contract: RELEASE_MAP_CONTRACT, releases: [
    describeRelease('v1.0.0', ['001_init.sql']),
    describeRelease('v1.1.0-beta', ['001_init.sql', '20261201_000000_previous.sql']),
    describeRelease('v1.2.0', ['001_init.sql', '20261201_000000_previous.sql', HELD]),
  ] };

  test('the generator digest is the backup manifest digest', () => {
    expect(ledgerDigestOf(LEDGER)).toBe(computeLedgerDigest(LEDGER));
  });

  test('names the release whose packaged set is exactly the backup ledger, a prerelease (skipped) one included', () => {
    const parsed = parseReleaseMigrationMap(map);
    const target = describeRestoreTarget({ map: parsed, ledgerDigest: computeLedgerDigest(LEDGER), ledgerCount: 2, heldBefore: HELD,
      buildRevision: 'unknown' });
    expect(target).toEqual({ mapAvailable: true, releases: ['v1.1.0-beta'], release: 'v1.1.0-beta', heldBefore: HELD, buildRevision: 'unknown' });
  });

  test('without the file (a local build) or with a malformed one, the page falls back to the update and image revision', () => {
    expect(readReleaseMigrationMap({ file: path.join(os.tmpdir(), 'no-such-release-map.json') })).toBeNull();
    expect(parseReleaseMigrationMap({ ...map, contract: 'other' })).toBeNull();
    expect(parseReleaseMigrationMap({ ...map, releases: [{ ...map.releases[0], tag: 'latest' }] })).toBeNull();
    const target = describeRestoreTarget({ map: null, ledgerDigest: computeLedgerDigest(LEDGER), heldBefore: HELD, buildRevision: 'a'.repeat(40) });
    expect(target).toMatchObject({ mapAvailable: false, release: null, releases: [], heldBefore: HELD, buildRevision: 'a'.repeat(40) });
  });

  test('reads a written map file', async () => {
    const directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'restore-map-'));
    try {
      const file = path.join(directory, 'release-migrations.json');
      await fsp.writeFile(file, JSON.stringify(map));
      expect(readReleaseMigrationMap({ file }).releases.map(release => release.tag)).toEqual(['v1.0.0', 'v1.1.0-beta', 'v1.2.0']);
    } finally { await fsp.rm(directory, { recursive: true, force: true }); }
  });
});

describe('backup files on disk', () => {
  let directory;
  let storage;
  const archive = Buffer.from('PGDMP synthetic archive bytes for the restore tests');
  const LIST = [';', '; Archive created at 2026-12-13', ';     Format: CUSTOM', ';     TOC Entries: 9', ';',
    '1; 2 3 TABLE DATA public users classifarr', '2; 2 4 TABLE DATA public schema_migrations classifarr'].join('\n');

  async function writeBackup(dumpId = DUMP_ID, overrides = {}) {
    await fsp.writeFile(storage.path(`${dumpId}.dump`), archive);
    const manifest = buildDumpManifest({ dumpId, createdAt: '2026-12-13T10:00:00.000Z',
      completedAt: '2026-12-13T10:00:00.000Z', bytes: archive.length,
      sha256: createHash('sha256').update(archive).digest('hex'), serverVersionNum: 180001, pgDumpVersion: '18.1', databaseBytes: 4096,
      ledgerCount: LEDGER.length, ledgerDigest: computeLedgerDigest(LEDGER), heldBefore: HELD, buildRevision: 'unknown',
      tableDataEntries: 2, verification: { list: 'ok', readThrough: 'ok' }, ...overrides });
    await storage.writeJsonAtomic(`${dumpId}.manifest.json`, manifest);
    return manifest;
  }

  beforeEach(async () => {
    directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'restore-backups-'));
    storage = createPreContractStorage({ root: path.join(directory, 'schema-upgrade-backups'), platform: 'win32' });
    await storage.prepare();
  });
  afterEach(async () => { await fsp.rm(directory, { recursive: true, force: true }); });

  test('the typed confirmation is the dump id\'s random part; case and spaces are forgiven', () => {
    expect(restoreShortId(DUMP_ID)).toBe('0a1b2c3d');
    expect(isRestoreConfirmation(DUMP_ID, ' 0A1B2C3D ')).toBe(true);
    expect(isRestoreConfirmation(DUMP_ID, 'pcd-2026')).toBe(false);
    expect(isRestoreConfirmation(DUMP_ID, undefined)).toBe(false);
  });

  test('candidates are verified kept backups with their file; never an attestation, a partial or a short file', async () => {
    await writeBackup();
    await writeBackup(OTHER_ID, { verification: { list: 'ok', readThrough: 'failed' } });
    await fsp.writeFile(storage.path('pcd-20261211T100000Z-11111111.dump'), archive);
    const candidates = await listRestoreCandidates(storage);
    expect(candidates.map(candidate => candidate.dumpId)).toEqual([DUMP_ID]);
    expect(candidates[0]).toMatchObject({ shortId: '0a1b2c3d', heldBefore: HELD, bytes: archive.length, ledgerCount: 2 });
    await fsp.writeFile(storage.path(`${DUMP_ID}.dump`), archive.subarray(1));
    expect(await listRestoreCandidates(storage)).toEqual([]);
    expect((await readRestoreManifest(storage, DUMP_ID)).reasonId).toBe('length_mismatch');
  });

  test('a backup that took hours is as restorable as a quick one', async () => {
    await writeBackup(DUMP_ID, { completedAt: '2026-12-13T14:00:00.000Z' });
    expect((await readRestoreManifest(storage, DUMP_ID)).reasonId).toBeNull();
    expect(await listRestoreCandidates(storage)).toHaveLength(1);
  });

  test('verification before writing: manifest, packaged update, streamed length and hash, then pg_restore --list', async () => {
    await writeBackup();
    const run = jest.fn(async (_command, _args, options) => { await options.onChunk(Buffer.from(LIST)); });
    const tools = { pgRestore: '/usr/bin/pg_restore' };
    const manifest = await verifyRestoreSource({ storage, tools, dumpId: DUMP_ID, packaged: [...LEDGER, HELD], timeLimitMs: 1000, run });
    expect(manifest.dumpId).toBe(DUMP_ID);
    expect(run.mock.calls[0][1]).toEqual(['--list', storage.path(`${DUMP_ID}.dump`)]);
    expect(run.mock.calls[0][2].environment).toEqual({ PATH: '/usr/bin:/bin', LANG: 'C' });

    const reason = promise => promise.then(() => null, error => error.reasonId);
    expect(await reason(verifyRestoreSource({ storage, tools, dumpId: DUMP_ID, packaged: LEDGER, run }))).toBe('update_not_packaged');
    run.mockImplementationOnce(async (_command, _args, options) => { await options.onChunk(Buffer.from(LIST.split('\n').slice(0, 6).join('\n'))); });
    expect(await reason(verifyRestoreSource({ storage, tools, dumpId: DUMP_ID, packaged: [HELD], run }))).toBe('table_count_mismatch');
    run.mockRejectedValueOnce(Object.assign(new Error('x'), { failure: 'exit' }));
    expect(await reason(verifyRestoreSource({ storage, tools, dumpId: DUMP_ID, packaged: [HELD], run }))).toBe('list_failed');
    const tampered = Buffer.from(archive);
    tampered[0] ^= 1;
    await fsp.writeFile(storage.path(`${DUMP_ID}.dump`), tampered);
    run.mockClear();
    expect(await reason(verifyRestoreSource({ storage, tools, dumpId: DUMP_ID, packaged: [HELD], run }))).toBe('hash_mismatch');
    expect(run).not.toHaveBeenCalled();
    await fsp.rm(storage.path(`${DUMP_ID}.manifest.json`));
    expect(await reason(verifyRestoreSource({ storage, tools, dumpId: DUMP_ID, packaged: [HELD], run }))).toBe('manifest_invalid');
  });

  test('a cancelled verification stops reading and says so', async () => {
    await writeBackup();
    const controller = new AbortController();
    controller.abort();
    const error = await verifyRestoreSource({ storage, tools: { pgRestore: 'pg_restore' }, dumpId: DUMP_ID, packaged: [HELD],
      signal: controller.signal, run: jest.fn() }).catch(caught => caught);
    expect(error.reasonId).toBe('cancelled_by_administrator');
  });

  test('a marked backup is never evidence for applying the update again; markers round-trip', async () => {
    await writeBackup();
    const identity = { heldBefore: HELD, ledgerDigest: computeLedgerDigest(LEDGER) };
    const now = new Date('2026-12-13T10:05:00.000Z');
    expect((await readPreContractEvidence({ storage, identity, now })).status).toBe('valid');
    const marker = buildRestoreMarker({ dumpId: DUMP_ID, heldBefore: HELD, domain: 'users', ledgerDigest: identity.ledgerDigest,
      ledgerCount: 2, revision: 3, attempts: 1, details: details(),
      rows: [{ work_kind: 'pre_contract_dump', work_key: HELD, status: 'complete' }, { work_kind: 'contract_gate', work_key: HELD }] });
    expect(marker.rows).toHaveLength(1);
    await writeRestoreMarker(storage, marker);
    const evidence = await readPreContractEvidence({ storage, identity, now });
    expect(evidence.status).toBe('none');
    expect(evidence.dumps[0].validity.reason).toBe('restore_in_progress');
    expect(await readRestoreMarkers(storage)).toEqual([parseRestoreMarker(JSON.parse(JSON.stringify(marker)))]);
    await removeRestoreMarker(storage, DUMP_ID);
    expect(await readRestoreMarkers(storage)).toEqual([]);
    expect(parseRestoreMarker({ ...marker, dumpId: '../etc/passwd' })).toBeNull();
  });

  test('a marker too large for its rows is written without them', async () => {
    const big = { work_kind: 'pre_contract_dump', work_key: HELD, resume_after: { pad: 'x'.repeat(1500) } };
    const marker = buildRestoreMarker({ dumpId: DUMP_ID, heldBefore: HELD, domain: 'users', ledgerDigest: 'a'.repeat(64), ledgerCount: 2,
      revision: 3, attempts: 1, details: {}, rows: Array.from({ length: 12 }, () => big) });
    await writeRestoreMarker(storage, marker);
    const [saved] = await readRestoreMarkers(storage);
    expect(saved.rows).toEqual([]);
    expect(fs.existsSync(storage.path(`${DUMP_ID}.restore.json.partial`))).toBe(false);
  });
});

describe('records after a restore', () => {
  test('one bounded transaction: the backup rows as before, the cancelled gate, then the restore row', async () => {
    const statements = [];
    const client = { query: jest.fn(async (sql, params) => {
      statements.push([sql.replace(/\s+/g, ' ').trim(), params]);
      if (/INSERT INTO public.schema_upgrade_work \(work_kind, work_key, domain, status, reason_id, attempts, resume_after, revision/.test(sql)
        && /'contract_gate'/.test(sql)) {
        return { rows: [{ work_kind: 'contract_gate', work_key: HELD, domain: 'users', status: 'cancelled', reason_id: 'operator_confirmation_required',
          attempts: 0, revision: 4, resume_after: null }] };
      }
      if (/RETURNING work_key, status/.test(sql)) {
        return { rows: [{ work_key: DUMP_ID, status: 'complete', reason_id: null, attempts: 1, revision: params[5], resume_after: JSON.parse(params[4]) }] };
      }
      return { rows: [] };
    }) };
    const database = { withTransaction: async fn => fn(client) };
    const rows = [
      { work_kind: 'pre_contract_dump', work_key: HELD, domain: 'users', status: 'complete', resume_after: { evidence: 'dump' }, revision: 5 },
      { work_kind: 'pre_contract_restore', work_key: DUMP_ID, status: 'running', revision: 3 },
    ];
    const saved = await rewriteRecordsAfterRestore(database, { rows, gate: { workKey: HELD, domain: 'users' },
      restore: { workKey: DUMP_ID, revision: 4, status: 'complete', reasonId: null, attempts: 1, details: details() } });
    expect(statements[0][0]).toBe("SET LOCAL statement_timeout = '10s'");
    expect(statements[1][0]).toBe("SET LOCAL lock_timeout = '5s'");
    const writes = statements.slice(2);
    expect(writes).toHaveLength(3);
    expect(writes[0][1].slice(0, 2)).toEqual(['pre_contract_dump', HELD]);
    expect(writes[0][1][7]).toBe(JSON.stringify({ evidence: 'dump' }));
    expect(writes[1][0]).toMatch(/contract_gate/);
    expect(writes[2][1].slice(0, 2)).toEqual([DUMP_ID, 'complete']);
    expect(saved.restore).toMatchObject({ workKey: DUMP_ID, status: 'complete', revision: 4 });
  });

  test('the snapshot reads only backup and restore rows', async () => {
    const queryable = { query: jest.fn(async () => ({ rows: [] })) };
    await snapshotRecordRows(queryable);
    expect(queryable.query.mock.calls[0][1]).toEqual([['pre_contract_dump', 'pre_contract_restore']]);
  });
});

describe('who can restore here', () => {
  test('a superuser only (extensions are recreated); anything outside public is counted', async () => {
    const authority = row => readRestoreAuthority({ query: async () => ({ rows: [row] }) });
    expect(await authority({ superuser: true, other_schemas: 0, publications: 0, large_objects: 0 }))
      .toEqual({ ok: true, superuser: true, outside: 0 });
    expect((await authority({ superuser: false, other_schemas: 0, publications: 0, large_objects: 0 })).ok).toBe(false);
    expect((await authority({ superuser: true, other_schemas: 1, publications: 2, large_objects: 3 })).outside).toBe(6);
    expect((await authority({ superuser: true })).outside).toBe(1);
  });

  test('psql must be present and as new as pg_restore; nothing outside public', async () => {
    const versions = { '/usr/bin/pg_dump': 'pg_dump (PostgreSQL) 18.1', '/usr/bin/pg_restore': 'pg_restore (PostgreSQL) 18.1',
      '/usr/bin/psql': 'psql (PostgreSQL) 18.1' };
    const run = jest.fn(async (command, _args, { onChunk }) => { await onChunk(Buffer.from(versions[command] ?? '')); return 1; });
    const catalog = { server_version_num: 180001, database_bytes: '1', base_tables: 1, relations: 1, unreadable_relations: 0,
      unreadable_schemas: 0, row_security_tables: 0 };
    const database = (authority = { superuser: true, other_schemas: 0, publications: 0, large_objects: 0 }) => ({
      pool: { options: { host: '127.0.0.1', port: 5432, user: 'classifarr', database: 'classifarr' } },
      query: async sql => ({ rows: [sql.includes('rolsuper') ? authority : catalog] }) });
    const storage = { inspect: async () => 'ready' };
    const check = (extra = {}) => checkRestoreAvailability({ database: database(), storage, platform: 'linux', run,
      canExecute: async () => {}, ...extra });
    expect(await check()).toEqual({ ok: true, reasonId: null, serverMajor: 18 });
    expect(run.mock.calls.map(([command]) => command)).toContain('/usr/bin/psql');
    expect(await check({ database: database({ superuser: true, other_schemas: 1, publications: 0, large_objects: 0 }) }))
      .toMatchObject({ ok: false, reasonId: 'database_outside_public' });
    expect(await check({ database: database({ superuser: false, other_schemas: 0, publications: 0, large_objects: 0 }) }))
      .toMatchObject({ ok: false, reasonId: 'role_cannot_replace_database' });
    versions['/usr/bin/psql'] = 'psql (PostgreSQL) 17.6';
    expect(await check()).toMatchObject({ ok: false, reasonId: 'pg_dump_older_than_server' });
    expect(await check({ canExecute: async file => { if (file.endsWith('psql')) throw new Error('ENOENT'); } }))
      .toMatchObject({ ok: false, reasonId: 'pg_dump_missing' });
  });
  test('only on Linux with the packaged tools', async () => {
    expect(await checkRestoreAvailability({ database: {}, storage: {}, platform: 'win32' }))
      .toEqual({ ok: false, reasonId: 'platform_unsupported', serverMajor: null });
  });
});
