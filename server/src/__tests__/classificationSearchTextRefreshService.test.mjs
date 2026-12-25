/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */

import { jest } from '@jest/globals';
import { createLoggerModuleMock, createMockModule } from './helpers/mockFactory.mjs';

jest.unstable_mockModule('../config/database.mjs', () =>
  createMockModule({ query: jest.fn(), DB_ADVISORY_LOCKS: { EMBEDDING_TEXT_REBUILD: 2031 } }));
jest.unstable_mockModule('../utils/logger.mjs', () => createLoggerModuleMock().module);

const { createClassificationSearchTextRefreshService, SEARCH_TEXT_RUN_TYPE } =
  await import('../services/classificationSearchTextRefreshService.mjs');

/** Rows 1..titles, all with older text, behind the statements the service sends. */
function createWorld({ titles = 450, run = null } = {}) {
  const world = {
    clock: 1_000_000, idle: true, permit: { allowed: true }, lockFree: true, released: 0, inReview: new Set(), pageError: null,
    outdated: new Set(Array.from({ length: titles }, (_, index) => index + 1)), pages: [], writes: 0,
    runs: run ? [{ id: 1, processed: 0, total: titles, error: null, complete: false, ...run }] : [], onPage: () => {},
  };
  world.database = {
    query: jest.fn(async (sql, params) => {
      if (sql.includes('INSERT INTO backfill_runs')) {
        world.runs.push({ id: 1, type: params[0], processed: 0, total: titles, error: null, complete: false });
        return { rows: [{ id: 1 }] };
      }
      if (sql.includes('SELECT id, processed')) return { rows: world.runs.map(row => ({ ...row })) };
      Object.assign(world.runs[0], sql.includes("status = 'completed'")
        ? { complete: true, processed: params[1], error: null } : { processed: params[1], error: params[2] });
      return { rows: [] };
    }),
    withTransaction: async work => work({ query: async (sql, params) => {
      if (!params) return world.pages.push(sql);
      if (world.pageError) throw world.pageError;
      const ids = Array.from({ length: titles }, (_, index) => index + 1).filter(id => id > params[0]).slice(0, params[1]);
      const outdated = ids.filter(id => world.outdated.has(id));
      const held = outdated.filter(id => world.inReview.has(id));
      const refreshed = outdated.filter(id => !world.inReview.has(id));
      refreshed.forEach(id => world.outdated.delete(id));
      world.writes += refreshed.length;
      world.onPage(world.pages.length);
      return { rows: [{ last_id: ids.at(-1) ?? null, checked: ids.length, refreshed: refreshed.length, in_review: held.length }] };
    } }),
    withSessionAdvisoryLock: jest.fn(async (key, work) => {
      if (!world.lockFree) return false;
      await work({ signal: null });
      return true;
    }),
  };
  world.admission = { tryAcquire: jest.fn(() => ({ ...world.permit, release: () => { world.released++; } })) };
  world.create = () => createClassificationSearchTextRefreshService({ database: world.database, admission: world.admission,
    detector: { isIdle: () => world.idle }, now: () => world.clock, logger: createLoggerModuleMock().logger });
  world.service = world.create();
  return world;
}

test('every title is checked in pages, then nothing runs again, also after a restart', async () => {
  const world = createWorld();
  await expect(world.service.run()).resolves.toEqual({ status: 'completed', refreshed: 450 });
  expect(world.pages).toEqual(Array(3).fill("SET LOCAL lock_timeout = '500ms'"));
  expect(world.runs).toEqual([expect.objectContaining({ type: SEARCH_TEXT_RUN_TYPE, complete: true, processed: 450 })]);
  expect(world.released).toBe(1);

  await expect(world.service.run()).resolves.toEqual({ status: 'completed', refreshed: 0 });
  const restarted = world.create();
  await expect(restarted.run()).resolves.toEqual({ status: 'completed', refreshed: 0 });
  await expect(restarted.getStatus()).resolves.toEqual({ status: 'complete', checked: 0, total: 0, lastError: null });
  expect(world.pages).toHaveLength(3);
  expect(SEARCH_TEXT_RUN_TYPE.length).toBeLessThanOrEqual(20);
});

