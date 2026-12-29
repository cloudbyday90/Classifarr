/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { open, unlink, writeFile } from 'node:fs/promises';

/** Why the supervisor stopped the application by itself. The application words them for the Logs page. */
export const STOP_NOTE_REASONS = Object.freeze(['database_process_ended', 'database_lock_missing',
  'database_lock_changed', 'database_start_unconfirmed', 'application_exit']);
export const STOP_NOTE_PATH = '/app/data/logs/supervisor-stop.json';

const MAX_BYTES = 512;
const WRITE_LIMIT_MS = 2000;

/**
 * Leaves one small note for the next start. Best effort: the disk may be the problem, so nobody waits longer than
 * two seconds and no failure is passed on. An unreported older note stays, because it names the first cause.
 */
export async function leaveStopNote(reason, { path = STOP_NOTE_PATH, write = writeFile, now = () => new Date(),
  limitMs = WRITE_LIMIT_MS } = {}) {
  if (!STOP_NOTE_REASONS.includes(reason)) return;
  let timer;
  const expired = new Promise(resolve => { timer = setTimeout(resolve, limitMs); });
  const written = Promise.resolve().then(() => write(path,
    JSON.stringify({ version: 1, reason, stoppedAt: now().toISOString() }), { flag: 'wx', mode: 0o600 }));
  const settled = written.catch(() => {}); // swallow-error: the disk may be the very problem
  try { await Promise.race([settled, expired]); } finally { clearTimeout(timer); }
}

/**
 * A read that fails is passed on: it says nothing about the note, which then stays for the next start.
 * @returns {Promise<{ reason: string, stoppedAt: string } | null>} null when there is no note that can be used
 */
export async function readStopNote({ path = STOP_NOTE_PATH, openFile = open } = {}) {
  let file, text;
  try { file = await openFile(path, 'r'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  try {
    const buffer = Buffer.alloc(MAX_BYTES);
    const { bytesRead } = await file.read(buffer, 0, MAX_BYTES, 0);
    text = buffer.toString('utf8', 0, bytesRead);
  } finally {
    await file.close().catch(() => {}); // swallow-error: the note is already read
  }
  try {
    const note = JSON.parse(text);
    if (note?.version !== 1 || !STOP_NOTE_REASONS.includes(note.reason) || typeof note.stoppedAt !== 'string'
      || Number.isNaN(Date.parse(note.stoppedAt))) return null;
    return { reason: note.reason, stoppedAt: new Date(note.stoppedAt).toISOString() };
  } catch { return null; }
}

export async function removeStopNote({ path = STOP_NOTE_PATH, remove = unlink } = {}) {
  try { await remove(path); } catch { /* There was none, or the folder refuses it. */ }
}
