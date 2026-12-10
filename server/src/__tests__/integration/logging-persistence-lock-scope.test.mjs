/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Behavioural contract for error_log persistence issued from closed or failed
// database lock scopes. Uses the real database wrapper (session advisory lock and
// lock scope) against the disposable fixture database: the suite facade's
// withSessionAdvisoryLock has no lock scope and would hide the defect.
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { jest } from '@jest/globals';
import { createIntegrationDatabaseModuleMock, getPool } from './setup.mjs';
import { createConsoleSpy } from '../setup/consoleHelpers.mjs';

// Load the real wrapper once, then restore the suite substitute for every
// other database import in this file.
jest.unstable_unmockModule('../../config/database.mjs');
const { createDatabaseModule } = await import('../../config/database.mjs');
jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { LoggerShim, setDb } = await import('../../utils/logging/loggerShim.mjs');
const { resetDedupeState } = await import('../../utils/logging/dedupe.mjs');

const LOCK = 7_340_001;
const NESTED_LOCK = 7_340_002;
const FALLBACK = 'Classifarr log persistence unavailable; check logging and database health.';
let db, logger, moduleName, output;
const ids = [];

function createRealDatabase(overrides = {}) {
  const config = getPool().options;
  return createDatabaseModule({
    loggerFactory: () => ({ info() {}, debug() {}, warn() {}, error() {} }),
    environment: {
      POSTGRES_HOST: config.host,
      POSTGRES_PORT: String(config.port),
      POSTGRES_DB: config.database,
      POSTGRES_USER: config.user,
      POSTGRES_PASSWORD: config.password,
      POSTGRES_POOL_MAX: '6',
      POSTGRES_CONN_TIMEOUT_MS: '2000',
      POSTGRES_SLOW_QUERY_THRESHOLD_MS: '600000',
      ...overrides,
    },
  });
}

/** A local TCP relay to the fixture database that can be closed to simulate an outage. */
function createClosableRelay({ host, port }) {
  const sockets = new Set();
  const server = net.createServer(inbound => {
    const outbound = net.connect(port, host);
    for (const socket of [inbound, outbound]) {
      sockets.add(socket);
      socket.on('error', () => {}); // swallow-error: relay sockets are destroyed deliberately by close().
      socket.on('close', () => sockets.delete(socket));
    }
    inbound.pipe(outbound).pipe(inbound);
  });
  return {
    listen: () => new Promise(resolve => { server.listen(0, '127.0.0.1', () => resolve(server.address().port)); }),
    close: () => new Promise(resolve => {
      server.close(() => resolve());
      for (const socket of sockets) socket.destroy();
    }),
  };
}

async function heldLock(key) {
  const { rows } = await getPool().query(`SELECT 1 FROM pg_locks
    WHERE locktype = 'advisory' AND classid = 0 AND objsubid = 1 AND objid::bigint = $1
      AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`, [key]);
  return rows.length > 0;
}

async function waitFor(predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() > deadline) return false;
    await sleep(25);
  }
  return true;
}

const errorRow = async id => (await getPool().query(
  'SELECT level, module, message, metadata FROM error_log WHERE error_id = $1', [id])).rows[0];
const fixtureMarkers = async () => (await getPool().query(
  'SELECT marker FROM logger_lock_scope_fixture ORDER BY id')).rows.map(row => row.marker);
const track = id => { if (id) ids.push(id); return id; };

beforeAll(async () => {
  await getPool().query('CREATE TABLE logger_lock_scope_fixture (id serial PRIMARY KEY, marker text NOT NULL)');
});

beforeEach(async () => {
  await getPool().query('TRUNCATE logger_lock_scope_fixture');
  output = createConsoleSpy('error', { suppress: true });
  output.spy.mockClear();
  moduleName = `LoggerLockScope-${randomUUID().slice(0, 8)}`;
  logger = new LoggerShim({ bindings: () => ({ module: moduleName }), error: jest.fn(), warn: jest.fn() });
  db = createRealDatabase();
  setDb(db);
});

afterEach(async () => {
  setDb(null);
  resetDedupeState();
  output.restore();
  await db.pool.end();
  if (ids.length) await getPool().query('DELETE FROM error_log WHERE error_id = ANY($1::uuid[])', [ids.splice(0)]);
});

test('a row logged after the lock callback returned persists, while detached lock work is refused', async () => {
  const gate = Promise.withResolvers();
  let detached;
  await expect(db.withSessionAdvisoryLock(LOCK, async () => {
    detached = gate.promise.then(async () => ({
      work: await db.query("INSERT INTO logger_lock_scope_fixture(marker) VALUES ('detached')")
        .then(() => 'allowed', error => error.message),
      id: track(await logger.error('Synthetic closed scope failure', { password: 'PRIVATE password', safe: 'kept' })),
    }));
  })).resolves.toBe(true);
  gate.resolve();

  const { work, id } = await detached;
  expect(work).toBe('database_lock_scope_closed');
  expect(id).toEqual(expect.any(String));
  expect(await errorRow(id)).toEqual({
    level: 'ERROR', module: moduleName, message: 'Synthetic closed scope failure',
    metadata: { password: '[REDACTED]', safe: 'kept' },
  });
  expect(await fixtureMarkers()).toEqual([]);
  expect(await heldLock(LOCK)).toBe(false);
  expect(db.pool.idleCount).toBe(db.pool.totalCount);
  expect(output.spy).not.toHaveBeenCalled();
});

