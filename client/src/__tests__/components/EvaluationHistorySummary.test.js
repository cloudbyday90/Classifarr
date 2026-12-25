/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { mount, flushPromises, RouterLinkStub } from '@vue/test-utils'
import EvaluationHistorySummary from '@/components/command-center/EvaluationHistorySummary.vue'
import { normalizeEvaluationHistory } from '@/utils/evaluationHistorySummary'
import { evaluationGapDetails, normalizeEvaluationGaps } from '@/utils/evaluationCoverageGaps'
import api from '@/api'
import { evaluationActivityFixture } from '../fixtures/evaluationActivity'
import { libraryContentsResponse, withoutReport } from '../fixtures/libraryContentsCheck'

vi.mock('@/api', () => ({ default: { getEvaluationHistory: vi.fn(), getLibraryContentsCheck: vi.fn() } }))
const network = vi.hoisted(() => ({ online: null }))
vi.mock('@vueuse/core', () => ({ useOnline: () => network.online }))
const group = () => ({ latestAt: '2026-09-25T12:00:00Z', windows: 1, sampled: 60, eligible: 50,
  selected: 25, paired: 20, labeled: 5, gains: 2, regressions: 1, deferralsReduced: 3, deferralsIncreased: 1, moviePaired: 10, tvPaired: 10 })
const report = () => ({ version: 'evaluation_history_summary.v1', retentionDays: 30, windowLimit: 500,
  windows: 1, revisions: 1, groups: [group()], providerCalls: 0, routingWrites: 0, promotionAllowed: false, fullPipelineAccuracy: null })
const activityReport = () => ({ ...report(), version: 'evaluation_history_summary.v4', activity: evaluationActivityFixture(),
  groups: [{ ...group(), sampled: 300, eligible: 260, selected: 75, paired: 0, labeled: 0, gains: 0, regressions: 0,
    deferralsReduced: 0, deferralsIncreased: 0, moviePaired: 0, tvPaired: 0,
    deterministicPairs: 0, mixedPairs: 0, aiPairs: 0, legacyPairs: 0,
    gaps: { ...normalizeEvaluationGaps(null, 0, true), not_adjudication: 73, cache_missing: 2 } }] })
let wrapper
beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks(); network.online = ref(true)
  localStorage.clear()
  api.getEvaluationHistory.mockResolvedValue(report())
  api.getLibraryContentsCheck.mockRejectedValue({ response: { status: 404 } })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
})
afterEach(() => { wrapper?.unmount(); vi.useRealTimers(); vi.restoreAllMocks() })

it('uses nonpersistent SWR with bounded visible polling and collapsed detail, without claiming accuracy', async () => {
  wrapper = mount(EvaluationHistorySummary); await flushPromises()
  expect(wrapper.text()).toContain('20 completed comparisons from 50 candidate items')
  expect(wrapper.text()).toContain('15 remain unlabelled')
  expect(wrapper.text()).toContain('This is coverage, not accuracy')
  expect(wrapper.find('details').attributes('open')).toBeUndefined()
  expect(wrapper.find('time').attributes('datetime')).toBe('2026-09-25T12:00:00.000Z')
  expect(localStorage.getItem('classifarr:v1:swr:evaluation-history')).toBeNull()
  await vi.advanceTimersByTimeAsync(300_000)
  expect(api.getEvaluationHistory).toHaveBeenCalledTimes(2)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  await vi.advanceTimersByTimeAsync(600_000)
  expect(api.getEvaluationHistory).toHaveBeenCalledTimes(2)
})

it('pauses presentation, resumes latest values and clears even paused snapshots after a failed refresh', async () => {
  wrapper = mount(EvaluationHistorySummary); await flushPromises()
  await wrapper.get('button').trigger('click')
  expect(wrapper.get('button').attributes('aria-pressed')).toBe('true')
  const next = report(); next.groups[0].selected = 30; next.groups[0].paired = 25; next.groups[0].moviePaired = 15
  api.getEvaluationHistory.mockResolvedValue(next)
  await vi.advanceTimersByTimeAsync(300_000)
  expect(wrapper.text()).toContain('20 completed comparisons')
  await wrapper.get('button').trigger('click')
  expect(wrapper.text()).toContain('25 completed comparisons')
  await wrapper.get('button').trigger('click')
  api.getEvaluationHistory.mockRejectedValue(new Error('PRIVATE secret'))
  await vi.advanceTimersByTimeAsync(300_000)
  expect(wrapper.text()).not.toContain('25 completed comparisons')
  expect(wrapper.text()).toContain('unavailable')
  expect(JSON.stringify(console.error.mock.calls)).not.toContain('PRIVATE')
})

