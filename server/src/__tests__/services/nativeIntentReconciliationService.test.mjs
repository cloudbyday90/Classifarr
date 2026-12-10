/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { jest } from '@jest/globals';
import {
  NATIVE_INTENT_RECONCILIATION_BATCH_SIZE,
  NATIVE_INTENT_RECONCILIATION_MAX_ELAPSED_MS,
  NativeIntentReconciliationService,
} from '../../services/nativeIntentReconciliationService.mjs';
import {
  NativeIntentReconciliationExecutionService,
} from '../../services/nativeIntentReconciliationExecutionService.mjs';
import {
  runNativeIntentReconciliationStage,
} from '../../services/nativeIntentReconciliationFailureAttribution.mjs';
import {
  NATIVE_INTENT_RECONCILIATION_ALERT_FAILURE_STAGE_FIELD,
  NATIVE_INTENT_RECONCILIATION_ALERT_FAILURE_STAGE_IDS,
} from '../../services/nativeIntentReconciliationAlertFailureAttribution.mjs';

function readyControlService() {
  return {
    getExecutionEligibility: jest.fn().mockResolvedValue({
      allowed: true,
      control: {
        automationEnabled: true,
        circuitState: 'closed',
        rawPayloadExposed: false,
      },
    }),
    recordExecutionResult: jest.fn().mockResolvedValue({
      changed: false,
      control: {
        automationEnabled: true,
        circuitState: 'closed',
        rawPayloadExposed: false,
      },
    }),
    recordExecutionError: jest.fn().mockResolvedValue({ changed: false }),
  };
}

function quietAlertService() {
  return {
    evaluateAndNotify: jest.fn().mockResolvedValue({
      statusId: 'evaluated',
      notificationCount: 0,
      firingAlertTypeIds: [],
      rawPayloadExposed: false,
    }),
  };
}

