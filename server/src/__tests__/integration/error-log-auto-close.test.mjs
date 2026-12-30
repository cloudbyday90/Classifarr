/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createIntegrationDatabaseModuleMock, getPool } from './setup.mjs';
import { createErrorLogCloser, createErrorLogRecovery } from '../../services/errorLogAutoClose.mjs';
import { closeRetiredTaskEntries, createSchedulerTaskRecovery } from '../../services/schedulerTaskRecovery.mjs';
import { createSchedulerTaskExecutionRunner } from '../../services/schedulerTaskExecutionRunner.mjs';
import { createSizeLimitNotice, SIZE_LIMIT_PARTS } from '../../services/sizeLimitNotice.mjs';
import { createMediaSyncSkipReporter } from '../../services/mediaSyncSkipReporter.mjs';
import { runScheduledPreflight } from '../../services/ollamaScheduledPreflight.mjs';
import { COMPARISON_WARNING } from '../../services/comparisonIncidentRepository.mjs';
import { createComparisonIncidentSession } from '../../services/comparisonIncidentSession.mjs';
import { createComparisonRecoveryScope } from '../../services/comparisonRecoveryScope.mjs';
import { registerLiveMultiScaleSchedule } from '../../services/liveMultiScaleScheduler.mjs';
import { loadAiProviderCapabilityMetricsHealth } from '../../services/aiProviderCapabilityMetricsHealthRepository.mjs';
import { loadAiProviderCapabilityMetricsHealthTrend } from '../../services/aiProviderCapabilityMetricsHealthTrendRepository.mjs';
import { loadAiProviderCapabilityMetricsFailureBreakdown } from '../../services/aiProviderCapabilityMetricsFailureBreakdownRepository.mjs';
import { loadAiProviderCapabilityMetricsFailureRecency } from '../../services/aiProviderCapabilityMetricsFailureRecencyRepository.mjs';
import { loadAiProviderCapabilityMetricsFailureCategoryCoverage } from '../../services/aiProviderCapabilityMetricsFailureCategoryCoverageRepository.mjs';
import { AI_PROVIDER_CAPABILITY_METRICS_LOG_MODULE, AI_PROVIDER_CAPABILITY_METRICS_WRITE_FAILURE_MESSAGE,
  AI_PROVIDER_CAPABILITY_METRICS_WRITE_FAILURE_REASON_CODE } from '../../services/aiProviderCapabilityMetricsLogging.mjs';
import { LoggerShim, setDb } from '../../utils/logging/loggerShim.mjs';
import { resetDedupeState } from '../../utils/logging/dedupe.mjs';

// The real database module, because the suite's substitute has no lock scope.
jest.unstable_unmockModule('../../config/database.mjs');
const { createDatabaseModule } = await import('../../config/database.mjs');
let realDatabase;
function database() {
  realDatabase ??= createDatabaseModule({ pgModule: { Pool: class { constructor() { return getPool(); } } },
    loggerFactory: () => ({ error: jest.fn(), warn: jest.fn() }), environment: { NODE_ENV: 'production' } });
  return realDatabase;
}

const NOTE = 'Closed automatically. Fixture.';
const FAILED = 'Failed scheduled task: evidence-gap-audit';
const request = { level: 'ERROR', module: 'SchedulerService', message: FAILED, elapsedMs: 0, hold: 'never',
  note: NOTE, kind: 'scheduled_task_completed', proof: 'evaluated' };
const closer = createErrorLogCloser(createIntegrationDatabaseModuleMock());
const loggerFor = module => new LoggerShim({ bindings: () => ({ module }), error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() });

