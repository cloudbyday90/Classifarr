/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest, describe, it, expect } from '@jest/globals';
import { EventEmitter } from 'node:events';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import express from 'express';
import request from 'supertest';
import { createDatabaseModule } from '../config/database.mjs';
import {
  currentDatabaseOperation,
  databaseOperationMiddleware,
  runDatabaseOperation,
  UNKNOWN_DATABASE_OPERATION,
} from '../utils/databaseOperationContext.mjs';
import { createSchedulerTaskExecutionRunner } from '../services/schedulerTaskExecutionRunner.mjs';
import { QueueTaskProcessorService } from '../services/queueTaskProcessorService.mjs';
import { createMockLogger } from './helpers/mockFactory.mjs';

const SECRET_PARAMETER = 'synthetic-secret-parameter';
const slowResult = value => new Promise(resolve => { setTimeout(() => resolve(value), 25); });

function createDatabase(threshold) {
  const logger = createMockLogger();
  const client = { query: jest.fn(() => slowResult({ rows: [] })), release: jest.fn() };
  const pool = { query: jest.fn(), on: jest.fn(), connect: jest.fn().mockResolvedValue(client) };
  const environment = threshold === undefined ? {} : { POSTGRES_SLOW_QUERY_THRESHOLD_MS: threshold };
  const db = createDatabaseModule({ pgModule: { Pool: jest.fn(() => pool) }, loggerFactory: () => logger, environment });
  return { db, logger, client };
}

const slowQueryWarnings = logger => logger.warn.mock.calls.filter(([message]) => String(message).startsWith('[SLOW QUERY]'));

describe('slow-query threshold', () => {
  it.each(['-1', '0', '-250'])('%s disables slow-query warnings', async threshold => {
    const { db, logger, client } = createDatabase(threshold);
    await db.query('SELECT pg_sleep($1)', [SECRET_PARAMETER]);
    expect(client.query).toHaveBeenCalled();
    expect(slowQueryWarnings(logger)).toEqual([]);
  });

  it('a positive threshold warns once with the query prefix, timings and operation', async () => {
    const { db, logger } = createDatabase('1');
    await db.query(`SELECT ${'a'.repeat(200)} FROM synthetic WHERE value = $1`, [SECRET_PARAMETER]);
    const warnings = slowQueryWarnings(logger);
    expect(warnings).toHaveLength(1);
    const [message, meta, options] = warnings[0];
    expect(message).toMatch(/^\[SLOW QUERY\] operation=unknown total=\d+\.\d{2}ms poolWait=/);
    expect(message.split('— ')[1].length).toBeLessThanOrEqual(120);
    expect(meta).toEqual(expect.objectContaining({ operation: UNKNOWN_DATABASE_OPERATION, durationMs: expect.any(Number) }));
    expect(options).toEqual({ skipDbPersist: true });
    expect(JSON.stringify(warnings)).not.toContain(SECRET_PARAMETER);
  });

  it.each([[undefined], ['not-a-number'], ['']])('threshold %p falls back to the 500 ms default', async threshold => {
    const { db, logger } = createDatabase(threshold);
    await db.query('SELECT 1');
    expect(slowQueryWarnings(logger)).toEqual([]);
  });

  // parseInt would read these as 0 (disabled) or as 1 or 5 ms; only whole numbers count.
  it.each([
    ['0.5', 600, true], ['0x10', 600, true], ['0abc', 600, true],
    ['1.9', 300, false], ['5e2', 300, false], [' 250 ', 300, true], ['250', 200, false],
  ])('threshold %p with a %i ms query warns: %s', async (threshold, durationMs, warns) => {
    let now = 0n;
    const clock = jest.spyOn(process.hrtime, 'bigint').mockImplementation(() => now);
    try {
      const { db, logger, client } = createDatabase(threshold);
      client.query.mockImplementation(async () => { now += BigInt(durationMs) * 1_000_000n; return { rows: [] }; });
      await db.query('SELECT 1');
      expect(slowQueryWarnings(logger)).toHaveLength(warns ? 1 : 0);
    } finally {
      clock.mockRestore();
    }
  });
});

