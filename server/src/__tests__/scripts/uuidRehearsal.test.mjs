/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loadReferenceManifest } from '../../scripts/referenceManifest/manifestSchema.mjs';
import { loadReferenceAmplifier, validateReferenceAmplifier } from '../../scripts/uuidRehearsal/amplifierHints.mjs';
import { computeGroupSteps, offsetOverflowIssues, resolveAmplifierPlan, shiftedKey, topologicalOrder }
  from '../../scripts/uuidRehearsal/amplifierPlan.mjs';
import { buildCloneStatement, transformExpression } from '../../scripts/uuidRehearsal/amplifier.mjs';
import { parseIndexDefinition, parseSnapshotCatalog } from '../../scripts/uuidRehearsal/catalogShape.mjs';
import { RehearsalRefusal, assertCustomFormatDump, parseRehearsalArguments } from '../../scripts/uuidRehearsal/arguments.mjs';
import { decideDiskAdmission, dockerDesktopDiskImageCandidates, measureRehearsalFreeBytes, parseDfAvailableBytes }
  from '../../scripts/uuidRehearsal/diskAdmission.mjs';
import { compareEvidenceHashes, hashEvidenceColumn, immutableEvidenceColumns } from '../../scripts/uuidRehearsal/evidenceHashes.mjs';
import { SOURCE_LIMITATION, createReceipt, createRunId, toReceiptJson, validateReceipt, writeReceipt }
  from '../../scripts/uuidRehearsal/receipt.mjs';
import { catalogDifference, seededRandom } from '../../scripts/uuidRehearsal/interruption.mjs';
import { BOUNDARY_LOCK_KEY, GATED_AFTER, GATED_BASE, GATED_CONTRACT, GATED_CONTRACT_STATEMENTS, GATED_EXPAND, GATED_REBUILD,
  GATED_REBUILD_STATEMENTS, GATED_REBUILD_TABLES, contractWithBoundaryWait, gatedFixtureFiles, rebuildWithBoundaryWait }
  from '../../scripts/uuidRehearsal/gatedFixtures.mjs';
import { compareSnapshots, rebuiltTables } from '../../scripts/uuidRehearsal/verifier.mjs';
import { main } from '../../scripts/runUuidRehearsal.mjs';
import { lintProgramMigration } from '../../../../scripts/migration-rules.mjs';

const SNAPSHOT = path.resolve(import.meta.dirname, '../../../../database/schema/current.sql');
const manifest = loadReferenceManifest();
const hints = loadReferenceAmplifier();
const catalog = parseSnapshotCatalog(fs.readFileSync(SNAPSHOT, 'utf8'));

function cloneCatalog(source) {
  return { tables: new Map([...source.tables].map(([name, table]) => [name, { ...table, columns: new Map(table.columns) }])) };
}

