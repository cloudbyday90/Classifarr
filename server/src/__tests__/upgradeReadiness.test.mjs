/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { errorHandler } from '../middleware/errorHandler.mjs';
import { registerUpgradeReadinessRoutes } from '../routes/systemRouteUpgradeReadiness.mjs';
import { reconcileCheck, runUpgradeReadinessChecks } from '../services/schemaUpgradeReadiness/checks.mjs';
import { UPGRADE_READINESS_BLOCKERS, UPGRADE_READINESS_CHECKS, UPGRADE_READINESS_REASONS,
  UPGRADE_REHEARSAL_REASONS } from '../services/schemaUpgradeReadiness/reasons.mjs';
import { createUpgradeReadinessService, parseRehearsalAction } from '../services/schemaUpgradeReadiness/service.mjs';
import { readSavedChecks, writeSavedChecks } from '../services/schemaUpgradeReadiness/store.mjs';
import { registerUpgradeReadinessSchedule, UPGRADE_BACKUP_REHEARSAL_TASK, UPGRADE_READINESS_CHECK_TASK,
  UPGRADE_READINESS_CRON, UPGRADE_READINESS_INITIAL_DELAY_MS } from '../services/upgradeReadinessScheduler.mjs';
import { createReconcileRegistry } from '../services/uuidReconcile/registry.mjs';
import { READINESS_CHECK_COPY, READINESS_REASON_COPY, REHEARSAL_REASON_COPY }
  from '../../../client/src/utils/upgradeReadinessPresentation.js';

const GIB = 1024 ** 3;
const OPTIONS = Object.freeze({ host: 'postgres', port: 5432, database: 'classifarr', user: 'classifarr', password: 'x' });
const CATALOG = Object.freeze({ server_version_num: 180004, database_bytes: String(2 * GIB), base_tables: 40,
  unreadable_relations: 0, row_secured_tables: 0, unusable_schemas: 0 });

function fixture({ catalog = CATALOG, versionNum = 180004, toolVersion = '18.4', platform = 'linux', availableBytes = 100 * GIB,
  storageFails = false, catalogFails = false, manifests = [], workRows = null } = {}) {
  const client = { query: jest.fn(async text => {
    if (catalogFails && text.startsWith('WITH')) throw new Error('permission denied for relation secret_table');
    if (text.includes("current_setting('server_version_num')::int AS version_num")) return { rows: [{ version_num: versionNum }] };
    if (text.startsWith('WITH')) return { rows: [catalog] };
    return { rows: [] };
  }) };
  const database = {
    pool: { options: OPTIONS },
    withTransaction: jest.fn(async fn => fn(client)),
    query: jest.fn(async text => (text.includes('to_regclass') ? { rows: [{ present: workRows !== null }] } : { rows: workRows ?? [] })),
  };
  const storage = {
    root: '/app/data/schema-upgrade-backups',
    inspect: jest.fn(async () => { if (storageFails) throw new Error('storage_unavailable'); return 'ok'; }),
    availableBytes: jest.fn(async () => availableBytes),
    list: jest.fn(async () => manifests.map(manifest => ({ name: `${manifest.dumpId}.manifest.json`, id: manifest.dumpId, kind: 'manifest' }))),
    readJson: jest.fn(async name => manifests.find(manifest => `${manifest.dumpId}.manifest.json` === name) ?? null),
  };
  const run = jest.fn(async (path, _args, { onChunk }) => {
    await onChunk(Buffer.from(`${path.endsWith('pg_dump') ? 'pg_dump' : 'pg_restore'} (PostgreSQL) ${toolVersion}\n`));
  });
  const check = registry => runUpgradeReadinessChecks({ database, storage, platform, run, canExecute: async () => {},
    registry, now: () => new Date('2026-12-12T10:00:00.000Z') });
  return { database, storage, client, check };
}

const byId = result => Object.fromEntries(result.items.map(entry => [entry.id, entry]));

