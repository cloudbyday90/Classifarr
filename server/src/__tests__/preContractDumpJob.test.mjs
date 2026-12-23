/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { classifyEntry, createPreContractStorage, DEFAULT_PRE_CONTRACT_DUMP_ROOT, newEntryId, resolvePreContractDumpRoot }
  from '../services/preContractDump/storage.mjs';
import { classifyDumpFailure, classifyToolStderr, runPgDumpToFile } from '../services/preContractDump/dump.mjs';
import { parseRestoreList, verifyDumpArchive } from '../services/preContractDump/verify.mjs';
import { takeVerifiedDump } from '../services/preContractDump/job.mjs';
import { computeLedgerDigest, isDumpValidForContract } from '../services/preContractDump/manifest.mjs';

const TOOLS = Object.freeze({ pgDump: '/usr/bin/pg_dump', pgRestore: '/usr/bin/pg_restore' });
const CONNECTION = Object.freeze({ host: '/run/postgresql', port: 5432, database: 'classifarr', user: 'cf_runtime', password: 'secret' });
const DUMP_ID = 'pcd-20261211T120000Z-0a1b2c3d';
const ARCHIVE = Buffer.from('PGDMP-fixture-archive-bytes');
const IDENTITY = Object.freeze({ heldBefore: '20990101_000000_contract.sql', ledgerDigest: computeLedgerDigest(['a.sql']), ledgerCount: 1 });
const CATALOG = Object.freeze({ serverVersionNum: 180004, databaseBytes: 1000, baseTables: 2 });
const LIST = [
  ';', '; Archive created at 2026-12-11 12:00:00 UTC', ';     dbname: classifarr', ';     TOC Entries: 9',
  ';     Compression: gzip', ';     Dump Version: 1.16-0', ';     Format: CUSTOM', ';',
  '210; 1259 16390 TABLE public alpha classifarr', '3350; 0 16390 TABLE DATA public alpha classifarr',
  '3351; 0 16400 TABLE DATA public beta classifarr', '3352; 0 0 SEQUENCE SET public alpha_id_seq classifarr', '',
].join('\n');

const toolError = fields => Object.assign(new Error('backup_process_failed'), fields);
let root;
let storage;

beforeEach(async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'classifarr-pcd-'));
  root = path.join(parent, 'schema-upgrade-backups');
  storage = createPreContractStorage({ root });
});
afterEach(async () => { await fs.rm(path.dirname(root), { recursive: true, force: true }); });

const names = async () => (await fs.readdir(root)).sort();

/** A fake tool runner: pg_dump writes the archive to --file, pg_restore lists or reads it. */
function fakeRun({ dump = async file => fs.writeFile(file, ARCHIVE), list = LIST, read = async () => {} } = {}) {
  return jest.fn(async (command, args, options) => {
    if (command === TOOLS.pgDump) {
      await dump(args.find(arg => arg.startsWith('--file=')).slice('--file='.length), options);
      return 0;
    }
    if (args[0] === '--list') {
      if (list instanceof Error) throw list;
      await options.onChunk(Buffer.from(list));
      return list.length;
    }
    await read(options);
    return 0;
  });
}

