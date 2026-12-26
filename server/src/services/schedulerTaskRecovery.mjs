/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { COMPARISON_WARNING } from './comparisonIncidentRepository.mjs';
import { errorLogRecovery } from './errorLogAutoClose.mjs';

/** The runner writes this message and recovery looks for it again. */
export const scheduledTaskFailureMessage = name => `Failed scheduled task: ${name}`;

const DESCRIPTION_WARNING = Object.freeze({
  level: 'WARN', module: 'InventoryDescriptionRecovery',
  message: 'Description refresh unavailable; automatic backfill scheduled',
  hold: 'when_frequent', kind: 'description_refresh_caught_up',
  note: 'Closed automatically. The description refresh later caught up completely, so this problem has recovered. The original details are unchanged.',
});
const COMPARISON_RETRY_WARNING = Object.freeze({
  level: 'WARN', module: 'LibraryComparisonContext', message: COMPARISON_WARNING,
  hold: 'never', kind: 'comparison_verified',
  note: 'Closed automatically. Library comparison was later verified as working again. The original details are unchanged.',
});

// A handler that does not throw may still have skipped, deferred or caught its work. Only these reports prove
// that the work ran to its end, so every other task and report leaves the log alone.
const EVALUATED = ['evaluated', 'unchanged'];
const PROOFS = new Map([
  ['inventory-description-refresh', { statuses: ['up_to_date'], warnings: [DESCRIPTION_WARNING] }],
  ['inventory-representative-profile-refresh', { statuses: ['published', 'up_to_date'], warnings: [] }],
  ['evidence-gap-audit', { statuses: EVALUATED, warnings: [] }],
  ['purpose-evaluation', { statuses: EVALUATED, warnings: [] }],
  ['automatic-source-pair-evaluation', { statuses: EVALUATED, warnings: [] }],
  ['automatic-destination-evaluation', { statuses: EVALUATED, warnings: [] }],
  ['inventory-multi-scale-context', { statuses: ['ready', 'revalidated'], warnings: [COMPARISON_RETRY_WARNING] }],
]);

const failureOf = name => ({
  level: 'ERROR', module: 'SchedulerService', message: scheduledTaskFailureMessage(name),
  hold: 'when_frequent', kind: 'scheduled_task_completed',
  note: 'Closed automatically. A later run of this scheduled task finished its work, so this failure has recovered. The original details are unchanged.',
});
const keyOf = name => `task:${name}`;

/** Tells the error log which scheduled tasks are proven to work again. */
export function createSchedulerTaskRecovery({ recovery = errorLogRecovery } = {}) {
  return Object.freeze({
    /** Settles when the look is over. The runner does not wait for it. */
    async completed(name, report, elapsedMs) {
      const proof = PROOFS.get(name);
      const status = report !== null && typeof report === 'object' ? report.status : undefined;
      if (!proof?.statuses.includes(status)) return;
      await recovery.recovered(keyOf(name), [failureOf(name), ...proof.warnings]
        .map(entry => ({ ...entry, elapsedMs, proof: status })));
    },
    failed(name) {
      if (PROOFS.has(name)) recovery.failed(keyOf(name));
    },
  });
}

export const schedulerTaskRecovery = createSchedulerTaskRecovery();
