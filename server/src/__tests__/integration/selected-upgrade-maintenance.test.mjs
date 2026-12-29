/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, beforeAll, afterAll, beforeEach, test, expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import { getPool } from './setup.mjs';
import { readRuntime } from './runtime.mjs';
import { ReconnectingPool } from './helpers/reconnectingPool.mjs';
import { trackDatabaseSessions } from './helpers/databaseSessionExit.mjs';
import { createMigrationRunner } from '../../config/migrations.mjs';
import { runDatabaseSchemaMaintenance } from '../../services/databaseSchemaMaintenance.mjs';
import { assessUpgradeHold } from '../../services/upgradeHoldAssessment.mjs';
import { describeServerVersion } from '../../services/databaseServerVersion.mjs';
import { startUpgradeServer } from '../../bootstrap/upgradeRuntime.mjs';
import { startUpgradeCoordinator } from '../../services/upgradeCoordinator.mjs';
import { startApplication } from '../../bootstrap/startApplication.mjs';
import { runSelectedDeploymentLifecycle } from '../../bootstrap/selectedDeploymentLifecycle.mjs';
import { startSelectedApplication } from '../../bootstrap/embeddedSelectedApplication.mjs';
import { startSelectedMaintenance } from '../../bootstrap/embeddedSelectedMaintenance.mjs';
import { runSelectedApplication } from '../../scripts/runSelectedApplication.mjs';
import { runSelectedMaintenance } from '../../scripts/runSelectedMaintenance.mjs';
import { runSchemaMaintenanceCommand } from '../../scripts/runDatabaseSchemaMaintenance.mjs';

const LICENCE = '-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0';
const LEGACY = '20261122_195959_selected_upgrade_legacy.sql';
const FIRST = '20990101_000030_selected_upgrade_program.sql';
const files = {
  [LEGACY]: `${LICENCE}\nCREATE TABLE selected_upgrade_legacy (id integer);`,
  [FIRST]: `${LICENCE}\n-- classifarr-migration: class=additive\nCREATE TABLE selected_upgrade_program (id integer);\n`,
};
const accounts = { users: [{ name: 'postgres', uid: 70, gid: 70 }, { name: 'classifarr', uid: 1000, gid: 1000 }] };
const below = async () => describeServerVersion(170004);
const supported = async () => describeServerVersion(180004);

function identifier(value) {
  if (!/^cf_schema_[a-f0-9]{32}$/.test(value)) throw new Error('unowned_fixture_identifier');
  return `"${value}"`;
}

function fixtureFileSystem(entries) {
  return {
    existsSync: () => true,
    readdirSync: () => Object.keys(entries),
    readFileSync: file => {
      const name = String(file).split(/[\\/]/).at(-1);
      if (!Object.hasOwn(entries, name)) throw new Error('fixture_migration_missing');
      return entries[name];
    },
  };
}

async function waitFor(check, label, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(25);
  }
  throw new Error(`${label}_timeout`);
}

/**
 * The real selected lifecycle, launchers, worker entries, schema command, startApplication,
 * upgrade server and coordinator on a disposable database. Only su-exec, the child Node
 * processes and the embedded PostgreSQL are simulated: each "child" runs its real entry in
 * this process with its own database sessions, which end when it exits, as a process exit
 * would end them. The held runner is injected through the fixture migration files and the
 * reported server version.
 */
