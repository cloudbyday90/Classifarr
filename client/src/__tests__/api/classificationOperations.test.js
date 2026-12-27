/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockGetDataRequest = vi.fn()
const mockPost = vi.fn()

vi.mock('../../api/core', () => ({
  getDataRequest: (...args) => mockGetDataRequest(...args),
  apiClient: {
    post: (...args) => mockPost(...args),
  },
}))

import {
  classify,
  getHistory,
  getHistoryMethods,
  submitCorrection,
  recordCorrectionWithoutMoving,
  moveToLibrary,
  getAutomaticPlacements,
  markPlacementRight,
  getUnfinishedMoves,
  checkMoveAgain,
  giveUpMove,
  getStats,
  getClassificationProfile,
  getClassificationHistoryItem,
  getClassificationProgress,
  getSecondPassEvaluation,
  getLiveFeed,
  getPendingClassifications,
  getPendingQuestionCleanupInventory,
  getHistoricRouteSafetyRefreshInventory,
  executeHistoricRouteSafetyRefresh,
  getHistoricRouteSafetyRefreshReceipt,
  getHistoricRouteSafetyRefreshRecentReceipt,
  rememberResolvedExactItem,
  resolvePendingClassification,
  retryClassifications,
} from '../../api/classificationOperations'

describe('classificationOperations', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it.each([
    [moveToLibrary, '/classification/reclassify', 'target_library_id'],
    [recordCorrectionWithoutMoving, '/classification/corrections', 'corrected_library_id'],
  ])('sends a change of library once, whatever the answer is: %o', async (send, path, field) => {
    mockPost.mockResolvedValueOnce({ data: {} })
    await send('9223372036854775807', 8)
    expect(mockPost).toHaveBeenCalledWith(path, { classification_id: '9223372036854775807', [field]: 8 }, { skipAutomaticRetry: true })
    await expect(send('1 OR 1', 8)).rejects.toThrow('Invalid classification id')
    expect(mockPost).toHaveBeenCalledTimes(1)
  })

  it('reads automatic placements and marks one right', async () => {
    mockGetDataRequest.mockResolvedValueOnce({ items: [] })
    await getAutomaticPlacements({ state: 'right', before: '12', limit: 20 })
    expect(mockGetDataRequest).toHaveBeenCalledWith('/classification/automatic-placements', { params: { state: 'right', before: '12', limit: 20 } })
    await markPlacementRight('9223372036854775807')
    expect(mockPost).toHaveBeenCalledWith('/classification/automatic-placements/9223372036854775807/right')
    await expect(markPlacementRight('../1')).rejects.toThrow('Invalid classification id')
  })

  it('reads unfinished moves, and checks one or gives it up once, whatever the answer is', async () => {
    mockGetDataRequest.mockResolvedValueOnce({ items: [] })
    await getUnfinishedMoves()
    expect(mockGetDataRequest).toHaveBeenCalledExactlyOnceWith('/classification/moves/unfinished')
    await checkMoveAgain('../1')
    await giveUpMove('00000000-0000-4000-8000-000000000001')
    expect(mockPost.mock.calls).toEqual([
      ['/classification/moves/..%2F1/check', {}, { skipAutomaticRetry: true }],
      ['/classification/moves/00000000-0000-4000-8000-000000000001/give-up', {}, { skipAutomaticRetry: true }]])
  })

  it('classify calls POST /classification/classify with data', async () => {
    const data = { libraryId: 1, mediaIds: [10, 20] }
    mockPost.mockResolvedValueOnce({ data: { results: [] } })
    const result = await classify(data)
    expect(mockPost).toHaveBeenCalledWith('/classification/classify', data)
    expect(result).toEqual({ data: { results: [] } })
  })

  it('getHistory calls getDataRequest with params', async () => {
    const params = { page: 1, limit: 50 }
    mockGetDataRequest.mockResolvedValueOnce({ items: [], total: 0 })
    const result = await getHistory(params)
    expect(mockGetDataRequest).toHaveBeenCalledWith('/classification/history', { params })
    expect(result).toEqual({ items: [], total: 0 })
  })

  it('getHistoryMethods reads the list the server owns', async () => {
    mockGetDataRequest.mockResolvedValueOnce({ methods: [{ value: 'exact_match', label: 'Exact Match' }] })
    expect(await getHistoryMethods()).toEqual({ methods: [{ value: 'exact_match', label: 'Exact Match' }] })
    expect(mockGetDataRequest).toHaveBeenCalledWith('/classification/history-methods')
  })

  it.each([42, '9007199254740993', '9223372036854775807'])(
    'submitCorrection preserves History ID %p in the POST', async classificationId => {
      const data = { classification_id: classificationId, corrected_library_id: 8 }
      mockPost.mockResolvedValueOnce({ data: { ok: true } })
      const result = await submitCorrection(data)
      expect(mockPost).toHaveBeenCalledWith('/classification/corrections', data)
      expect(result).toEqual({ data: { ok: true } })
    },
  )

  it.each([42, '42', '9007199254740993', '9223372036854775807'])(
    'getClassificationHistoryItem reads the exact History ID %p', async classificationId => {
      const row = { id: classificationId, status_summary: { state_id: 'failed' } }
      mockGetDataRequest.mockResolvedValueOnce(row)
      await expect(getClassificationHistoryItem(classificationId)).resolves.toEqual(row)
      expect(mockGetDataRequest).toHaveBeenCalledWith(`/classification/history/${classificationId}`)
    },
  )

  it.each(['c5', '../42', ' 42', '042', '9223372036854775808', Number.MAX_SAFE_INTEGER + 1, null])(
    'getClassificationHistoryItem refuses invalid History ID %p before making a request', async classificationId => {
      await expect(getClassificationHistoryItem(classificationId)).rejects.toThrow(TypeError)
      expect(mockGetDataRequest).not.toHaveBeenCalled()
    },
  )
  it('getStats calls getDataRequest with /classification/stats', async () => {
    const stats = { total: 100, correct: 85 }
    mockGetDataRequest.mockResolvedValueOnce(stats)
    const result = await getStats()
    expect(mockGetDataRequest).toHaveBeenCalledWith('/classification/stats')
    expect(result).toEqual(stats)
  })

  it.each([42, '42', '9007199254740992', '9007199254740993', '9223372036854775807'])(
    'getClassificationProfile reads the exact History ID %p', async classificationId => {
      const profile = { totalItems: 42 }
      mockGetDataRequest.mockResolvedValueOnce(profile)
      await expect(getClassificationProfile(classificationId)).resolves.toEqual(profile)
      expect(mockGetDataRequest).toHaveBeenCalledWith(`/classification/history/${classificationId}/profile`)
    },
  )

  it.each(['c5', '../42', ' 42', '042', '9223372036854775808', Number.MAX_SAFE_INTEGER + 1])(
    'getClassificationProfile refuses invalid History ID %p before making a request', async classificationId => {
      await expect(getClassificationProfile(classificationId)).rejects.toThrow(TypeError)
      expect(mockGetDataRequest).not.toHaveBeenCalled()
    },
  )

  it('getClassificationProgress calls getDataRequest with /classification/progress', async () => {
    const progress = { processed: 50, total: 100 }
    mockGetDataRequest.mockResolvedValueOnce(progress)
    const result = await getClassificationProgress()
    expect(mockGetDataRequest).toHaveBeenCalledWith('/classification/progress')
    expect(result).toEqual(progress)
  })

  it('getSecondPassEvaluation calls getDataRequest with default days=30', async () => {
    mockGetDataRequest.mockResolvedValueOnce({ evaluations: [] })
    await getSecondPassEvaluation()
    expect(mockGetDataRequest).toHaveBeenCalledWith('/classification/second-pass-evaluation', {
      params: { days: 30 },
    })
  })

  it('getSecondPassEvaluation passes custom days', async () => {
    mockGetDataRequest.mockResolvedValueOnce({ evaluations: [] })
    await getSecondPassEvaluation(7)
    expect(mockGetDataRequest).toHaveBeenCalledWith('/classification/second-pass-evaluation', {
      params: { days: 7 },
    })
  })

  it('getLiveFeed calls getDataRequest with default limit=50', async () => {
    mockGetDataRequest.mockResolvedValueOnce([])
    await getLiveFeed()
    expect(mockGetDataRequest).toHaveBeenCalledWith('/classification/live-feed', { params: { limit: 50 } })
  })

  it('getLiveFeed passes custom limit', async () => {
    mockGetDataRequest.mockResolvedValueOnce([])
    await getLiveFeed(25)
    expect(mockGetDataRequest).toHaveBeenCalledWith('/classification/live-feed', { params: { limit: 25 } })
  })

  it('getPendingClassifications calls getDataRequest with /classification/pending', async () => {
    const pending = [{ id: 'p1', status: 'pending' }]
    mockGetDataRequest.mockResolvedValueOnce(pending)
    const result = await getPendingClassifications()
    expect(mockGetDataRequest).toHaveBeenCalledWith('/classification/pending')
    expect(result).toEqual(pending)
  })

  it('getPendingQuestionCleanupInventory requests the server-owned dry-run report', async () => {
    const inventory = {
      mode: 'dry_run',
      records: [{ classificationId: 42 }, { classificationId: '9007199254740993' }],
    }
    mockGetDataRequest.mockResolvedValueOnce(inventory)
    const result = await getPendingQuestionCleanupInventory()
    expect(mockGetDataRequest).toHaveBeenCalledWith('/classification/pending-cleanup/inventory')
    expect(result).toEqual(inventory)
  })

  it('getHistoricRouteSafetyRefreshInventory requests the bounded read-only report', async () => {
    const inventory = { mode: 'read_only', records: [] }
    mockGetDataRequest.mockResolvedValueOnce(inventory)
    const result = await getHistoricRouteSafetyRefreshInventory({ cursor: 41, limit: 25 })
    expect(mockGetDataRequest).toHaveBeenCalledWith(
      '/classification/pending/route-safety-refresh-inventory',
      { params: { cursor: 41, limit: 25 } },
    )
    expect(result).toEqual(inventory)
  })

  it('executeHistoricRouteSafetyRefresh sends only operator-selected IDs to the bounded command', async () => {
    mockPost.mockResolvedValueOnce({ data: { retryReceipt: 'receipt', records: [] } })
    const result = await executeHistoricRouteSafetyRefresh(['9223372036854775807', 42])
    expect(mockPost).toHaveBeenCalledWith('/classification/pending/route-safety-refresh/retry', {
      classificationIds: ['9223372036854775807', 42],
    })
    expect(result).toEqual({ data: { retryReceipt: 'receipt', records: [] } })
  })

  it('getHistoricRouteSafetyRefreshReceipt uses an encoded receipt-bound read endpoint', async () => {
    const receipt = { mode: 'read_only', records: [] }
    mockGetDataRequest.mockResolvedValueOnce(receipt)
    const result = await getHistoricRouteSafetyRefreshReceipt('4b8d027d-8daf-4186-a9f8-89df6f69c95e')
    expect(mockGetDataRequest).toHaveBeenCalledWith(
      '/classification/pending/route-safety-refresh/receipts/4b8d027d-8daf-4186-a9f8-89df6f69c95e',
    )
    expect(result).toEqual(receipt)
  })

  it('getHistoricRouteSafetyRefreshRecentReceipt discovers only the server-selected recent receipt', async () => {
    const receipt = { mode: 'read_only', recentReceipt: null }
    mockGetDataRequest.mockResolvedValueOnce(receipt)
    const result = await getHistoricRouteSafetyRefreshRecentReceipt()
    expect(mockGetDataRequest).toHaveBeenCalledWith('/classification/pending/route-safety-refresh/receipts/recent')
    expect(result).toEqual(receipt)
  })

  it.each([42, '9007199254740992', '9007199254740993', '9223372036854775807'])('resolvePendingClassification sends exact ID %s in the POST path', async (id) => {
    const payload = { label: 'TV Show', confidence: 0.95 }
    mockPost.mockResolvedValueOnce({ data: { resolved: true, classificationId: id } })
    const result = await resolvePendingClassification(id, payload)
    expect(mockPost).toHaveBeenCalledWith(`/classification/pending/${id}/resolve`, payload)
    expect(result).toEqual({ data: { resolved: true, classificationId: id } })
  })

  it('rejects invalid pending History IDs before making a POST', async () => {
    for (const id of ['01', '42/resolve', Number.MAX_SAFE_INTEGER + 1, '9223372036854775808']) {
      await expect(resolvePendingClassification(id, {})).rejects.toThrow('Invalid classification id')
    }
    expect(mockPost).not.toHaveBeenCalled()
  })

  it.each([42, '9007199254740993', '9223372036854775807'])('rememberResolvedExactItem sends %s unchanged with no body', async (classificationId) => {
    mockPost.mockResolvedValueOnce({ data: { status: 'applied' } })
    const result = await rememberResolvedExactItem(classificationId)
    expect(mockPost).toHaveBeenCalledWith(`/classification/history/${classificationId}/exact-item-memory`)
    expect(result).toEqual({ data: { status: 'applied' } })
  })

  it('retryClassifications calls POST with ids and empty default options', async () => {
    mockPost.mockResolvedValueOnce({ data: { retried: 3 } })
    const result = await retryClassifications([1, '2', '9223372036854775807'])
    expect(mockPost).toHaveBeenCalledWith('/classification/retry', {
      classificationIds: [1, '2', '9223372036854775807'],
      options: {},
    })
    expect(result).toEqual({ data: { retried: 3 } })
  })

  it('retryClassifications passes custom options', async () => {
    mockPost.mockResolvedValueOnce({ data: { retried: 1 } })
    await retryClassifications(['1'], { force: true })
    expect(mockPost).toHaveBeenCalledWith('/classification/retry', {
      classificationIds: ['1'],
      options: { force: true },
    })
  })

  it('propagates server admission refusal without coercion or helper replay', async () => {
    const refusal = { response: { status: 400, data: { error: 'Owned admission refusal' } } }
    mockPost.mockRejectedValueOnce(refusal)
    await expect(retryClassifications(['1e2'])).rejects.toBe(refusal)
    expect(mockPost).toHaveBeenCalledTimes(1)
    expect(mockPost).toHaveBeenCalledWith('/classification/retry', { classificationIds: ['1e2'], options: {} })
  })
})
