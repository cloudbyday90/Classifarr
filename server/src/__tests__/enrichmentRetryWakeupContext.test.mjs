/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Real timers throughout: Jest fake timers do not carry async context and
// would pass with or without the neutral wake-up context.
import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, jest, test } from '@jest/globals';
import { createDatabaseLockScope } from '../utils/databaseLockScope.mjs';
import { EnrichmentRetryService } from '../services/enrichmentRetryService.mjs';

const healthyLease = { assertHealthy() {} };
const services = [];

/** Database stub that checks the lock scope first, as database.mjs query/withTransaction do. */
function createScopedDb(scope, respond = () => ({ rows: [], rowCount: 0 })) {
  const statements = [];
  const run = async (text, params) => {
    scope.assertHealthy();
    statements.push(String(text));
    return respond(String(text), params);
  };
  return {
    statements,
    query: jest.fn(run),
    withTransaction: jest.fn(async fn => {
      scope.assertHealthy();
      statements.push('BEGIN');
      return fn({ query: jest.fn(run) });
    }),
  };
}

function createService(scope, { respond, webSearchEnrichmentService } = {}) {
  const db = createScopedDb(scope, respond);
  const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const service = new EnrichmentRetryService({
    db, logger, omdbService: {},
    webSearchEnrichmentService: webSearchEnrichmentService ?? { hasAvailableProvider: async () => false },
    enrichmentItemStateService: { syncItemState: async id => ({ id }), syncItemStates: async () => [] },
  });
  const runs = { started: 0, finished: 0 };
  const trigger = service.triggerProcessing.bind(service);
  service.triggerProcessing = async () => {
    runs.started += 1;
    try { return await trigger(); } finally { runs.finished += 1; }
  };
  services.push(service);
  return { service, db, logger, runs };
}

/** Raise one wake hint while the pass is in progress, as a batch plan's finish() does. */
function hintDuringProcessing(service, delayMs = 1000) {
  const normalize = service.normalizeTavilyMonthlyDeferredRows.bind(service);
  let hinted = false;
  service.normalizeTavilyMonthlyDeferredRows = async () => {
    if (!hinted) { hinted = true; service.scheduleProcessing(delayMs); }
    return normalize();
  };
}

async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('wait_for_timeout');
    await sleep(10);
  }
}

afterEach(() => {
  for (const service of services.splice(0)) service.cancelScheduledProcessing();
  jest.restoreAllMocks();
});

test('a wake armed during a lock-scoped pass runs after the scope closes; detached lock work is still refused', async () => {
  const scope = createDatabaseLockScope();
  const { service, db, logger, runs } = createService(scope);
  hintDuringProcessing(service);
  const resume = Promise.withResolvers();
  let late;
  await scope.run(healthyLease, async () => {
    await service.triggerProcessing();
    late = resume.promise.then(() => db.query('SELECT 1'));
  });
  try {
    // Armed from triggerProcessing's finally, inside the lock callback.
    expect(service.processingScheduled).toBe(true);
    const statementsInPass = db.statements.length;
    const transactionsInPass = db.withTransaction.mock.calls.length;
    await waitFor(() => runs.finished === 2);
    expect(logger.error).not.toHaveBeenCalled();
    // The wake ran the same maintenance statements as the scheduled pass.
    expect(db.statements).toHaveLength(2 * statementsInPass);
    expect(db.withTransaction).toHaveBeenCalledTimes(2 * transactionsInPass);
    expect(service.processingScheduled).toBe(false);
    resume.resolve();
    await expect(late).rejects.toThrow('database_lock_scope_closed');
  } finally {
    resume.resolve();
    await late.catch(() => {}); // swallow-error: cleanup consumes the expected rejection without masking the primary assertion.
  }
});

test('the timer is created outside the caller context and the caller keeps its own', () => {
  const caller = new AsyncLocalStorage();
  const seen = [];
  const realSetTimeout = globalThis.setTimeout;
  jest.spyOn(globalThis, 'setTimeout').mockImplementation((...args) => {
    seen.push(caller.getStore());
    return realSetTimeout(...args);
  });
  const { service } = createService(createDatabaseLockScope());
  caller.run('caller-private-context', () => {
    service.scheduleProcessing(60_000);
    expect(caller.getStore()).toBe('caller-private-context');
  });
  expect(seen).toEqual([undefined]);
  expect(service.scheduledTimeout.hasRef()).toBe(false);
});

