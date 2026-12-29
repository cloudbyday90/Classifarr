/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import { EventEmitter } from 'node:events';
import { runEmbeddedSupervisor } from '../bootstrap/embeddedSupervisor.mjs';
import { startEmbeddedApplication, waitForEmbeddedExit } from '../bootstrap/embeddedChildProcess.mjs';
import { assertEmbeddedSupervisorEnvironment } from '../scripts/runEmbeddedSupervisor.mjs';

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const tick = () => new Promise(resolve => { setImmediate(resolve); });

test.each([{ maintenanceOnly: 'true' }, { maintenanceOnly: true },
  { maintenanceOnly: true, startMaintenance: () => {}, startApplication: () => {} },
  { maintenanceOnly: true, startMaintenance: () => {}, attachRuntimeMaintenance: () => {} },
])('invalid maintenance-only mode has no adoption or signal-handler effects (%#)', async options => {
  const database = { adopt: jest.fn() }, processRef = new EventEmitter();
  await expect(runEmbeddedSupervisor({ database, processRef, ...options })).rejects.toThrow('composition_invalid');
  expect(database.adopt).not.toHaveBeenCalled();
  expect(processRef.eventNames()).toEqual([]);
});

function fixture() {
  const exit = deferred();
  const processRef = new EventEmitter();
  const events = [];
  const database = { adopt: jest.fn(async () => {}), check: jest.fn(async () => {}), processState: jest.fn(() => 'running'),
    stop: jest.fn(async () => { events.push('db_stop'); }) };
  const application = { done: exit.promise, signal: jest.fn(signal => {
    events.push(signal);
    exit.resolve({ code: 0, signal: null });
  }) };
  const options = { database, processRef, startApplication: jest.fn(() => application), report: (status, reason) => events.push([status, reason]) };
  return { exit, processRef, events, database, application, options };
}

test.each(['SIGTERM', 'SIGINT'])('drains once on %s and cleans listeners/timers', async signal => {
  const f = fixture();
  const run = runEmbeddedSupervisor(f.options);
  await tick();
  f.processRef.emit(signal);
  f.processRef.emit('SIGTERM');
  expect(await run).toBe(0);
  expect(f.application.signal).toHaveBeenCalledTimes(1);
  expect(f.events.indexOf('SIGTERM')).toBeLessThan(f.events.indexOf('db_stop'));
  expect(f.events).toContainEqual(['database_stopped', undefined]);
  expect(f.processRef.eventNames()).toEqual([]);
  expect(f.database.check).not.toHaveBeenCalled();
});

test('waits for actual Node exit before database stop', async () => {
  const f = fixture();
  f.application.signal.mockImplementation(() => {});
  const run = runEmbeddedSupervisor(f.options);
  await tick();
  f.processRef.emit('SIGTERM');
  await tick();
  expect(f.database.stop).not.toHaveBeenCalled();
  f.exit.resolve({ code: 0, signal: null });
  expect(await run).toBe(0);
});

test.each([{ code: 0, signal: null, expected: 0 }, { code: 9, signal: null, expected: 1 },
  { code: null, signal: 'SIGKILL', expected: 1 }])('handles application exit %j', async result => {
  const f = fixture();
  const run = runEmbeddedSupervisor(f.options);
  await tick();
  f.exit.resolve(result);
  expect(await run).toBe(result.expected);
  expect(f.database.stop).toHaveBeenCalledTimes(1);
});

test('signal during adoption never starts workers but stops adopted database', async () => {
  const f = fixture();
  const adoption = deferred();
  f.database.adopt.mockReturnValue(adoption.promise);
  const run = runEmbeddedSupervisor(f.options);
  f.processRef.emit('SIGTERM');
  adoption.resolve();
  expect(await run).toBe(0);
  expect(f.options.startApplication).not.toHaveBeenCalled();
  expect(f.database.stop).toHaveBeenCalledTimes(1);
});

test('failed adoption never signals an unverified database', async () => {
  const f = fixture();
  f.database.adopt.mockRejectedValue(new Error('unavailable'));
  expect(await runEmbeddedSupervisor(f.options)).toBe(1);
  expect(f.options.startApplication).not.toHaveBeenCalled();
  expect(f.database.stop).not.toHaveBeenCalled();
  expect(f.processRef.eventNames()).toEqual([]);
});

