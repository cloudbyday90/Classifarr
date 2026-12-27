/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import fs from 'node:fs/promises';
import { arrPath } from './reclassificationMoveContract.mjs';
import { positiveDatabaseInteger } from './mediaIdentityValues.mjs';

async function inTime(answer, timeoutMs) {
  let timer;
  const late = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('No answer in time')), timeoutMs);
  });
  try { return await Promise.race([answer, late]); } finally { clearTimeout(timer); }
}

/** Only whether something is there. Its contents are not looked at. */
async function lookAtFolder(folder, lstat, timeoutMs) {
  try {
    await inTime(lstat(folder), timeoutMs);
    return 'present';
  } catch (error) { return error?.code === 'ENOENT' ? 'absent' : 'unknown'; }
}

async function askArr(plan, readRemote, timeoutMs) {
  try {
    const remote = await inTime(readRemote(plan), timeoutMs);
    if (remote === null) return 'not_found';
    const providerId = positiveDatabaseInteger(plan.mediaType === 'movie' ? remote?.tmdbId : remote?.tvdbId);
    // Neither a missing connection nor an answer about something else says anything about the title.
    if (!providerId || Number(remote.id) !== plan.remoteId) return 'unknown';
    if (providerId !== plan.providerId) return 'not_found';
    const folder = arrPath(remote.path);
    return folder === plan.oldPath ? 'old_folder' : folder === plan.newPath ? 'new_folder' : 'other_folder';
  } catch { return 'unknown'; }
}

/**
 * What can be seen of a move that is about to be given up. It never throws and never changes anything: whatever cannot
 * be seen in time is `unknown`.
 *
 * @param {object} plan
 * @param {{ readRemote: (plan: object) => Promise<object | null | undefined>, lstat?: Function, folderTimeoutMs?: number, arrTimeoutMs?: number }} options
 *   `readRemote` gives null when Radarr/Sonarr does not have the title, and undefined when there is no connection to ask
 */
export async function observeMove(plan, { readRemote, lstat = fs.lstat, folderTimeoutMs = 5_000, arrTimeoutMs = 10_000 }) {
  const [oldFolder, newFolder, arr] = await Promise.all([
    lookAtFolder(plan.localOldPath, lstat, folderTimeoutMs),
    lookAtFolder(plan.localNewPath, lstat, folderTimeoutMs),
    askArr(plan, readRemote, arrTimeoutMs),
  ]);
  return { oldFolder, newFolder, arr };
}
