/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import express from 'express';
import request from 'supertest';
import { jest } from '@jest/globals';

const applyPolicyNativeIntentChange = jest.fn();

jest.unstable_mockModule('../services/policyNativeIntentChangeService.mjs', () => ({
  POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS: {
    APPLIED: 'native_intent_change_applied',
    FAILED_ROLLED_BACK: 'native_intent_change_failed_rolled_back',
    BLOCKED_BY_TRANSACTION_BOUNDARY: 'native_intent_change_blocked_by_transaction_boundary',
    AUTHORIZATION_REJECTED: 'native_intent_change_authorization_rejected',
    STALE_REVISION: 'native_intent_change_stale_revision',
    IDEMPOTENCY_KEY_IN_PROGRESS: 'native_intent_change_idempotency_key_in_progress',
    IDEMPOTENCY_KEY_REUSED: 'native_intent_change_idempotency_key_reused',
    RETRYABLE: 'native_intent_change_retryable',
  },
  POLICY_NATIVE_INTENT_CHANGE_RESULT_RISK_IDS: {
    AUTOMATIC_THRESHOLD_BELOW_CONFIRMATION: 'automatic_threshold_below_confirmation',
  },
  applyPolicyNativeIntentChange,
}));

const { registerPolicyNativeIntentChangeRoutes } =
  await import('../routes/policiesRouteNativeIntentChange.mjs');
const { errorHandler } = await import('../middleware/errorHandler.mjs');

function createApp(user = { id: 7, role: 'admin' }) {
  const app = express();
  const router = express.Router();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  registerPolicyNativeIntentChangeRoutes(router, {
    db: { withTransaction: jest.fn() },
    logger: { info: jest.fn() },
  });
  app.use('/api/policies', router);
  app.use(errorHandler);
  return app;
}

function validRequest() {
  return {
    expected_revision: 3,
    change_commands: [{
      command_id: 'update_purpose',
      values: [{
        signal_type: 'genres',
        operator: 'require_any',
        values: { require_any: ['Animation'] },
      }],
    }],
  };
}

describe('native intent change route', () => {
  test('maps a proven fresh purpose refusal to fixed actionable 400 without exposing rule values', async () => {
    applyPolicyNativeIntentChange.mockResolvedValue({ statusId: 'native_intent_change_retryable',
      risks: [{ riskId: 'unsupported_purpose_declaration', message: 'must not expose this value' }] });
    const response = await request(createApp()).post('/api/policies/17/native-intent/changes')
      .set('Idempotency-Key', '"6fe3d170-9390-4ec5-95f7-42ad6f8ec777"').send(validRequest()).expect(400);
    expect(response.body.code).toBe('POLICY_PURPOSE_DECLARATION_UNSUPPORTED');
    expect(response.body.error).toContain('Use avoid rules for exclusions.');
    expect(JSON.stringify(response.body)).not.toContain('must not expose this value');
  });
  beforeEach(() => {
    applyPolicyNativeIntentChange.mockReset();
    applyPolicyNativeIntentChange.mockResolvedValue({
      statusId: 'native_intent_change_applied',
      policyId: 17,
      change: { applied: true },
    });
  });

  test('accepts only the revision and typed commands, never browser authority or legacy payload', async () => {
    const body = validRequest();
    await request(createApp())
      .post('/api/policies/17/native-intent/changes')
      .set('Idempotency-Key', '"6fe3d170-9390-4ec5-95f7-42ad6f8ec777"')
      .send(body)
      .expect(200);

    expect(applyPolicyNativeIntentChange).toHaveBeenCalledWith(expect.objectContaining({
      policyId: '17',
      expectedRevision: 3,
      actorId: 7,
      actorRole: 'admin',
      changeCommands: body.change_commands,
      idempotencyKey: '6fe3d170-9390-4ec5-95f7-42ad6f8ec777',
    }));
    expect(applyPolicyNativeIntentChange.mock.calls[0][0]).not.toHaveProperty('authorityState');
    expect(applyPolicyNativeIntentChange.mock.calls[0][0]).not.toHaveProperty('legacyPayload');

    await request(createApp())
      .post('/api/policies/17/native-intent/changes')
      .set('Idempotency-Key', '"6fe3d170-9390-4ec5-95f7-42ad6f8ec777"')
      .send({ ...body, authority_state: { currentRevision: 3 } })
      .expect(400);
  });

  test('says which value is the lowest when the new threshold is below the one for a confirmation', async () => {
    applyPolicyNativeIntentChange.mockResolvedValue({ statusId: 'native_intent_change_retryable',
      risks: [{ riskId: 'automatic_threshold_below_confirmation', message: 'It cannot be below 80.' }] });
    const { body } = await request(createApp()).post('/api/policies/17/native-intent/changes')
      .set('Idempotency-Key', '"6fe3d170-9390-4ec5-95f7-42ad6f8ec777"')
      .send({ expected_revision: 3, change_commands: [{ command_id: 'update_automatic_threshold', values: [75] }] }).expect(400);
    expect(body).toMatchObject({ code: 'POLICY_AUTOMATIC_THRESHOLD_BELOW_CONFIRMATION', error: 'It cannot be below 80.' });
  });

  test.each([[{ id: 8, role: 'user' }], [undefined]])('changes nothing for %j, who is not an administrator', async user => {
    const app = express().use(express.json()).use((req, _res, next) => { req.user = user; next(); });
    const router = express.Router();
    registerPolicyNativeIntentChangeRoutes(router, { db: {}, logger: { info: jest.fn() } });
    await request(app.use('/api/policies', router).use(errorHandler)).post('/api/policies/17/native-intent/changes')
      .set('Idempotency-Key', '"6fe3d170-9390-4ec5-95f7-42ad6f8ec777"')
      .send({ expected_revision: 3, change_commands: [{ command_id: 'update_automatic_threshold', values: [75] }] }).expect(403);
    expect(applyPolicyNativeIntentChange).not.toHaveBeenCalled();
  });

  test('rejects a missing idempotency key before invoking the mutation service', async () => {
    await request(createApp())
      .post('/api/policies/17/native-intent/changes')
      .send(validRequest())
      .expect(400)
      .expect(response => {
        expect(response.body.code).toBe('POLICY_NATIVE_INTENT_CHANGE_IDEMPOTENCY_KEY_REQUIRED');
      });

    expect(applyPolicyNativeIntentChange).not.toHaveBeenCalled();
  });
});
