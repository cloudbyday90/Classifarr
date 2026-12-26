import { asyncHandler } from '../utils/asyncHandler.mjs';
import { sendData } from '../utils/responseHelpers.mjs';
import { parseIntParam } from './evidenceRouteHelpers.mjs';
import { getClassificationQueueHealth } from '../services/classificationQueueStatsService.mjs';
import {
  CLASSIFICATION_DETERMINISTIC_AI_MODE_REASON_IDS,
  CLASSIFICATION_DETERMINISTIC_AI_MODE_VERSION,
} from '../services/classificationDeterministicAiMode.mjs';

const { INVALID_POLICY_DESTINATION, POLICY_RESULT_MISSING } = CLASSIFICATION_DETERMINISTIC_AI_MODE_REASON_IDS;
function createStatsHelpers(db) {
  async function getOverallStats() {
    const result = await db.query(`
      SELECT 
        COUNT(*) as total,
        ROUND(AVG(confidence)::numeric, 1) as avg_confidence,
        COUNT(CASE WHEN confidence >= 90 THEN 1 END) as high_confidence,
        COUNT(CASE WHEN confidence < 50 THEN 1 END) as low_confidence,
        COUNT(CASE WHEN created_at > NOW() - INTERVAL '24 hours' THEN 1 END) as last_24h,
        COUNT(CASE WHEN created_at > NOW() - INTERVAL '7 days' THEN 1 END) as last_7d
      FROM classification_history
    `);

    return result.rows[0] || {};
  }

  async function getStatsByMethod() {
    const result = await db.query(`
      SELECT 
        method,
        COUNT(*) as count,
        ROUND(AVG(confidence)::numeric, 1) as avg_confidence
      FROM classification_history
      WHERE method IS NOT NULL
      GROUP BY method
      ORDER BY count DESC
    `);

    const methodLabels = {
      exact_match: 'Exact Match',
      learned_pattern: 'Learned Pattern',
      policy_auto: 'Policy Engine',
      policy_engine: 'Policy Engine',
      policy_prompt: 'Policy Engine',
      policy_confirm: 'Policy Confirmed',
      policy_supported_by_related_evidence: 'Related Evidence',
      ai_analysis: 'AI Analysis',
      ai_fallback: 'AI Analysis',
      ai_verified: 'AI Verified',
      source_library: 'Source Library',
      manual_classification: 'Manual',
      manual_correction: 'Manual',
      existing_media: 'Existing Media',
      reclassification: 'Reclassified',
      rule_match: 'Rule Match',
      custom_rule: 'Custom Rule',
      library_contents: 'Placed by library contents',
      only_possible_library: 'Only possible library',
      library_tie_rule: 'Rule for libraries with the same contents',
    };

    return result.rows.map((row) => ({
      ...row,
      methodLabel: methodLabels[row.method]
        ?? row.method?.replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
        ?? 'Unknown',
    }));
  }

  async function getConfidenceDistribution() {
    const result = await db.query(`
      SELECT 
        level,
        COUNT(*) as count,
        ROUND(AVG(avg_conf)::numeric, 1) as avg_confidence
      FROM (
        SELECT 
          confidence as avg_conf,
          CASE 
            WHEN confidence >= 90 THEN 'high'
            WHEN confidence >= 50 THEN 'medium'
            ELSE 'low'
          END as level
        FROM classification_history
      ) sub
      GROUP BY level
      ORDER BY 
        CASE level
          WHEN 'high' THEN 1
          WHEN 'medium' THEN 2
          ELSE 3
        END
    `);

    return result.rows;
  }

  async function getQueueHealth() {
    try {
      return await getClassificationQueueHealth(db);
    } catch (_error) {
      return { pending: 0, processing: 0, completed_today: 0, failed: 0, total: 0, success_rate: 100 };
    }
  }

  async function getDailyStats(days) {
    const result = await db.query(`
      SELECT 
        DATE(created_at) as date,
        COUNT(*) as count,
        ROUND(AVG(confidence)::numeric, 1) as avg_confidence
      FROM classification_history
      WHERE created_at > NOW() - INTERVAL '${days} days'
      GROUP BY DATE(created_at)
      ORDER BY date ASC
    `);

    return result.rows;
  }

  async function getAiRepairTelemetry() {
    const result = await db.query(`
      SELECT 
        COUNT(*) as total_ai_classifications,
        COUNT(CASE WHEN (metadata->'classification_details'->'parse_diagnostics'->>'attempt_count')::int = 1 AND metadata->'classification_details'->'parse_diagnostics'->>'repair_attempted' != 'true' THEN 1 END) as first_pass_success,
        COUNT(CASE WHEN metadata->'classification_details'->'parse_diagnostics'->>'repair_attempted' = 'true' THEN 1 END) as repair_attempts,
        COUNT(CASE WHEN metadata->'classification_details'->'parse_diagnostics'->>'repair_succeeded' = 'true' THEN 1 END) as repair_successes,
        COUNT(CASE WHEN (metadata->'classification_details'->'parse_diagnostics'->>'attempt_count')::int = 2 AND metadata->'classification_details'->'parse_diagnostics'->>'repair_succeeded' != 'true' THEN 1 END) as repair_failures,
        COUNT(CASE WHEN metadata->'classification_details'->'parse_diagnostics'->>'failure_reason' = 'validation_failed' THEN 1 END) as validation_failures,
        COUNT(CASE WHEN metadata->'classification_details'->'parse_diagnostics'->>'failure_reason' = 'no_format_matched' THEN 1 END) as format_mismatches
      FROM classification_history
      WHERE metadata->'classification_details'->'parse_diagnostics' IS NOT NULL
    `);

    const stats = result.rows[0] || {};
    const total = parseInt(stats.total_ai_classifications) || 0;
    const firstPassSuccess = parseInt(stats.first_pass_success) || 0;
    const repairAttempts = parseInt(stats.repair_attempts) || 0;
    const repairSuccesses = parseInt(stats.repair_successes) || 0;
    const repairFailures = parseInt(stats.repair_failures) || 0;
    const validationFailures = parseInt(stats.validation_failures) || 0;
    const formatMismatches = parseInt(stats.format_mismatches) || 0;

    return {
      total_ai_classifications: total,
      first_pass_success: firstPassSuccess,
      repair_attempts: repairAttempts,
      repair_successes: repairSuccesses,
      repair_failures: repairFailures,
      validation_failures: validationFailures,
      format_mismatches: formatMismatches,
      first_pass_success_rate: total > 0 
        ? Math.round((firstPassSuccess / total) * 1000) / 10
        : 100,
      repair_success_rate: repairAttempts > 0 
        ? Math.round((repairSuccesses / repairAttempts) * 1000) / 10
        : 0
    };
  }

  /** Requests that went straight to an operator decision because no policy could propose a library. */
  async function getRequestsWithoutPolicyCandidate() {
    const result = await db.query(`
      SELECT reason, COUNT(*)::integer AS count,
        COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '30 days')::integer AS last_30d
      FROM (
        SELECT history.created_at, CASE
          WHEN decision.mode->>'reason_code' = $3 THEN $3
          WHEN capture.reason_id IN ('no_active_policies', 'no_compatible_policies') THEN capture.reason_id
          WHEN capture.reason_id IN ('complete', 'pool_overflow', 'payload_overflow', 'capture_invalid')
            THEN 'no_qualifying_evaluations'
          ELSE 'not_recorded' END AS reason
        FROM classification_history history
        CROSS JOIN LATERAL (
          SELECT history.metadata #> '{classification_details,deterministic_ai_mode}' AS mode
        ) decision
        LEFT JOIN classification_policy_evaluation_captures capture ON capture.classification_id = history.id
        WHERE decision.mode->>'version' = $1
          AND decision.mode->>'candidate_count' = '0'
          AND decision.mode->>'reason_code' IN ($2, $3)
          AND decision.mode->>'policy_action' IS DISTINCT FROM 'auto_classify'
      ) requests
      GROUP BY reason
      ORDER BY count DESC, reason
    `, [CLASSIFICATION_DETERMINISTIC_AI_MODE_VERSION, INVALID_POLICY_DESTINATION, POLICY_RESULT_MISSING]);

    return result.rows;
  }

  return {
    getOverallStats,
    getStatsByLibrary: async function getStatsByLibrary() {
      const result = await db.query(`
        SELECT 
          l.id,
          l.name,
          COUNT(ch.id) as count,
          ROUND(AVG(ch.confidence)::numeric, 1) as avg_confidence
        FROM libraries l
        LEFT JOIN classification_history ch ON l.id = ch.library_id
        GROUP BY l.id, l.name
        ORDER BY count DESC
      `);

      return result.rows;
    },
    getStatsByMethod,
    getConfidenceDistribution,
    getQueueHealth,
    getDailyStats,
    getAiRepairTelemetry,
    getRequestsWithoutPolicyCandidate,
  };
}

