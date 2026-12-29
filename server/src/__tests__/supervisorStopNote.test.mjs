/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { leaveStopNote, readStopNote, removeStopNote, STOP_NOTE_REASONS } from '../utils/supervisorStopNote.mjs';

let folder, path;
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), 'classifarr-stop-note-')); path = join(folder, 'supervisor-stop.json'); });
afterEach(async () => { await rm(folder, { recursive: true, force: true }); });

const at = new Date('2027-01-02T03:04:05.678Z');

test.each([...STOP_NOTE_REASONS])('%s is left, read and removed', async reason => {
  await leaveStopNote(reason, { path, now: () => at });
  expect(await readStopNote({ path })).toEqual({ reason, stoppedAt: at.toISOString() });
  await removeStopNote({ path });
  expect(await readStopNote({ path })).toBeNull();
});

test('an unreported note is kept, because it names the first cause', async () => {
  await leaveStopNote('database_process_ended', { path, now: () => at });
  await leaveStopNote('database_start_unconfirmed', { path });
  expect(await readStopNote({ path })).toEqual({ reason: 'database_process_ended', stoppedAt: at.toISOString() });
});

test('only a known reason is written, and the file holds nothing else', async () => {
  await leaveStopNote('private details', { path });
  await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  await leaveStopNote('application_exit', { path, now: () => at });
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ version: 1, reason: 'application_exit', stoppedAt: at.toISOString() });
});

test('a full or read-only folder and a disk that never answers do not hold the stop', async () => {
  for (const code of ['ENOSPC', 'EROFS', 'EACCES']) {
    await expect(leaveStopNote('application_exit', { path, write: async () => { throw Object.assign(new Error('x'), { code }); } })).resolves.toBeUndefined();
  }
  jest.useFakeTimers();
  try {
    let done = false;
    const left = leaveStopNote('application_exit', { path, write: () => new Promise(() => {}) }).then(() => { done = true; });
    await jest.advanceTimersByTimeAsync(1999);
    expect(done).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await left;
    expect(jest.getTimerCount()).toBe(0);
  } finally { jest.useRealTimers(); }
});

test.each(['', '{', 'null', '[]', '{"version":2,"reason":"application_exit","stoppedAt":"2027-01-02T03:04:05Z"}',
  '{"version":1,"reason":"private details","stoppedAt":"2027-01-02T03:04:05Z"}', '{"version":1,"reason":"application_exit","stoppedAt":"later"}',
  '{"version":1,"reason":"application_exit"}', 'x'.repeat(5000)])('unusable content %# is no note', async content => {
  await writeFile(path, content);
  expect(await readStopNote({ path })).toBeNull();
});

test('a read that fails says nothing about the note, so it is not taken for a missing one', async () => {
  for (const code of ['EIO', 'EMFILE', 'EACCES']) {
    await expect(readStopNote({ path, openFile: async () => { throw Object.assign(new Error('x'), { code }); } })).rejects.toMatchObject({ code });
  }
  const file = { read: async () => { throw Object.assign(new Error('x'), { code: 'EIO' }); }, close: jest.fn(async () => {}) };
  await expect(readStopNote({ path, openFile: async () => file })).rejects.toMatchObject({ code: 'EIO' });
  expect(file.close).toHaveBeenCalledTimes(1);
});

test('removing a note that is not there is no error', async () => {
  await expect(removeStopNote({ path })).resolves.toBeUndefined();
});