describe('the amplifier plan against the current snapshot, manifest and hints', () => {
  const plan = resolveAmplifierPlan({ manifest, hints, catalog });

  test('resolves with no issues: every table is classified and every cloned unique index changes per copy', () => {
    expect(plan.issues).toEqual([]);
  });

  test('every manifest key table is cloned by default or carries an explicit hint', () => {
    for (const { table } of manifest.keys) {
      const entry = plan.tables.get(table);
      expect(entry).toBeDefined();
      if (!entry.amplify) expect(hints.tables[table]).toMatchObject({ amplify: false });
    }
    const skipped = [...plan.tables.values()].filter(table => !table.amplify).map(table => table.name).sort();
    expect(skipped).toEqual(Object.entries(hints.tables).filter(([, hint]) => hint.amplify === false)
      .map(([name]) => name).filter(name => catalog.tables.has(name)).sort());
  });

  test('fails closed on a table neither the manifest nor the hints know', () => {
    const extended = cloneCatalog(catalog);
    extended.tables.set('unreviewed_new_table', { name: 'unreviewed_new_table', columns: new Map([['id', { name: 'id', type: 'integer' }]]),
      primaryKey: ['id'], uniqueIndexes: [] });
    expect(resolveAmplifierPlan({ manifest, hints, catalog: extended }).issues)
      .toContainEqual(expect.objectContaining({ code: 'table_unclassified', subject: 'unreviewed_new_table' }));
  });

  test('a stale hint fails; a manifest table an older schema lacks does not', () => {
    const stale = { ...hints, tables: { ...hints.tables, no_such_table: { amplify: false, category: 'configuration',
      reason: 'A hint for a table that no schema has ever had.' } } };
    expect(resolveAmplifierPlan({ manifest, hints: stale, catalog }).issues)
      .toContainEqual(expect.objectContaining({ code: 'hint_unknown_table', subject: 'no_such_table' }));
    const older = cloneCatalog(catalog);
    older.tables.delete('schema_upgrade_work');
    expect(resolveAmplifierPlan({ manifest, hints, catalog: older }).issues).toEqual([]);
  });

  test('a unique index with no column that changes per copy fails the plan', () => {
    const withoutTransform = { ...hints, tables: { ...hints.tables } };
    delete withoutTransform.tables.users;
    expect(resolveAmplifierPlan({ manifest, hints: withoutTransform, catalog }).issues)
      .toContainEqual(expect.objectContaining({ code: 'unique_uncovered', subject: expect.stringContaining('users') }));
  });

  test('orders parents before children and reports both self-references', () => {
    expect(plan.selfReferences).toEqual(['content_presets.based_on_preset_id', 'policy_intents.replaced_by_intent_id']);
    const position = name => plan.order.indexOf(name);
    expect(position('libraries')).toBeLessThan(position('classification_history'));
    expect(position('classification_history')).toBeLessThan(position('classification_retry_lineage_proofs'));
    expect(position('media_server')).toBeLessThan(position('libraries'));
  });

  test('a polymorphic reference puts its targets in one offset group', () => {
    const group = [...plan.groups.values()].find(members => members.includes('radarr_config'));
    expect(group).toEqual(['radarr_config', 'sonarr_config']);
  });

  test('the hints file validates and the skipped tables name a category and reason', () => {
    expect(validateReferenceAmplifier(hints)).toEqual([]);
    for (const hint of Object.values(hints.tables).filter(entry => entry.amplify === false)) {
      expect(hint.reason.length).toBeGreaterThanOrEqual(20);
    }
  });
});

describe('topological order', () => {
  test('self-references do not block a table; a cycle is reported', () => {
    const edges = [
      { parent: 'a', child: 'b', id: 'b.a_id' },
      { parent: 'b', child: 'b', id: 'b.parent_id' },
      { parent: 'b', child: 'c', id: 'c.b_id' },
    ];
    expect(topologicalOrder(['c', 'b', 'a'], edges)).toEqual({ order: ['a', 'b', 'c'], selfReferences: ['b.parent_id'], cyclic: [] });
    const cyclic = topologicalOrder(['x', 'y', 'z'], [{ parent: 'x', child: 'y', id: 'y.x' }, { parent: 'y', child: 'x', id: 'x.y' }]);
    expect(cyclic.order).toEqual(['z']);
    expect(cyclic.cyclic).toEqual(['x', 'y']);
  });
});

describe('key-offset arithmetic', () => {
  test('a group step is its largest issued key plus the gap; copies shift by multiples of it', () => {
    const steps = computeGroupSteps({ groups: new Map([['radarr_config', ['radarr_config', 'sonarr_config']], ['users', ['users']]]),
      maxKeys: new Map([['radarr_config', 3n], ['sonarr_config', 41n], ['users', 0n]]), gap: 1000 });
    expect(steps).toEqual(new Map([['radarr_config', 1041n], ['users', 1000n]]));
    expect(shiftedKey(7, 0, 1041n)).toBe(7n);
    expect(shiftedKey(7, 3, 1041n)).toBe(3130n);
    // Copies never collide: copy c of key v lands in [c*step, (c+1)*step).
    const written = new Set();
    for (let copy = 0; copy < 10; copy += 1) for (let key = 1; key <= 41; key += 1) written.add(shiftedKey(key, copy, 1041n));
    expect(written.size).toBe(410);
  });

  test('copies that would overflow an integer column fail the plan', () => {
    const table = { name: 't', amplify: true, columns: [{ name: 'id', type: 'integer', rule: { kind: 'offset', group: 't' } },
      { name: 'small', type: 'smallint', rule: { kind: 'offset', group: 't' } }] };
    const plan = { tables: new Map([['t', table]]) };
    expect(offsetOverflowIssues({ plan, steps: new Map([['t', 4_000n]]), k: 10 }).map(entry => entry.subject)).toEqual(['t.small']);
    expect(offsetOverflowIssues({ plan, steps: new Map([['t', 300_000_000n]]), k: 10 }).map(entry => entry.code))
      .toEqual(['offset_overflow', 'offset_overflow']);
  });
});

