/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Behavioural contract for enrichment retry wake-ups armed during the scheduled,
// lock-scoped pass. Uses the real database wrapper (session advisory lock and
// lock scope) against the disposable fixture database: the suite facade's
// withSessionAdvisoryLock has no lock scope and would hide the defect.
// scheduleProcessing is deliberately not stubbed.
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { jest } from '@jest/globals';
import { createIntegrationDatabaseModuleMock, getPool } from './setup.mjs';

// Load the real wrapper once, then restore the suite substitute for every
// other database import in this file.
jest.unstable_unmockModule('../../config/database.mjs');
const { createDatabaseModule, DB_ADVISORY_LOCKS } = await import('../../config/database.mjs');
jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { EnrichmentRetryService } = await import('../../services/enrichmentRetryService.mjs');
const { reserveOmdbQuota } = await import('../../services/omdbQuotaStore.mjs');
const { OMDbLimitReachedError } = await import('../../services/omdbQuota.mjs');
const { seedOmdbQuotaFixture } = await import('../helpers/omdbQuotaFixture.mjs');

const LOCK = DB_ADVISORY_LOCKS.ENRICHMENT_RETRY_QUEUE;
const fixtureDb = createIntegrationDatabaseModuleMock();
let serverId, libraryId, db, service, logger, runs;

function createRealDatabase() {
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
    },
  });
}

function createService(deps) {
  const instance = new EnrichmentRetryService({ db, logger, ...deps });
  const counts = { started: 0, finished: 0 };
  const trigger = instance.triggerProcessing.bind(instance);
  instance.triggerProcessing = async () => {
    counts.started += 1;
    try { return await trigger(); } finally { counts.finished += 1; }
  };
  return { instance, counts };
}

/** The scheduler's shape: runner -> withSessionAdvisoryLock(lockKey, handler) -> triggerProcessing. */
const scheduledPass = () => db.withSessionAdvisoryLock(LOCK, () => service.triggerProcessing());

async function waitFor(predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() > deadline) return false;
    await sleep(25);
  }
  return true;
}

async function seedItems(type, count) {
  await fixtureDb.query(`WITH items AS (INSERT INTO media_server_items
    (media_server_id,external_id,library_id,media_type,title,imdb_id)
    SELECT $1,'item-'||n,$2,'movie','Fixture '||n,'tt'||lpad(n::text,7,'0') FROM generate_series(1,$3::integer) n RETURNING id)
    INSERT INTO enrichment_retry_queue(media_item_id,enrichment_type,next_attempt_at)
    SELECT id,$4::text,clock_timestamp() FROM items`, [serverId, libraryId, count, type]);
}

const statusCounts = async () => Object.fromEntries((await fixtureDb.query(
  'SELECT status, COUNT(*)::int AS count FROM enrichment_retry_queue GROUP BY status')).rows
  .map(row => [row.status, row.count]));

async function heldLock() {
  const { rows } = await getPool().query(`SELECT 1 FROM pg_locks
    WHERE locktype = 'advisory' AND classid = 0 AND objsubid = 1 AND objid::bigint = $1
      AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`, [LOCK]);
  return rows.length > 0;
}

beforeEach(async () => {
  await seedOmdbQuotaFixture(fixtureDb);
  await fixtureDb.query('TRUNCATE enrichment_retry_cooldowns');
  serverId = (await fixtureDb.query("INSERT INTO media_server(type,name,url,api_key) VALUES ('jellyfin',$1,'http://fixture.invalid','synthetic') RETURNING id", [randomUUID()])).rows[0].id;
  libraryId = (await fixtureDb.query("INSERT INTO libraries(name,external_id,media_type,media_server_id,is_active) VALUES ('Fixture','fixture','movie',$1,true) RETURNING id", [serverId])).rows[0].id;
  logger = Object.fromEntries(['debug', 'info', 'warn', 'error'].map(level => [level, jest.fn()]));
  db = createRealDatabase();
});

afterEach(async () => {
  service?.cancelScheduledProcessing();
  await waitFor(() => !service?.processingInProgress, 5000);
  service = null;
  await db.pool.end();
  await fixtureDb.query('DELETE FROM media_server_items WHERE library_id=$1', [libraryId]);
  await fixtureDb.query('DELETE FROM libraries WHERE id=$1', [libraryId]);
  await fixtureDb.query('DELETE FROM media_server WHERE id=$1', [serverId]);
});

test('a continuation requested during the scheduled pass completes the backlog after the lock is released', async () => {
  await seedItems('omdb', 51);
  const http = jest.fn(async () => ({ Title: 'Synthetic evidence', Type: 'movie' }));
  const lookup = async (...args) => {
    if ((await reserveOmdbQuota(fixtureDb)).status !== 'reserved') throw new OMDbLimitReachedError('synthetic quota unavailable');
    return http(...args);
  };
  ({ instance: service, counts: runs } = createService({ omdbService: { getByIMDBId: jest.fn(lookup), getByTitle: jest.fn(lookup) } }));

  await expect(scheduledPass()).resolves.toBe(true);
  // One bounded batch inside the lock; the 51st row waits for the wake-up.
  expect(await statusCounts()).toEqual({ completed: 50, pending: 1 });
  expect(service.processingScheduled).toBe(true);
  expect(await heldLock()).toBe(false);

  const drained = await waitFor(async () => (await statusCounts()).completed === 51, 4000);
  await waitFor(() => !service.processingInProgress, 2000);
  expect(logger.error).not.toHaveBeenCalled();
  expect(drained).toBe(true);
  expect(runs.started).toBe(2);
  expect(http).toHaveBeenCalledTimes(51);
  expect(service.processingScheduled).toBe(false);
  expect(await heldLock()).toBe(false);
  expect(db.pool.idleCount).toBe(db.pool.totalCount);
});

test('a page of waiting rows wakes once for the next page, then waits for the provider hint', async () => {
  await seedItems('web_search', 60);
  const inspector = jest.fn(async () => ({ ready: false, delayMs: 120_000 }));
  ({ instance: service, counts: runs } = createService({
    omdbService: {},
    webSearchEnrichmentService: { hasAvailableProvider: async () => true, createRetryInspector: async () => inspector },
  }));
  const before = (await fixtureDb.query('SELECT * FROM enrichment_retry_queue ORDER BY id')).rows;

  await expect(scheduledPass()).resolves.toBe(true);
  expect(service.processingScheduled).toBe(true);
  await sleep(5000);

  expect(logger.error).not.toHaveBeenCalled();
  // Scheduled pass reads the head page; one wake reads the short second page.
  expect(runs.started).toBe(2);
  expect(inspector).toHaveBeenCalledTimes(60);
  expect(service.scheduledWakeAt - Date.now()).toBeGreaterThan(60_000);
  expect((await fixtureDb.query('SELECT * FROM enrichment_retry_queue ORDER BY id')).rows).toEqual(before);
  expect(await heldLock()).toBe(false);
});

test('a statement detached from the lock callback is still refused after the callback returns', async () => {
  await seedItems('omdb', 1);
  const resume = Promise.withResolvers();
  let late;
  await expect(db.withSessionAdvisoryLock(LOCK, async () => {
    late = resume.promise.then(() => db.query('UPDATE enrichment_retry_queue SET priority = 99'));
  })).resolves.toBe(true);
  resume.resolve();
  await expect(late).rejects.toThrow('database_lock_scope_closed');
  const { rows } = await fixtureDb.query('SELECT priority FROM enrichment_retry_queue');
  expect(rows.map(row => row.priority)).not.toContain(99);
  expect(await heldLock()).toBe(false);
});
