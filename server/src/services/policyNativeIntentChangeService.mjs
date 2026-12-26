/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.

 */

import { parseFiniteThreshold } from '../utils/policyThresholds.mjs';
import { normalizeDatabaseBigintId } from './databaseIntegerValues.mjs';
import {
  POLICY_NATIVE_INTENT_CHANGE_COMMAND_IDS,
  POLICY_NATIVE_INTENT_CHANGE_ADMISSION_STATUS_IDS,
  buildPolicyNativeIntentChangeAdmission,
} from './policyNativeIntentChangeAdmission.mjs';
import {
  POLICY_NATIVE_INTENT_CHANGE_RESULT_RISK_IDS,
  POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS,
  buildPolicyNativeIntentChangeResult,
} from './policyNativeIntentChangeResult.mjs';
import {
  copyRoutingTargetFromPreviousIntent,
  copyRulesFromPreviousIntent,
  deactivateActiveNativeIntentForChange,
  insertNativeIntentChangeEvent,
  insertNewNativeIntentVersion,
  insertRoutingTargetForChange,
  insertRulesForCollection,
  lockActiveNativeIntentForChange,
  lockPolicyForNativeIntentChange,
  updateReviewBehavior,
} from './policyNativeIntentChangePersistence.mjs';
import {
  buildNativeIntentChangeAdvisoryLockKey,
} from './policyNativeIntentChangeIdempotency.mjs';
import {
  buildPolicyNativeIntentChangeCommandFingerprint,
  buildPolicyNativeIntentChangeReceiptBindingDigest,
  buildPolicyNativeIntentChangeReceiptRecord,
  receiptMatchesNativeIntentChange,
} from './policyNativeIntentChangeReceiptContract.mjs';
import {
  hasPolicyNativeIntentChangeReceiptBinding,
  insertPolicyNativeIntentChangeReceipt,
  lockPolicyNativeIntentChangeReceipt,
  tryLockNativeIntentChangeIdempotencyKey,
} from './policyNativeIntentChangeReceiptPersistence.mjs';

import {
  supportsNativePurposeCommands, UNSUPPORTED_PURPOSE_DECLARATION, PURPOSE_DECLARATION_ERROR_MESSAGE,
} from './nativePurposeDeclarationCapability.mjs';

const ADMISSION_TO_RESULT_STATUS = Object.freeze({
  [POLICY_NATIVE_INTENT_CHANGE_ADMISSION_STATUS_IDS.ADMITTED]:
    POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS.APPLIED,
  [POLICY_NATIVE_INTENT_CHANGE_ADMISSION_STATUS_IDS.STALE_REVISION]:
    POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS.STALE_REVISION,
  [POLICY_NATIVE_INTENT_CHANGE_ADMISSION_STATUS_IDS.POLICY_REPLACED]:
    POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS.POLICY_REPLACED,
  [POLICY_NATIVE_INTENT_CHANGE_ADMISSION_STATUS_IDS.RECOVERY_REQUIRED]:
    POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS.RECOVERY_REQUIRED,
  [POLICY_NATIVE_INTENT_CHANGE_ADMISSION_STATUS_IDS.AUTHORIZATION_REJECTED]:
    POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS.AUTHORIZATION_REJECTED,
  [POLICY_NATIVE_INTENT_CHANGE_ADMISSION_STATUS_IDS.UNAVAILABLE_AUTHORITY]:
    POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS.UNAVAILABLE_AUTHORITY,
  [POLICY_NATIVE_INTENT_CHANGE_ADMISSION_STATUS_IDS.UNKNOWN_COMMAND]:
    POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS.UNKNOWN_COMMAND,
  [POLICY_NATIVE_INTENT_CHANGE_ADMISSION_STATUS_IDS.RETRYABLE]:
    POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS.RETRYABLE,
});

function normalizePositiveInteger(value) {
  const numeric = Number(value);
  return Number.isInteger(numeric) && numeric > 0 ? numeric : null;
}

