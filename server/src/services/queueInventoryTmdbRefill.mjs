/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { INVENTORY_TMDB_CACHE_DAYS } from './inventoryTmdbObservation.mjs';

/** Operational prefilter only. Full observation validity is checked by the shared JS reader. */
export const INVENTORY_TMDB_REFILL_SQL = `
    l.is_active = true AND msi.tmdb_id > 0
    AND (msi.inventory_tmdb_retry_after IS NULL OR msi.inventory_tmdb_retry_after <= NOW())
    AND (msi.inventory_tmdb_lease_until IS NULL OR msi.inventory_tmdb_lease_until <= NOW())
    AND EXISTS (SELECT 1 FROM tmdb_config WHERE is_active = true AND NULLIF(BTRIM(api_key), '') IS NOT NULL)
    AND (msi.inventory_tmdb_attempted_at IS NULL OR msi.inventory_tmdb_attempted_at <= NOW() - make_interval(hours => $1))`;

const CACHE_START_SQL = `NOW() - make_interval(hours => ${INVENTORY_TMDB_CACHE_DAYS * 24})`;
const utcText = time => `to_char((${time}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') COLLATE "C"`;

/**
 * True for a title whose saved record has the shape of a current one, so that it need not be read in full. Everything
 * unclear is not true and is read. Damage inside a record, such as an unusable keyword, stays unseen here: only
 * inventoryTmdbObservationDue sees it, so QueueRefillService reads every record in regular full rounds. The record is
 * unpacked once, and its date is compared as text, because a damaged date must not fail the query.
 */
export const INVENTORY_TMDB_CURRENT_SQL = `
    msi.inventory_tmdb_fetched_at <= NOW() AND msi.inventory_tmdb_fetched_at > ${CACHE_START_SQL}
    AND EXISTS (SELECT 1 FROM (SELECT msi.metadata->'inventory_tmdb' AS record OFFSET 0) saved
        WHERE record->'version' = '1'::jsonb AND record->'tmdb_id' = to_jsonb(msi.tmdb_id)
        AND record->>'media_type' = msi.media_type AND jsonb_typeof(record->'keywords') = 'array'
        AND jsonb_typeof(record->'original_language') IN ('string', 'null')
        AND jsonb_typeof(record->'production_companies') IN ('array', 'null')
        AND record->>'fetched_at' ~ '^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z$'
        AND (record->>'fetched_at') COLLATE "C" > ${utcText(CACHE_START_SQL)}
        AND (record->>'fetched_at') COLLATE "C" <= ${utcText('NOW()')})`;
