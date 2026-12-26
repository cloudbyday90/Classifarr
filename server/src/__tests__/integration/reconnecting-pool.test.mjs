/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { connect, createServer } from 'node:net';
import { ReconnectingPool } from './helpers/reconnectingPool.mjs';
import { getPool } from './setup.mjs';

let relay, sockets, dropped, reports;

/** Between the pool and the real database, as the port of a container is. It resets the first connections. */
beforeEach(async () => {
  sockets = new Set(); dropped = 0; reports = [];
  relay = createServer((inside) => {
    sockets.add(inside); inside.on('error', () => {});
    if (dropped < 2) { dropped++; inside.once('data', () => inside.resetAndDestroy()); return; }
    const outside = connect(getPool().options.port, getPool().options.host);
    sockets.add(outside); outside.on('error', () => inside.destroy());
    inside.pipe(outside).pipe(inside);
  });
  await new Promise(resolve => { relay.listen(0, '127.0.0.1', resolve); });
});
afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  await new Promise(resolve => { relay.close(resolve); });
});

test('a real connection that is reset while it opens is opened again; a statement that is cut off runs once', async () => {
  const { user, password, database } = getPool().options;
  const pool = new ReconnectingPool({ host: '127.0.0.1', port: relay.address().port, user, password, database },
    { delays: [5, 5, 5], report: text => reports.push(text) });
  pool.on('error', () => {});
  await pool.query('CREATE SEQUENCE reconnecting_pool_runs');
  expect([dropped, reports.length]).toEqual([2, 2]);

  await expect(pool.query("SELECT nextval('reconnecting_pool_runs'); SELECT pg_terminate_backend(pg_backend_pid())")).rejects.toThrow();
  expect((await pool.query('SELECT last_value, is_called FROM reconnecting_pool_runs')).rows).toEqual([{ last_value: 1, is_called: true }]);

  const kept = await pool.connect();
  const { rows: [{ pid }] } = await kept.query('SELECT pg_backend_pid() AS pid');
  await expect(pool.endWithin(50)).resolves.toBe(1);
  const closed = new Promise(resolve => { kept.once('end', resolve); });
  await getPool().query('SELECT pg_terminate_backend($1)', [pid]);
  await closed;
  expect(reports).toHaveLength(2);
});
