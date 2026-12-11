/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { migrationRunner } from '../config/migrations.mjs';
import { readHeldOutcome } from '../config/upgradeMaintenanceContract.mjs';
import { createLogger } from '../utils/logger.mjs';

const logger = createLogger('Preflight');
const completedRunners = new WeakSet();

/**
 * The bare in-process start's schema step, run under normal runtime admission before any
 * normal service is imported. A held result is returned so the caller can start upgrade
 * maintenance mode instead; it is never reported as complete.
 */
export async function runStartupSchemaMigrations({ migrationRunnerService = migrationRunner } = {}) {
  let result;
  try {
    result = await migrationRunnerService.run();
  } catch (migrationError) {
    logger.error('Migration error:', { error: migrationError.message });
    throw migrationError;
  }
  const held = readHeldOutcome(result);
  if (held) {
    logger.warn('Database update held; starting upgrade maintenance mode', { heldBefore: held.heldBefore, reasons: held.reasons });
    return result;
  }
  completedRunners.add(migrationRunnerService);
  logger.info(`Migrations complete (${result.total} total, ${result.applied} newly applied)`);
  return result;
}

/** True once this runner completed in this process, so preflight does not run it twice. */
export function hasCompletedStartupSchemaMigrations(migrationRunnerService) {
  return completedRunners.has(migrationRunnerService);
}
