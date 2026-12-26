import * as db from '../config/database.mjs';
import { createLogger } from '../utils/logger.mjs';
import { SEED_INTEGRITY_CACHE_TTL_MS } from './clarificationUtils.mjs';
import { createPendingQuestionFreshnessReader } from './pendingQuestionFreshness.mjs';
import { ServiceUnavailableError } from '../utils/appError.mjs';
import { isDatabaseStatementTimeoutError } from '../utils/databaseStatementTimeout.mjs';
import { historyIdentitySql } from './historyIdentitySql.mjs';

const logger = createLogger('ClarificationQueries');

export function createSeedIntegrityState(cacheTtlMs) {
    return {
        snapshot: null,
        warnings: new Set(),
        cacheTtlMs: Number.isFinite(Number(cacheTtlMs)) ? Number(cacheTtlMs) : SEED_INTEGRITY_CACHE_TTL_MS,
    };
}

export function invalidateSeedIntegrityCache(state) {
    state.snapshot = null;
}

export async function getSeedIntegritySummary(state, { force = false } = {}) {
    const now = Date.now();
    if (!force && state.snapshot && (now - state.snapshot.checkedAt) < state.cacheTtlMs) {
        return state.snapshot.summary;
    }

    try {
        const result = await db.query(`
            SELECT
                (SELECT COUNT(*)::int FROM confidence_thresholds) AS threshold_count,
                (SELECT COUNT(*)::int FROM clarification_questions) AS question_count
        `);

        const row = result.rows[0] || {};
        const summary = {
            thresholdCount: Number.parseInt(row.threshold_count, 10) || 0,
            questionCount: Number.parseInt(row.question_count, 10) || 0,
        };

        state.snapshot = {
            checkedAt: now,
            summary,
        };

        return summary;
    } catch (error) {
        logger.error('Error checking clarification seed integrity', { error: error.message });
        return null;
    }
}

export async function auditSeedIntegrity(state, { source = 'runtime' } = {}) {
    const summary = await getSeedIntegritySummary(state);
    if (!summary) {
        return null;
    }

    const missing = [];
    if (summary.thresholdCount === 0) {
        missing.push('confidence_thresholds');
    }
    if (summary.questionCount === 0) {
        missing.push('clarification_questions');
    }

    if (missing.length === 0) {
        return summary;
    }

    const warningKey = missing.slice().sort().join('|');
    if (!state.warnings.has(warningKey)) {
        state.warnings.add(warningKey);
        logger.warn('Clarification seed data missing or incomplete; fallback clarification behavior will be used', {
            source,
            missing,
            thresholdCount: summary.thresholdCount,
            questionCount: summary.questionCount,
        });
    }

    return summary;
}

/** The one Needs Attention predicate, shared by the list and its count. Alias is a caller literal. */
export const needsAttentionStatusSql = alias => `${alias}.status IN ('awaiting_decision', 'pending_retry')`;

/** The most earlier records of one title that are searched for the start of its wait. */
export const WAITING_SINCE_MAX_EARLIER = 100;

/**
 * When a waiting title's wait began, as a timestamptz: the time of the first decision in the chain of
 * records that a re-run, a retry or a newer decision replaced, ending at the row `alias` names. Only the
 * replacement IDs stored on the earlier records link them. The title's identity just finds those records
 * through idx_classification_history_canonical_outcome, so a record without a stored link starts its own wait.
 */
export const waitingSinceSql = alias => `(
    WITH RECURSIVE earlier AS MATERIALIZED (
        SELECT prior.id, prior.created_at,
            CASE WHEN prior.metadata #>> '{classification_details,outcome_link,type}' = 'retried'
                THEN prior.metadata #>> '{classification_details,outcome_link,replacement_classification_id}'
            END AS retried_as,
            CASE WHEN prior.metadata #>> '{pending_decision_lifecycle,state}' = 'superseded'
                THEN prior.metadata #>> '{pending_decision_lifecycle,superseded_by_classification_id}'
            END AS superseded_by
        FROM classification_history prior
        WHERE ${historyIdentitySql('prior')} = ${historyIdentitySql(alias)}
            AND prior.status = 'reclassified' AND prior.id < ${alias}.id
        ORDER BY prior.id DESC
        LIMIT ${WAITING_SINCE_MAX_EARLIER}
    ), waited AS (
        SELECT ${alias}.id, ${alias}.created_at
        UNION
        -- Always to a lower ID, so links that form a circle end the search.
        SELECT earlier.id, earlier.created_at
        FROM waited
        JOIN earlier ON earlier.id < waited.id AND waited.id::text IN (earlier.retried_as, earlier.superseded_by)
    )
    -- created_at has no zone of its own: it was written in the time zone of the database session.
    SELECT MIN(created_at) AT TIME ZONE current_setting('TimeZone') FROM waited
)`;

async function loadPendingClassifications() {
    let result;
    try {
        result = await db.query(
            `SELECT 
               ch.*,
               ${waitingSinceSql('ch')} AS waiting_since,
               l.name as suggested_library_name,
               l.arr_type
             FROM classification_history ch
             LEFT JOIN libraries l ON l.id = ch.library_id
             WHERE ${needsAttentionStatusSql('ch')}
             ORDER BY
               CASE ch.status WHEN 'awaiting_decision' THEN 0 ELSE 1 END,
               ch.created_at DESC`
        );
    } catch (error) {
        if (isDatabaseStatementTimeoutError(error)) throw error;
        throw new ServiceUnavailableError('Pending reviews could not be loaded. Refresh pending decisions to try again.', {
            code: 'pending_reviews_unavailable',
        });
    }
    return result.rows;
}

export async function getPendingClassifications(policyQuestionContext) {
    const rows = await loadPendingClassifications();
    return Promise.all(rows.map(createPendingQuestionFreshnessReader(db, policyQuestionContext)));
}
