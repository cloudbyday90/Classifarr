/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { setTimeout as sleep } from 'node:timers/promises';
import { runEmbeddedDatabaseStatusProbe } from './embeddedDatabaseStatusProbe.mjs';
import { runEmbeddedDatabaseOperation } from './embeddedDatabaseOperation.mjs';
import { readEmbeddedDatabaseIdentityFile } from './embeddedDatabaseIdentityFile.mjs';
import { runEmbeddedDatabaseShutdownCommand } from './embeddedDatabaseShutdownCommand.mjs';
import { readProcessIdentity } from './embeddedDatabaseProcessIdentity.mjs';

const PG_DATA = '/app/data/postgres';
// Nothing runs yet while the database is adopted, so waiting for slow storage costs nothing.
const ADOPTION_TIMEOUT_MS = 60_000;
const STATUS_RETRY_MS = 1000;
const STATUS_WITHOUT_ANSWER = ['database_probe_timeout', 'database_probe_resource_pressure'];

const changed = reason => Object.assign(new Error(reason), { code: 'database_identity_changed' });

export function parseEmbeddedDatabaseIdentity(text) {
  const [pid, path, started] = text.trim().split('\n');
  if (!/^[1-9]\d*$/.test(pid) || path !== PG_DATA || !/^[1-9]\d*$/.test(started)) {
    throw changed('database_identity_invalid');
  }
  return `${pid}\n${path}\n${started}`;
}

/** Fixed local cluster only; no SQL, passwords, caller-supplied commands or paths. */
export function createEmbeddedDatabaseControl({ command = runEmbeddedDatabaseShutdownCommand,
  read = readEmbeddedDatabaseIdentityFile, status = runEmbeddedDatabaseStatusProbe,
  readProcess = readProcessIdentity, delay = sleep,
} = {}) {
  let identity, owner, busy = false, state = 'new';
  const exclusive = async work => {
    if (busy) throw new Error('database_operation_busy');
    busy = true;
    try { return await work(); } finally { busy = false; }
  };
  const requireAdopted = () => { if (state !== 'adopted') throw new Error('database_not_adopted'); };
  const readIdentity = async signal => {
    signal?.throwIfAborted();
    const text = await read({ signal });
    signal?.throwIfAborted();
    return parseEmbeddedDatabaseIdentity(text);
  };
  const verifyIdentity = async signal => {
    const current = await readIdentity(signal);
    if (!identity || current !== identity) throw changed('database_identity_changed');
  };
  // The helper needs the data folder as well. Without an answer it is asked again until the adoption deadline.
  const confirmStatus = async signal => {
    for (;;) {
      try { return await status({ signal }); }
      catch (error) { if (!STATUS_WITHOUT_ANSWER.includes(error?.code)) throw error; }
      await delay(STATUS_RETRY_MS, undefined, { signal });
    }
  };
  const processState = () => {
    if (!owner) return 'unknown';
    const current = readProcess(owner.pid);
    if (current.state !== 'running') return current.state;
    return current.startedAt === owner.startedAt ? 'running' : 'gone';
  };
  return {
    /** @param {{signal?: AbortSignal}} [options] */
    async adopt({ signal } = {}) {
      if (state !== 'new') throw new Error('database_adoption_unavailable');
      return exclusive(async () => {
        state = 'adopting';
        try {
          const candidate = await runEmbeddedDatabaseOperation(async cancellation => {
            const before = await readIdentity(cancellation);
            const pid = Number(before.split('\n')[0]);
            const { startedAt } = readProcess(pid);
            await confirmStatus(cancellation);
            if (await readIdentity(cancellation) !== before) throw changed('database_identity_changed');
            const after = readProcess(pid);
            if (after.state !== 'running' || after.startedAt !== startedAt) throw new Error('database_process_unconfirmed');
            return { identity: before, owner: { pid, startedAt } };
          }, { signal, timeoutMs: ADOPTION_TIMEOUT_MS });
          signal?.throwIfAborted();
          ({ identity, owner } = candidate);
          state = 'adopted';
        } catch (error) { state = 'failed'; throw error; }
      });
    },
    /**
     * Whether the adopted process still runs. Reads no storage and may be asked during a pending check. A later
     * process with the same number counts as `gone`.
     * @returns {'running' | 'gone' | 'unknown'}
     */
    processState,
    /**
     * Reads the lock file once. ENOENT, ENOTDIR and the code `database_identity_changed` say that it is missing or
     * different. Every other error is no answer about the database.
     * @param {{signal?: AbortSignal}} [options]
     */
    async check({ signal } = {}) {
      requireAdopted();
      return exclusive(() => verifyIdentity(signal));
    },
    /** @param {{signal?: AbortSignal}} [options] */
    async stop({ signal } = {}) {
      requireAdopted();
      return exclusive(async () => {
        state = 'stopping';
        try {
          await runEmbeddedDatabaseOperation(async cancellation => {
            let missing = false;
            try { await verifyIdentity(cancellation); }
            catch (error) {
              if (error?.code !== 'ENOENT') throw error;
              missing = true;
            }
            cancellation.throwIfAborted();
            // A crash leaves the lock file behind. Its process number may belong to another program by now.
            if (!missing && processState() !== 'gone') await command('stop', { signal: cancellation });
            cancellation.throwIfAborted();
            const { stdout } = await command('control', { signal: cancellation });
            cancellation.throwIfAborted();
            if (!/Database cluster state:\s+shut down\s*\n/.test(stdout)) throw new Error('database_shutdown_unconfirmed');
            // Do not report a replacement or newly reappeared PID as stopped.
            try { await readIdentity(cancellation); }
            catch (error) { if (error?.code === 'ENOENT') return; throw error; }
            throw new Error('database_shutdown_unconfirmed');
          }, { signal, timeoutMs: 25_000 });
          state = 'stopped';
        } catch (error) { state = 'failed'; throw error; }
      });
    },
  };
}
