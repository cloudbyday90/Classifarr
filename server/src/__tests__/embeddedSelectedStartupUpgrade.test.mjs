/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { runSelectedEmbeddedStartup } from '../bootstrap/embeddedSelectedStartup.mjs';
import { runSelectedDeploymentLifecycle } from '../bootstrap/selectedDeploymentLifecycle.mjs';
import { selectedRuntimeComposition } from '../bootstrap/embeddedSelectedRuntimeComposition.mjs';
import { startSelectedApplication, selectedApplicationEnvironment, assertSelectedApplicationBoundary } from '../bootstrap/embeddedSelectedApplication.mjs';
import { startSelectedMaintenance } from '../bootstrap/embeddedSelectedMaintenance.mjs';
import { selectedMaintenanceEnvironment } from '../bootstrap/embeddedSelectedMaintenanceContract.mjs';
import { selectedApplicationConfiguration } from '../bootstrap/selectedApplicationConfiguration.mjs';
import { runSelectedApplication } from '../scripts/runSelectedApplication.mjs';
import { runSelectedMaintenance } from '../scripts/runSelectedMaintenance.mjs';
import { runSchemaMaintenanceCommand } from '../scripts/runDatabaseSchemaMaintenance.mjs';
import { startApplication } from '../bootstrap/startApplication.mjs';
import { SCHEMA_MAINTENANCE_HELD_EXIT, UPGRADE_READY_EXIT } from '../config/upgradeMaintenanceContract.mjs';
import { RESTORE_VERIFICATION_REQUIRED_EXIT } from '../utils/schemaMaintenanceFailure.mjs';

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const tick = () => new Promise(resolve => { setImmediate(resolve); });
const held = { status: 'held', heldBefore: '20990101_000000_program.sql', reasons: ['postgres_version_unsupported'], applied: 0, total: 3 };
const identities = { application: { uid: 1000, gid: 1000 }, database: { uid: 70, gid: 70 } };
const accounts = { users: [{ name: 'postgres', ...identities.database }, { name: 'classifarr', ...identities.application }] };

// A child whose exit the test controls; SIGTERM makes it exit 0 like a drained process.
function child(events, name) {
  const exit = deferred();
  return { exit, done: exit.promise, signal: jest.fn(signal => { events.push(`${name}:${signal}`); exit.resolve({ code: 0, signal: null }); }) };
}

// The selected composition: verified selection inside the journal lease, then the shared supervisor.
function fixture(maintenanceCodes) {
  const events = [], binding = 'a'.repeat(64), processRef = new EventEmitter();
  const maintenance = [], applications = [], upgrades = [];
  const codes = [...maintenanceCodes];
  const journal = { read: jest.fn(async () => ({ version: 1, binding, completed: 5, pending: null })),
    selection: { read: jest.fn(async () => null), write: jest.fn(async value => { events.push(value.phase); }) } };
  const database = { adopt: jest.fn(async () => { events.push('adopt'); }), check: jest.fn(async () => {}), processState: jest.fn(() => 'running'),
    stop: jest.fn(async () => { events.push('db_stop'); }) };
  const options = { journal, binding, database, processRef,
    verify: jest.fn(async () => { events.push('verify'); }),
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
  };
  return { events, processRef, journal, database, maintenance, applications, upgrades, options,
    run: () => runSelectedEmbeddedStartup(options) };
}

