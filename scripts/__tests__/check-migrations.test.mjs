/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  compareReleaseTags,
  findReleaseOrderViolation,
  lintProgramMigration,
  parsePostgresDurationMs,
  readReleaseBoundary,
  stripSqlComments,
} from '../migration-rules.mjs';
import {
  CONTRACT_PRECONDITION_SQLSTATE,
  UUID_PROGRAM_FIRST_MIGRATION,
  isUuidProgramMigration,
} from '../../server/src/config/migrationClass.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const LICENCE = '-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0';
const file = (header, sql) => `${LICENCE}\n-- classifarr-migration: ${header}\n${sql}\n`;
const additive = sql => file('class=additive', sql);
const expand = sql => file('class=expand domain=pilot_logs', sql);
const contract = sql => file('class=contract domain=pilot_logs requires=reconcile:pilot_logs,dump', sql);
const tighten = sql => file('class=tighten domain=pilot_logs', sql);
const PRECONDITION = `DO $$
DECLARE missing bigint;
BEGIN
  SELECT count(*) INTO missing FROM error_log WHERE uid IS NULL;
  IF missing > 0 THEN
    RAISE EXCEPTION 'contract_precondition_failed reference=error_log.id check=uid_missing count=%', missing
      USING ERRCODE = '${CONTRACT_PRECONDITION_SQLSTATE}';
  END IF;
END $$;`;

const lint = contents => lintProgramMigration(contents);
const fails = (contents, pattern) => {
  const problems = lint(contents);
  assert.ok(problems.some(problem => pattern.test(problem)), `expected ${pattern} in ${JSON.stringify(problems)}`);
};

