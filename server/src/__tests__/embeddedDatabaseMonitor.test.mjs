/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { watchEmbeddedDatabase } from '../bootstrap/embeddedDatabaseMonitor.mjs';

const failure = code => Object.assign(new Error('private details'), { code });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

// The fake clock does not reach node:timers/promises, so the same contract stands on the timer that it controls.
const delay = (ms, _value, { signal } = {}) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
});

/** Real scheduling on fake timers. `answers` are used up in order; afterwards every read finds the same lock file. */
function fixture(answers = [], { processStates = [] } = {}) {
  const abort = new AbortController();
  const events = [], notices = [];
  const database = {
    processState: jest.fn(() => {
      const next = processStates.shift();
      if (next instanceof Error) throw next;
      return next ?? 'running';
    }),
    check: jest.fn(async () => {
      const next = answers.shift();
      if (next instanceof Error) throw next;
      return next?.promise ?? undefined;
    }),
  };
  const requestStop = jest.fn(() => abort.abort());
  const proofs = [];
  const run = watchEmbeddedDatabase({ database, signal: abort.signal, requestStop, delay,
    report: (...args) => events.push(args), notify: notice => (notice.kind === 'working' ? proofs : notices).push(notice) });
  const names = () => events.filter(([name]) => name !== 'database_probe_diagnostic');
  return { abort, database, requestStop, run, events, notices, proofs, names, records: () => events.filter(([name]) => name === 'database_probe_diagnostic') };
}
const pass = ms => jest.advanceTimersByTimeAsync(ms);
const finish = async f => { f.abort.abort(); const result = f.run; await pass(0); return result; };

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  expect(jest.getTimerCount()).toBe(0);
  jest.useRealTimers();
});

test('a healthy database is checked every five seconds and nothing is reported', async () => {
  const f = fixture();
  await pass(60_000);
  expect(f.database.check).toHaveBeenCalledTimes(12);
  expect(f.database.processState).toHaveBeenCalledTimes(12);
  expect(f.events).toEqual([]);
  expect(f.notices).toEqual([]);
  expect(await finish(f)).toEqual({ joined: true });
});

test('the first good check and then one an hour prove that the check works', async () => {
  const f = fixture();
  await pass(5000);
  expect(f.proofs).toEqual([{ kind: 'working', reason: 'database_confirmed', startedAt: Date.now(), durationMs: 0 }]);
  await pass(3_599_999);
  expect(f.proofs).toHaveLength(1);
  await pass(5001);
  expect(f.proofs).toHaveLength(2);
  await finish(f);
});

test('a good lock file clears an earlier doubt about it, even when the system says nothing about the process', async () => {
  const f = fixture([failure('ENOENT'), undefined, failure('ENOENT'), undefined], { processStates: ['running', 'unknown', 'unknown', 'unknown'] });
  await pass(20_000);
  expect(f.database.check).toHaveBeenCalledTimes(4);
  expect(f.requestStop).not.toHaveBeenCalled();
  await finish(f);
});

test('the record of a recovery says how long there was no answer', async () => {
  const read = deferred();
  const f = fixture([undefined, read]);
  await pass(25_000); read.resolve(); await pass(0);
  expect(f.records().at(-1)).toEqual(['database_probe_diagnostic', 'recovered', expect.objectContaining({ sinceLastAnswerMs: 20_000, uncertainForMs: 15_000 })]);
  await finish(f);
});

test('nothing proves that the check works while it does not', async () => {
  const f = fixture([deferred()]);
  await pass(2 * 3_600_000);
  expect(f.proofs).toEqual([]);
  f.abort.abort(); await pass(10_000); await f.run;
});

test('months of rounds do not use more and more memory', async () => {
  jest.useRealTimers();
  setFlagsFromString('--expose-gc');
  const collect = runInNewContext('gc'), abort = new AbortController();
  const used = () => { collect(); return process.memoryUsage().heapUsed; };
  let rounds = 0, early, late;
  const checked = async () => {
    if (++rounds === 2000) early = used();
    if (rounds === 22_000) { late = used(); abort.abort(); }
  };
  await watchEmbeddedDatabase({ database: { processState: () => 'running', check: checked }, signal: abort.signal, requestStop: () => {},
    delay: () => new Promise(resolve => { setImmediate(resolve); }) });
  expect(late - early).toBeLessThan(3_000_000);
}, 30_000);

