/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { dumpConnectionEnvironment, PRE_CONTRACT_DUMP_TOOLS } from '../preContractDump/readiness.mjs';
import { PreContractRestoreError } from './reasons.mjs';
import { runRestorePipeline } from './restorePipeline.mjs';

/** The restore's own connection, recognised by name when it has to be ended. */
export const RESTORE_APPLICATION_NAME = 'classifarr-pre-contract-restore';
/** The backup tools plus psql, which runs the restore's one transaction (all from the same PostgreSQL packages). */
export const PRE_CONTRACT_RESTORE_TOOLS = Object.freeze({ ...PRE_CONTRACT_DUMP_TOOLS, psql: '/usr/bin/psql' });
const TOOL_ENVIRONMENT = Object.freeze({ PATH: '/usr/bin:/bin', LANG: 'C' });
const MINUTE = 60_000;
const BYTES_PER_SECOND = 1024 * 1024;
const DATABASE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,62}$/;
const SCHEMA_PRIVILEGES = new Set(['USAGE', 'CREATE']);
const DEFAULT_PRIVILEGES = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN',
  'USAGE', 'EXECUTE']);
const DEFAULT_OBJECT_TYPES = Object.freeze({ r: 'TABLES', S: 'SEQUENCES', f: 'FUNCTIONS', T: 'TYPES' });

/** `max(10 min, size / 1 MiB/s)`, capped at 120 min, from the backup's `databaseBytes`. */
export function restoreTimeLimitMs(databaseBytes) {
  const bytes = Number.isSafeInteger(databaseBytes) && databaseBytes > 0 ? databaseBytes : 0;
  return Math.min(120 * MINUTE, Math.max(10 * MINUTE, Math.ceil(bytes / BYTES_PER_SECOND) * 1000));
}

/**
 * psql's libpq environment: the pool's parameters, nothing inherited, and the session limits
 * lifted for this connection only (the restore is bounded by the pipeline's own timer).
 * Notices (such as what `DROP SCHEMA ... CASCADE` removed) stay on the server, so stderr only
 * carries real problems. Indexes are built without parallel workers: those share their build
 * memory through /dev/shm, and a container's default 64 MB leaves almost no room beside the
 * default maintenance_work_mem. A build that runs out of it fails the whole restore.
 */
export function restoreConnectionEnvironment(connection, { serverMajor = 18 } = {}) {
  const limits = ['statement_timeout=0', 'lock_timeout=0', 'idle_in_transaction_session_timeout=0', 'client_min_messages=warning',
    'max_parallel_maintenance_workers=0', ...(serverMajor >= 17 ? ['transaction_timeout=0'] : [])];
  return { ...dumpConnectionEnvironment(connection), PGAPPNAME: RESTORE_APPLICATION_NAME,
    PGOPTIONS: limits.map(setting => `-c ${setting}`).join(' ') };
}

/** Restores need a plain database name: `--dbname` would read anything with `=` as a connection string. */
export const isRestorableDatabaseName = value => typeof value === 'string' && DATABASE_NAME.test(value);

/**
 * pg_restore's fixed arguments: the archive as SQL on stdout, without owners or grants from the
 * archive (everything belongs to the restoring role, as before). No `--clean`: the schema is
 * replaced as a whole by the preamble instead. The archive path is last.
 */
export const restoreSourceArguments = file => ['--file=-', '--no-owner', '--no-privileges', file];

/**
 * psql's fixed arguments: no startup file, the first error ends it (and the open transaction rolls
 * back), SQL from stdin. No `--single-transaction`: the pipeline writes BEGIN and COMMIT itself.
 */
export function restoreApplyArguments({ database }) {
  if (!isRestorableDatabaseName(database)) throw new PreContractRestoreError('connection_unsupported');
  return ['-X', '-q', '--no-password', '-v', 'ON_ERROR_STOP=1', `--dbname=${database}`, '--file=-'];
}

/** The fixed tool arguments of one restore, as the pipeline runs them. */
export function restoreArguments({ database, file }) {
  return { source: restoreSourceArguments(file), apply: restoreApplyArguments({ database }) };
}

const quoteIdentifier = value => `"${String(value).replaceAll('"', '""')}"`;
const quoteLiteral = value => `'${String(value).replaceAll("'", "''")}'`;
const grantee = value => (value === null ? 'PUBLIC' : quoteIdentifier(value));

/**
 * What `DROP SCHEMA public CASCADE` takes with it besides the objects the backup brings back:
 * the schema's owner, its access list, its comment, and default privileges scoped to it.
 * One literal catalog read.
 */
