/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Saved result of the daily re-run result check: fixed outcome and counts only.

export const RETRY_RESULT_CHECK_OUTCOME_IDS = Object.freeze([
  'completed', 'no_candidates', 'more_remaining', 'partial_failure', 'failed',
]);
const OUTCOME_IDS = new Set(RETRY_RESULT_CHECK_OUTCOME_IDS);
const MAX_COUNT = 2147483647;
const COUNT_FIELDS = Object.freeze(['selected', 'linked', 'noRecord', 'notLinked', 'reopened', 'deferred']);

const isCount = value => Number.isSafeInteger(value) && value >= 0 && value <= MAX_COUNT;

/** A best-effort operational signal; it never decides which rows are settled. */
export async function recordRetryResultCheckProgress(db, summary = {}) {
  const counts = COUNT_FIELDS.map(field => summary?.[field]);
  const [selected, ...settled] = counts;
  if (!OUTCOME_IDS.has(summary?.outcomeId) || !counts.every(isCount) ||
      settled.reduce((sum, value) => sum + value, 0) > selected) {
    throw new TypeError('Invalid re-run result check progress');
  }
  await db.query(`INSERT INTO retry_result_check_progress
      (singleton_id, last_run_at, outcome_id, selected_count, linked_count, no_record_count,
       not_linked_count, reopened_count, deferred_count)
    VALUES (1, statement_timestamp(), $1, $2, $3, $4, $5, $6, $7)
    ON CONFLICT (singleton_id) DO UPDATE SET
      last_run_at = EXCLUDED.last_run_at,
      outcome_id = EXCLUDED.outcome_id,
      selected_count = EXCLUDED.selected_count,
      linked_count = EXCLUDED.linked_count,
      no_record_count = EXCLUDED.no_record_count,
      not_linked_count = EXCLUDED.not_linked_count,
      reopened_count = EXCLUDED.reopened_count,
      deferred_count = EXCLUDED.deferred_count`,
  [summary.outcomeId, ...counts]);
}

function count(value) {
  const number = typeof value === 'string' && /^[0-9]{1,10}$/.test(value) ? Number(value) : value;
  return isCount(number) ? number : null;
}

const malformed = () => new TypeError('Invalid saved re-run result check progress');

/**
 * null only when no check has been saved yet. A malformed saved row throws, so callers can tell
 * "never ran" from "cannot be shown".
 * @returns {Promise<null|{last_run_at: string, outcome_id: string, selected: number, linked: number,
 *   no_record: number, not_linked: number, reopened: number, deferred: number}>}
 */
export async function readRetryResultCheckProgress(db) {
  const { rows } = await db.query(`SELECT last_run_at, outcome_id, selected_count, linked_count, no_record_count,
      not_linked_count, reopened_count, deferred_count FROM retry_result_check_progress WHERE singleton_id = 1`);
  const row = rows[0];
  if (!row) return null;
  if (!OUTCOME_IDS.has(row.outcome_id)) throw malformed();
  const lastRunAt = row.last_run_at instanceof Date ? row.last_run_at : new Date(row.last_run_at);
  const counts = [row.selected_count, row.linked_count, row.no_record_count, row.not_linked_count,
    row.reopened_count, row.deferred_count].map(count);
  if (Number.isNaN(lastRunAt.getTime()) || counts.includes(null)) throw malformed();
  const [selected, linked, noRecord, notLinked, reopened, deferred] = counts;
  if (linked + noRecord + notLinked + reopened + deferred > selected) throw malformed();
  return {
    last_run_at: lastRunAt.toISOString(), outcome_id: row.outcome_id, selected, linked,
    no_record: noRecord, not_linked: notLinked, reopened, deferred,
  };
}
