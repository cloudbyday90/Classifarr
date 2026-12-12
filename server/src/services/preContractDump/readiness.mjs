/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { runPostgresToolChild } from '../postgresToolChild.mjs';
import { assessDiskAdmission } from './diskAdmission.mjs';

/**
 * Cheap checks that tell whether this installation can take a pre-contract backup: the tools,
 * their version against the server, the connection, the runtime role's read access, and disk
 * space. Each is reusable on its own (the upgrade readiness card runs them on a schedule).
 * None reads table data; the only SQL is one literal catalog read.
 */

/** Fixed tool paths in the image (`/usr/bin/pg_dump` links to the PostgreSQL 18 client). */
export const PRE_CONTRACT_DUMP_TOOLS = Object.freeze({ pgDump: '/usr/bin/pg_dump', pgRestore: '/usr/bin/pg_restore' });
const TOOL_ENVIRONMENT = Object.freeze({ PATH: '/usr/bin:/bin', LANG: 'C' });
const VERSION = /^(pg_dump|pg_restore) \(PostgreSQL\) ([0-9.]{1,12})/;
const VERSION_PART = /^\d{1,4}$/;

/** Parses `pg_dump (PostgreSQL) 18.7` and the like into `{ tool, major, version }`, or null. */
export function parseToolVersion(text) {
  const match = VERSION.exec(String(text).trim());
  const parts = match ? match[2].split('.').slice(0, 2) : [];
  if (!match || !parts.every(part => VERSION_PART.test(part)) || parts[0].length > 3) return null;
  return Object.freeze({ tool: match[1], major: Number(parts[0]), version: parts.join('.') });
}

async function readToolVersion(path, { run, signal }) {
  const chunks = [];
  await run(path, ['--version'], { environment: { ...TOOL_ENVIRONMENT }, signal, timeoutMs: 10_000, maxBytes: 4096,
    onChunk: async chunk => { chunks.push(chunk); } });
  return parseToolVersion(Buffer.concat(chunks).toString('utf8'));
}

/**
 * `{ ok: true, pgDump, pgRestore }` with `{ major, version }` each, or `{ ok: false, reason }`
 * with `platform_unsupported` or `pg_dump_missing`. The tools only run inside the Linux image.
 * @public Reused by the upgrade readiness card.
 */
export async function probeDumpTools({ platform = process.platform, tools = PRE_CONTRACT_DUMP_TOOLS,
  run = runPostgresToolChild, canExecute = path => access(path, constants.X_OK), signal } = {}) {
  if (platform !== 'linux') return Object.freeze({ ok: false, reason: 'platform_unsupported' });
  try {
    await canExecute(tools.pgDump);
    await canExecute(tools.pgRestore);
  } catch {
    return Object.freeze({ ok: false, reason: 'pg_dump_missing' });
  }
  try {
    const pgDump = await readToolVersion(tools.pgDump, { run, signal });
    const pgRestore = await readToolVersion(tools.pgRestore, { run, signal });
    if (pgDump?.tool !== 'pg_dump' || pgRestore?.tool !== 'pg_restore') return Object.freeze({ ok: false, reason: 'pg_dump_missing' });
    return Object.freeze({ ok: true, pgDump, pgRestore });
  } catch {
    return Object.freeze({ ok: false, reason: 'pg_dump_missing' });
  }
}

/**
 * The pool's connection parameters must be usable by libpq through plain environment
 * variables: host (or socket directory), port, database and user as text, no TLS options.
 */
export function assessDumpConnection(options) {
  const text = value => typeof value === 'string' && value.length > 0 && value.length <= 1024 && !/[\0\r\n]/.test(value);
  const port = Number(options?.port ?? 5432);
  if (!options || options.ssl || options.connectionString || !text(options.host) || !text(options.database)
    || !text(options.user) || !Number.isInteger(port) || port < 1 || port > 65535
    || (options.password !== undefined && options.password !== null && typeof options.password !== 'string')) {
    return Object.freeze({ ok: false, reason: 'connection_unsupported' });
  }
  return Object.freeze({ ok: true, reason: null });
}

/** libpq environment for the tools: the pool's parameters and nothing inherited. */
export function dumpConnectionEnvironment(options) {
  const environment = { ...TOOL_ENVIRONMENT, PGCONNECT_TIMEOUT: '5', PGHOST: options.host,
    PGPORT: String(options.port ?? 5432), PGDATABASE: options.database, PGUSER: options.user,
    PGAPPNAME: 'classifarr-pre-contract-backup', PGSSLMODE: 'disable' };
  if (typeof options.password === 'string' && options.password) environment.PGPASSWORD = options.password;
  return environment;
}

