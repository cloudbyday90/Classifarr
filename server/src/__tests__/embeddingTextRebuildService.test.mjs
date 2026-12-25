/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */

import { setImmediate as setImmediatePromise } from 'node:timers/promises';
import { jest } from '@jest/globals';
import { createLoggerModuleMock, createMockModule, createNamedMockModule } from './helpers/mockFactory.mjs';

const idle = { isRunning: false }, scheduled = { isRunning: false }, migration = { isRunning: false };
const manual = { state: { status: 'idle' } };
jest.unstable_mockModule('../config/database.mjs', () =>
  createMockModule({ query: jest.fn(), DB_ADVISORY_LOCKS: { EMBEDDING_TEXT_REBUILD: 2031 } }));
jest.unstable_mockModule('../utils/logger.mjs', () => createLoggerModuleMock().module);
jest.unstable_mockModule('../services/embeddingService.mjs', () => createNamedMockModule('embeddingService', {}));
jest.unstable_mockModule('../services/embeddingAvailabilityService.mjs', () => createNamedMockModule('embeddingAvailabilityService', {}));
jest.unstable_mockModule('../services/idleBackfillService.mjs', () => createNamedMockModule('idleBackfillService', idle));
jest.unstable_mockModule('../services/scheduledBackfillService.mjs', () => createNamedMockModule('scheduledBackfillService', scheduled));
jest.unstable_mockModule('../services/manualBackfillService.mjs', () => createNamedMockModule('manualBackfillService', manual));
jest.unstable_mockModule('../services/embeddingMigrationService.mjs', () => createNamedMockModule('embeddingMigrationService', migration));

const { createEmbeddingTextRebuildService } = await import('../services/embeddingTextRebuildService.mjs');

const HOUR = 60 * 60 * 1000;
const LOCAL = { rag_enabled: true, idle_backfill_enabled: true, embedding_provider_mode: 'same', primary_provider: 'ollama' };
const REMOTE = { ...LOCAL, embedding_provider_mode: 'cloud', embedding_cloud_provider: 'openai', embedding_cloud_api_key: 'invented' };
const failure = (message, status) => Object.assign(new Error(message), status ? { response: { status } } : {});

/** An in-memory stand-in for the two tables the service reads and writes. */
function createWorld({ titles = 3, config = LOCAL, openRun = null, ...overrides } = {}) {
  const world = {
    clock: 1_000_000, config, idle: true, availability: 'available', shouldPause: false, permit: { allowed: true },
    lockFree: true, outdated: Array.from({ length: titles }, (_, index) => index + 1), total: titles,
    runs: openRun ? [{ id: 1, processed: 0, error: null, completed: false, ...openRun }] : [], released: 0,
  };
  const openedRun = () => world.runs.find(run => !run.completed);
  world.database = {
    query: jest.fn(async (sql, params = []) => {
      if (sql.includes('INSERT INTO backfill_runs')) {
        world.runs.push({ id: world.runs.length + 1, status: 'running', total: params[0], processed: 0, error: null, completed: false });
        return { rows: [world.runs.at(-1)] };
      }
      if (sql.includes('SELECT id, status, error')) return { rows: openedRun() ? [{ ...openedRun() }] : [] };
      const run = world.runs.find(({ id }) => id === params[0]);
      if (sql.includes("status = 'completed'")) Object.assign(run, { status: 'completed', completed: true, error: null });
      else if (sql.includes('SET status = $2')) run.status = params[1];
      else {
        run.processed += params[1];
        run.error = params[2] ?? (params[1] > 0 ? null : run.error);
      }
      return { rows: [] };
    }),
    withSessionAdvisoryLock: jest.fn(async (key, work) => {
      if (!world.lockFree) return false;
      await work({ signal: null });
      return true;
    }),
  };
  world.embedding = {
    getTextRebuildCounts: jest.fn(async () => ({
      total: world.total, remaining: world.outdated.length, done: world.total - world.outdated.length })),
    getOutdatedEmbeddingIds: jest.fn(async ({ limit, excludedIds }) =>
      world.outdated.filter(id => !excludedIds.includes(id)).slice(0, limit)),
    getEmbeddingSource: jest.fn(async id => ({ title: `Title ${id}`, media_type: 'movie' })),
    rebuildTextEmbedding: jest.fn(async (id) => {
      world.outdated = world.outdated.filter(other => other !== id);
      return { stored: true };
    }),
    getProviderAvailabilityStatus: jest.fn(async () => ({ status: world.availability })),
    isProviderBusyError: error => error.code === 'EMBEDDING_PROVIDER_BUSY',
    isProviderConnectionError: error => error.code === 'ECONNREFUSED',
  };
  world.readBudget = jest.fn(async () => ({ shouldPause: world.shouldPause }));
  world.service = createEmbeddingTextRebuildService({
    database: world.database, embedding: world.embedding,
    availability: { getOfflineCooldownMs: count => count * 5 * 60 * 1000 },
    admission: { tryAcquire: jest.fn(() => ({ ...world.permit, release: () => { world.released++; } })) },
    detector: { isIdle: () => world.idle }, loadConfig: async () => world.config, readBudget: world.readBudget,
    now: () => world.clock, logger: createLoggerModuleMock().logger,
    ...overrides,
  });
  return world;
}

