/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import {
  NATIVE_INTENT_RECONCILIATION_FAILURE_CAUSE_FIELD,
  NATIVE_INTENT_RECONCILIATION_FAILURE_STAGE_IDS,
  buildNativeIntentReconciliationFailureAttribution,
  createNativeIntentReconciliationStageError,
  runNativeIntentReconciliationStage,
} from '../../services/nativeIntentReconciliationFailureAttribution.mjs';
import {
  classifyErrorFailureCategory,
} from '../../services/nativeIntentReconciliationControlContract.mjs';

describe('nativeIntentReconciliationFailureAttribution', () => {
  test('keeps a stable schema category and stage without exposing error text', async () => {
    const failure = new Error('password=do-not-store host=internal.example');
    failure.code = '42P01';

    await expect(runNativeIntentReconciliationStage({
      stageId: NATIVE_INTENT_RECONCILIATION_FAILURE_STAGE_IDS.CANDIDATE_INPUT_LOAD,
      execute: async () => { throw failure; },
    })).rejects.toMatchObject({
      name: 'NativeIntentReconciliationExecutionStageError',
      code: '42P01',
      nativeIntentReconciliationFailureStageId: 'candidate_input_load',
    });

    let attributedError;
    try {
      await runNativeIntentReconciliationStage({
        stageId: NATIVE_INTENT_RECONCILIATION_FAILURE_STAGE_IDS.CANDIDATE_INPUT_LOAD,
        execute: async () => { throw failure; },
      });
    } catch (error) {
      attributedError = error;
    }

    const attribution = buildNativeIntentReconciliationFailureAttribution(attributedError);

    expect(attribution).toEqual({
      stageId: 'candidate_input_load',
      reasonId: 'reconciliation_candidate_input_load_failed',
      categoryId: 'schema_incompatible',
      systemFailureCategory: 'schema_incompatible',
      causeId: 'database_schema',
      rawPayloadExposed: false,
    });
    expect(JSON.stringify(attribution)).not.toContain('password');
    expect(attributedError.message).toBe('Native intent reconciliation execution stage failed');
  });

  test('keeps an unclassified error bounded at the orchestration stage', () => {
    const attribution = buildNativeIntentReconciliationFailureAttribution(
      new Error('api_key=do-not-store'),
    );

    expect(attribution).toEqual({
      stageId: 'execution_orchestration',
      reasonId: 'reconciliation_execution_orchestration_failed',
      categoryId: 'unexpected_execution_failure',
      systemFailureCategory: null,
      causeId: 'unclassified',
      rawPayloadExposed: false,
    });
    expect(JSON.stringify(attribution)).not.toContain('api_key');
  });

  test('stores a bounded cause on the stage error without copying the source message', () => {
    const source = new Error('timeout exceeded when trying to connect');
    const attributedError = createNativeIntentReconciliationStageError({
      stageId: NATIVE_INTENT_RECONCILIATION_FAILURE_STAGE_IDS.LIFECYCLE_ELIGIBILITY,
      error: source,
    });

    expect(NATIVE_INTENT_RECONCILIATION_FAILURE_CAUSE_FIELD)
      .toBe('nativeIntentReconciliationFailureCauseId');
    expect(Object.hasOwn(attributedError, NATIVE_INTENT_RECONCILIATION_FAILURE_CAUSE_FIELD))
      .toBe(true);
    expect(attributedError[NATIVE_INTENT_RECONCILIATION_FAILURE_CAUSE_FIELD])
      .toBe('database_pool_acquire_timeout');
    expect(attributedError.name).toBe('NativeIntentReconciliationExecutionStageError');
    expect(attributedError.message).toBe('Native intent reconciliation execution stage failed');
    expect(attributedError).not.toHaveProperty('cause');
    expect(attributedError.code).toBeUndefined();
  });

  test('classifies a codeless pool timeout at lifecycle eligibility as transient', async () => {
    const attributedError = await stageFailure(
      NATIVE_INTENT_RECONCILIATION_FAILURE_STAGE_IDS.LIFECYCLE_ELIGIBILITY,
      new Error('timeout exceeded when trying to connect'),
    );

    const attribution = buildNativeIntentReconciliationFailureAttribution(attributedError);

    expect(attribution).toEqual({
      stageId: 'lifecycle_eligibility',
      reasonId: 'reconciliation_lifecycle_eligibility_failed',
      categoryId: 'transient_database',
      systemFailureCategory: 'transient_database',
      causeId: 'database_pool_acquire_timeout',
      rawPayloadExposed: false,
    });
    expect(classifyErrorFailureCategory(attributedError)).toBe('transient_database');
    expect(JSON.stringify(attribution)).not.toContain('timeout exceeded');
  });

  test.each([
    ['Connection terminated due to connection timeout', undefined, 'database_connect_timeout'],
    ['Connection terminated unexpectedly', undefined, 'database_connection_terminated'],
    ['terminating connection due to administrator command', '57P01', 'database_shutdown'],
    ['the database system is starting up', '57P03', 'database_shutdown'],
    ['sorry, too many clients already', '53300', 'database_capacity'],
    ['getaddrinfo ENOTFOUND db.internal', 'ENOTFOUND', 'database_connection'],
    ['getaddrinfo EAI_AGAIN db.internal', 'EAI_AGAIN', 'database_connection'],
    ['database_connection_lost', undefined, 'database_connection'],
  ])('promotes "%s" to transient_database with its cause', async (message, code, causeId) => {
    const source = new Error(message);
    if (code) source.code = code;

    const attribution = buildNativeIntentReconciliationFailureAttribution(await stageFailure(
      NATIVE_INTENT_RECONCILIATION_FAILURE_STAGE_IDS.LIFECYCLE_ELIGIBILITY,
      source,
    ));

    expect(attribution).toMatchObject({
      categoryId: 'transient_database',
      systemFailureCategory: 'transient_database',
      causeId,
    });
    expect(JSON.stringify(attribution)).not.toContain(message);
  });

  test.each([
    ['canceling statement due to statement timeout', '57014', null, 'database_query_cancelled'],
    ['permission denied for table secret_table', '42501', null, 'database_permission'],
    ['x is not a function', null, 'TypeError', 'internal_type_error'],
    ['Query read timeout', null, null, 'database_query_read_timeout'],
    ['database_lock_scope_closed', null, null, 'database_lock_scope_closed'],
    ['unknown private failure', null, null, 'unclassified'],
  ])('keeps "%s" unexpected with its cause', async (message, code, type, causeId) => {
    const source = type === 'TypeError' ? new TypeError(message) : new Error(message);
    if (code) source.code = code;

    const attributedError = await stageFailure(
      NATIVE_INTENT_RECONCILIATION_FAILURE_STAGE_IDS.LIFECYCLE_ELIGIBILITY,
      source,
    );
    const attribution = buildNativeIntentReconciliationFailureAttribution(attributedError);

    expect(attribution).toMatchObject({
      categoryId: 'unexpected_execution_failure',
      systemFailureCategory: null,
      causeId,
    });
    expect(attributedError).not.toHaveProperty('failureCategory');
    // The lock-scope sentinel message is itself a fixed internal ID.
    if (message !== causeId) {
      expect(JSON.stringify(attribution)).not.toContain(message);
    }
  });

  test('keeps schema failures schema_incompatible', async () => {
    const source = new Error('relation "secret" does not exist');
    source.code = '42P01';

    const attribution = buildNativeIntentReconciliationFailureAttribution(await stageFailure(
      NATIVE_INTENT_RECONCILIATION_FAILURE_STAGE_IDS.LIFECYCLE_ELIGIBILITY,
      source,
    ));

    expect(attribution).toMatchObject({
      categoryId: 'schema_incompatible',
      systemFailureCategory: 'schema_incompatible',
      causeId: 'database_schema',
    });
  });

  test('does not override an explicit incoming system category', async () => {
    const source = new Error('timeout exceeded when trying to connect');
    source.failureCategory = 'native_authority_integrity_failed';

    const attributedError = await stageFailure(
      NATIVE_INTENT_RECONCILIATION_FAILURE_STAGE_IDS.LIFECYCLE_ELIGIBILITY,
      source,
    );

    expect(attributedError.failureCategory).toBe('native_authority_integrity_failed');
    expect(buildNativeIntentReconciliationFailureAttribution(attributedError)).toMatchObject({
      categoryId: 'native_authority_integrity_failed',
      systemFailureCategory: 'native_authority_integrity_failed',
      causeId: 'database_pool_acquire_timeout',
    });
  });

  test('re-normalizes a tampered cause at the attribution boundary', () => {
    const attributedError = createNativeIntentReconciliationStageError({
      stageId: NATIVE_INTENT_RECONCILIATION_FAILURE_STAGE_IDS.CANDIDATE_INPUT_LOAD,
      error: new Error('private'),
    });
    attributedError[NATIVE_INTENT_RECONCILIATION_FAILURE_CAUSE_FIELD] = 'password=secret';

    expect(buildNativeIntentReconciliationFailureAttribution(attributedError).causeId)
      .toBe('unclassified');
  });
});

async function stageFailure(stageId, source) {
  try {
    await runNativeIntentReconciliationStage({
      stageId,
      execute: async () => { throw source; },
    });
  } catch (error) {
    return error;
  }
  throw new Error('expected stage failure');
}
