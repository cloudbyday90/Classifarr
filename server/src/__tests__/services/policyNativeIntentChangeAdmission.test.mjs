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
  POLICY_NATIVE_INTENT_CHANGE_ADMISSION_RISK_IDS,
  POLICY_NATIVE_INTENT_CHANGE_ADMISSION_STATUS_IDS,
  POLICY_NATIVE_INTENT_CHANGE_ADMISSION_VERSION,
  POLICY_NATIVE_INTENT_CHANGE_COMMAND_IDS,
  buildPolicyNativeIntentChangeAdmission,
  validatePolicyNativeIntentChangeAdmission,
} from '../../services/policyNativeIntentChangeAdmission.mjs';

const VALID_PURPOSE_CHANGE_VALUES = [{
  signal_type: 'genres',
  operator: 'require_any',
  values: { require_any: ['Animation'] },
  constraint_mode: 'advisory',
  semantics: 'identity',
}];

const VALID_INPUT = {
  policyId: 42,
  expectedRevision: 3,
  actorId: 1,
  actorRole: 'admin',
  idempotencyKey: 'a'.repeat(32),
  changeCommands: [{
    commandId: POLICY_NATIVE_INTENT_CHANGE_COMMAND_IDS.UPDATE_PURPOSE,
    values: VALID_PURPOSE_CHANGE_VALUES,
  }],
  authorityState: { stateId: 'single_active_native_intent', currentRevision: 3 },
};

