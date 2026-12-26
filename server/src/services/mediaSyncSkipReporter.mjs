/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { errorLogCloser, errorLogRecovery } from './errorLogAutoClose.mjs';
import { positiveDatabaseInteger } from './mediaIdentityValues.mjs';

const REASONS = ['invalid_source_identity', 'concurrent_source_change'];
const ISSUES = ['conflicting_provider_ids', 'invalid_provider_ids', 'invalid_media_type', 'invalid_external_id', 'invalid_media_server_id'];
const WARN_AFTER = `state.summary IS DISTINCT FROM EXCLUDED.summary
  OR state.media_server_id<>EXCLUDED.media_server_id OR state.last_warned_at IS NULL
  OR state.last_warned_at<=statement_timestamp()-INTERVAL '1 day'`;

const SKIPPED_ITEMS = 'Library sync skipped source items';
const olderWarnings = libraryId => ({ level: 'WARN', module: 'mediaSync', message: SKIPPED_ITEMS,
  metadataFilter: { libraryId }, elapsedMs: 0 });
const replacedWarnings = libraryId => ({ ...olderWarnings(libraryId),
  hold: 'always', kind: 'library_sync_replaced', proof: 'newer_warning',
  note: 'Closed automatically. A newer warning reports the skipped items for this library and is still open. This does not mean the problem is fixed.' });
const recoveredWarnings = libraryId => ({ ...olderWarnings(libraryId),
  hold: 'never', kind: 'library_sync_clean', proof: 'full_sync_skipped_nothing',
  note: 'Closed automatically. A later full sync of this library skipped no items, so this problem has recovered. The original details are unchanged.' });

function counts(input, keys) {
  const result = {};
  for (const key of keys) {
    const count = input?.[key];
    if (count === undefined) continue;
    if (!Number.isSafeInteger(count) || count < 1 || count > 2147483647) throw new TypeError('Invalid skip count');
    result[key] = count;
  }
  return result;
}

/** Operational notification policy only; never changes source identity authority. */
export function createMediaSyncSkipReporter({ query, logger, closer = errorLogCloser, recovery = errorLogRecovery }) {
  return Object.freeze({
    async report({ libraryId, mediaServerId, syncStatusId, incremental }, input) {
      if (![libraryId, mediaServerId, syncStatusId].every(positiveDatabaseInteger)) return;
      let summary = null;
      if (input !== null) {
        try {
          summary = { skippedItemCount: input.skippedItemCount,
            reasonCounts: counts(input.reasonCounts, REASONS), identityIssueCounts: counts(input.identityIssueCounts, ISSUES) };
          if (!Number.isSafeInteger(summary.skippedItemCount) || summary.skippedItemCount < 1 ||
              Object.values(summary.reasonCounts).reduce((sum, count) => sum + count, 0) !== summary.skippedItemCount ||
              Object.values(summary.identityIssueCounts).reduce((sum, count) => sum + count, 0) >
                (summary.reasonCounts.invalid_source_identity ?? 0)) return;
        } catch { return; }
      }
      let notify = false, fallback = false;
      try {
        const result = await query(`INSERT INTO media_sync_warning_state AS state
          (library_id,media_server_id,sync_type,last_sync_id,summary,last_warned_at,last_warning_sync_id)
          VALUES ($1,$2,$3,$4,$5::jsonb,CASE WHEN $5 IS NOT NULL THEN statement_timestamp() END,
            CASE WHEN $5 IS NOT NULL THEN $4::integer END)
          ON CONFLICT (library_id,sync_type) DO UPDATE SET
            media_server_id=EXCLUDED.media_server_id,last_sync_id=EXCLUDED.last_sync_id,summary=EXCLUDED.summary,
            last_warned_at=CASE WHEN EXCLUDED.summary IS NULL THEN NULL WHEN ${WARN_AFTER}
              THEN statement_timestamp() ELSE state.last_warned_at END,
            last_warning_sync_id=CASE WHEN EXCLUDED.summary IS NULL THEN NULL WHEN ${WARN_AFTER}
              THEN EXCLUDED.last_sync_id ELSE state.last_warning_sync_id END
          WHERE state.last_sync_id<EXCLUDED.last_sync_id
          RETURNING summary IS NOT NULL AND last_warning_sync_id=last_sync_id AS should_warn`,
        [libraryId, mediaServerId, incremental ? 'incremental' : 'full', syncStatusId, summary ? JSON.stringify(summary) : null]);
        notify = result.rows[0]?.should_warn === true;
        // No row means that a newer sync already reported. An incremental sync does not see every item.
        if (summary === null && !incremental && result.rows[0]) {
          void recovery.recovered(`sync:${libraryId}`, [recoveredWarnings(libraryId)]);
        }
      } catch { notify = Boolean(summary); fallback = true; }
      if (!notify) return;
      const data = { libraryId, mediaServerId, ...summary,
        recovery: 'Unresolved items remain excluded; scheduled syncs retry recovery when due.',
      };
      try {
        const errorId = await logger.warn(SKIPPED_ITEMS, data, fallback
          ? { dedupeKey: `sync-skips:${libraryId}:${JSON.stringify(summary)}`, dedupeWindowMs: 86400000 } : {});
        if (!errorId) return;
        recovery.failed(`sync:${libraryId}`);
        closer.close(replacedWarnings(libraryId)).catch(() => {}); // swallow-error: The older warnings stay open until the next one.
      } catch { /* Logging must not turn a completed sync into a failed import. */ }
    },
  });
}