async function entry({ level = 'ERROR', module = 'SchedulerService', message = FAILED, metadata = { failureCauseId: 'fixture' },
  minutesAgo = 10, resolved = false, notes = null } = {}) {
  const { rows: [row] } = await getPool().query(`INSERT INTO error_log
      (level, module, message, stack_trace, request_context, system_context, metadata, resolved, resolved_at, resolution_notes, created_at)
    VALUES ($1, $2, $3, 'fixture stack', '{"route":"/fixture"}', '{"fixture":true}', $4, $5,
      CASE WHEN $5 THEN now() - INTERVAL '1 minute' END, $6, now() - make_interval(mins => $7)) RETURNING *`,
  [level, module, message, metadata, resolved, notes, minutesAgo]);
  return row;
}
const read = async row => (await getPool().query('SELECT * FROM error_log WHERE error_id = $1', [row.error_id])).rows[0];
const readAll = async () => (await getPool().query('SELECT * FROM error_log ORDER BY created_at, id')).rows;
const open = async () => (await readAll()).filter(row => !row.resolved).map(row => row.error_id);
const ids = (...rows) => rows.map(row => row.error_id);

beforeEach(async () => {
  resetDedupeState();
  await getPool().query('DELETE FROM comparison_incident_ledger; DELETE FROM media_sync_warning_state; DELETE FROM error_log');
});
afterEach(() => { setDb(null); });