function selectedHost(pool, { maintenanceVersion, assessVersion }) {
  const events = [], upgradeStarts = [], ledgerAtNormalStart = [];
  const hostProcess = new EventEmitter();
  let upgradeServer = null, normalStarted;
  const normal = new Promise(resolve => { normalStarted = resolve; });
  const ledger = async () => (await pool.query('SELECT filename FROM schema_migrations ORDER BY filename')).rows.map(row => row.filename);
  const identity = target => target.split(':').map(Number);

  const spawnMaintenance = (_executable, args, options) => {
    const [target, , , flag] = args;
    const [uid, gid] = identity(target);
    const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => {} });
    const sessions = trackDatabaseSessions(pool);
    const runnerFactory = runnerOptions => createMigrationRunner({ ...runnerOptions, fileSystem: fixtureFileSystem(files),
      readServerVersion: () => maintenanceVersion() });
    runSelectedMaintenance({ environment: { ...options.env }, context: { platform: 'linux', cwd: options.cwd, uid, gid, args: [flag] },
      accounts: async () => accounts, assertNoEnvFile: async () => {},
      loadSchema: async () => ({ runSchemaMaintenanceCommand: commandOptions => runSchemaMaintenanceCommand({ ...commandOptions,
        output: () => {},
        loadDatabase: async () => ({ pool: { ...sessions.database.pool, end: () => sessions.cleanup() } }),
        loadMaintenance: async () => ({ runDatabaseSchemaMaintenance: maintenanceOptions => runDatabaseSchemaMaintenance({
          ...maintenanceOptions, environment: {}, runnerFactory }) }) }) }),
    }).then(code => {
      proc.stdout.end(); proc.stderr.end();
      proc.emit('exit', code, null); proc.emit('close', code, null);
    });
    return proc;
  };

  const spawnApplication = (_executable, args, options) => {
    const [target, , , flag] = args;
    const [uid, gid] = identity(target);
    const proc = new EventEmitter();
    const childProcess = new EventEmitter();
    const sessions = trackDatabaseSessions(pool);
    let exited = false;
    childProcess.exit = code => {
      if (exited) return;
      exited = true;
      childProcess.emit('exit', code);
      // A session that outlived its child would defer the next maintenance run, which the tests would see.
      sessions.cleanup().catch(() => {}).then(() => proc.emit('exit', code, null)); // swallow-error: exit is still reported
    };
    // A child with no handler for the signal ends, as Node does by default.
    proc.kill = signal => { if (!childProcess.emit(signal)) childProcess.exit(0); };
    const assess = assessOptions => assessUpgradeHold({ ...assessOptions,
      runnerFactory: runnerOptions => createMigrationRunner({ ...runnerOptions, fileSystem: fixtureFileSystem(files) }),
      readServerVersion: () => assessVersion() });
    const authRouter = express.Router().get('/me', (_req, res) => res.json({ ok: true }));
    runSelectedApplication({ environment: { ...options.env }, context: { platform: 'linux', cwd: options.cwd, uid, gid, args: [flag] },
      accounts: async () => accounts, assertNoEnvFile: async () => {}, inspectConfiguration: async () => 'ab'.repeat(32),
      loadDatabase: async () => ({ query: (text, params) => pool.query(text, params), pool: sessions.database.pool }),
      onAdmissionLost: () => childProcess.exit(1),
      loadApplication: async () => ({ startApplication: startOptions => startApplication({ ...startOptions, processRef: childProcess,
        loadUpgrade: async () => ({ startUpgradeServer: async upgradeOptions => {
          upgradeStarts.push(upgradeOptions.rerun);
          upgradeServer = await startUpgradeServer({ ...upgradeOptions, port: 0, processRef: childProcess, authRouter, assess,
            refreshSettings: async () => {},
            startCoordinator: context => startUpgradeCoordinator({ ...context, intervalMs: 100 }) });
          return upgradeServer;
        } }),
        // External readiness requires the restricted runtime role, which this fixture does not provision.
        verifySchema: async () => { ledgerAtNormalStart.push(...await ledger()); },
        loadNormal: async () => ({ registerServerProcessHandlers: () => {},
          startServer: async () => { normalStarted(); return new EventEmitter(); } }) }) }),
    }).catch(() => childProcess.exit(1));
    return proc;
  };

  const run = () => runSelectedDeploymentLifecycle({
    environment: { NODE_OPTIONS: '--max-old-space-size=1536', CLASSIFARR_RUNTIME_MODE: 'normal', PUID: '1000', PGID: '1000',
      UMASK: '022', PGVECTOR_RUNTIME_STAGING: 'disabled', LOG_LEVEL: 'error', FILE_LOGGING_ENABLED: 'false' },
    journal: { read: async () => ({ version: 1, binding: 'a'.repeat(64), completed: 5, pending: null }),
      selection: { read: async () => null, write: async () => {} } },
    binding: 'a'.repeat(64), processRef: hostProcess, context: { platform: 'linux', uid: 0, umask: 0o022 },
    accounts: async () => accounts, verify: async () => {}, verifyVectorStaging: async () => {},
    report: (status, reason) => { events.push(reason ? `${status}:${reason}` : status); },
    createDatabase: () => ({ adopt: async () => {}, check: async () => {}, processState: () => 'running', stop: async () => { events.push('database_stopped'); } }),
    startNormal: options => startSelectedApplication({ ...options, spawnFn: spawnApplication, uid: 0, platform: 'linux' }),
    startMaintenance: options => startSelectedMaintenance({ ...options, spawnFn: spawnMaintenance, uid: 0, platform: 'linux' }),
  });
  return { run, events, hostProcess, upgradeStarts, ledgerAtNormalStart, normal, ledger,
    upgradeServer: () => upgradeServer };
}