test('host cancellation reaches adoption and starts no application or maintenance', async () => {
  const f = fixture();
  f.options.startMaintenance = jest.fn();
  f.database.adopt.mockImplementation(({ signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { code: 'database_operation_cancelled' })), { once: true });
  }));
  const result = runEmbeddedSupervisor(f.options);
  f.processRef.emit('SIGTERM');
  expect(await result).toBe(1);
  expect(f.options.startApplication).not.toHaveBeenCalled();
  expect(f.options.startMaintenance).not.toHaveBeenCalled();
  expect(f.database.stop).not.toHaveBeenCalled();
  expect(f.events).toContainEqual(['startup_failed', 'database_operation_cancelled']);
  expect(f.processRef.eventNames()).toEqual([]);
});

test('failed diagnostic sink cannot interrupt application or database cleanup', async () => {
  const f = fixture();
  f.options.report = () => { throw new Error('closed log stream'); };
  const result = runEmbeddedSupervisor(f.options);
  await tick(); f.processRef.emit('SIGTERM');
  expect(await result).toBe(0);
  expect(f.application.signal).toHaveBeenCalledWith('SIGTERM');
  expect(f.database.stop).toHaveBeenCalledTimes(1);
  expect(f.processRef.eventNames()).toEqual([]);
});

test.each(['database_operation_timeout', 'database_operation_unjoined', 'private details'])('shutdown diagnostics allowlist reason %s', async code => {
  const f = fixture();
  f.database.stop.mockRejectedValue(Object.assign(new Error('private details'), { code }));
  const result = runEmbeddedSupervisor(f.options);
  await tick(); f.processRef.emit('SIGTERM');
  expect(await result).toBe(1);
  expect(f.events).toContainEqual(['database_shutdown_unconfirmed', code.startsWith('database_operation_') ? code : undefined]);
  expect(f.events).not.toContainEqual(['database_stopped', undefined]);
});

test('synchronous spawn failure still cleans adopted database', async () => {
  const f = fixture();
  f.options.startApplication.mockImplementation(() => { throw new Error('spawn'); });
  expect(await runEmbeddedSupervisor(f.options)).toBe(1);
  expect(f.database.stop).toHaveBeenCalledTimes(1);
});

test('a database process that has ended drains the application, stops everything and exits nonzero', async () => {
  const f = fixture();
  f.options.delay = jest.fn(async () => {});
  f.database.processState.mockReturnValue('gone');
  expect(await runEmbeddedSupervisor(f.options)).toBe(1);
  expect(f.options.delay).toHaveBeenCalledTimes(1);
  expect(f.application.signal).toHaveBeenCalledWith('SIGTERM');
  expect(f.events).toContainEqual(['stopping', 'database_process_ended']);
});

test('a missing lock file stops the application after the second read', async () => {
  const f = fixture();
  f.options.delay = jest.fn(async () => {});
  f.database.check.mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }));
  expect(await runEmbeddedSupervisor(f.options)).toBe(1);
  expect(f.database.check).toHaveBeenCalledTimes(2);
  expect(f.events).toContainEqual(['stopping', 'database_lock_missing']);
});

test('slow status check cannot overlap and is joined before shutdown', async () => {
  const f = fixture();
  const status = deferred();
  f.options.delay = jest.fn(async () => {});
  f.database.check.mockReturnValue(status.promise);
  const run = runEmbeddedSupervisor(f.options);
  await tick();
  expect(f.database.check).toHaveBeenCalledTimes(1);
  f.processRef.emit('SIGTERM');
  await tick();
  expect(f.database.stop).not.toHaveBeenCalled();
  status.resolve();
  expect(await run).toBe(0);
  expect(f.database.check).toHaveBeenCalledTimes(1);
});