describe('backup storage', () => {
  test('the default location is inside the appdata folder; an override is resolved', () => {
    expect(DEFAULT_PRE_CONTRACT_DUMP_ROOT).toBe('/app/data/schema-upgrade-backups');
    expect(resolvePreContractDumpRoot({ SCHEMA_UPGRADE_BACKUP_DIR: path.join(os.tmpdir(), 'x', '..', 'y') })).toBe(path.join(os.tmpdir(), 'y'));
  });

  test('entry names follow one grammar; anything else is ignored and cannot be addressed', () => {
    const id = newEntryId('pcd', new Date('2026-12-11T12:00:00.123Z'));
    expect(id).toMatch(/^pcd-20261211T120000Z-[a-f0-9]{8}$/);
    expect(classifyEntry(`${id}.dump`)).toEqual({ id, kind: 'dump' });
    expect(classifyEntry(`${id}.dump.partial`)).toEqual({ id, kind: 'dump_partial' });
    expect(classifyEntry(`${id}.manifest.json`)).toEqual({ id, kind: 'manifest' });
    for (const name of ['notes.txt', `${id}.sql`, 'pca-20261211T120000Z-0a1b2c3d.dump', '../x.dump']) expect(classifyEntry(name)).toBeNull();
    expect(() => storage.path('../../etc/passwd')).toThrow('pre_contract_entry_invalid');
    expect(() => newEntryId('xyz')).toThrow('pre_contract_entry_prefix_invalid');
  });

  test('prepare creates only the directory itself, privately; a missing parent is refused', async () => {
    expect(await storage.inspect()).toBe('missing');
    expect(await storage.list()).toEqual([]);
    await storage.prepare();
    expect(await storage.inspect()).toBe('ok');
    if (process.platform !== 'win32') expect((await fs.stat(root)).mode & 0o777).toBe(0o700);
    const orphan = createPreContractStorage({ root: path.join(root, 'missing-parent', 'child') });
    await expect(orphan.prepare()).rejects.toThrow('storage_unavailable');
  });

  test('on Linux a directory or file that is not private to this user is refused', async () => {
    const stat = (mode, extra = {}) => ({ isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false, uid: 1000,
      mode, nlink: 1, ...extra });
    const fileSystem = { mkdir: jest.fn(async () => { throw Object.assign(new Error('exists'), { code: 'EEXIST' }); }),
      lstat: jest.fn(async () => stat(0o40755)), realpath: async value => value };
    const shared = createPreContractStorage({ root: '/app/data/schema-upgrade-backups', fileSystem, platform: 'linux', euid: 1000 });
    await expect(shared.prepare()).rejects.toThrow('storage_unavailable');
    fileSystem.lstat.mockResolvedValue(stat(0o40700, { uid: 0 }));
    await expect(shared.prepare()).rejects.toThrow('storage_unavailable');
    fileSystem.lstat.mockResolvedValue(stat(0o120777, { isSymbolicLink: () => true }));
    await expect(shared.inspect()).rejects.toThrow('storage_unavailable');
    fileSystem.lstat.mockResolvedValue(stat(0o40700));
    await expect(shared.prepare()).resolves.toBe(path.resolve('/app/data/schema-upgrade-backups'));
  });

  test('JSON is written atomically and read back; malformed or oversized JSON reads as null', async () => {
    await storage.prepare();
    await storage.writeJsonAtomic(`${DUMP_ID}.manifest.json`, { a: 1 });
    expect(await names()).toEqual([`${DUMP_ID}.manifest.json`]);
    expect(await storage.readJson(`${DUMP_ID}.manifest.json`)).toEqual({ a: 1 });
    await expect(storage.writeJsonAtomic(`${DUMP_ID}.manifest.json`, { big: 'x'.repeat(20_000) })).rejects.toThrow('pre_contract_entry_too_large');
    await fs.writeFile(path.join(root, `${DUMP_ID}.manifest.json`), '{not json');
    expect(await storage.readJson(`${DUMP_ID}.manifest.json`)).toBeNull();
    expect(await storage.readJson('pcd-20261211T120000Z-ffffffff.manifest.json')).toBeNull();
  });

  test('free space is read for the directory, or for its parent before it exists', async () => {
    const statfs = jest.fn(async () => ({ bavail: 10, bsize: 4096 }));
    expect(await storage.availableBytes(statfs)).toBe(40_960);
    expect(statfs).toHaveBeenLastCalledWith(path.dirname(root));
    await storage.prepare();
    await storage.availableBytes(statfs);
    expect(statfs).toHaveBeenLastCalledWith(root);
  });
});