function buildIdempotencyInProgressResult({ policyId, actorId, expectedRevision }) {
  return buildPolicyNativeIntentChangeResult({
    statusId: POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS.IDEMPOTENCY_KEY_IN_PROGRESS,
    policyId,
    actorId,
    expectedRevision,
    risks: [{
      riskId: POLICY_NATIVE_INTENT_CHANGE_RESULT_RISK_IDS.IDEMPOTENCY_KEY_IN_PROGRESS,
      message: 'A native intent change with this idempotency key is still in progress.',
    }],
  });
}

function buildIdempotencyKeyReusedResult({ policyId, actorId, expectedRevision }) {
  return buildPolicyNativeIntentChangeResult({
    statusId: POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS.IDEMPOTENCY_KEY_REUSED,
    policyId,
    actorId,
    expectedRevision,
    risks: [{
      riskId: POLICY_NATIVE_INTENT_CHANGE_RESULT_RISK_IDS.IDEMPOTENCY_KEY_REUSED,
      message: 'The idempotency key is already bound to a different native intent change.',
    }],
  });
}

function buildReplayedResult({ receipt, policyId, actorId, expectedRevision }) {
  return buildPolicyNativeIntentChangeResult({
    statusId: POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS.APPLIED,
    policyId,
    actorId,
    expectedRevision,
    currentRevision: receipt.sourceIntentVersion,
    newIntentId: receipt.targetIntentId,
    newIntentVersion: receipt.targetIntentVersion,
    appliedCommandIds: receipt.appliedCommandIds,
    migrationEventId: receipt.migrationEventId,
    replayed: true,
    receiptVersion: receipt.receiptVersion,
  });
}

function readCommandValue(commands, commandId) {
  return commands.find(command => command.commandId === commandId)?.values?.[0];
}

/** What the new version stores: everything the version before it had, except for what a command replaces. */
function buildReviewBehavior(current, commands) {
  const automaticThreshold = readCommandValue(commands, POLICY_NATIVE_INTENT_CHANGE_COMMAND_IDS.UPDATE_AUTOMATIC_THRESHOLD);
  return automaticThreshold === undefined ? current : { ...current, auto_classify_threshold: automaticThreshold };
}

/** The threshold from which the policy asks for a confirmation, when it is above the new threshold for placing without asking. */
function findConfirmationThresholdAbove({ commands, policy, activeIntent }) {
  const automaticThreshold = readCommandValue(commands, POLICY_NATIVE_INTENT_CHANGE_COMMAND_IDS.UPDATE_AUTOMATIC_THRESHOLD);
  const confirmationThreshold = parseFiniteThreshold(activeIntent.review_behavior?.prompt_threshold) ??
    parseFiniteThreshold(policy.prompt_threshold);
  return automaticThreshold < confirmationThreshold ? confirmationThreshold : null;
}