describe('the closing statement', () => {
  test('closes only open entries of the problem from before the proving run, and changes nothing else in them', async () => {
    const old = await entry({ minutesAgo: 10 });
    const withoutMetadata = await entry({ minutesAgo: 9, metadata: null });
    const untouched = [
      await entry({ minutesAgo: 1 }), // Written after the proving run began five minutes ago.
      await entry({ resolved: true, notes: 'Checked by an operator' }),
      await entry({ message: 'Failed scheduled task: gap-analysis' }),
      await entry({ level: 'WARN' }), await entry({ module: 'QueueService' }),
    ];
    await expect(closer.close({ ...request, elapsedMs: 300_000 })).resolves.toBe(2);

    const recovery = { version: 1, kind: 'scheduled_task_completed', proof: 'evaluated', failuresInPriorDay: 3, observedAt: expect.any(String) };
    const closed = { resolved: true, resolved_at: expect.any(Date), resolution_notes: NOTE };
    expect(await read(old)).toEqual({ ...old, ...closed, metadata: { ...old.metadata, automaticRecovery: recovery } });
    expect(await read(withoutMetadata)).toEqual({ ...withoutMetadata, ...closed, metadata: { automaticRecovery: recovery } });
    for (const row of untouched) expect(await read(row)).toEqual(row);

    const before = await readAll();
    await expect(closer.close({ ...request, elapsedMs: 300_000 })).resolves.toBe(0);
    expect(await readAll()).toEqual(before);
  });

  test.each([
    ['when_frequent', 2, 0], ['when_frequent', 3, 1], ['when_frequent', 5, 1],
    ['always', 1, 1], ['always', 4, 1], ['never', 5, 0],
  ])('%s with %i entries in the day before leaves %i open, the newest', async (hold, count, left) => {
    const rows = [];
    for (let index = 0; index < count; index++) rows.push(await entry({ minutesAgo: 60 * (count - index) }));
    await expect(closer.close({ ...request, hold })).resolves.toBe(count - left);
    expect(await open()).toEqual(left ? ids(rows.at(-1)) : []);
  });

  test('frequent counts closed entries and only the last 24 hours, and lets go when it calms down', async () => {
    await entry({ minutesAgo: 60 * 20, resolved: true }); await entry({ minutesAgo: 60 * 10, resolved: true });
    const newest = await entry({ minutesAgo: 60 });
    const oldest = await entry({ minutesAgo: 60 * 30 });
    const frequent = { ...request, hold: 'when_frequent' };
    await expect(closer.close(frequent)).resolves.toBe(1);
    expect((await read(oldest)).metadata.automaticRecovery.failuresInPriorDay).toBe(3);
    expect(await open()).toEqual(ids(newest));
    await getPool().query("UPDATE error_log SET created_at = created_at - INTERVAL '5 hours'");
    await expect(closer.close(frequent)).resolves.toBe(1);
    expect((await read(newest)).metadata.automaticRecovery.failuresInPriorDay).toBe(2);
  });

  test('one call finishes a backlog of more than 500 entries', async () => {
    await getPool().query(`INSERT INTO error_log (level, module, message, created_at)
      SELECT 'ERROR', 'SchedulerService', $1, now() - make_interval(mins => n) FROM generate_series(1, 1203) n`, [FAILED]);
    await expect(closer.close({ ...request, hold: 'when_frequent' })).resolves.toBe(1202);
    expect(await open()).toHaveLength(1);
  });

  test('an entry that another session holds is skipped and closed by a later call', async () => {
    const held = await entry(), free = await entry();
    const session = await getPool().connect();
    try {
      await session.query('BEGIN');
      await session.query('SELECT 1 FROM error_log WHERE error_id = $1 FOR UPDATE', [held.error_id]);
      await expect(closer.close(request)).resolves.toBe(1);
      expect(await open()).toEqual(ids(held)); expect((await read(free)).resolved).toBe(true);
    } finally { await session.query('ROLLBACK'); session.release(); }
    await expect(closer.close(request)).resolves.toBe(1);
    expect(await open()).toEqual([]);
  });

  test('a close that was started inside a database lock finishes after the lock is gone', async () => {
    await entry();
    const held = createErrorLogCloser(database());
    let closing;
    await database().withSessionAdvisoryLock(7_340_101, async () => { closing = held.close(request); });
    await expect(closing).resolves.toBe(1);
  });

  test('the capability-metric readers count the same before and after', async () => {
    const metrics = { level: 'WARN', module: AI_PROVIDER_CAPABILITY_METRICS_LOG_MODULE, message: AI_PROVIDER_CAPABILITY_METRICS_WRITE_FAILURE_MESSAGE };
    const metadata = { reasonCode: AI_PROVIDER_CAPABILITY_METRICS_WRITE_FAILURE_REASON_CODE,
      capabilityMetricsFailureStage: 'fixture', capabilityMetricsSqlstateCategory: 'not_available' };
    for (const hours of [1, 2, 3, 20]) await entry({ ...metrics, metadata, minutesAgo: hours * 60 });
    const day = 86_400_000, end = (Math.floor(Date.now() / day) + 1) * day; // Whole UTC days, up to the end of today.
    const window = { start: new Date(end - 3 * day), end: new Date(end) };
    const periods = ['baseline', 'previous', 'current'].map((id, index) => ({ id,
      start: new Date(end - (3 - index) * day), end: new Date(end - (2 - index) * day) }));
    const figures = () => Promise.all([
      loadAiProviderCapabilityMetricsHealth(getPool(), window), loadAiProviderCapabilityMetricsFailureBreakdown(getPool(), window),
      loadAiProviderCapabilityMetricsHealthTrend(getPool(), { periods }), loadAiProviderCapabilityMetricsFailureRecency(getPool(), { periods }),
      loadAiProviderCapabilityMetricsFailureCategoryCoverage(getPool(), { periods }),
    ]);
    const before = await figures();
    expect(JSON.stringify(before)).toContain('"4"');
    await expect(closer.close({ ...request, ...metrics })).resolves.toBe(4);
    expect(await figures()).toEqual(before);
  });
});

/** A runner whose recovery can be waited for, which the application never does. */
function scheduledTasks({ log = loggerFor('SchedulerService'), now } = {}) {
  const calls = [];
  const counted = { close: jest.fn(closer.close) };
  const tasks = createSchedulerTaskRecovery({ recovery: createErrorLogRecovery({ closer: counted, log: loggerFor('ErrorLogRecovery'), ...(now ? { now } : {}) }) });
  const runner = createSchedulerTaskExecutionRunner({ withSessionAdvisoryLock: jest.fn(), logger: log, recovery: {
    completed: (...args) => { const call = tasks.completed(...args); calls.push(call); return call; }, failed: tasks.failed } });
  return { counted, async run(name, handler) {
    const result = await runner.run({ name, handler });
    await Promise.all(calls);
    return result;
  } };
}

