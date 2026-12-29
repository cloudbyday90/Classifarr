/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { selectEmbeddedMigration } from './embeddedMigrationSelection.mjs';
import { runEmbeddedSupervisor } from './embeddedSupervisor.mjs';

/** Trusted composition inside a held journal lease; never a saved-template mode.
 * The adapter owns bounded start/adopt and cleanup of a partial start. The caller
 * must terminate the container on failure rather than release it for new work.
 * Normal mode may compose startUpgradeApplication: a held schema update then starts
 * upgrade maintenance, with the shared supervisor's one maintenance re-run on ready.
 */
export async function runSelectedEmbeddedStartup({ journal, binding, verify, database,
  startMaintenance, startApplication, attachRuntimeMaintenance = null, startUpgradeApplication = null,
  processRef = process, report = () => {},
  maintenanceOnly = false, restoreHttp = false, delay = undefined,
}) {
  if (typeof verify !== 'function'
    || typeof maintenanceOnly !== 'boolean' || typeof restoreHttp !== 'boolean'
    || (restoreHttp ? maintenanceOnly || startMaintenance !== null || attachRuntimeMaintenance !== null
      : typeof startMaintenance !== 'function')
    || (maintenanceOnly ? startApplication != null || attachRuntimeMaintenance != null : typeof startApplication !== 'function')
    || (startUpgradeApplication !== null && (typeof startUpgradeApplication !== 'function' || restoreHttp || maintenanceOnly))
    || !['adopt', 'check', 'processState', 'stop'].every(key => typeof database?.[key] === 'function')) {
    throw new Error('selected_startup_composition_invalid');
  }
  return runEmbeddedSupervisor({
    database: {
      async adopt({ signal }) {
        signal.throwIfAborted();
        await selectEmbeddedMigration({ journal, binding, verify: async () => {
          signal.throwIfAborted();
          await verify({ signal });
          signal.throwIfAborted();
        } });
        signal.throwIfAborted();
        await database.adopt({ signal });
      },
      check: options => database.check(options),
      processState: () => database.processState(),
      stop: () => database.stop(),
    },
    startMaintenance, startApplication, attachRuntimeMaintenance, startUpgradeApplication,
    processRef, report, maintenanceTimeoutMs: 920_000, maintenanceOnly, delay,
  });
}