describe('pg_dump into the backup directory', () => {
  test('runs pg_dump with the custom format into an exclusive partial file, then renames it', async () => {
    await storage.prepare();
    const run = fakeRun();
    const progress = [];
    const result = await runPgDumpToFile({ storage, tools: TOOLS, connection: CONNECTION, dumpId: DUMP_ID, timeLimitMs: 600_000,
      run, onProgress: bytes => progress.push(bytes) });
    expect(result).toEqual({ file: `${DUMP_ID}.dump`, bytes: ARCHIVE.length });
    expect(await names()).toEqual([`${DUMP_ID}.dump`]);
    const [command, args, options] = run.mock.calls[0];
    expect(command).toBe('/usr/bin/pg_dump');
    expect(args).toEqual(['--format=custom', '--no-password', '--lock-wait-timeout=5000', `--file=${path.join(root, `${DUMP_ID}.dump.partial`)}`]);
    expect(options).toMatchObject({ timeoutMs: 600_000, requireOutput: false, classifyStderr: classifyToolStderr,
      environment: { PATH: '/usr/bin:/bin', LANG: 'C', PGHOST: '/run/postgresql', PGPORT: '5432', PGDATABASE: 'classifarr',
        PGUSER: 'cf_runtime', PGPASSWORD: 'secret', PGSSLMODE: 'disable', PGCONNECT_TIMEOUT: '5' } });
    expect(Object.keys(options.environment)).not.toContain('HOME');
    expect(progress.at(-1)).toBe(ARCHIVE.length);
    if (process.platform !== 'win32') expect((await fs.stat(path.join(root, `${DUMP_ID}.dump`))).mode & 0o777).toBe(0o600);
  });

  test.each([
    ['the time limit (SIGKILL)', toolError({ failure: 'timeout' }), 'dump_timeout'],
    ['a full disk reported by pg_dump', toolError({ failure: 'stderr', stderrClass: 'no_space' }), 'no_space_left'],
    ['a full disk while writing', toolError({ failure: 'sink', code: 'ENOSPC' }), 'no_space_left'],
    ['a missing pg_dump', toolError({ failure: 'spawn', spawnCode: 'ENOENT' }), 'pg_dump_missing'],
    ['any other tool failure', toolError({ failure: 'exit' }), 'dump_failed'],
    ['cancellation', toolError({ failure: 'cancelled' }), 'cancelled_by_administrator'],
  ])('%s maps to %s and removes the partial file', async (_label, error, reasonId) => {
    await storage.prepare();
    const run = fakeRun({ dump: async file => { await fs.writeFile(file, 'partial'); throw error; } });
    await expect(runPgDumpToFile({ storage, tools: TOOLS, connection: CONNECTION, dumpId: DUMP_ID, timeLimitMs: 1, run }))
      .rejects.toMatchObject({ name: 'PreContractDumpError', reasonId });
    expect(await names()).toEqual([]);
  });

  test('an empty archive is a failed dump', async () => {
    await storage.prepare();
    await expect(runPgDumpToFile({ storage, tools: TOOLS, connection: CONNECTION, dumpId: DUMP_ID, timeLimitMs: 1,
      run: fakeRun({ dump: async () => {} }) })).rejects.toMatchObject({ reasonId: 'dump_failed' });
    expect(await names()).toEqual([]);
  });

  test('an existing file of the same name is never overwritten', async () => {
    await storage.prepare();
    await fs.writeFile(path.join(root, `${DUMP_ID}.dump.partial`), 'other');
    await expect(runPgDumpToFile({ storage, tools: TOOLS, connection: CONNECTION, dumpId: DUMP_ID, timeLimitMs: 1, run: fakeRun() }))
      .rejects.toMatchObject({ reasonId: 'storage_write_failed' });
  });

  test('classification keeps fixed reasons only', () => {
    expect(classifyToolStderr('pg_dump: error: could not write: No space left on device')).toBe('no_space');
    expect(classifyToolStderr('pg_dump: error: permission denied for table x')).toBeNull();
    expect(classifyDumpFailure(Object.assign(new Error('aborted'), { name: 'AbortError' }), 'dump_failed').reasonId).toBe('cancelled_by_administrator');
    expect(classifyDumpFailure(new Error('EACCES /secret'), 'dump_failed').reasonId).toBe('storage_write_failed');
  });
});

