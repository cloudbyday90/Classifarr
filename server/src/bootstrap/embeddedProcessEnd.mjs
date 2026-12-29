/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { setTimeout as sleep } from 'node:timers/promises';

const GRACE_MS = 500;
const STEP_MS = 25;
const FILE_WORK = /^(?:FSReq|FileHandleCloseReq)/;

/**
 * Ends a lifecycle process. process.exit() waits for every worker thread, so a file operation that storage never
 * answers would keep the process, and with it the container, running after a failure. A restart policy would then
 * never see the end. Only a kill leaves such a thread behind.
 *
 * Node.js still lists a file operation at the moment when it finishes. Only one that stays listed hangs.
 */
export async function endLifecycleProcess(code, { processRef = process, delay = sleep } = {}) {
  const unfinished = () => code !== 0 && processRef.getActiveResourcesInfo().some(name => FILE_WORK.test(name));
  for (let waited = 0; waited < GRACE_MS && unfinished(); waited += STEP_MS) await delay(STEP_MS);
  if (unfinished()) processRef.kill(processRef.pid, 'SIGKILL');
  else processRef.exit(code);
}