export async function readPublicSchemaState(queryable) {
  const { rows } = await queryable.query(`SELECT pg_catalog.pg_get_userbyid(n.nspowner) AS owner,
      pg_catalog.obj_description(n.oid, 'pg_namespace') AS comment, n.nspacl IS NULL AS default_acl,
      COALESCE((SELECT json_agg(json_build_object('grantee', CASE WHEN a.grantee = 0 THEN NULL ELSE pg_catalog.pg_get_userbyid(a.grantee) END,
        'privilege', a.privilege_type, 'grantable', a.is_grantable) ORDER BY a.grantee, a.privilege_type)
        FROM pg_catalog.aclexplode(n.nspacl) a), '[]'::json) AS grants,
      COALESCE((SELECT json_agg(json_build_object('role', pg_catalog.pg_get_userbyid(d.defaclrole), 'type', d.defaclobjtype,
        'grantee', CASE WHEN a.grantee = 0 THEN NULL ELSE pg_catalog.pg_get_userbyid(a.grantee) END, 'privilege', a.privilege_type,
        'grantable', a.is_grantable) ORDER BY d.defaclrole, d.defaclobjtype, a.grantee, a.privilege_type)
        FROM pg_catalog.pg_default_acl d CROSS JOIN LATERAL pg_catalog.aclexplode(d.defaclacl) a
        WHERE d.defaclnamespace = n.oid), '[]'::json) AS default_privileges
    FROM pg_catalog.pg_namespace n WHERE n.nspname = 'public'`);
  const row = rows[0];
  if (!row?.owner) throw new PreContractRestoreError('restore_failed');
  return Object.freeze({ owner: row.owner, comment: row.comment ?? null, defaultAcl: row.default_acl === true,
    grants: Object.freeze([...(row.grants ?? [])]), defaultPrivileges: Object.freeze([...(row.default_privileges ?? [])]) });
}

/**
 * The SQL psql runs first, inside the restore's transaction: the public schema and everything
 * in it (tables, functions, extensions installed there) is dropped and created again empty,
 * then given back its owner, access list, comment and scoped default privileges. The archive's
 * SQL then recreates the objects. Privilege names and object types come from a fixed set.
 */
export function publicSchemaPreamble(state) {
  const lines = ['DROP SCHEMA public CASCADE;', 'CREATE SCHEMA public;', `ALTER SCHEMA public OWNER TO ${quoteIdentifier(state.owner)};`];
  if (!state.defaultAcl) {
    lines.push('REVOKE ALL ON SCHEMA public FROM PUBLIC;', `REVOKE ALL ON SCHEMA public FROM ${quoteIdentifier(state.owner)};`);
    for (const grant of state.grants) {
      if (!SCHEMA_PRIVILEGES.has(grant.privilege)) throw new PreContractRestoreError('restore_failed');
      lines.push(`GRANT ${grant.privilege} ON SCHEMA public TO ${grantee(grant.grantee)}${grant.grantable ? ' WITH GRANT OPTION' : ''};`);
    }
  }
  if (state.comment !== null) lines.push(`COMMENT ON SCHEMA public IS ${quoteLiteral(state.comment)};`);
  for (const entry of state.defaultPrivileges) {
    const type = DEFAULT_OBJECT_TYPES[entry.type];
    if (!type || !DEFAULT_PRIVILEGES.has(entry.privilege)) throw new PreContractRestoreError('restore_failed');
    lines.push(`ALTER DEFAULT PRIVILEGES FOR ROLE ${quoteIdentifier(entry.role)} IN SCHEMA public GRANT ${entry.privilege} ON ${type} `
      + `TO ${grantee(entry.grantee)}${entry.grantable ? ' WITH GRANT OPTION' : ''};`);
  }
  return `${lines.join('\n')}\n`;
}

/** A tool failure as a fixed reason: the stderr text is never kept. */
export function classifyRestoreFailure(error) {
  if (error instanceof PreContractRestoreError) return error;
  if (error?.failure === 'cancelled' || error?.message === 'backup_cancelled') return new PreContractRestoreError('cancelled_by_administrator');
  if (error?.failure === 'timeout') return new PreContractRestoreError('restore_timeout');
  if (error?.failure === 'spawn' && ['ENOENT', 'EACCES'].includes(error?.spawnCode)) return new PreContractRestoreError('pg_dump_missing');
  return new PreContractRestoreError('restore_failed');
}

/**
 * Replaces the connected database with the backup in one transaction: pg_restore writes the
 * archive as SQL, psql runs the public-schema preamble and then that SQL between the pipeline's
 * BEGIN and COMMIT, with ON_ERROR_STOP. Both children are bounded together (see
 * runRestorePipeline): no shell, explicit environments, any stderr stops both, SIGKILL on
 * cancel or the time limit, and the COMMIT is written only after the whole archive arrived. Resolves
 * when psql exited cleanly (its transaction committed); otherwise throws a fixed reason.
 */
export async function runPgRestore({ tools, connection, file, signal, timeLimitMs, serverMajor, publicSchema,
  runPipeline = runRestorePipeline }) {
  const args = restoreArguments({ database: connection?.database, file });
  try {
    await runPipeline({
      source: { command: tools.pgRestore, args: args.source, environment: { ...TOOL_ENVIRONMENT } },
      apply: { command: tools.psql, args: args.apply, environment: restoreConnectionEnvironment(connection, { serverMajor }) },
      preamble: publicSchemaPreamble(publicSchema), signal, timeoutMs: timeLimitMs,
    });
  } catch (error) {
    throw classifyRestoreFailure(error);
  }
}
