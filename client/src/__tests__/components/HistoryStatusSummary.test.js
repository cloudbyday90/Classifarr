/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import HistoryStatusSummary from '@/components/history/HistoryStatusSummary.vue'

const RouterLinkStub = { props: ['to'], template: '<a :data-to="JSON.stringify(to)"><slot /></a>' }
const render = classification => mount(HistoryStatusSummary, {
  props: { classification },
  global: { stubs: { RouterLink: RouterLinkStub } },
})
const summary = (stateId, extra = {}) => ({
  state_id: stateId, final: false, retry_task_id: null, replacement_classification_id: null, ...extra,
})

describe('HistoryStatusSummary', () => {
  it('shows the label and the server reason without raw status strings', () => {
    const wrapper = render({
      id: 1, status: 'failed', pending_reason: '  The classification task for this item was cancelled before it saved a result.  ',
      status_summary: summary('failed'),
    })
    expect(wrapper.get('section').attributes('aria-label')).toBe('Record status')
    expect(wrapper.text()).toContain('Status')
    expect(wrapper.text()).toContain('Did not finish')
    expect(wrapper.text()).toContain('Reason')
    expect(wrapper.text()).toContain('The classification task for this item was cancelled before it saved a result.')
    expect(wrapper.text()).not.toMatch(/\bfailed\b/)
    expect(wrapper.find('a').exists()).toBe(false)
    expect(wrapper.find('button').exists()).toBe(false)
  })

  it('falls back to the stored status mapping when the summary is missing', () => {
    expect(render({ id: 1, status: 'awaiting_decision' }).text()).toContain('Needs decision')
    expect(render({ id: 1, status: 'pending' }).text()).toContain('Status unavailable')
  })

  it('omits a blank or non-text reason', () => {
    expect(render({ id: 1, status: 'failed', pending_reason: '   ', status_summary: summary('failed') }).text())
      .not.toContain('Reason')
    expect(render({ id: 1, status: 'failed', pending_reason: { text: 'x' }, status_summary: summary('failed') }).text())
      .not.toContain('Reason')
  })

  it('links the re-run task to the Command Center processing panel', () => {
    const wrapper = render({ id: 1, status: 'reclassified', status_summary: summary('rerun_requested', { retry_task_id: 77 }) })
    expect(wrapper.text()).toContain('Re-run requested')
    expect(wrapper.text()).toContain('Task #77')
    const link = wrapper.get('a')
    expect(JSON.parse(link.attributes('data-to'))).toEqual({ path: '/', hash: '#processing' })
    expect(link.text()).toBe('Open the Command Center')
  })

  it.each([
    ['rerun_no_result', 'Re-run found nothing to record',
      'The re-run finished without saving a new record for this item.'],
    ['rerun_not_linked', 'Re-run finished; result not linked',
      'The re-run ended, but its result could not be matched to a record.'],
  ])('shows a settled re-run (%s) with the server reason and no task link', (stateId, label, reason) => {
    const wrapper = render({ id: 1, status: 'reclassified', pending_reason: reason, status_summary: summary(stateId) })
    expect(wrapper.text()).toContain(label)
    expect(wrapper.text()).toContain(reason)
    expect(wrapper.find('a').exists()).toBe(false)
    expect(wrapper.find('button').exists()).toBe(false)
    expect(wrapper.text()).not.toMatch(/rerun_|reclassified/)
  })

  it.each([
    ['9007199254740993', '9007199254740993'],
    [42, 42],
    ['42', 42],
  ])('emits the exact replacement record id for %p', async (value, expected) => {
    const wrapper = render({ id: 1, status: 'reclassified',
      status_summary: summary('replaced', { replacement_classification_id: value }) })
    expect(wrapper.text()).toContain('Replaced by newer record')
    const button = wrapper.get('button')
    expect(button.text()).toBe(`Open record #${expected}`)
    await button.trigger('click')
    expect(wrapper.emitted('open-record')).toEqual([[expected]])
  })

  it.each([0, -1, 1.5, '01', 'abc', Number.MAX_SAFE_INTEGER + 2, '99999999999999999999'])(
    'ignores an invalid linked id %p', value => {
      const wrapper = render({ id: 1, status: 'reclassified',
        status_summary: summary('replaced', { replacement_classification_id: value, retry_task_id: value }) })
      expect(wrapper.find('button').exists()).toBe(false)
      expect(wrapper.find('a').exists()).toBe(false)
    },
  )
})