describe('scheduled tasks', () => {
  /** The runner does not wait for its own error entry either. */
  async function written(count) {
    for (let tries = 0; tries < 100; tries++) {
      const rows = await readAll();
      if (rows.length >= count) return rows;
      await new Promise(resolve => { setTimeout(resolve, 20); });
    }
    throw new Error('The entry was not written');
  }
  const fail = () => { throw new Error('evidence_gap_audit_unavailable'); };

  test('a failure closes in the run that proves the recovery, and other runs leave it open', async () => {
    setDb({ query: (...args) => getPool().query(...args) });
    const { run, counted } = scheduledTasks();
    await expect(run('evidence-gap-audit', fail)).resolves.toBe(false);
    const [failure] = await written(1);
    for (const status of ['cooldown', 'deferred', 'busy', 'superseded']) await run('evidence-gap-audit', async () => ({ status }));
    expect(counted.close).not.toHaveBeenCalled(); expect(await open()).toEqual(ids(failure));
    await expect(run('evidence-gap-audit', async () => ({ status: 'evaluated' }))).resolves.toBe(true);
    expect(await read(failure)).toMatchObject({ resolved: true, resolution_notes: expect.stringMatching(/^Closed automatically\./),
      metadata: { ...failure.metadata, automaticRecovery: { kind: 'scheduled_task_completed', proof: 'evaluated', failuresInPriorDay: 1 } } });
    await run('evidence-gap-audit', async () => ({ status: 'unchanged' }));
    expect(counted.close).toHaveBeenCalledTimes(1);
  });

  test('a task that keeps failing has exactly one open entry, also after a restart', async () => {
    setDb({ query: (...args) => getPool().query(...args) });
    let tasks = scheduledTasks();
    for (let round = 1; round <= 5; round++) {
      if (round === 4) tasks = scheduledTasks();
      await tasks.run('evidence-gap-audit', fail); await written(round);
      await tasks.run('evidence-gap-audit', async () => ({ status: 'evaluated' }));
      const newest = (await readAll()).at(-1);
      expect(await open()).toEqual(round >= 3 ? ids(newest) : []);
    }
  });

  test('entries from before a restart or an update close at the first proof', async () => {
    const failure = await entry({ message: 'Failed scheduled task: inventory-description-refresh', minutesAgo: 3 * 24 * 60 });
    const warning = await entry({ level: 'WARN', module: 'InventoryDescriptionRecovery',
      message: 'Description refresh unavailable; automatic backfill scheduled', minutesAgo: 3 * 24 * 60 });
    await scheduledTasks().run('inventory-description-refresh', async () => ({ status: 'up_to_date' }));
    expect((await read(failure)).resolved).toBe(true);
    expect((await read(warning)).metadata.automaticRecovery.kind).toBe('description_refresh_caught_up');
  });

  test('a database failure during closing neither fails the task nor writes an entry', async () => {
    const failure = await entry();
    setDb({ query: (...args) => getPool().query(...args) });
    const broken = createErrorLogCloser({ withTransaction: work => createIntegrationDatabaseModuleMock().withTransaction(async client => {
      await work(client); throw new Error('connection lost before the commit');
    }) });
    const log = loggerFor('ErrorLogRecovery');
    const tasks = createSchedulerTaskRecovery({ recovery: createErrorLogRecovery({ closer: broken, log }) });
    let pending;
    const runner = createSchedulerTaskExecutionRunner({ withSessionAdvisoryLock: jest.fn(), logger: loggerFor('SchedulerService'),
      recovery: { ...tasks, completed: (...args) => { pending = tasks.completed(...args); return pending; } } });
    await expect(runner.run({ name: 'evidence-gap-audit', handler: async () => ({ status: 'evaluated' }) })).resolves.toBe(true);
    await expect(pending).resolves.toBeUndefined();
    expect(log._pino.debug).toHaveBeenCalledTimes(1);
    expect(await readAll()).toEqual([failure]);
  });

  test('without an AI provider and libraries, and with other failing tasks, nothing closes and nothing throws', async () => {
    await scheduledTasks().run('evidence-gap-audit', async () => ({ status: 'evaluated' })); // An empty log.
    const rows = [await entry({ message: 'Failed scheduled task: gap-analysis' }), await entry({ message: 'Failed scheduled task: library-sync' }),
      await entry({ level: 'WARN', module: 'classification', message: 'Title could not be compared' })];
    const { run, counted } = scheduledTasks();
    for (const name of ['gap-analysis', 'library-sync']) await expect(run(name, async () => undefined)).resolves.toBe(true);
    for (const [name, status] of [['inventory-description-refresh', 'disabled'], ['inventory-description-refresh', 'empty_corpus'],
      ['inventory-representative-profile-refresh', 'unsupported_provider'], ['inventory-multi-scale-context', 'disabled']]) {
      await expect(run(name, async () => ({ status }))).resolves.toBe(true);
    }
    expect(counted.close).not.toHaveBeenCalled();
    expect(await open()).toEqual(expect.arrayContaining(ids(...rows)));
  });
});