describe('the scheduled readiness checks', () => {
  test('a ready installation: every check passes, nothing blocks, and nothing to prepare without enrolments', async () => {
    const result = await fixture().check(createReconcileRegistry([]));
    expect(result.checkedAt).toBe('2026-12-12T10:00:00.000Z');
    expect(result.items.map(entry => entry.id)).toEqual(UPGRADE_READINESS_CHECKS.slice(0, 6));
    expect(byId(result)).toMatchObject({
      postgres_version: { state: 'ok', details: { serverVersion: '18.4', minimumMajor: 18 } },
      backup_tools: { state: 'ok', details: { pgDumpVersion: '18.4', serverMajor: 18 } },
      table_access: { state: 'ok' },
      free_space: { state: 'ok', details: { databaseBytes: 2 * GIB, neededBytes: Math.ceil(2 * GIB * 1.2) + GIB } },
      reconcile: { state: 'ok', reasonId: 'nothing_to_prepare' },
      last_backup: { state: 'info', reasonId: 'backup_never_taken' },
    });
    expect(result.items.filter(entry => entry.state === 'blocked')).toEqual([]);
  });

  test.each([
    ['PostgreSQL 17', { versionNum: 170005, catalog: { ...CATALOG, server_version_num: 170005 }, toolVersion: '17.5' },
      'postgres_version', 'postgres_version_unsupported'],
    ['backup tools older than the server', { toolVersion: '17.2' }, 'backup_tools', 'pg_dump_older_than_server'],
    ['a table the role cannot read', { catalog: { ...CATALOG, unreadable_relations: 2 } }, 'table_access', 'role_cannot_read_all_tables'],
    ['row security the role cannot pass', { catalog: { ...CATALOG, row_secured_tables: 1 } }, 'table_access', 'role_cannot_read_all_tables'],
    ['too little free space', { availableBytes: 2 * GIB }, 'free_space', 'space_insufficient'],
  ])('%s blocks', async (_name, options, id, reasonId) => {
    const result = byId(await fixture(options).check(createReconcileRegistry([])));
    expect(result[id]).toMatchObject({ state: 'blocked', reasonId });
    expect(UPGRADE_READINESS_BLOCKERS).toContain(reasonId);
  });

  test('missing backup tools block; a platform without them (development) is a notice', async () => {
    const missing = fixture();
    const result = await runUpgradeReadinessChecks({ database: missing.database, storage: missing.storage, platform: 'linux',
      canExecute: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); }, registry: [] });
    expect(byId(result).backup_tools).toMatchObject({ state: 'blocked', reasonId: 'pg_dump_missing' });
    expect(byId(await fixture({ platform: 'win32' }).check([])).backup_tools).toMatchObject({ state: 'notice', reasonId: 'platform_unsupported' });
  });

  test('an unusable backup directory is a notice; a failed catalog read leaves the dependent checks unknown', async () => {
    expect(byId(await fixture({ storageFails: true }).check([])).free_space).toMatchObject({ state: 'notice', reasonId: 'storage_unavailable' });
    const failed = byId(await fixture({ catalogFails: true }).check([]));
    for (const id of ['postgres_version', 'backup_tools', 'table_access', 'free_space']) {
      expect(failed[id]).toEqual({ id, state: 'unknown', reasonId: 'check_failed', details: {} });
    }
    expect(JSON.stringify(failed)).not.toMatch(/permission denied|secret_table/);
  });

  test('the newest verified manifest is the last backup', async () => {
    const manifest = (dumpId, createdAt) => ({ contract: 'classifarr.pre-contract-dump.v1', dumpId, createdAt, completedAt: createdAt, bytes: 10,
      sha256: 'a'.repeat(64), serverVersionNum: 180004, pgDumpVersion: '18.4', databaseBytes: 100, ledgerCount: 2,
      ledgerDigest: 'b'.repeat(64), heldBefore: '20990101_000200_x.sql', buildRevision: 'unknown', tableDataEntries: 3,
      verification: { list: 'ok', readThrough: 'ok' } });
    const result = await fixture({ manifests: [manifest('pcd-20261201T000000Z-0000000a', '2026-12-01T00:00:00.000Z'),
      manifest('pcd-20261210T000000Z-0000000b', '2026-12-10T00:00:00.000Z')] }).check([]);
    expect(byId(result).last_backup).toMatchObject({ state: 'info', reasonId: null, details: { createdAt: '2026-12-10T00:00:00.000Z' } });
  });

  test('reconcile reports per domain: complete, in progress, or needing attention', () => {
    const registry = createReconcileRegistry([
      { referenceId: 'a.id', domain: 'alpha', mode: 'fill_own_uid', table: 'a', keyColumns: ['id'], uidColumn: 'uid', createdAt: null },
      { referenceId: 'b.id', domain: 'beta', mode: 'fill_own_uid', table: 'b', keyColumns: ['id'], uidColumn: 'uid', createdAt: null },
    ]);
    const row = (domain, status) => ({ domain, status, saved: true, verifiedAt: status === 'complete' ? 'x' : null });
    expect(reconcileCheck([row('alpha', 'complete'), row('beta', 'complete')], registry))
      .toMatchObject({ state: 'ok', reasonId: 'reconcile_complete', details: { domains: 2, prepared: 2, attention: 0 } });
    expect(reconcileCheck([row('alpha', 'complete'), row('beta', 'running')], registry))
      .toMatchObject({ state: 'info', reasonId: 'reconcile_in_progress', details: { prepared: 1 } });
    expect(reconcileCheck([row('alpha', 'paused'), row('beta', 'running')], registry))
      .toMatchObject({ state: 'notice', reasonId: 'reconcile_needs_attention', details: { attention: 1 } });
  });

  test('the saved form keeps only known checks and fields and stays far below the row bound', async () => {
    const result = await fixture({ availableBytes: 1 }).check([]);
    const saved = writeSavedChecks(result);
    expect(Buffer.byteLength(saved)).toBeLessThan(1200);
    expect(readSavedChecks(JSON.parse(saved))).toEqual({ checkedAt: result.checkedAt, items: result.items.map(entry => ({
      ...entry, details: { ...entry.details } })) });
    const tampered = readSavedChecks({ checkedAt: 'soon', items: { postgres_version: { state: 'bad', reasonId: 'DROP TABLE', details: { sql: 'x' } },
      unknown_check: { state: 'ok' } } });
    expect(tampered).toEqual({ checkedAt: null, items: [{ id: 'postgres_version', state: 'unknown', reasonId: null, details: {} }] });
  });
});

