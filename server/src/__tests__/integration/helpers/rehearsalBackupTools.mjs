/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DUMP_DIRECTORY } from '../../../scripts/uuidRehearsal/rehearsalContainer.mjs';
import { runRestorePipeline } from '../../../services/preContractRestore/restorePipeline.mjs';

const inside = name => `${DUMP_DIRECTORY}/${name}`;
const text = result => String(result.stdout ?? result.output ?? '');
const TOOLS = Object.freeze({ pg_dump: 'pg_dump', pg_restore: 'pg_restore', psql: 'psql' });

/**
 * The pre-update backup tools, run inside the rehearsal container in place of the packaged
 * ones: pg_dump connects there and its archive is copied to the host backup directory;
 * pg_restore and psql answer `--version`, and `pg_restore --list` reads a copy of the file.
 */
export function rehearsalBackupTools(handle) {
  return async (command, args, { environment = {}, onChunk, signal } = {}) => {
    if (signal?.aborted) throw Object.assign(new Error('backup_cancelled'), { failure: 'cancelled' });
    const tool = TOOLS[path.posix.basename(command)] ?? 'pg_restore';
    await handle.ensureDumpDirectory();
    if (args[0] === '--version') {
      await onChunk?.(Buffer.from(text(await handle.exec([tool, '--version']))));
      return;
    }
    if (tool === 'pg_dump') {
      const hostFile = args.find(arg => arg.startsWith('--file=')).slice('--file='.length);
      await handle.exec(['pg_dump', ...args.filter(arg => !arg.startsWith('--file=')), `--file=${inside('drill_backup.dump')}`,
        '--host', '127.0.0.1', '--username', environment.PGUSER, '--dbname', environment.PGDATABASE]);
      fs.writeFileSync(hostFile, Buffer.from(text(await handle.exec(['base64', '-w0', inside('drill_backup.dump')])).trim(), 'base64'));
      return;
    }
    await handle.container.copyFilesToContainer([{ source: args.at(-1), target: inside('drill_verify.dump') }]);
    await handle.exec(['chmod', '0644', inside('drill_verify.dump')]);
    await onChunk?.(Buffer.from(text(await handle.exec(['pg_restore', ...args.slice(0, -1), inside('drill_verify.dump')]))));
  };
}

/** Everything written to a child's stdin, in order. */
function recordInput(stdin) {
  const chunks = [];
  for (const method of ['write', 'end']) {
    const original = stdin[method].bind(stdin);
    stdin[method] = (chunk, ...rest) => {
      if (typeof chunk === 'string' || Buffer.isBuffer(chunk)) chunks.push(Buffer.from(chunk));
      return original(chunk, ...rest);
    };
  }
  return chunks;
}

/** Runs the recorded psql once more with `input` and then the end of its input, as when Classifarr dies there. Resolves its exit code. */
export function replayRestoreInput({ dockerArguments }, input) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', dockerArguments, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    child.once('error', reject);
    child.once('close', code => resolve(code));
    // psql may leave early on an error; its exit code is the result.
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/**
 * The application's own restore pipeline (runRestorePipeline: both children, stdin piping,
 * stderr and exit handling), with each child started inside the rehearsal container through
 * `docker exec -i`. The archive is copied in first and named by its path there; psql connects
 * to the container's own server with the libpq environment the application built. Stopping a
 * child here ends the `docker exec` client only, so these suites never cancel a restore that
 * is running; the unit tests cover killing both children. `onApply` receives psql's command
 * and everything written to it, so a suite can send the same input again (replayRestoreInput).
 */
export function rehearsalRestorePipeline(handle, { onApply } = {}) {
  return async options => {
    await handle.ensureDumpDirectory();
    const hostFile = options.source.args.at(-1);
    await handle.container.copyFilesToContainer([{ source: hostFile, target: inside('drill_restore_source.dump') }]);
    await handle.exec(['chmod', '0644', inside('drill_restore_source.dump')]);
    const source = { ...options.source, args: [...options.source.args.slice(0, -1), inside('drill_restore_source.dump')] };
    const apply = { ...options.apply, environment: { ...options.apply.environment, PGHOST: '127.0.0.1', PGPORT: '5432' } };
    const spawnFn = (command, args, spawnOptions) => {
      // The container's own PATH finds its tools; the rest of the environment is the application's.
      const variables = Object.entries(spawnOptions.env ?? {}).filter(([key]) => key !== 'PATH').flatMap(([key, value]) => ['-e', `${key}=${value}`]);
      const dockerArguments = ['exec', '-i', ...variables, handle.containerId, path.posix.basename(command), ...args];
      const child = spawn('docker', dockerArguments, { ...spawnOptions, env: process.env });
      if (onApply && command === apply.command) onApply({ dockerArguments, input: recordInput(child.stdin) });
      return child;
    };
    return runRestorePipeline({ ...options, source, apply, spawnFn });
  };
}
