/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { assertCompatibleWorkerEnvironment } from '../bootstrap/embeddedCompatibleWorkerBoundary.mjs';
import { runDatabaseProfilingMaintenance } from '../services/databaseProfilingMaintenance.mjs';
import { RESTORE_VERIFICATION_REQUIRED_EXIT, SchemaRestoreVerificationRequiredError } from '../utils/schemaMaintenanceFailure.mjs';
import { readHeldOutcome, SCHEMA_MAINTENANCE_HELD_EXIT } from '../config/upgradeMaintenanceContract.mjs';

export async function runCompatibleStartupMaintenance({ environment = process.env,
  context = { uid: process.getuid?.(), gid: process.getgid?.(), platform: process.platform,
    cwd: process.cwd(), args: process.argv.slice(2) },
  loadDatabase = () => import('../config/database.mjs'), run = runDatabaseProfilingMaintenance,
  loadSchema = () => import('../services/databaseSchemaMaintenance.mjs'),
} = {}) {
  let database, code = 1;
  try {
    assertCompatibleWorkerEnvironment(environment, context);
    if (context.args.length !== 1 || context.args[0] !== '--assess') return 2;
    database = await loadDatabase();
    const { runDatabaseSchemaMaintenance } = await loadSchema();
    let schema;
    try {
      schema = await runDatabaseSchemaMaintenance({ database, environment: {} });
    } catch (error) {
      if (!(error instanceof SchemaRestoreVerificationRequiredError)) throw error;
      code = RESTORE_VERIFICATION_REQUIRED_EXIT;
    }
    if (schema?.status === 'deferred') code = 75;
    // A held upgrade is not a failure; profiling waits for the normal runtime.
    else if (readHeldOutcome(schema)) code = SCHEMA_MAINTENANCE_HELD_EXIT;
    else if (schema?.status === 'complete') {
      const result = await run({ database });
      code = { already_active: 0, installed: 10, deferred: 20 }[result?.status] ?? 1;
    }
  } catch { code = 1; }
  finally {
    try { await database?.pool.end(); }
    catch { code = 1; }
  }
  return code;
}

if (import.meta.main) {
  // eslint-disable-next-line n/no-process-exit -- bounds connection, SQL and cleanup as one child lifetime
  const timer = setTimeout(() => process.exit(1), 900_000); timer.unref();
  try { process.exitCode = await runCompatibleStartupMaintenance(); }
  finally { clearTimeout(timer); }
}
