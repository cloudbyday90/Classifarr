/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { access, constants } from 'node:fs/promises';
import { runPostgresToolChild } from '../postgresToolChild.mjs';
import { assessDumpConnection, probeDumpTools, readDumpCatalog } from '../preContractDump/readiness.mjs';
import { readRestoreManifest } from './verifySource.mjs';
import { isRestorableDatabaseName, PRE_CONTRACT_RESTORE_TOOLS } from './restoreTool.mjs';

/** The typed confirmation: the dump id's last 8 characters, its random part (`pcd-<time>-<8 hex>`). */
export const RESTORE_SHORT_ID_LENGTH = 8;
export const restoreShortId = dumpId => (typeof dumpId === 'string' ? dumpId.slice(-RESTORE_SHORT_ID_LENGTH) : '');
export const isRestoreConfirmation = (dumpId, value) => typeof value === 'string' && value.trim().toLowerCase() === restoreShortId(dumpId);

/**
 * Whether the connected role can replace the whole database in place. The restore drops the
 * `public` schema with everything in it and recreates it, extensions included (several of
 * them, such as pg_prewarm and pg_stat_statements, only a superuser can create), so only a
 * superuser can. A restricted runtime role (the selected deployment's `cf_runtime`, an
 * external-schema runtime account) cannot.
 *
 * `outside` counts what the restore would leave behind or collide with because it lives
 * outside `public`: other non-system schemas, publications and large objects. Classifarr
 * keeps everything in `public`; anything else means the database is not one this restore can
 * replace safely. One literal catalog read; nothing is written.
 */
export async function readRestoreAuthority(queryable) {
  const { rows } = await queryable.query(`SELECT
      (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user) AS superuser,
      (SELECT count(*) FROM pg_catalog.pg_namespace n
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'public') AND n.nspname !~ '^pg_')::int AS other_schemas,
      (SELECT count(*) FROM pg_catalog.pg_publication)::int AS publications,
      (SELECT count(*) FROM pg_catalog.pg_largeobject_metadata)::int AS large_objects`);
  const row = rows[0] ?? {};
  const outside = Number(row.other_schemas) + Number(row.publications) + Number(row.large_objects);
  return Object.freeze({ ok: row.superuser === true, superuser: row.superuser === true,
    outside: Number.isFinite(outside) ? outside : 1 });
}

const PSQL_VERSION = /^psql \(PostgreSQL\) (\d{1,4})\b/;

/** psql, the one more tool a restore needs: present, runnable, and as new as pg_restore. */
async function probePsql({ tools, run, canExecute, signal }) {
  try {
    await (canExecute ?? (file => access(file, constants.X_OK)))(tools.psql);
    const chunks = [];
    await run(tools.psql, ['--version'], { environment: { PATH: '/usr/bin:/bin', LANG: 'C' }, signal, timeoutMs: 10_000,
      maxBytes: 4096, onChunk: async chunk => { chunks.push(chunk); } });
    const match = PSQL_VERSION.exec(Buffer.concat(chunks).toString('utf8').trim());
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

/**
 * Every cheap check that decides whether a restore can run here: the tools (pg_restore and
 * psql) and their version against the server, a connection libpq can reuse with a plain
 * database name, a role that can replace the database, nothing outside `public`, and a
 * readable backup directory. `{ ok, reasonId, serverMajor }`.
 */
export async function checkRestoreAvailability({ database, storage, platform = process.platform, tools = PRE_CONTRACT_RESTORE_TOOLS,
  run = runPostgresToolChild, canExecute, signal }) {
  const unavailable = reasonId => Object.freeze({ ok: false, reasonId, serverMajor: null });
  const probe = await probeDumpTools({ platform, tools, run, canExecute, signal });
  if (!probe.ok) return unavailable(probe.reason);
  const psqlMajor = await probePsql({ tools, run, canExecute, signal });
  if (psqlMajor === null) return unavailable('pg_dump_missing');
  const options = database.pool?.options;
  if (!assessDumpConnection(options).ok || !isRestorableDatabaseName(options?.database)) return unavailable('connection_unsupported');
  const catalog = await readDumpCatalog(database);
  if (probe.pgRestore.major < catalog.serverMajor || psqlMajor < probe.pgRestore.major) return unavailable('pg_dump_older_than_server');
  const authority = await readRestoreAuthority(database);
  if (!authority.ok) return unavailable('role_cannot_replace_database');
  if (authority.outside > 0) return unavailable('database_outside_public');
  try {
    if (await storage.inspect() === 'unavailable') return unavailable('storage_unavailable');
  } catch {
    return unavailable('storage_unavailable');
  }
  return Object.freeze({ ok: true, reasonId: null, serverMajor: catalog.serverMajor });
}
/**
 * The kept backups a restore could use: a manifest that parses, both verifications `ok`, and
 * the dump file at its recorded length. Never an attestation (it has no file). Sorted oldest
 * first. An unreadable directory has none.
 */
export async function listRestoreCandidates(storage) {
  let entries;
  try { entries = await storage.list(); } catch { return []; }
  const candidates = [];
  for (const entry of entries.filter(item => item.kind === 'manifest')) {
    const { manifest, reasonId } = await readRestoreManifest(storage, entry.id);
    if (reasonId) continue;
    candidates.push(Object.freeze({ dumpId: manifest.dumpId, shortId: restoreShortId(manifest.dumpId), createdAt: manifest.createdAt,
      bytes: manifest.bytes, databaseBytes: manifest.databaseBytes, heldBefore: manifest.heldBefore, ledgerDigest: manifest.ledgerDigest,
      ledgerCount: manifest.ledgerCount, buildRevision: manifest.buildRevision }));
  }
  return candidates.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

/** Gated files from `filenames` applied in the last `days` days (database clock), with when. */
export async function readRecentlyApplied(queryable, filenames, days) {
  if (!filenames.length) return new Map();
  const { rows } = await queryable.query(`SELECT filename, applied_at FROM public.schema_migrations
    WHERE filename = ANY($1::text[]) AND applied_at > localtimestamp - make_interval(days => $2::int)`, [filenames, days]);
  return new Map(rows.map(row => [row.filename, row.applied_at instanceof Date ? row.applied_at.toISOString() : String(row.applied_at)]));
}
