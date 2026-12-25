/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest, describe, test, expect } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { createQueueRouter } from '../routes/queueRouteShared.mjs';
import { readLibraryEvaluationSummary } from '../services/libraryEvaluationSummary.mjs';
import { createInventoryRepresentativeShadow } from '../services/inventoryRepresentativeShadow.mjs';

const UNAVAILABLE = { version: 'library_evaluation_summary_v2', status: 'unavailable', routingAffected: false };
const status = (counts = {}) => {
  const value = createInventoryRepresentativeShadow().read();
  Object.assign(value.counts, counts);
  return value;
};

function appFor(readRepresentativeShadow, role = 'admin') {
  const app = express();
  const getLiveStats = jest.fn(async () => ({ queue: { pending: 2 }, libraryEvaluation: 'untrusted' }));
  app.use('/api/queue', createQueueRouter({
    express, queueService: { getLiveStats }, logger: {}, readRepresentativeShadow,
    authenticateTokenOrApiKey: (req, res, next) => {
      if (!req.headers.authorization) return res.sendStatus(401);
      req.user = role ? { role } : undefined;
      next();
    },
    requireReadWrite: () => { throw new Error('Status must never request write authority'); },
  }));
  const read = path => request(app).get(path ?? '/api/queue/live-stats').set('Authorization', 'test');
  return { app, getLiveStats, read };
}

describe('library evaluation summary', () => {
  test('returns only the bounded comparison counts and never changes its source', () => {
    const source = status({ agrees: 2, initialization_sensitive: 3, partial_agrees: 4, partial_disagrees: 1, incomplete_profiles: 6 });
    source.privateText = 'PRIVATE title'; source.counts.secret = 'PRIVATE vector'; source.latency.secret = 'PRIVATE timing';

    const result = readLibraryEvaluationSummary(() => source);

    expect(Object.keys(result)).toEqual(['version', 'status', 'routingAffected', 'representative']);
    expect(result).toMatchObject({ status: 'available', routingAffected: false, representative: {
      version: 'inventory_representative_shadow_v4', counts: { agrees: 2, initialization_sensitive: 3,
        partial_agrees: 4, partial_disagrees: 1, incomplete_profiles: 6 } } });
    expect(result.representative.counts).not.toHaveProperty('unstable_profiles');
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
    result.representative.counts.agrees = 9;
    expect(source.counts.agrees).toBe(2);
  });

  test.each([
    value => { value.version = 'future'; }, value => { value.routingAffected = true; },
    value => { value.version = 'inventory_representative_shadow_v1'; },
    value => { delete value.counts.initialization_sensitive; }, value => { value.counts.tied_destinations = 0.5; },
    value => { delete value.counts.partial_agrees; }, value => { value.counts.partial_disagrees = -1; },
    value => { value.counts.incomplete_profiles = 1_000_001; },
    value => { value.status = 'unavailable'; }, value => { value.pending = 33; },
    value => { value.counts.agrees = -1; }, value => { value.counts = null; },
    value => { value.latency.under_1ms = Infinity; }, value => { value.latency = null; },
  ])('says unavailable instead of showing invalid counts', mutate => {
    const source = status(); mutate(source);
    expect(readLibraryEvaluationSummary(() => source)).toEqual(UNAVAILABLE);
  });

  test.each([
    ['no comparison is running', () => null], ['the reader is missing', null],
    ['the reader fails', () => { throw new Error('private failure'); }],
  ])('says unavailable when %s', (_name, read) => {
    expect(readLibraryEvaluationSummary(read)).toEqual(UNAVAILABLE);
  });
});

describe('live stats evaluation boundary', () => {
  test('authenticates before reading either source', async () => {
    const readShadow = jest.fn();
    const { app, getLiveStats } = appFor(readShadow);
    await request(app).get('/api/queue/live-stats').expect(401);
    expect(readShadow).not.toHaveBeenCalled();
    expect(getLiveStats).not.toHaveBeenCalled();
  });

  test.each(['viewer', 'user', 'Admin', null])('omits the aggregate and does not read it for role %s', async role => {
    const readShadow = jest.fn();
    const response = await appFor(readShadow, role).read('/api/queue/live-stats?role=admin').expect(200);
    expect(response.body).toEqual({ queue: { pending: 2 } });
    expect(readShadow).not.toHaveBeenCalled();
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers.vary).toContain('Authorization');
  });

  test('reads the current comparison on every administrator refresh', async () => {
    let agrees = 1;
    const readShadow = jest.fn(() => status({ agrees }));
    const { read } = appFor(readShadow);
    const count = async () => (await read().expect(200)).body.libraryEvaluation.representative.counts.agrees;
    expect(await count()).toBe(1);
    agrees = 2;
    expect(await count()).toBe(2);
    agrees = 0;
    expect(await count()).toBe(0);
    expect(readShadow).toHaveBeenCalledTimes(3);
  });

  test('keeps operational stats available when evaluation status fails', async () => {
    const { body } = await appFor(() => { throw new Error('private'); }).read().expect(200);
    expect(body).toEqual({ queue: { pending: 2 }, libraryEvaluation: UNAVAILABLE });
  });
});