describe('NativeIntentReconciliationService', () => {
  test('uses a fixed unconverted-only batch and returns compact execution evidence', async () => {
    const dbClient = { query: jest.fn() };
    const runApplyGate = jest.fn().mockResolvedValue({
      statusId: 'applied',
      applied: true,
      readyPolicyIds: [18, 19],
      appliedPolicyCount: 2,
      alreadyConvertedCount: 0,
      results: [{ policyId: 18, sensitivePayload: 'must not escape' }],
      operatorErrorIds: [],
    });
    const logger = { info: jest.fn(), error: jest.fn() };
    const ledgerService = {
      record: jest.fn().mockResolvedValue({
        statusId: 'persisted',
        runId: 44,
        rawPayloadExposed: false,
      }),
    };
    const service = new NativeIntentReconciliationService({
      dbClient,
      runApplyGate,
      ledgerService,
      controlService: readyControlService(),
      alertService: quietAlertService(),
      now: () => new Date('2026-07-15T12:00:00.000Z'),
      runtimeProvenanceProvider: () => ({
        appVersion: '0.47.5-c.beta',
        buildRevision: 'a0b1c2d3e4f5678901234567890abcdef1234567',
      }),
      loggerInstance: logger,
    });

    const result = await service.run();

    expect(runApplyGate).toHaveBeenCalledWith(expect.objectContaining({
      dbClient,
      maxPolicies: NATIVE_INTENT_RECONCILIATION_BATCH_SIZE,
      action: expect.objectContaining({
        actorSourceId: 'native_intent_reconciliation',
        reasonCode: 'native_intent_reconciliation',
      }),
      executionDeadlineAt: '2026-07-15T12:00:20.000Z',
    }));
    expect(result).toEqual(expect.objectContaining({
      statusId: 'applied',
      applied: true,
      scope: expect.objectContaining({
        batchSize: NATIVE_INTENT_RECONCILIATION_BATCH_SIZE,
        maxElapsedMs: NATIVE_INTENT_RECONCILIATION_MAX_ELAPSED_MS,
        currentStateOnly: true,
        unconvertedOnly: true,
        respectsActiveReversionHolds: true,
      }),
      counts: {
        attemptedPolicyCount: 2,
        appliedPolicyCount: 2,
        alreadyConvertedCount: 0,
      },
      runtime: {
        appVersion: '0.47.5-c.beta',
        buildRevision: 'a0b1c2d3e4f5678901234567890abcdef1234567',
        rawPayloadExposed: false,
      },
    }));
    expect(result).not.toHaveProperty('results');
    expect(JSON.stringify(result)).not.toContain('must not escape');
    expect(ledgerService.record).toHaveBeenCalledWith(expect.objectContaining({
      applyGate: expect.objectContaining({ statusId: 'applied' }),
      startedAt: '2026-07-15T12:00:00.000Z',
      finishedAt: expect.any(String),
      runtimeProvenance: {
        appVersion: '0.47.5-c.beta',
        buildRevision: 'a0b1c2d3e4f5678901234567890abcdef1234567',
        rawPayloadExposed: false,
      },
    }));
    expect(logger.info).toHaveBeenCalledWith(
      'Native intent reconciliation completed',
      expect.objectContaining({ statusId: 'applied' }),
    );
  });

  test('records a sanitized, correlated failed run when the conversion gate throws', async () => {
    const logger = { info: jest.fn(), error: jest.fn() };
    const ledgerService = {
      record: jest.fn().mockResolvedValue({
        statusId: 'persisted',
        runId: 45,
        rawPayloadExposed: false,
      }),
    };
    const failure = new Error('database password should not be exposed');
    failure.code = '42P01';
    const service = new NativeIntentReconciliationService({
      runApplyGate: jest.fn().mockRejectedValue(failure),
      ledgerService,
      controlService: readyControlService(),
      alertService: quietAlertService(),
      now: () => new Date('2026-07-15T12:00:00.000Z'),
      loggerInstance: logger,
    });

    const result = await service.run();

    expect(result).toEqual(expect.objectContaining({
      statusId: 'failed',
      applied: false,
      operatorErrorIds: ['reconciliation_execution_orchestration_failed'],
      correlationId: expect.stringMatching(/^[0-9a-f-]{36}$/u),
      failure: {
        stageId: 'execution_orchestration',
        reasonId: 'reconciliation_execution_orchestration_failed',
        categoryId: 'schema_incompatible',
        systemFailureCategory: 'schema_incompatible',
        causeId: 'unclassified',
        rawPayloadExposed: false,
      },
      ledger: expect.objectContaining({ statusId: 'persisted', runId: 45 }),
    }));
    expect(JSON.stringify(result)).not.toContain('password');
    expect(logger.error).toHaveBeenCalledWith(
      'Native intent reconciliation failed',
      expect.objectContaining({
        correlationId: result.correlationId,
        statusId: 'failed',
        failureStageId: 'execution_orchestration',
        failureReasonId: 'reconciliation_execution_orchestration_failed',
        failureCategory: 'schema_incompatible',
        ledgerStatusId: 'persisted',
        rawPayloadExposed: false,
      }),
      { persistStack: false },
    );
    expect(ledgerService.record).toHaveBeenCalledWith(expect.objectContaining({
      applyGate: expect.objectContaining({
        statusId: 'failed',
        operatorErrorIds: ['reconciliation_execution_orchestration_failed'],
      }),
      runKey: result.correlationId,
    }));
  });

  test('attributes operational-control failure before the execution gate starts', async () => {
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const controlService = readyControlService();
    const failure = new Error('connection password must not escape');
    failure.code = 'ETIMEDOUT';
    controlService.getExecutionEligibility.mockRejectedValue(failure);
    const runApplyGate = jest.fn();
    const service = new NativeIntentReconciliationService({
      runApplyGate,
      controlService,
      ledgerService: { record: jest.fn().mockResolvedValue({ statusId: 'persisted' }) },
      now: () => new Date('2026-07-15T12:00:00.000Z'),
      alertService: quietAlertService(),
      loggerInstance: logger,
    });

    const result = await service.run();

    expect(runApplyGate).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      statusId: 'failed',
      failure: {
        stageId: 'control_eligibility',
        reasonId: 'reconciliation_control_eligibility_failed',
        categoryId: 'transient_database',
        systemFailureCategory: 'transient_database',
        causeId: 'database_connection',
      },
    });
    expect(JSON.stringify(result)).not.toContain('password');
    expect(logger.warn).toHaveBeenCalledWith(
      'Native intent reconciliation failed',
      expect.objectContaining({
        failureStageId: 'control_eligibility',
        failureCategory: 'transient_database',
        failureCauseId: 'database_connection',
      }),
      { persistStack: false },
    );
    expect(logger.error).not.toHaveBeenCalled();
  });

  test('records a classified, correlated failed run when the restore-gate read cannot get a connection', async () => {
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const controlService = readyControlService();
    const ledgerService = {
      record: jest.fn().mockResolvedValue({ statusId: 'persisted', runId: 46, rawPayloadExposed: false }),
    };
    const loadCandidateInputs = jest.fn();
    const executionService = new NativeIntentReconciliationExecutionService({
      dbClient: {},
      lifecycleService: {
        getExecutionEligibility: jest.fn().mockRejectedValue(
          new Error('timeout exceeded when trying to connect'),
        ),
      },
      stateService: { plan: jest.fn(), persist: jest.fn(), resolveApplyOutcomes: jest.fn() },
      loadCandidateInputs,
      profileService: { generateProfile: jest.fn() },
      loggerInstance: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    });
    const service = new NativeIntentReconciliationService({
      dbClient: {},
      runApplyGate: executionService.run.bind(executionService),
      ledgerService,
      controlService,
      alertService: quietAlertService(),
      now: () => new Date('2026-07-15T12:00:00.000Z'),
      loggerInstance: logger,
    });

    const result = await service.run();

    expect(loadCandidateInputs).not.toHaveBeenCalled();
    expect(result).toEqual(expect.objectContaining({
      statusId: 'failed',
      applied: false,
      operatorErrorIds: ['reconciliation_lifecycle_eligibility_failed'],
      failure: {
        stageId: 'lifecycle_eligibility',
        reasonId: 'reconciliation_lifecycle_eligibility_failed',
        categoryId: 'transient_database',
        systemFailureCategory: 'transient_database',
        causeId: 'database_pool_acquire_timeout',
        rawPayloadExposed: false,
      },
    }));
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      'Native intent reconciliation failed',
      {
        correlationId: result.correlationId,
        statusId: 'failed',
        failureStageId: 'lifecycle_eligibility',
        failureReasonId: 'reconciliation_lifecycle_eligibility_failed',
        failureCategory: 'transient_database',
        systemFailureCategory: 'transient_database',
        failureCauseId: 'database_pool_acquire_timeout',
        ledgerStatusId: 'persisted',
        runtime: expect.any(Object),
        rawPayloadExposed: false,
      },
      { persistStack: false },
    );
    expect(logger.error).not.toHaveBeenCalled();
    expect(ledgerService.record).toHaveBeenCalledTimes(1);
    expect(ledgerService.record).toHaveBeenCalledWith(expect.objectContaining({
      applyGate: expect.objectContaining({
        statusId: 'failed',
        operatorErrorIds: ['reconciliation_lifecycle_eligibility_failed'],
      }),
      runKey: result.correlationId,
    }));
    expect(controlService.recordExecutionError).toHaveBeenCalledTimes(1);
    expect(controlService.recordExecutionError).toHaveBeenCalledWith(expect.objectContaining({
      error: expect.objectContaining({ failureCategory: 'transient_database' }),
    }));
    expect(controlService.recordExecutionResult).not.toHaveBeenCalled();
    const serialized = JSON.stringify({ result, logged: logger.warn.mock.calls });
    expect(serialized).not.toContain('timeout exceeded');
  });

  test.each([
    ['a transient failure after the first write', 'state_initial_persist', 'ECONNRESET', null],
    ['a transient failure during conversion', 'conversion_apply', 'ECONNRESET', null],
    ['a cancelled read before any write', 'lifecycle_eligibility', '57014', null],
    ['a schema failure before any write', 'candidate_input_load', '42P01', null],
    ['an unknown failure before any write', 'control_eligibility', null, 'private failure'],
  ])('keeps ERROR for %s', async (_label, stageId, code, message) => {
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const source = new Error(message || 'private driver detail');
    if (code) source.code = code;
    const service = new NativeIntentReconciliationService({
      runApplyGate: () => runNativeIntentReconciliationStage({
        stageId,
        execute: async () => { throw source; },
      }),
      ledgerService: { record: jest.fn().mockResolvedValue({ statusId: 'persisted' }) },
      controlService: readyControlService(),
      alertService: quietAlertService(),
      now: () => new Date('2026-07-15T12:00:00.000Z'),
      loggerInstance: logger,
    });

    await service.run();

    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      'Native intent reconciliation failed',
      expect.objectContaining({ failureStageId: stageId }),
      { persistStack: false },
    );
  });

  test('does not re-label a committed conversion as failed when the ledger write fails', async () => {
    const logger = { info: jest.fn(), error: jest.fn() };
    const service = new NativeIntentReconciliationService({
      runApplyGate: jest.fn().mockResolvedValue({
        statusId: 'applied',
        applied: true,
        readyPolicyIds: [18],
        appliedPolicyCount: 1,
      }),
      ledgerService: {
        record: jest.fn().mockRejectedValue(new Error('sensitive storage details')),
      },
      controlService: readyControlService(),
      alertService: quietAlertService(),
      now: () => new Date('2026-07-15T12:00:00.000Z'),
      loggerInstance: logger,
    });

    const result = await service.run();

    expect(result).toMatchObject({
      statusId: 'applied',
      applied: true,
      ledger: {
        statusId: 'failed',
        reasonId: 'ledger_write_failed',
        rawPayloadExposed: false,
      },
    });
    expect(JSON.stringify(result)).not.toContain('sensitive storage details');
    expect(logger.error).toHaveBeenCalledWith(
      'Native intent reconciliation ledger write failed',
      expect.objectContaining({
        statusId: 'applied',
        failureCategory: 'ledger_write',
        rawPayloadExposed: false,
      }),
      { persistStack: false },
    );
  });

  test('does not re-label a committed conversion when circuit state recording fails', async () => {
    const logger = { info: jest.fn(), error: jest.fn() };
    const controlService = readyControlService();
    controlService.recordExecutionResult.mockRejectedValue(
      new Error('control storage details must not escape'),
    );
    const service = new NativeIntentReconciliationService({
      runApplyGate: jest.fn().mockResolvedValue({
        statusId: 'applied',
        applied: true,
        readyPolicyIds: [18],
        appliedPolicyCount: 1,
      }),
      ledgerService: { record: jest.fn().mockResolvedValue({ statusId: 'persisted' }) },
      controlService,
      alertService: quietAlertService(),
      now: () => new Date('2026-07-15T12:00:00.000Z'),
      loggerInstance: logger,
    });

    const result = await service.run();

    expect(result).toMatchObject({
      statusId: 'applied',
      applied: true,
      control: {
        statusId: 'unavailable',
        rawPayloadExposed: false,
      },
    });
    expect(JSON.stringify(result)).not.toContain('storage details');
    expect(logger.error).toHaveBeenCalledWith(
      'Native intent reconciliation control write failed',
      expect.objectContaining({
        statusId: 'applied',
        failureCategory: 'control_state',
        rawPayloadExposed: false,
      }),
      { persistStack: false },
    );
  });

  test('keeps a committed conversion when a ledger implementation returns no status', async () => {
    const logger = { info: jest.fn(), error: jest.fn() };
    const service = new NativeIntentReconciliationService({
      runApplyGate: jest.fn().mockResolvedValue({
        statusId: 'applied',
        applied: true,
        readyPolicyIds: [18],
        appliedPolicyCount: 1,
      }),
      ledgerService: { record: jest.fn().mockResolvedValue(undefined) },
      controlService: readyControlService(),
      alertService: quietAlertService(),
      now: () => new Date('2026-07-15T12:00:00.000Z'),
      loggerInstance: logger,
    });

    const result = await service.run();

    expect(result).toMatchObject({
      statusId: 'applied',
      applied: true,
      ledger: {
        statusId: 'failed',
        reasonId: 'ledger_write_invalid_result',
        rawPayloadExposed: false,
      },
    });
  });

  test('stops before the apply gate when the emergency control disables automation', async () => {
    const runApplyGate = jest.fn();
    const controlService = readyControlService();
    controlService.getExecutionEligibility.mockResolvedValue({
      allowed: false,
      statusId: 'deferred_by_reconciliation_emergency_stop',
      reasonId: 'operator_incident',
      control: {
        automationEnabled: false,
        circuitState: 'closed',
        rawPayloadExposed: false,
      },
    });
    const service = new NativeIntentReconciliationService({
      dbClient: {},
      runApplyGate,
      ledgerService: { record: jest.fn() },
      controlService,
      alertService: quietAlertService(),
      now: () => new Date('2026-07-15T12:00:00.000Z'),
      loggerInstance: { info: jest.fn(), error: jest.fn() },
    });

    const result = await service.run();

    expect(runApplyGate).not.toHaveBeenCalled();
    expect(result).toEqual(expect.objectContaining({
      statusId: 'deferred_by_reconciliation_emergency_stop',
      applied: false,
      operatorErrorIds: ['operator_incident'],
      control: expect.objectContaining({ automationEnabled: false }),
    }));
  });

  test('evaluates alert conditions after a persisted automatic run without restoring a manual path', async () => {
    const alertService = {
      evaluateAndNotify: jest.fn().mockResolvedValue({
        statusId: 'evaluated',
        notificationCount: 1,
        firingAlertTypeIds: ['repeated_system_failure'],
        rawPayloadExposed: false,
      }),
    };
    const dbClient = {};
    const service = new NativeIntentReconciliationService({
      dbClient,
      runApplyGate: jest.fn().mockResolvedValue({
        statusId: 'evaluated',
        applied: false,
        readyPolicyIds: [],
      }),
      ledgerService: { record: jest.fn().mockResolvedValue({ statusId: 'persisted' }) },
      controlService: readyControlService(),
      alertService,
      now: () => new Date('2026-07-15T12:00:00.000Z'),
      loggerInstance: { info: jest.fn(), error: jest.fn() },
    });

    const result = await service.run();

    expect(alertService.evaluateAndNotify).toHaveBeenCalledWith({
      dbClient,
      correlationId: expect.stringMatching(/^[0-9a-f-]{36}$/u),
    });
    expect(result.alertEvaluation).toEqual(expect.objectContaining({
      statusId: 'evaluated',
      firingAlertTypeIds: ['repeated_system_failure'],
      rawPayloadExposed: false,
    }));
    expect(result).not.toHaveProperty('manualApply');
  });

  test('keeps reconciliation result when alert evaluation fails', async () => {
    const logger = { info: jest.fn(), error: jest.fn() };
    const alertFailure = Object.assign(new Error('notification token must not escape'), {
      code: '42P08',
      [NATIVE_INTENT_RECONCILIATION_ALERT_FAILURE_STAGE_FIELD]:
        NATIVE_INTENT_RECONCILIATION_ALERT_FAILURE_STAGE_IDS.STATE_PERSIST,
    });
    const service = new NativeIntentReconciliationService({
      runApplyGate: jest.fn().mockResolvedValue({
        statusId: 'applied',
        applied: true,
        readyPolicyIds: [18],
        appliedPolicyCount: 1,
      }),
      ledgerService: { record: jest.fn().mockResolvedValue({ statusId: 'persisted' }) },
      controlService: readyControlService(),
      alertService: { evaluateAndNotify: jest.fn().mockRejectedValue(alertFailure) },
      now: () => new Date('2026-07-15T12:00:00.000Z'),
      loggerInstance: logger,
    });

    const result = await service.run();

    expect(result).toMatchObject({
      statusId: 'applied',
      alertEvaluation: {
        statusId: 'failed',
        reasonId: 'reconciliation_alert_state_parameter_contract_invalid',
        stageId: 'alert_state_persist',
        categoryId: 'alert_evaluation',
        rawPayloadExposed: false,
      },
    });
    expect(JSON.stringify(result)).not.toContain('token');
    expect(logger.error).toHaveBeenCalledWith(
      'Native intent reconciliation alert evaluation failed',
      expect.objectContaining({
        statusId: 'applied',
        alertFailureStageId: 'alert_state_persist',
        alertFailureReasonId: 'reconciliation_alert_state_parameter_contract_invalid',
        failureCategory: 'alert_evaluation',
        rawPayloadExposed: false,
      }),
      { persistStack: false },
    );
  });
});
