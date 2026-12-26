/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { reactive } from 'vue'
import History from '@/views/History.vue'

const { apiMock, librariesStoreMock, routeMock } = vi.hoisted(() => ({
  routeMock: { query: {} },
  apiMock: {
    getHistory: vi.fn(),
    getHistoryMethods: vi.fn(),
    getClassificationHistoryItem: vi.fn(),
    submitCorrection: vi.fn(),
    checkManualRouting: vi.fn(),
  },
  librariesStoreMock: {
    libraries: [
      { id: 1, name: 'TV Shows', media_type: 'tv' },
      { id: 2, name: '4K Movies', media_type: 'movie' },
    ],
    fetchLibraries: vi.fn(),
  },
}))

vi.mock('@/api', () => ({
  default: apiMock,
}))

vi.mock('@/stores/libraries', () => ({
  useLibrariesStore: () => librariesStoreMock,
}))
vi.mock('vue-router', async importOriginal => ({ ...await importOriginal(), useRoute: () => routeMock }))


const baseHistoryRows = [
  {
    id: 101,
    title: 'The Bear S03',
    year: 2024,
    media_type: 'tv',
    library_id: 1,
    library_name: 'TV Shows',
    method: 'policy_engine',
    status: 'routed',
    status_summary: { state_id: 'routed', final: true, retry_task_id: null, replacement_classification_id: null },
    confidence: 92,
    created_at: '2026-02-13T10:00:00.000Z',
    history_event_count: 3,
    history_events: [
      {
        id: 99,
        method: 'policy_recheck',
        status: 'reclassified',
        confidence: 72,
        library_name: null,
        reason: 'Policy re-check upgraded confidence',
        created_at: '2026-02-13T09:45:00.000Z',
        is_final: false,
      },
      {
        id: 101,
        method: 'policy_engine',
        status: 'routed',
        confidence: 92,
        library_name: 'TV Shows',
        reason: 'Final policy outcome',
        created_at: '2026-02-13T10:00:00.000Z',
        is_final: true,
      },
      {
        id: 102,
        method: 'source_library',
        status: 'completed',
        confidence: 100,
        library_name: 'TV Shows',
        reason: 'Already in library: TV Shows',
        created_at: '2026-02-13T11:00:00.000Z',
        is_final: false,
      },
    ],
    metadata: {
      classification_details: {
        candidate_diagnostics: {
          primary_viability: 'multi_source_support',
          profile_scoring: {
            schema_version: 1,
            available: true,
            media_type: 'tv',
            raw_score: 45,
            final_score: 95,
            rating: {
              input: '16',
              normalized: 'TV-MA',
              distribution_percent: 72,
              score_delta: 30,
              matched: true,
            },
            genres: {
              input_count: 2,
              matched: [
                { value: 'Comedy', distribution_percent: 30, score_delta: 9 },
              ],
              unmatched: ['Workplace'],
            },
            keywords: {
              input_count: 1,
              matched: [
                { value: 'office', distribution_percent: 18, score_delta: 5 },
              ],
              unmatched: [],
            },
            exclusions: {
              ratings: [],
              genres: [],
              keywords: [],
            },
          },
        },
        rag_loop_trace: {
          mode: 'apply',
          ran: true,
          trace_context: {
            schema_version: 1,
            trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
            root_span_id: '00f067aa0ba902b7',
            trace_flags: '00',
            traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00',
            correlation_id: '95f95cb5-fce5-4d84-9ac4-5f2838f307f4',
          },
          trigger: 'ai_low_confidence',
          strategy: 'hybrid',
          diagnostics: {
            pass1: { top_similarity: 0.62 },
            pass2: { top_similarity: 0.81 }
          },
          decision: {
            outcome: 'pass2',
            reason: 'policy_upgrade'
          },
          events: [
            { stage: 'gate', outcome: 'run', reason_code: 'ai_low_confidence' },
            { stage: 'retrieval_pass2', outcome: 'applied', reason_code: 'hybrid' }
          ]
        },
        decision_trace: {
          schema_version: 1,
          trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
          root_span_id: '00f067aa0ba902b7',
          trace_flags: '00',
          traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00',
          correlation_id: '95f95cb5-fce5-4d84-9ac4-5f2838f307f4',
          stages: [
            { name: 'classification', outcome: 'completed', reason_code: 'policy_engine', duration_ms: 1600 },
            { name: 'rag_loop', outcome: 'pass2', reason_code: 'policy_upgrade', duration_ms: 1400 },
          ],
          spans: [
            {
              name: 'retrieval_pass2',
              span_id: '1111111111111111',
              parent_span_id: '00f067aa0ba902b7',
              duration_ms: 405,
              outcome: 'applied',
              reason_code: 'hybrid',
            },
            {
              name: 'policy_recheck',
              span_id: '2222222222222222',
              parent_span_id: '00f067aa0ba902b7',
              duration_ms: 1200,
              outcome: 'accepted',
              reason_code: 'policy_upgrade',
            },
          ],
        },
        rag_evidence: {
          schema_version: 1,
          pass1: [
            {
              title: 'Original Neighbor',
              year: 2023,
              library_id: 1,
              library_name: 'TV Shows',
              similarity: 0.62
            }
          ],
          pass2: [
            {
              title: 'Improved Neighbor',
              year: 2024,
              library_id: 1,
              library_name: null,
              similarity: 0.81
            }
          ],
          library_counts: {
            pass1: [{ library_id: 1, library_name: 'TV Shows', count: 1, max_similarity: 0.62 }],
            pass2: [{ library_id: 1, library_name: null, count: 1, max_similarity: 0.81 }]
          }
        },
        outcome_link: {
          type: 'verified',
          source: 'discord_verification',
          actor: 'mod-user',
          final_library_name: 'TV Shows',
          recorded_at: '2026-02-13T10:15:00.000Z',
          updated_at: '2026-02-13T10:15:00.000Z'
        },
        outcome_path: {
          first_type: 'retried',
          latest_type: 'verified',
          first_source: 'manual_retry',
          latest_source: 'discord_verification',
          first_recorded_at: '2026-02-13T10:05:00.000Z',
          latest_updated_at: '2026-02-13T10:15:00.000Z',
          transition_count: 2
        }
      }
    },
  },
  {
    id: 202,
    title: 'Oppenheimer',
    year: 2023,
    media_type: 'movie',
    library_id: 2,
    library_name: '4K Movies',
    method: 'manual_classification',
    confidence: 71,
    created_at: '2026-02-13T09:30:00.000Z',
    metadata: {},
  },
  {
    id: 303,
    title: 'Office Romance',
    year: 2026,
    media_type: 'movie',
    library_id: 2,
    library_name: '4K Movies',
    method: 'manual_classification',
    status: 'completed',
    status_summary: { state_id: 'completed', final: true, retry_task_id: null, replacement_classification_id: null },
    confidence: 100,
    created_at: '2026-06-06T20:16:05.000Z',
    history_event_count: 2,
    history_events: [
      {
        id: 302,
        method: 'ai_rerun',
        status: 'awaiting_decision',
        confidence: 72,
        library_name: null,
        reason: 'Needs clarification: R rating conflicts with Family library suggestion',
        created_at: '2026-06-05T19:57:33.000Z',
        is_final: false,
      },
      {
        id: 303,
        method: 'manual_classification',
        status: 'resolved',
        confidence: 100,
        library_name: '4K Movies',
        reason: 'Resolved by admin: Movies',
        created_at: '2026-06-06T20:16:05.000Z',
        is_final: true,
      },
    ],
    metadata: {
      classification_details: {
        calculated_confidence: 72,
        scores: { preset: 0, profile: 0, pattern: 0, rag: 74, history: 0 },
        weights: { preset: 0.35, profile: 0.25, pattern: 0.15, rag: 0.15, history: 0.10 },
        rag_details: {
          combined_similarity: 0.74,
          text_similarity: 0.74,
          text_weight: 1,
          image_weight: 0,
        },
      },
    },
  },
]

