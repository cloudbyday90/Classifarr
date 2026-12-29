/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import { createEmbeddedDatabaseControl, parseEmbeddedDatabaseIdentity } from '../bootstrap/embeddedDatabaseControl.mjs';
import { readFileSync } from 'node:fs';

const identity = '123\n/app/data/postgres\n1790000000\n5432\n';
const clean = { stdout: 'Database cluster state:               shut down\n' };
function fixture() {
  const read = jest.fn(async () => identity);
  const command = jest.fn(async kind => {
    if (kind === 'stop') read.mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }));
    return clean;
  });
  const status = jest.fn(async () => {});
  const readProcess = jest.fn(() => ({ state: 'running', startedAt: '500' }));
  return { command, read, status, readProcess, db: createEmbeddedDatabaseControl({ command, read, status, readProcess }) };
}
const failure = code => Object.assign(new Error('private details'), { code });

test('adopts, checks and stops only fixed cluster with bounded commands', async () => {
  const f = fixture();
  await f.db.adopt();
  await f.db.check();
  await f.db.stop();
  expect(f.status).toHaveBeenCalledTimes(1); // The helper confirms the adoption only; a running check starts no process.
  expect(f.readProcess.mock.calls.every(([pid]) => pid === 123)).toBe(true);
  expect(f.command.mock.calls.map(call => call[0])).toEqual(['stop', 'control']);
  expect(f.command.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  await expect(f.db.stop()).rejects.toThrow('not_adopted');
  await expect(f.db.check()).rejects.toThrow('not_adopted');
});

test.each(['', '-1\n/app/data/postgres\n123', '1\n/elsewhere\n123', '1\n/app/data/postgres\nno'])('rejects malformed identity %j', text => {
  expect(() => parseEmbeddedDatabaseIdentity(text)).toThrow(expect.objectContaining({ message: 'database_identity_invalid', code: 'database_identity_changed' }));
});

test('does not adopt changed PID identity during initial status check', async () => {
  const f = fixture();
  f.read.mockResolvedValueOnce(identity).mockResolvedValue(identity.replace('123', '124'));
  await expect(f.db.adopt()).rejects.toThrow('identity_changed');
});

test.each(['123', '1790000000'])('replacement %s blocks check and stop before any command', async part => {
  const f = fixture();
  await f.db.adopt();
  f.command.mockClear();
  f.read.mockResolvedValue(identity.replace(part, `${part}1`));
  await expect(f.db.check()).rejects.toMatchObject({ code: 'database_identity_changed' });
  await expect(f.db.stop()).rejects.toMatchObject({ code: 'database_identity_changed' });
  expect(f.command).not.toHaveBeenCalled();
});

test('unadopted controller cannot stop a database', async () => {
  const f = fixture();
  await expect(f.db.stop()).rejects.toThrow('not_adopted');
  expect(f.command).not.toHaveBeenCalled();
});

test.each(['ENOENT', 'EACCES', 'EIO'])('a check passes the read error %s on and starts no helper', async code => {
  const f = fixture();
  await f.db.adopt();
  f.status.mockClear();
  f.read.mockRejectedValue(failure(code));
  await expect(f.db.check()).rejects.toMatchObject({ code });
  expect(f.status).not.toHaveBeenCalled();
});

test('a check hands its cancellation to the read', async () => {
  const f = fixture(), controller = new AbortController();
  await f.db.adopt();
  f.read.mockImplementation(async options => {
    expect(options.signal).toBe(controller.signal);
    controller.abort();
    return identity;
  });
  await expect(f.db.check({ signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
});

test.each([[{ state: 'running', startedAt: '500' }, 'running'], [{ state: 'running', startedAt: '501' }, 'gone'],
  [{ state: 'gone' }, 'gone'], [{ state: 'unknown' }, 'unknown']])('process entry %j means %s, without reading storage', async (entry, expected) => {
  const f = fixture();
  expect(f.db.processState()).toBe('unknown');
  await f.db.adopt();
  f.read.mockClear();
  f.readProcess.mockReturnValue(entry);
  expect(f.db.processState()).toBe(expected);
  expect(f.read).not.toHaveBeenCalled();
});

test('the process can be looked at while a check is still waiting for storage', async () => {
  const f = fixture();
  await f.db.adopt();
  let finish;
  f.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const check = f.db.check();
  expect(f.db.processState()).toBe('running');
  finish(identity); await check;
});

test.each([[{ state: 'gone' }], [{ state: 'unknown' }]])('a database process that cannot be confirmed is not adopted: %j', async entry => {
  const f = fixture();
  f.readProcess.mockReturnValue(entry);
  await expect(f.db.adopt()).rejects.toThrow('process_unconfirmed');
  await expect(f.db.stop()).rejects.toThrow('not_adopted');
});

test('a process number that is given to another process during the adoption is refused', async () => {
  const f = fixture();
  f.readProcess.mockReturnValueOnce({ state: 'running', startedAt: '500' }).mockReturnValue({ state: 'running', startedAt: '900' });
  await expect(f.db.adopt()).rejects.toThrow('process_unconfirmed');
});

test('after a crash no stop command goes to the process that has the number now', async () => {
  const f = fixture();
  await f.db.adopt();
  f.readProcess.mockReturnValue({ state: 'running', startedAt: '900' });
  f.command.mockResolvedValue({ stdout: 'Database cluster state: in production\n' });
  await expect(f.db.stop()).rejects.toThrow('shutdown_unconfirmed');
  expect(f.command.mock.calls.map(call => call[0])).toEqual(['control']);
});

test.each([true, false])('missing PID requires clean control data=%s, never sends a stop', async isClean => {
  const f = fixture();
  await f.db.adopt();
  f.command.mockClear();
  f.read.mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }));
  if (!isClean) f.command.mockResolvedValue({ stdout: 'Database cluster state: in production\n' });
  if (isClean) await f.db.stop();
  else await expect(f.db.stop()).rejects.toThrow('shutdown_unconfirmed');
  expect(f.command.mock.calls.map(call => call[0])).toEqual(['control']);
});

test('permission error never causes blind stop', async () => {
  const f = fixture();
  await f.db.adopt();
  f.command.mockClear();
  f.read.mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }));
  await expect(f.db.stop()).rejects.toThrow('denied');
  expect(f.command).not.toHaveBeenCalled();
});