describe('the two removed background checks', () => {
  test('their entries close at the start after an update, a second start changes nothing, and other entries stay open', async () => {
    const retired = [], others = [];
    for (const task of ['inventory-representative-profile-refresh', 'inventory-multi-scale-context']) {
      retired.push(await entry({ message: `Failed scheduled task: ${task}` }), await entry({ message: `Failed scheduled task: ${task}`, minutesAgo: 5000 }));
    }
    for (const [module, message] of [['InventoryRepresentativeProfile', 'Inventory refresh readiness check failed; heavy work remains deferred'],
      ['RepresentativeValidation', 'Library comparison data failed validation'], ['LibraryComparisonContext', COMPARISON_WARNING],
      ['LibraryComparisonContext', 'Library comparison incident persistence deferred']]) retired.push(await entry({ level: 'WARN', module, message }));
    others.push(await entry(), await entry({ level: 'WARN', module: 'InventoryDescriptionRefresh', message: 'Inventory refresh readiness check failed; heavy work remains deferred' }));
    const operator = await entry({ message: 'Failed scheduled task: inventory-multi-scale-context', resolved: true, notes: 'Checked by an operator' });

    await closeRetiredTaskEntries({ closer });
    expect((await open()).toSorted()).toEqual(ids(...others).toSorted());
    expect(await read(operator)).toEqual(operator);
    expect(await read(retired[0])).toMatchObject({ resolved: true, stack_trace: 'fixture stack',
      resolution_notes: expect.stringMatching(/^Closed automatically\. This background check was removed from Classifarr/),
      metadata: { failureCauseId: 'fixture', automaticRecovery: { kind: 'background_check_removed', proof: 'task_removed' } } });
    const closed = await readAll();
    await closeRetiredTaskEntries({ closer });
    expect(await readAll()).toEqual(closed);
  });
});

test('one entry replaces the hourly failures of a size limit, survives a restart, and closes when the size is back', async () => {
  setDb({ query: (...args) => getPool().query(...args) });
  const failed = taskFailureCode => entry({ message: 'Failed scheduled task: automatic-source-pair-evaluation', metadata: { taskFailureCode } });
  const limited = [await failed('automatic_source_pair_evaluation_unavailable:evidence_budget'), await failed('automatic_source_pair_evaluation_unavailable:evidence_budget')];
  const other = await failed('automatic_source_pair_evaluation_unavailable:deadline');
  const started = () => { resetDedupeState(); return createSizeLimitNotice({ database: getPool(), closer, log: loggerFor('SizeLimit') }); };
  const first = started();
  await Promise.all([first.reached('policy_comparison'), first.reached('policy_comparison')]);
  const notices = async () => (await readAll()).filter(row => row.module === 'SizeLimit');
  const [written] = await notices();
  expect(written).toMatchObject({ level: 'WARN', resolved: false, message: SIZE_LIMIT_PARTS.policy_comparison.message,
    metadata: { limit: expect.stringContaining('10,000'), stillWorks: expect.any(String) } });
  expect((await open()).toSorted()).toEqual(ids(other, written).toSorted());
  expect(await read(limited[0])).toMatchObject({ resolved: true, metadata: { automaticRecovery: { kind: 'size_limit_reported' } } });

  const second = started();
  await second.reached('policy_comparison');
  expect(await notices()).toEqual([written]);
  await second.cleared('policy_comparison');
  expect(await open()).toEqual(ids(other));
  expect(await read(written)).toMatchObject({ resolved: true, resolution_notes: expect.stringMatching(/does not apply any more/) });
});