describe('slow-query operation label', () => {
  it('names the operation that issued the query', async () => {
    const { db, logger } = createDatabase('1');
    await runDatabaseOperation('scheduler:gap-analysis', () => db.query('SELECT 1'));
    const [[message, meta]] = slowQueryWarnings(logger);
    expect(message).toContain('operation=scheduler:gap-analysis ');
    expect(meta.operation).toBe('scheduler:gap-analysis');
  });

  it('uses the innermost active operation and falls back once it finishes', async () => {
    const seen = [];
    let leaked;
    await runDatabaseOperation('scheduler:outer', async () => {
      await runDatabaseOperation('queue:metadata_enrichment', async () => {
        seen.push(currentDatabaseOperation());
        leaked = new Promise(resolve => { setTimeout(() => resolve(currentDatabaseOperation()), 5); });
      });
      seen.push(await leaked);
    });
    seen.push(currentDatabaseOperation());
    expect(seen).toEqual(['queue:metadata_enrichment', 'scheduler:outer', UNKNOWN_DATABASE_OPERATION]);
  });

  it('reports unknown instead of failing when a label cannot be read', async () => {
    const req = { method: 'GET', baseUrl: '/api', get route() { throw new Error('broken'); } };
    let label;
    databaseOperationMiddleware(req, {}, () => { label = currentDatabaseOperation(); });
    expect(label).toBe(UNKNOWN_DATABASE_OPERATION);
    await runDatabaseOperation('bad\u0000\u001blabel', async () => { label = currentDatabaseOperation(); });
    expect(label).toBe('badlabel');
  });

  it('labels HTTP queries with the method and route pattern, never the URL', async () => {
    const app = express();
    app.use(express.json());
    app.use(databaseOperationMiddleware);
    const router = express.Router();
    router.use((req, _res, next) => { req.middlewareOperation = currentDatabaseOperation(); next(); });
    router.post('/items/:id', async (req, res) => {
      await new Promise(resolve => { setTimeout(resolve, 5); });
      res.json({ middleware: req.middlewareOperation, handler: currentDatabaseOperation() });
    });
    app.use('/api/library', router);
    const response = await request(app).post(`/api/library/items/42?token=${SECRET_PARAMETER}`).send({ value: SECRET_PARAMETER });
    expect(response.body).toEqual({ middleware: 'http:POST /api/library (middleware)', handler: 'http:POST /api/library/items/:id' });
  });

  it('releases the request once the response closes, even if work outlives it', async () => {
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc');
    const res = new EventEmitter();
    let reference, timer, label;
    (() => {
      const req = { method: 'GET', baseUrl: '/api', route: { path: '/items' } };
      reference = new WeakRef(req);
      databaseOperationMiddleware(req, res, () => {
        label = currentDatabaseOperation();
        timer = setTimeout(() => {}, 60_000);
      });
    })();
    try {
      expect(label).toBe('http:GET /api/items');
      res.emit('close');
      await new Promise(resolve => { setImmediate(resolve); });
      gc();
      await new Promise(resolve => { setImmediate(resolve); });
      expect(reference.deref()).toBeUndefined();
    } finally {
      clearTimeout(timer);
    }
  });

  it('labels scheduled task queries with the task name', async () => {
    const runner = createSchedulerTaskExecutionRunner({ withSessionAdvisoryLock: jest.fn(), logger: createMockLogger() });
    let label;
    await runner.run({ name: 'gap-analysis', handler: async () => { label = currentDatabaseOperation(); }, quiet: true });
    expect(label).toBe('scheduler:gap-analysis');
  });

  it('labels queue task queries with the task type', async () => {
    let label;
    await QueueTaskProcessorService.prototype.processTask.call({ logger: createMockLogger(),
      processRatingNormalization: async () => { label = currentDatabaseOperation(); } },
    { id: 5, task_type: 'rating_normalization', attempts: 0, max_attempts: 3, payload: { itemId: SECRET_PARAMETER } });
    expect(label).toBe('queue:rating_normalization');
  });
});