test.each([7_000, 20_000, 3_600_000])('a read that takes %i ms never stops the application and is never started twice', async stall => {
  const read = deferred();
  const f = fixture([read]);
  await pass(5000 + stall);
  expect(f.database.check).toHaveBeenCalledTimes(1);
  expect(f.requestStop).not.toHaveBeenCalled();
  expect(f.names()[0]).toEqual(['database_probe_waiting', 'database_probe_timeout']);
  expect(f.names().some(([name]) => name === 'database_probe_recovered')).toBe(false);
  read.resolve(); await pass(0);
  expect(f.names().at(-1)).toEqual(['database_probe_recovered']);
  expect(f.names().filter(([name]) => name === 'database_probe_waiting')).toHaveLength(1);
  expect(f.notices.at(-1)).toMatchObject({ kind: 'recovered', reason: 'database_probe_timeout', durationMs: stall });
  await pass(5000);
  expect(f.database.check).toHaveBeenCalledTimes(2);
  expect(await finish(f)).toEqual({ joined: true });
});

test('a read that takes under three seconds is not reported', async () => {
  const read = deferred();
  const f = fixture([read]);
  await pass(7900); read.resolve(); await pass(10_000);
  expect(f.events).toEqual([]);
  await finish(f);
});

test('the process is still looked at every five seconds while a read is blocked', async () => {
  const f = fixture([deferred()]);
  await pass(5000);
  expect(f.database.processState).toHaveBeenCalledTimes(1);
  for (let round = 2; round <= 10; round++) {
    await pass(5000);
    expect(f.database.processState).toHaveBeenCalledTimes(round);
  }
  f.abort.abort(); await pass(10_000);
  expect(await f.run).toEqual({ joined: false });
});

test('a database process that ends during a blocked read stops the application within one round', async () => {
  const states = ['running', 'running', 'gone'];
  const f = fixture([deferred()], { processStates: states });
  await pass(14_999);
  expect(f.requestStop).not.toHaveBeenCalled();
  await pass(1);
  expect(f.requestStop.mock.calls).toEqual([[{ reason: 'database_process_ended', failed: true }]]);
  // The unfinished read forbids a database command, and nobody waits longer than ten seconds for it.
  await pass(10_000);
  expect(await f.run).toEqual({ joined: false });
  expect(f.names().at(-1)).toEqual(['database_probe_exit_unconfirmed']);
});

test('a database process that has ended stops the application before the lock file is read', async () => {
  const f = fixture([], { processStates: ['gone'] });
  await pass(5000);
  expect(f.requestStop).toHaveBeenCalledWith({ reason: 'database_process_ended', failed: true });
  expect(f.database.check).not.toHaveBeenCalled();
  expect(await f.run).toEqual({ joined: true });
});

test.each([['ENOENT', 'database_lock_missing'], ['ENOTDIR', 'database_lock_missing'],
  ['ELOOP', 'database_lock_changed'], ['database_identity_changed', 'database_lock_changed']])('%s stops the application only when a second read confirms it', async (code, reason) => {
  const f = fixture([failure(code), failure(code)]);
  await pass(5000);
  expect(f.requestStop).not.toHaveBeenCalled();
  expect(f.names()).toEqual([['database_probe_waiting', reason]]);
  await pass(5000);
  expect(f.requestStop.mock.calls).toEqual([[{ reason, failed: true }]]);
  expect(await f.run).toEqual({ joined: true });
});

test('one bad read followed by a good one keeps the application running and starts counting again', async () => {
  const f = fixture([failure('ENOENT'), undefined, failure('ENOENT'), undefined]);
  await pass(20_000);
  expect(f.requestStop).not.toHaveBeenCalled();
  expect(f.names().map(([name]) => name)).toEqual(['database_probe_waiting', 'database_probe_recovered',
    'database_probe_waiting', 'database_probe_recovered']);
  await finish(f);
});

test('a read without an answer neither confirms nor clears a missing lock file', async () => {
  const f = fixture([failure('ENOENT'), failure('EIO'), failure('ENOENT')]);
  await pass(10_000);
  expect(f.requestStop).not.toHaveBeenCalled();
  await pass(5000);
  expect(f.requestStop).toHaveBeenCalledWith({ reason: 'database_lock_missing', failed: true });
  await f.run;
});

test.each([['EIO', 'database_probe_read_error'], ['EACCES', 'database_probe_read_error'], ['ESTALE', 'database_probe_read_error'],
  ['EMFILE', 'database_probe_resource_pressure'], ['ENFILE', 'database_probe_resource_pressure'], ['ENOMEM', 'database_probe_resource_pressure'],
])('%s is no answer and keeps the application running for as long as it lasts', async (code, reason) => {
  const f = fixture(Array.from({ length: 1000 }, () => failure(code)));
  await pass(3_600_000);
  expect(f.requestStop).not.toHaveBeenCalled();
  expect(f.names()[0]).toEqual(['database_probe_waiting', reason]);
  expect(JSON.stringify(f.events)).not.toContain('private');
  await finish(f);
});