test.each(['adopt', 'stop'])('propagates %s command failure', async method => {
  const f = fixture();
  if (method === 'stop') await f.db.adopt();
  (method === 'stop' ? f.command : f.status).mockRejectedValue(new Error('command failed'));
  await expect(f.db[method]()).rejects.toThrow('command failed');
});

test('a PID that reappears after stop/control confirmation is not clean shutdown', async () => {
  const f = fixture();
  await f.db.adopt();
  f.command.mockResolvedValue(clean);
  await expect(f.db.stop()).rejects.toThrow('shutdown_unconfirmed');
  await expect(f.db.stop()).rejects.toThrow('not_adopted');
  expect(f.command).toHaveBeenCalledTimes(2);
});

test('pending check prevents a concurrent stop command', async () => {
  const f = fixture();
  await f.db.adopt();
  let finish;
  f.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const check = f.db.check();
  await new Promise(resolve => { setImmediate(resolve); });
  await expect(f.db.stop()).rejects.toThrow('operation_busy');
  expect(f.command).not.toHaveBeenCalled();
  finish(identity); await check;
});

test.each(['adopt', 'stop'])('stalled %s identity read has a deadline and cannot issue late commands', async method => {
  jest.useFakeTimers();
  try {
    const f = fixture();
    if (method === 'stop') await f.db.adopt();
    f.status.mockClear();
    let finish;
    f.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const assertion = expect(f.db[method]()).rejects.toMatchObject({ code: 'database_operation_unjoined' });
    await jest.advanceTimersByTimeAsync(method === 'stop' ? 26_000 : 61_000);
    await assertion;
    finish(identity);
    await jest.advanceTimersByTimeAsync(0);
    expect(f.status).not.toHaveBeenCalled();
    expect(f.command).not.toHaveBeenCalled();
    await expect(f.db.stop()).rejects.toThrow('not_adopted');
    await expect(f.db.adopt()).rejects.toThrow('adoption_unavailable');
    expect(jest.getTimerCount()).toBe(0);
  } finally { jest.useRealTimers(); }
});

