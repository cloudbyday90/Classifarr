/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { registerPolicyReadRoutes } from '../routes/policiesRoutePolicyRead.mjs';

const POLICIES = [{ id: 1, library_id: 6, name: 'First' }, { id: 2, library_id: 7, name: 'Second' }];

function start(readThresholds) {
  const logger = { warn: jest.fn() };
  const query = jest.fn(async (sql) => (sql.includes('confidence_settings') ? readThresholds() : { rows: POLICIES }));
  const router = express.Router();
  registerPolicyReadRoutes(router, { db: { query }, logger });
  return { list: () => request(express().use(router)).get('/').expect(200), logger, query };
}

test('the list shows for every policy from which score it places without asking, read once', async () => {
  const { list, query } = start(() => ({ rows: [
    { library_id: 6, auto_classify_threshold: 80, prompt_threshold: 60, setting_value: '85', intent_version: null },
  ] }));
  const { body } = await list();
  expect(body.map(policy => [policy.name, policy.automatic_threshold])).toEqual([
    ['First', { policy: 80, settings: 85, automatic: 85, confirmation: 60, revision: null }], ['Second', null],
  ]);
  expect(query).toHaveBeenCalledTimes(2);
});

test('policies are still listed, with unknown thresholds, when those cannot be read', async () => {
  const { list, logger } = start(() => { throw new Error('invented outage'); });
  const { body } = await list();
  expect(body).toEqual(POLICIES.map(policy => ({ ...policy, automatic_threshold: null })));
  expect(logger.warn).toHaveBeenCalledTimes(1);
});
