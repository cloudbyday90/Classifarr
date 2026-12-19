/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import {
  getClassificationRetryEligibility,
  getEndedRetryTaskRecovery,
  getExhaustedRetryRecovery,
  getRetryRecovery,
  hasEndedRetryTaskMarker,
  RETRY_TASK_ENDED_REASON_CODE,
  STALE_DECISION_RERUN_TASK_SOURCE,
} from '../../services/classificationRetryEligibility.mjs';
import { RETRY_LINEAGE_SOURCES, isRetryLineageSource } from '../../services/classificationRetryLineageContract.mjs';

const reopened = (outcome = {}, link = {}, row = {}) => ({
  status: 'failed', method: 'ai_analysis', library_id: 4, retry_after: null, retry_count: 0, max_retries: 3,
  ...row,
  metadata: {
    retry_task_outcome: { version: 'classification.retry_task_outcome.v1', task_id: '901', state: 'failed',
      code: 'task_metadata_not_found', ended_at: '2026-12-19T00:00:00Z', ...outcome },
    classification_details: { outcome_link: { type: 'retried', source: 'stale_decision_rerun', replacement_task_id: 901, ...link } },
  },
});

const exhausted = {
  status: 'failed', method: 'queued_for_retry', library_id: null,
  retry_after: null, retry_count: 3, max_retries: 3,
};

