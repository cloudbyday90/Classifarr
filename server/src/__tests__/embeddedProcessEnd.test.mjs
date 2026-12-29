/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, jest, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { endLifecycleProcess } from '../bootstrap/embeddedProcessEnd.mjs';

const processRef = (...answers) => ({ pid: 77, exit: jest.fn(), kill: jest.fn(),
  getActiveResourcesInfo: () => (answers.length > 1 ? answers.shift() : answers[0]) });
const waits = () => jest.fn(async () => {});

test.each([0, 1, 3])('without unfinished file work the process exits with %i at once', async code => {
  const ref = processRef(['PipeWrap', 'Timeout']), delay = waits();
  await endLifecycleProcess(code, { processRef: ref, delay });
  expect(ref.exit.mock.calls).toEqual([[code]]);
  expect(ref.kill).not.toHaveBeenCalled(); expect(delay).not.toHaveBeenCalled();
});

test.each(['FSReqPromise', 'FSReqCallback', 'FileHandleCloseReq'])('an unfinished %s would hold process.exit(), so a failure ends with a kill', async name => {
  const ref = processRef(['PipeWrap', name]), delay = waits();
  await endLifecycleProcess(1, { processRef: ref, delay });
  expect(ref.kill.mock.calls).toEqual([[77, 'SIGKILL']]);
  expect(ref.exit).not.toHaveBeenCalled();
  expect(delay.mock.calls.reduce((sum, [ms]) => sum + ms, 0)).toBe(500);
});

test('file work that finishes in time keeps the exit code of the failure', async () => {
  const ref = processRef(['FSReqPromise'], ['FSReqPromise'], ['PipeWrap']), delay = waits();
  await endLifecycleProcess(3, { processRef: ref, delay });
  expect(ref.exit.mock.calls).toEqual([[3]]); expect(ref.kill).not.toHaveBeenCalled();
  expect(delay).toHaveBeenCalledTimes(2);
});

test('a clean stop is never turned into a kill', async () => {
  const ref = processRef(['FSReqPromise']);
  await endLifecycleProcess(0, { processRef: ref });
  expect(ref.kill).not.toHaveBeenCalled();
  expect(ref.exit).toHaveBeenCalledWith(0);
});

test('in a real process a file operation that has just finished is not taken for a hung one', () => {
  const module = new URL('../bootstrap/embeddedProcessEnd.mjs', import.meta.url).href;
  const { status, signal, stdout } = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { readFile } from 'node:fs/promises';
    import { endLifecycleProcess } from ${JSON.stringify(module)};
    await readFile('/there/is/no/such/file').catch(() => {});
    process.stdout.write(process.getActiveResourcesInfo().filter(name => name.startsWith('FSReq')).join());
    await endLifecycleProcess(3);`], { encoding: 'utf8', timeout: 20_000, env: { ...process.env, NODE_OPTIONS: '' } });
  expect({ status, signal, listed: stdout }).toEqual({ status: 3, signal: null, listed: 'FSReqPromise' });
});