test('an unreadable process table is no answer either', async () => {
  const f = fixture([], { processStates: ['unknown', new Error('private details')] });
  await pass(10_000);
  expect(f.requestStop).not.toHaveBeenCalled();
  expect(f.names()).toEqual([['database_probe_waiting', 'database_process_unknown']]);
  await pass(5000);
  expect(f.names().at(-1)).toEqual(['database_probe_recovered']);
  await finish(f);
});

test('a long stall is repeated in the container log and to the application every five minutes', async () => {
  const read = deferred();
  const f = fixture([read]);
  await pass(8000 + 15 * 60_000 + 5000);
  expect(f.names().map(([name]) => name)).toEqual(['database_probe_waiting', 'database_probe_still_waiting',
    'database_probe_still_waiting', 'database_probe_still_waiting']);
  expect(f.notices).toHaveLength(3);
  expect(f.notices[0]).toMatchObject({ kind: 'ongoing', reason: 'database_probe_timeout' });
  expect(f.notices[0].durationMs).toBeGreaterThanOrEqual(300_000);
  read.resolve(); await pass(0);
  expect(f.notices.map(({ kind }) => kind)).toEqual(['ongoing', 'ongoing', 'ongoing', 'recovered']);
  // The same start in every notice, so that the application can tell one stall from the next.
  expect(new Set(f.notices.map(({ startedAt }) => startedAt)).size).toBe(1);
  await finish(f);
});

test('a host stop waits up to ten seconds for the read that is still running', async () => {
  const read = deferred();
  const f = fixture([read]);
  await pass(20_000);
  f.abort.abort(); await pass(9000);
  read.resolve(); await pass(0);
  expect(await f.run).toEqual({ joined: true });
  expect(f.names().some(([name]) => name === 'database_probe_exit_unconfirmed')).toBe(false);
});

test('a read that does not finish after a host stop is reported as unfinished', async () => {
  const f = fixture([deferred()]);
  await pass(5001);
  f.abort.abort(); await pass(9999);
  expect(f.names()).toEqual([]);
  await pass(1);
  expect(await f.run).toEqual({ joined: false });
  expect(f.names()).toEqual([['database_probe_exit_unconfirmed']]);
  expect(f.requestStop).not.toHaveBeenCalled();
});

test('the read is told about a host stop, so that it can end between two steps', async () => {
  const f = fixture([deferred()]);
  await pass(5000);
  const { signal } = f.database.check.mock.calls[0][0];
  expect(signal.aborted).toBe(false);
  f.abort.abort();
  expect(signal.aborted).toBe(true);
  await pass(10_000); await f.run;
});

test('broken log and notice sinks cannot change a decision', async () => {
  const abort = new AbortController();
  const requestStop = jest.fn(() => abort.abort());
  const broken = () => { throw new Error('broken pipe'); };
  const states = ['running', 'running', 'gone'];
  const checks = [() => { throw failure('EIO'); }, async () => {}];
  const run = watchEmbeddedDatabase({ signal: abort.signal, requestStop, delay, report: broken, notify: broken,
    database: { processState: () => states.shift(), check: async () => checks.shift()() } });
  await pass(10_000);
  expect(requestStop).not.toHaveBeenCalled();
  await pass(5000);
  expect(requestStop).toHaveBeenCalledWith({ reason: 'database_process_ended', failed: true });
  expect(await run).toEqual({ joined: true });
});

test('one episode keeps one id, and its records are small and free of error text', async () => {
  const read = deferred();
  const f = fixture([undefined, read]);
  await pass(20_000); read.resolve(); await pass(0);
  const [waiting, recovered] = f.records();
  expect(f.records().map(([, phase]) => phase)).toEqual(['waiting', 'recovered']);
  expect(recovered[2].episodeId).toBe(waiting[2].episodeId);
  expect(waiting[2]).toMatchObject({ schemaVersion: 2, reason: 'database_probe_timeout', process: 'running',
    uncertainForMs: 3000, sinceLastAnswerMs: 8000, resources: { scope: 'supervisor' } });
  expect(recovered[2].uncertainForMs).toBe(10_000);
  expect(JSON.stringify(waiting).length).toBeLessThan(2000);
  await finish(f);
});
