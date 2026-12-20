/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, it } from 'vitest'
import {
  HISTORY_STATUS_LABELS,
  historyEventStatusLabel,
  historyRecordStateId,
  historyStatusLabel,
  historyStatusVariant,
  isFinalHistoryStatus,
} from '@/utils/historyStatusPresentation'

describe('History status presentation', () => {
  it.each([
    ['completed', 'Completed', 'success'],
    ['routed', 'Added to library', 'success'],
    ['verified', 'Verified', 'success'],
    ['corrected', 'Corrected', 'success'],
    ['needs_decision', 'Needs decision', 'warning'],
    ['retry_scheduled', 'Retry scheduled', 'warning'],
    ['rerun_requested', 'Re-run requested', 'info'],
    ['rerun_no_result', 'Re-run found nothing to record', 'info'],
    ['rerun_not_linked', 'Re-run finished; result not linked', 'info'],
    ['replaced', 'Replaced by newer record', 'info'],
    ['reclassified', 'Reclassified', 'default'],
    ['failed', 'Did not finish', 'error'],
    ['unknown', 'Status unavailable', 'default'],
  ])('labels %s as "%s" with the %s variant', (stateId, label, variant) => {
    expect(historyStatusLabel(stateId)).toBe(label)
    expect(historyStatusVariant(stateId)).toBe(variant)
  })

  it('covers every state the server can send', () => {
    expect(Object.keys(HISTORY_STATUS_LABELS).sort()).toEqual([
      'completed', 'corrected', 'failed', 'needs_decision', 'reclassified', 'replaced', 'rerun_no_result',
      'rerun_not_linked', 'rerun_requested', 'retry_scheduled', 'routed', 'unknown', 'verified',
    ])
    expect(Object.isFrozen(HISTORY_STATUS_LABELS)).toBe(true)
  })

  it.each([undefined, null, '', 'pending', 'awaiting_decision', 'toString', '__proto__', 7, {}])(
    'falls back for unknown state %p without echoing it', value => {
      expect(historyStatusLabel(value)).toBe('Status unavailable')
      expect(historyStatusVariant(value)).toBe('default')
    },
  )

  it.each([
    ['completed', 'Completed'],
    ['routed', 'Added to library'],
    ['verified', 'Verified'],
    ['corrected', 'Corrected'],
    ['awaiting_decision', 'Needs decision'],
    ['pending_retry', 'Retry scheduled'],
    ['reclassified', 'Reclassified'],
    ['failed', 'Did not finish'],
    ['pending', 'Status unavailable'],
    ['resolved', 'Status unavailable'],
    [null, 'Status unavailable'],
    ['constructor', 'Status unavailable'],
  ])('labels lifecycle status %p as "%s"', (status, label) => {
    expect(historyEventStatusLabel(status)).toBe(label)
  })

  it('treats only stored final statuses as final', () => {
    for (const status of ['completed', 'routed', 'verified', 'corrected']) expect(isFinalHistoryStatus(status)).toBe(true)
    for (const status of ['awaiting_decision', 'pending_retry', 'reclassified', 'failed', 'pending', undefined]) {
      expect(isFinalHistoryStatus(status)).toBe(false)
    }
  })

  it('prefers the server summary and maps the stored status when it is absent or unknown', () => {
    expect(historyRecordStateId({ status: 'reclassified', status_summary: { state_id: 'replaced' } })).toBe('replaced')
    expect(historyRecordStateId({ status: 'awaiting_decision' })).toBe('needs_decision')
    expect(historyRecordStateId({ status: 'failed', status_summary: { state_id: 'surprise' } })).toBe('failed')
    expect(historyRecordStateId({ status: 'pending' })).toBe('unknown')
    expect(historyRecordStateId(null)).toBe('unknown')
  })
})
