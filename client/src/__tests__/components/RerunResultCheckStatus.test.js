/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import RerunResultCheckStatus from '@/components/command-center/RerunResultCheckStatus.vue'

const LAST_RUN_AT = '2026-12-19T03:15:00.000Z'
const TIME = new Date(LAST_RUN_AT).toLocaleString()
const run = extra => ({ last_run: {
  last_run_at: LAST_RUN_AT, outcome_id: 'completed', selected: 0, linked: 0, no_record: 0, not_linked: 0,
  reopened: 0, deferred: 0, ...extra,
} })
const render = status => mount(RerunResultCheckStatus, { props: { status } })
const counts = (linked, noRecord, notLinked, reopened) => `Last re-run result check ${TIME}: ${linked} linked to a new record, ` +
  `${noRecord} found nothing to record, ${notLinked} not linked, ${reopened} reopened for retry.`

describe('RerunResultCheckStatus', () => {
  it('explains the schedule before any check is recorded', () => {
    expect(render({ last_run: null }).text())
      .toBe('Finished re-runs are matched to their new records daily. No check has been recorded yet.')
  })

  it.each([
    [{ selected: 59, linked: 6, not_linked: 53 }, counts(6, 0, 53, 0)],
    [{ selected: 4, linked: 1, no_record: 1, not_linked: 1, reopened: 1 }, counts(1, 1, 1, 1)],
    [{ selected: 3, linked: 1, deferred: 2 },
      `${counts(1, 0, 0, 0)} 2 were busy and are checked again on the next run.`],
    [{ outcome_id: 'more_remaining', selected: 2, linked: 2 },
      `${counts(2, 0, 0, 0)} More finished re-runs are checked on the next run.`],
    [{ outcome_id: 'more_remaining', selected: 3, linked: 2, deferred: 1 },
      `${counts(2, 0, 0, 0)} 1 was busy and is checked again on the next run. More finished re-runs are checked on the next run.`],
    [{ outcome_id: 'partial_failure', selected: 2, linked: 1 },
      `${counts(1, 0, 0, 0)} The check stopped early and runs again at the next scheduled time.`],
    [{ outcome_id: 'no_candidates' }, `Last re-run result check ${TIME}: no finished re-runs needed matching.`],
    [{ outcome_id: 'failed' },
      `The last re-run result check at ${TIME} could not finish. It runs again at the next scheduled time.`],
  ])('describes outcome %o', (extra, sentence) => {
    const wrapper = render(run(extra))
    expect(wrapper.get('section').attributes('aria-label')).toBe('Re-run result check status')
    expect(wrapper.get('p').text()).toBe(sentence)
    expect(wrapper.text()).not.toMatch(/no_candidates|more_remaining|partial_failure|outcome_id|not_linked/)
  })

  it('renders nothing when the saved result could not be read', () => {
    // The server sends rerun_result_check: null for an unreadable or malformed saved row.
    expect(render(null).html()).not.toContain('<p')
    expect(render({}).html()).not.toContain('<p')
  })

  it('renders nothing without a status', () => {
    expect(render(null).html()).not.toContain('<p')
    expect(render(undefined).html()).not.toContain('<p')
  })

  it.each([
    run({ outcome_id: 'unexpected' }),
    run({ selected: -1 }),
    run({ linked: 1.5, selected: 2 }),
    run({ linked: '1', selected: 2 }),
    run({ reopened: undefined }),
    run({ selected: 1, linked: 1, deferred: 1 }),
    run({ last_run_at: 'not a date' }),
    run({ last_run_at: 1766113200000 }),
    { last_run: 'completed' },
  ])('renders nothing for malformed status %#', status => {
    expect(render(status).html()).not.toContain('<p')
  })
})