afterEach(() => {
  idle.isRunning = scheduled.isRunning = migration.isRunning = false;
  manual.state.status = 'idle';
});

test('a pass replaces every outdated title, records the run and then has nothing left to do', async () => {
  const world = createWorld();
  await expect(world.service.run()).resolves.toEqual({ status: 'completed', processed: 3, remaining: 0 });
  expect(world.runs).toEqual([expect.objectContaining({ status: 'completed', total: 3, processed: 3, error: null })]);
  expect(world.released).toBe(1);
  await expect(world.service.getStatus()).resolves.toMatchObject({ status: 'complete', total: 3, done: 3, remaining: 0 });

  await expect(world.service.run()).resolves.toMatchObject({ status: 'completed', processed: 0 });
  expect(world.runs).toHaveLength(1);
  expect(world.embedding.rebuildTextEmbedding).toHaveBeenCalledTimes(3);
});

test('a pass is bounded and the next one, or a new process, continues where it ended', async () => {
  const world = createWorld({ titles: 450 });
  await expect(world.service.run()).resolves.toEqual({ status: 'progressed', processed: 200, remaining: 250 });
  await expect(world.service.getStatus()).resolves.toMatchObject({ status: 'waiting', reason: 'next_pass', done: 200, remaining: 250 });

  const restarted = createWorld({ titles: 0, openRun: { ...world.runs[0] } });
  Object.assign(restarted, { outdated: world.outdated, total: 450 });
  await restarted.service.run();
  await expect(restarted.service.run()).resolves.toEqual({ status: 'completed', processed: 50, remaining: 0 });
  expect(restarted.runs).toEqual([expect.objectContaining({ processed: 450, completed: true })]);
});

test('a pass ends when its time is used up', async () => {
  const world = createWorld({ titles: 10 });
  const rebuild = world.embedding.rebuildTextEmbedding.getMockImplementation();
  world.embedding.rebuildTextEmbedding.mockImplementation(async (id) => { world.clock += 20_000; return rebuild(id); });
  await expect(world.service.run()).resolves.toMatchObject({ processed: 3, remaining: 7 });
});

test.each([
  ['configuration_unavailable', null],
  ['similar_titles_off', { ...LOCAL, rag_enabled: false }],
  ['no_provider', { ...LOCAL, primary_provider: '' }],
  ['no_provider', { ...REMOTE, embedding_cloud_api_key: '' }],
])('does nothing and says so when off: %s', async (reason, config) => {
  const world = createWorld({ config });
  await expect(world.service.run()).resolves.toEqual({ status: 'waiting', reason });
  await expect(world.service.getStatus()).resolves.toMatchObject({ status: 'off', reason, remaining: 3 });
  expect(world.embedding.rebuildTextEmbedding).not.toHaveBeenCalled();
  expect(world.runs).toEqual([]);
});

test.each([
  ['idle_backfill_off', world => { world.config = { ...LOCAL, idle_backfill_enabled: false }; }],
  ['app_busy', world => { world.idle = false; }],
  ['other_backfill_active', () => { idle.isRunning = true; }],
  ['other_backfill_active', () => { scheduled.isRunning = true; }],
  ['other_backfill_active', () => { migration.isRunning = true; }],
  ['other_backfill_active', () => { manual.state.status = 'running'; }],
  ['provider_unavailable', world => { world.availability = 'cooldown'; }],
  ['budget_reached', world => { world.config = REMOTE; world.shouldPause = true; }],
  ['background_work_active', world => { world.permit = { allowed: false, reason: 'busy' }; }],
  ['low_memory', world => { world.permit = { allowed: false, reason: 'memory_pressure' }; }],
])('waits without sending a request: %s', async (reason, arrange) => {
  const world = createWorld();
  arrange(world);
  await expect(world.service.run()).resolves.toEqual({ status: 'waiting', reason });
  await expect(world.service.getStatus()).resolves.toMatchObject({ status: 'waiting', reason });
  expect(world.embedding.rebuildTextEmbedding).not.toHaveBeenCalled();
});

