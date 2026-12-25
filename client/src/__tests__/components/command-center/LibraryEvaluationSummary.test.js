/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import LibraryEvaluationSummary from '@/components/command-center/LibraryEvaluationSummary.vue'
import { normalizeLibraryEvaluationSummary } from '@/utils/libraryEvaluationSummary'
import { normalizeRepresentativeShadowSummary } from '@/utils/representativeShadowSummary'

function representative(counts = {}) {
  const keys = ['agrees', 'disagrees', 'known_item', 'known_description', 'scope_changed', 'representation_changed',
    'sparse_profiles', 'unconverged_profiles', 'initialization_sensitive', 'no_positive_match', 'tied_destinations',
    'invalid_input', 'missing_query', 'duplicate', 'expired', 'capacity', 'invalidated_batches']
  return { version: 'inventory_representative_shadow_v2', status: 'available', routingAffected: false, pending: 2,
    counts: { ...Object.fromEntries(keys.map(key => [key, 0])), agrees: 4, disagrees: 1, known_item: 3, ...counts },
    latency: { under_1ms: 0, under_10ms: 5, at_least_10ms: 0 } }
}

function coverageRepresentative(counts = {}) {
  return { ...representative({ partial_agrees: 2, partial_disagrees: 1, incomplete_profiles: 4, ...counts }),
    version: 'inventory_representative_shadow_v3' }
}

const summary = (value = representative()) => ({
  version: 'library_evaluation_summary_v2', status: 'available', routingAffected: false, representative: value,
})
const UNAVAILABLE = { version: 'library_evaluation_summary_v2', status: 'unavailable', routingAffected: false }
const mountCard = (evaluation, slots) => mount(LibraryEvaluationSummary, { props: { evaluation }, slots })