describe('unique transforms and the clone statement', () => {
  test('each transform kind is deterministic per copy and bounded by the column length', () => {
    expect(transformExpression({ kind: 'suffix' }, 'src.name', 'c.n', { maxLength: 100 }))
      .toBe("left(src.name::text, 100 - length('_c' || c.n::text)) || '_c' || c.n::text");
    expect(transformExpression({ kind: 'hex', prefix: 'policy:x:' }, 'src.k', 'c.n'))
      .toBe("'policy:x:' || left(encode(sha256(convert_to(src.k::text || ':' || c.n::text, 'UTF8')), 'hex'), 64)");
    expect(transformExpression({ kind: 'token', prefix: 'cf_', length: 22 }, 'src.nonce', 'c.n')).toContain("left(translate(encode(sha256(");
    expect(transformExpression({ kind: 'uuid' }, 'src.id', 'c.n')).toBe("md5(convert_to(src.id::text || ':' || c.n::text, 'UTF8'))::uuid");
    expect(() => transformExpression({ kind: 'other' }, 'v', 'c.n')).toThrow('amplifier_transform_unknown');
  });

  test('a clone statement shifts keys and references, transforms unique text and skips generated columns', () => {
    const plan = resolveAmplifierPlan({ manifest, hints, catalog });
    const steps = computeGroupSteps({ groups: plan.groups, maxKeys: new Map(), gap: 1000 });
    const users = buildCloneStatement(plan.tables.get('users'), { steps, copies: 3 });
    expect(users).toContain('INSERT INTO public."users"');
    expect(users).toContain('src."id" + c.n * 1000::bigint');
    expect(users).toContain("|| '_c' || c.n::text");
    expect(users).toContain('generate_series(1, 2) AS c(n)');
    const conflicts = buildCloneStatement(plan.tables.get('learning_conflicts'), { steps, copies: 3 });
    if (conflicts) expect(conflicts).not.toContain('"net_confidence"');
    const receipts = plan.tables.get('database_health_transition_receipts');
    if (receipts.amplify) expect(buildCloneStatement(receipts, { steps, copies: 2 })).toContain('OVERRIDING SYSTEM VALUE');
    expect(buildCloneStatement(plan.tables.get('users'), { steps, copies: 1 })).toBeNull();
  });

  test('index definitions parse into columns, JSON members and expressions', () => {
    expect(parseIndexDefinition("CREATE UNIQUE INDEX t_key ON public.t USING btree (((payload ->> 'media_item_id'::text)), kind) WHERE (status = 'pending'::text)"))
      .toMatchObject({ name: 't_key', partial: true, elements: [{ column: 'payload', jsonKey: 'media_item_id' }, { column: 'kind' }] });
  });
});

