/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { runPostgresToolChild } from '../postgresToolChild.mjs';
import { PreContractDumpError } from './reasons.mjs';
import { classifyDumpFailure, classifyToolStderr } from './dump.mjs';

const TOOL_ENVIRONMENT = Object.freeze({ PATH: '/usr/bin:/bin', LANG: 'C' });
const TABLE_DATA = /^\d+; \d+ \d+ TABLE DATA /;
const MAX_LIST_BYTES = 64 * 1024 * 1024;

/**
 * Reads `pg_restore --list` output. The table of contents parsed when the header names the
 * custom format; `tableDataEntries` counts its `TABLE DATA` entries (one per base table, empty
 * tables included).
 */
export function parseRestoreList(text) {
  const lines = String(text).split(/\r?\n/);
  const parsed = lines.some(line => /^;\s+Format: CUSTOM\s*$/.test(line))
    && lines.some(line => /^;\s+TOC Entries: \d+\s*$/.test(line));
  return Object.freeze({ parsed, tableDataEntries: lines.filter(line => TABLE_DATA.test(line)).length });
}

/** Streamed SHA-256 and byte count of a file. */
export async function hashFile(path, { signal, openStream = createReadStream } = {}) {
  const digest = createHash('sha256');
  let bytes = 0;
  for await (const chunk of openStream(path, { signal, highWaterMark: 1024 * 1024 })) {
    digest.update(chunk);
    bytes += chunk.length;
  }
  return Object.freeze({ sha256: digest.digest('hex'), bytes });
}

/**
 * Verifies a finished archive three ways:
 * 1. `pg_restore --list`: the table of contents parses and has one `TABLE DATA` entry for each
 *    base table counted from the catalog before the dump.
 * 2. `pg_restore --file=/dev/null`: every object decompresses and is emitted, so the archive
 *    is readable end to end.
 * 3. Streamed SHA-256 over the file, with its length.
 * Each tool run has the backup's time limit and is cancellable. Throws a fixed reason.
 */
export async function verifyDumpArchive({ storage, tools, file, baseTables, signal, timeLimitMs,
  run = runPostgresToolChild, openStream = createReadStream }) {
  const path = storage.path(file);
  const chunks = [];
  try {
    await run(tools.pgRestore, ['--list', path], { environment: { ...TOOL_ENVIRONMENT }, signal, timeoutMs: timeLimitMs,
      maxBytes: MAX_LIST_BYTES, classifyStderr: classifyToolStderr, onChunk: async chunk => { chunks.push(chunk); } });
  } catch (error) {
    throw classifyDumpFailure(error, 'verify_list_failed');
  }
  const list = parseRestoreList(Buffer.concat(chunks).toString('utf8'));
  if (!list.parsed) throw new PreContractDumpError('verify_list_failed');
  if (list.tableDataEntries !== baseTables) {
    throw new PreContractDumpError('verify_table_count_mismatch', { tableDataEntries: list.tableDataEntries, baseTables });
  }
  try {
    await run(tools.pgRestore, ['--file=/dev/null', path], { environment: { ...TOOL_ENVIRONMENT }, signal,
      timeoutMs: timeLimitMs, requireOutput: false, maxBytes: 64 * 1024, classifyStderr: classifyToolStderr });
  } catch (error) {
    throw classifyDumpFailure(error, 'verify_read_failed');
  }
  let hashed;
  try {
    hashed = await hashFile(path, { signal, openStream });
  } catch {
    throw signal?.aborted ? classifyDumpFailure({ failure: 'cancelled' }) : new PreContractDumpError('verify_read_failed');
  }
  const stat = await storage.stat(file);
  if (!stat || stat.bytes !== hashed.bytes) throw new PreContractDumpError('verify_read_failed');
  return Object.freeze({ tableDataEntries: list.tableDataEntries, sha256: hashed.sha256, bytes: hashed.bytes,
    verification: Object.freeze({ list: 'ok', readThrough: 'ok' }) });
}