describe('library comparison', () => {
  const identity = { provider: 'ollama', model: 'fixture', digest: 'a'.repeat(64), dimensions: 4 };
  const unavailable = { status: 'unavailable', failure: { stage: 'snapshot_read', code: 'cached_vectors_incomplete',
    coverage: { cachedDescriptions: 9, missingDescriptions: 1, eligibleDescriptions: 10 } } };
  /** The real task: its report comes back through the incident session, which holds a database lock meanwhile. */
  function comparison(config) {
    const scope = createComparisonRecoveryScope(), state = { report: unavailable };
    const worker = { stop: jest.fn(), beginRecoveryObservation: scope.begin, getRecoveryScope: scope.current,
      getRecoveryFingerprint: scope.fingerprint, withIncidentSession: createComparisonIncidentSession(database()),
      run: async () => { scope.configure(config); scope.identify(identity); return state.report; } };
    const scheduler = { schedule: jest.fn(), scheduleInitial: jest.fn() };
    registerLiveMultiScaleSchedule(scheduler, { worker, log: loggerFor('LibraryComparisonContext') });
    const [[name, , handler]] = scheduler.schedule.mock.calls, tasks = scheduledTasks();
    return { run(report) { state.report = report; return tasks.run(name, handler); }, stop: () => scheduler.liveMultiScaleWorker.stop() };
  }

  test('the owner of a warning still closes it first, with its own reference', async () => {
    const own = comparison('one configuration');
    try { await own.run(unavailable); await own.run({ status: 'ready' }); } finally { own.stop(); }
    const [row] = await readAll();
    expect(row).toMatchObject({ resolved: true, metadata: { comparisonRecovery: { version: 2, status: 'ready' } } });
    expect(row.metadata.automaticRecovery).toBeUndefined();
  });
});

describe('library sync', () => {
  const summary = count => ({ skippedItemCount: count, reasonCounts: { invalid_source_identity: count }, identityIssueCounts: { conflicting_provider_ids: count } });
  let serverId, movies, kidsTv, closing;
  beforeEach(async () => {
    setDb({ query: (...args) => getPool().query(...args) });
    serverId = (await getPool().query("INSERT INTO media_server(type,name,url,api_key) VALUES ('plex',$1,'http://fixture.invalid','fixture') RETURNING id", [randomUUID()])).rows[0].id;
    const library = async (name, type) => (await getPool().query(`INSERT INTO libraries(name,external_id,media_type,media_server_id,is_active)
      VALUES ($1,$2,$3,$4,true) RETURNING id`, [name, randomUUID(), type, serverId])).rows[0].id;
    movies = await library('Movies', 'movie'); kidsTv = await library('Kids TV', 'tv');
    closing = [];
  });
  afterEach(async () => {
    await getPool().query('DELETE FROM libraries WHERE media_server_id=$1', [serverId]);
    await getPool().query('DELETE FROM media_server WHERE id=$1', [serverId]);
  });
  let syncId = 100;
  async function sync(libraryId, input, incremental = false) {
    const tracked = { close: options => { const call = closer.close(options); closing.push(call); return call; } };
    const recovery = createErrorLogRecovery({ closer: tracked, log: loggerFor('ErrorLogRecovery') });
    await createMediaSyncSkipReporter({ query: (...args) => getPool().query(...args), logger: loggerFor('mediaSync'), closer: tracked, recovery })
      .report({ libraryId, mediaServerId: serverId, syncStatusId: ++syncId, incremental }, input);
    await Promise.all(closing);
  }
  const openFor = async libraryId => (await readAll()).filter(row => !row.resolved && row.metadata.libraryId === libraryId);

  test('each library keeps its newest warning open until a full sync skips nothing', async () => {
    await sync(movies, summary(1)); await sync(kidsTv, summary(4));
    await sync(movies, summary(2)); await sync(movies, summary(3), true);
    expect((await openFor(movies)).map(row => row.metadata.skippedItemCount)).toEqual([3]);
    expect(await openFor(kidsTv)).toHaveLength(1);
    const [replaced] = await readAll();
    expect(replaced).toMatchObject({ resolved: true, resolution_notes: expect.stringContaining('This does not mean the problem is fixed.'),
      metadata: { skippedItemCount: 1, automaticRecovery: { kind: 'library_sync_replaced' } } });

    await sync(movies, null, true);
    expect(await openFor(movies)).toHaveLength(1);
    await sync(movies, null);
    expect(await openFor(movies)).toEqual([]); expect(await openFor(kidsTv)).toHaveLength(1);
    expect((await readAll()).filter(row => row.metadata.automaticRecovery?.kind === 'library_sync_clean')).toHaveLength(1);
    expect(await readAll()).toHaveLength(4);
  });
});