test('after the lock backend is terminated, lock work is refused and the catch block row persists', async () => {
  const insert = marker => `INSERT INTO logger_lock_scope_fixture(marker) VALUES ('${marker}')`;
  const seen = {};
  const outcome = await db.withSessionAdvisoryLock(LOCK, async ({ signal, query }) => {
    const { pid } = (await query('SELECT pg_backend_pid() AS pid')).rows[0];
    const aborted = new Promise(resolve => { signal.addEventListener('abort', resolve, { once: true }); });
    // getPool is the per-suite disposable database, never the application's pool.
    await getPool().query('SELECT pg_terminate_backend($1)', [pid]);
    await aborted;
    seen.refusals = [
      await db.query(insert('query')).then(() => 'allowed', error => error),
      await db.withTransaction(client => client.query(insert('transaction'))).then(() => 'allowed', error => error),
      await db.withSessionAdvisoryLock(NESTED_LOCK, () => db.query(insert('nested'))).then(() => 'allowed', error => error),
    ];
    try {
      await db.query(insert('work'));
    } catch (error) {
      seen.cause = error;
      seen.id = track(await logger.error('Synthetic lost lock failure', { error: error.message }));
      throw error;
    }
  }).then(() => 'resolved', error => error);

  expect(seen.cause).toBeInstanceOf(Error);
  expect(outcome).toBe(seen.cause);
  expect(seen.refusals).toEqual([seen.cause, seen.cause, seen.cause]);
  expect(await fixtureMarkers()).toEqual([]);
  expect(seen.id).toEqual(expect.any(String));
  expect(await errorRow(seen.id)).toEqual({
    level: 'ERROR', module: moduleName, message: 'Synthetic lost lock failure',
    metadata: { error: seen.cause.message },
  });
  expect(await waitFor(async () => !(await heldLock(LOCK)), 5000)).toBe(true);
  expect(await heldLock(NESTED_LOCK)).toBe(false);
  // The wrapper's pool recovers once the lost client is discarded.
  expect((await db.query('SELECT 1 AS healthy')).rows[0].healthy).toBe(1);
  expect(output.spy).not.toHaveBeenCalled();
});

test('a row logged inside a transaction that rolls back is kept; the transaction write is not', async () => {
  const boom = new Error('synthetic rollback');
  let id;
  await expect(db.withTransaction(async client => {
    await client.query("INSERT INTO logger_lock_scope_fixture(marker) VALUES ('rolled back')");
    id = track(await logger.error('Synthetic failure inside a transaction', {}));
    throw boom;
  })).rejects.toBe(boom);

  expect(await fixtureMarkers()).toEqual([]);
  expect(await errorRow(id)).toMatchObject({ level: 'ERROR', module: moduleName });
  expect(output.spy).not.toHaveBeenCalled();
});

test('a genuine outage still ends in null and one fixed fallback line, from normal and closed-scope callers', async () => {
  const relay = createClosableRelay({ host: getPool().options.host, port: getPool().options.port });
  const outageDb = createRealDatabase({
    POSTGRES_HOST: '127.0.0.1', POSTGRES_PORT: String(await relay.listen()), POSTGRES_POOL_MAX: '2',
    POSTGRES_CONN_TIMEOUT_MS: '300', POSTGRES_CONNECT_RETRIES: '0', POSTGRES_CONNECT_RETRY_DELAY_MS: '0',
  });
  try {
    setDb(outageDb);
    const gate = Promise.withResolvers();
    let detached;
    await expect(outageDb.withSessionAdvisoryLock(LOCK, async () => {
      detached = gate.promise.then(() => logger.error('Synthetic closed scope outage', {}));
    })).resolves.toBe(true);
    await relay.close();
    gate.resolve();

    const started = Date.now();
    const results = [track(await detached), track(await logger.error('Synthetic normal outage', {}))];
    expect(results).toEqual([null, null]);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(output.spy.mock.calls).toEqual([[FALLBACK]]);
    expect((await getPool().query('SELECT count(*)::int AS count FROM error_log WHERE module = $1', [moduleName]))
      .rows[0].count).toBe(0);
    expect((await getPool().query('SELECT 1 AS healthy')).rows[0].healthy).toBe(1);
  } finally {
    setDb(db);
    await relay.close();
    await outageDb.pool.end();
  }
});