describe('evidence hashing', () => {
  test('every immutable manifest entry is covered by a hashed column or listed as external only', () => {
    const { entries, columns, externalOnly } = immutableEvidenceColumns(manifest);
    expect(entries).toHaveLength(50);
    expect(columns.length).toBeGreaterThan(0);
    for (const entry of entries) {
      if (entry.locations.length === 0) expect(externalOnly).toContain(entry.entry.slice('surface:'.length));
      else for (const location of entry.locations) expect(columns).toContain(location);
    }
  });

  function fakeClient(rows, { keys = ['id'], present = true } = {}) {
    let offset = 0;
    return {
      query: jest.fn(async (text) => {
        if (text.includes('a.attname = $2')) return { rows: present ? [{ '?column?': 1 }] : [] };
        if (text.includes('x.indisprimary')) return { rows: keys.map(name => ({ name })) };
        if (text.startsWith('FETCH')) {
          const size = Number(text.match(/FETCH FORWARD (\d+)/)[1]);
          const batch = rows.slice(offset, offset + size);
          offset += batch.length;
          return { rows: batch };
        }
        return { rows: [] };
      }),
    };
  }

  test('the digest is sha256 over one JSON line per row in key order, read in batches', async () => {
    const rows = [{ key: '1', value: '{"a": 1}' }, { key: '2', value: null }, { key: '3', value: 'x' }];
    const expected = createHash('sha256').update(rows.map(row => `${JSON.stringify([row.key, row.value])}\n`).join('')).digest('hex');
    const client = fakeClient(rows);
    await expect(hashEvidenceColumn(client, { table: 'audit_log', column: 'metadata', fetchRows: 2 }))
      .resolves.toEqual({ table: 'audit_log', column: 'metadata', status: 'hashed', rows: 3, sha256: expected });
    const statements = client.query.mock.calls.map(call => call[0]);
    expect(statements.some(text => text.startsWith('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY'))).toBe(true);
    expect(statements.find(text => text.includes('DECLARE'))).toContain('ORDER BY "id"');
    expect(statements.filter(text => text.startsWith('FETCH'))).toHaveLength(2);
  });

  test('a missing column is absent, a table without a key is refused, and a changed digest names the column', async () => {
    await expect(hashEvidenceColumn(fakeClient([], { present: false }), { table: 'a', column: 'b' }))
      .resolves.toMatchObject({ status: 'absent', sha256: null });
    await expect(hashEvidenceColumn(fakeClient([], { keys: [] }), { table: 'a', column: 'b' })).rejects.toThrow('has no primary key');
    await expect(hashEvidenceColumn(fakeClient([]), { table: 'a;drop', column: 'b' })).rejects.toThrow('evidence_hash_identifier_invalid');
    const before = { 'a.x': { status: 'hashed', rows: 2, sha256: 'f'.repeat(64) }, 'b.y': { status: 'hashed', rows: 1, sha256: 'e'.repeat(64) } };
    expect(compareEvidenceHashes(before, { ...before })).toEqual([]);
    expect(compareEvidenceHashes(before, { ...before, 'b.y': { status: 'hashed', rows: 1, sha256: 'd'.repeat(64) } })).toEqual(['b.y']);
    expect(compareEvidenceHashes(before, { 'a.x': before['a.x'] })).toEqual(['b.y']);
  });
});

describe('the receipt', () => {
  const minimal = () => {
    const receipt = createReceipt({ runId: '20261212T101500Z-1a2b3c4d', startedAt: '2026-12-12T10:15:00.000Z',
      source: { kind: 'synthetic' }, copies: 2, seed: 7 });
    receipt.identifiers.pinnedRelease = { tag: 'v0.48.4-beta', commit: 'a'.repeat(40) };
    receipt.sizes.sourceDatabaseBytes = 24_000_000n;
    receipt.checks.push({ id: 'ledger_complete', status: 'passed', detail: '345 files' });
    return receipt;
  };

  test('a filled receipt validates, BigInt values become numbers, and the limitation is fixed text', () => {
    const valid = validateReceipt(toReceiptJson(minimal()));
    expect(valid.sizes.sourceDatabaseBytes).toBe(24_000_000);
    expect(valid.source.limitation).toBe(SOURCE_LIMITATION);
    expect(() => validateReceipt({ ...toReceiptJson(minimal()), source: { ...valid.source, limitation: 'none' } })).toThrow('out of contract');
    expect(() => validateReceipt({ ...toReceiptJson(minimal()), checks: [{ id: 'x', status: 'maybe', detail: '' }] })).toThrow('checks');
    expect(() => validateReceipt({ ...toReceiptJson(minimal()), surprise: true })).toThrow('out of contract');
    expect(() => toReceiptJson({ value: 2n ** 60n })).toThrow('rehearsal_receipt_value_out_of_range');
  });

  test('run ids are sortable timestamps with a random suffix, and the receipt is the only file written', () => {
    expect(createRunId(new Date('2026-12-12T10:15:00.123Z'), () => '0a1b2c3d')).toBe('20261212T101500Z-0a1b2c3d');
    expect(() => createRunId(new Date(), () => '../x')).toThrow('rehearsal_run_id_invalid');
    const written = new Map();
    const fileSystem = { mkdirSync: jest.fn(), writeFileSync: (file, text) => written.set(file, text) };
    const file = writeReceipt(minimal(), { root: path.join('root', 'uuid-rehearsal'), fileSystem });
    expect(file).toBe(path.join('root', 'uuid-rehearsal', '20261212T101500Z-1a2b3c4d', 'receipt.json'));
    expect([...written.keys()]).toEqual([file]);
    expect(JSON.parse(written.get(file)).contract).toBe('classifarr.uuid-rehearsal-receipt.v1');
  });
});