describe('selected deployment upgrade maintenance on a disposable template0 database', () => {
  let name, pool;
  const lifecycle = events => events.filter(event => ['maintenance_started', 'maintenance_held', 'upgrade_maintenance',
    'upgrade_ready', 'maintenance_completed', 'supervising'].includes(event));

  beforeAll(async () => {
    const runtime = readRuntime();
    name = `cf_schema_${randomUUID().replaceAll('-', '')}`;
    await getPool().query(`CREATE DATABASE ${identifier(name)} TEMPLATE template0`);
    pool = new ReconnectingPool({ host: runtime.host, port: runtime.port, database: name,
      user: runtime.user, password: runtime.password, max: 8 });
    pool.on('error', () => {});
  });
  afterAll(async () => {
    await pool?.end();
    // Only the generated, validated fixture database created above is removed.
    if (name) await getPool().query(`DROP DATABASE IF EXISTS ${identifier(name)} WITH (FORCE)`);
  });
  beforeEach(async () => {
    await pool.query('DROP SCHEMA public CASCADE');
    await pool.query('CREATE SCHEMA public');
    await pool.query(`CREATE TABLE schema_migrations (id SERIAL PRIMARY KEY,
      filename VARCHAR(255) UNIQUE NOT NULL, applied_at TIMESTAMP DEFAULT NOW())`);
  });

  test('held maintenance starts upgrade maintenance, the cleared hold re-runs maintenance once, and the application starts normally', async () => {
    let version = below;
    const host = selectedHost(pool, { maintenanceVersion: () => version(), assessVersion: () => version() });
    const running = host.run();
    running.catch(() => {}); // swallow-error: observed by the awaited join below
    try {
      await waitFor(() => host.upgradeServer()?.listening, 'upgrade_server');
      const base = `http://127.0.0.1:${host.upgradeServer().address().port}`;
      const health = await fetch(`${base}/health`);
      expect({ status: health.status, body: await health.json() })
        .toEqual({ status: 200, body: { status: 'maintenance', operatingMode: 'upgrade', workersActive: false } });
      expect(await (await fetch(`${base}/api/setup/status`)).json())
        .toEqual({ setupRequired: false, operatingMode: 'upgrade', upgradeReasons: ['postgres_version_unsupported'] });
      expect((await fetch(`${base}/api/settings`)).status).toBe(503);
      // Nothing from the held file on was applied.
      expect(await host.ledger()).toEqual([LEGACY]);
      expect(host.upgradeStarts).toEqual(['supervisor']);
      // The server is upgraded underneath the running deployment.
      version = supported;
      await host.normal;
      expect(host.ledgerAtNormalStart).toEqual([LEGACY, FIRST]);
      expect(lifecycle(host.events)).toEqual(['maintenance_started', 'maintenance_held', 'upgrade_maintenance',
        'upgrade_ready', 'maintenance_started', 'maintenance_completed', 'supervising']);
      expect(host.upgradeServer().listening).toBe(false);
    } finally {
      host.hostProcess.emit('SIGTERM');
    }
    expect(await running).toBe(0);
    expect(host.events).toContain('database_stopped');
    expect(host.hostProcess.eventNames()).toEqual([]);
  });

  test('a second hold stays in upgrade maintenance without a re-run, and its ready exit ends the deployment', async () => {
    let assessVersion = below;
    const host = selectedHost(pool, { maintenanceVersion: below, assessVersion: () => assessVersion() });
    const running = host.run();
    running.catch(() => {}); // swallow-error: observed by the awaited join below
    try {
      await waitFor(() => host.upgradeServer()?.listening, 'upgrade_server');
      // Upgrade maintenance sees nothing holding the update, but maintenance holds it again.
      assessVersion = supported;
      expect(await running).toBe(1);
    } finally {
      host.hostProcess.emit('SIGTERM');
    }
    expect(host.upgradeStarts).toEqual(['supervisor', 'restart']);
    expect(lifecycle(host.events)).toEqual(['maintenance_started', 'maintenance_held', 'upgrade_maintenance',
      'upgrade_ready', 'maintenance_started', 'maintenance_held', 'upgrade_maintenance']);
    expect(host.events).toContain('stopping:upgrade_rerun_exhausted');
    expect(host.events).not.toContain('supervising');
    expect(host.ledgerAtNormalStart).toEqual([]);
    expect(await host.ledger()).toEqual([LEGACY]);
    expect(host.events).toContain('database_stopped');
  });
});
