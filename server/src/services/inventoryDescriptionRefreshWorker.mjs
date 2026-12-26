/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { resolveLocalStudyEmbeddingConfig } from './localStudyEmbeddingClient.mjs';
import { INVENTORY_DESCRIPTION_CACHE_LOCK, inspectDescriptionRepresentation } from './inventoryDescriptionBatchWriter.mjs';
import { createInventoryDescriptionRecovery } from './inventoryDescriptionRecovery.mjs';
import { createInventoryDescriptionIsolationRepository } from './inventoryDescriptionIsolationRepository.mjs';
import { backfillInventoryDescriptions } from './inventoryDescriptionBackfill.mjs';
import { observeDescriptionRefreshStage as observe, readDescriptionRefreshObservation } from './inventoryDescriptionRefreshObservation.mjs';
import { reportInventoryDescriptionProgress } from './inventoryDescriptionRefreshProgress.mjs';
import { isEvidenceBudgetError } from './evaluationEvidenceBudget.mjs';
import { resolveSchedulerTaskAdmissionSlots } from './schedulerTaskAdmission.mjs';

const QUIET_INTERVAL_MS = 300_000;
const RUN_LIMIT_MS = 120_000;
/** No new batch starts after this. The rest of the run is for the batch under way. */
const TAKES_BATCHES_MS = 45_000;
/** A small connection pool lets only one or two scheduled tasks run at once, and the others wait at most 15 s for a turn. */
const TAKES_BATCHES_SMALL_POOL_MS = 10_000;

function eligibleConfig(state) {
  if (state?.rag_enabled !== true) return null;
  try { return JSON.stringify(resolveLocalStudyEmbeddingConfig(state)); }
  catch { return null; }
}

export function createInventoryDescriptionRefreshWorker({
  repository, cache, createEmbedder, withSessionAdvisoryLock, getRevision = () => 0, now = Date.now,
  recovery = createInventoryDescriptionRecovery({ now }),
  neighborhoodRecovery = null,
  recordVerifiedRepresentation = async () => {},
  isolation = createInventoryDescriptionIsolationRepository(repository), random = Math.random,
  reportProgress = reportInventoryDescriptionProgress,
}) {
  const takesBatchesMs = resolveSchedulerTaskAdmissionSlots(repository.connectionLimit) > 2 ? TAKES_BATCHES_MS : TAKES_BATCHES_SMALL_POOL_MS;
  let activeController = null;
  let stopped = false;
  let nextRunAt = 0;
  let completedRevision = -1;
  const result = (status, counts = {}) => ({ version: 'inventory_description_refresh.v1', mode: 'cache_only', status, ...counts });

  async function readCorpus(signal) {
    try { return await repository.readCorpus({ signal }); }
    catch (error) {
      // More descriptions than Classifarr supports. An earlier count would look like work that still goes on.
      if (isEvidenceBudgetError(error)) reportProgress(null);
      throw error;
    }
  }

  /** `counts` belongs to the caller, so that they are not lost when the run is cut off. */
  async function refresh({ signal, revision, counts, hasTime }) {
    signal.throwIfAborted();
    const expiredRowsPruned = await observe('cache_prune', () => cache.pruneExpired());
    await observe('isolation_prune', () => isolation.pruneExpired());
    const state = await observe('state_read', () => repository.readState());
    signal.throwIfAborted();
    const configKey = eligibleConfig(state);
    if (!configKey) {
      reportProgress(null);
      return result(state?.rag_enabled === true ? 'unsupported_provider' : 'disabled', { expiredRowsPruned });
    }
    if (state.busy !== false) return result('yielded', { expiredRowsPruned });
    const corpus = await observe('corpus_read', () => readCorpus(signal));
    Object.assign(counts, { expiredRowsPruned, eligibleDescriptions: corpus.texts.size, cacheHits: 0,
      embeddedDescriptions: 0, remainingDescriptions: corpus.texts.size });
    const admit = async () => {
      signal.throwIfAborted();
      const current = await observe('admission_check', () => repository.readState());
      signal.throwIfAborted();
      return current?.busy === false && eligibleConfig(current) === configKey && getRevision() === revision;
    };
    if (!await admit()) return result('yielded', counts);
    if (!corpus.texts.size) {
      reportProgress(null);
      return result('empty_corpus', counts);
    }
    const embedder = await observe('provider_creation', () => createEmbedder(state));
    const identity = await observe('representation_inspection', () => inspectDescriptionRepresentation(embedder, signal));
    if (!await admit()) return result('yielded', counts);
    await observe('representation_checkpoint', () => recordVerifiedRepresentation(identity, configKey));
    const status = await observe('backfill', () => backfillInventoryDescriptions({ embedder, identity, cache, isolation, signal, admit,
      hashes: [...corpus.texts.keys()], texts: corpus.texts, counts, recovery, random, neighborhoodRecovery, corpus, configKey,
      hasTime, reportProgress }));
    return result(status, counts);
  }

  return {
    stop() { stopped = true; activeController?.abort(); },
    async run({ signal } = {}) {
      if (stopped || signal?.aborted) return result('cancelled');
      if (activeController) return result('already_running');
      if (recovery.isCoolingDown()) return result('cooldown');
      const revision = getRevision();
      if (now() < nextRunAt && completedRevision === revision) return result('not_due');
      const controller = new AbortController();
      activeController = controller;
      const timeLimit = AbortSignal.timeout(RUN_LIMIT_MS);
      const runSignal = AbortSignal.any([controller.signal, timeLimit, ...(signal ? [signal] : [])]);
      const stopsTakingBatchesAt = now() + takesBatchesMs, counts = {};
      try {
        let report;
        const acquired = await observe('advisory_lock', () => withSessionAdvisoryLock(INVENTORY_DESCRIPTION_CACHE_LOCK, async ({ signal: lockSignal } = {}) => {
          const ownedSignal = lockSignal ? AbortSignal.any([runSignal, lockSignal]) : runSignal;
          report = await refresh({ signal: ownedSignal, revision, counts, hasTime: () => now() < stopsTakingBatchesAt });
        }));
        if (!acquired) return result('already_running');
        // Yielding, disabling RAG, or lock contention is not evidence of recovery.
        if (report.status === 'up_to_date') recovery.completed();
        if (['up_to_date', 'empty_corpus', 'disabled', 'unsupported_provider'].includes(report.status)) {
          completedRevision = revision;
          nextRunAt = now() + QUIET_INTERVAL_MS;
        }
        return report;
      } catch (error) {
        if (controller.signal.aborted || signal?.aborted) {
          readDescriptionRefreshObservation(error, { consume: true });
          return result('cancelled');
        }
        // What was written stays, and the next run continues there. A run that wrote nothing in all that time was stuck.
        if (timeLimit.aborted && counts.embeddedDescriptions > 0) {
          readDescriptionRefreshObservation(error, { consume: true });
          return result('warming_cache', counts);
        }
        return result('failed', recovery.failed(error));
      } finally {
        activeController = null;
      }
    },
  };
}