test('recovered transient probe does not restart or drain the application', async () => {
  const f = fixture();
  f.options.delay = jest.fn(async () => {});
  f.database.check.mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EMFILE' }));
  f.options.report = (status, reason) => {
    f.events.push([status, reason]);
    if (status === 'database_probe_recovered') {
      expect(f.application.signal).not.toHaveBeenCalled();
      f.processRef.emit('SIGTERM');
    }
  };
  expect(await runEmbeddedSupervisor(f.options)).toBe(0);
  expect(f.options.startApplication).toHaveBeenCalledTimes(1);
  expect(f.database.check).toHaveBeenCalledTimes(2);
  expect(f.events).toContainEqual(['database_probe_waiting', 'database_probe_resource_pressure']);
  expect(f.events).toContainEqual(['database_probe_recovered', undefined]);
});

test.each([true, false])('a read that hangs during a host stop holds neither the drain nor the exit; it finishes in time=%s', async inTime => {
  jest.useFakeTimers({ doNotFake: ['setImmediate'] });
  try {
    const f = fixture(), read = deferred();
    f.options.delay = jest.fn(async () => {});
    f.database.check.mockReturnValue(read.promise);
    const run = runEmbeddedSupervisor(f.options);
    await tick();
    f.processRef.emit('SIGTERM');
    await tick();
    expect(f.application.signal).toHaveBeenCalledWith('SIGTERM');
    await jest.advanceTimersByTimeAsync(9000);
    expect(f.database.stop).not.toHaveBeenCalled();
    if (inTime) read.resolve();
    await jest.advanceTimersByTimeAsync(1000);
    expect(await run).toBe(inTime ? 0 : 1);
    expect(f.database.check).toHaveBeenCalledTimes(1);
    expect(f.database.stop).toHaveBeenCalledTimes(inTime ? 1 : 0);
    if (!inTime) expect(f.events).toContainEqual(['database_probe_exit_unconfirmed', undefined]);
    expect(jest.getTimerCount()).toBe(0);
    expect(f.processRef.eventNames()).toEqual([]);
  } finally { jest.useRealTimers(); }
});

test('a stall longer than every former limit keeps the application running', async () => {
  jest.useFakeTimers({ doNotFake: ['setImmediate'] });
  try {
    const f = fixture(), read = deferred();
    f.options.delay = (ms, _value, { signal }) => new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
    });
    const notices = [];
    f.options.openNotices = jest.fn(() => notice => notices.push(notice));
    f.database.check.mockReturnValueOnce(read.promise);
    const run = runEmbeddedSupervisor(f.options);
    await tick();
    await jest.advanceTimersByTimeAsync(120_000);
    expect(f.application.signal).not.toHaveBeenCalled();
    expect(f.database.check).toHaveBeenCalledTimes(1);
    read.resolve(); await jest.advanceTimersByTimeAsync(5000);
    expect(f.options.openNotices).toHaveBeenCalledWith(f.application);
    expect(notices).toEqual([expect.objectContaining({ kind: 'recovered', reason: 'database_probe_timeout', durationMs: 115_000 })]);
    f.processRef.emit('SIGTERM');
    expect(await run).toBe(0);
    expect(f.options.startApplication).toHaveBeenCalledTimes(1);
  } finally { jest.useRealTimers(); }
});

test.each([
  ['the database ended', f => f.database.processState.mockReturnValue('gone'), 'database_process_ended'],
  ['the application ended', f => f.exit.resolve({ code: 1, signal: null }), 'application_exit'],
  ['the application ended because of the database', f => { f.database.processState.mockReturnValue('gone'); f.exit.resolve({ code: 1, signal: null }); }, 'database_process_ended'],
])('a stop that nobody asked for leaves its reason: %s', async (_name, cause, reason) => {
  const f = fixture();
  f.options.delay = jest.fn(() => tick());
  f.options.leaveStopNote = jest.fn(async () => {});
  const run = runEmbeddedSupervisor(f.options);
  cause(f);
  expect(await run).toBe(1);
  expect(f.options.leaveStopNote.mock.calls).toEqual([[reason]]);
  expect(f.events).toContainEqual(['stopping', reason]);
});