describe('scheduled Ollama checks', () => {
  async function check({ host = 'ollama.example', model, success, closing = [] }) {
    const recovery = createErrorLogRecovery({ log: loggerFor('ErrorLogRecovery'),
      closer: { close: options => { const call = closer.close(options); closing.push(call); return call; } } });
    // The settings are read through the suite's database, so Ollama has to be the provider there.
    await runScheduledPreflight({ enabled: true, baseIntervalMs: 60_000, failureCount: 0 }, { recovery,
      getConfig: async () => ({ host, port: 11434, model }), scheduleNext: delayMs => ({ delayMs, nextScheduledAt: 'later' }),
      preflightConnection: async () => ({ success, host, port: 11434, error: success ? null : 'refused' }) });
    await Promise.all(closing);
    return closing.length;
  }
  beforeEach(async () => {
    await getPool().query(`INSERT INTO ai_provider_config (id, primary_provider) VALUES (1, 'ollama')
      ON CONFLICT (id) DO UPDATE SET primary_provider = 'ollama'`);
  });
  afterEach(async () => { await getPool().query("UPDATE ai_provider_config SET primary_provider = 'none' WHERE id = 1"); });

  test('a passed check closes the warnings of its own host and model, also when no model is set', async () => {
    const warning = metadata => entry({ level: 'WARN', module: 'OllamaService', message: 'Scheduled Ollama preflight failed', metadata });
    const target = { host: 'ollama.example', port: 11434, model: 'fixture-model' };
    const same = await warning({ ...target, error: 'refused' }), otherHost = await warning({ ...target, host: 'second.example' });
    const otherModel = await warning({ ...target, model: 'other-model' });
    // As the log writer stores a model that is not set.
    setDb({ query: (...args) => getPool().query(...args) });
    const noModel = { error_id: await loggerFor('OllamaService').warn('Scheduled Ollama preflight failed', { ...target, model: undefined }) };

    await expect(check({ model: 'fixture-model', success: true })).resolves.toBe(1);
    expect(await open()).toEqual(expect.arrayContaining(ids(otherHost, otherModel, noModel)));
    expect(await read(same)).toMatchObject({ resolved: true, metadata: { error: 'refused', automaticRecovery: { kind: 'ollama_check_passed' } } });
    await check({ model: undefined, success: true });
    expect((await open()).sort()).toEqual(ids(otherHost, otherModel).sort());
  });

  test('a failed check closes nothing', async () => {
    await expect(check({ model: 'fixture-model', success: false })).resolves.toBe(0);
  });
});
