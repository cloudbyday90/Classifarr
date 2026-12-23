/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { setImmediate } from 'node:timers/promises';

/**
 * Let pending I/O and timers run before the next synchronous step.
 *
 * A step that starts right after an I/O callback shares that loop iteration, so
 * yield before the first step as well as between steps. An abort is rethrown as
 * the signal's own reason, which callers use to tell a deadline from a stop.
 */
export async function yieldEventLoop(signal) {
  signal?.throwIfAborted();
  await setImmediate();
  signal?.throwIfAborted();
}