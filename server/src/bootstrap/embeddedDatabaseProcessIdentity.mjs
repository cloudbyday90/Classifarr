/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { readFileSync } from 'node:fs';

const ENDED_STATES = ['Z', 'X', 'x'];
const ENDED_ERRORS = ['ENOENT', 'ESRCH'];

/**
 * Looks at one process through /proc, which is kernel memory and answers while a disk does not. Synchronous on
 * purpose: a file read that hangs occupies a worker thread, and this must not have to wait for a free one.
 * The start time tells the process from a later one that got the same number.
 *
 * @param {number} pid
 * @param {{ read?: (path: string) => string }} [options]
 * @returns {{ state: 'running', startedAt: string } | { state: 'gone' | 'unknown', startedAt?: undefined }}
 */
// eslint-disable-next-line security/detect-non-literal-fs-filename -- /proc entry of a number that was parsed from digits
export function readProcessIdentity(pid, { read = path => readFileSync(path, 'latin1') } = {}) {
  let text;
  try { text = read(`/proc/${pid}/stat`); }
  catch (error) { return { state: ENDED_ERRORS.includes(error?.code) ? 'gone' : 'unknown' }; }
  // The process name stands in parentheses and can contain spaces and parentheses itself.
  const fields = text.slice(text.lastIndexOf(')') + 2).split(' ');
  if (ENDED_STATES.includes(fields[0])) return { state: 'gone' };
  const startedAt = fields[19];
  return /^\d+$/.test(startedAt) ? { state: 'running', startedAt } : { state: 'unknown' };
}
