/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import { EventEmitter } from 'node:events';
import { runEmbeddedSupervisor } from '../bootstrap/embeddedSupervisor.mjs';
import { startEmbeddedApplication } from '../bootstrap/embeddedChildProcess.mjs';
import { startCompatibleStartupMaintenance } from '../bootstrap/embeddedCompatibleStartupMaintenance.mjs';
import { runCompatibleStartupMaintenance } from '../scripts/runCompatibleStartupMaintenance.mjs';
import { embeddedRuntimeComposition } from '../scripts/runEmbeddedSupervisor.mjs';
import { compatibleMaintenanceEnvironment } from '../bootstrap/embeddedCompatibleMaintenanceEnvironment.mjs';
import { readEmbeddedSchemaHandoff, hasEmbeddedSchemaHandoff } from '../config/embeddedSchemaHandoff.mjs';
import { SCHEMA_MAINTENANCE_HELD_EXIT, UPGRADE_READY_EXIT } from '../config/upgradeMaintenanceContract.mjs';
import { RESTORE_VERIFICATION_REQUIRED_EXIT } from '../utils/schemaMaintenanceFailure.mjs';

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const tick = () => new Promise(resolve => { setImmediate(resolve); });
const held = { status: 'held', heldBefore: '20990101_000000_program.sql', reasons: ['postgres_version_unsupported'], applied: 0, total: 3 };

// A child whose exit the test controls; SIGTERM makes it exit 0 like a drained process.
function child(events, name) {
  const exit = deferred();
  return { exit, done: exit.promise, signal: jest.fn(signal => { events.push(`${name}:${signal}`); exit.resolve({ code: 0, signal: null }); }) };
}

function fixture(maintenanceCodes) {
  const events = [];
  const processRef = new EventEmitter();
  const database = { adopt: jest.fn(async () => {}), check: jest.fn(async () => {}), processState: () => 'running', stop: jest.fn(async () => { events.push('db_stop'); }) };
  const maintenance = [], applications = [], upgrades = [];
  const codes = [...maintenanceCodes];
  const options = {
    database, processRef,
    report: (status, reason) => events.push(reason ? `${status}:${reason}` : status),
    startMaintenance: jest.fn(() => {
      const job = child(events, 'maintenance');
      maintenance.push(job);
      const code = codes.shift();
      if (code !== undefined) job.exit.resolve({ code, signal: null });
      return job;
    }),
    startApplication: jest.fn(() => { const app = child(events, 'application'); applications.push(app); return app; }),
    startUpgradeApplication: jest.fn(() => { const app = child(events, 'upgrade'); upgrades.push(app); return app; }),
    attachRuntimeMaintenance: jest.fn(() => ({ stop: jest.fn(async () => {}) })),
  };
  return { events, processRef, database, maintenance, applications, upgrades, options, run: () => runEmbeddedSupervisor(options) };
}

test('held maintenance starts the upgrade child, never the application, and drains on stop', async () => {
  const f = fixture([SCHEMA_MAINTENANCE_HELD_EXIT]);
  const run = f.run();
  await tick();
  expect(f.options.startUpgradeApplication).toHaveBeenCalledWith({ onFatal: expect.any(Function), rerunAvailable: true });
  expect(f.options.startApplication).not.toHaveBeenCalled();
  expect(f.options.attachRuntimeMaintenance).not.toHaveBeenCalled();
  expect(f.events).toEqual(expect.arrayContaining(['maintenance_held', 'upgrade_maintenance']));
  expect(f.events).not.toContain('maintenance_completed');
  f.processRef.emit('SIGTERM');
  expect(await run).toBe(0);
  expect(f.events.indexOf('upgrade:SIGTERM')).toBeLessThan(f.events.indexOf('db_stop'));
  expect(f.processRef.eventNames()).toEqual([]);
});

test('a ready exit re-runs maintenance once in process, then starts the application normally', async () => {
  const f = fixture([SCHEMA_MAINTENANCE_HELD_EXIT, 0]);
  const run = f.run();
  await tick();
  f.upgrades[0].exit.resolve({ code: UPGRADE_READY_EXIT, signal: null });
  await tick();
  expect(f.options.startMaintenance).toHaveBeenCalledTimes(2);
  expect(f.options.startApplication).toHaveBeenCalledTimes(1);
  expect(f.options.attachRuntimeMaintenance).toHaveBeenCalledTimes(1);
  expect(f.events.filter(event => ['maintenance_started', 'maintenance_held', 'upgrade_maintenance', 'upgrade_ready',
    'maintenance_completed', 'supervising'].includes(event))).toEqual(['maintenance_started', 'maintenance_held',
    'upgrade_maintenance', 'upgrade_ready', 'maintenance_started', 'maintenance_completed', 'supervising']);
  f.processRef.emit('SIGTERM');
  expect(await run).toBe(0);
  // The exited upgrade child is not signalled again; only the running application drains.
  expect(f.upgrades[0].signal).not.toHaveBeenCalled();
  expect(f.applications[0].signal).toHaveBeenCalledWith('SIGTERM');
  expect(f.database.stop).toHaveBeenCalledTimes(1);
});

