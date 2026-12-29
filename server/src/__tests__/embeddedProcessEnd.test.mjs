/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import { endLifecycleProcess } from '../bootstrap/embeddedProcessEnd.mjs';

const processRef = active => ({ pid: 77, exit: jest.fn(), kill: jest.fn(), getActiveResourcesInfo: () => active });

test.each([0, 1, 3])('without unfinished file work the process exits with %i', code => {
  const ref = processRef(['PipeWrap', 'Timeout']);
  endLifecycleProcess(code, { processRef: ref });
  expect(ref.exit.mock.calls).toEqual([[code]]);
  expect(ref.kill).not.toHaveBeenCalled();
});

test.each(['FSReqPromise', 'FSReqCallback', 'FileHandleCloseReq'])('an unfinished %s would hold process.exit(), so a failure ends with a kill', name => {
  const ref = processRef(['PipeWrap', name]);
  endLifecycleProcess(1, { processRef: ref });
  expect(ref.kill.mock.calls).toEqual([[77, 'SIGKILL']]);
  expect(ref.exit).not.toHaveBeenCalled();
});

test('a clean stop is never turned into a kill', () => {
  const ref = processRef(['FSReqPromise']);
  endLifecycleProcess(0, { processRef: ref });
  expect(ref.kill).not.toHaveBeenCalled();
  expect(ref.exit).toHaveBeenCalledWith(0);
});
