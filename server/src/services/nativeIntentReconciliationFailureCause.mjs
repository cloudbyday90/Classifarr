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
  DATABASE_FAILURE_CAUSE_IDS,
  classifyDatabaseFailureCause,
  normalizeDatabaseFailureCauseId,
} from './databaseFailureCause.mjs';

/**
 * Bounded cause IDs for a failed native-intent reconciliation stage. The
 * classifier lives in the neutral database failure-cause module; these names
 * keep the reconciliation contract stable. Exception text never leaves it.
 */
const NATIVE_INTENT_RECONCILIATION_FAILURE_CAUSE_IDS = DATABASE_FAILURE_CAUSE_IDS;

function classifyNativeIntentReconciliationFailureCause(error) {
  return classifyDatabaseFailureCause(error);
}

function normalizeNativeIntentReconciliationFailureCauseId(value) {
  return normalizeDatabaseFailureCauseId(value);
}

export {
  NATIVE_INTENT_RECONCILIATION_FAILURE_CAUSE_IDS,
  classifyNativeIntentReconciliationFailureCause,
  normalizeNativeIntentReconciliationFailureCauseId,
};