it.each([401, 403])('hides the summary and stops polling after authorization denial %s', async status => {
  wrapper = mount(EvaluationHistorySummary); await flushPromises()
  await wrapper.get('button').trigger('click')
  api.getEvaluationHistory.mockRejectedValue({ response: { status } })
  await vi.advanceTimersByTimeAsync(300_000)
  expect(wrapper.find('section').exists()).toBe(false)
  await vi.advanceTimersByTimeAsync(600_000)
  expect(api.getEvaluationHistory).toHaveBeenCalledTimes(2)
})

it('shows honest empty and earlier-revision states, never a success badge', async () => {
  api.getEvaluationHistory.mockResolvedValue({ ...report(), windows: 0, revisions: 0, groups: [] })
  wrapper = mount(EvaluationHistorySummary); await flushPromises()
  expect(wrapper.text()).toContain('No saved evaluation windows yet')
  const next = report(); next.windows = 2; next.revisions = 2; next.groups.push(group())
  api.getEvaluationHistory.mockResolvedValue(next)
  await vi.advanceTimersByTimeAsync(300_000)
  expect(wrapper.text()).toContain('Earlier revision 1')
  expect(wrapper.text()).toContain('Revisions are not directly comparable')
})

it('rejects malformed responses and strips unknown private fields', async () => {
  for (const mutate of [value => { value.groups[0].paired = 300 }, value => { value.groups[0].latestAt = 'bad' },
    value => { value.providerCalls = 1 }, value => { value.groups[0].gains = 10 }, value => { value.groups[0].tvPaired = 30 },
    value => { value.revisions = 0 }, value => { value.windows = 501 }, value => { value.groups[0] = null }]) {
    const value = report(); mutate(value); expect(normalizeEvaluationHistory(value)).toBeNull()
  }
  const extra = report(); extra.private = 'PRIVATE'; extra.groups[0].private = 'PRIVATE'
  expect(JSON.stringify(normalizeEvaluationHistory(extra))).not.toContain('PRIVATE')
  api.getEvaluationHistory.mockResolvedValue({})
  wrapper = mount(EvaluationHistorySummary); await flushPromises()
  expect(wrapper.text()).toContain('unavailable')
})

it('discards a response after unmount', async () => {
  let finish
  api.getEvaluationHistory.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  wrapper = mount(EvaluationHistorySummary)
  wrapper.unmount(); finish(report()); await flushPromises()
  expect(localStorage.getItem('classifarr:v1:swr:evaluation-history')).toBeNull()
})

it('explains v2 gaps, label limitations and bounded recovery without offering inference actions', async () => {
  const value = report(); value.version = 'evaluation_history_summary.v2'
  value.groups[0].gaps = normalizeEvaluationGaps(null, 0, true)
  Object.assign(value.groups[0].gaps, { cache_missing: 3, invalid_response: 1, evidence_unavailable: 1 })
  api.getEvaluationHistory.mockResolvedValue(value)
  wrapper = mount(EvaluationHistorySummary); await flushPromises()
  expect(wrapper.text()).toContain('25 candidate items have not reached a selected window')
  expect(wrapper.text()).toContain('5 selected items have no completed comparison')
  expect(wrapper.text()).toContain('3 — Cached AI response missing')
  expect(wrapper.text()).toContain('when enabled, admitted and within quota')
  expect(wrapper.text()).toContain('do not retry until it passes')
  expect(wrapper.text()).toContain('cannot supply independent ground truth')
  expect(wrapper.text()).toContain('rebuild supported inferred-only purposes from training data that excludes the tested items')
  expect(wrapper.text()).toContain('Live policy rules are unchanged')
  expect(wrapper.findAll('button')).toHaveLength(1)
})

it('validates every reason, rejects leaked/contradictory gap payloads and keeps legacy reasons unknown', () => {
  const legacy = normalizeEvaluationHistory(report())
  expect(legacy.groups[0].gaps.unknown).toBe(5)
  for (const key of Object.keys(evaluationGapDetails)) {
    const value = report(); value.version = 'evaluation_history_summary.v2'
    value.groups[0].gaps = { ...normalizeEvaluationGaps(null, 0, true), [key]: 5 }
    expect(normalizeEvaluationHistory(value).groups[0].gaps[key]).toBe(5)
  }
  for (const gaps of [null, [], {}, { private: 'PRIVATE' },
    { ...normalizeEvaluationGaps(null, 0, true), unknown: 6 },
    { ...normalizeEvaluationGaps(null, 0, true), unknown: -1, cache_missing: 6 },
    { ...normalizeEvaluationGaps(null, 0, true), unknown: 5.5 },
    { ...normalizeEvaluationGaps(null, 0, true), unknown: '5' },
    { ...normalizeEvaluationGaps(null, 0, true), unknown: 5, private: 'PRIVATE' }]) {
    const value = report(); value.version = 'evaluation_history_summary.v2'; value.groups[0].gaps = gaps
    expect(normalizeEvaluationHistory(value)).toBeNull()
  }
})

