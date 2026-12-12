/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, jest, test } from '@jest/globals';
import { runPostgresToolChild } from '../services/postgresToolChild.mjs';
import { runRepairBackupChild } from '../services/ingestionRepairBackup.mjs';

// Pins the extracted helper: the repair backup uses this exact function, and its behaviour
// (rejections, joins, the safe sink code) is unchanged by the extraction.
const node = source => [process.execPath, ['-e', source]];

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = jest.fn(() => { child.stdout.end(); setImmediate(() => child.emit('close', null, 'SIGKILL')); });
  return child;
}

describe('the shared PostgreSQL tool child', () => {
  test('the ingestion repair backup uses the same function', () => {
    expect(runRepairBackupChild).toBe(runPostgresToolChild);
  });

  test('spawns without a shell, with only the given environment, and resolves the stdout byte count', async () => {
    const child = fakeChild();
    const spawnFn = jest.fn(() => child);
    const chunks = [];
    const running = runPostgresToolChild('/usr/bin/pg_dump', ['--version'], { environment: { PATH: '/usr/bin' }, spawnFn,
      onChunk: async chunk => { chunks.push(chunk); } });
    child.stdout.end('archive');
    setImmediate(() => child.emit('close', 0, null));
    expect(await running).toBe(7);
    expect(spawnFn).toHaveBeenCalledWith('/usr/bin/pg_dump', ['--version'],
      { shell: false, env: { PATH: '/usr/bin' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    expect(Buffer.concat(chunks).toString()).toBe('archive');
  });

  test.each([
    ['output over the limit', "process.stdout.write('too much')", { maxBytes: 2 }, 'output_limit'],
    ['the time limit', 'setInterval(()=>{},1000)', { timeoutMs: 50 }, 'timeout'],
    ['a failing sink', "process.stdout.write('x')", { onChunk: async () => { throw new Error('disk full'); } }, 'sink'],
    ['an unsuccessful exit', 'process.exit(2)', {}, 'exit'],
    ['any stderr output', "process.stderr.write('sensitive warning');process.stdout.write('x')", {}, 'stderr'],
    ['no output when output is required', '', {}, 'empty'],
  ])('%s rejects with backup_process_failed and a fixed failure', async (_label, source, options, failure) => {
    const error = await runPostgresToolChild(...node(source), options).catch(caught => caught);
    expect(error).toMatchObject({ message: 'backup_process_failed', failure });
    expect(JSON.stringify(error)).not.toMatch(/sensitive|disk full/);
  });

  test('a tool that writes a file may print nothing', async () => {
    expect(await runPostgresToolChild(...node(''), { requireOutput: false })).toBe(0);
  });

  test('stderr is classified once without keeping its text', async () => {
    const classifyStderr = jest.fn(text => (/No space left/.test(text) ? 'no_space' : null));
    const error = await runPostgresToolChild(...node("process.stderr.write('pg_dump: error: No space left on device /secret')"),
      { classifyStderr, requireOutput: false }).catch(caught => caught);
    expect(error).toMatchObject({ failure: 'stderr', stderrClass: 'no_space' });
    expect(Object.values(error).join(' ')).not.toContain('/secret');
  });

  test('a sink storage failure keeps only its safe code', async () => {
    await expect(runPostgresToolChild(...node("process.stdout.write('x')"), {
      onChunk: async () => { throw Object.assign(new Error('sensitive storage path'), { code: 'ENOSPC' }); },
    })).rejects.toMatchObject({ message: 'backup_process_failed', code: 'ENOSPC', failure: 'sink' });
  });

  test('cancellation before spawning refuses; during the run it kills the child and joins it before rejecting', async () => {
    const spawnFn = jest.fn();
    await expect(runPostgresToolChild('not-a-command', [], { signal: AbortSignal.abort(), spawnFn }))
      .rejects.toMatchObject({ message: 'backup_cancelled', failure: 'cancelled' });
    expect(spawnFn).not.toHaveBeenCalled();
    const child = fakeChild();
    const controller = new AbortController();
    let settled = false;
    const running = runPostgresToolChild('/usr/bin/pg_dump', [], { spawnFn: () => child, signal: controller.signal })
      .catch(error => { settled = true; return error; });
    controller.abort();
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    expect(settled).toBe(false);
    expect(await running).toMatchObject({ message: 'backup_process_failed', failure: 'cancelled' });
  });

  test('a missing program rejects with its spawn code', async () => {
    await expect(runPostgresToolChild('classifarr-nonexistent-backup-program', []))
      .rejects.toMatchObject({ message: 'backup_process_failed', failure: 'spawn', spawnCode: 'ENOENT' });
  });
});
