/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, beforeAll, afterAll, beforeEach, afterEach, test, expect, jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import express from 'express';
import { getPool } from './setup.mjs';
import { readRuntime } from './runtime.mjs';
import { ReconnectingPool } from './helpers/reconnectingPool.mjs';
import { trackDatabaseSessions } from './helpers/databaseSessionExit.mjs';
import { createMigrationRunner } from '../../config/migrations.mjs';
import { runDatabaseSchemaMaintenance } from '../../services/databaseSchemaMaintenance.mjs';
import { assessUpgradeHold } from '../../services/upgradeHoldAssessment.mjs';
import { describeServerVersion } from '../../services/databaseServerVersion.mjs';
import { acquireNormalRuntimeAdmission, acquireUpgradeMaintenanceAdmission } from '../../bootstrap/runtimeAdmission.mjs';
import { startUpgradeServer } from '../../bootstrap/upgradeRuntime.mjs';
import { startUpgradeCoordinator } from '../../services/upgradeCoordinator.mjs';
import { UPGRADE_READY_EXIT } from '../../config/upgradeMaintenanceContract.mjs';

const LICENCE = '-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0';
const LEGACY = '20261122_195959_upgrade_plumbing_legacy.sql';
const FIRST = '20990101_000020_upgrade_plumbing_program.sql';
const files = {
  [LEGACY]: `${LICENCE}\nCREATE TABLE upgrade_plumbing_legacy (id integer);`,
  [FIRST]: `${LICENCE}\n-- classifarr-migration: class=additive\nCREATE TABLE upgrade_plumbing_program (id integer);\n`,
};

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

