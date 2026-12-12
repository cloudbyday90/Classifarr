/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Disk and time bounds for one pre-contract backup. Pure arithmetic; no I/O.

const GIB = 1024 * 1024 * 1024;
/** Embeddings compress poorly, so the estimate assumes no compression, plus a fifth and 1 GiB. */
export const DUMP_SPACE_FACTOR = 1.2;
export const DUMP_SPACE_MARGIN_BYTES = GIB;
const MINUTE = 60_000;
export const DUMP_MIN_TIME_LIMIT_MS = 10 * MINUTE;
export const DUMP_MAX_TIME_LIMIT_MS = 60 * MINUTE;
/** Assumed slowest acceptable throughput for the time bound. */
export const DUMP_ASSUMED_BYTES_PER_SECOND = 2 * 1024 * 1024;

const bytes = value => (Number.isSafeInteger(value) && value >= 0 ? value : null);

/** Free bytes required before a backup starts: `databaseBytes × 1.2 + 1 GiB`. */
export function requiredDumpBytes(databaseBytes) {
  const size = bytes(databaseBytes);
  if (size === null) throw new Error('database_size_invalid');
  return Math.ceil(size * DUMP_SPACE_FACTOR) + DUMP_SPACE_MARGIN_BYTES;
}

/** `max(10 min, databaseBytes / 2 MiB per second)`, capped at 60 min; also bounds verification. */
export function dumpTimeLimitMs(databaseBytes) {
  const size = bytes(databaseBytes);
  if (size === null) throw new Error('database_size_invalid');
  const atAssumedRate = Math.ceil(size / DUMP_ASSUMED_BYTES_PER_SECOND) * 1000;
  return Math.min(DUMP_MAX_TIME_LIMIT_MS, Math.max(DUMP_MIN_TIME_LIMIT_MS, atAssumedRate));
}

/**
 * `availableBytes` is the free space for an unprivileged writer (statfs `bavail × bsize`);
 * `reclaimableBytes` is what retention deletes before the backup starts.
 */
export function assessDiskAdmission({ databaseBytes, availableBytes, reclaimableBytes = 0 }) {
  const neededBytes = requiredDumpBytes(databaseBytes);
  const free = bytes(availableBytes);
  if (free === null || bytes(reclaimableBytes) === null) throw new Error('available_space_invalid');
  const usable = free + reclaimableBytes;
  return Object.freeze({ admitted: usable >= neededBytes, neededBytes, availableBytes: usable });
}