test('another process holding the lock keeps this one out and gives its memory back', async () => {
  const world = createWorld();
  world.lockFree = false;
  await expect(world.service.run()).resolves.toEqual({ status: 'waiting', reason: 'other_backfill_active' });
  expect(world.released).toBe(1);
  expect(world.embedding.rebuildTextEmbedding).not.toHaveBeenCalled();
});

test('the monthly AI budget is only read for a provider that may charge', async () => {
  const local = createWorld();
  await local.service.run();
  expect(local.readBudget).not.toHaveBeenCalled();
  await expect(local.service.getStatus()).resolves.toMatchObject({ usesRemoteProvider: false });

  const remote = createWorld({ config: REMOTE });
  await remote.service.run();
  expect(remote.readBudget).toHaveBeenCalled();
  await expect(remote.service.getStatus()).resolves.toMatchObject({ usesRemoteProvider: true });
});

test.each([
  ['the app becomes active', world => { world.idle = false; }],
  ['it is stopped', world => { world.service.stop(); }],
  ['a manual backfill starts', () => { manual.state.status = 'running'; }],
])('ends after the title in progress when %s', async (label, interrupt) => {
  const world = createWorld({ titles: 5 });
  const rebuild = world.embedding.rebuildTextEmbedding.getMockImplementation();
  world.embedding.rebuildTextEmbedding.mockImplementationOnce(async (id) => { interrupt(world); return rebuild(id); });
  await expect(world.service.run()).resolves.toEqual({ status: 'progressed', processed: 1, remaining: 4 });
  expect(world.runs[0]).toMatchObject({ status: 'running', processed: 1, completed: false });
});

test('a pause survives a restart and only an operator resumes it', async () => {
  const world = createWorld();
  await world.service.pause();
  await expect(world.service.getStatus()).resolves.toMatchObject({ status: 'paused', remaining: 3 });

  const restarted = createWorld({ openRun: { ...world.runs[0] } });
  await expect(restarted.service.run()).resolves.toEqual({ status: 'waiting', reason: 'paused' });
  expect(restarted.embedding.rebuildTextEmbedding).not.toHaveBeenCalled();

  await restarted.service.resume();
  await expect(restarted.service.run()).resolves.toMatchObject({ status: 'completed' });
});

test('a pause during a pass ends it after the title in progress', async () => {
  const world = createWorld({ titles: 5 });
  const rebuild = world.embedding.rebuildTextEmbedding.getMockImplementation();
  world.embedding.rebuildTextEmbedding.mockImplementationOnce(async (id) => { await world.service.pause(); return rebuild(id); });
  await expect(world.service.run()).resolves.toMatchObject({ processed: 1, remaining: 4 });
  await expect(world.service.getStatus()).resolves.toMatchObject({ status: 'paused' });
});

test('pausing a finished update changes nothing, and a failed pause is reported', async () => {
  const finished = createWorld({ titles: 0 });
  await finished.service.pause();
  expect(finished.runs).toEqual([]);

  const world = createWorld();
  world.database.query.mockRejectedValueOnce(new Error('connection lost'));
  await expect(world.service.pause()).rejects.toThrow('connection lost');
  await expect(world.service.getStatus()).resolves.toMatchObject({ status: 'waiting', reason: 'next_pass' });
});

test.each([
  ['unreachable', Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })],
  ['rate limited', failure('too many requests', 429)],
  ['rejecting the key', failure('unauthorized', 401)],
  ['failing', failure('server error', 503)],
])('a provider that is %s stops the pass at once and is tried again later', async (label, error) => {
  const world = createWorld();
  world.embedding.rebuildTextEmbedding.mockRejectedValue(error);
  await world.service.run();
  expect(world.embedding.rebuildTextEmbedding).toHaveBeenCalledTimes(1);
  await expect(world.service.getStatus()).resolves.toMatchObject({
    status: 'waiting', reason: 'retry_scheduled', lastError: error.message, skipped: 0, remaining: 3,
    retryAt: new Date(world.clock + 5 * 60 * 1000).toISOString() });

  await expect(world.service.run()).resolves.toEqual({ status: 'waiting', reason: 'retry_scheduled' });
  world.clock += 5 * 60 * 1000;
  await world.service.run();
  expect(world.embedding.rebuildTextEmbedding).toHaveBeenCalledTimes(2);
  await expect(world.service.getStatus()).resolves.toMatchObject({ retryAt: new Date(world.clock + 10 * 60 * 1000).toISOString() });
});