describe('verification', () => {
  const archive = async () => {
    await storage.prepare();
    // 0600 like a real backup: on POSIX the storage refuses files others can read.
    await fs.writeFile(path.join(root, `${DUMP_ID}.dump`), ARCHIVE, { mode: 0o600 });
  };

  test('reads the table of contents, counts TABLE DATA entries and checks the header', () => {
    expect(parseRestoreList(LIST)).toEqual({ parsed: true, tableDataEntries: 2 });
    expect(parseRestoreList('3350; 0 16390 TABLE DATA public alpha x')).toEqual({ parsed: false, tableDataEntries: 1 });
    expect(parseRestoreList(LIST.replace('Format: CUSTOM', 'Format: TAR')).parsed).toBe(false);
  });

  test('list, full read-through and a streamed SHA-256 with the length', async () => {
    await archive();
    const run = fakeRun();
    const verified = await verifyDumpArchive({ storage, tools: TOOLS, file: `${DUMP_ID}.dump`, baseTables: 2, timeLimitMs: 5000, run });
    expect(verified).toEqual({ tableDataEntries: 2, sha256: createHash('sha256').update(ARCHIVE).digest('hex'), bytes: ARCHIVE.length,
      verification: { list: 'ok', readThrough: 'ok' } });
    expect(run.mock.calls.map(call => [call[0], call[1]])).toEqual([
      ['/usr/bin/pg_restore', ['--list', path.join(root, `${DUMP_ID}.dump`)]],
      ['/usr/bin/pg_restore', ['--file=/dev/null', path.join(root, `${DUMP_ID}.dump`)]],
    ]);
    expect(run.mock.calls[1][2]).toMatchObject({ requireOutput: false, timeoutMs: 5000 });
  });

  test.each([
    ['a table of contents that does not parse', { list: 'garbage' }, 2, 'verify_list_failed'],
    ['pg_restore --list failing', { list: toolError({ failure: 'exit' }) }, 2, 'verify_list_failed'],
    ['fewer TABLE DATA entries than base tables', {}, 3, 'verify_table_count_mismatch'],
    ['a read-through failure', { read: async () => { throw toolError({ failure: 'stderr' }); } }, 2, 'verify_read_failed'],
    ['a read-through timeout', { read: async () => { throw toolError({ failure: 'timeout' }); } }, 2, 'dump_timeout'],
  ])('%s fails with %s', async (_label, runOptions, baseTables, reasonId) => {
    await archive();
    await expect(verifyDumpArchive({ storage, tools: TOOLS, file: `${DUMP_ID}.dump`, baseTables, timeLimitMs: 5000, run: fakeRun(runOptions) }))
      .rejects.toMatchObject({ reasonId });
  });

  test('a hash read failure is verify_read_failed, or a cancellation when aborted', async () => {
    await archive();
    const broken = () => ({ async *[Symbol.asyncIterator]() { throw new Error('EIO'); } });
    await expect(verifyDumpArchive({ storage, tools: TOOLS, file: `${DUMP_ID}.dump`, baseTables: 2, timeLimitMs: 5000, run: fakeRun(),
      openStream: broken })).rejects.toMatchObject({ reasonId: 'verify_read_failed' });
    await expect(verifyDumpArchive({ storage, tools: TOOLS, file: `${DUMP_ID}.dump`, baseTables: 2, timeLimitMs: 5000, run: fakeRun(),
      openStream: broken, signal: AbortSignal.abort() })).rejects.toMatchObject({ reasonId: 'cancelled_by_administrator' });
  });
});