async function applyPolicyNativeIntentChange({
  dbClient,
  policyId,
  expectedRevision,
  actorId,
  actorRole,
  idempotencyKey,
  changeCommands = [],
  authorityState = {},
  legacyPayload = null,
  now = new Date(),
} = {}) {
  const normalizedPolicyId = normalizePositiveInteger(policyId);

  const admission = buildPolicyNativeIntentChangeAdmission({
    policyId: normalizedPolicyId,
    expectedRevision,
    actorId,
    actorRole,
    idempotencyKey,
    changeCommands,
    authorityState,
    legacyPayload,
  });

  if (!admission.admitted) {
    return buildPolicyNativeIntentChangeResult({
      statusId: ADMISSION_TO_RESULT_STATUS[admission.statusId] ??
        POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS.RETRYABLE,
      policyId: normalizedPolicyId,
      actorId,
      expectedRevision,
      risks: admission.risks,
    });
  }

  if (typeof dbClient?.withTransaction !== 'function') {
    return buildPolicyNativeIntentChangeResult({
      statusId: POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS.BLOCKED_BY_TRANSACTION_BOUNDARY,
      policyId: normalizedPolicyId,
      actorId,
      expectedRevision,
      risks: [{
        riskId: POLICY_NATIVE_INTENT_CHANGE_RESULT_RISK_IDS.TRANSACTION_BOUNDARY_REQUIRED,
        message: 'Native intent change requires a transaction-capable database client.',
      }],
    });
  }

  const appliedCommandIds = admission.admittedCommands.map(cmd => cmd.commandId);
  const commandFingerprint = buildPolicyNativeIntentChangeCommandFingerprint({
    policyId: normalizedPolicyId,
    actorId: admission.actorId,
    expectedRevision: admission.expectedRevision,
    changeCommands: admission.admittedCommands,
  });

  try {
    return await dbClient.withTransaction(async client => {
      const lockAcquired = await tryLockNativeIntentChangeIdempotencyKey({
        client,
        lockKey: buildNativeIntentChangeAdvisoryLockKey(admission.idempotencyKey),
      });
      if (!lockAcquired) {
        return buildIdempotencyInProgressResult({
          policyId: normalizedPolicyId,
          actorId: admission.actorId,
          expectedRevision: admission.expectedRevision,
        });
      }

      const existingReceipt = await lockPolicyNativeIntentChangeReceipt({
        client,
        idempotencyKey: admission.idempotencyKey,
      });
      if (existingReceipt) {
        if (receiptMatchesNativeIntentChange({
          receipt: existingReceipt,
          policyId: normalizedPolicyId,
          actorId: admission.actorId,
          commandFingerprint,
        })) {
          // Legacy unsafe links may already point at a coherent neighboring pair.
          if ((typeof existingReceipt.targetIntentId === 'string' || typeof existingReceipt.migrationEventId === 'string') &&
              !(await hasPolicyNativeIntentChangeReceiptBinding({ client, receipt: existingReceipt }))) {
            throw new Error('Saved native intent change receipt cannot prove its original binding.');
          }
          return buildReplayedResult({
            receipt: existingReceipt,
            policyId: normalizedPolicyId,
            actorId: admission.actorId,
            expectedRevision: admission.expectedRevision,
          });
        }

        return buildIdempotencyKeyReusedResult({
          policyId: normalizedPolicyId,
          actorId: admission.actorId,
          expectedRevision: admission.expectedRevision,
        });
      }

      const policy = await lockPolicyForNativeIntentChange(client, normalizedPolicyId);

      if (!policy) {
        return buildPolicyNativeIntentChangeResult({
          statusId: POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS.RETRYABLE,
          policyId: normalizedPolicyId,
          actorId,
          expectedRevision,
          risks: [{
            riskId: POLICY_NATIVE_INTENT_CHANGE_RESULT_RISK_IDS.POLICY_NOT_FOUND,
            message: 'Policy not found.',
          }],
        });
      }

      const activeIntent = await lockActiveNativeIntentForChange(client, {
        policyId: normalizedPolicyId,
        libraryId: policy.library_id,
      });

      if (!activeIntent) {
        return buildPolicyNativeIntentChangeResult({
          statusId: POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS.UNAVAILABLE_AUTHORITY,
          policyId: normalizedPolicyId,
          actorId,
          expectedRevision,
          risks: [{
            riskId: POLICY_NATIVE_INTENT_CHANGE_RESULT_RISK_IDS.NO_ACTIVE_INTENT_AFTER_LOCK,
            message: 'No active native intent found after locking the policy row.',
          }],
        });
      }

      const lockedRevision = Number(activeIntent.intent_version);
      if (lockedRevision !== Number(expectedRevision)) {
        return buildPolicyNativeIntentChangeResult({
          statusId: POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS.STALE_REVISION,
          policyId: normalizedPolicyId,
          actorId,
          expectedRevision,
          currentRevision: lockedRevision,
          risks: [{
            riskId: POLICY_NATIVE_INTENT_CHANGE_RESULT_RISK_IDS.REVISION_MISMATCH_AFTER_LOCK,
            message: 'Revision changed between admission and transaction lock.',
          }],
        });
      }

      if (!supportsNativePurposeCommands(admission.admittedCommands)) {
        return buildPolicyNativeIntentChangeResult({
          statusId: POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS.RETRYABLE,
          policyId: normalizedPolicyId, actorId, expectedRevision, currentRevision: lockedRevision,
          risks: [{ riskId: UNSUPPORTED_PURPOSE_DECLARATION, message: PURPOSE_DECLARATION_ERROR_MESSAGE }],
        });
      }

      const confirmationThreshold = findConfirmationThresholdAbove({ commands: admission.admittedCommands, policy, activeIntent });
      if (confirmationThreshold !== null) {
        return buildPolicyNativeIntentChangeResult({
          statusId: POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS.RETRYABLE,
          policyId: normalizedPolicyId, actorId, expectedRevision, currentRevision: lockedRevision,
          risks: [{
            riskId: POLICY_NATIVE_INTENT_CHANGE_RESULT_RISK_IDS.AUTOMATIC_THRESHOLD_BELOW_CONFIRMATION,
            message: `The threshold for placing without asking cannot be below ${confirmationThreshold}, from which this policy asks for a confirmation.`,
          }],
        });
      }

      const deactivated = await deactivateActiveNativeIntentForChange({
        client,
        intentId: activeIntent.id,
        updated_at: now,
      });

      if (!deactivated) {
        throw new Error('Failed to deactivate the current active intent (CAS guard failed).');
      }

      const newVersion = lockedRevision + 1;
      const newIntent = await insertNewNativeIntentVersion({
        client,
        policyId: normalizedPolicyId,
        libraryId: policy.library_id,
        intentVersion: newVersion,
        source: activeIntent.source || 'native_intent',
        inferenceState: activeIntent.inference_state || 'inferred',
        validationStatus: activeIntent.validation_status || 'valid',
        reviewBehavior: buildReviewBehavior(activeIntent.review_behavior, admission.admittedCommands),
        createdAt: now,
      });

      const newIntentId = normalizeDatabaseBigintId(newIntent?.id);
      if (newIntentId === null || newIntent.intent_version !== newVersion) {
        throw new Error('Failed to insert the new native intent version.');
      }

      const COMMAND_TO_COLLECTION = {
        [POLICY_NATIVE_INTENT_CHANGE_COMMAND_IDS.UPDATE_PURPOSE]: 'purpose',
        [POLICY_NATIVE_INTENT_CHANGE_COMMAND_IDS.UPDATE_HARD_LIMITS]: 'hard_limits',
        [POLICY_NATIVE_INTENT_CHANGE_COMMAND_IDS.UPDATE_AVOID_RULES]: 'avoid',
        [POLICY_NATIVE_INTENT_CHANGE_COMMAND_IDS.UPDATE_HELPFUL_MATCHES]: 'helpful_hints',
      };

      const changedCollections = appliedCommandIds
        .map(id => COMMAND_TO_COLLECTION[id])
        .filter(Boolean);

      const hasRoutingChange = appliedCommandIds.includes(
        POLICY_NATIVE_INTENT_CHANGE_COMMAND_IDS.UPDATE_ROUTING_TARGET);
      const hasReviewTriggerChange = appliedCommandIds.includes(
        POLICY_NATIVE_INTENT_CHANGE_COMMAND_IDS.UPDATE_REVIEW_TRIGGERS);

      await copyRulesFromPreviousIntent({
        client,
        oldIntentId: activeIntent.id,
        newIntentId,
        excludeCollections: changedCollections,
      });

      for (const command of admission.admittedCommands) {
        const collection = COMMAND_TO_COLLECTION[command.commandId];
        if (collection) {
          await insertRulesForCollection({
            client,
            intentId: newIntentId,
            collection,
            entries: command.values,
          });
        }
      }

      if (hasRoutingChange) {
        const routingCommand = admission.admittedCommands.find(
          cmd => cmd.commandId === POLICY_NATIVE_INTENT_CHANGE_COMMAND_IDS.UPDATE_ROUTING_TARGET);
        await insertRoutingTargetForChange({
          client,
          intentId: newIntentId,
          libraryId: policy.library_id,
          routingTarget: routingCommand?.values?.[0] ?? {},
        });
      } else {
        await copyRoutingTargetFromPreviousIntent({
          client,
          oldIntentId: activeIntent.id,
          newIntentId,
          libraryId: policy.library_id,
        });
      }

      if (hasReviewTriggerChange) {
        const reviewCommand = admission.admittedCommands.find(
          cmd => cmd.commandId === POLICY_NATIVE_INTENT_CHANGE_COMMAND_IDS.UPDATE_REVIEW_TRIGGERS);
        const reviewBehavior = reviewCommand?.values?.[0] ?? activeIntent.review_behavior ?? {};
        await updateReviewBehavior({
          client,
          intentId: newIntentId,
          reviewBehavior,
        });
      }

      const receiptBinding = {
        idempotencyKey: admission.idempotencyKey,
        commandFingerprint,
        targetIntentId: newIntentId,
      };
      const eventId = await insertNativeIntentChangeEvent({
        client,
        intentId: newIntentId,
        policyId: normalizedPolicyId,
        actorType: 'operator',
        actorId: admission.actorId,
        sourceVersion: lockedRevision,
        targetVersion: newVersion,
        reasonCode: 'native_intent_change',
        summary: `Applied ${appliedCommandIds.length} change command(s): ${appliedCommandIds.join(', ')}`,
        metadata: {
          appliedCommandIds,
          receiptBindingDigest: buildPolicyNativeIntentChangeReceiptBindingDigest(receiptBinding),
        },
      });

      const receipt = await insertPolicyNativeIntentChangeReceipt({
        client,
        receipt: buildPolicyNativeIntentChangeReceiptRecord({
          policyId: normalizedPolicyId,
          actorId: admission.actorId,
          ...receiptBinding,
          sourceIntentVersion: lockedRevision,
          targetIntentVersion: newVersion,
          migrationEventId: eventId,
          appliedCommandIds,
          createdAt: now,
        }),
      });
      if (!receipt || receipt.targetIntentId !== newIntentId || receipt.migrationEventId !== eventId ||
          receipt.policyId !== normalizedPolicyId || receipt.actorId !== admission.actorId ||
          receipt.sourceIntentVersion !== lockedRevision || receipt.targetIntentVersion !== newVersion ||
          receipt.idempotencyKey !== admission.idempotencyKey || receipt.commandFingerprint !== commandFingerprint ||
          receipt.appliedCommandIds.join(',') !== appliedCommandIds.join(',')) {
        throw new Error('Native intent change receipt did not acknowledge the expected change.');
      }

      return buildPolicyNativeIntentChangeResult({
        statusId: POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS.APPLIED,
        policyId: normalizedPolicyId,
        actorId,
        expectedRevision,
        currentRevision: lockedRevision,
        newIntentId,
        newIntentVersion: newVersion,
        appliedCommandIds,
        migrationEventId: eventId,
        receiptVersion: receipt.receiptVersion,
      });
    });
  } catch {
    return buildPolicyNativeIntentChangeResult({
      statusId: POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS.FAILED_ROLLED_BACK,
      policyId: normalizedPolicyId,
      actorId,
      expectedRevision,
      risks: [{
        riskId: POLICY_NATIVE_INTENT_CHANGE_RESULT_RISK_IDS.TRANSACTION_FAILED,
        message: 'Native intent change failed and the transaction was rolled back.',
      }],
    });
  }
}

export {
  POLICY_NATIVE_INTENT_CHANGE_RESULT_RISK_IDS,
  POLICY_NATIVE_INTENT_CHANGE_RESULT_STATUS_IDS,
  applyPolicyNativeIntentChange,
};