test('a second hold stays in upgrade maintenance without a re-run, and a second ready exit ends the supervisor', async () => {
  const f = fixture([SCHEMA_MAINTENANCE_HELD_EXIT, SCHEMA_MAINTENANCE_HELD_EXIT]);
  const run = f.run();
  await tick();
  f.upgrades[0].exit.resolve({ code: UPGRADE_READY_EXIT, signal: null });
  await tick();
  expect(f.options.startUpgradeApplication).toHaveBeenCalledTimes(2);
  expect(f.options.startUpgradeApplication.mock.calls[1][0].rerunAvailable).toBe(false);
  expect(f.options.startApplication).not.toHaveBeenCalled();
  f.upgrades[1].exit.resolve({ code: UPGRADE_READY_EXIT, signal: null });
  expect(await run).toBe(1);
  expect(f.options.startMaintenance).toHaveBeenCalledTimes(2);
  expect(f.events).toContain('stopping:upgrade_rerun_exhausted');
  expect(f.database.stop).toHaveBeenCalledTimes(1);
});

test.each([1, 75, RESTORE_VERIFICATION_REQUIRED_EXIT, UPGRADE_READY_EXIT])('ordinary maintenance exit %s keeps today\'s refusal', async code => {
  const f = fixture([code]);
  expect(await f.run()).toBe(1);
  expect(f.options.startApplication).not.toHaveBeenCalled();
  expect(f.options.startUpgradeApplication).not.toHaveBeenCalled();
  expect(f.events).toContain('startup_failed');
  expect(f.database.stop).toHaveBeenCalledTimes(1);
});

test('a held exit is a failure where no upgrade child is composed', async () => {
  const f = fixture([SCHEMA_MAINTENANCE_HELD_EXIT]);
  f.options.startUpgradeApplication = null;
  expect(await f.run()).toBe(1);
  expect(f.options.startApplication).not.toHaveBeenCalled();
});

test.each([{ signal: 'SIGKILL', code: null }, { signal: 'SIGTERM', code: SCHEMA_MAINTENANCE_HELD_EXIT }])('a signalled maintenance child %j is never a hold', async result => {
  const f = fixture([]);
  const run = f.run();
  await tick();
  f.maintenance[0].exit.resolve(result);
  expect(await run).toBe(1);
  expect(f.options.startUpgradeApplication).not.toHaveBeenCalled();
});

test('a failed re-run starts no application and fails the supervisor', async () => {
  const f = fixture([SCHEMA_MAINTENANCE_HELD_EXIT, 1]);
  const run = f.run();
  await tick();
  f.upgrades[0].exit.resolve({ code: UPGRADE_READY_EXIT, signal: null });
  expect(await run).toBe(1);
  expect(f.options.startApplication).not.toHaveBeenCalled();
  expect(f.database.stop).toHaveBeenCalledTimes(1);
});

test('a host stop during the re-run cancels maintenance and starts nothing', async () => {
  const f = fixture([SCHEMA_MAINTENANCE_HELD_EXIT]);
  const run = f.run();
  await tick();
  f.upgrades[0].exit.resolve({ code: UPGRADE_READY_EXIT, signal: null });
  await tick();
  expect(f.maintenance).toHaveLength(2);
  f.processRef.emit('SIGTERM');
  expect(await run).toBe(0);
  expect(f.maintenance[1].signal).toHaveBeenCalledWith('SIGTERM');
  expect(f.options.startApplication).not.toHaveBeenCalled();
  expect(f.database.stop).toHaveBeenCalledTimes(1);
});

test('a ready exit that races a host stop is clean and is not re-run', async () => {
  const f = fixture([SCHEMA_MAINTENANCE_HELD_EXIT]);
  f.options.startUpgradeApplication.mockImplementation(() => {
    const exit = deferred();
    const app = { done: exit.promise, signal: jest.fn(() => exit.resolve({ code: UPGRADE_READY_EXIT, signal: null })) };
    f.upgrades.push(app);
    return app;
  });
  const run = f.run();
  await tick();
  f.processRef.emit('SIGTERM');
  expect(await run).toBe(0);
  expect(f.options.startMaintenance).toHaveBeenCalledTimes(1);
});

