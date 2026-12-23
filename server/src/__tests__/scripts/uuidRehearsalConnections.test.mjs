/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { EventEmitter } from 'node:events';
import pg from 'pg';
import { retryUnansweredConnections } from '../../scripts/uuidRehearsal/rehearsalContainer.mjs';

/** A pg client double: `plan` says, per opened connection, whether the server answers, never answers or refuses. */
function clientDouble(plan) {
  const opened = [];
  class Client extends EventEmitter {
    constructor() {
      super();
      this.outcome = plan[opened.length] ?? 'answers';
      this.statements = [];
      this._queryable = true;
      this.connection = { stream: { destroy: () => this.finish(new Error('Connection terminated unexpectedly')) } };
      opened.push(this);
    }

    connect(callback) {
      this.finish = callback;
      if (this.outcome === 'answers') setImmediate(callback);
      if (this.outcome === 'refuses') setImmediate(() => callback(Object.assign(new Error('password authentication failed'), { code: '28P01' })));
    }

    query(text, values, callback) {
      this.statements.push(text);
      setImmediate(() => callback(undefined, { rows: [{ text }] }));
    }

    end(callback) {
      setImmediate(() => callback?.());
      return Promise.resolve();
    }
  }
  return { Client, opened };
}

function poolWith(plan, { max = 2, attempts = 3 } = {}) {
  const double = clientDouble(plan);
  const pool = new pg.Pool({ Client: double.Client, max, connectionTimeoutMillis: 30 });
  let retries = 0;
  retryUnansweredConnections(pool, { attempts, onRetry: () => { retries += 1; } });
  return { pool, opened: double.opened, retries: () => retries };
}

describe('rehearsal connections the server never answered', () => {
  test('a query opens another connection and is sent once', async () => {
    const { pool, opened, retries } = poolWith(['silent', 'answers']);
    const result = await pool.query('SELECT 1', []);
    expect(result.rows).toEqual([{ text: 'SELECT 1' }]);
    expect(opened.map(client => client.statements)).toEqual([[], ['SELECT 1']]);
    expect(retries()).toBe(1);
    await pool.end();
  });

  test('a checked-out session is retried and can be released', async () => {
    const { pool, retries } = poolWith(['silent', 'silent', 'answers']);
    const client = await pool.connect();
    client.release();
    expect(pool.idleCount).toBe(1);
    expect(retries()).toBe(2);
    await pool.end();
  });

  test('it stops after the attempt limit and reports the timeout', async () => {
    const { pool, opened, retries } = poolWith(['silent', 'silent', 'silent', 'answers']);
    await expect(pool.query('SELECT 1', [])).rejects.toThrow('Connection terminated due to connection timeout');
    expect(opened).toHaveLength(3);
    expect(retries()).toBe(2);
    await pool.end();
  });

  test('an answer that refuses the connection is not retried', async () => {
    const { pool, opened, retries } = poolWith(['refuses', 'answers']);
    await expect(pool.connect()).rejects.toMatchObject({ code: '28P01' });
    expect(opened).toHaveLength(1);
    expect(retries()).toBe(0);
    await pool.end();
  });

  test('waiting for a busy pool is not an unanswered connection and has no limit', async () => {
    const { pool, opened, retries } = poolWith(['answers'], { max: 1, attempts: 2 });
    const holder = await pool.connect();
    const waiting = pool.connect();
    await new Promise(resolve => { setTimeout(resolve, 150); });
    holder.release();
    (await waiting).release();
    expect(opened).toHaveLength(1);
    expect(retries()).toBe(0);
    await pool.end();
  });
});