describe('classification retry eligibility', () => {
  test('recovers existing exhausted AI failures without trusting metadata or reason text', () => {
    expect(getExhaustedRetryRecovery(exhausted)).toEqual({ eligible: true, reasonCode: 'retry_exhausted' });
    expect(getClassificationRetryEligibility(exhausted)).toEqual({ eligible: true, reasonCode: null });
    expect(getExhaustedRetryRecovery({ ...exhausted, retry_count: 4 })).not.toBeNull();
  });

  test.each([
    null, {}, { status: 'routed' }, { status: 'completed' }, { status: 'reclassified' },
    { status: 'pending_retry' }, { method: 'ai_analysis' }, { method: null },
    { library_id: 1 }, { library_id: undefined }, { retry_after: new Date() },
    { retry_after: undefined }, { retry_count: 2 }, { retry_count: -1 },
    { retry_count: '3' }, { retry_count: null }, { retry_count: Infinity },
    { retry_count: 3.1 }, { retry_count: Number.MAX_SAFE_INTEGER + 1 },
    { max_retries: 0 }, { max_retries: -1 }, { max_retries: null },
    { max_retries: '3' }, { max_retries: 3.5 }, { max_retries: NaN },
  ])('does not offer exhaustion recovery for invalid/non-exhausted state %j', patch => {
    const row = patch === null || Object.keys(patch).length === 0 ? patch : { ...exhausted, ...patch };
    expect(getExhaustedRetryRecovery(row)).toBeNull();
  });

  test.each(['retry_queue', 'historic_route_safety_refresh', 'unrecognized'])('does not redrive failures from %s', source => {
    expect(getClassificationRetryEligibility(exhausted, source)).toEqual({ eligible: false, reasonCode: 'status_ineligible' });
  });

  test.each(['awaiting_decision', 'pending_retry'])('preserves existing manual retry for %s', status => {
    expect(getClassificationRetryEligibility({ status }).eligible).toBe(true);
  });

  test('scheduler admits only pending retries with remaining budget', () => {
    expect(getClassificationRetryEligibility({ ...exhausted, status: 'pending_retry', retry_count: 2 }, 'retry_queue').eligible).toBe(true);
    expect(getClassificationRetryEligibility({ ...exhausted, status: 'awaiting_decision' }, 'retry_queue').eligible).toBe(false);
    for (const retry_count of [3, 4, null, -1, '2']) {
      expect(getClassificationRetryEligibility({ ...exhausted, status: 'pending_retry', retry_count }, 'retry_queue'))
        .toEqual({ eligible: false, reasonCode: 'retry_budget_exhausted' });
    }
    expect(getClassificationRetryEligibility(null)).toEqual({ eligible: false, reasonCode: 'status_ineligible' });
  });

  describe('stale decision re-run source', () => {
    test('belongs to the retry lineage family', () => {
      expect(STALE_DECISION_RERUN_TASK_SOURCE).toBe('stale_decision_rerun');
      expect(RETRY_LINEAGE_SOURCES).toContain(STALE_DECISION_RERUN_TASK_SOURCE);
      expect(isRetryLineageSource(STALE_DECISION_RERUN_TASK_SOURCE)).toBe(true);
    });

    test.each([null, undefined, {}, { overview: 'x' }])('admits awaiting decisions without a receipt (metadata %j)', metadata => {
      expect(getClassificationRetryEligibility({ status: 'awaiting_decision', metadata }, STALE_DECISION_RERUN_TASK_SOURCE))
        .toEqual({ eligible: true, reasonCode: null });
    });

    test.each([
      { status: 'awaiting_decision', metadata: { stale_cleanup: { queue_task_id: '1' } } },
      { status: 'awaiting_decision', metadata: { stale_cleanup: null } },
      { status: 'awaiting_decision', metadata: [] },
      { status: 'awaiting_decision', metadata: '{}' },
      { status: 'awaiting_decision', metadata: 7 },
      { status: 'pending_retry', metadata: {} },
      { status: 'pending', metadata: {} },
      { ...exhausted, metadata: {} },
      reopened(),
      null,
    ])('refuses %j', row => {
      expect(getClassificationRetryEligibility(row, STALE_DECISION_RERUN_TASK_SOURCE))
        .toEqual({ eligible: false, reasonCode: 'status_ineligible' });
    });
  });

  describe('ended retry task recovery', () => {
    test.each(['failed', 'cancelled', 'dismissed'])('offers manual recovery for a %s task end', state => {
      expect(getEndedRetryTaskRecovery(reopened({ state }))).toEqual({ eligible: true, reasonCode: RETRY_TASK_ENDED_REASON_CODE });
      expect(getEndedRetryTaskRecovery(reopened({ state, task_id: '901' }, { replacement_task_id: '901' }))).not.toBeNull();
    });

    test.each([
      ['status not failed', reopened({}, {}, { status: 'reclassified' })],
      ['unknown state', reopened({ state: 'completed' })],
      ['mismatched task', reopened({ task_id: '902' })],
      ['non-canonical task id', reopened({ task_id: '0901' }, { replacement_task_id: '0901' })],
      ['numeric zero task id', reopened({ task_id: 0 }, { replacement_task_id: 0 })],
      ['outcome is not a retry', reopened({}, { type: 'reclassified' })],
      ['replacement row saved', reopened({}, { replacement_classification_id: 77 })],
      ['missing link', { status: 'failed', metadata: { retry_task_outcome: { task_id: '901', state: 'failed' } } }],
      ['array outcome', { status: 'failed', metadata: { retry_task_outcome: [], classification_details: { outcome_link: { type: 'retried', replacement_task_id: 901 } } } }],
      ['no metadata', { status: 'failed', metadata: null }],
      ['null row', null],
    ])('returns null when %s', (_label, row) => {
      expect(getEndedRetryTaskRecovery(row)).toBeNull();
      expect(getRetryRecovery(row)).toBeNull();
    });

    test('manual retry accepts a reopened row; background sources do not', () => {
      expect(getClassificationRetryEligibility(reopened())).toEqual({ eligible: true, reasonCode: null });
      expect(getClassificationRetryEligibility(reopened(), 'manual_retry')).toEqual({ eligible: true, reasonCode: null });
      for (const source of ['retry_queue', 'historic_route_safety_refresh', STALE_DECISION_RERUN_TASK_SOURCE]) {
        expect(getClassificationRetryEligibility(reopened(), source)).toEqual({ eligible: false, reasonCode: 'status_ineligible' });
      }
      expect(getClassificationRetryEligibility(reopened(), 'provider_recovery'))
        .toEqual({ eligible: false, reasonCode: 'automatic_recovery_ineligible' });
    });

    const exhaustedAndReopened = reopened({}, {}, {
      method: 'queued_for_retry', library_id: null, retry_count: 3, max_retries: 3,
      retry_recovery_attempts: 0, retry_failure_code: 'ai_timeout', retry_exhausted_at: new Date(Date.now() - 3600000),
    });

    test('the projection prefers the ended-task shape over the exhausted shape', () => {
      expect(getExhaustedRetryRecovery(exhaustedAndReopened)).not.toBeNull();
      expect(getRetryRecovery(exhaustedAndReopened)).toEqual({ eligible: true, reasonCode: 'retry_task_ended' });
      expect(getRetryRecovery(reopened())).toEqual({ eligible: true, reasonCode: 'retry_task_ended' });
      expect(getRetryRecovery(exhausted)).toEqual({ eligible: true, reasonCode: 'retry_exhausted' });
      expect(getRetryRecovery(reopened({ task_id: '902' }, {}, exhaustedAndReopened)))
        .toEqual({ eligible: true, reasonCode: 'retry_exhausted' });
    });

    test('automatic recovery never admits a row reopened by its current task', () => {
      expect(hasEndedRetryTaskMarker(exhaustedAndReopened)).toBe(true);
      expect(getClassificationRetryEligibility(exhaustedAndReopened, 'provider_recovery'))
        .toEqual({ eligible: false, reasonCode: 'automatic_recovery_ineligible' });
      expect(getClassificationRetryEligibility(exhaustedAndReopened, 'manual_retry'))
        .toEqual({ eligible: true, reasonCode: null });
      const { retry_task_outcome: _marker, ...handedOffAgain } = exhaustedAndReopened.metadata;
      const genuinelyExhausted = { ...exhaustedAndReopened, metadata: handedOffAgain };
      expect(hasEndedRetryTaskMarker(genuinelyExhausted)).toBe(false);
      expect(getClassificationRetryEligibility(genuinelyExhausted, 'provider_recovery'))
        .toEqual({ eligible: true, reasonCode: null });
      // Any marker matching the current handoff excludes, whatever its state text.
      expect(hasEndedRetryTaskMarker(reopened({ state: 'unknown' }, {}, exhaustedAndReopened))).toBe(true);
      expect(hasEndedRetryTaskMarker(reopened({ task_id: '902' }))).toBe(false);
      expect(hasEndedRetryTaskMarker({ metadata: null })).toBe(false);
    });
  });
});
