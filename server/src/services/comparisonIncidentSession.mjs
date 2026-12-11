/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createComparisonIncidentLedger } from './comparisonIncidentLedger.mjs';
import { COMPARISON_WARNING } from './comparisonIncidentRepository.mjs';
import { classifyDatabaseFailureCause } from './databaseFailureCause.mjs';

export const COMPARISON_INCIDENT_LOCK = 0x43494e43;
const PERSISTENCE_DEFERRED = 'Library comparison incident persistence deferred';
const PERSISTENCE_DEFERRED_WINDOW_MS = 3_600_000;

/** Database ownership lasts through refresh, warning insertion and completion. */
export function createComparisonIncidentSession(database) {
  // At most one notice between two runs with an available ledger; the dedupe key bounds repeats.
  let persistenceDeferred = false;
  return async function withIncidentSession(callback, { worker, log, fallback, isCurrent }) {
    let result;
    const acquired = await database.withSessionAdvisoryLock(COMPARISON_INCIDENT_LOCK, async session => {
      worker.beginRecoveryObservation();
      let ledger = null, available = false;
      const defer = (step, error) => {
        try {
          // A lost lease fails the task, whose scheduler error names the cause; a stopping owner is no fault.
          if (session.signal.aborted || (typeof isCurrent === 'function' && !isCurrent()) || persistenceDeferred) return;
          persistenceDeferred = true;
          const failureCauseId = classifyDatabaseFailureCause(error);
          // Not awaited: the row needs a pooled connection while this session holds the lock connection.
          const pending = log.warn(PERSISTENCE_DEFERRED, { code: 'comparison_resolution_deferred', step, failureCauseId }, {
            dedupeKey: `comparison-incident-deferred:${step}:${failureCauseId}`,
            dedupeWindowMs: PERSISTENCE_DEFERRED_WINDOW_MS,
            persistStack: false,
          });
          Promise.resolve(pending).catch(() => {}); // swallow-error: Reporting must not alter refresh correctness.
        } catch { /* Reporting must not alter refresh correctness. */ }
      };
      // A telemetry outage does not disable ordinary retrieval or the existing memory safeguards.
      try { ledger = await createComparisonIncidentLedger(session, isCurrent); } catch (error) { defer('ledger_open', error); }
      const incidents = {
        reset: () => fallback.reset(),
        async prepare(report) {
          if (!ledger) return;
          try {
            await ledger.prepare(worker.getRecoveryFingerprint(ledger.secret),
              report.status === 'disabled' || report.reason === 'disabled');
            // The ledger is available for this run, so a later fault in it is reported again.
            available = true; persistenceDeferred = false;
          } catch (error) { available = false; defer('prepare', error); }
        },
        async warn(diagnostic, scope) {
          if (available) {
            try {
              const metadata = await ledger.warn(diagnostic);
              if (metadata) {
                persistenceDeferred = false;
                try { await log.warn(COMPARISON_WARNING, metadata, { skipDbPersist: true }); } catch { /* DB evidence is durable. */ }
                return;
              }
            } catch (error) { defer('warn', error); }
          }
          await fallback.warn(diagnostic, scope);
        },
        async recover(report, scope) {
          let recovered = null;
          if (available) {
            try {
              recovered = await ledger.recover(report);
              if (recovered) persistenceDeferred = false;
            } catch (error) { defer('recover', error); }
          }
          const local = await fallback.recover(report, scope);
          return recovered ?? local;
        },
      };
      session.signal.throwIfAborted();
      result = await callback({ signal: session.signal, incidents });
      session.signal.throwIfAborted();
    });
    return acquired ? result : { status: 'deferred', reason: 'busy' };
  };
}