describe('the readiness card status, routes and schedule', () => {
  const REHEARSAL_ACTION = Object.freeze({ workKind: 'upgrade_readiness', workKey: 'backup_rehearsal', revision: 0 });

  test('rehearsal actions name the rehearsal and a revision, nothing else', () => {
    expect(parseRehearsalAction(REHEARSAL_ACTION)).toEqual(REHEARSAL_ACTION);
    expect(parseRehearsalAction({ ...REHEARSAL_ACTION, workKey: 'checks' })).toBeNull();
    expect(parseRehearsalAction({ ...REHEARSAL_ACTION, workKind: 'pre_contract_dump' })).toBeNull();
    expect(parseRehearsalAction({ ...REHEARSAL_ACTION, revision: -1 })).toBeNull();
    expect(parseRehearsalAction({ ...REHEARSAL_ACTION, extra: true })).toBeNull();
    expect(parseRehearsalAction([REHEARSAL_ACTION])).toBeNull();
  });

  test('before the first run every check is unknown and the rehearsal has never run', async () => {
    const database = { query: jest.fn(async () => ({ rows: [{ present: false }] })) };
    const rehearsal = { progress: () => null, isActive: () => false, recoverInterrupted: jest.fn(), attachRunner: jest.fn(), stop: jest.fn() };
    const service = createUpgradeReadinessService({ database, storage: { root: '/backups' }, rehearsal });
    const status = await service.readStatus();
    expect(status).toMatchObject({ checkedAt: null, blockers: [], location: '/backups',
      rehearsal: { workKind: 'upgrade_readiness', workKey: 'backup_rehearsal', revision: 0, status: null, canStart: true, canCancel: false } });
    expect(status.items.map(entry => [entry.id, entry.state, entry.reasonId])).toEqual([
      ['postgres_version', 'unknown', null], ['backup_tools', 'unknown', null], ['table_access', 'unknown', null],
      ['free_space', 'unknown', null], ['reconcile', 'unknown', null], ['last_backup', 'unknown', null],
      ['backup_rehearsal', 'info', 'rehearsal_never_run']]);
  });

  test('a rehearsal left running by a stopped process is shown as interrupted and may start again', async () => {
    const row = { work_key: 'backup_rehearsal', status: 'running', reason_id: null, attempts: 0, revision: 4,
      resume_after: { phase: 'verify', bytes: 10 }, started_at: null, updated_at: null, completed_at: null };
    const database = { query: jest.fn(async text => (text.includes('to_regclass') ? { rows: [{ present: true }] } : { rows: [row] })) };
    const rehearsal = { progress: () => null, isActive: () => false };
    const status = await createUpgradeReadinessService({ database, storage: { root: '/b' }, rehearsal }).readStatus();
    expect(status.rehearsal).toMatchObject({ status: 'failed', reasonId: 'rehearsal_interrupted', revision: 4, canStart: true, canCancel: false });
    expect(status.items.at(-1)).toMatchObject({ id: 'backup_rehearsal', state: 'notice' });
  });

  function routeFixture({ user = { id: 1, role: 'admin', type: 'access' }, apiKey = false, outcome = { outcome: 'changed', work: { revision: 1 } } } = {}) {
    const service = { readStatus: jest.fn(async () => ({ blockers: [], items: [] })),
      startRehearsal: jest.fn(async () => outcome), cancelRehearsal: jest.fn(async () => outcome) };
    const pass = (_req, _res, next) => next();
    const router = express.Router();
    router.use((req, _res, next) => { req.user = user; if (apiKey) req.apiKey = { id: 1 }; next(); });
    registerUpgradeReadinessRoutes(router, { service, limiter: pass, actionLimiter: pass });
    const app = express();
    app.use(express.json());
    app.use('/api/system', router);
    app.use(errorHandler);
    return { app, service };
  }

  test('an administrator reads the status, never cached, without query parameters', async () => {
    const s = routeFixture();
    const response = await request(s.app).get('/api/system/upgrade-readiness').expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    await request(s.app).get('/api/system/upgrade-readiness?refresh=1').expect(400);
    expect(s.service.readStatus).toHaveBeenCalledTimes(1);
  });

  test('start and cancel name the revision shown; a stale one answers 409 with the current rehearsal', async () => {
    const s = routeFixture();
    const started = await request(s.app).post('/api/system/upgrade-readiness/rehearsal/start').send(REHEARSAL_ACTION).expect(200);
    expect(started.headers['cache-control']).toBe('no-store');
    expect(started.body).toEqual({ accepted: true, changed: true, work: { revision: 1 } });
    expect(s.service.startRehearsal).toHaveBeenCalledWith(REHEARSAL_ACTION, { userId: 1, username: null });
    await request(s.app).post('/api/system/upgrade-readiness/rehearsal/cancel').send({ ...REHEARSAL_ACTION, revision: 'x' }).expect(400);
    await request(s.app).post('/api/system/upgrade-readiness/rehearsal/cancel?force=1').send(REHEARSAL_ACTION).expect(400);
    const stale = routeFixture({ outcome: { outcome: 'conflict', work: { revision: 3 } } });
    const conflict = await request(stale.app).post('/api/system/upgrade-readiness/rehearsal/cancel').send(REHEARSAL_ACTION).expect(409);
    expect(conflict.body).toMatchObject({ accepted: false, code: 'UPGRADE_REHEARSAL_REVISION_CONFLICT', work: { revision: 3 } });
  });

  test.each([
    [{ role: 'viewer', type: 'access' }, false], [{ id: 1, role: 'admin', type: 'access' }, true],
    [{ role: 'admin', type: 'access', token_use: 'scoped' }, false], [{ role: 'admin', type: 'refresh' }, false],
  ])('refuses %j (API key %s) for the status and both actions', async (user, apiKey) => {
    const s = routeFixture({ user, apiKey });
    await request(s.app).get('/api/system/upgrade-readiness').expect(403);
    await request(s.app).post('/api/system/upgrade-readiness/rehearsal/start').send(REHEARSAL_ACTION).expect(403);
    await request(s.app).post('/api/system/upgrade-readiness/rehearsal/cancel').send(REHEARSAL_ACTION).expect(403);
    expect(s.service.readStatus).not.toHaveBeenCalled();
    expect(s.service.startRehearsal).not.toHaveBeenCalled();
    expect(s.service.cancelRehearsal).not.toHaveBeenCalled();
  });

  test('the checks run every six hours and five minutes after start; the rehearsal runs only through the scheduler runner', async () => {
    const scheduler = { schedule: jest.fn(), scheduleInitial: jest.fn(), runScheduledTask: jest.fn(async (_name, task) => { await task(); return true; }) };
    const service = { runChecks: jest.fn(async () => ({})), attachRunner: jest.fn(), stop: jest.fn() };
    registerUpgradeReadinessSchedule(scheduler, { service });
    expect(scheduler.schedule).toHaveBeenCalledWith(UPGRADE_READINESS_CHECK_TASK, UPGRADE_READINESS_CRON, expect.any(Function), null, { noOverlap: true });
    expect(UPGRADE_READINESS_CRON).toBe('0 */6 * * *');
    expect(scheduler.scheduleInitial).toHaveBeenCalledWith(UPGRADE_READINESS_CHECK_TASK, UPGRADE_READINESS_INITIAL_DELAY_MS, expect.any(Function));
    expect(UPGRADE_READINESS_INITIAL_DELAY_MS).toBe(300_000);
    await scheduler.schedule.mock.calls[0][2]();
    expect(service.runChecks).toHaveBeenCalledTimes(1);
    const task = jest.fn(async () => {});
    await service.attachRunner.mock.calls[0][0](task);
    expect(scheduler.runScheduledTask).toHaveBeenCalledWith(UPGRADE_BACKUP_REHEARSAL_TASK, task);
    // Registering again keeps the same service running; a different one stops the old.
    registerUpgradeReadinessSchedule(scheduler, { service });
    expect(service.stop).not.toHaveBeenCalled();
    registerUpgradeReadinessSchedule(scheduler, { service: { ...service, attachRunner: jest.fn() } });
    expect(service.stop).toHaveBeenCalledTimes(1);
  });
});

describe('fixed copy', () => {
  test('the System page has fixed copy for exactly the checks and every reason, with no command, path or SQL', () => {
    expect(Object.keys(READINESS_CHECK_COPY)).toEqual([...UPGRADE_READINESS_CHECKS]);
    expect(Object.keys(READINESS_REASON_COPY)).toEqual([...UPGRADE_READINESS_REASONS]);
    expect(Object.keys(REHEARSAL_REASON_COPY)).toEqual([...UPGRADE_REHEARSAL_REASONS]);
    const all = [...Object.values(READINESS_CHECK_COPY), ...Object.values(READINESS_REASON_COPY), ...Object.values(REHEARSAL_REASON_COPY)];
    for (const copy of all) expect(copy).not.toMatch(/`|docker|psql|pg_dump|node |npm |\/app|CLASSIFARR_|SELECT |Phase \d|P0-/i);
  });
});