test.each([
  ['a host stop', f => f.processRef.emit('SIGTERM')],
  ['an application that ends normally', f => f.exit.resolve({ code: 0, signal: null })],
  ['a restart that an administrator confirmed', f => f.exit.resolve({ code: 84, signal: null })],
  ['a failure during a host stop', f => { f.application.signal.mockImplementation(() => f.exit.resolve({ code: 9, signal: null })); f.processRef.emit('SIGTERM'); }],
])('no reason is left after %s', async (_name, cause) => {
  const f = fixture();
  f.options.leaveStopNote = jest.fn(async () => {});
  const run = runEmbeddedSupervisor(f.options);
  await tick();
  cause(f);
  await run;
  expect(f.options.leaveStopNote).not.toHaveBeenCalled();
});

test.each([['database_operation_timeout', 1], ['database_operation_unjoined', 1], ['database_operation_cancelled', 0], ['ENOENT', 0]])(
  'a start that fails with %s leaves %i reasons', async (code, count) => {
    const f = fixture();
    f.options.leaveStopNote = jest.fn(async () => {});
    f.database.adopt.mockRejectedValue(Object.assign(new Error('private details'), { code }));
    expect(await runEmbeddedSupervisor(f.options)).toBe(1);
    expect(f.options.leaveStopNote.mock.calls).toEqual(count ? [['database_start_unconfirmed']] : []);
  });

test('a host stop while the start waits for storage leaves no reason', async () => {
  const f = fixture();
  f.options.leaveStopNote = jest.fn(async () => {});
  f.database.adopt.mockImplementation(({ signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(Object.assign(new Error('x'), { code: 'database_operation_unjoined' })), { once: true });
  }));
  const run = runEmbeddedSupervisor(f.options);
  await tick();
  f.processRef.emit('SIGTERM');
  expect(await run).toBe(1);
  expect(f.options.leaveStopNote).not.toHaveBeenCalled();
});

test('a note or a notice channel that fails changes neither the drain nor the result', async () => {
  const f = fixture();
  f.options.openNotices = () => { throw new Error('no channel'); };
  f.options.leaveStopNote = () => { throw new Error('read-only'); };
  const run = runEmbeddedSupervisor(f.options);
  await tick();
  f.exit.resolve({ code: 3, signal: null });
  expect(await run).toBe(1);
  expect(f.database.stop).toHaveBeenCalledTimes(1);
});