describe('LibraryEvaluationSummary', () => {
  it('says what is compared, that it changes nothing, and keeps the detail closed', () => {
    const wrapper = mountCard(summary(), { default: 'Protected study details' })
    expect(wrapper.get('h2').text()).toBe('Library learning')
    expect(wrapper.text()).toContain('it never changes where a title goes')
    expect(wrapper.text()).toContain('5 decisions compared; 1 differed')
    const details = wrapper.get('details')
    expect(details.attributes('open')).toBeUndefined()
    expect(details.text()).toContain('3 other observations were excluded')
    expect(details.text()).toContain('Agreement is not accuracy')
    expect(details.text()).toContain('Protected study details')
    expect(wrapper.text()).not.toMatch(/Evidence:|Routing approval|live checks stopped/)
  })

  it('explains itself before anything was compared', () => {
    const wrapper = mountCard(summary(representative({ agrees: 0, disagrees: 0, known_item: 0 })))
    expect(wrapper.text()).toContain('No decisions have been compared yet')
    expect(wrapper.text()).not.toContain('decisions compared;')
    expect(wrapper.get('details').text()).toContain('Of 0 eligible unseen observations')
  })

  it.each([null, UNAVAILABLE])('explains missing results and still shows the evaluation status inside: %j', (evaluation) => {
    const wrapper = mountCard(evaluation, { default: 'Protected study details' })
    expect(wrapper.text()).toContain('Comparison results are unavailable right now')
    expect(wrapper.text()).not.toMatch(/decisions compared|eligible unseen|since service start/)
    expect(wrapper.find('button').exists()).toBe(false)
    expect(wrapper.get('details').text()).toContain('Protected study details')
  })

  it('is hidden from anyone who is not sent the results', () => {
    expect(mountCard(undefined).find('section').exists()).toBe(false)
  })

  it('accepts independent-start v4 diagnostics while preserving older coverage summaries', () => {
    const value = coverageRepresentative()
    const current = { ...value, version: 'inventory_representative_shadow_v4' }
    expect(normalizeRepresentativeShadowSummary(current)).toEqual(normalizeRepresentativeShadowSummary(value))
    const wrapper = mountCard(summary(current))
    expect(wrapper.get('[role="status"]').attributes('aria-atomic')).toBe('true')
    expect(wrapper.text()).toContain('8 decisions compared')
  })

  it('separates partial comparisons from missing coverage', () => {
    const value = coverageRepresentative()
    expect(normalizeRepresentativeShadowSummary(value)).toMatchObject({ compared: 8, differs: 2,
      partialCompared: 3, partialDiffers: 1, unseen: 12, notCompared: 4, excluded: 3 })
    const details = mountCard(summary(value)).get('details').text()
    expect(details).toContain('3 of these comparisons used profiles with some descriptions still missing; 1 differed')
    expect(details).toContain('at least 90%')
    expect(details).toContain('Missing descriptions can bias a profile')
    expect(details).toContain('Descriptions are still backfilling for one or more destinations')
  })

  it('does not show partial coverage prose when no partial comparisons have run', () => {
    const wrapper = mountCard(summary(coverageRepresentative({ partial_agrees: 0, partial_disagrees: 0 })))
    expect(wrapper.text()).not.toContain('Missing descriptions can bias a profile')
    expect(normalizeRepresentativeShadowSummary(representative()).partialCompared).toBe(0)
  })

  it('separates unseen coverage, nonzero causes and excluded attempts without claiming accuracy', () => {
    const value = representative({ unconverged_profiles: 2, sparse_profiles: 1, initialization_sensitive: 3,
      no_positive_match: 4, tied_destinations: 5, duplicate: 6, invalid_input: 2, invalidated_batches: 100 })
    const normalized = normalizeRepresentativeShadowSummary(value)
    expect(normalized).toMatchObject({ compared: 5, differs: 1, unseen: 20, notCompared: 15, excluded: 11 })
    expect(normalized.reasons.map(reason => reason.count)).toEqual([2, 1, 3, 4, 5])
    const wrapper = mountCard(summary(value)), details = wrapper.get('details').text()
    expect(details).toContain('Of 20 eligible unseen observations, 5 were compared and 15 could not be compared')
    expect(details).toContain('11 other observations were excluded')
    for (const reason of normalized.reasons) expect(details).toContain(reason.label)
    expect(wrapper.get('[role="status"]').text()).not.toMatch(/20|15|profiles picked/)
  })

  it('updates automatically, freezes while paused, and resumes at the latest result', async () => {
    const wrapper = mountCard(summary())
    const announcement = wrapper.get('[role="status"]').text()
    await wrapper.setProps({ evaluation: summary(representative({ agrees: 5 })) })
    expect(wrapper.text()).toContain('6 decisions compared')
    expect(wrapper.get('[role="status"]').text()).toBe(announcement)
    await wrapper.get('button').trigger('click')
    expect(wrapper.get('button').attributes('aria-pressed')).toBe('true')
    await wrapper.setProps({ evaluation: summary(representative({ agrees: 6, unconverged_profiles: 2 })) })
    expect(wrapper.text()).toContain('6 decisions compared')
    expect(wrapper.text()).not.toContain('Library profiles have not finished fitting')
    await wrapper.get('button').trigger('click')
    expect(wrapper.get('button').attributes('aria-pressed')).toBe('false')
    expect(wrapper.text()).toContain('7 decisions compared')
    expect(wrapper.get('details').text()).toContain('Library profiles have not finished fitting')
  })

  it('clears a paused result on failure or permission loss', async () => {
    const wrapper = mountCard(summary())
    await wrapper.get('button').trigger('click')
    await wrapper.setProps({ evaluation: null })
    expect(wrapper.text()).toContain('unavailable')
    expect(wrapper.text()).not.toContain('decisions compared')
    await wrapper.setProps({ evaluation: undefined })
    expect(wrapper.find('section').exists()).toBe(false)
  })

  it('labels saturated counts as lower bounds without counting invalidated batches as items', () => {
    const value = representative({ agrees: 1_000_000, invalidated_batches: 9 })
    expect(normalizeRepresentativeShadowSummary(value)).toMatchObject({ capped: true, skipped: 3 })
    expect(mountCard(summary(value)).text()).toContain('profile-comparison counter reached its limit')
  })

  it.each([
    value => { value.version = 'future' }, value => { value.status = 'unavailable' },
    value => { value.version = 'inventory_representative_shadow_v1' },
    value => { value.routingAffected = true }, value => { value.privateText = 'PRIVATE title' },
    value => { value.pending = 33 }, value => { value.counts.agrees = -1 },
    value => { value.counts.agrees = '1' }, value => { value.counts.agrees = 1_000_001 },
    value => { value.counts.privateText = 1 }, value => { value.counts = null },
    value => { value.latency = null }, value => { value.latency.under_1ms = NaN },
    value => { delete value.counts.initialization_sensitive }, value => { value.counts.no_positive_match = 0.5 },
  ])('shows malformed results as unavailable', (mutate) => {
    const value = representative(); mutate(value)
    expect(normalizeLibraryEvaluationSummary(summary(value))).toBeNull()
  })

  it.each([
    value => { delete value.counts.partial_agrees }, value => { delete value.counts.incomplete_profiles },
    value => { value.counts.partial_disagrees = -1 }, value => { value.counts.incomplete_profiles = 1_000_001 },
  ])('shows malformed coverage counts as unavailable', (mutate) => {
    const value = coverageRepresentative(); mutate(value)
    expect(normalizeLibraryEvaluationSummary(summary(value))).toBeNull()
  })

  it.each([null, {}, UNAVAILABLE, { ...summary(), version: 'library_evaluation_summary_v1' }, { ...summary(), routingAffected: true },
    { ...summary(), secret: 'hidden' }, { ...summary(), counts: {} }, { ...summary(), representative: undefined },
  ])('rejects an unknown or malformed summary: %j', (input) => {
    expect(normalizeLibraryEvaluationSummary(input)).toBeNull()
  })
})
