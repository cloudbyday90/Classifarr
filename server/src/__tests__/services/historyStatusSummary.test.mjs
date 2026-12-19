/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { HISTORY_STATUS_STATE_IDS, projectHistoryStatusSummary } from '../../services/historyStatusSummary.mjs';

const summary = (state_id, extra = {}) => ({
  state_id, final: ['completed', 'routed', 'verified', 'corrected'].includes(state_id),
  retry_task_id: null, replacement_classification_id: null, ...extra,
});
const link = outcome => ({ classification_details: { outcome_link: outcome } });
const repairNote = (patch = {}) => ({ pending_status_repair: { version: 'classification.pending_status_repair.v1',
  rule: 'superseded', successor_classification_id: 12, ...patch } });

describe('History status summary', () => {
  test('state IDs are a fixed list', () => {
    expect(HISTORY_STATUS_STATE_IDS).toEqual(['completed', 'routed', 'verified', 'corrected', 'needs_decision',
      'retry_scheduled', 'rerun_requested', 'replaced', 'reclassified', 'failed', 'unknown']);
    expect(Object.isFrozen(HISTORY_STATUS_STATE_IDS)).toBe(true);
  });

  test.each(['completed', 'routed', 'verified', 'corrected'])('%s is a final state', status => {
    expect(projectHistoryStatusSummary({ status, metadata: link({ type: 'retried', replacement_task_id: 4 }) }))
      .toEqual(summary(status, { final: true }));
  });

  test.each([['awaiting_decision', 'needs_decision'], ['pending_retry', 'retry_scheduled']])('%s is open', (status, state) => {
    expect(projectHistoryStatusSummary({ status })).toEqual(summary(state));
  });

  describe('reclassified rows', () => {
    test.each([
      ['outcome link replacement', { metadata: link({ type: 'retried', replacement_task_id: 3, replacement_classification_id: 21 }) }, 21],
      ['supersede lifecycle', { metadata: { pending_decision_lifecycle: { state: 'superseded', superseded_by_classification_id: 22 } } }, 22],
      ['repair note', { metadata: repairNote({ successor_classification_id: '23' }) }, 23],
      ['large exact ID', { metadata: repairNote({ successor_classification_id: '9223372036854775807' }) }, '9223372036854775807'],
      ['supersede marker without an ID', { clarification_status: 'superseded', metadata: null }, null],
    ])('a %s means replaced', (_label, row, replacement) => {
      expect(projectHistoryStatusSummary({ status: 'reclassified', ...row }))
        .toEqual(summary('replaced', { replacement_classification_id: replacement }));
    });

    test('replaced wins over a re-run request', () => {
      expect(projectHistoryStatusSummary({ status: 'reclassified', clarification_status: 'superseded',
        metadata: { ...link({ type: 'retried', replacement_task_id: 8 }), ...repairNote({ successor_classification_id: 30 }) } }))
        .toEqual(summary('replaced', { replacement_classification_id: 30 }));
    });

    test.each([
      [7, 7], ['9007199254740993', '9007199254740993'], ['07', null], [Number.MAX_SAFE_INTEGER + 2, null], [null, null],
    ])('a retried link is a re-run request with task %j', (taskId, expected) => {
      expect(projectHistoryStatusSummary({ status: 'reclassified', metadata: link({ type: 'retried', replacement_task_id: taskId }) }))
        .toEqual(summary('rerun_requested', { retry_task_id: expected }));
    });

    test.each([
      ['no metadata', null],
      ['array metadata', []],
      ['lifecycle not superseded', { pending_decision_lifecycle: { state: 'active', superseded_by_classification_id: 4 } }],
      ['repair note for another rule', repairNote({ rule: 'task_live' })],
      ['repair note of another version', repairNote({ version: 'other' })],
      ['unsafe numeric successor', repairNote({ successor_classification_id: Number.MAX_SAFE_INTEGER + 2 })],
      ['another outcome type', link({ type: 'corrected' })],
    ])('otherwise plain reclassified (%s)', (_label, metadata) => {
      expect(projectHistoryStatusSummary({ status: 'reclassified', metadata })).toEqual(summary('reclassified'));
    });
  });

  describe('failed rows', () => {
    const ended = (taskId, linkTaskId = taskId) => ({ retry_task_outcome: { task_id: taskId, state: 'failed' },
      ...link({ type: 'retried', replacement_task_id: linkTaskId }) });

    test('carry the ended task when it matches the current link', () => {
      expect(projectHistoryStatusSummary({ status: 'failed', metadata: ended('41', 41) }))
        .toEqual(summary('failed', { retry_task_id: 41 }));
      expect(projectHistoryStatusSummary({ status: 'failed', metadata: ended('9223372036854775807') }))
        .toEqual(summary('failed', { retry_task_id: '9223372036854775807' }));
    });

    test.each([
      ['a mismatched link', ended('41', 42)], ['no marker', {}], ['malformed metadata', 'text'], ['no metadata', null],
    ])('carry no task for %s', (_label, metadata) => {
      expect(projectHistoryStatusSummary({ status: 'failed', metadata })).toEqual(summary('failed'));
    });
  });

  test.each([null, undefined, {}, { status: 'pending' }, { status: 'processing' }, { status: 7 }])('%j is unknown', row => {
    expect(projectHistoryStatusSummary(row)).toEqual(summary('unknown'));
  });

  test('never returns free text from the row', () => {
    const row = { status: 'reclassified', pending_reason: 'secret reason', clarification_status: 'superseded',
      metadata: { ...link({ type: 'retried', note: 'secret note' }), pending_status_repair: { previous_pending_reason: 'secret' } } };
    const projected = projectHistoryStatusSummary(row);
    expect(Object.keys(projected).sort()).toEqual(['final', 'replacement_classification_id', 'retry_task_id', 'state_id']);
    expect(JSON.stringify(projected)).not.toContain('secret');
    expect(HISTORY_STATUS_STATE_IDS).toContain(projected.state_id);
  });
});