describe('arguments', () => {
  const noFiles = { statSync: () => { throw new Error('missing'); } };

  test.each([
    ['postgres://user:secret@db.example:5432/classifarr'],
    ['postgresql:///classifarr'],
    ['host=db.example dbname=classifarr'],
    ['--host'], ['--database-url=postgres://x'], ['--connection-string'], ['--target'],
  ])('refuses %s as a live target', (argument) => {
    expect(() => parseRehearsalArguments([argument, 'x'], { fileSystem: noFiles })).toThrow(RehearsalRefusal);
    expect(() => parseRehearsalArguments([argument, 'x'], { fileSystem: noFiles })).toThrow(/never connects|Refusing/);
  });

  test('refuses a connection string given as the dump path and a file that is not a custom-format dump', () => {
    expect(() => parseRehearsalArguments(['--dump', 'postgres://db/x'], { fileSystem: noFiles })).toThrow('never connects');
    const plain = { statSync: () => ({ isFile: () => true, size: 100 }), openSync: () => 3, closeSync: () => {},
      readSync: (_fd, buffer) => buffer.write('-- SQ') };
    expect(() => assertCustomFormatDump('plain.sql', { fileSystem: plain })).toThrow('not a custom-format archive');
    const custom = { ...plain, readSync: (_fd, buffer) => buffer.write('PGDMP') };
    expect(parseRehearsalArguments(['--dump', 'x.dump', '--copies', '4', '--seed', '9'], { fileSystem: custom, cwd: path.resolve('/work') }))
      .toEqual({ source: { kind: 'dump', path: path.resolve('/work', 'x.dump'), bytes: 100 }, copies: 4, seed: 9, interruption: true, help: false });
  });

  test('defaults to the synthetic set at ten copies; bounds and conflicting sources are refused', () => {
    expect(parseRehearsalArguments([], { randomSeed: () => 5 })).toEqual({ source: { kind: 'synthetic' }, copies: 10, seed: 5,
      interruption: true, help: false });
    expect(parseRehearsalArguments(['--no-interruption', '-k', '2'], { randomSeed: () => 1 })).toMatchObject({ copies: 2, interruption: false });
    expect(() => parseRehearsalArguments(['--copies', '0'])).toThrow('between 1 and 20');
    expect(() => parseRehearsalArguments(['--copies', '21'])).toThrow('between 1 and 20');
    expect(() => parseRehearsalArguments(['--synthetic', '--dump', 'x'])).toThrow('Choose one source');
    expect(() => parseRehearsalArguments(['--frobnicate'])).toThrow('Unknown argument');
  });

  test('the command refuses a live target before loading anything, and configures stdout-only logging first', async () => {
    const saved = { file: process.env.FILE_LOGGING_ENABLED, level: process.env.LOG_LEVEL };
    const stderr = { write: jest.fn() };
    const loadRuntime = jest.fn(async () => {
      expect(process.env.FILE_LOGGING_ENABLED).toBe('false');
      throw new Error('isolated runtime probe');
    });
    try {
      await expect(main({ argv: ['postgres://db/classifarr'], loadRuntime, stderr })).resolves.toBe(2);
      expect(loadRuntime).not.toHaveBeenCalled();
      expect(stderr.write.mock.calls[0][0]).toContain('never connects');
      await expect(main({ argv: ['--copies', '2'], loadRuntime, stderr, stdout: { write: () => {} } })).rejects.toThrow('isolated runtime probe');
    } finally {
      if (saved.file === undefined) delete process.env.FILE_LOGGING_ENABLED;
      else process.env.FILE_LOGGING_ENABLED = saved.file;
      if (saved.level === undefined) delete process.env.LOG_LEVEL;
      else process.env.LOG_LEVEL = saved.level;
    }
  });
});

