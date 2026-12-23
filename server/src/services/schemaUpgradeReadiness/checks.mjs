/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { formatServerVersion, readDatabaseServerVersion } from '../databaseServerVersion.mjs';
import { assessDiskAdmission } from '../preContractDump/diskAdmission.mjs';
import { parseDumpManifest } from '../preContractDump/manifest.mjs';
import { assessDumpConnection, PRE_CONTRACT_DUMP_TOOLS, probeDumpTools, readDumpCatalog } from '../preContractDump/readiness.mjs';
import { readUpgradeWork } from '../uuidReconcile/status.mjs';
import { UUID_RECONCILE_REGISTRY } from '../uuidReconcile/registry.mjs';

/**
 * The scheduled readiness checks: cheap, read-only, no table data and no dump. One literal
 * catalog read in a read-only transaction with short timeouts, the backup tools' `--version`,
 * the backup directory's free space and the manifests already in it, and the saved reconcile
 * work. Each check reports `{ id, state, reasonId, details }` with fixed ids and numbers only.
 */

const item = (id, state, reasonId = null, details = {}) => Object.freeze({ id, state, reasonId, details: Object.freeze(details) });

async function readCatalog(database) {
  return database.withTransaction(async client => {
    await client.query('SET TRANSACTION READ ONLY');
    await client.query("SET LOCAL statement_timeout = '15s'");
    await client.query("SET LOCAL lock_timeout = '1s'");
    const version = await readDatabaseServerVersion(client);
    return { ...await readDumpCatalog(client), version };
  });
}

function postgresCheck(catalog) {
  const { version } = catalog;
  const details = { serverVersion: formatServerVersion(version.versionNum), minimumMajor: version.minimumMajor };
  return version.supported ? item('postgres_version', 'ok', null, details)
    : item('postgres_version', 'blocked', 'postgres_version_unsupported', details);
}

function toolsCheck(probe, connection, catalog) {
  if (!probe.ok) {
    return probe.reason === 'platform_unsupported' ? item('backup_tools', 'notice', 'platform_unsupported')
      : item('backup_tools', 'blocked', 'pg_dump_missing', { serverMajor: catalog.serverMajor });
  }
  const details = { pgDumpVersion: probe.pgDump.version, serverMajor: catalog.serverMajor };
  if (probe.pgDump.major < catalog.serverMajor || probe.pgRestore.major < catalog.serverMajor) {
    return item('backup_tools', 'blocked', 'pg_dump_older_than_server', details);
  }
  if (!connection.ok) return item('backup_tools', 'notice', 'connection_unsupported', details);
  return item('backup_tools', 'ok', null, details);
}

function accessCheck(catalog) {
  const relations = catalog.unreadableRelations + catalog.rowSecuredTables + catalog.unusableSchemas;
  return relations > 0 ? item('table_access', 'blocked', 'role_cannot_read_all_tables', { relations })
    : item('table_access', 'ok');
}

async function spaceCheck(storage, statfs, catalog) {
  try {
    await storage.inspect();
    const space = assessDiskAdmission({ databaseBytes: catalog.databaseBytes, availableBytes: await storage.availableBytes(statfs) });
    const details = { neededBytes: space.neededBytes, availableBytes: space.availableBytes, databaseBytes: catalog.databaseBytes };
    return space.admitted ? item('free_space', 'ok', null, details) : item('free_space', 'blocked', 'space_insufficient', details);
  } catch {
    return item('free_space', 'notice', 'storage_unavailable', { databaseBytes: catalog.databaseBytes });
  }
}

/** Per domain: every enrolment complete, or something paused or failed, or still running. */
export function reconcileCheck(work, registry) {
  const domains = [...new Set(registry.map(enrolment => enrolment.domain))];
  if (domains.length === 0) return item('reconcile', 'ok', 'nothing_to_prepare');
  const rowsOf = domain => work.filter(row => row.domain === domain);
  const prepared = domains.filter(domain => rowsOf(domain).length > 0
    && rowsOf(domain).every(row => row.saved && row.status === 'complete' && row.verifiedAt !== null)).length;
  const attention = domains.filter(domain => rowsOf(domain).some(row => ['failed', 'paused'].includes(row.status))).length;
  const details = { domains: domains.length, prepared, attention };
  if (prepared === domains.length) return item('reconcile', 'ok', 'reconcile_complete', details);
  return attention > 0 ? item('reconcile', 'notice', 'reconcile_needs_attention', details)
    : item('reconcile', 'info', 'reconcile_in_progress', details);
}

/** The newest verified pre-contract backup manifest in the backup directory, if any. */
async function lastBackupCheck(storage) {
  try {
    const manifests = (await storage.list()).filter(entry => entry.kind === 'manifest').reverse();
    for (const entry of manifests) {
      const manifest = parseDumpManifest(await storage.readJson(entry.name));
      if (manifest) return item('last_backup', 'info', null, { createdAt: manifest.createdAt });
    }
    return item('last_backup', 'info', 'backup_never_taken');
  } catch {
    return item('last_backup', 'info', 'backup_never_taken');
  }
}

/**
 * Runs every scheduled check. `database` has `query`, `withTransaction` and `pool.options`.
 * A failed catalog read reports `check_failed` on the checks that depend on it.
 */
export async function runUpgradeReadinessChecks({ database, storage, registry = UUID_RECONCILE_REGISTRY,
  platform = process.platform, tools = PRE_CONTRACT_DUMP_TOOLS, run, canExecute, statfs, now = () => new Date(), signal }) {
  const checkedAt = now().toISOString();
  let catalog = null;
  try { catalog = await readCatalog(database); } catch { catalog = null; }
  const probe = await probeDumpTools({ platform, tools, run, canExecute, signal });
  const connection = assessDumpConnection(database.pool?.options);
  const failed = id => item(id, 'unknown', 'check_failed');
  let reconcile;
  try { reconcile = reconcileCheck(await readUpgradeWork({ database, registry }), registry); } catch { reconcile = failed('reconcile'); }
  const items = [
    catalog ? postgresCheck(catalog) : failed('postgres_version'),
    catalog ? toolsCheck(probe, connection, catalog) : failed('backup_tools'),
    catalog ? accessCheck(catalog) : failed('table_access'),
    catalog ? await spaceCheck(storage, statfs, catalog) : failed('free_space'),
    reconcile,
    await lastBackupCheck(storage),
  ];
  return Object.freeze({ checkedAt, items: Object.freeze(items) });
}
