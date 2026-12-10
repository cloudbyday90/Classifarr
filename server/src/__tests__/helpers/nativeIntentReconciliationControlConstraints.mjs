/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

const SAFE_ID = /^[a-z0-9][a-z0-9_:-]{0,79}$/u;

function isNull(value) {
  return value === null || value === undefined;
}

/**
 * Mirrors the CHECK constraints of policy_native_intent_reconciliation_controls
 * (database/migrations/20260715_160000_add_native_intent_reconciliation_control.sql)
 * for a camelCase control as passed to persistNativeIntentReconciliationControl.
 * Returns the names of violated constraints.
 */
export function findNativeIntentReconciliationControlConstraintViolations(control) {
  const violations = [];
  const {
    automationEnabled,
    circuitState,
    recoveryRequirement,
    failureCount,
    lastFailureCategory,
    openedAt,
    recoveryProbeStartedAt,
    manualDisabledAt,
    manualDisabledReasonId,
  } = control;

  if (!['closed', 'open', 'half_open'].includes(circuitState)) violations.push('state_chk');
  if (!['none', 'healthy_evaluation', 'admin_reset'].includes(recoveryRequirement)) {
    violations.push('recovery_chk');
  }
  if (!Number.isInteger(failureCount) || failureCount < 0 || failureCount > 3) {
    violations.push('failure_count_chk');
  }
  if (!isNull(lastFailureCategory) && !SAFE_ID.test(lastFailureCategory)) {
    violations.push('failure_category_chk');
  }
  if (!isNull(manualDisabledReasonId) && !SAFE_ID.test(manualDisabledReasonId)) {
    violations.push('disabled_reason_chk');
  }

  const circuitShape = (
    circuitState === 'closed' &&
    recoveryRequirement === 'none' &&
    isNull(openedAt) &&
    isNull(recoveryProbeStartedAt)
  ) || (
    circuitState === 'open' &&
    ['healthy_evaluation', 'admin_reset'].includes(recoveryRequirement) &&
    !isNull(openedAt) &&
    isNull(recoveryProbeStartedAt)
  ) || (
    circuitState === 'half_open' &&
    recoveryRequirement === 'healthy_evaluation' &&
    !isNull(openedAt) &&
    !isNull(recoveryProbeStartedAt)
  );
  if (!circuitShape) violations.push('circuit_shape_chk');

  const disabledShape = (
    automationEnabled === true && isNull(manualDisabledAt) && isNull(manualDisabledReasonId)
  ) || (
    automationEnabled === false && !isNull(manualDisabledAt) && !isNull(manualDisabledReasonId)
  );
  if (!disabledShape) violations.push('disabled_shape_chk');

  return violations;
}
