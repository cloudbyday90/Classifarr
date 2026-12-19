/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Saved result of the daily automatic re-run of week-old decisions: fixed outcome and counts only.

export const STALE_DECISION_RERUN_OUTCOME_IDS = Object.freeze(['completed', 'no_candidates', 'partial_failure', 'failed']);
const OUTCOME_IDS = new Set(STALE_DECISION_RERUN_OUTCOME_IDS);
const MAX_COUNT = 2147483647;

const isCount = value => Number.isSafeInteger(value) && value >= 0 && value <= MAX_COUNT;

/** A best-effort operational signal; it never decides which decisions are re-run. */
export async function recordStaleDecisionRerunProgress(db, { outcomeId, selected, queued, skipped, failed } = {}) {
  if (!OUTCOME_IDS.has(outcomeId) || ![selected, queued, skipped, failed].every(isCount) ||
      queued + skipped + failed > selected) {
    throw new TypeError('Invalid stale decision re-run progress');
  }
  await db.query(`INSERT INTO stale_decision_rerun_progress
      (singleton_id, last_run_at, outcome_id, selected_count, queued_count, skipped_count, failed_count)
    VALUES (1, statement_timestamp(), $1, $2, $3, $4, $5)
    ON CONFLICT (singleton_id) DO UPDATE SET
      last_run_at = EXCLUDED.last_run_at,
      outcome_id = EXCLUDED.outcome_id,
      selected_count = EXCLUDED.selected_count,
      queued_count = EXCLUDED.queued_count,
      skipped_count = EXCLUDED.skipped_count,
      failed_count = EXCLUDED.failed_count`,
  [outcomeId, selected, queued, skipped, failed]);
}

function count(value) {
  const number = typeof value === 'string' && /^[0-9]{1,10}$/.test(value) ? Number(value) : value;
  return isCount(number) ? number : null;
}

/** @returns {Promise<null|{last_run_at: string, outcome_id: string, selected: number, queued: number, skipped: number, failed: number}>} */
export async function readStaleDecisionRerunProgress(db) {
  const { rows } = await db.query(`SELECT last_run_at, outcome_id, selected_count, queued_count, skipped_count,
      failed_count FROM stale_decision_rerun_progress WHERE singleton_id = 1`);
  const row = rows[0];
  if (!row || !OUTCOME_IDS.has(row.outcome_id)) return null;
  const lastRunAt = row.last_run_at instanceof Date ? row.last_run_at : new Date(row.last_run_at);
  const counts = [row.selected_count, row.queued_count, row.skipped_count, row.failed_count].map(count);
  if (Number.isNaN(lastRunAt.getTime()) || counts.includes(null)) return null;
  const [selected, queued, skipped, failed] = counts;
  return { last_run_at: lastRunAt.toISOString(), outcome_id: row.outcome_id, selected, queued, skipped, failed };
}