test.each([
  ['the app becomes busy', world => { world.idle = false; }],
  ['it is stopped', world => world.service.stop()],
  ['its time is used up', world => { world.clock += 45_000; }],
])('a pass ends after the current page when %s, and the next one continues', async (_name, interrupt) => {
  const world = createWorld();
  world.onPage = pages => { if (pages === 1) interrupt(world); };
  await expect(world.service.run()).resolves.toEqual({ status: 'progressed', refreshed: 200 });
  await expect(world.service.getStatus()).resolves.toEqual({ status: 'waiting', checked: 200, total: 450, lastError: null });

  world.idle = true;
  await expect(world.service.run()).resolves.toEqual({ status: 'completed', refreshed: 250 });
  expect(world.writes).toBe(450);
});

test('a restart before the end reads the rows again but writes only older ones', async () => {
  const world = createWorld();
  world.onPage = pages => { if (pages === 1) world.idle = false; };
  await world.service.run();
  world.idle = true;
  world.onPage = () => {};
  await expect(world.create().run()).resolves.toEqual({ status: 'completed', refreshed: 250 });
  expect(world.runs).toHaveLength(1);
  expect(world.writes).toBe(450);
});

test('a title in an open review waits without holding back its page, and is refreshed later', async () => {
  const world = createWorld({ titles: 10 });
  world.inReview.add(4);
  await expect(world.service.run()).resolves.toEqual({ status: 'progressed', refreshed: 9 });
  expect([...world.outdated]).toEqual([4]);
  world.inReview.clear();
  await expect(world.service.run()).resolves.toEqual({ status: 'completed', refreshed: 1 });
  expect(world.runs[0]).toMatchObject({ processed: 10, complete: true });
});

test.each([
  ['the app is busy', world => { world.idle = false; }],
  ['resources are in use', world => { world.permit = { allowed: false, reason: 'busy' }; }],
  ['another process holds the lock', world => { world.lockFree = false; }],
])('nothing is read or written while %s', async (_name, block) => {
  const world = createWorld();
  block(world);
  await expect(world.service.run()).resolves.toEqual({ status: 'waiting' });
  expect(world.pages).toEqual([]);
  expect(world.runs).toEqual([]);
});

test('a row in use elsewhere is tried again in the next pass and is not an error', async () => {
  const world = createWorld({ titles: 3 });
  world.pageError = Object.assign(new Error('lock timeout'), { code: '55P03' });
  await expect(world.service.run()).resolves.toEqual({ status: 'waiting' });
  expect(world.runs[0].error).toBeNull();
  world.pageError = null;
  await expect(world.service.run()).resolves.toEqual({ status: 'completed', refreshed: 3 });
  expect(world.released).toBe(2);
});

test('an unexpected failure is shown and tried again after a delay', async () => {
  const world = createWorld({ titles: 3 });
  world.pageError = new Error('synthetic failure');
  await expect(world.service.run()).resolves.toEqual({ status: 'failed' });
  await expect(world.service.getStatus()).resolves.toMatchObject({ status: 'waiting', lastError: 'synthetic failure' });
  world.pageError = null;
  await expect(world.service.run()).resolves.toEqual({ status: 'waiting' });
  world.clock += 10 * 60 * 1000;
  await expect(world.service.run()).resolves.toEqual({ status: 'completed', refreshed: 3 });
  await expect(world.service.getStatus()).resolves.toMatchObject({ status: 'complete', lastError: null });
});

test('an unreadable status is reported as unknown', async () => {
  const world = createWorld();
  world.database.query.mockRejectedValue(new Error('database unavailable'));
  await expect(world.service.getStatus()).resolves.toEqual({ status: 'unknown', checked: 0, total: 0, lastError: null });
});