test('a failing upgrade child ends the supervisor like any application failure', async () => {
  const f = fixture([SCHEMA_MAINTENANCE_HELD_EXIT]);
  const run = f.run();
  await tick();
  f.upgrades[0].exit.resolve({ code: 1, signal: null });
  expect(await run).toBe(1);
  expect(f.options.startMaintenance).toHaveBeenCalledTimes(1);
});

test.each([
  { startUpgradeApplication: 'yes' },
  { startUpgradeApplication: () => {}, startMaintenance: null },
  { startUpgradeApplication: () => {}, maintenanceOnly: true, startApplication: null, attachRuntimeMaintenance: null },
])('invalid upgrade composition %# has no adoption or signal-handler effects', async change => {
  const f = fixture([]);
  await expect(runEmbeddedSupervisor({ ...f.options, ...change })).rejects.toThrow('composition_invalid');
  expect(f.database.adopt).not.toHaveBeenCalled();
  expect(f.processRef.eventNames()).toEqual([]);
});

describe('launch and composition', () => {
  const environment = compatibleMaintenanceEnvironment();

  test.each([['rerun', 'supervised-held-v1'], ['final', 'supervised-held-final-v1']])('upgrade launch %s has the held hint and no channels', (upgradeMaintenance, value) => {
    const spawnFn = jest.fn(() => new EventEmitter());
    startEmbeddedApplication({ environment: { TEST: 'value' }, spawnFn, upgradeMaintenance });
    const [, args, options] = spawnFn.mock.calls[0];
    expect(args).toEqual(['/app/src/index.mjs']);
    expect(options.stdio).toEqual(['ignore', 'inherit', 'inherit']);
    expect(options.env).toEqual({ TEST: 'value', CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF: value });
  });

  test.each([
    { upgradeMaintenance: 'yes' }, { upgradeMaintenance: 'rerun', queueMaintenance: true },
    { upgradeMaintenance: 'final', schemaMaintenance: true },
  ])('rejects upgrade launch %j', change => {
    const spawnFn = jest.fn();
    expect(() => startEmbeddedApplication({ environment: {}, spawnFn, ...change })).toThrow('launch_invalid');
    expect(spawnFn).not.toHaveBeenCalled();
  });

  test('normal composition adds the upgrade child; restore composition has none', () => {
    const start = jest.fn();
    const normal = embeddedRuntimeComposition({ environment, start });
    normal.startUpgradeApplication({ rerunAvailable: true });
    normal.startUpgradeApplication({ rerunAvailable: false });
    expect(start.mock.calls).toEqual([[{ environment, upgradeMaintenance: 'rerun' }], [{ environment, upgradeMaintenance: 'final' }]]);
    const restore = embeddedRuntimeComposition({ environment: { ...environment, CLASSIFARR_RUNTIME_MODE: 'restore' }, start });
    expect(restore.startUpgradeApplication).toBeUndefined();
  });

  test('held hints are routing hints in normal mode only; external schema admits the held hints, never the supervised one', () => {
    expect(readEmbeddedSchemaHandoff({})).toBeNull();
    expect(readEmbeddedSchemaHandoff({ CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF: 'supervised-v1' })).toBe('supervised');
    expect(readEmbeddedSchemaHandoff({ CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF: 'supervised-held-v1' })).toBe('held');
    expect(readEmbeddedSchemaHandoff({ CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF: 'supervised-held-final-v1' })).toBe('held_final');
    expect(hasEmbeddedSchemaHandoff({ CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF: 'supervised-held-v1' })).toBe(true);
    // The selected deployment's application runs with external schema maintenance.
    const external = { CLASSIFARR_SCHEMA_MAINTENANCE: 'external' };
    expect(readEmbeddedSchemaHandoff({ ...external, CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF: 'supervised-held-v1' })).toBe('held');
    expect(readEmbeddedSchemaHandoff({ ...external, CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF: 'supervised-held-final-v1' })).toBe('held_final');
    expect(() => readEmbeddedSchemaHandoff({ ...external, CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF: 'supervised-v1' })).toThrow('handoff_invalid');
    for (const hint of ['supervised-held-v1', 'supervised-held-final-v1']) {
      expect(() => readEmbeddedSchemaHandoff({ CLASSIFARR_RUNTIME_MODE: 'restore', CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF: hint })).toThrow('handoff_invalid');
      expect(() => readEmbeddedSchemaHandoff({ CLASSIFARR_SCHEMA_MAINTENANCE: 'manual', CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF: hint })).toThrow('CLASSIFARR_SCHEMA_MAINTENANCE');
    }
    expect(() => readEmbeddedSchemaHandoff({ CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF: 'supervised-held-v2' })).toThrow('handoff_invalid');
  });
});

