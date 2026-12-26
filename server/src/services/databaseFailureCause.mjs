/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

/**
 * Bounded cause IDs for a caught database or internal failure. Only these
 * fixed values may leave the classifier; exception text never does.
 */
const DATABASE_FAILURE_CAUSE_IDS = Object.freeze({
  DATABASE_POOL_ACQUIRE_TIMEOUT: 'database_pool_acquire_timeout',
  DATABASE_CONNECT_TIMEOUT: 'database_connect_timeout',
  DATABASE_CONNECTION_TERMINATED: 'database_connection_terminated',
  DATABASE_CONNECTION: 'database_connection',
  DATABASE_QUERY_READ_TIMEOUT: 'database_query_read_timeout',
  DATABASE_QUERY_CANCELLED: 'database_query_cancelled',
  DATABASE_LOCK_UNAVAILABLE: 'database_lock_unavailable',
  DATABASE_CONFLICT: 'database_conflict',
  DATABASE_SHUTDOWN: 'database_shutdown',
  DATABASE_CAPACITY: 'database_capacity',
  DATABASE_PERMISSION: 'database_permission',
  DATABASE_SCHEMA: 'database_schema',
  DATABASE_LOCK_SCOPE_CLOSED: 'database_lock_scope_closed',
  INTERNAL_TYPE_ERROR: 'internal_type_error',
  INTERNAL_RANGE_ERROR: 'internal_range_error',
  INTERNAL_REFERENCE_ERROR: 'internal_reference_error',
  UNCLASSIFIED: 'unclassified',
});

const CAUSE = DATABASE_FAILURE_CAUSE_IDS;
const SAFE_CAUSE_ID_SET = new Set(Object.values(CAUSE));

const CAUSE_BY_CODE = new Map([
  ['57014', CAUSE.DATABASE_QUERY_CANCELLED],
  ['55P03', CAUSE.DATABASE_LOCK_UNAVAILABLE],
  ['40001', CAUSE.DATABASE_CONFLICT],
  ['40P01', CAUSE.DATABASE_CONFLICT],
  ['57P01', CAUSE.DATABASE_SHUTDOWN],
  ['57P02', CAUSE.DATABASE_SHUTDOWN],
  ['57P03', CAUSE.DATABASE_SHUTDOWN],
  ['53100', CAUSE.DATABASE_CAPACITY],
  ['53200', CAUSE.DATABASE_CAPACITY],
  ['53300', CAUSE.DATABASE_CAPACITY],
  ['53400', CAUSE.DATABASE_CAPACITY],
  ['42501', CAUSE.DATABASE_PERMISSION],
  ['42P01', CAUSE.DATABASE_SCHEMA],
  ['42703', CAUSE.DATABASE_SCHEMA],
  ['42704', CAUSE.DATABASE_SCHEMA],
  ['42804', CAUSE.DATABASE_SCHEMA],
  ['0A000', CAUSE.DATABASE_SCHEMA],
  ...['08000', '08001', '08003', '08004', '08006', '08007', '08P01',
    'ECONNABORTED', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH',
    'EPIPE', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN']
    .map(code => /** @type {const} */ ([code, CAUSE.DATABASE_CONNECTION])),
]);

// Codeless messages, compared for exact equality only and never emitted. The
// first five are raised by pg-pool and pg; a driver wording change falls back
// to `unclassified`, and the driver-drift test detects it. The last two are
// Classifarr's own fixed messages: `databaseLockScope.mjs` throws
// `database_lock_scope_closed`, and `databaseClientLease.mjs` substitutes
// `database_connection_lost` when a client emits a non-Error.
const CAUSE_BY_DRIVER_MESSAGE = new Map([
  ['timeout exceeded when trying to connect', CAUSE.DATABASE_POOL_ACQUIRE_TIMEOUT],
  ['Connection terminated due to connection timeout', CAUSE.DATABASE_CONNECT_TIMEOUT],
  ['Connection terminated unexpectedly', CAUSE.DATABASE_CONNECTION_TERMINATED],
  ['Connection terminated', CAUSE.DATABASE_CONNECTION_TERMINATED],
  ['Query read timeout', CAUSE.DATABASE_QUERY_READ_TIMEOUT],
  ['database_lock_scope_closed', CAUSE.DATABASE_LOCK_SCOPE_CLOSED],
  ['database_connection_lost', CAUSE.DATABASE_CONNECTION],
]);

function classifyByCode(error) {
  const code = error.code;
  if (typeof code !== 'string') return null;
  return CAUSE_BY_CODE.get(code.trim().toUpperCase()) || null;
}

function classifyByDriverMessage(error) {
  const message = error.message;
  if (typeof message !== 'string') return null;
  return CAUSE_BY_DRIVER_MESSAGE.get(message) || null;
}

function classifyByErrorType(error) {
  if (error instanceof TypeError) return CAUSE.INTERNAL_TYPE_ERROR;
  if (error instanceof RangeError) return CAUSE.INTERNAL_RANGE_ERROR;
  if (error instanceof ReferenceError) return CAUSE.INTERNAL_REFERENCE_ERROR;
  return null;
}

/**
 * Returns exactly one bounded cause ID for a caught exception. Reads only the
 * top-level error, never `cause`, and never throws.
 */
function classifyDatabaseFailureCause(error) {
  if (!error || typeof error !== 'object') return CAUSE.UNCLASSIFIED;

  try {
    return classifyByCode(error) ||
      classifyByDriverMessage(error) ||
      classifyByErrorType(error) ||
      CAUSE.UNCLASSIFIED;
  } catch {
    return CAUSE.UNCLASSIFIED;
  }
}

function normalizeDatabaseFailureCauseId(value) {
  return SAFE_CAUSE_ID_SET.has(value) ? value : CAUSE.UNCLASSIFIED;
}

export {
  DATABASE_FAILURE_CAUSE_IDS,
  classifyDatabaseFailureCause,
  normalizeDatabaseFailureCauseId,
};
