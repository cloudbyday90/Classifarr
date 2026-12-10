/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { EventEmitter } from 'node:events';
import pg from 'pg';
import {
  DATABASE_FAILURE_CAUSE_IDS,
  classifyDatabaseFailureCause,
  normalizeDatabaseFailureCauseId,
} from '../../services/databaseFailureCause.mjs';
import {
  NATIVE_INTENT_RECONCILIATION_FAILURE_CAUSE_IDS,
  classifyNativeIntentReconciliationFailureCause,
  normalizeNativeIntentReconciliationFailureCauseId,
} from '../../services/nativeIntentReconciliationFailureCause.mjs';
import { createDatabaseClientLease } from '../../utils/databaseClientLease.mjs';

describe('native-intent reconciliation failure cause delegation', () => {
  test('shares the neutral allowlist and classifier', () => {
    expect(NATIVE_INTENT_RECONCILIATION_FAILURE_CAUSE_IDS).toBe(DATABASE_FAILURE_CAUSE_IDS);
    const samples = [
      new Error('timeout exceeded when trying to connect'),
      Object.assign(new Error('x'), { code: '57014' }),
      new TypeError('x'),
      new Error('private'),
      null,
    ];
    samples.forEach(sample => {
      expect(classifyNativeIntentReconciliationFailureCause(sample)).toBe(classifyDatabaseFailureCause(sample));
    });
    ['database_capacity', 'password=secret', undefined].forEach(value => {
      expect(normalizeNativeIntentReconciliationFailureCauseId(value)).toBe(normalizeDatabaseFailureCauseId(value));
    });
  });
});

function codedError(code, message = 'private driver detail') {
  const error = new Error(message);
  error.code = code;
  return error;
}