describe('disk admission', () => {
  const GiB = 1024n ** 3n;

  test('admits only when about twice the estimated amplified size is free; refuses when unmeasured', () => {
    expect(decideDiskAdmission({ databaseBytes: GiB, copies: 10, freeBytes: 25n * GiB })).toMatchObject({ admitted: true,
      estimatedBytes: 10n * GiB, requiredBytes: 20n * GiB });
    const refused = decideDiskAdmission({ databaseBytes: GiB, copies: 10, freeBytes: 19n * GiB });
    expect(refused).toMatchObject({ admitted: false });
    expect(refused.reason).toContain('Use fewer copies');
    expect(decideDiskAdmission({ databaseBytes: GiB, copies: 2, freeBytes: null })).toMatchObject({ admitted: false,
      reason: expect.stringContaining('could not be measured') });
  });

  test('df output parses; the smallest of the container and Docker Desktop host measurements counts', async () => {
    const df = 'Filesystem 1024-blocks Used Available Capacity Mounted on\noverlay 100 10 2048 1% /';
    expect(parseDfAvailableBytes(df)).toBe(2048n * 1024n);
    expect(parseDfAvailableBytes('garbage')).toBeNull();
    const execInContainer = async () => ({ exitCode: 0, output: df });
    const host = { existsSync: () => true, statfsSync: () => ({ bavail: 10, bsize: 4096 }) };
    await expect(measureRehearsalFreeBytes({ execInContainer, paths: ['/data'], operatingSystem: 'Docker Desktop', fileSystem: host,
      candidates: ['C:/docker/disk.vhdx'] })).resolves.toMatchObject({ freeBytes: 40960n, note: null });
    await expect(measureRehearsalFreeBytes({ execInContainer, paths: ['/data'], operatingSystem: 'Ubuntu 24.04', fileSystem: host }))
      .resolves.toMatchObject({ freeBytes: 2048n * 1024n });
    await expect(measureRehearsalFreeBytes({ execInContainer, paths: ['/data'], operatingSystem: 'Docker Desktop',
      fileSystem: { existsSync: () => false }, candidates: ['C:/missing.vhdx'] })).resolves.toMatchObject({ freeBytes: null });
    await expect(measureRehearsalFreeBytes({ execInContainer: async () => ({ exitCode: 1, output: '' }), paths: ['/data'],
      operatingSystem: 'Ubuntu' })).resolves.toMatchObject({ freeBytes: null, note: expect.stringContaining('df could not measure') });
  });

  describe('the Docker Desktop disk image on Windows', () => {
    const env = { APPDATA: 'roaming', LOCALAPPDATA: 'local' }, moved = path.join('drive', 'DockerData');
    const find = (settings, asked = []) => dockerDesktopDiskImageCandidates({ platform: 'win32', env, home: 'home', fileSystem: {
      readFileSync: (...args) => { asked.push(args[0]); if (settings === null) throw new Error('missing'); return settings; } } });
    const usual = [path.join('local', 'Docker', 'wsl', 'disk', 'docker_data.vhdx'), path.join('local', 'Docker', 'wsl', 'data', 'ext4.vhdx')];

    test('is looked for only in the folder that Docker Desktop was told to use', () => {
      const asked = [];
      expect(find(JSON.stringify({ CustomWslDistroDir: moved }), asked))
        .toEqual([path.join(moved, 'disk', 'docker_data.vhdx'), path.join(moved, 'data', 'ext4.vhdx')]);
      expect(asked).toEqual([path.join('roaming', 'Docker', 'settings-store.json')]);
    });

    test.each([['no settings file', null], ['a file that is not JSON', '{'], ['no moved folder', '{}'], ['an empty folder', '{"CustomWslDistroDir":" "}'],
      ['a folder that is not text', '{"CustomWslDistroDir":7}'], ['no settings in it', 'null']])('is looked for in the usual folder with %s', (_name, settings) => {
      expect(find(settings)).toEqual(usual);
    });
  });
});