test('a wake armed directly inside a lock scope (queue-worker shape) runs after the scope closes', async () => {
  const scope = createDatabaseLockScope();
  const { service, db, logger, runs } = createService(scope);
  await scope.run(healthyLease, async () => { service.scheduleProcessing(1000); });
  await waitFor(() => runs.finished === 1);
  expect(logger.error).not.toHaveBeenCalled();
  expect(db.withTransaction).toHaveBeenCalled();
  expect(db.statements.length).toBeGreaterThan(0);
});

test('cancel and reset still clear a scoped wake, and the context is reusable afterwards', async () => {
  const scope = createDatabaseLockScope();
  const cancelled = createService(scope);
  const reset = createService(scope);
  await scope.run(healthyLease, async () => {
    cancelled.service.scheduleProcessing(1000);
    reset.service.scheduleProcessing(1000);
  });
  cancelled.service.cancelScheduledProcessing();
  reset.service.resetState();
  for (const { service } of [cancelled, reset]) {
    expect(service.scheduledTimeout).toBeNull();
    expect(service.processingScheduled).toBe(false);
  }
  await sleep(1200);
  expect(cancelled.runs.started).toBe(0);
  expect(reset.runs.started).toBe(0);

  await scope.run(healthyLease, async () => { cancelled.service.scheduleProcessing(1000); });
  await waitFor(() => cancelled.runs.finished === 1);
  expect(cancelled.logger.error).not.toHaveBeenCalled();
});

test('a steady page of waiting rows does not become a 1 Hz wake loop', async () => {
  const scope = createDatabaseLockScope();
  // Sixty due web-search rows that the provider inspector reports as waiting.
  const waiting = Array.from({ length: 60 }, (_, index) => ({
    queue_id: index + 1, priority: 5, retry_created_at: '2026-12-10 00:00:00+00',
    title: `Fixture ${index + 1}`, year: 2000, media_type: 'movie', tmdb_id: null, imdb_id: null,
  }));
  const respond = (text, params) => {
    if (text.includes('SELECT erq.id FROM enrichment_retry_queue')) {
      return { rows: params[0] === 'web_search' ? [{ id: 1 }] : [], rowCount: 0 };
    }
    if (text.includes('AS queue_id') && params[0] === 'web_search') {
      const after = params[6] ?? 0;
      const rows = waiting.filter(row => row.queue_id > after).slice(0, params[7]);
      return { rows, rowCount: rows.length };
    }
    return { rows: [], rowCount: 0 };
  };
  const inspector = jest.fn(async () => ({ ready: false, delayMs: 120_000 }));
  const { service, logger, runs } = createService(scope, {
    respond,
    webSearchEnrichmentService: { hasAvailableProvider: async () => true, createRetryInspector: async () => inspector },
  });

  await scope.run(healthyLease, () => service.triggerProcessing());
  // Head page was full: one 1 s continuation for the next page.
  expect(service.processingScheduled).toBe(true);
  await waitFor(() => runs.finished === 2);
  // The short second page clears the cursor and waits for the provider hint.
  await sleep(1500);
  expect(runs.started).toBe(2);
  expect(inspector).toHaveBeenCalledTimes(60);
  expect(service.processingScheduled).toBe(true);
  expect(service.scheduledWakeAt - Date.now()).toBeGreaterThan(60_000);
  expect(logger.error).not.toHaveBeenCalled();
});

test('a service mistakenly constructed inside a lock scope keeps that scope (construction constraint)', async () => {
  const scope = createDatabaseLockScope();
  let created;
  await scope.run(healthyLease, async () => { created = createService(scope); });
  created.service.scheduleProcessing(1000);
  await waitFor(() => created.runs.finished === 1);
  expect(created.logger.error).toHaveBeenCalledWith('Error processing enrichment retry queue',
    expect.objectContaining({ error: 'database_lock_scope_closed' }));
  expect(created.db.statements).toEqual([]);
});