test('npm run migration:check passes on the real migrations directory and lints every program file', () => {
  const result = spawnSync(process.execPath, ['scripts/check-migrations.mjs'],
    { cwd: root, encoding: 'utf8', shell: false, windowsHide: true, timeout: 60_000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Migration program rule check passed/);
  assert.match(result.stdout, /Migration release order check (passed|skipped)/);
  const existing = readdirSync(new URL('../../database/migrations/', import.meta.url)).filter(name => name.endsWith('.sql'));
  assert.ok(existing.length > 300);
  const programFiles = existing.filter(name => isUuidProgramMigration(name));
  assert.ok(programFiles.includes(UUID_PROGRAM_FIRST_MIGRATION));
  for (const name of programFiles) {
    assert.deepEqual(lint(readFileSync(new URL(`../../database/migrations/${name}`, import.meta.url), 'utf8')), [], name);
  }
});

test('well-formed files of each class pass', () => {
  assert.deepEqual(lint(additive('CREATE TABLE upgrade_probe (id uuid PRIMARY KEY DEFAULT uuidv7());')), []);
  assert.deepEqual(lint(expand(`SET LOCAL statement_timeout = '30s';
ALTER TABLE error_log ADD COLUMN uid uuid;
ALTER TABLE error_log ALTER COLUMN uid SET DEFAULT uuidv7();
CREATE INDEX idx_error_log_uid ON error_log (uid);`)), []);
  assert.deepEqual(lint(contract(`${PRECONDITION}
ALTER TABLE error_log ALTER COLUMN uid SET NOT NULL;
ALTER TABLE error_log DROP CONSTRAINT error_log_pkey;
ALTER TABLE error_log ADD PRIMARY KEY (uid);
ALTER TABLE error_log RENAME COLUMN id TO legacy_id;`)), []);
  assert.deepEqual(lint(tighten('ALTER TABLE rag_logs VALIDATE CONSTRAINT rag_logs_error_uid_fkey;')), []);
});

test('the header must be present and well formed on line 2', () => {
  fails(`${LICENCE}\nCREATE TABLE t (id integer);\n`, /class header \(header_missing\)/);
  fails(`-- classifarr-migration: class=additive\n${LICENCE}\n`, /licence_line_missing/);
  fails(file('class=destroy', 'SELECT 1;'), /class_unknown/);
  fails(file('class=expand', 'SELECT 1;'), /domain_required/);
});

test('CONCURRENTLY is rejected because the file runs in one transaction', () => {
  fails(additive('CREATE INDEX CONCURRENTLY idx_t ON t (a);'), /CONCURRENTLY/);
  fails(additive('CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_t ON t (a);'), /CONCURRENTLY/);
  fails(additive('DROP INDEX CONCURRENTLY idx_t;'), /CONCURRENTLY/);
  assert.deepEqual(lint(additive('-- CREATE INDEX CONCURRENTLY is documented here only\nCREATE INDEX idx_t ON t (a);')), []);
});

test('ADD COLUMN with a volatile UUID default is rejected; the two-step form passes', () => {
  fails(expand('ALTER TABLE error_log ADD COLUMN uid uuid DEFAULT uuidv7();'), /volatile UUID default/);
  fails(expand('ALTER TABLE error_log ADD uid uuid NOT NULL DEFAULT gen_random_uuid();'), /volatile UUID default/);
  fails(expand('ALTER TABLE error_log ADD COLUMN IF NOT EXISTS uid uuid DEFAULT pg_catalog.uuidv7();'), /volatile UUID default/);
  assert.deepEqual(lint(expand('ALTER TABLE error_log ADD COLUMN uid uuid;\nALTER TABLE error_log ALTER COLUMN uid SET DEFAULT uuidv7();')), []);
});

test('uid NOT NULL, validation and primary keys need a gated class', () => {
  for (const make of [additive, expand]) {
    fails(make('ALTER TABLE error_log ALTER COLUMN uid SET NOT NULL;'), /SET NOT NULL on uid needs a gated class/);
    fails(make('ALTER TABLE rag_logs ALTER error_log_uid SET NOT NULL;'), /SET NOT NULL on error_log_uid/);
    fails(make('ALTER TABLE rag_logs VALIDATE CONSTRAINT rag_logs_error_log_uid_fkey;'), /VALIDATE CONSTRAINT/);
    fails(make('ALTER TABLE error_log ADD CONSTRAINT error_log_uid_pkey PRIMARY KEY (uid);'), /primary key on a uid column/);
  }
  assert.deepEqual(lint(additive('ALTER TABLE t ALTER COLUMN name SET NOT NULL;\nALTER TABLE t VALIDATE CONSTRAINT t_name_check;')), []);
});

test('timeouts may be lowered with SET LOCAL but never raised, disabled, reset or set per session', () => {
  assert.deepEqual(lint(additive("SET LOCAL lock_timeout = '1s';\nSET LOCAL statement_timeout TO 60000;")), []);
  fails(additive("SET LOCAL lock_timeout = '10s';"), /lock_timeout '10s' raises the 5000 ms budget/);
  fails(additive("SET LOCAL statement_timeout = '2min';"), /statement_timeout '2min' raises/);
  fails(additive('SET LOCAL statement_timeout = 0;'), /disables the bound/);
  fails(additive("SET statement_timeout = '10s';"), /must be set with SET LOCAL/);
  fails(additive('SET LOCAL lock_timeout TO DEFAULT;'), /reset to its session default/);
  fails(additive('RESET statement_timeout;'), /RESET statement_timeout/);
  fails(additive('RESET ALL;'), /RESET all/);
  fails(additive("SELECT set_config('statement_timeout', '5min', true);"), /raises/);
  fails(additive("SELECT set_config('lock_timeout', '1s', false);"), /transaction-local/);
  fails(additive("SET LOCAL statement_timeout = 'soon';"), /not a literal duration/);
});

test('transaction_timeout cannot be set by a file in any form', () => {
  fails(additive("SET LOCAL transaction_timeout = '10s';"), /transaction_timeout must not be set/);
  fails(additive('SET LOCAL transaction_timeout = 0;'), /transaction_timeout must not be set/);
  fails(additive("SELECT set_config('transaction_timeout', '1s', true);"), /transaction_timeout must not be set/);
});

test('an expand file may not drop or rename a column, directly or in a DO block', () => {
  fails(expand('ALTER TABLE error_log DROP COLUMN legacy;'), /may not drop a column/);
  fails(expand('ALTER TABLE error_log DROP IF EXISTS legacy;'), /may not drop a column/);
  fails(expand("DO $$ BEGIN EXECUTE 'ALTER TABLE error_log DROP COLUMN legacy'; END $$;"), /may not drop a column/);
  fails(expand('ALTER TABLE error_log RENAME COLUMN id TO legacy_id;'), /may not rename a column/);
  fails(expand('ALTER TABLE error_log RENAME id TO legacy_id;'), /may not rename a column/);
  assert.deepEqual(lint(expand(`ALTER TABLE error_log ALTER COLUMN level DROP DEFAULT, DROP CONSTRAINT error_log_level_check;
ALTER TABLE error_log ALTER COLUMN level DROP NOT NULL;
ALTER INDEX idx_old RENAME TO idx_new;
ALTER TABLE error_log RENAME CONSTRAINT a TO b;`)), []);
  assert.deepEqual(lint(additive('ALTER TABLE t DROP COLUMN c;')), []);
});

test('a contract file must raise the reserved SQLSTATE from a precondition DO block', () => {
  assert.equal(CONTRACT_PRECONDITION_SQLSTATE, 'CF001');
  fails(contract('ALTER TABLE error_log ALTER COLUMN uid SET NOT NULL;'), /precondition DO block that raises SQLSTATE 'CF001'/);
  fails(contract("DO $$ BEGIN RAISE EXCEPTION 'x' USING ERRCODE = 'P0001'; END $$;"), /precondition DO block/);
  fails(contract(`-- RAISE EXCEPTION 'x' USING ERRCODE = 'CF001' in a comment does not count
ALTER TABLE error_log ALTER COLUMN uid SET NOT NULL;`), /precondition DO block/);
  assert.deepEqual(lint(contract(`DO $check$ BEGIN IF false THEN RAISE SQLSTATE 'CF001' USING MESSAGE =
  'contract_precondition_failed reference=error_log.id check=uid_missing count=1'; END IF; END $check$;`)), []);
  // A header that lists no gates is still a contract file: the default gates apply and so does the block.
  fails(file('class=contract domain=pilot_logs', 'ALTER TABLE error_log ALTER COLUMN uid SET NOT NULL;'),
    /a contract file that requires reconciled data must contain a precondition DO block/);
  // The same effective requirements the runner's gate reads: a tighten file needs the block only
  // when it requires a reconciled domain.
  fails(file('class=tighten domain=pilot_logs requires=reconcile:pilot_logs', 'ALTER TABLE error_log ALTER COLUMN uid SET NOT NULL;'),
    /a tighten file that requires reconciled data must contain a precondition DO block/);
  assert.deepEqual(lint(file('class=tighten domain=pilot_logs requires=reconcile:pilot_logs',
    `${PRECONDITION}\nALTER TABLE error_log ALTER COLUMN uid SET NOT NULL;`)), []);
  assert.deepEqual(lint(file('class=tighten domain=pilot_logs requires=dump', 'ALTER TABLE error_log ALTER COLUMN uid SET NOT NULL;')), []);
});

test('a precondition message must follow the fixed grammar the upgrade page reads', () => {
  fails(contract("DO $$ BEGIN RAISE EXCEPTION 'error_log.uid has % NULL rows', 3 USING ERRCODE = 'CF001'; END $$;"),
    /message must follow 'contract_precondition_failed reference=<table>\.<column> check=/);
  fails(contract("DO $$ BEGIN RAISE SQLSTATE 'CF001'; END $$;"), /message must follow/);
  fails(contract(`DO $$ BEGIN RAISE EXCEPTION 'contract_precondition_failed reference=error_log.id check=rows_wrong count=%', 3
  USING ERRCODE = 'CF001'; END $$;`), /message must follow/);
  fails(contract(`DO $$ BEGIN RAISE EXCEPTION 'contract_precondition_failed reference=Error_Log.uid check=uid_missing count=%', 3
  USING ERRCODE = 'CF001'; END $$;`), /message must follow/);
  // Every raise of the reserved code is checked, not only the first.
  fails(contract(`${PRECONDITION}
DO $$ BEGIN RAISE EXCEPTION 'two' USING ERRCODE = 'CF001'; END $$;`), /message must follow/);
  assert.deepEqual(lint(contract(`DO $$ DECLARE n bigint := 0; BEGIN
  IF n > 0 THEN RAISE EXCEPTION USING ERRCODE = 'CF001', MESSAGE = format(
    'contract_precondition_failed reference=%s check=%s count=%s', 'rag_logs.error_log_id', 'reference_orphaned', n); END IF;
END $$;`)), []);
});

test('the reserved SQLSTATE is only for the precondition block of a gated file', () => {
  const raise = `DO $$ BEGIN RAISE EXCEPTION 'contract_precondition_failed reference=error_log.id check=uid_missing count=%', 1
  USING ERRCODE = 'CF001'; END $$;`;
  fails(additive(raise), /SQLSTATE 'CF001' is reserved for the precondition block of a gated file/);
  fails(expand(raise), /is reserved/);
  assert.deepEqual(lint(tighten(raise)), []);
});

test('the precondition fixtures document the passing and failing block forms', () => {
  const fixture = name => readFileSync(new URL(`./fixtures/migrations/${name}`, import.meta.url), 'utf8');
  assert.deepEqual(lint(fixture('contract-precondition-pass.sql')), []);
  assert.deepEqual(lint(fixture('contract-precondition-fail.sql')).map(problem => problem.split(';')[0]),
    ["a SQLSTATE 'CF001' message must follow 'contract_precondition_failed reference=<table>.<column> " +
      "check=<uid_missing|reference_uid_missing|reference_uid_mismatch|reference_orphaned> count=%'"]);
});

test('top-level transaction control is rejected but function and DO bodies are not', () => {
  fails(additive('BEGIN;\nCREATE TABLE t (id integer);\nCOMMIT;'), /transaction control/);
  fails(additive('CREATE TABLE t (id integer);\nROLLBACK;'), /transaction control/);
  assert.deepEqual(lint(additive(`CREATE FUNCTION touch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
DO $$ BEGIN PERFORM 1; END $$;`)), []);
});

test('comment stripping keeps quoted text and dollar bodies', () => {
  const squash = sql => stripSqlComments(sql).replace(/\s+/g, ' ');
  assert.equal(squash("SELECT '--not a comment' /* gone /* nested */ */ -- gone\n, 1"), "SELECT '--not a comment' , 1");
  assert.equal(squash('DO $$ BEGIN -- gone\nPERFORM 1; END $$'), 'DO $$ BEGIN PERFORM 1; END $$');});

test('durations use PostgreSQL units and default to milliseconds', () => {
  assert.equal(parsePostgresDurationMs("'5s'"), 5_000);
  assert.equal(parsePostgresDurationMs('5000'), 5_000);
  assert.equal(parsePostgresDurationMs("'1.5 min'"), 90_000);
  assert.equal(parsePostgresDurationMs("'250ms'"), 250);
  assert.equal(parsePostgresDurationMs("'5S'"), null);
  assert.equal(parsePostgresDurationMs('abc'), null);
});

test('the generated migration template passes the program rules', () => {
  const source = readFileSync(new URL('../create-migration.mjs', import.meta.url), 'utf8');
  const template = /const template = `([\s\S]*?)`;/.exec(source)[1]
    .replaceAll('${description}', 'probe').replaceAll('${now.toISOString()}', '2026-12-11T00:00:00.000Z');
  assert.deepEqual(lint(template), []);
});

test('release tags sort by semantic version, letter suffixes and prereleases included', () => {
  const tags = ['v0.48.0-beta', 'v0.9.10-beta', 'v0.48.0c-beta', 'v0.48.0', 'v0.48.0a-beta', 'v0.10.0-beta', 'v0.48.0-beta.2', 'next'];
  assert.deepEqual([...tags].sort(compareReleaseTags),
    ['next', 'v0.9.10-beta', 'v0.10.0-beta', 'v0.48.0-beta', 'v0.48.0-beta.2', 'v0.48.0', 'v0.48.0a-beta', 'v0.48.0c-beta']);
});

test('the release boundary is the newest earlier tag; without history or tags the check is skipped', () => {
  const fakeGit = answers => args => {
    const key = args.slice(0, 2).join(' ');
    return answers[key] ?? { status: 1, stdout: '' };
  };
  const full = {
    'rev-parse --is-shallow-repository': { status: 0, stdout: 'false\n' },
    'tag --merged': { status: 0, stdout: 'v0.9.0\nv0.10.0-beta\nv0.11.0\nnot-a-release\n' },
    'tag --points-at': { status: 0, stdout: 'v0.11.0\n' },
    'ls-tree --name-only': { status: 0, stdout: 'database/migrations/001_a.sql\ndatabase/migrations/LEGACY_MIGRATIONS.txt\n' },
  };
  const calls = [];
  const git = args => { calls.push(args); return fakeGit(full)(args); };
  assert.deepEqual(readReleaseBoundary(git), { tag: 'v0.10.0-beta', files: ['001_a.sql'] });
  assert.deepEqual(calls.at(-1), ['ls-tree', '--name-only', 'v0.10.0-beta', '--', 'database/migrations/']);

  assert.match(readReleaseBoundary(fakeGit({})).skipped, /history is unavailable/);
  assert.match(readReleaseBoundary(fakeGit({ ...full, 'rev-parse --is-shallow-repository': { status: 0, stdout: 'true\n' } })).skipped, /shallow/);
  assert.match(readReleaseBoundary(fakeGit({ ...full, 'tag --merged': { status: 0, stdout: 'v0.11.0\n' } })).skipped, /no earlier release tag/);
  assert.match(readReleaseBoundary(fakeGit({ ...full, 'ls-tree --name-only': { status: 128, stdout: '' } })).skipped, /cannot be listed/);
});

test('among new files, one that needs pre-contract work must sort before every one that does not', () => {
  const released = ['20261211_202315_add_backfill_uuidv7_constructor.sql'];
  const files = {
    '20261211_202315_add_backfill_uuidv7_constructor.sql': additive('SELECT 1;'),
    '20990101_000100_pilot_contract.sql': contract(PRECONDITION),
    '20990101_000200_pilot_after.sql': additive('SELECT 1;'),
  };
  assert.equal(findReleaseOrderViolation(files, released), null);
  // The released file is not judged, even though it is ungated and sorts first.
  assert.equal(findReleaseOrderViolation({ ...files, '20990101_000050_pilot_expand.sql': expand('SELECT 1;') }, released)
    ?.gated, '20990101_000100_pilot_contract.sql');
  assert.deepEqual(findReleaseOrderViolation({ ...files, '20990101_000050_pilot_expand.sql': expand('SELECT 1;') }, released),
    { gated: '20990101_000100_pilot_contract.sql', before: '20990101_000050_pilot_expand.sql' });
  // A tighten file without requirements needs no pre-contract work, so it must sort after the contract;
  // one that requires a backup does need it.
  assert.equal(findReleaseOrderViolation({ ...files, '20990101_000300_pilot_tighten.sql': tighten('SELECT 1;') }, released), null);
  assert.equal(findReleaseOrderViolation({ ...files, '20990101_000050_pilot_tighten.sql': tighten('SELECT 1;') }, released)?.before,
    '20990101_000050_pilot_tighten.sql');
  assert.deepEqual(findReleaseOrderViolation({
    '20990101_000050_pilot_expand.sql': expand('SELECT 1;'),
    '20990101_000060_pilot_tighten.sql': file('class=tighten domain=pilot_logs requires=dump', 'SELECT 1;'),
  }, []), { gated: '20990101_000060_pilot_tighten.sql', before: '20990101_000050_pilot_expand.sql' });
});