describe('held maintenance exit code', () => {
  const context = { uid: 99, gid: 100, platform: 'linux', cwd: '/app', args: ['--assess'] };
  const environment = compatibleMaintenanceEnvironment();
  const launcher = () => {
    const proc = Object.assign(new EventEmitter(), { pid: 42, kill: jest.fn(), stdout: new EventEmitter(),
      stderr: new EventEmitter(), stdin: Object.assign(new EventEmitter(), { end: jest.fn() }) });
    return { proc, spawnFn: jest.fn(() => proc), report: jest.fn() };
  };

  test('a held schema result exits with the held code, closes the pool and skips profiling', async () => {
    const database = { pool: { end: jest.fn() } }, run = jest.fn();
    expect(await runCompatibleStartupMaintenance({ context, environment, run, loadDatabase: async () => database,
      loadSchema: async () => ({ runDatabaseSchemaMaintenance: async () => held }) })).toBe(SCHEMA_MAINTENANCE_HELD_EXIT);
    expect(run).not.toHaveBeenCalled();
    expect(database.pool.end).toHaveBeenCalledTimes(1);
  });

  test.each([{ status: 'held' }, { status: 'held', heldBefore: 'x.sql', reasons: ['private text'] }])('a malformed hold %j fails closed', async schema => {
    const database = { pool: { end: jest.fn() } };
    expect(await runCompatibleStartupMaintenance({ context, environment, run: jest.fn(), loadDatabase: async () => database,
      loadSchema: async () => ({ runDatabaseSchemaMaintenance: async () => schema }) })).toBe(1);
  });

  test('pool cleanup failure turns a hold into a failure', async () => {
    const database = { pool: { end: jest.fn().mockRejectedValue(new Error('private')) } };
    expect(await runCompatibleStartupMaintenance({ context, environment, run: jest.fn(), loadDatabase: async () => database,
      loadSchema: async () => ({ runDatabaseSchemaMaintenance: async () => held }) })).toBe(1);
  });

  test('the launcher passes the held code through unchanged and reports it as held, not failed', async () => {
    const f = launcher(), job = startCompatibleStartupMaintenance({ ...f, ...context });
    f.proc.emit('exit', SCHEMA_MAINTENANCE_HELD_EXIT, null); f.proc.emit('close', SCHEMA_MAINTENANCE_HELD_EXIT, null);
    expect(await job.done).toEqual({ code: SCHEMA_MAINTENANCE_HELD_EXIT, signal: null });
    expect(f.report.mock.calls).toEqual([['held', 'shared_identity', 'schema']]);
  });

  test('output overflow on a held exit is a failure, never a hold', async () => {
    const f = launcher(), job = startCompatibleStartupMaintenance({ ...f, ...context });
    f.proc.stdout.emit('data', Buffer.alloc(65537));
    f.proc.emit('exit', SCHEMA_MAINTENANCE_HELD_EXIT, null); f.proc.emit('close', SCHEMA_MAINTENANCE_HELD_EXIT, null);
    expect(await job.done).toEqual({ code: 1, signal: null });
    expect(f.report).toHaveBeenCalledWith('failed', 'shared_identity', 'schema');
  });

  test('a held worker crosses the launcher boundary and the supervisor starts upgrade maintenance', async () => {
    const database = { pool: { end: jest.fn() } };
    const code = await runCompatibleStartupMaintenance({ context, environment, run: jest.fn(), loadDatabase: async () => database,
      loadSchema: async () => ({ runDatabaseSchemaMaintenance: async () => held }) });
    const f = launcher(), job = startCompatibleStartupMaintenance({ ...f, ...context });
    const processRef = new EventEmitter();
    const exit = deferred();
    const startUpgradeApplication = jest.fn(() => ({ done: exit.promise, signal: () => exit.resolve({ code: 0, signal: null }) }));
    const startApplication = jest.fn();
    const control = { adopt: jest.fn(), check: jest.fn(async () => {}), processState: () => 'running', stop: jest.fn() };
    const supervision = runEmbeddedSupervisor({ database: control, processRef,
      startMaintenance: () => job, startApplication, startUpgradeApplication });
    f.proc.emit('exit', code, null); f.proc.emit('close', code, null);
    await tick();
    expect(startUpgradeApplication).toHaveBeenCalledTimes(1);
    expect(startApplication).not.toHaveBeenCalled();
    processRef.emit('SIGTERM');
    expect(await supervision).toBe(0);
    expect(control.stop).toHaveBeenCalledTimes(1);
  });
});