describe('databaseFailureCause', () => {
  test('exposes a frozen allowlist of cause IDs', () => {
    expect(Object.isFrozen(DATABASE_FAILURE_CAUSE_IDS)).toBe(true);
    expect(Object.values(DATABASE_FAILURE_CAUSE_IDS).sort()).toEqual([
      'database_capacity',
      'database_conflict',
      'database_connect_timeout',
      'database_connection',
      'database_connection_terminated',
      'database_lock_scope_closed',
      'database_lock_unavailable',
      'database_permission',
      'database_pool_acquire_timeout',
      'database_query_cancelled',
      'database_query_read_timeout',
      'database_schema',
      'database_shutdown',
      'internal_range_error',
      'internal_reference_error',
      'internal_type_error',
      'unclassified',
    ]);
  });

  test.each([
    ['57014', 'database_query_cancelled'],
    ['55P03', 'database_lock_unavailable'],
    ['40001', 'database_conflict'],
    ['40P01', 'database_conflict'],
    ['57P01', 'database_shutdown'],
    ['57P02', 'database_shutdown'],
    ['57P03', 'database_shutdown'],
    ['53100', 'database_capacity'],
    ['53200', 'database_capacity'],
    ['53300', 'database_capacity'],
    ['53400', 'database_capacity'],
    ['42501', 'database_permission'],
    ['42P01', 'database_schema'],
    ['42703', 'database_schema'],
    ['42704', 'database_schema'],
    ['42804', 'database_schema'],
    ['0A000', 'database_schema'],
    ['08000', 'database_connection'],
    ['08001', 'database_connection'],
    ['08003', 'database_connection'],
    ['08004', 'database_connection'],
    ['08006', 'database_connection'],
    ['08007', 'database_connection'],
    ['08P01', 'database_connection'],
    ['ECONNABORTED', 'database_connection'],
    ['ECONNREFUSED', 'database_connection'],
    ['ECONNRESET', 'database_connection'],
    ['EHOSTUNREACH', 'database_connection'],
    ['ENETUNREACH', 'database_connection'],
    ['EPIPE', 'database_connection'],
    ['ETIMEDOUT', 'database_connection'],
    ['ENOTFOUND', 'database_connection'],
    ['EAI_AGAIN', 'database_connection'],
  ])('maps code %s to %s', (code, causeId) => {
    expect(classifyDatabaseFailureCause(codedError(code))).toBe(causeId);
  });

  test('prefers a mapped code over a recognized driver message', () => {
    expect(classifyDatabaseFailureCause(
      codedError('57014', 'Query read timeout'),
    )).toBe('database_query_cancelled');
  });

  test('falls through an unmapped code to the driver message', () => {
    expect(classifyDatabaseFailureCause(
      codedError('XX000', 'timeout exceeded when trying to connect'),
    )).toBe('database_pool_acquire_timeout');
    expect(classifyDatabaseFailureCause(codedError('XX000'))).toBe('unclassified');
  });

  test.each([
    ['timeout exceeded when trying to connect', 'database_pool_acquire_timeout'],
    ['Connection terminated due to connection timeout', 'database_connect_timeout'],
    ['Connection terminated unexpectedly', 'database_connection_terminated'],
    ['Connection terminated', 'database_connection_terminated'],
    ['Query read timeout', 'database_query_read_timeout'],
    ['database_lock_scope_closed', 'database_lock_scope_closed'],
    ['database_connection_lost', 'database_connection'],
  ])('maps the exact driver message "%s" to %s', (message, causeId) => {
    expect(classifyDatabaseFailureCause(new Error(message))).toBe(causeId);
  });

  test('classifies the lease substitute for a non-Error client failure as a connection loss', () => {
    const client = new EventEmitter();
    client.release = () => {};
    const lease = createDatabaseClientLease(client, { operation: 'query' });
    client.emit('error', 'socket closed');
    let failure;
    try {
      lease.assertHealthy();
    } catch (error) {
      failure = error;
    } finally {
      lease.release();
    }

    expect(failure).toBeInstanceOf(Error);
    expect(failure.code).toBeUndefined();
    expect(classifyDatabaseFailureCause(failure)).toBe('database_connection');
  });

  test.each([
    'error: timeout exceeded when trying to connect',
    'timeout exceeded when trying to connect password=secret',
    'TIMEOUT EXCEEDED WHEN TRYING TO CONNECT',
    ' Connection terminated',
    'Connection terminated unexpectedly at host internal.example',
    'query read timeout',
    'database_connection_lost: socket closed',
    'DATABASE_CONNECTION_LOST',
  ])('does not match a message that only contains driver text: "%s"', message => {
    expect(classifyDatabaseFailureCause(new Error(message))).toBe('unclassified');
  });

  test('maps built-in programming error types', () => {
    expect(classifyDatabaseFailureCause(new TypeError('x is not a function')))
      .toBe('internal_type_error');
    expect(classifyDatabaseFailureCause(new RangeError('out of range')))
      .toBe('internal_range_error');
    expect(classifyDatabaseFailureCause(new ReferenceError('x is not defined')))
      .toBe('internal_reference_error');
  });

  test.each([
    ['a plain Error', new Error('something private')],
    ['null', null],
    ['undefined', undefined],
    ['a string', 'timeout exceeded when trying to connect'],
    ['a number', 57014],
    ['a non-string code', Object.assign(new Error('x'), { code: 57014 })],
    ['a non-string message', { message: { text: 'timeout exceeded when trying to connect' } }],
  ])('returns unclassified for %s', (_label, value) => {
    expect(classifyDatabaseFailureCause(value)).toBe('unclassified');
  });

  test('does not traverse cause', () => {
    const error = new Error('wrapper', { cause: codedError('57P01') });
    expect(classifyDatabaseFailureCause(error)).toBe('unclassified');
  });

  test('returns unclassified when property access throws', () => {
    const throwing = new Proxy({}, {
      get() { throw new Error('hostile getter'); },
      getPrototypeOf() { throw new Error('hostile prototype'); },
    });
    const throwingCode = Object.defineProperty(new Error('x'), 'code', {
      get() { throw new Error('hostile code'); },
    });

    expect(classifyDatabaseFailureCause(throwing)).toBe('unclassified');
    expect(classifyDatabaseFailureCause(throwingCode)).toBe('unclassified');
  });

  test('normalizer accepts only allowlisted IDs', () => {
    Object.values(DATABASE_FAILURE_CAUSE_IDS).forEach(causeId => {
      expect(normalizeDatabaseFailureCauseId(causeId)).toBe(causeId);
    });
    [
      undefined,
      null,
      '',
      'DATABASE_CAPACITY',
      ' database_capacity',
      'database_capacity_extra',
      'password=secret',
      42,
      {},
      ['database_capacity'],
    ].forEach(value => {
      expect(normalizeDatabaseFailureCauseId(value)).toBe('unclassified');
    });
  });

  test('driver drift guard: a real pg pool acquisition timeout still classifies', async () => {
    class FakeClient extends EventEmitter {
      connect(callback) {
        setImmediate(() => callback?.(null));
      }

      async query() {
        return { rows: [] };
      }

      end(callback) {
        setImmediate(() => callback?.());
      }
    }
    const pool = new pg.Pool({ max: 1, connectionTimeoutMillis: 50, Client: FakeClient });
    const held = await pool.connect();
    let acquisitionError;
    try {
      await pool.connect();
    } catch (error) {
      acquisitionError = error;
    } finally {
      held.release();
      await pool.end();
    }

    expect(acquisitionError).toBeInstanceOf(Error);
    expect(acquisitionError.code).toBeUndefined();
    expect(classifyDatabaseFailureCause(acquisitionError))
      .toBe('database_pool_acquire_timeout');
  });
});
