/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import * as db from '../config/database.mjs';
import { createLogger } from '../utils/logger.mjs';
import { createInventoryDescriptionRefreshRepository } from './inventoryDescriptionRefreshRepository.mjs';
import { createInventoryDescriptionVectorCache } from './inventoryDescriptionVectorCache.mjs';
import { createInventoryDescriptionRefreshWorker } from './inventoryDescriptionRefreshWorker.mjs';
import { createLocalStudyEmbeddingClient } from './localStudyEmbeddingClient.mjs';
import { getInventoryDescriptionRefreshRevision } from './inventoryDescriptionRefreshSignal.mjs';
import { createInventoryDescriptionRecovery } from './inventoryDescriptionRecovery.mjs';
import { recordDescriptionRepresentation } from './inventoryDescriptionRepresentationCheckpoint.mjs';
import { withInventoryRefreshReadiness } from './inventoryRefreshReadinessGuard.mjs';
import { READINESS_SCOPES } from '../utils/databaseReadinessAdmission.mjs';
import { createDescriptionRefreshTaskError } from './inventoryDescriptionRefreshFailure.mjs';
import { createInventoryRefreshReadinessDiagnostics } from './inventoryRefreshReadinessDiagnostics.mjs';
import { withSizeLimit } from './sizeLimitNotice.mjs';

export const INVENTORY_DESCRIPTION_REFRESH_TASK = 'inventory-description-refresh';

export function createInventoryDescriptionRefreshRuntime(database = db) {
  const repository = createInventoryDescriptionRefreshRepository(database);
  return withInventoryRefreshReadiness(createInventoryDescriptionRefreshWorker({
    repository, cache: createInventoryDescriptionVectorCache(repository),
    createEmbedder: createLocalStudyEmbeddingClient,
    withSessionAdvisoryLock: database.withSessionAdvisoryLock,
    getRevision: getInventoryDescriptionRefreshRevision,
    recordVerifiedRepresentation: (identity, configKey) => recordDescriptionRepresentation(database, identity, configKey),
    recovery: createInventoryDescriptionRecovery({ log: createLogger('InventoryDescriptionRecovery') }),
  }), database, READINESS_SCOPES.DESCRIPTION);
}

export function registerInventoryDescriptionRefreshSchedule(scheduler, {
  worker = createInventoryDescriptionRefreshRuntime(db), log = createLogger('InventoryDescriptionRefresh'), notice,
} = {}) {
  scheduler.inventoryDescriptionRefreshWorker?.stop();
  scheduler.inventoryDescriptionRefreshWorker = worker;
  const readinessDiagnostics = createInventoryRefreshReadinessDiagnostics({ log });
  const refresh = withSizeLimit('description_refresh', () => worker.run(), { notice });
  const run = async () => {
    const report = await refresh();
    readinessDiagnostics.report(report);
    if (report.status === 'failed') {
      // Preserve only the recovery service's bounded diagnostic fields.
      throw createDescriptionRefreshTaskError(report);
    }
    if (['up_to_date', 'warming_cache', 'empty_corpus'].includes(report.status)) {
      log.info('Inventory description refresh completed', report);
    }
    return report;
  };
  // The worker owns the lock shared with the CLI; do not acquire it twice here.
  scheduler.schedule(INVENTORY_DESCRIPTION_REFRESH_TASK, '* * * * *', run, null, { noOverlap: true });
  scheduler.scheduleInitial(INVENTORY_DESCRIPTION_REFRESH_TASK, 60_000, run);
}
