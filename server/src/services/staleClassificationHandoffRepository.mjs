/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { STALE_AWAITING_DECISION_DAYS } from '../constants/classificationFlow.mjs';

export const STALE_CLASSIFICATION_BATCH_SIZE = 100;
// Earlier handoffs wrote '... (>7 days)' and later '...; task N'; both mark an item as re-run.
export const LEGACY_STALE_RERUN_REASON_PREFIX = 'Re-queued after stale awaiting_decision';

// $1 threshold days, $2 legacy prefix. An item is (media_type, tmdb_id); candidates always have
// tmdb_id > 0, so this matches pending_identity_key and also covers rows whose key is NULL.
// starts_with avoids LIKE wildcards in the fixed prefix. The title never decides identity.
const STALE_RERUN_ELIGIBLE = `history.status = 'awaiting_decision'
  AND history.created_at < NOW() - ($1::integer * INTERVAL '1 day')
  AND history.media_type IN ('movie', 'tv') AND history.tmdb_id > 0
  AND LENGTH(BTRIM(history.title)) > 0
  AND (history.metadata IS NULL OR jsonb_typeof(history.metadata) = 'object')
  AND NOT (COALESCE(history.metadata, '{}'::jsonb) ? 'stale_cleanup')
  AND NOT EXISTS (SELECT 1 FROM classification_history prior
    WHERE prior.tmdb_id = history.tmdb_id AND prior.media_type = history.media_type
      AND prior.id <> history.id
      AND ((jsonb_typeof(prior.metadata) = 'object' AND prior.metadata ? 'stale_cleanup')
        OR starts_with(prior.pending_reason, $2::text)))`;
const SELECT_CANDIDATES_SQL = `SELECT history.id FROM classification_history history
  WHERE ${STALE_RERUN_ELIGIBLE}
  ORDER BY history.created_at, history.id LIMIT $3::integer`;
const CHECK_ELIGIBLE_SQL = `SELECT 1 FROM classification_history history
  WHERE history.id = $3 AND ${STALE_RERUN_ELIGIBLE}`;
const RECORD_RECEIPT_SQL = `UPDATE classification_history
  SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('stale_cleanup',
    jsonb_build_object('queue_task_id', $2::bigint::text, 'admitted_at', NOW()))
  WHERE id = $1 AND status = 'awaiting_decision'
    AND (metadata IS NULL OR jsonb_typeof(metadata) = 'object')
    AND NOT (COALESCE(metadata, '{}'::jsonb) ? 'stale_cleanup')
  RETURNING id`;

/**
 * Stale awaiting-decision rows are handed off one at a time through the classification retry
 * transaction; this repository owns only selection, the locked re-check and the receipt.
 */
export function createStaleClassificationHandoffRepository({ withTransaction }) {
  const params = [STALE_AWAITING_DECISION_DAYS, LEGACY_STALE_RERUN_REASON_PREFIX];
  return {
    /** Read-only, bounded selection. Locks are taken per row by the retry transaction. */
    findCandidates: () => withTransaction(async client => {
      await client.query("SET LOCAL statement_timeout = '10s'");
      const { rows } = await client.query(SELECT_CANDIDATES_SQL, [...params, STALE_CLASSIFICATION_BATCH_SIZE]);
      return rows.map(row => row.id);
    }),
    /** Re-checks age, shape and once-per-item under the retry transaction's row lock. */
    async checkEligible(client, classification) {
      const { rowCount } = await client.query(CHECK_ELIGIBLE_SQL, [...params, classification.id]);
      return rowCount === 1 ? { eligible: true } : { eligible: false, reasonCode: 'stale_rerun_ineligible' };
    },
    /** Durable once-per-item receipt, written in the retry transaction before the status change. */
    async recordReceipt(client, { classificationId, retryTaskId }) {
      const { rowCount } = await client.query(RECORD_RECEIPT_SQL, [classificationId, retryTaskId]);
      if (rowCount !== 1) throw new Error('stale_rerun_receipt_not_recorded');
    },
  };
}
