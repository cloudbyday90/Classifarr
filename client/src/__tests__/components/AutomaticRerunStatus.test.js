/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import AutomaticRerunStatus from '@/components/command-center/AutomaticRerunStatus.vue'

const LAST_RUN_AT = '2026-12-19T03:00:00.000Z'
const TIME = new Date(LAST_RUN_AT).toLocaleString()
const ONCE = 'Each decision is re-run automatically at most once.'
const run = extra => ({ threshold_days: 7, last_run: {
  last_run_at: LAST_RUN_AT, outcome_id: 'completed', selected: 0, queued: 0, skipped: 0, failed: 0, ...extra,
} })
const render = status => mount(AutomaticRerunStatus, { props: { status } })

describe('AutomaticRerunStatus', () => {
  it('explains the schedule before any run is recorded', () => {
    const text = render({ threshold_days: 7, last_run: null }).text()
    expect(text).toContain('Decisions waiting longer than 7 days are re-run automatically once. No run has been recorded yet.')
    expect(text).toContain(ONCE)
  })

  it('uses the singular for a one-day threshold', () => {
    expect(render({ threshold_days: 1, last_run: null }).text())
      .toContain('Decisions waiting longer than 1 day are re-run automatically once. No run has been recorded yet.')
  })

  it.each([
    [{ outcome_id: 'completed', selected: 3, queued: 3 },
      `Last automatic re-run ${TIME}: 3 re-run, 0 skipped.`],
    [{ outcome_id: 'completed', selected: 3, queued: 2, skipped: 1 },
      `Last automatic re-run ${TIME}: 2 re-run, 1 skipped. The skipped decision is checked again on the next run.`],
    [{ outcome_id: 'completed', selected: 4, queued: 2, skipped: 2 },
      `Last automatic re-run ${TIME}: 2 re-run, 2 skipped. Skipped decisions are checked again on the next run.`],
    [{ outcome_id: 'no_candidates' },
      `Last automatic re-run check ${TIME}: no decisions were ready for an automatic re-run.`],
    [{ outcome_id: 'partial_failure', selected: 4, queued: 2, skipped: 1, failed: 1 },
      `Last automatic re-run ${TIME}: 2 re-run, 1 skipped, 1 could not be re-run. It stays here and is checked again on the next run.`],
    [{ outcome_id: 'partial_failure', selected: 5, queued: 2, skipped: 1, failed: 2 },
      `Last automatic re-run ${TIME}: 2 re-run, 1 skipped, 2 could not be re-run. They stay here and are checked again on the next run.`],
    [{ outcome_id: 'failed' },
      `The last automatic re-run check at ${TIME} could not finish. It runs again at the next scheduled time.`],
  ])('describes outcome %o', (extra, sentence) => {
    const wrapper = render(run(extra))
    const [first, second] = wrapper.findAll('p').map(node => node.text())
    expect(first).toBe(sentence)
    expect(second).toBe(ONCE)
    expect(wrapper.text()).not.toMatch(/no_candidates|partial_failure|outcome_id/)
  })

  it('renders nothing without a status', () => {
    expect(render(null).html()).not.toContain('<p')
    expect(render(undefined).html()).not.toContain('<p')
  })

  it.each([
    { threshold_days: 0, last_run: null },
    { threshold_days: '7', last_run: null },
    run({ outcome_id: 'unexpected' }),
    run({ selected: -1 }),
    run({ queued: 1.5, selected: 2 }),
    run({ queued: '1', selected: 2 }),
    run({ selected: 1, queued: 1, skipped: 1 }),
    run({ last_run_at: 'not a date' }),
    run({ last_run_at: 1766113200000 }),
    { threshold_days: 7, last_run: 'completed' },
  ])('renders nothing for malformed status %#', status => {
    expect(render(status).html()).not.toContain('<p')
  })
})