describe('policyNativeIntentChangeAdmission', () => {
  test('admits a valid change command when revision matches and authority is active', () => {
    const admission = buildPolicyNativeIntentChangeAdmission(VALID_INPUT);

    expect(admission).toEqual(expect.objectContaining({
      version: POLICY_NATIVE_INTENT_CHANGE_ADMISSION_VERSION,
      statusId: POLICY_NATIVE_INTENT_CHANGE_ADMISSION_STATUS_IDS.ADMITTED,
      admitted: true,
      policyId: 42,
      actorId: 1,
      expectedRevision: 3,
      currentRevision: 3,
      riskCount: 0,
      retryable: false,
      recoveryRequired: false,
    }));
    expect(admission.validation.ok).toBe(true);
    expect(admission.admittedCommands).toHaveLength(1);
    expect(admission.admittedCommands[0].commandId).toBe('update_purpose');
    expect(admission.nextStep.stepId).toBe('persist_native_intent_change');
    expect(Object.values(admission.sideEffects).every(v => v === false)).toBe(true);
  });

  test('rejects a non-admin actor with authorization_rejected', () => {
    const admission = buildPolicyNativeIntentChangeAdmission({
      ...VALID_INPUT,
      actorRole: 'user',
    });

    expect(admission.statusId).toBe(POLICY_NATIVE_INTENT_CHANGE_ADMISSION_STATUS_IDS.AUTHORIZATION_REJECTED);
    expect(admission.admitted).toBe(false);
    expect(admission.risks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        riskId: POLICY_NATIVE_INTENT_CHANGE_ADMISSION_RISK_IDS.UNAUTHORIZED_ACTOR,
      }),
    ]));
  });

  test('requires an idempotency key before admitting a change', () => {
    const admission = buildPolicyNativeIntentChangeAdmission({
      ...VALID_INPUT,
      idempotencyKey: undefined,
    });

    expect(admission.statusId).toBe(POLICY_NATIVE_INTENT_CHANGE_ADMISSION_STATUS_IDS.RETRYABLE);
    expect(admission.admitted).toBe(false);
    expect(admission.idempotencyKey).toBeNull();
    expect(admission.risks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        riskId: POLICY_NATIVE_INTENT_CHANGE_ADMISSION_RISK_IDS.MISSING_IDEMPOTENCY_KEY,
      }),
    ]));
  });

  test('produces stale_revision when expected revision does not match', () => {
    const admission = buildPolicyNativeIntentChangeAdmission({
      ...VALID_INPUT,
      expectedRevision: 2,
      authorityState: { stateId: 'single_active_native_intent', currentRevision: 3 },
    });

    expect(admission.statusId).toBe(POLICY_NATIVE_INTENT_CHANGE_ADMISSION_STATUS_IDS.STALE_REVISION);
    expect(admission.admitted).toBe(false);
    expect(admission.risks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        riskId: POLICY_NATIVE_INTENT_CHANGE_ADMISSION_RISK_IDS.REVISION_MISMATCH,
      }),
    ]));
  });

  test('produces policy_replaced when a newer version is active', () => {
    const admission = buildPolicyNativeIntentChangeAdmission({
      ...VALID_INPUT,
      authorityState: { stateId: 'policy_replaced', currentRevision: 5 },
    });

    expect(admission.statusId).toBe(POLICY_NATIVE_INTENT_CHANGE_ADMISSION_STATUS_IDS.STALE_REVISION);
    expect(admission.admitted).toBe(false);
  });

  test('produces unavailable_authority when no active native intent exists', () => {
    const admission = buildPolicyNativeIntentChangeAdmission({
      ...VALID_INPUT,
      authorityState: { stateId: 'no_active_native_intent' },
    });

    expect(admission.statusId).toBe(POLICY_NATIVE_INTENT_CHANGE_ADMISSION_STATUS_IDS.UNAVAILABLE_AUTHORITY);
    expect(admission.admitted).toBe(false);
    expect(admission.recoveryRequired).toBe(true);
  });

  test('produces recovery_required when authority is ambiguous', () => {
    const admission = buildPolicyNativeIntentChangeAdmission({
      ...VALID_INPUT,
      authorityState: { stateId: 'ambiguous_active_native_intents', currentRevision: 3 },
    });

    expect(admission.statusId).toBe(POLICY_NATIVE_INTENT_CHANGE_ADMISSION_STATUS_IDS.RECOVERY_REQUIRED);
    expect(admission.admitted).toBe(false);
    expect(admission.recoveryRequired).toBe(true);
  });

  test('produces recovery_required when authority is non-authoritative', () => {
    const admission = buildPolicyNativeIntentChangeAdmission({
      ...VALID_INPUT,
      authorityState: { stateId: 'single_non_authoritative_active_intent', currentRevision: 3 },
    });

    expect(admission.statusId).toBe(POLICY_NATIVE_INTENT_CHANGE_ADMISSION_STATUS_IDS.RECOVERY_REQUIRED);
    expect(admission.admitted).toBe(false);
  });

  test('rejects an unknown change command', () => {
    const admission = buildPolicyNativeIntentChangeAdmission({
      ...VALID_INPUT,
      changeCommands: [
        { commandId: 'bogus_command', values: [] },
        {
          commandId: POLICY_NATIVE_INTENT_CHANGE_COMMAND_IDS.UPDATE_PURPOSE,
          values: VALID_PURPOSE_CHANGE_VALUES,
        },
      ],
    });

    expect(admission.statusId).toBe(POLICY_NATIVE_INTENT_CHANGE_ADMISSION_STATUS_IDS.UNKNOWN_COMMAND);
    expect(admission.admitted).toBe(false);
    expect(admission.risks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        riskId: POLICY_NATIVE_INTENT_CHANGE_ADMISSION_RISK_IDS.UNKNOWN_CHANGE_COMMAND,
      }),
    ]));
  });

  test('rejects browser-synthesized legacy compatibility fields', () => {
    const admission = buildPolicyNativeIntentChangeAdmission({
      ...VALID_INPUT,
      legacyPayload: { customSignals: { genre: 'Comedy' }, presetWeights: 1.5 },
    });

    expect(admission.admitted).toBe(false);
    expect(admission.risks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        riskId: POLICY_NATIVE_INTENT_CHANGE_ADMISSION_RISK_IDS.LEGACY_FIELD_DETECTED,
      }),
    ]));
  });

  test('rejects native establishment fields on the change path', () => {
    const admission = buildPolicyNativeIntentChangeAdmission({
      ...VALID_INPUT,
      legacyPayload: { native_intent_establishment: { declared_intent: {} } },
    });

    expect(admission.admitted).toBe(false);
    expect(admission.risks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        riskId: POLICY_NATIVE_INTENT_CHANGE_ADMISSION_RISK_IDS.ESTABLISHMENT_FIELD_DETECTED,
      }),
    ]));
  });

  test('produces retryable when change command set is empty', () => {
    const admission = buildPolicyNativeIntentChangeAdmission({
      ...VALID_INPUT,
      changeCommands: [],
    });

    expect(admission.statusId).toBe(POLICY_NATIVE_INTENT_CHANGE_ADMISSION_STATUS_IDS.RETRYABLE);
    expect(admission.admitted).toBe(false);
    expect(admission.retryable).toBe(true);
  });

  test('rejects an update_purpose command whose entries do not satisfy the shared typed contract', () => {
    const admission = buildPolicyNativeIntentChangeAdmission({
      ...VALID_INPUT,
      changeCommands: [{
        command_id: POLICY_NATIVE_INTENT_CHANGE_COMMAND_IDS.UPDATE_PURPOSE,
        values: [{
          signal_type: 'genres',
          operator: 'require_any',
          values: { require_any: [] },
        }],
      }],
    });

    expect(admission.statusId).toBe(POLICY_NATIVE_INTENT_CHANGE_ADMISSION_STATUS_IDS.RETRYABLE);
    expect(admission.risks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        riskId: POLICY_NATIVE_INTENT_CHANGE_ADMISSION_RISK_IDS.INVALID_CHANGE_COMMAND,
      }),
    ]));
  });

  test('rejects an invalid idempotency key', () => {
    const admission = buildPolicyNativeIntentChangeAdmission({
      ...VALID_INPUT,
      idempotencyKey: 'short',
    });

    expect(admission.admitted).toBe(false);
    expect(admission.risks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        riskId: POLICY_NATIVE_INTENT_CHANGE_ADMISSION_RISK_IDS.INVALID_IDEMPOTENCY_KEY,
      }),
    ]));
  });

  test('rejects a missing policy identifier', () => {
    const admission = buildPolicyNativeIntentChangeAdmission({
      ...VALID_INPUT,
      policyId: null,
    });

    expect(admission.admitted).toBe(false);
    expect(admission.risks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        riskId: POLICY_NATIVE_INTENT_CHANGE_ADMISSION_RISK_IDS.MISSING_POLICY_ID,
      }),
    ]));
  });

  const { UPDATE_PURPOSE, UPDATE_REVIEW_TRIGGERS, UPDATE_AUTOMATIC_THRESHOLD } = POLICY_NATIVE_INTENT_CHANGE_COMMAND_IDS;
  const admit = changeCommands => buildPolicyNativeIntentChangeAdmission({ ...VALID_INPUT, changeCommands });

  test.each([UPDATE_REVIEW_TRIGGERS, UPDATE_AUTOMATIC_THRESHOLD])(
    'admits every allow-listed command in one change, with %s for the threshold', thresholdCommandId => {
      const values = { [UPDATE_PURPOSE]: VALID_PURPOSE_CHANGE_VALUES, [UPDATE_AUTOMATIC_THRESHOLD]: [80] };
      const commandIds = Object.values(POLICY_NATIVE_INTENT_CHANGE_COMMAND_IDS)
        .filter(id => id === thresholdCommandId || ![UPDATE_REVIEW_TRIGGERS, UPDATE_AUTOMATIC_THRESHOLD].includes(id));

      const admission = admit(commandIds.map(commandId => ({ commandId, values: values[commandId] ?? [] })));

      expect(admission.admitted).toBe(true);
      expect(admission.admittedCommands.map(({ commandId }) => commandId)).toEqual(commandIds);
      expect(commandIds).toHaveLength(6);
    });

  test.each([70, 72, 95])('admits %d as the threshold for placing without asking', value => {
    expect(admit([{ command_id: 'update_automatic_threshold', values: [value] }])).toMatchObject({
      admitted: true, admittedCommands: [{ commandId: 'update_automatic_threshold', values: [value] }],
    });
  });

  test.each([
    ['too low', [69]], ['too high', [96]], ['a fraction', [80.5]], ['text', ['80']], ['not a number', [Number.NaN]], ['missing', []],
    ['null', [null]], ['several values', [80, 85]], ['an object', [{ auto_classify_threshold: 80 }]], ['no list', 80], ['absent', undefined],
  ])('refuses a threshold for placing without asking that is %s', (_name, values) => {
    expect(admit([{ command_id: 'update_automatic_threshold', values }])).toMatchObject({
      admitted: false, admittedCommands: [], statusId: 'retryable',
      risks: [{ riskId: 'invalid_change_command' }],
    });
  });

  test.each([
    ['twice', { command_id: 'update_automatic_threshold', values: [85] }],
    ['next to replaced review triggers', { command_id: 'update_review_triggers', values: [{ prompt_threshold: 60 }] }],
  ])('refuses the threshold %s in one change, because it would not say which value counts', (_name, second) => {
    const first = { command_id: 'update_automatic_threshold', values: [80] };
    for (const commands of [[first, second], [second, first]]) {
      expect(admit(commands)).toMatchObject({ admitted: false, admittedCommands: [], statusId: 'retryable' });
    }
  });

  test.each([[null], ['85'], [Number.NaN], [-1], [101], [{}]])(
    'refuses review triggers with %j as the threshold for placing without asking', auto_classify_threshold => {
      expect(admit([{ command_id: 'update_review_triggers', values: [{ auto_classify_threshold, trust_rag: true }] }]))
        .toMatchObject({ admitted: false, statusId: 'retryable', risks: [{ riskId: 'invalid_change_command' }] });
    });

  test.each([[{}], [{ prompt_threshold: 70 }], [{ auto_classify_threshold: 0 }], [{ auto_classify_threshold: 100 }]])(
    'still admits the review triggers %j', review => {
      expect(admit([{ command_id: 'update_review_triggers', values: [review] }]).admittedCommands)
        .toEqual([{ commandId: 'update_review_triggers', values: [review] }]);
    });

  test('rejects an admission that claims admitted but carries risks', () => {
    const admission = buildPolicyNativeIntentChangeAdmission({
      ...VALID_INPUT,
      actorRole: 'user',
    });
    const tampered = { ...admission, admitted: true };

    const validation = validatePolicyNativeIntentChangeAdmission(tampered);

    expect(validation.ok).toBe(false);
    expect(validation.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({
        riskId: POLICY_NATIVE_INTENT_CHANGE_ADMISSION_RISK_IDS.ADMITTED_WITH_RISKS,
      }),
    ]));
  });

  test('rejects an admission with an unsupported version', () => {
    const admission = buildPolicyNativeIntentChangeAdmission(VALID_INPUT);
    const validation = validatePolicyNativeIntentChangeAdmission({
      ...admission,
      version: 'policy.native_intent_change_admission.v0',
    });

    expect(validation.ok).toBe(false);
    expect(validation.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({
        riskId: POLICY_NATIVE_INTENT_CHANGE_ADMISSION_RISK_IDS.VERSION_MISMATCH,
      }),
    ]));
  });

  test('rejects an admission that reports a performed side effect', () => {
    const admission = buildPolicyNativeIntentChangeAdmission(VALID_INPUT);
    const tampered = {
      ...admission,
      sideEffects: { ...admission.sideEffects, databaseWritten: true },
    };

    const validation = validatePolicyNativeIntentChangeAdmission(tampered);

    expect(validation.ok).toBe(false);
    expect(validation.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({
        riskId: POLICY_NATIVE_INTENT_CHANGE_ADMISSION_RISK_IDS.SIDE_EFFECT_PERFORMED,
      }),
    ]));
  });
});