it('shows bounded v3 comparison origins and does not reinterpret legacy pairs', async () => {
  const value = report(); value.version = 'evaluation_history_summary.v3'
  Object.assign(value.groups[0], { deterministicPairs: 5, mixedPairs: 10, aiPairs: 5, legacyPairs: 0,
    gaps: normalizeEvaluationGaps(null, 5, true) })
  api.getEvaluationHistory.mockResolvedValue(value)
  wrapper = mount(EvaluationHistorySummary); await flushPromises()
  expect(wrapper.text()).toContain('5 deterministic-only · 10 mixed policy/AI · 5 AI-only')
  expect(wrapper.text()).toContain('AI proposals are not routing approval')
  expect(normalizeEvaluationHistory(report()).groups[0].legacyPairs).toBe(20)
  for (const bad of [-1, 1.5, '5', undefined, 21, 6]) {
    const malformed = structuredClone(value); malformed.groups[0].deterministicPairs = bad
    expect(normalizeEvaluationHistory(malformed)).toBeNull()
  }
})

it('separates completed policy work, unsupported selections and disabled capture in v4', async () => {
  const value = activityReport(); api.getEvaluationHistory.mockResolvedValue(value)
  wrapper = mount(EvaluationHistorySummary); await flushPromises()
  expect(wrapper.text()).toContain('300 cases evaluated by policy replay')
  expect(wrapper.text()).toContain('0 completed comparisons from 260 candidate items')
  expect(wrapper.text()).toContain('73 unsupported')
  expect(wrapper.text()).toContain('2 missing AI responses')
  expect(wrapper.text()).toContain('185 not yet selected')
  expect(wrapper.text()).toContain('Disabled — no AI calls are scheduled')
  expect(normalizeEvaluationHistory(report()).activity).toBeNull()
  expect(normalizeEvaluationHistory({ ...value, activity: null })).toBeNull()
})

it('pauses all activity fields and discards them on lost access', async () => {
  const value = activityReport(); api.getEvaluationHistory.mockResolvedValue(value)
  wrapper = mount(EvaluationHistorySummary); await flushPromises()
  await wrapper.get('button').trigger('click')
  const next = structuredClone(value); next.activity.policy = { status: 'failed', observedAt: value.activity.checkedAt, counts: null }
  api.getEvaluationHistory.mockResolvedValue(next)
  await vi.advanceTimersByTimeAsync(300_000)
  expect(wrapper.text()).toContain('300 cases evaluated')
  await wrapper.get('button').trigger('click')
  expect(wrapper.text()).not.toContain('300 cases evaluated')
  expect(wrapper.text()).toContain('last policy evaluation failed')
  await wrapper.get('button').trigger('click')
  api.getEvaluationHistory.mockRejectedValue({ response: { status: 403 } })
  await vi.advanceTimersByTimeAsync(300_000)
  expect(wrapper.find('section').exists()).toBe(false)
})

describe('scoring from library contents', () => {
  const contents = () => wrapper.find('[aria-labelledby="library-contents-heading"]')
  const open = async () => { wrapper = mount(EvaluationHistorySummary, { global: { stubs: { RouterLink: RouterLinkStub } } }); await flushPromises() }

  it('is refreshed and paused with the summary around it', async () => {
    api.getLibraryContentsCheck.mockResolvedValue(libraryContentsResponse(withoutReport('never_run')))
    await open()
    expect(contents().text()).toContain('Not tested yet.')
    await wrapper.get('button').trigger('click')
    api.getLibraryContentsCheck.mockResolvedValue(libraryContentsResponse())
    await vi.advanceTimersByTimeAsync(300_000)
    expect(api.getLibraryContentsCheck).toHaveBeenCalledTimes(2)
    expect(contents().text()).toContain('Not tested yet.')
    await wrapper.get('button').trigger('click')
    expect(contents().text()).toContain('930 (93%)')
  })

  it('neither delays nor breaks the rest while it is slow, unavailable or not offered', async () => {
    api.getLibraryContentsCheck.mockReturnValue(new Promise(() => {}))
    await open()
    expect(contents().text()).toContain('Loading the results…')
    expect(wrapper.text()).toContain('20 completed comparisons from 50 candidate items')
    wrapper.unmount()
    api.getLibraryContentsCheck.mockRejectedValue({ response: { status: 503 } })
    await open()
    expect(contents().text()).toContain("The results can't be loaded right now.")
    expect(wrapper.text()).toContain('20 completed comparisons from 50 candidate items')
    wrapper.unmount()
    api.getLibraryContentsCheck.mockRejectedValue({ response: { status: 403 } })
    await open()
    expect(contents().exists()).toBe(false)
    expect(wrapper.text()).toContain('20 completed comparisons from 50 candidate items')
  })
})