describe('one verified backup', () => {
  const take = (overrides = {}) => takeVerifiedDump({ storage, tools: TOOLS, toolVersion: '18.4', connection: CONNECTION, catalog: CATALOG,
    identity: IDENTITY, buildRevision: 'unknown', timeLimitMs: 600_000, run: fakeRun(), now: () => new Date('2026-12-11T12:00:00.000Z'),
    dumpId: DUMP_ID, ...overrides });

  test('writes the manifest last; the result is valid evidence for exactly this contract', async () => {
    await storage.prepare();
    const phases = [];
    const manifest = await take({ onPhase: (phase, info) => phases.push([phase, info]) });
    expect(phases).toEqual([['dump', { dumpId: DUMP_ID }], ['verify', { dumpId: DUMP_ID, bytes: ARCHIVE.length }]]);
    expect(await names()).toEqual([`${DUMP_ID}.dump`, `${DUMP_ID}.manifest.json`]);
    expect(manifest).toMatchObject({ contract: 'classifarr.pre-contract-dump.v1', dumpId: DUMP_ID, bytes: ARCHIVE.length,
      heldBefore: IDENTITY.heldBefore, ledgerDigest: IDENTITY.ledgerDigest, ledgerCount: 1, tableDataEntries: 2,
      serverVersionNum: 180004, pgDumpVersion: '18.4', databaseBytes: 1000, verification: { list: 'ok', readThrough: 'ok' } });
    expect(await storage.readJson(`${DUMP_ID}.manifest.json`)).toEqual(manifest);
    expect(isDumpValidForContract({ manifest, file: await storage.stat(`${DUMP_ID}.dump`), identity: IDENTITY,
      now: new Date('2026-12-11T12:30:00.000Z') }).valid).toBe(true);
  });

  test('a backup that took hours is current when it finishes: its age counts from the end of the verification', async () => {
    await storage.prepare();
    let time = Date.parse('2026-12-11T12:00:00.000Z');
    const run = fakeRun({ dump: async file => { await fs.writeFile(file, ARCHIVE); time += 50 * 60_000; }, read: async () => { time += 40 * 60_000; } });
    const manifest = await take({ run, now: () => new Date(time) });
    expect(manifest).toMatchObject({ createdAt: '2026-12-11T12:00:00.000Z', completedAt: '2026-12-11T13:30:00.000Z' });
    const file = await storage.stat(`${DUMP_ID}.dump`);
    const validAt = at => isDumpValidForContract({ manifest, file, identity: IDENTITY, now: new Date(at) });
    expect(validAt('2026-12-11T14:29:00.000Z')).toEqual({ valid: true, reason: null });
    expect(validAt('2026-12-11T14:31:00.000Z')).toEqual({ valid: false, reason: 'stale' });
  });

  test.each([
    ['verification', { run: fakeRun({ list: 'garbage' }) }, 'verify_list_failed'],
    ['the dump', { run: fakeRun({ dump: async () => { throw toolError({ failure: 'timeout' }); } }) }, 'dump_timeout'],
  ])('a failure in %s removes every file of the attempt', async (_label, overrides, reasonId) => {
    await storage.prepare();
    await expect(take(overrides)).rejects.toMatchObject({ reasonId });
    expect(await names()).toEqual([]);
  });

  test('a cancellation between dump and verification removes the attempt', async () => {
    await storage.prepare();
    const controller = new AbortController();
    const run = fakeRun({ dump: async file => { await fs.writeFile(file, ARCHIVE); controller.abort(); } });
    await expect(take({ run, signal: controller.signal })).rejects.toMatchObject({ reasonId: 'cancelled_by_administrator' });
    expect(await names()).toEqual([]);
  });

  test('another attempt\'s files are never touched', async () => {
    await storage.prepare();
    const other = 'pcd-20261211T110000Z-ffffffff';
    await fs.writeFile(path.join(root, `${other}.dump`), 'keep');
    await expect(take({ run: fakeRun({ list: 'garbage' }) })).rejects.toBeTruthy();
    expect(await names()).toEqual([`${other}.dump`]);
  });
});