test.each([[20_000, true], [59_000, true], [70_000, false]])('storage that stalls for %i ms during the start is adopted=%s', async (stall, adopted) => {
  jest.useFakeTimers();
  try {
    const f = fixture();
    f.read.mockImplementationOnce(() => new Promise(resolve => { setTimeout(() => resolve(identity), stall); }));
    const outcome = f.db.adopt().then(() => 'adopted', error => error.code);
    await jest.advanceTimersByTimeAsync(stall);
    expect(await outcome).toBe(adopted ? 'adopted' : 'database_operation_unjoined');
    expect(f.command).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(0);
    expect(jest.getTimerCount()).toBe(0);
  } finally { jest.useRealTimers(); }
});

test.each(['database_probe_timeout', 'database_probe_resource_pressure'])('the start asks the helper again after %s', async code => {
  const f = fixture(), delay = jest.fn(async () => {});
  f.status.mockRejectedValueOnce(failure(code)).mockRejectedValueOnce(failure(code));
  const db = createEmbeddedDatabaseControl({ command: f.command, read: f.read, status: f.status, readProcess: f.readProcess, delay });
  await db.adopt();
  expect(f.status).toHaveBeenCalledTimes(3);
  expect(delay.mock.calls.map(([ms]) => ms)).toEqual([1000, 1000]);
});

test('host cancellation during adoption joins the read without granting ownership', async () => {
  const f = fixture(), controller = new AbortController();
  f.read.mockImplementation(async ({ signal }) => {
    controller.abort();
    await Promise.resolve();
    signal.throwIfAborted();
    return identity;
  });
  await expect(f.db.adopt({ signal: controller.signal })).rejects.toMatchObject({ code: 'database_operation_cancelled' });
  await expect(f.db.stop()).rejects.toThrow('not_adopted');
  expect(f.status).not.toHaveBeenCalled();
  expect(f.command).not.toHaveBeenCalled();
});

test('late stop helper completion cannot run control-data confirmation or retry', async () => {
  jest.useFakeTimers();
  try {
    const f = fixture();
    await f.db.adopt();
    let finish;
    f.command.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const assertion = expect(f.db.stop()).rejects.toMatchObject({ code: 'database_operation_unjoined' });
    await jest.advanceTimersByTimeAsync(26_000); await assertion;
    finish(clean); await jest.advanceTimersByTimeAsync(0);
    expect(f.command.mock.calls.map(call => call[0])).toEqual(['stop']);
    await expect(f.db.stop()).rejects.toThrow('not_adopted');
    expect(jest.getTimerCount()).toBe(0);
  } finally { jest.useRealTimers(); }
});

test('entrypoint retains privilege drop and embedded guard, with sufficient Compose grace', () => {
  const shell = readFileSync(new URL('../../../docker-entrypoint.sh', import.meta.url), 'utf8');
  expect(shell).toContain('exec su-exec classifarr node src/scripts/runEmbeddedSupervisor.mjs --run');
  expect(shell).toContain('exec node src/scripts/runEmbeddedSupervisor.mjs --run');
  expect(shell).toContain('provisionEmbeddedIdentity.mjs --apply');
  const policy = readFileSync(new URL('../bootstrap/embeddedStartupPolicy.mjs', import.meta.url), 'utf8');
  expect(policy).toContain('External schema maintenance is not supported');
  for (const name of ['docker-compose.yml', 'docker-compose.unraid.yml', 'docker-compose.synology.yml']) {
    expect(readFileSync(new URL(`../../../${name}`, import.meta.url), 'utf8')).toContain('stop_grace_period: 60s');
  }
});