test.each([true, false])('forced exit joined=%s is failure, never graceful success', async joined => {
  const f = fixture();
  f.application.signal.mockImplementation(() => {});
  f.options.waitForExit = jest.fn().mockRejectedValueOnce(new Error('timeout'));
  if (joined) f.options.waitForExit.mockResolvedValueOnce({ code: null, signal: 'SIGKILL' });
  else f.options.waitForExit.mockRejectedValueOnce(new Error('still running'));
  const run = runEmbeddedSupervisor(f.options);
  await tick();
  f.processRef.emit('SIGTERM');
  expect(await run).toBe(1);
  expect(f.application.signal.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
  expect(f.options.waitForExit.mock.calls.map(call => call[1])).toEqual([15_000, 2000]);
  expect(f.database.stop).toHaveBeenCalledTimes(joined ? 1 : 0);
});

test('database stop failure is never called clean', async () => {
  const f = fixture();
  f.database.stop.mockRejectedValue(new Error('permission'));
  const run = runEmbeddedSupervisor(f.options);
  await tick();
  f.processRef.emit('SIGTERM');
  expect(await run).toBe(1);
  expect(f.events).not.toContainEqual(['database_stopped', undefined]);
});

test('online maintenance and application drain start together; both must join before database stop', async () => {
  const f = fixture(), drained = deferred();
  const stop = jest.fn(() => drained.promise);
  f.options.attachRuntimeMaintenance = jest.fn(() => ({ stop }));
  const run = runEmbeddedSupervisor(f.options);
  await tick(); f.processRef.emit('SIGTERM'); await tick();
  expect(stop).toHaveBeenCalledTimes(1);
  expect(f.application.signal).toHaveBeenCalledWith('SIGTERM');
  expect(f.database.stop).not.toHaveBeenCalled();
  drained.resolve(); expect(await run).toBe(0);
  expect(f.database.stop).toHaveBeenCalledTimes(1);
});

test('unconfirmed online maintenance exit fails the supervisor and forbids database stop', async () => {
  const f = fixture(); let fatal;
  f.options.attachRuntimeMaintenance = (_app, onFatal) => {
    fatal = onFatal;
    return { stop: async () => { throw new Error('unconfirmed'); } };
  };
  const run = runEmbeddedSupervisor(f.options);
  await tick(); fatal();
  expect(await run).toBe(1);
  expect(f.database.stop).not.toHaveBeenCalled();
  expect(f.events).toContainEqual(['maintenance_exit_unconfirmed', undefined]);
});

test('maintenance must exit successfully before any application starts', async () => {
  const f = fixture();
  const job = deferred();
  f.options.startMaintenance = jest.fn(() => ({ done: job.promise, signal: jest.fn() }));
  const run = runEmbeddedSupervisor(f.options);
  await tick();
  expect(f.options.startApplication).not.toHaveBeenCalled();
  job.resolve({ code: 0, signal: null });
  await tick();
  expect(f.options.startApplication).toHaveBeenCalledTimes(1);
  f.processRef.emit('SIGTERM');
  expect(await run).toBe(0);
  expect(f.events).toContainEqual(['maintenance_completed', undefined]);
});

test.each([1, 75])('maintenance exit %s forbids runtime launch and stops database', async code => {
  const f = fixture();
  f.options.startMaintenance = () => ({ done: Promise.resolve({ code, signal: null }), signal: jest.fn() });
  expect(await runEmbeddedSupervisor(f.options)).toBe(1);
  expect(f.options.startApplication).not.toHaveBeenCalled();
  expect(f.database.stop).toHaveBeenCalledTimes(1);
});

test('cancellation during maintenance waits for confirmed exit, never resumes runtime', async () => {
  const f = fixture();
  const job = deferred();
  const signal = jest.fn();
  f.options.startMaintenance = () => ({ done: job.promise, signal });
  const run = runEmbeddedSupervisor(f.options);
  await tick();
  f.processRef.emit('SIGTERM');
  await tick();
  expect(signal).toHaveBeenCalledWith('SIGTERM');
  expect(f.database.stop).not.toHaveBeenCalled();
  job.resolve({ code: null, signal: 'SIGTERM' });
  expect(await run).toBe(0);
  expect(f.options.startApplication).not.toHaveBeenCalled();
  expect(f.database.stop).toHaveBeenCalledTimes(1);
});

test.each([true, false])('maintenance timeout forces confirmed cleanup=%s', async joined => {
  const f = fixture();
  const signal = jest.fn();
  f.options.startMaintenance = () => ({ done: new Promise(() => {}), signal });
  f.options.waitForExit = jest.fn().mockRejectedValueOnce(new Error('deadline'))
    .mockRejectedValueOnce(new Error('drain'));
  if (joined) f.options.waitForExit.mockResolvedValueOnce({ code: null, signal: 'SIGKILL' });
  else f.options.waitForExit.mockRejectedValueOnce(new Error('not_joined'));
  expect(await runEmbeddedSupervisor(f.options)).toBe(1);
  expect(f.options.waitForExit.mock.calls.map(call => call[1])).toEqual([200_000, 2000, 2000]);
  expect(signal.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
  expect(f.options.startApplication).not.toHaveBeenCalled();
  expect(f.database.stop).toHaveBeenCalledTimes(joined ? 1 : 0);
});

test('schema startup deadline is configurable without extending shutdown drain', async () => {
  const f = fixture();
  f.options.maintenanceTimeoutMs = 920_000;
  f.options.startMaintenance = () => ({ done: new Promise(() => {}), signal: jest.fn() });
  f.options.waitForExit = jest.fn().mockRejectedValueOnce(new Error('deadline'))
    .mockResolvedValueOnce({ code: null, signal: 'SIGTERM' });
  expect(await runEmbeddedSupervisor(f.options)).toBe(1);
  expect(f.options.waitForExit.mock.calls.map(call => call[1])).toEqual([920_000, 2000]);
  expect(f.options.startApplication).not.toHaveBeenCalled();
});

test('child error after spawn is not proof of exit; output and arguments are fixed', async () => {
  const child = Object.assign(new EventEmitter(), { pid: 55, kill: jest.fn() });
  const spawnFn = jest.fn(() => child);
  const runtime = startEmbeddedApplication({ spawnFn, environment: { TEST: 'value' } });
  expect(spawnFn).toHaveBeenCalledWith(process.execPath, ['/app/src/index.mjs'], expect.objectContaining({ shell: false, stdio: ['ignore', 'inherit', 'inherit'], env: { TEST: 'value' } }));
  child.emit('error', new Error('signal failed'));
  expect(runtime.hasExited()).toBe(false);
  runtime.signal('SIGTERM');
  child.emit('exit', 0, null);
  expect(await runtime.done).toEqual({ code: 1, signal: null });
  runtime.signal('SIGKILL');
  expect(child.kill).toHaveBeenCalledTimes(1);
});

test('the application gets the notice channel on descriptor 5 together with its marker', () => {
  const stdio = [null, null, null, {}, {}, {}];
  const spawnFn = jest.fn(() => Object.assign(new EventEmitter(), { pid: 55, kill: jest.fn(), stdio }));
  const environment = { TEST: 'value' };
  const runtime = startEmbeddedApplication({ spawnFn, environment, queueMaintenance: true, imageIndexMaintenance: true, supervisorNotices: true });
  expect(spawnFn.mock.calls[0][2].stdio).toEqual(['ignore', 'inherit', 'inherit', 'pipe', 'pipe', 'pipe']);
  expect(spawnFn.mock.calls[0][2].env.CLASSIFARR_SUPERVISOR_NOTICE_CHANNEL).toBe('stdio-v1');
  expect(environment).toEqual({ TEST: 'value' });
  expect(runtime.noticeChannel).toBe(stdio[5]);
  // Without the two channels before it the descriptor would be another one.
  expect(() => startEmbeddedApplication({ spawnFn, environment, supervisorNotices: true })).toThrow('launch_invalid');
  expect(() => startEmbeddedApplication({ spawnFn, environment, supervisorNotices: 'yes' })).toThrow('launch_invalid');
});

test('failed spawn settles once, without unhandled rejection', async () => {
  const child = Object.assign(new EventEmitter(), { kill: jest.fn() });
  const runtime = startEmbeddedApplication({ spawnFn: () => child });
  child.emit('error', new Error('ENOENT'));
  expect(await runtime.done).toEqual({ code: 1, signal: null });
  expect(runtime.hasExited()).toBe(true);
});

test('exit deadline is bounded and cancelled after completion', async () => {
  jest.useFakeTimers();
  try {
    expect(await waitForEmbeddedExit(Promise.resolve({ code: 0 }), 50)).toEqual({ code: 0 });
    expect(jest.getTimerCount()).toBe(0);
    const waiting = expect(waitForEmbeddedExit(new Promise(() => {}), 50)).rejects.toThrow('application_exit_timeout');
    await jest.advanceTimersByTimeAsync(50);
    await waiting;
    expect(jest.getTimerCount()).toBe(0);
  } finally { jest.useRealTimers(); }
});

const environment = { POSTGRES_HOST: 'localhost', POSTGRES_PORT: '5432', POSTGRES_DB: 'classifarr', POSTGRES_USER: 'classifarr' };
const context = { uid: 1000, platform: 'linux', cwd: '/app', args: ['--run'] };
test('fixed embedded launch contract accepts custom non-root identity', () => {
  expect(() => assertEmbeddedSupervisorEnvironment(environment, { ...context, uid: 2345 })).not.toThrow();
});
test.each([{ uid: 0 }, { uid: undefined }, { platform: 'win32' }, { cwd: '/tmp' }, { args: [] }, { args: ['--run', '--force'] }])('rejects unsafe launch context %j', change => {
  expect(() => assertEmbeddedSupervisorEnvironment(environment, { ...context, ...change })).toThrow('environment_invalid');
});
test.each(['POSTGRES_HOST', 'POSTGRES_PORT', 'POSTGRES_DB', 'POSTGRES_USER', 'CLASSIFARR_SCHEMA_MAINTENANCE', 'CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF',
  'CLASSIFARR_SUPERVISOR_NOTICE_CHANNEL'])('rejects altered %s', key => {
  expect(() => assertEmbeddedSupervisorEnvironment({ ...environment, [key]: 'external' }, context)).toThrow('environment_invalid');
});