const mountHistory = async () => {
  const wrapper = mount(History, {
    global: {
      stubs: {
        Card: { template: '<div><slot /></div>' },
        Badge: { template: '<span><slot /></span>' },
        Button: { emits: ['click'], template: '<button @click="$emit(\'click\')"><slot /></button>' },
        BatchReclassifyModal: { props: ['modelValue'], template: '<div v-if="modelValue" data-testid="reclassify" />' },
        LibraryProfilePanel: { template: '<div />' },
        SignalRow: { template: '<div />' },
        RouterLink: { props: ['to'], template: '<a :data-to="JSON.stringify(to)"><slot /></a>' },
      },
    },
  })

  await flushPromises()
  await flushPromises()
  return wrapper
}

describe('History enhancements behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    librariesStoreMock.fetchLibraries.mockResolvedValue()
    apiMock.getHistoryMethods.mockResolvedValue({ methods: [
      { value: 'policy_engine', label: 'Policy Engine' },
      { value: 'exact_match', label: 'Exact Match' },
      { value: 'existing_media', label: 'Existing Media' },
    ] })
    apiMock.getHistory.mockResolvedValue({
      data: baseHistoryRows,
      pagination: {
        page: 1,
        limit: 50,
        total: 3,
        totalPages: 1,
      },
    })
  })

  it('labels a saved manual selection as routing unconfirmed', async () => {
    apiMock.getHistory.mockResolvedValueOnce({ data: [{ ...baseHistoryRows[1], metadata: {
      classification_details: { routing: 'manual_routing_pending' },
    } }], pagination: { page: 1, limit: 50, total: 1, totalPages: 1 } })
    const wrapper = await mountHistory()
    await wrapper.find('tbody tr td:nth-child(2)').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Routing unconfirmed — check Radarr/Sonarr')
    wrapper.unmount()
  })

  it('offers the explicit check for an unconfirmed manual record without checking on open', async () => {
    apiMock.getHistory.mockResolvedValueOnce({ data: [{ ...baseHistoryRows[1], method: 'manual_classification', status: 'completed',
      metadata: { classification_details: { routing: 'manual_routing_pending', manual_routing_intent: { version: 1 } } },
    }], pagination: { page: 1, limit: 50, total: 1, totalPages: 1 } })
    apiMock.checkManualRouting.mockResolvedValueOnce({ data: { reason: 'verified_present', recorded: true,
      message: 'Found in the saved destination. This does not prove which request added it.' } })
    const wrapper = await mountHistory()
    await wrapper.find('tbody tr td:nth-child(2)').trigger('click'); await flushPromises()
    expect(apiMock.checkManualRouting).not.toHaveBeenCalled()
    const button = wrapper.findAll('button').find(item => item.text() === 'Check routing')
    expect(button).toBeDefined()
    await button.trigger('click'); await flushPromises()
    expect(apiMock.checkManualRouting).toHaveBeenCalledWith(baseHistoryRows[1].id)
    expect(wrapper.text()).toContain('does not prove which request added it')
    expect(wrapper.text()).toContain('Routing unconfirmed')
    wrapper.unmount()
  })

  it('offers exactly the methods the server names, and names rows the same way', async () => {
    apiMock.getHistory.mockResolvedValueOnce({ data: [
      { ...baseHistoryRows[1], method: 'exact_match' }, { ...baseHistoryRows[2], method: 'some_new_method' },
    ], pagination: { page: 1, limit: 50, total: 2, totalPages: 1 } })
    const wrapper = await mountHistory()

    const options = wrapper.findAll('select')[2].findAll('option')
    expect(options.map(option => [option.element.value, option.text()])).toEqual([
      ['', 'All methods'], ['policy_engine', 'Policy Engine'],
      ['exact_match', 'Exact Match'], ['existing_media', 'Existing Media'],
    ])
    expect(wrapper.get('tbody').text()).toContain('Exact Match')
    expect(wrapper.get('tbody').text()).toContain('Some New Method')
    wrapper.unmount()
  })

  it('still lists History when the method list cannot be read', async () => {
    apiMock.getHistoryMethods.mockRejectedValueOnce(new Error('Synthetic failure'))
    const wrapper = await mountHistory()

    expect(wrapper.findAll('select')[2].findAll('option')).toHaveLength(1)
    expect(wrapper.text()).toContain('The Bear S03')
    wrapper.unmount()
  })

  it.each([
    ['promises to remember a title it can identify', 603, true, 'Correction saved. Classifarr will remember this library for this title.'],
    ['makes no promise about a title it cannot identify', null, false, 'Correction saved.'],
  ])('%s', async (_name, tmdbId, eligible, message) => {
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})
    apiMock.getHistory.mockResolvedValueOnce({ data: [{ ...baseHistoryRows[1], tmdb_id: tmdbId }],
      pagination: { page: 1, limit: 50, total: 1, totalPages: 1 } })
    apiMock.submitCorrection.mockResolvedValueOnce({ data: { policy_learning: { exact_item_memory_eligible: eligible } } })
    const wrapper = await mountHistory()
    await wrapper.find('tbody tr td:nth-child(2)').trigger('click'); await flushPromises()
    await wrapper.findAll('button').find(node => node.text().includes('Correct Classification')).trigger('click')

    expect(wrapper.text().includes('Classifarr will remember this library for this title.')).toBe(tmdbId !== null)
    expect(wrapper.text()).not.toContain('similar items')
    await wrapper.findAll('select').at(-1).setValue('2')
    await wrapper.findAll('button').find(node => node.text().includes('Submit Correction')).trigger('click')
    await flushPromises()

    expect(alert).toHaveBeenCalledWith(message)
    alert.mockRestore()
    wrapper.unmount()
  })

  it.each([
    ['a message', { status: 409, data: { error: 'Short', code: 'move_in_progress', message: 'This title is being moved.', record_only: false } }, 'This title is being moved.'],
    ['only an error text', { status: 400, data: { error: 'Corrected library must be active' } }, 'Corrected library must be active'],
    ['no body', { status: 502 }, 'Request failed'],
    ['a page instead of an answer', { status: 502, data: '<html></html>' }, 'Request failed'],
    ['no answer at all', undefined, 'Request failed'],
  ])('says why a correction was refused: %s', async (_name, response, reason) => {
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    apiMock.submitCorrection.mockRejectedValueOnce(Object.assign(new Error('Request failed'), { response }))
    const wrapper = await mountHistory()
    await wrapper.find('tbody tr td:nth-child(2)').trigger('click'); await flushPromises()
    await wrapper.findAll('button').find(node => node.text().includes('Correct Classification')).trigger('click')
    await wrapper.findAll('select').at(-1).setValue('2')
    await wrapper.findAll('button').find(node => node.text().includes('Submit Correction')).trigger('click')
    await flushPromises()

    expect(alert.mock.calls).toEqual([['Failed to save correction: ' + reason]])
    // The choice stays, so that it can be sent again.
    expect(wrapper.findAll('select').at(-1).element.value).toBe('2')
    alert.mockRestore()
    log.mockRestore()
    wrapper.unmount()
  })

  it('opens with the title that another page asks for, and resets it like any other filter', async () => {
    routeMock.query = { search: 'Invented & title? 3' }
    const wrapper = await mountHistory()
    routeMock.query = {}
    expect(apiMock.getHistory.mock.calls).toEqual([[{ page: 1, limit: 50, search: 'Invented & title? 3' }]])
    expect(wrapper.find('input[placeholder="Search title..."]').element.value).toBe('Invented & title? 3')
    await wrapper.findAll('button').find(node => node.text() === 'Reset').trigger('click')
    await flushPromises()
    expect(apiMock.getHistory).toHaveBeenLastCalledWith({ page: 1, limit: 50 })
    wrapper.unmount()
  })

  it('says a title is already in a library instead of naming a threshold', async () => {
    apiMock.getHistory.mockResolvedValueOnce({ data: [{ ...baseHistoryRows[1], method: 'existing_media', metadata: {
      classification_details: { routing: 'already_in_library' },
    } }], pagination: { page: 1, limit: 50, total: 1, totalPages: 1 } })
    const wrapper = await mountHistory()
    await wrapper.find('tbody tr td:nth-child(2)').trigger('click'); await flushPromises()
    expect(wrapper.text()).toContain('Already in a Library')
    wrapper.unmount()
  })

  it('applies stacked filters in history request params', async () => {
    const wrapper = await mountHistory()

    await wrapper.find('input[placeholder="Search title..."]').setValue('Bear')
    await wrapper.find('select').setValue('tv')

    const allSelects = wrapper.findAll('select')
    await allSelects[1].setValue('1')
    await allSelects[2].setValue('policy_engine')
    const datesButton = wrapper.findAll('button').find((node) => node.text() === 'Dates')
    expect(datesButton).toBeDefined()
    await datesButton.trigger('click')
    await flushPromises()

    const dateInputs = wrapper.findAll('input[type="date"]')
    expect(dateInputs.length).toBe(2)
    await dateInputs[0].setValue('2026-02-10')
    await dateInputs[1].setValue('2026-02-12')

    const applyButton = wrapper.findAll('button').find((node) => node.text() === 'Apply')
    expect(applyButton).toBeDefined()
    await applyButton.trigger('click')
    await flushPromises()

    expect(apiMock.getHistory).toHaveBeenLastCalledWith({
      page: 1,
      limit: 50,
      search: 'Bear',
      media_type: 'tv',
      library_id: '1',
      method: 'policy_engine',
      date_from: '2026-02-10',
      date_to: '2026-02-12',
    })
  })

  it('switches selection action label between Reclassify and Batch Reclassify', async () => {
    const wrapper = await mountHistory()

    const rowCheckboxes = wrapper.findAll('tbody input[type="checkbox"]')
    expect(rowCheckboxes.length).toBe(3)

    await rowCheckboxes[0].setValue(true)
    await flushPromises()
    expect(wrapper.text()).toContain('Reclassify')
    expect(wrapper.text()).not.toContain('Batch Reclassify')

    await rowCheckboxes[1].setValue(true)
    await flushPromises()
    expect(wrapper.text()).toContain('Batch Reclassify')
  })

  // No provider, no health check and no store for them is there in this file, and moving a title needs none.
  it('opens Reclassify without asking for an AI provider', async () => {
    const wrapper = await mountHistory()
    await wrapper.findAll('tbody input[type="checkbox"]')[0].setValue(true)
    const button = wrapper.findAll('button').find(node => node.text().includes('Reclassify'))
    expect(button.text()).toBe('🔄 Reclassify')
    expect(button.attributes('disabled')).toBeUndefined()
    await button.trigger('click')
    expect(wrapper.find('[data-testid="reclassify"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it.each([
    ['library_paused', 'Automatic placement paused'],
    ['hard_limit_unreadable', 'A limit could not be checked'],
    ['placement_pause_unknown', 'Not sent: could not check whether automatic placement is paused'],
    ['low_confidence', 'Not sent: Classifarr was not sure enough'],
    ['below_automatic_threshold', 'Not sent: confidence below the threshold for automatic placement'],
    ['automatic_threshold_unknown', 'Not sent: could not read the threshold for automatic placement'],
  ])('says why a title was not sent: %s', async (routing, label) => {
    apiMock.getHistory.mockResolvedValueOnce({ data: [{ ...baseHistoryRows[1], metadata: { classification_details: { routing } } }],
      pagination: { page: 1, limit: 50, total: 1, totalPages: 1 } })
    const wrapper = await mountHistory()
    await wrapper.get('tbody tr td:nth-child(2)').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain(label)
    expect(wrapper.text()).not.toContain(routing)
    wrapper.unmount()
  })

  it('says that a placement was marked right', async () => {
    apiMock.getHistory.mockResolvedValueOnce({ data: [{ ...baseHistoryRows[1], metadata: { classification_details: {
      outcome_link: { type: 'verified', source: 'placement_review' } } } }], pagination: { page: 1, limit: 50, total: 1, totalPages: 1 } })
    const wrapper = await mountHistory()
    await wrapper.get('tbody tr td:nth-child(2)').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Marked right')
    expect(wrapper.text()).not.toContain('placement_review')
    wrapper.unmount()
  })

  it('shows second-pass trace and linked outcome in the detail modal', async () => {
    const wrapper = await mountHistory()

    const firstTitleCell = wrapper.find('tbody tr td:nth-child(2)')
    await firstTitleCell.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('Targeted Re-check Trace')
    expect(wrapper.text()).toContain('Final Outcome')
    expect(wrapper.text()).toContain('Decision Trace')
    expect(wrapper.text()).toContain('4bf92f3577...0e4736')
    expect(wrapper.text()).toContain('95f95cb5-f...f307f4')
    expect(wrapper.text()).toContain('00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00')
    expect(wrapper.text()).toContain('classification: completed')
    expect(wrapper.text()).toContain('Child spans')
    expect(wrapper.text()).toContain('retrieval_pass2')
    expect(wrapper.text()).toContain('405ms')
    expect(wrapper.text()).toContain('1.20s')
    expect(wrapper.text()).toContain('RAG Evidence Snapshot')
    expect(wrapper.text()).toContain('Improved Neighbor')
    expect(wrapper.text()).toContain('Library #1')
    expect(wrapper.text()).toContain('max 81%')
    expect(wrapper.text()).toContain('Linked Outcome')
    expect(wrapper.text()).toContain('Discord Verification')
    expect(wrapper.text()).toContain('Verified')
    expect(wrapper.text()).toContain('TV Shows')
    expect(wrapper.text()).toContain('Recorded:')
    expect(wrapper.text()).toContain('Transitions: 2')
    expect(wrapper.text()).toContain('First:')
    expect(wrapper.text()).toContain('Manual Retry')
    expect(wrapper.text()).toContain('Profile Scoring Detail')
    expect(wrapper.text()).toContain('TV-MA')
    expect(wrapper.text()).toContain('Comedy 30% (+9)')
    expect(wrapper.text()).toContain('office 18% (+5)')
  })

  it('labels a stale decision re-run outcome source', async () => {
    apiMock.getHistory.mockResolvedValueOnce({
      data: [{
        ...baseHistoryRows[1],
        metadata: { classification_details: { outcome_link: {
          type: 'retried', source: 'stale_decision_rerun', replacement_task_id: 77,
        } } },
      }],
      pagination: { page: 1, limit: 50, total: 1, totalPages: 1 },
    })
    const wrapper = await mountHistory()
    await wrapper.get('tbody tr td:nth-child(2)').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Stale Decision Re-run')
    expect(wrapper.text()).not.toContain('stale_decision_rerun')
    wrapper.unmount()
  })

  it('keeps the rendered node for each adjacent large timeline ID when the events reorder', async () => {
    const [first, second] = baseHistoryRows[0].history_events
    const row = reactive({
      ...baseHistoryRows[0],
      id: '9007199254740993',
      history_event_count: 2,
      history_events: [
        { ...first, id: '9007199254740992', reason: 'First exact timeline event' },
        { ...second, id: '9007199254740993', reason: 'Second exact timeline event' },
      ],
    })
    apiMock.getHistory.mockResolvedValueOnce({
      data: [row],
      pagination: { page: 1, limit: 50, total: 1, totalPages: 1 },
    })
    const wrapper = await mountHistory()
    await wrapper.get('tbody tr td:nth-child(2)').trigger('click')
    const eventNodes = () => wrapper.findAll('p').filter(node => node.text().endsWith('exact timeline event'))
    const originalNodes = eventNodes().map(node => node.element)
    expect(eventNodes().map(node => node.text())).toEqual(['First exact timeline event', 'Second exact timeline event'])

    row.history_events.reverse()
    await flushPromises()

    const reorderedNodes = eventNodes()
    expect(reorderedNodes.map(node => node.text())).toEqual(['Second exact timeline event', 'First exact timeline event'])
    expect(reorderedNodes[0].element).toBe(originalNodes[1])
    expect(reorderedNodes[1].element).toBe(originalNodes[0])
    wrapper.unmount()
  })

  it.each([
    ['replacement_classification_id', 'Replacement Row:'],
    ['replacement_task_id', 'Retry Task:'],
  ].flatMap(([field, label]) => [41, '9007199254740992', '9007199254740993', '9223372036854775807']
    .map(id => ({ field, label, id }))))(
    'shows the exact stored $field $id', async ({ field, label, id }) => {
      apiMock.getHistory.mockResolvedValueOnce({
        data: [{
          ...baseHistoryRows[1],
          metadata: { classification_details: { outcome_link: {
            type: 'reclassified', [field]: id,
          } } },
        }],
        pagination: { page: 1, limit: 50, total: 1, totalPages: 1 },
      })
      const wrapper = await mountHistory()
      await wrapper.get('tbody tr td:nth-child(2)').trigger('click')
      const labelNode = wrapper.findAll('span').find(node => node.text() === label)
      expect(labelNode?.element.nextElementSibling?.textContent).toBe(`#${id}`)
      wrapper.unmount()
    },
  )

  it('separates final manual outcome confidence from the original signal snapshot score', async () => {
    const wrapper = await mountHistory()

    const officeRow = wrapper.findAll('tbody tr').find(row => row.text().includes('Office Romance'))
    expect(officeRow).toBeDefined()
    await officeRow.find('td:nth-child(2)').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('Final Outcome')
    expect(wrapper.text()).toContain('4K Movies')
    expect(wrapper.text()).toContain('100%')
    expect(wrapper.text()).toContain('Original Signal Snapshot')
    expect(wrapper.text()).toContain('Snapshot Source:')
    expect(wrapper.text()).toContain('Ai Rerun')
    expect(wrapper.text()).toContain('Snapshot scores are diagnostic evidence from the earlier automated attempt')
    expect(wrapper.text()).toContain('Snapshot Score:')
    expect(wrapper.text()).toContain('72%')
    expect(wrapper.text()).toContain('Final Outcome:')
    expect(wrapper.text()).toContain('4K Movies (100%)')
  })

  it('shows attempts and sync observations under the final outcome', async () => {
    const wrapper = await mountHistory()

    const firstTitleCell = wrapper.find('tbody tr td:nth-child(2)')
    await firstTitleCell.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('Classification Lifecycle')
    expect(wrapper.text()).toContain('Policy Recheck')
    expect(wrapper.text()).toContain('Final outcome')
    expect(wrapper.text()).toContain('Source Library')
    expect(wrapper.text()).toContain('Already in library: TV Shows')
  })
})

