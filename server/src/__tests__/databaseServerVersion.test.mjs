/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { jest } from '@jest/globals';
import {
  MINIMUM_POSTGRES_MAJOR,
  POSTGRES_VERSION_UNSUPPORTED,
  describeServerVersion,
  formatServerVersion,
  readDatabaseServerVersion,
} from '../services/databaseServerVersion.mjs';
import { verifyRuntimeSchemaReadiness } from '../services/databaseSchemaReadiness.mjs';

const VERSION_SQL = "SELECT current_setting('server_version_num')::int AS version_num";

describe('Database server version reader', () => {
  test.each([
    [180007, { versionNum: 180007, major: 18, minimumMajor: 18, supported: true }, '18.7'],
    [180000, { versionNum: 180000, major: 18, minimumMajor: 18, supported: true }, '18.0'],
    [170004, { versionNum: 170004, major: 17, minimumMajor: 18, supported: false }, '17.4'],
    [190001, { versionNum: 190001, major: 19, minimumMajor: 18, supported: true }, '19.1'],
    [90624, { versionNum: 90624, major: 9, minimumMajor: 18, supported: false }, '9.6.24'],
  ])('describes %i', async (versionNum, description, text) => {
    expect(describeServerVersion(versionNum)).toEqual(description);
    expect(Object.isFrozen(describeServerVersion(versionNum))).toBe(true);
    expect(formatServerVersion(versionNum)).toBe(text);
    const queryable = { query: jest.fn(async () => ({ rows: [{ version_num: versionNum }] })) };
    await expect(readDatabaseServerVersion(queryable)).resolves.toEqual(description);
    expect(queryable.query.mock.calls).toEqual([[VERSION_SQL]]);
  });

  test.each([undefined, null, '180007', 180007.5, 9999, -1, Number.MAX_SAFE_INTEGER + 1])('refuses %p', value => {
    expect(() => describeServerVersion(value)).toThrow('postgres_version_unreadable');
  });

  test.each([{ rows: [] }, {}, undefined])('a missing row is unreadable: %j', async result => {
    await expect(readDatabaseServerVersion({ query: async () => result })).rejects.toThrow('postgres_version_unreadable');
  });

  test('the minimum and the reason id are fixed', () => {
    expect(MINIMUM_POSTGRES_MAJOR).toBe(18);
    expect(POSTGRES_VERSION_UNSUPPORTED).toBe('postgres_version_unsupported');
  });
});

describe('Schema readiness PostgreSQL admission', () => {
  const LICENCE = '-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0';
  const LEGACY = '20261122_200000_widen_reclassification_history_links.sql';
  const PROGRAM = '20990101_000000_readiness_program_fixture.sql';
  const restricted = Object.fromEntries(['direct_login', 'restricted', 'no_membership',
    'no_database_create', 'no_schema_create', 'no_ownership'].map(key => [key, true]));
  let directory;

  beforeAll(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'classifarr-readiness-admission-'));
    fs.writeFileSync(path.join(directory, LEGACY), `${LICENCE}\nSELECT 1;\n`);
    fs.writeFileSync(path.join(directory, PROGRAM), `${LICENCE}\n-- classifarr-migration: class=additive\nSELECT 1;\n`);
  });
  afterAll(() => fs.rmSync(directory, { recursive: true, force: true }));

  function setup({ ledger, versionNum }) {
    const client = new EventEmitter();
    client.release = jest.fn();
    client.query = jest.fn(async sql => {
      if (sql.includes('AS direct_login')) return { rows: [restricted] };
      if (sql.includes("to_regclass('public.schema_migrations')")) return { rows: [{ ledger: 'schema_migrations' }] };
      if (sql.startsWith('SELECT filename')) return { rows: ledger.map(filename => ({ filename })) };
      if (sql === VERSION_SQL) return { rows: [{ version_num: versionNum }] };
      return { rows: [] };
    });
    const database = { pool: { connect: jest.fn().mockResolvedValue(client) } };
    const statements = () => client.query.mock.calls.map(([sql]) => sql);
    return { client, statements, verify: environment => verifyRuntimeSchemaReadiness({ database, environment }) };
  }

  test.each([
    ['applied', [LEGACY, PROGRAM]],
    ['pending', [LEGACY]],
  ])('a packaged program file refuses below 18 when it is %s, before the completeness check', async (_state, ledger) => {
    const s = setup({ ledger, versionNum: 170004 });
    await expect(s.verify({ MIGRATIONS_DIR: directory })).rejects.toThrow(POSTGRES_VERSION_UNSUPPORTED);
    const statements = s.statements();
    expect(statements.indexOf(VERSION_SQL)).toBeGreaterThan(statements.findIndex(sql => sql.startsWith('SELECT filename')));
    expect(statements).not.toContain('COMMIT');
    expect(statements[0]).toBe('BEGIN READ ONLY');
    expect(statements.some(sql => /\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER)\s+(?:TABLE|INTO|ROLE|EXTENSION)/.test(sql))).toBe(false);
    expect(s.client.release).toHaveBeenCalledWith(true);
  });

  test('a packaged program file is ready at 18 once applied, and still needs maintenance while pending', async () => {
    await expect(setup({ ledger: [LEGACY, PROGRAM], versionNum: 180007 }).verify({ MIGRATIONS_DIR: directory }))
      .resolves.toEqual({ status: 'ready', total: 2 });
    await expect(setup({ ledger: [LEGACY], versionNum: 180007 }).verify({ MIGRATIONS_DIR: directory }))
      .rejects.toThrow('schema_maintenance_required');
  });

  test('an unknown ledger row is reported before the server version', async () => {
    const s = setup({ ledger: [LEGACY, PROGRAM, '20990102_000000_newer.sql'], versionNum: 170004 });
    await expect(s.verify({ MIGRATIONS_DIR: directory })).rejects.toThrow('schema_version_not_supported');
    expect(s.statements()).not.toContain(VERSION_SQL);
  });

  test('without a packaged program file a PostgreSQL 17 server stays ready and the version is not read', async () => {
    const legacyOnly = fs.mkdtempSync(path.join(os.tmpdir(), 'classifarr-readiness-legacy-'));
    try {
      fs.writeFileSync(path.join(legacyOnly, LEGACY), `${LICENCE}\nSELECT 1;\n`);
      const s = setup({ ledger: [LEGACY], versionNum: 170004 });
      await expect(s.verify({ MIGRATIONS_DIR: legacyOnly })).resolves.toEqual({ status: 'ready', total: 1 });
      expect(s.statements()).not.toContain(VERSION_SQL);
    } finally {
      fs.rmSync(legacyOnly, { recursive: true, force: true });
    }
  });

  test('the packaged migration set includes a program file, so a fully applied PostgreSQL 17 server is refused', async () => {
    const files = fs.readdirSync(path.resolve(import.meta.dirname, '../../../database/migrations')).filter(name => name.endsWith('.sql'));
    const below = setup({ ledger: files, versionNum: 170004 });
    await expect(below.verify({})).rejects.toThrow(POSTGRES_VERSION_UNSUPPORTED);
    expect(below.statements()).toContain(VERSION_SQL);
    await expect(setup({ ledger: files, versionNum: 180007 }).verify({}))
      .resolves.toEqual({ status: 'ready', total: files.length });
  });
});
