/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { canonicalDatabaseBigintId } from '../services/databaseIntegerValues.mjs';
import {
  isRetryLineageSource, projectRetryLineageReferences, requireCompatibleLineageReferences,
  requireLineageItemMatch, requireRetryLineage, retryLineageHistoryItem, retryLineageItem, RetryLineageRefusal,
  RETRY_LINEAGE_MAX_REFERENCES, RETRY_LINEAGE_REFUSAL_CATEGORIES as CATEGORY,
} from '../services/classificationRetryLineageContract.mjs';
import {
  readRefusalEvidence, readRefusalWindow, readRetainedRefusalPopulation, RETAINED_QUEUE_ROW_LIMIT,
} from './retryLineageRefusalAssessmentQueries.mjs';

const QUEUE_WINDOW = 1000;
const ASSESSMENT_LIMIT = 100;
const TIMEOUT_MS = 5000;

function evidenceOr(work, fallback) {
  try {
    return work();
  } catch (error) {
    if (error instanceof RetryLineageRefusal) return fallback;
    throw error;
  }
}

function projectProof(evidence) {
  requireRetryLineage(evidence?.version === 1);
  const item = retryLineageItem(evidence.item?.mediaType, evidence.item?.tmdb, evidence.item?.tvdb);
  requireLineageItemMatch(evidence.item, item);
  const requests = projectRetryLineageReferences(evidence.requests, CATEGORY.REQUESTS);
  const webhooks = projectRetryLineageReferences(evidence.webhooks, CATEGORY.WEBHOOKS);
  requireRetryLineage(requests.length + webhooks.length > 0);
  requireCompatibleLineageReferences(item, requests);
  requireCompatibleLineageReferences(item, webhooks);
  return { item, requests, webhooks };
}

function ownerEvidence(current, expected, category) {
  if (current.length > RETRY_LINEAGE_MAX_REFERENCES) return 'overLimit';
  if (!expected) return 'unavailable';
  return evidenceOr(() => JSON.stringify(projectRetryLineageReferences(current, category)) === JSON.stringify(expected)
    ? 'matches' : 'differs', 'differs');
}

function completionEvidence(row, proof, sourceLink) {
  if (!proof || !row.has_source) return 'unavailable';
  if (row.proof_replacement_id === null && !row.proof_has_completion_token &&
      row.source_replacement_id === null && row.routing_id === null) return 'none';
  if (sourceLink !== 'matches' || !row.proof_has_completion_token ||
      canonicalDatabaseBigintId(row.source_replacement_id) !== row.proof_replacement_id ||
      row.proof_replacement_id === row.proof_source_id ||
      (row.routing_id !== null && row.routing_id !== row.proof_replacement_id)) return 'conflicting';
  return row.has_replacement ? 'recorded' : 'unavailable';
}

function aggregateEvidence(rows) {
  const counts = {
    proof: { valid: 0, invalid: 0, missing: 0 },
    sourceLink: { matches: 0, differs: 0, unavailable: 0 },
    item: { matches: 0, differs: 0, unavailable: 0 },
    requestOwners: { matches: 0, differs: 0, unavailable: 0, overLimit: 0 },
    webhookOwners: { matches: 0, differs: 0, unavailable: 0, overLimit: 0 },
    completion: { none: 0, recorded: 0, conflicting: 0, unavailable: 0 },
    completeOpenEvidence: 0,
  };
  for (const row of rows) {
    const proof = evidenceOr(() => projectProof(row.evidence), null);
    counts.proof[proof ? 'valid' : row.proof_source_id === null ? 'missing' : 'invalid'] += 1;
    const sourceMatches = isRetryLineageSource(row.source) && row.matching_source_relationship &&
      canonicalDatabaseBigintId(row.source_task_id) === row.task_id;
    const sourceLink = row.has_source ? (sourceMatches ? 'matches' : 'differs') : 'unavailable';
    const item = proof && row.has_source ? evidenceOr(() => {
      requireLineageItemMatch(proof.item, retryLineageHistoryItem({ ...row, metadata: { tvdb_id: row.tvdb_id } }));
      return 'matches';
    }, 'differs') : 'unavailable';
    const availableProof = row.has_source ? proof : null;
    const requestOwners = ownerEvidence(row.requests, availableProof?.requests, CATEGORY.REQUESTS);
    const webhookOwners = ownerEvidence(row.webhooks, availableProof?.webhooks, CATEGORY.WEBHOOKS);
    const completion = completionEvidence(row, proof, sourceLink);
    counts.sourceLink[sourceLink] += 1;
    counts.item[item] += 1;
    counts.requestOwners[requestOwners] += 1;
    counts.webhookOwners[webhookOwners] += 1;
    counts.completion[completion] += 1;
    if ([sourceLink, item, requestOwners, webhookOwners].every(status => status === 'matches') && completion === 'none') {
      counts.completeOpenEvidence += 1;
    }
  }
  return counts;
}

function withAssessmentSnapshot(database, read, signal) {
  const deadline = AbortSignal.timeout(TIMEOUT_MS);
  const assessmentSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  return database.withTransaction(read,
    { signal: assessmentSignal, readOnly: true, isolationLevel: 'repeatable_read', timeoutMs: TIMEOUT_MS });
}

async function readAssessment(client) {
  const window = await readRefusalWindow(client, QUEUE_WINDOW, ASSESSMENT_LIMIT);
  const rows = window.task_ids.length ? await readRefusalEvidence(client, window.task_ids) : [];
  return {
    version: 'retry_lineage_refusal_assessment_v1',
    observedAt: window.observed_at.toISOString(),
    coverage: {
      queueRowLimit: QUEUE_WINDOW, refusalLimit: ASSESSMENT_LIMIT, ownerLimit: RETRY_LINEAGE_MAX_REFERENCES,
      queueRows: window.queue_rows, olderRowsOutsideWindow: window.older_rows_outside_window,
      refusalsInWindow: window.refusal_count, assessed: rows.length,
      moreRefusalsInWindow: window.refusal_count > rows.length,
    },
    counts: aggregateEvidence(rows),
  };
}

/** Private diagnostic of retained evidence in one snapshot, without recovery or routing authority. */
export async function assessRetryLineageRefusals(database, { signal } = {}) {
  return withAssessmentSnapshot(database, readAssessment, signal);
}

/** Offline only. The caller supplies the explicitly approved isolated snapshot database. */
export async function assessRetainedRetryLineageRefusalCoverage(database, { signal } = {}) {
  return withAssessmentSnapshot(database, async client => {
    const population = await readRetainedRefusalPopulation(client);
    const { coverage, counts } = await readAssessment(client);
    const { retained_queue_rows: retainedQueueRows, retained_refusals: retainedRefusals } = population;
    if (coverage.queueRows !== Math.min(retainedQueueRows, QUEUE_WINDOW) ||
        coverage.assessed !== Math.min(coverage.refusalsInWindow, ASSESSMENT_LIMIT) ||
        coverage.refusalsInWindow > retainedRefusals) {
      throw new Error('retry_lineage_refusal_snapshot_inconsistent');
    }
    return {
      version: 'retry_lineage_refusal_retained_coverage_v1',
      observedAt: population.observed_at.toISOString(),
      coverage: {
        ...coverage, retainedQueueRowLimit: RETAINED_QUEUE_ROW_LIMIT, retainedQueueRows, retainedRefusals,
        outsideQueueWindow: retainedRefusals - coverage.refusalsInWindow,
        beyondRefusalLimitInWindow: coverage.refusalsInWindow - coverage.assessed,
      },
      counts,
    };
  }, signal);
}