describe('History record status', () => {
  const page = data => ({ data, pagination: { page: 1, limit: 50, total: data.length, totalPages: 1 } })
  const repairedRow = {
    ...baseHistoryRows[1],
    id: 404,
    title: 'Left Waiting',
    status: 'failed',
    pending_reason: 'This record was left waiting by an earlier version and never saved a result.',
    status_summary: { state_id: 'failed', final: false, retry_task_id: null, replacement_classification_id: null },
    retry_recovery: { eligible: true, reasonCode: 'legacy_pending_unresolved' },
    history_event_count: 2,
    history_events: [
      { id: 401, method: 'ai_analysis', status: 'completed', library_name: '4K Movies', reason: 'Earlier result',
        created_at: '2026-02-12T10:00:00.000Z', is_final: false },
      { id: 404, method: 'ai_analysis', status: 'failed', library_name: null, reason: 'Never saved',
        created_at: '2026-02-13T10:00:00.000Z', is_final: true },
    ],
  }

  beforeEach(() => {
    vi.clearAllMocks()
    librariesStoreMock.fetchLibraries.mockResolvedValue()
  })

  it('shows a plain status label in the list and never a raw status string', async () => {
    apiMock.getHistory.mockResolvedValue(page([
      baseHistoryRows[0],
      repairedRow,
      { ...baseHistoryRows[1], id: 505, status: 'reclassified',
        status_summary: { state_id: 'replaced', final: false, retry_task_id: null, replacement_classification_id: 506 } },
      { ...baseHistoryRows[1], id: 606, status: 'awaiting_decision' },
    ]))
    const wrapper = await mountHistory()
    expect(wrapper.findAll('thead th').map(th => th.text())).toContain('Status')
    const cells = wrapper.findAll('tbody tr').map(row => row.findAll('td')[5].text())
    expect(cells).toEqual(['Added to library', 'Did not finish', 'Replaced by newer record', 'Needs decision'])
    expect(wrapper.find('tbody').text()).not.toMatch(/awaiting_decision|reclassified|\bfailed\b/)
    wrapper.unmount()
  })

  it('uses the final heading only for a final record and labels the current lifecycle event', async () => {
    apiMock.getHistory.mockResolvedValue(page([repairedRow]))
    const wrapper = await mountHistory()
    await wrapper.get('tbody tr td:nth-child(2)').trigger('click')
    await flushPromises()
    const text = wrapper.text()
    expect(text).toContain('Classification Details')
    expect(text).not.toContain('Final Outcome')
    expect(text).not.toContain('Final outcome')
    expect(text).toContain('Current record')
    expect(text).toContain('Did not finish')
    expect(text).toContain('This record was left waiting by an earlier version and never saved a result.')
    expect(text).toContain('Earlier classification did not finish')
    wrapper.unmount()
  })

  it('links a re-run task to the Command Center processing panel', async () => {
    apiMock.getHistory.mockResolvedValue(page([{ ...repairedRow, status: 'reclassified', pending_reason: null,
      retry_recovery: null,
      status_summary: { state_id: 'rerun_requested', final: false, retry_task_id: '9007199254740993',
        replacement_classification_id: null } }]))
    const wrapper = await mountHistory()
    await wrapper.get('tbody tr td:nth-child(2)').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Re-run requested')
    expect(wrapper.text()).toContain('Task #9007199254740993')
    expect(JSON.parse(wrapper.get('a[data-to]').attributes('data-to'))).toEqual({ path: '/', hash: '#processing' })
    wrapper.unmount()
  })

  it('opens an earlier lifecycle record and a replacement record in the same dialog', async () => {
    apiMock.getHistory.mockResolvedValue(page([repairedRow]))
    const earlier = { ...baseHistoryRows[1], id: 401, title: 'Left Waiting', status: 'reclassified',
      pending_reason: 'Superseded by a newer decision for the same media item',
      status_summary: { state_id: 'replaced', final: false, retry_task_id: null, replacement_classification_id: 404 } }
    apiMock.getClassificationHistoryItem.mockResolvedValueOnce(earlier).mockResolvedValueOnce(repairedRow)
    const wrapper = await mountHistory()
    await wrapper.get('tbody tr td:nth-child(2)').trigger('click')
    await flushPromises()
    const open = wrapper.findAll('button').find(node => node.text() === 'Open')
    expect(open).toBeDefined()
    await open.trigger('click')
    await flushPromises()
    expect(apiMock.getClassificationHistoryItem).toHaveBeenCalledWith(401)
    expect(wrapper.text()).toContain('Replaced by newer record')
    expect(wrapper.text()).toContain('Superseded by a newer decision for the same media item')
    // The detail response has no lifecycle; the list row's lifecycle stays, with a way back.
    expect(wrapper.text()).toContain('Classification Lifecycle')
    expect(wrapper.find('button[aria-label="Open record #404"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Open record #401"]').exists()).toBe(false)
    const replacement = wrapper.findAll('button').find(node => node.text() === 'Open record #404')
    expect(replacement).toBeDefined()
    await replacement.trigger('click')
    await flushPromises()
    expect(apiMock.getClassificationHistoryItem).toHaveBeenLastCalledWith(404)
    expect(wrapper.text()).toContain('Did not finish')
    wrapper.unmount()
  })

  it('reports a record that could not be loaded without closing the dialog', async () => {
    apiMock.getHistory.mockResolvedValue(page([repairedRow]))
    apiMock.getClassificationHistoryItem.mockRejectedValueOnce(new Error('PRIVATE_SENTINEL'))
    const wrapper = await mountHistory()
    await wrapper.get('tbody tr td:nth-child(2)').trigger('click')
    await flushPromises()
    await wrapper.findAll('button').find(node => node.text() === 'Open').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('That record could not be loaded. Close this dialog and try again.')
    expect(wrapper.text()).toContain('Left Waiting')
    expect(wrapper.text()).not.toContain('PRIVATE_SENTINEL')
    wrapper.unmount()
  })
})