describe('interruption helpers and the test-only gated files', () => {
  test('kill points replay from the seed', () => {
    const first = seededRandom(42);
    const second = seededRandom(42);
    const values = Array.from({ length: 5 }, () => first());
    expect(Array.from({ length: 5 }, () => second())).toEqual(values);
    expect(values.every(value => value >= 0 && value < 1)).toBe(true);
    expect(seededRandom(43)()).not.toBe(values[0]);
  });

  test('catalog differences ignore dump headers and section order, and name the first differing line', () => {
    const a = '-- Dumped by pg_dump version 18.1\n--\n-- Name: a; Type: TABLE\n--\nCREATE TABLE a ();\n--\n-- Name: b; Type: TABLE\n--\nCREATE TABLE b ();\n';
    const b = '-- Dumped by pg_dump version 18.4\n--\n-- Name: b; Type: TABLE\n--\nCREATE TABLE b ();\n--\n-- Name: a; Type: TABLE\n--\nCREATE TABLE a ();\n';
    expect(catalogDifference(a, b)).toBeNull();
    expect(catalogDifference(a, b.replace('CREATE TABLE b ();', 'CREATE TABLE b (x int);'))).toMatchObject({ left: 'CREATE TABLE b ();' });
  });

  test('the gated files pass the packaged migration rules, and each boundary variant waits exactly once', () => {
    const files = gatedFixtureFiles();
    for (const file of [GATED_BASE, GATED_EXPAND, GATED_CONTRACT, GATED_REBUILD, GATED_AFTER]) {
      expect(lintProgramMigration(files[file], { rebuildTables: GATED_REBUILD_TABLES })).toEqual([]);
    }
    expect(Object.keys(files).sort()).toEqual(Object.keys(files));
    for (let boundary = 0; boundary <= GATED_CONTRACT_STATEMENTS.length; boundary += 1) {
      const variant = contractWithBoundaryWait(boundary);
      expect(lintProgramMigration(variant)).toEqual([]);
      expect(variant.match(/pg_advisory_xact_lock/g)).toHaveLength(1);
    }
    expect(() => contractWithBoundaryWait(GATED_CONTRACT_STATEMENTS.length + 1)).toThrow('gated_boundary_invalid');
    for (let boundary = 0; boundary <= GATED_REBUILD_STATEMENTS.length; boundary += 1) {
      const variant = rebuildWithBoundaryWait(boundary);
      // The wait is the only statement the rebuild rules refuse: it exists only in the drill.
      expect(lintProgramMigration(variant, { rebuildTables: GATED_REBUILD_TABLES })).toEqual([
        expect.stringContaining(`found: SELECT pg_advisory_xact_lock(${BOUNDARY_LOCK_KEY})`)]);
      expect(variant.match(/pg_advisory_xact_lock/g)).toHaveLength(1);
    }
    expect(() => rebuildWithBoundaryWait(-1)).toThrow('gated_boundary_invalid');
  });
});

describe('verification of a rebuilt table', () => {
  const snapshot = ({ count, type, defaultExpression = null, jsonTotal = '4' }) => ({
    counts: { rag_logs: count, users: '3' },
    references: {},
    jsonPaths: { 'rag_logs.details#$.error_id': { status: 'checked', total: jsonTotal, unresolved: '0' } },
    keys: {},
    lookups: {},
    keyShapes: { rag_logs: { type, default: defaultExpression }, users: { type: 'integer', default: "nextval('users_id_seq'::regclass)" } },
  });
  const before = snapshot({ count: '40', type: 'bigint', defaultExpression: "nextval('rag_logs_id_seq'::regclass)" });

  test('a marked table that a rebuild emptied and re-keyed passes; its counts and JSON paths are not compared', () => {
    const after = snapshot({ count: '0', type: 'uuid', defaultExpression: 'uuidv7()', jsonTotal: '0' });
    expect(rebuiltTables(before, after, ['rag_logs'])).toEqual(['rag_logs']);
    expect(compareSnapshots(before, after, { rebuildTables: ['rag_logs'] })).toEqual([]);
  });

  test('a rebuilt table that still holds rows or lacks the uuidv7() default fails', () => {
    const after = snapshot({ count: '2', type: 'uuid', defaultExpression: 'gen_random_uuid()', jsonTotal: '1' });
    expect(compareSnapshots(before, after, { rebuildTables: ['rag_logs'] })).toEqual([
      'rebuilt table rag_logs holds 2 row(s); a rebuild empties it',
      'rebuilt table rag_logs key default is gen_random_uuid(), not uuidv7()',
      'JSON path rag_logs.details#$.error_id of a rebuilt table holds 1 value(s)',
    ]);
  });

  test('emptying a table the manifest does not mark, or converting a key outside a rebuild, fails closed', () => {
    const after = snapshot({ count: '0', type: 'uuid', defaultExpression: 'uuidv7()', jsonTotal: '0' });
    expect(rebuiltTables(before, after, [])).toEqual([]);
    expect(compareSnapshots(before, after)).toEqual([
      'key of rag_logs changed from bigint to uuid outside a rebuild; legacy lookups after a contract are not verified yet',
      'row count of rag_logs changed from 40 to 0',
      'JSON path rag_logs.details#$.error_id holds 0 value(s), not 4',
    ]);
    // A marked table that was not converted in this run is compared as before.
    const unchanged = snapshot({ count: '40', type: 'bigint', defaultExpression: "nextval('rag_logs_id_seq'::regclass)" });
    expect(compareSnapshots(before, unchanged, { rebuildTables: ['rag_logs'] })).toEqual([]);
  });
});