export function registerClassificationStatsRoutes(router, { db }) {
  const {
    getOverallStats,
    getStatsByLibrary,
    getStatsByMethod,
    getConfidenceDistribution,
    getQueueHealth,
    getDailyStats,
    getAiRepairTelemetry,
    getRequestsWithoutPolicyCandidate,
  } = createStatsHelpers(db);

  router.get('/', asyncHandler(async (_req, res) => {
    const [overall, byMethod] = await Promise.all([
      getOverallStats(),
      getStatsByMethod(),
    ]);
    return sendData(res, { ...overall, byMethod });
  }));

  router.get('/detailed', asyncHandler(async (_req, res) => {
    const [
      overall, byLibrary, byMethod, confidenceDistribution, queueHealth, daily, aiTelemetry, withoutPolicyCandidate,
    ] = await Promise.all([
      getOverallStats(),
      getStatsByLibrary(),
      getStatsByMethod(),
      getConfidenceDistribution(),
      getQueueHealth(),
      getDailyStats(30),
      getAiRepairTelemetry(),
      getRequestsWithoutPolicyCandidate(),
    ]);

    return sendData(res, {
      overall,
      byLibrary,
      byMethod,
      confidenceDistribution,
      queueHealth,
      daily,
      aiTelemetry,
      withoutPolicyCandidate,
    });
  }));

  router.get('/ai-telemetry', asyncHandler(async (_req, res) => {
    const telemetry = await getAiRepairTelemetry();
    return sendData(res, telemetry);
  }));

  router.get('/daily', asyncHandler(async (req, res) => {
    const days = parseIntParam(req.query.days, 30, 1);
    const stats = await getDailyStats(days);
    return sendData(res, stats);
  }));
}