test('a title the provider rejects is skipped for hours while the others finish', async () => {
  const world = createWorld();
  const rebuild = world.embedding.rebuildTextEmbedding.getMockImplementation();
  world.embedding.rebuildTextEmbedding.mockImplementation(async (id) => {
    if (id === 1) throw failure('input too long', 400);
    return rebuild(id);
  });
  await expect(world.service.run()).resolves.toMatchObject({ processed: 2, remaining: 1 });
  await expect(world.service.getStatus()).resolves.toMatchObject({
    status: 'waiting', reason: 'titles_skipped', skipped: 1, lastError: 'input too long',
    retryAt: new Date(world.clock + 6 * HOUR).toISOString() });
  await world.service.run();
  expect(world.embedding.rebuildTextEmbedding).toHaveBeenCalledTimes(3);

  world.clock += 6 * HOUR;
  world.embedding.rebuildTextEmbedding.mockImplementation(rebuild);
  await expect(world.service.run()).resolves.toMatchObject({ status: 'completed', remaining: 0 });
});

test('three rejected titles in a row count as a provider problem', async () => {
  const world = createWorld({ titles: 10 });
  world.embedding.rebuildTextEmbedding.mockRejectedValue(failure('unusable answer'));
  await world.service.run();
  expect(world.embedding.rebuildTextEmbedding).toHaveBeenCalledTimes(3);
  await expect(world.service.getStatus()).resolves.toMatchObject({ reason: 'retry_scheduled', skipped: 3 });
});

test('retry now clears the delay and the skipped titles', async () => {
  const world = createWorld();
  const rebuild = world.embedding.rebuildTextEmbedding.getMockImplementation();
  world.embedding.rebuildTextEmbedding.mockRejectedValueOnce(failure('server error', 500)).mockImplementation(rebuild);
  await world.service.run();
  await world.service.resume();
  await expect(world.service.run()).resolves.toMatchObject({ status: 'completed', remaining: 0 });
});

test.each([
  ['provider_busy', 'EMBEDDING_PROVIDER_BUSY'],
  ['provider_unavailable', 'EMBEDDING_PROVIDER_OFFLINE'],
])('yields to other provider work without counting a failure: %s', async (reason, code) => {
  const world = createWorld();
  world.embedding.rebuildTextEmbedding.mockRejectedValue(Object.assign(new Error('not now'), { code }));
  if (reason === 'provider_unavailable') {
    world.embedding.rebuildTextEmbedding.mockImplementation(async () => {
      world.availability = 'cooldown';
      throw Object.assign(new Error('not now'), { code });
    });
  }
  await world.service.run();
  await expect(world.service.getStatus()).resolves.toMatchObject({ reason, lastError: null, retryAt: null, skipped: 0 });
});

test('titles removed or replaced meanwhile are not counted as updated', async () => {
  const world = createWorld();
  world.embedding.getEmbeddingSource.mockResolvedValueOnce(null);
  world.embedding.rebuildTextEmbedding.mockResolvedValueOnce({ stored: false });
  await expect(world.service.run()).resolves.toMatchObject({ processed: 1 });
});

test('turning similar-title search off during a pass ends it', async () => {
  const world = createWorld();
  world.embedding.rebuildTextEmbedding.mockResolvedValue(null);
  await expect(world.service.run()).resolves.toMatchObject({ status: 'progressed', processed: 0, remaining: 3 });
  expect(world.embedding.rebuildTextEmbedding).toHaveBeenCalledTimes(1);
});

test('concurrent starts share one pass, and the status shows it running', async () => {
  const world = createWorld();
  let release;
  const rebuild = world.embedding.rebuildTextEmbedding.getMockImplementation();
  world.embedding.rebuildTextEmbedding.mockImplementationOnce(async (id) => {
    await new Promise(resolve => { release = resolve; });
    return rebuild(id);
  });
  const first = world.service.run();
  expect(world.service.run()).toBe(first);
  while (!release) await setImmediatePromise();
  await expect(world.service.getStatus()).resolves.toMatchObject({ status: 'running', remaining: 3 });
  release();
  await first;
  expect(world.embedding.getOutdatedEmbeddingIds).toHaveBeenCalledTimes(1);
});

test('an unexpected failure never escapes, and an unreadable status says so', async () => {
  const world = createWorld();
  world.embedding.getOutdatedEmbeddingIds.mockRejectedValueOnce(new Error('connection lost'));
  await expect(world.service.run()).resolves.toEqual({ status: 'waiting', reason: 'unexpected_error' });
  expect(world.released).toBe(1);
  await expect(world.service.getStatus()).resolves.toMatchObject({ status: 'waiting', reason: 'unexpected_error' });

  world.embedding.getTextRebuildCounts.mockRejectedValueOnce(new Error('connection lost'));
  await expect(world.service.getStatus()).resolves.toMatchObject({ status: 'unknown' });
});
