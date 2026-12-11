/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { readOperatingMode } from '../config/operatingMode.mjs';
import { acquireNormalRuntimeAdmission, acquireUpgradeMaintenanceAdmission } from './runtimeAdmission.mjs';
import { readSchemaMaintenanceMode } from '../config/schemaMaintenanceMode.mjs';
import { verifyRuntimeSchemaReadiness, verifySupervisedSchemaReadiness } from '../services/databaseSchemaReadiness.mjs';
import { readEmbeddedSchemaHandoff } from '../config/embeddedSchemaHandoff.mjs';
import { readHeldOutcome } from '../config/upgradeMaintenanceContract.mjs';
import { runStartupSchemaMigrations } from './startupSchemaMigrations.mjs';
import { loadOllamaRoutingStartup, bindOllamaRoutingLifetime } from './ollamaRoutingStartup.mjs';

const HELD = Symbol('held');

/**
 * Three runtimes: restore (explicit, takes precedence), upgrade maintenance (entered only
 * when this application detects a held upgrade) and normal. Upgrade maintenance never runs
 * normal readiness or shared admission; it holds the maintenance lock exclusively.
 */
export async function startApplication({
  database,
  environment = process.env,
  processRef = process,
  acquireAdmission = acquireNormalRuntimeAdmission,
  acquireUpgradeAdmission = acquireUpgradeMaintenanceAdmission,
  verifySchema = verifyRuntimeSchemaReadiness,
  verifySupervisedSchema = verifySupervisedSchemaReadiness,
  runInProcessMigrations = runStartupSchemaMigrations,
  onAdmissionLost,
  loadNormal = () => import('./normalRuntime.mjs'),
  loadRestore = () => import('./restoreRuntime.mjs'),
  loadUpgrade = () => import('./upgradeRuntime.mjs'),
  loadRouting = loadOllamaRoutingStartup,
}) {
  const mode = readOperatingMode(environment);
  const externalSchema = readSchemaMaintenanceMode(environment) === 'external';
  const handoff = readEmbeddedSchemaHandoff(environment);
  const supervisedSchema = handoff === 'supervised';
  if (mode === 'restore') {
    if (externalSchema) throw new Error('Restore requires a separate maintenance process; external runtime credentials cannot restore.');
    const runtime = await loadRestore();
    return runtime.startRestoreServer({ database });
  }
  if (typeof onAdmissionLost !== 'function') throw new Error('Normal startup requires a fail-stop handler.');
  const startUpgrade = async ({ held, rerun, schemaEnvironment }) => {
    const admission = await acquireUpgradeAdmission({ database, onLost: onAdmissionLost });
    processRef.once('exit', admission.release);
    admission.assertHealthy();
    const runtime = await loadUpgrade();
    admission.assertHealthy();
    return runtime.startUpgradeServer({ database, held, rerun, schemaEnvironment });
  };
  // The supervisor's maintenance child held the upgrade; the upgrade runtime re-checks the hold itself.
  if (handoff === 'held' || handoff === 'held_final') {
    return startUpgrade({ held: null, rerun: handoff === 'held' ? 'supervisor' : 'restart', schemaEnvironment: {} });
  }
  const inProcessSchema = !externalSchema && !supervisedSchema;
  const routing = await loadRouting(environment);
  const closeRouting = bindOllamaRoutingLifetime(routing, processRef);
  const startNormal = async () => {
    const admission = await acquireAdmission({ database, onLost: routing ? () => { closeRouting(); onAdmissionLost(); } : onAdmissionLost,
      ...(externalSchema || supervisedSchema ? { seedMissingGate: async () => false } : {}) });
    processRef.once('exit', admission.release);
    // A held upgrade releases shared admission so upgrade maintenance can take it exclusively.
    const yieldTo = held => {
      processRef.removeListener('exit', admission.release);
      admission.release();
      return { [HELD]: held };
    };
    admission.assertHealthy();
    if (externalSchema) {
      try { await verifySchema({ database, environment }); }
      catch (error) {
        const held = readHeldOutcome(error);
        if (!held) throw error;
        return yieldTo(held);
      }
      admission.assertHealthy();
    }
    if (supervisedSchema) {
      await verifySupervisedSchema({ database });
      admission.assertHealthy();
    }
    if (inProcessSchema) {
      const held = readHeldOutcome(await runInProcessMigrations());
      if (held) return yieldTo(held);
      admission.assertHealthy();
    }
    // Normal service constructors must not run before admission or after cancellation.
    routing?.run(() => {});
    const runtime = await loadNormal();
    admission.assertHealthy();
    routing?.run(() => {});
    runtime.registerServerProcessHandlers();
    const server = await runtime.startServer({ database });
    server?.once?.('close', closeRouting);
    try { routing?.run(() => {}); }
    catch (error) { server?.close?.(); throw error; }
    return server;
  };
  let started;
  try { started = await (routing ? routing.run(startNormal) : startNormal()); }
  catch (error) { closeRouting(); throw error; }
  if (!started?.[HELD]) return started;
  closeRouting();
  return startUpgrade({ held: started[HELD], rerun: 'restart', schemaEnvironment: environment });
}