describe('upgrade maintenance plumbing on a disposable template0 database', () => {
  let name, pool;
  const tracked = [];
  const reportedBelow = async () => describeServerVersion(170004);
  const reportedSupported = async () => describeServerVersion(180004);
  const heldRunnerFactory = options => createMigrationRunner({ ...options, fileSystem: fixtureFileSystem(files), readServerVersion: reportedBelow });
  const assessBelow = options => assessUpgradeHold({ ...options, runnerFactory: heldRunnerFactory, readServerVersion: reportedBelow });
  const relation = async table => (await pool.query('SELECT to_regclass($1) AS object', [`public.${table}`])).rows[0].object;
  const ledger = async () => (await pool.query('SELECT filename FROM schema_migrations ORDER BY filename')).rows.map(row => row.filename);
  const track = () => {
    const sessions = trackDatabaseSessions(pool);
    tracked.push(sessions);
    return { query: (text, params) => pool.query(text, params), pool: sessions.database.pool, sessions };
  };
  const maintain = () => {
    const { sessions } = track();
    return runDatabaseSchemaMaintenance({ database: sessions.database, environment: {}, runnerFactory: heldRunnerFactory });
  };

  beforeAll(async () => {
    const runtime = readRuntime();
    name = `cf_schema_${randomUUID().replaceAll('-', '')}`;
    await getPool().query(`CREATE DATABASE ${identifier(name)} TEMPLATE template0`);
    pool = new ReconnectingPool({ host: runtime.host, port: runtime.port, database: name,
      user: runtime.user, password: runtime.password, max: 6 });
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
  afterEach(async () => {
    while (tracked.length) await tracked.pop().cleanup();
  });

  test('schema maintenance returns the hold with only the legacy file applied, then completes once supported', async () => {
    await expect(maintain()).resolves.toEqual({ status: 'held', heldBefore: FIRST, reasons: ['postgres_version_unsupported'],
      applied: 1, total: 1, postgres: { versionNum: 170004, major: 17, minimumMajor: 18, supported: false } });
    expect(await ledger()).toEqual([LEGACY]);
    expect(await relation('upgrade_plumbing_legacy')).toBe('upgrade_plumbing_legacy');
    expect(await relation('upgrade_plumbing_program')).toBeNull();
    const { sessions } = track();
    await expect(runDatabaseSchemaMaintenance({ database: sessions.database, environment: {},
      runnerFactory: options => createMigrationRunner({ ...options, fileSystem: fixtureFileSystem(files), readServerVersion: reportedSupported }) }))
      .resolves.toMatchObject({ status: 'complete', applied: 1 });
    expect(await ledger()).toEqual([LEGACY, FIRST]);
  });

  test('a fresh database holds before the snapshot and nothing is created', async () => {
    await pool.query('DROP TABLE schema_migrations');
    await expect(maintain()).resolves.toMatchObject({ status: 'held', heldBefore: 'current.sql', reasons: ['postgres_version_unsupported'] });
    expect(await relation('schema_migrations')).toBeNull();
    expect(await relation('upgrade_plumbing_legacy')).toBeNull();
    await expect(assessBelow({ database: track(), environment: {} }))
      .resolves.toMatchObject({ reasons: ['postgres_version_unsupported'], heldBefore: 'current.sql' });
  });

  test('the hold assessment is read-only and follows the ledger and the reported version', async () => {
    await pool.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [LEGACY]);
    await expect(assessBelow({ database: track(), environment: {} }))
      .resolves.toMatchObject({ reasons: ['postgres_version_unsupported'], heldBefore: FIRST, postgres: { major: 17 } });
    await expect(assessUpgradeHold({ database: track(), environment: {}, runnerFactory: heldRunnerFactory }))
      .resolves.toMatchObject({ reasons: [], heldBefore: FIRST, postgres: { major: 18, supported: true } });
    expect(await ledger()).toEqual([LEGACY]);
  });

  test('the exclusive upgrade admission defers schema maintenance and refuses normal admission until it is released', async () => {
    const onLost = jest.fn();
    const upgrade = await acquireUpgradeMaintenanceAdmission({ database: track(), onLost });
    await expect(maintain()).resolves.toEqual({ status: 'deferred', reason: 'runtime_or_restore_active' });
    await expect(acquireNormalRuntimeAdmission({ database: track(), onLost })).rejects.toThrow('Normal startup is blocked');
    upgrade.release();
    await tracked[0].waitForExit();
    const normal = await acquireNormalRuntimeAdmission({ database: track(), onLost });
    // A shared normal holder in turn keeps upgrade maintenance out.
    await expect(acquireUpgradeMaintenanceAdmission({ database: track(), onLost })).rejects.toThrow('upgrade_maintenance_admission_unavailable');
    normal.release();
    expect(onLost).not.toHaveBeenCalled();
  });

  describe('the upgrade server against the real database', () => {
    let server, processRef, coordinator;
    const fetchJson = async (route, init) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`, init);
      return { status: response.status, body: await response.json() };
    };
    const fetchUncached = async (route, init) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`, init);
      return { status: response.status, body: await response.json(), cacheControl: response.headers.get('cache-control') };
    };
    const start = ({ intervalMs, ...options } = {}) => {
      processRef = Object.assign(new EventEmitter(), { exit: jest.fn() });
      const authRouter = express.Router().get('/me', (_req, res) => res.json({ ok: true }));
      return startUpgradeServer({ database: track(), port: 0, processRef, authRouter, assess: assessBelow,
        refreshSettings: async () => {},
        startCoordinator: context => { coordinator = startUpgradeCoordinator({ ...context, ...(intervalMs ? { intervalMs } : {}) }); return coordinator; },
        ...options });
    };
    afterEach(async () => {
      coordinator?.stop();
      coordinator = null;
      if (server?.listening) await new Promise(resolve => { server.close(resolve); });
      server = null;
    });

    test('serves the status route to sessions only, and a hold that clears while running ends with the ready exit', async () => {
      await pool.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [LEGACY]);
      await pool.query("CREATE TABLE users (id serial PRIMARY KEY, role text NOT NULL)");
      await pool.query("INSERT INTO users (role) VALUES ('admin')");
      let reported = reportedBelow;
      const assess = options => assessUpgradeHold({ ...options, runnerFactory: heldRunnerFactory, readServerVersion: () => reported() });
      server = await start({ assess, intervalMs: 100 });
      expect(await fetchUncached('/api/upgrade/status')).toEqual({ status: 401, body: { error: 'Authentication required' }, cacheControl: 'no-store' });
      expect(await fetchUncached('/api/upgrade/status', { headers: { 'X-API-Key': 'synthetic' } })).toMatchObject({ status: 403, cacheControl: 'no-store' });
      expect(await fetchJson('/api/upgrade/work')).toMatchObject({ status: 503, body: { code: 'UPGRADE_MAINTENANCE_ACTIVE' } });
      expect(coordinator.getStatus()).toMatchObject({ state: 'held', heldBefore: FIRST,
        reasons: [{ id: 'postgres_version_unsupported', postgres: { major: 17 } }] });
      // The external server is upgraded underneath the running process.
      reported = reportedSupported;
      await new Promise(resolve => { processRef.exit.mockImplementation(resolve); });
      expect(processRef.exit).toHaveBeenCalledWith(UPGRADE_READY_EXIT);
      expect(coordinator.getStatus()).toMatchObject({ state: 'ready', reasons: [] });
      expect(await ledger()).toEqual([LEGACY]);
    });

    test('the status route answers like sign-in on a held fresh database', async () => {
      await pool.query('DROP TABLE schema_migrations');
      server = await start();
      expect(await fetchUncached('/api/upgrade/status')).toEqual({ status: 503, cacheControl: 'no-store',
        body: { error: 'Sign-in is unavailable until the database update is applied.', code: 'UPGRADE_SIGN_IN_UNAVAILABLE' } });
    });

    test('serves maintenance health, reason ids, sign-in unavailability and the fence on a held fresh database', async () => {
      await pool.query('DROP TABLE schema_migrations');
      server = await start();
      expect(await fetchJson('/health')).toEqual({ status: 200,
        body: { status: 'maintenance', operatingMode: 'upgrade', workersActive: false } });
      expect(await fetchJson('/api/setup/status')).toEqual({ status: 200,
        body: { setupRequired: false, operatingMode: 'upgrade', upgradeReasons: ['postgres_version_unsupported'] } });
      expect(await fetchJson('/api/auth/me')).toMatchObject({ status: 503, body: { code: 'UPGRADE_SIGN_IN_UNAVAILABLE' } });
      expect(await fetchJson('/api/settings')).toMatchObject({ status: 503, body: { code: 'UPGRADE_MAINTENANCE_ACTIVE' } });
      expect(await relation('schema_migrations')).toBeNull();
      expect(processRef.exit).not.toHaveBeenCalled();
    });

    test('allows the sign-in subset once an administrator exists', async () => {
      await pool.query("CREATE TABLE users (id serial PRIMARY KEY, role text NOT NULL)");
      await pool.query("INSERT INTO users (role) VALUES ('admin')");
      server = await start();
      expect(await fetchJson('/api/auth/me')).toEqual({ status: 200, body: { ok: true } });
    });

    test('ends with the ready exit and serves nothing when the database no longer holds the update', async () => {
      await pool.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [LEGACY]);
      server = await start({ assess: options => assessUpgradeHold({ ...options, runnerFactory: heldRunnerFactory, readServerVersion: reportedSupported }) });
      expect(server).toBeNull();
      expect(processRef.exit).toHaveBeenCalledWith(UPGRADE_READY_EXIT);
    });
  });
});
