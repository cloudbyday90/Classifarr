/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import fs from 'node:fs/promises';
import { requiredDumpBytes } from '../preContractDump/diskAdmission.mjs';

/**
 * Free space for a restore. The database keeps its current data until the restore commits, so
 * the backup's whole content is written beside it. Only the database server's own disk counts,
 * and Classifarr can see that one only when the server runs in the same container.
 */

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const isLocalHost = host => typeof host === 'string' && (LOCAL_HOSTS.has(host) || host.startsWith('/'));

/**
 * Free bytes for the database server on the disk that holds its data folder, or null when they
 * cannot be known: another server, a data folder that is not on this system (a server on the
 * host's network), or a setting this role may not read. Never throws.
 */
export async function readDatabaseFreeBytes({ database, statfs = fs.statfs }) {
  if (!isLocalHost(database.pool?.options?.host)) return null;
  try {
    const { rows } = await database.query("SELECT pg_catalog.current_setting('data_directory', true) AS directory");
    const directory = rows[0]?.directory;
    if (typeof directory !== 'string' || !directory.startsWith('/')) return null;
    const stats = await statfs(directory);
    const free = Number(stats.bavail) * Number(stats.bsize);
    return Number.isSafeInteger(free) && free >= 0 ? free : null;
  } catch {
    return null;
  }
}

/**
 * What the page shows for one backup and what a start checks. Needed is what a backup needs too:
 * the database size when it was taken, plus a fifth and 1 GiB. Unknown free space
 * (`availableBytes` null) does not refuse; the page asks the administrator to check instead.
 */
export function assessRestoreSpace({ databaseBytes, freeBytes }) {
  const neededBytes = requiredDumpBytes(databaseBytes);
  return Object.freeze({ enough: freeBytes === null || freeBytes >= neededBytes, neededBytes, availableBytes: freeBytes });
}

/** The two numbers for the page. */
export function describeRestoreSpace(options) {
  const { neededBytes, availableBytes } = assessRestoreSpace(options);
  return { neededBytes, availableBytes };
}