describe('selected supervision of a held schema update', () => {
  test('held maintenance starts the upgrade child inside the selection lease, never the application, and drains on stop', async () => {
    const f = fixture([SCHEMA_MAINTENANCE_HELD_EXIT]);
    const run = f.run();
    await tick();
    expect(f.events.slice(0, 4)).toEqual(['verifying', 'verify', 'selected', 'adopt']);
    expect(f.options.startUpgradeApplication).toHaveBeenCalledWith({ onFatal: expect.any(Function), rerunAvailable: true });
    expect(f.options.startApplication).not.toHaveBeenCalled();
    expect(f.events).toEqual(expect.arrayContaining(['maintenance_held', 'upgrade_maintenance']));
    expect(f.events).not.toContain('maintenance_completed');
    f.processRef.emit('SIGTERM');
    expect(await run).toBe(0);
    expect(f.events.indexOf('upgrade:SIGTERM')).toBeLessThan(f.events.indexOf('db_stop'));
    expect(f.processRef.eventNames()).toEqual([]);
  });

  test('a ready exit re-runs selected maintenance once, then starts the application normally', async () => {
    const f = fixture([SCHEMA_MAINTENANCE_HELD_EXIT, 0]);
    const run = f.run();
    await tick();
    f.upgrades[0].exit.resolve({ code: UPGRADE_READY_EXIT, signal: null });
    await tick();
    expect(f.options.startMaintenance).toHaveBeenCalledTimes(2);
    expect(f.options.startApplication).toHaveBeenCalledTimes(1);
    expect(f.events.filter(event => ['maintenance_started', 'maintenance_held', 'upgrade_maintenance', 'upgrade_ready',
      'maintenance_completed', 'supervising'].includes(event))).toEqual(['maintenance_started', 'maintenance_held',
      'upgrade_maintenance', 'upgrade_ready', 'maintenance_started', 'maintenance_completed', 'supervising']);
    // The re-run stays inside the same selection and adoption.
    expect(f.journal.read).toHaveBeenCalledTimes(1);
    expect(f.database.adopt).toHaveBeenCalledTimes(1);
    f.processRef.emit('SIGTERM');
    expect(await run).toBe(0);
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

  test('a held exit stays a failure where no upgrade child is composed', async () => {
    const f = fixture([SCHEMA_MAINTENANCE_HELD_EXIT]);
    f.options.startUpgradeApplication = null;
    expect(await f.run()).toBe(1);
    expect(f.options.startApplication).not.toHaveBeenCalled();
    expect(f.events).toContain('startup_failed');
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
    { startUpgradeApplication: () => {}, maintenanceOnly: true, startApplication: null },
    { startUpgradeApplication: () => {}, restoreHttp: true, startMaintenance: null },
  ])('invalid upgrade composition %# is rejected before selection effects', async change => {
    const f = fixture([]);
    await expect(runSelectedEmbeddedStartup({ ...f.options, ...change })).rejects.toThrow('composition_invalid');
    expect(f.journal.read).not.toHaveBeenCalled();
    expect(f.database.adopt).not.toHaveBeenCalled();
    expect(f.processRef.eventNames()).toEqual([]);
  });
});

describe('selected composition and launch', () => {
  test.each(['normal', 'restore'])('deployment lifecycle in %s mode composes the upgrade child only for normal startup', async mode => {
    const run = jest.fn(async () => 0), startNormal = jest.fn(), startRestore = jest.fn();
    await runSelectedDeploymentLifecycle({ run, startNormal, startRestore,
      environment: { NODE_OPTIONS: '--max-old-space-size=1536', CLASSIFARR_RUNTIME_MODE: mode, PUID: '1000', PGID: '1000', UMASK: '022' },
      journal: {}, binding: 'a'.repeat(64), verify: jest.fn(), verifyVectorStaging: jest.fn(),
      context: { platform: 'linux', uid: 0, umask: 0o022 }, accounts: async () => accounts, createDatabase: jest.fn(() => ({})) });
    const options = run.mock.calls[0][0];
    if (mode === 'restore') { expect(options.startUpgradeApplication).toBeNull(); return; }
    options.startApplication({ onFatal: () => {} });
    options.startUpgradeApplication({ onFatal: () => {}, rerunAvailable: true });
    options.startUpgradeApplication({ onFatal: () => {}, rerunAvailable: false });
    const [normal, rerun, final] = startNormal.mock.calls.map(call => call[0]);
    expect(normal).toEqual({ identity: expect.objectContaining(identities.application), configuration: expect.any(Object) });
    expect(rerun).toEqual({ ...normal, upgradeMaintenance: 'rerun' });
    expect(final).toEqual({ ...normal, upgradeMaintenance: 'final' });
    expect(startRestore).not.toHaveBeenCalled();
  });

  test('runtime composition adds the upgrade child for normal mode only', () => {
    const startApplication = jest.fn(), startMaintenance = jest.fn();
    const normal = selectedRuntimeComposition({ mode: 'normal', identities, startApplication, startMaintenance });
    normal.startUpgradeApplication({ rerunAvailable: true });
    normal.startUpgradeApplication({ rerunAvailable: false });
    const configuration = selectedApplicationConfiguration();
    expect(startApplication.mock.calls).toEqual([
      [{ identity: identities.application, configuration, upgradeMaintenance: 'rerun' }],
      [{ identity: identities.application, configuration, upgradeMaintenance: 'final' }]]);
    const restore = selectedRuntimeComposition({ mode: 'restore', identities, request: Buffer.from('{}'), startApplication, startMaintenance });
    expect(restore.startUpgradeApplication).toBeNull();
  });

  test.each([['rerun', 'supervised-held-v1'], ['final', 'supervised-held-final-v1']])('upgrade launch %s adds only the held hint to the exact application environment', (upgradeMaintenance, value) => {
    const spawnFn = jest.fn(() => new EventEmitter());
    startSelectedApplication({ identity: identities.application, upgradeMaintenance, spawnFn, uid: 0, platform: 'linux' });
    const [executable, args, options] = spawnFn.mock.calls[0];
    expect(executable).toBe('/sbin/su-exec');
    expect(args).toEqual(['1000:1000', '/usr/local/bin/node', '/app/src/scripts/runSelectedApplication.mjs', '--run']);
    expect(options.stdio).toEqual(['ignore', 'inherit', 'inherit']);
    expect(options.env).toEqual({ ...selectedApplicationEnvironment(), CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF: value });
  });

  test.each(['yes', 'supervised', true, ''])('rejects upgrade launch %j before spawn', upgradeMaintenance => {
    const spawnFn = jest.fn();
    expect(() => startSelectedApplication({ identity: identities.application, upgradeMaintenance, spawnFn, uid: 0, platform: 'linux' }))
      .toThrow('upgrade_invalid');
    expect(spawnFn).not.toHaveBeenCalled();
  });
});

describe('selected application boundary with the held hint', () => {
  const context = { platform: 'linux', cwd: '/app', uid: 1000, gid: 1000, args: ['--run'] };
  const worker = environment => {
    const start = jest.fn(async () => 'upgrade');
    return { start, options: { environment, context, accounts: async () => accounts, assertNoEnvFile: jest.fn(),
      inspectConfiguration: jest.fn(async () => 'ab'.repeat(32)), onAdmissionLost: jest.fn(),
      loadDatabase: jest.fn(async () => ({ pool: 'database' })), loadApplication: jest.fn(async () => ({ startApplication: start })) } };
  };

  test.each(['rerun', 'final'])('admits the %s hint and hands the environment to the real startup contract', async upgradeMaintenance => {
    const w = worker(selectedApplicationEnvironment({}, { upgradeMaintenance }));
    expect(await runSelectedApplication(w.options)).toBe('upgrade');
    expect(w.start).toHaveBeenCalledWith({ database: { pool: 'database' }, environment: w.options.environment,
      onAdmissionLost: w.options.onAdmissionLost });
  });

  test.each(['supervised-v1', 'supervised-held-v2', '', 'true'])('refuses hint %j before imports', async value => {
    const w = worker({ ...selectedApplicationEnvironment(), CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF: value });
    await expect(runSelectedApplication(w.options)).rejects.toThrow('boundary_invalid');
    expect(w.options.loadDatabase).not.toHaveBeenCalled();
  });

  test('a held hint does not admit any other extra key', () => {
    const environment = { ...selectedApplicationEnvironment({}, { upgradeMaintenance: 'rerun' }), EXTRA: 'x' };
    expect(() => assertSelectedApplicationBoundary(environment, context, accounts)).toThrow('boundary_invalid');
  });

  test.each([['rerun', 'supervisor'], ['final', 'restart']])('the launched %s environment starts upgrade maintenance through startApplication', async (upgradeMaintenance, rerun) => {
    const upgradeAdmission = { assertHealthy: jest.fn(), release: jest.fn() };
    const startUpgradeServer = jest.fn(async () => 'upgrade');
    const options = { database: {}, environment: selectedApplicationEnvironment({}, { upgradeMaintenance }),
      processRef: new EventEmitter(), onAdmissionLost: jest.fn(),
      acquireAdmission: jest.fn(), verifySchema: jest.fn(), runInProcessMigrations: jest.fn(), loadNormal: jest.fn(),
      acquireUpgradeAdmission: jest.fn(async () => upgradeAdmission), loadUpgrade: jest.fn(async () => ({ startUpgradeServer })) };
    await expect(startApplication(options)).resolves.toBe('upgrade');
    expect(startUpgradeServer).toHaveBeenCalledWith({ database: options.database, held: null, rerun, schemaEnvironment: {} });
    // External readiness, shared admission and the normal runtime never run beside upgrade maintenance.
    for (const fn of ['acquireAdmission', 'verifySchema', 'runInProcessMigrations', 'loadNormal']) expect(options[fn]).not.toHaveBeenCalled();
  });

  test('without the hint, the selected application keeps external readiness', async () => {
    const admission = { assertHealthy: jest.fn(), release: jest.fn() };
    const options = { database: {}, environment: selectedApplicationEnvironment(), processRef: new EventEmitter(), onAdmissionLost: jest.fn(),
      acquireAdmission: jest.fn(async () => admission), verifySchema: jest.fn(async () => { throw new Error('schema_maintenance_required'); }),
      acquireUpgradeAdmission: jest.fn(), loadUpgrade: jest.fn() };
    await expect(startApplication(options)).rejects.toThrow('schema_maintenance_required');
    expect(options.acquireUpgradeAdmission).not.toHaveBeenCalled();
  });
});

describe('selected maintenance held exit', () => {
  const context = { platform: 'linux', cwd: '/app', uid: 70, gid: 70, args: ['--schema'] };
  const launcher = () => {
    const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: jest.fn() });
    return { proc, spawnFn: jest.fn(() => proc), report: jest.fn() };
  };
  const finish = (proc, code, signal = null) => { proc.emit('exit', code, signal); proc.emit('close', code, signal); };
  const heldCommand = () => {
    const output = jest.fn(), database = { pool: { end: jest.fn() } };
    return { output, database, command: options => runSchemaMaintenanceCommand({ ...options, output,
      loadDatabase: async () => database, loadMaintenance: async () => ({ runDatabaseSchemaMaintenance: async () => held }) }) };
  };

  test('the selected worker exits with the held code from the schema command and closes the pool', async () => {
    const c = heldCommand();
    expect(await runSelectedMaintenance({ environment: selectedMaintenanceEnvironment(), context, accounts: async () => accounts,
      assertNoEnvFile: jest.fn(), loadSchema: async () => ({ runSchemaMaintenanceCommand: c.command }) })).toBe(SCHEMA_MAINTENANCE_HELD_EXIT);
    expect(c.database.pool.end).toHaveBeenCalledTimes(1);
  });

  test.each([{ status: 'held' }, { status: 'held', heldBefore: 'x.sql', reasons: ['private text'] }])('a malformed hold %j stays busy, never held', async result => {
    const code = await runSchemaMaintenanceCommand({ args: ['--apply'], output: jest.fn(),
      loadDatabase: async () => ({ pool: { end: jest.fn() } }), loadMaintenance: async () => ({ runDatabaseSchemaMaintenance: async () => result }) });
    expect(code).toBe(75);
  });

  test('the launcher passes the held code through unchanged without a failure report', async () => {
    const f = launcher(), job = startSelectedMaintenance({ ...f, operation: 'schema', identity: identities.database, uid: 0, platform: 'linux' });
    finish(f.proc, SCHEMA_MAINTENANCE_HELD_EXIT);
    expect(await job.done).toEqual({ code: SCHEMA_MAINTENANCE_HELD_EXIT, signal: null });
    expect(f.report).not.toHaveBeenCalled();
  });

  test('output overflow on a held exit is a failure, never a hold', async () => {
    const f = launcher(), job = startSelectedMaintenance({ ...f, operation: 'schema', identity: identities.database, uid: 0, platform: 'linux' });
    f.proc.stdout.emit('data', Buffer.alloc(65537));
    finish(f.proc, SCHEMA_MAINTENANCE_HELD_EXIT);
    expect(await job.done).toEqual({ code: 1, signal: null });
  });

  test('a held worker crosses the selected launcher and the selected startup starts upgrade maintenance', async () => {
    const c = heldCommand();
    const code = await runSelectedMaintenance({ environment: selectedMaintenanceEnvironment(), context, accounts: async () => accounts,
      assertNoEnvFile: jest.fn(), loadSchema: async () => ({ runSchemaMaintenanceCommand: c.command }) });
    const l = launcher();
    const f = fixture([]);
    f.options.startMaintenance = () => startSelectedMaintenance({ ...l, operation: 'schema', identity: identities.database, uid: 0, platform: 'linux' });
    const run = f.run();
    await tick();
    finish(l.proc, code);
    await tick();
    expect(f.options.startUpgradeApplication).toHaveBeenCalledTimes(1);
    expect(f.options.startApplication).not.toHaveBeenCalled();
    f.processRef.emit('SIGTERM');
    expect(await run).toBe(0);
    expect(f.database.stop).toHaveBeenCalledTimes(1);
  });
});
