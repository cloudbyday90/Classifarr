/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { errorLogCloser, errorLogRecovery } from './errorLogAutoClose.mjs';

/** The runner writes this message and recovery looks for it again. */
export const scheduledTaskFailureMessage = name => `Failed scheduled task: ${name}`;

const DESCRIPTION_WARNING = Object.freeze({
  level: 'WARN', module: 'InventoryDescriptionRecovery',
  message: 'Description refresh unavailable; automatic backfill scheduled',
  hold: 'when_frequent', kind: 'description_refresh_caught_up',
  note: 'Closed automatically. The description refresh later caught up completely, so this problem has recovered. The original details are unchanged.',
});

// What two background checks wrote that Classifarr no longer has. No later run can close these entries.
const RETIRED_ENTRIES = [
  ['ERROR', 'SchedulerService', scheduledTaskFailureMessage('inventory-representative-profile-refresh')],
  ['ERROR', 'SchedulerService', scheduledTaskFailureMessage('inventory-multi-scale-context')],
  ['WARN', 'InventoryRepresentativeProfile', 'Inventory refresh readiness check failed; heavy work remains deferred'],
  ['WARN', 'RepresentativeValidation', 'Library comparison data failed validation'],
  ['WARN', 'LibraryComparisonContext', 'Library comparison context is retrying automatically; ordinary retrieval remains available'],
  ['WARN', 'LibraryComparisonContext', 'Library comparison incident persistence deferred'],
];
const RETIRED_ROUNDS = 20;

// A handler that does not throw may still have skipped, deferred or caught its work. Only these reports prove
// that the work ran to its end, so every other task and report leaves the log alone.
const EVALUATED = ['evaluated', 'unchanged'];
const PROOFS = new Map([
  ['inventory-description-refresh', { statuses: ['up_to_date'], warnings: [DESCRIPTION_WARNING] }],
  ['evidence-gap-audit', { statuses: EVALUATED, warnings: [] }],
  ['purpose-evaluation', { statuses: EVALUATED, warnings: [] }],
  ['automatic-source-pair-evaluation', { statuses: EVALUATED, warnings: [] }],
  ['automatic-destination-evaluation', { statuses: EVALUATED, warnings: [] }],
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

/** Runs once at every start. After an update it closes what the removed checks left open, and later it finds nothing. */
export async function closeRetiredTaskEntries({ closer = errorLogCloser } = {}) {
  for (const [level, module, message] of RETIRED_ENTRIES) {
    const request = { level, module, message, elapsedMs: 0, hold: 'never', kind: 'background_check_removed', proof: 'task_removed',
      note: 'Closed automatically. This background check was removed from Classifarr, so there is nothing to do. The original details are unchanged.' };
    for (let round = 0; round < RETIRED_ROUNDS && await closer.close(request) > 0; round++);
  }
}