/**
 * One literal catalog read: server version, database size, the base tables a dump writes data
 * for (ordinary tables outside system schemas, not extension members), relations and schemas
 * the current role cannot read, and row-secured tables that would block a dump.
 * @public Reused by the upgrade readiness card.
 */
export async function readDumpCatalog(queryable) {
  const { rows } = await queryable.query(`WITH relations AS (
      SELECT c.oid, c.relkind, c.relrowsecurity, c.relowner
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p', 'S', 'm')
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND n.nspname !~ '^pg_(toast|temp_|toast_temp_)'
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
          WHERE d.classid = 'pg_catalog.pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
    )
    SELECT current_setting('server_version_num')::int AS server_version_num,
      pg_catalog.pg_database_size(current_database())::text AS database_bytes,
      (SELECT count(*) FROM relations WHERE relkind = 'r')::int AS base_tables,
      (SELECT count(*) FROM relations WHERE NOT pg_catalog.has_table_privilege(oid, 'SELECT'))::int AS unreadable_relations,
      (SELECT count(*) FROM relations r WHERE r.relkind IN ('r', 'p') AND r.relrowsecurity
        AND NOT pg_catalog.pg_has_role(r.relowner, 'USAGE')
        AND NOT (SELECT rolbypassrls FROM pg_catalog.pg_roles WHERE rolname = current_user))::int AS row_secured_tables,
      (SELECT count(*) FROM pg_catalog.pg_namespace n
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_(toast|temp_|toast_temp_)'
          AND NOT pg_catalog.has_schema_privilege(n.oid, 'USAGE'))::int AS unusable_schemas`);
  const row = rows[0] ?? {};
  const serverVersionNum = Number(row.server_version_num);
  const databaseBytes = Number(row.database_bytes);
  if (!Number.isSafeInteger(serverVersionNum) || !Number.isSafeInteger(databaseBytes)) throw new Error('dump_catalog_unreadable');
  return Object.freeze({
    serverVersionNum,
    serverMajor: Math.floor(serverVersionNum / 10000),
    databaseBytes,
    baseTables: Number(row.base_tables),
    unreadableRelations: Number(row.unreadable_relations),
    rowSecuredTables: Number(row.row_secured_tables),
    unusableSchemas: Number(row.unusable_schemas),
  });
}

/**
 * Combines the tool probe, the connection check and the catalog read. `{ ok: true }` or
 * `{ ok: false, reason }` with one of the unavailable reasons.
 */
export function assessDumpTools({ tools, connection, catalog }) {
  if (!tools.ok) return Object.freeze({ ok: false, reason: tools.reason });
  if (!connection.ok) return Object.freeze({ ok: false, reason: connection.reason });
  if (tools.pgDump.major < catalog.serverMajor || tools.pgRestore.major < catalog.serverMajor) {
    return Object.freeze({ ok: false, reason: 'pg_dump_older_than_server' });
  }
  if (catalog.unreadableRelations > 0 || catalog.rowSecuredTables > 0 || catalog.unusableSchemas > 0) {
    return Object.freeze({ ok: false, reason: 'role_cannot_read_all_tables' });
  }
  return Object.freeze({ ok: true, reason: null });
}

/**
 * Every cheap check at once, without taking a backup: what the readiness card shows.
 * `database` has `query` and `pool.options`; `storage` is the backup directory.
 * @public Reused by the upgrade readiness card.
 */
export async function checkPreContractDumpReadiness({ database, storage, platform, tools, run, canExecute, statfs, signal }) {
  const probe = await probeDumpTools({ platform, tools, run, canExecute, signal });
  const connection = assessDumpConnection(database.pool?.options);
  const catalog = await readDumpCatalog(database);
  const verdict = assessDumpTools({ tools: probe, connection, catalog });
  let storageState = 'ok';
  let space = null;
  try {
    storageState = await storage.inspect();
    space = assessDiskAdmission({ databaseBytes: catalog.databaseBytes, availableBytes: await storage.availableBytes(statfs) });
  } catch {
    storageState = 'unavailable';
  }
  const reason = verdict.ok ? (storageState === 'unavailable' ? 'storage_unavailable' : null) : verdict.reason;
  return Object.freeze({ ok: reason === null && space?.admitted === true, unavailableReason: reason, tools: probe, catalog,
    storage: storageState, space });
}
