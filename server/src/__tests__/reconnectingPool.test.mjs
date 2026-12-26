/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { EventEmitter } from 'node:events';
import { ReconnectingPool, isLostConnection } from './integration/helpers/reconnectingPool.mjs';

const lost = (code = 'ECONNRESET') => Object.assign(new Error(`read ${code}`), { code });
const reports = [], attempts = [];
let failures;

/** Opens as `failures` says, one entry per attempt. */
class StandInClient extends EventEmitter {
  connect(callback) { attempts.push(this); setImmediate(callback, failures.shift() ?? null); }
  query(text, values, callback) { setImmediate(() => (text === 'drop' ? callback(lost()) : callback(null, { rows: [text] }))); }
  end(callback) { setImmediate(() => { this.emit('end'); callback?.(); }); }
}
const createPool = (options = {}) => new ReconnectingPool({ Client: StandInClient, ...options }, { delays: [1, 1, 1], report: text => reports.push(text) });

beforeEach(() => { reports.length = 0; attempts.length = 0; failures = []; });

test('opens a connection again that was dropped before anything was sent, and says so', async () => {
  failures = [lost(), lost('ECONNREFUSED'), new Error('Connection terminated unexpectedly')];
  const pool = createPool();
  await expect(pool.query('one')).resolves.toEqual({ rows: ['one'] });
  expect(attempts).toHaveLength(4);
  expect(reports).toEqual(['ECONNRESET', 'ECONNREFUSED', 'Connection terminated unexpectedly']
    .map(reason => `Opening a database connection failed (${reason}). Trying again in 1 ms.`));
  await expect(pool.endWithin(1000)).resolves.toBe(0);
});

test('gives up after the last delay, with the error itself', async () => {
  failures = Array.from({ length: 4 }, () => lost());
  await expect(createPool().connect()).rejects.toMatchObject({ code: 'ECONNRESET' });
  expect(attempts).toHaveLength(4);
});

test('does not repeat a statement, nor an attempt that the server refused', async () => {
  const pool = createPool();
  await expect(pool.query('drop')).rejects.toMatchObject({ code: 'ECONNRESET' });
  failures = [Object.assign(new Error('password authentication failed'), { code: '28P01' })];
  await expect(pool.query('one')).rejects.toMatchObject({ code: '28P01' });
  expect([attempts.length, reports]).toEqual([2, []]);
  expect([null, new Error('read'), lost('57P01')].map(isLostConnection)).toEqual([false, false, false]);
});

test('lets waiting callers through one after another, with a callback or without', async () => {
  failures = [lost(), null, lost()];
  const pool = createPool({ max: 1 });
  const viaCallback = new Promise((resolve, reject) => {
    pool.connect((error, client, release) => { if (error) reject(error); else { release(); resolve(client === pool || client instanceof StandInClient); } });
  });
  await expect(Promise.all([viaCallback, pool.query('two'), pool.query('three')])).resolves.toEqual([true, { rows: ['two'] }, { rows: ['three'] }]);
  await expect(pool.endWithin(1000)).resolves.toBe(0);
});

test('reports connections that were not given back, and survives their end', async () => {
  const pool = createPool(), kept = await pool.connect();
  await pool.query('one');
  await expect(pool.endWithin(5)).resolves.toBe(1);
  expect(() => kept.emit('error', lost('57P01'))).not.toThrow();
  await expect(pool.connect()).rejects.toThrow('after calling end');
  expect(reports).toEqual([]);
});
