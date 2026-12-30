/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { setImmediate as otherWork } from 'node:timers/promises';

// Long work is written once, as a generator that pauses between its parts. How it is run does not change its result.

/** For workers and small inputs. */
export function finishAtOnce(steps) {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/** Other work of the process gets its turn at every pause, so that no request waits for the whole. */
export async function finishInTurns(steps, signal = null) {
  let step = steps.next();
  while (!step.done) {
    await otherWork();
    signal?.throwIfAborted();
    step = steps.next();
  }
  return step.value;
}
