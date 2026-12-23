/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, jest, test } from '@jest/globals';
import { runPostgresToolChild } from '../services/postgresToolChild.mjs';
import { createCollationWarningFilter } from '../services/postgresToolWarnings.mjs';
import { runPgDumpToFile } from '../services/preContractDump/dump.mjs';

// Exactly what pg_dump and psql 18 print when the operating system's collation version changed.
const WARNING = [
  'WARNING:  database "classifarr" has a collation version mismatch',
  'DETAIL:  The database was created using collation version 2.36, but the operating system provides version 2.41.',
  'HINT:  Rebuild all objects in this database that use the default collation and run ALTER DATABASE classifarr REFRESH COLLATION VERSION, or build PostgreSQL with the right library version.',
  '',
].join('\n');

/** Whether the filter accepted every chunk and the whole text. */
function accepts(...chunks) {
  const filter = createCollationWarningFilter();
  return chunks.every(chunk => filter.accept(Buffer.from(chunk))) && filter.finish();
}

describe('the one stderr message a connecting tool may print', () => {
  test('the collation version warning is accepted, whole, repeated or in any pieces', () => {
    expect(accepts(WARNING)).toBe(true);
    expect(accepts(WARNING, WARNING)).toBe(true);
    expect(accepts(...WARNING.split(''))).toBe(true);
    expect(accepts(WARNING.replaceAll('\n', '\r\n'))).toBe(true);
    expect(accepts(WARNING.trimEnd())).toBe(true);
    expect(accepts(WARNING.replaceAll('classifarr', 'my "own" db é'))).toBe(true);
    expect(accepts()).toBe(true);
  });

  test.each([
    ['another warning', 'WARNING:  there is no transaction in progress\n'],
    ['a collation version that cannot be read', 'WARNING:  database "classifarr" has no actual collation version, but a version was recorded\n'],
    ['an error after it', `${WARNING}pg_dump: error: query failed: ERROR:  permission denied for table users\n`],
    ['an error on the same line', 'WARNING:  database "classifarr" has a collation version mismatch pg_dump: error: x\n'],
    ['its detail without the warning', WARNING.split('\n').slice(1).join('\n')],
    ['another detail', `${WARNING.split('\n')[0]}\nDETAIL:  Something else.\n`],
    ['a line that stops half way', WARNING.slice(0, 40)],
    ['an endless line', `WARNING:  database "${'x'.repeat(5000)}`],
  ])('%s is refused', (_label, text) => {
    expect(accepts(text)).toBe(false);
  });

  test('a line that cannot become the warning is refused before it ends', () => {
    expect(createCollationWarningFilter().accept(Buffer.from('pg_dump: error: could not'))).toBe(false);
  });
});

describe('the tool child with the filter', () => {
  const node = source => [process.execPath, ['-e', source]];
  const print = text => `process.stderr.write(${JSON.stringify(text)});`;
  const run = source => runPostgresToolChild(...node(source), { requireOutput: false, stderrFilter: createCollationWarningFilter() });

  test('only the warning and a clean exit succeed', async () => {
    await expect(run(print(WARNING))).resolves.toBe(0);
    await expect(run(`${print(WARNING)}process.exitCode = 1;`)).rejects.toMatchObject({ message: 'backup_process_failed', failure: 'exit' });
    await expect(run(print(`${WARNING}pg_dump: warning: x\n`))).rejects.toMatchObject({ failure: 'stderr' });
    await expect(run(print(WARNING.slice(0, 40)))).rejects.toMatchObject({ failure: 'stderr' });
  });

  test('without the filter the warning still fails the tool', async () => {
    await expect(runPostgresToolChild(...node(print(WARNING)), { requireOutput: false })).rejects.toMatchObject({ failure: 'stderr' });
  });

  test('a full disk after the warning is still recognised', async () => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    child.kill = jest.fn(() => { child.stdout.end(); setImmediate(() => child.emit('close', null, 'SIGKILL')); });
    const running = runPostgresToolChild('/usr/bin/pg_dump', [], { spawnFn: () => child, stderrFilter: createCollationWarningFilter(),
      classifyStderr: text => (/No space left/.test(text) ? 'no_space' : null) }).catch(error => error);
    child.stderr.write(WARNING);
    child.stderr.write('pg_dump: error: could not write to file: No space left on device\n');
    expect(await running).toMatchObject({ failure: 'stderr', stderrClass: 'no_space' });
  });

  test('the backup uses it for pg_dump', async () => {
    const run2 = jest.fn(async () => 0);
    const storage = { createExclusive: async () => '/b/x', stat: async () => ({ bytes: 9 }), syncFile: async () => {}, rename: async () => {},
      remove: async () => {} };
    await runPgDumpToFile({ storage, tools: { pgDump: '/usr/bin/pg_dump' }, connection: { host: 'h', user: 'u', database: 'd' }, dumpId: 'x',
      timeLimitMs: 1000, run: run2 });
    const { stderrFilter } = run2.mock.calls[0][2];
    expect(stderrFilter.accept(Buffer.from(WARNING))).toBe(true);
    expect(stderrFilter.finish()).toBe(true);
  });
});
