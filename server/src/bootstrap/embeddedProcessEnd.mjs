/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/**
 * Ends a lifecycle process. process.exit() waits for every worker thread, so a file operation that storage never
 * answers would keep the process, and with it the container, running after a failure. A restart policy would then
 * never see the end. Only a kill leaves such a thread behind.
 */
export function endLifecycleProcess(code, { processRef = process } = {}) {
  const unfinished = processRef.getActiveResourcesInfo().some(name => /^(?:FSReq|FileHandleCloseReq)/.test(name));
  if (code !== 0 && unfinished) processRef.kill(processRef.pid, 'SIGKILL');
  else processRef.exit(code);
}