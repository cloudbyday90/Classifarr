/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RouterLinkStub, flushPromises, mount } from '@vue/test-utils'
import { getUserProfile } from '@/api/userApi'
import NeedsAttentionPanel from '@/components/command-center/NeedsAttentionPanel.vue'
import { heldTitle } from './fixtures/heldPlacementQuestion'
import { NAMES, REASON_EXAMPLES, TITLE, WAITING, contentsRecord, waitingTitle } from './fixtures/placementQuestion'

vi.mock('@/api/userApi', () => ({ getUserProfile: vi.fn() }))

const SHELVES = NAMES.map((name, index) => ({ id: index + 1, name, media_type: 'movie' }))
const wrappers = []

function mountCards(items, change = {}) {
  const wrapper = mount(NeedsAttentionPanel, { attachTo: document.body, global: { stubs: { RouterLink: RouterLinkStub } }, props: {
    items, changeMode: {}, manualLibraryByItemId: {}, formatMediaType: value => value, isActionBusy: () => false,
    librariesForMediaType: () => SHELVES, safePercent: value => value, ...change } })
  wrappers.push(wrapper)
  return wrapper
}
const mountCard = (input, change, props) => mountCards([waitingTitle({ input, ...change })], props)
const buttonTexts = wrapper => wrapper.findAll('button').map(button => button.text())
const button = (wrapper, text) => wrapper.findAll('button').find(entry => entry.text() === text)
const comparison = wrapper => wrapper.find('.placement-comparison')

beforeEach(() => { getUserProfile.mockReset().mockResolvedValue({ role: 'user' }) })
afterEach(() => {
  while (wrappers.length) wrappers.pop().unmount()
  vi.useRealTimers()
})

describe('the question card says why it asks', () => {
  it.each(Object.keys(REASON_EXAMPLES))('%s', (reasonId) => {
    const item = waitingTitle({ input: REASON_EXAMPLES[reasonId] }), wrapper = mountCards([item])
    const { headline, detail, try_again_first: tryAgainFirst, reason } = item.policy_question_reason
    expect(reason).toBe(reasonId)
    expect(wrapper.find('.placement-reason-headline').text()).toBe(headline)
    expect(wrapper.find('.placement-reason').text()).toContain(detail ?? headline)
    // Only one reason is given: the older texts about the same thing are gone.
    for (const older of ['Policy confirmation required', 'Why this needs your review']) expect(wrapper.text()).not.toContain(older)
    expect(wrapper.find('.question-why').exists()).toBe(false)
    expect(buttonTexts(wrapper)).toEqual(tryAgainFirst
      ? ['Try again', 'Confirm Fixture Attic', 'Use Fixture Cellar instead', 'Another library…']
      : ['Confirm Fixture Attic', 'Use Fixture Cellar instead', 'Another library…', 'Try again'])
    expect(tryAgainFirst).toBe(['source_failed', 'destination_unavailable'].includes(reasonId))
  })

  it('shows for each library what speaks for and against it', () => {
    const text = comparison(mountCard({ contents: contentsRecord({ shares: [60, 40],
      supports: [[{ code: 'similar_titles_share', count: 3, of: 10 }], [{ code: 'declared_rule_match' }]],
      against: [[], [{ code: 'library_size', count: 12, of: 30 }]] }) }))
    const [attic, cellar] = text.findAll('.placement-comparison-library')
    expect(attic.text()).toContain('Fixture Attic')
    expect(attic.text()).toContain('60 of 100 by scoring from library contents')
    expect(attic.findAll('dt').map(entry => entry.text())).toEqual(['For'])
    expect(attic.find('dd').text()).toContain('3 of the 10 most similar titles you own are here.')
    expect(cellar.text()).toContain('40 of 100 by scoring from library contents')
    expect(cellar.findAll('dt').map(entry => entry.text())).toEqual(['For', 'Against'])
    expect(cellar.text()).toContain('Your rule for this library matches.')
    expect(cellar.text()).toContain('Only 12 titles so far; Classifarr needs 30 to judge by.')
    expect(text.text()).toContain('What separates them:')
  })

  it.each([
    ['hard_limit', 'Not compared: a limit of this library rules the title out.'],
    ['hard_limit_unknown', 'Not compared: a limit could not be checked.'],
    ['avoid_rule', 'Not compared: a rule of yours avoids it.'],
    ['rules_not_valid', 'Not compared: its rules could not be read.'],
    ['not_evaluated', 'Not compared: its rules could not be checked.'],
  ])('says why a library was not compared: %s', (reason, text) => {
    const wrapper = mountCard({ contents: contentsRecord({ shares: [96], excluded: [{ libraryId: 2, reason }] }) })
    const [, cellar] = comparison(wrapper).findAll('.placement-comparison-library')
    expect(cellar.text()).toContain(text)
    expect(cellar.text()).not.toContain('of 100')
  })

  it('says so for a library that nothing is known about', () => {
    const wrapper = mountCard({ contents: contentsRecord({ shares: [96] }) })
    expect(comparison(wrapper).findAll('.placement-comparison-library')[1].text()).toBe('Fixture Cellar Nothing found for or against it.')
  })

  it('shows that the two scorings disagree', () => {
    const item = waitingTitle({ input: { contents: contentsRecord({ shares: [52, 41] }) }, leading: 2 })
    expect(item.policy_question_reason.disagreement).toContain('The two scorings disagree.')
    expect(mountCards([item]).find('.placement-reason').text()).toContain(item.policy_question_reason.disagreement)
  })

  it('says whether the comparison is still on its way', () => {
    expect(comparison(mountCard(WAITING)).text()).toBe('Comparing with your libraries…')
    expect(comparison(mountCard(null)).text()).toBe('Not compared with your libraries.')
  })

  it.each([1, 2, 4])('works with %i libraries to choose from', (count) => {
    const wrapper = mountCard(REASON_EXAMPLES.close_candidates, { names: NAMES.slice(0, count) })
    expect(buttonTexts(wrapper)).toEqual(['Confirm Fixture Attic', ...NAMES.slice(1, count).map(name => `Use ${name} instead`), 'Another library…', 'Try again'])
  })

  it('tells libraries with the same name apart, and shows markup in names as text', () => {
    const wrapper = mountCard(REASON_EXAMPLES.close_candidates, { title: '<b>Bold</b>', names: ['Fixture <i>Den</i>', 'Fixture Attic', 'Fixture Attic'] },
      { librariesForMediaType: () => [] })
    expect(buttonTexts(wrapper)).toEqual(['Confirm Fixture <i>Den</i>', 'Use Fixture Attic (#2) instead', 'Use Fixture Attic (#3) instead', 'Another library…', 'Try again'])
    expect(wrapper.find('.placement-reason-headline').text()).toBe('Two libraries fit <b>Bold</b> about equally.')
    expect(wrapper.find('b, i').exists()).toBe(false)
  })

  it('calls a library the same everywhere on the card when one that is not suggested has its name', () => {
    const wrapper = mountCards([waitingTitle({ input: REASON_EXAMPLES.close_candidates })], { changeMode: { 41: true },
      librariesForMediaType: () => [...SHELVES, { id: 8, name: 'Fixture Attic', media_type: 'movie' }] })
    expect(button(wrapper, 'Confirm Fixture Attic (#1)')).toBeDefined()
    expect(comparison(wrapper).find('.placement-comparison-name').text()).toBe('Fixture Attic (#1)')
    expect(wrapper.findAll('option').map(option => option.text())).toEqual(['Choose library...', 'Fixture Attic (#1)', 'Fixture Cellar', 'Fixture Den',
      'Fixture Eaves', 'Fixture Attic (#8)'])
  })

  it.each([
    ['2026-03-10T11:00:00Z', 'Waiting since today'],
    ['2026-03-09T12:00:00Z', 'Waiting 1 day'],
    ['2026-02-28T11:59:00Z', 'Waiting 10 days'],
  ])('says how long it has been waiting since %s', (waitingSince, text) => {
    vi.useFakeTimers({ now: new Date('2026-03-10T12:00:00Z'), toFake: ['Date'] })
    expect(mountCard(null, { waitingSince }).find('.action-item-meta').text()).toContain(text)
  })
})

describe('a rule for two libraries that hold the same', () => {
  const RULE = 'Set a rule for these two libraries'
  const link = wrapper => wrapper.findAllComponents(RouterLinkStub).find(entry => entry.text() === RULE)
  const alike = id => waitingTitle({ id, input: REASON_EXAMPLES.not_separable })
  const mountFor = async (role, items) => {
    getUserProfile.mockResolvedValue({ role })
    const wrapper = mountCards(items)
    await flushPromises()
    return wrapper
  }

  it('is offered to an administrator, below the answers', async () => {
    const wrapper = await mountFor('admin', [alike('41')])
    expect(link(wrapper).props('to')).toEqual({ path: '/settings', query: { tab: 'libraries' } })
    const isAfter = wrapper.find('.pending-question-actions').element.compareDocumentPosition(link(wrapper).element)
    expect(isAfter & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(wrapper.find('.action-item').element.lastElementChild).toBe(comparison(wrapper).element)
  })

  it('is not offered to anybody else, who could not open the rules', async () => {
    const wrapper = await mountFor('user', [alike('41')])
    expect(getUserProfile).toHaveBeenCalledTimes(1)
    expect(link(wrapper)).toBeUndefined()
  })

  it.each(Object.keys(REASON_EXAMPLES).filter(id => id !== 'not_separable'))('is not offered for another reason: %s', async (reasonId) => {
    const wrapper = await mountFor('admin', [waitingTitle({ input: REASON_EXAMPLES[reasonId] })])
    expect(link(wrapper)).toBeUndefined()
    expect(getUserProfile).not.toHaveBeenCalled()
  })

  it('asks who is signed in once, however often the waiting titles are read again', async () => {
    const wrapper = await mountFor('admin', [alike('41'), alike('42')])
    await wrapper.setProps({ items: [alike('41'), alike('42')] })
    await flushPromises()
    expect(wrapper.findAllComponents(RouterLinkStub).filter(entry => entry.text() === RULE)).toHaveLength(2)
    expect(getUserProfile).toHaveBeenCalledTimes(1)
  })
})

describe('a title that was held after its library was chosen', () => {
  const summary = wrapper => wrapper.find('.pending-question-review-summary').text()

  it('names that library, says why it asks once, and is confirmed with one press', async () => {
    const item = heldTitle(), wrapper = mountCards([item])
    expect(wrapper.find('.placement-reason-headline').text()).toBe('Automatic placement into Invented Shelf 3 is paused, so Classifarr is asking.')
    expect(summary(wrapper)).toContain('Classifarr was going to place this in Invented Shelf 3.')
    expect(summary(wrapper)).not.toContain('Automatic placement into this library is paused.')
    expect(wrapper.text()).not.toMatch(/No destination is recommended|undefined|Evidence score|Why Classifarr recommends this/)
    await button(wrapper, 'Confirm Invented Shelf 3').trigger('click')
    expect(wrapper.emitted('resolve-option')).toEqual([[{ item, answerSelection: { actionId: 'confirm_destination', destinationLibraryId: 3 } }]])
  })

  it.each([
    ['library_paused', 'Automatic placement into this library is paused.'],
    ['confirmation_required', 'You asked Classifarr to check with you before every placement.'],
    ['placement_pause_unknown', 'Classifarr could not check whether automatic placement into this library is paused.'],
    ['automatic_threshold_unknown', 'Classifarr could not read the threshold for automatic placement.'],
    ['below_automatic_threshold', 'The confidence for this title is below the threshold for automatic placement.'],
  ])('says what held it on a card without a reason: %s', (holdReason, sentence) => {
    expect(summary(mountCards([heldTitle({ holdReason, withReason: false })])))
      .toContain(`Classifarr was going to place this in Invented Shelf 3. ${sentence}`)
  })

  it('does not give it the score of another library', () => {
    const wrapper = mountCards([heldTitle({ libraryId: 2, scored: true })])
    expect(button(wrapper, 'Confirm Invented Shelf 2')).toBeDefined()
    expect(wrapper.find('.recommendation-score').text()).toMatch(/^Policy candidate Invented Shelf 1 — .*80\/100/)
  })

  it('suggests no library after a limit that could not be read', () => {
    const wrapper = mountCards([heldTitle({ holdReason: 'hard_limit_unreadable', scored: true })])
    expect(buttonTexts(wrapper).some(text => text.startsWith('Confirm '))).toBe(false)
    expect(button(wrapper, 'Use Invented Shelf 1')).toBeDefined()
  })
})

describe('a reason that gets more precise while the card is open', () => {
  const update = async (wrapper, input, change) => wrapper.setProps({ items: [waitingTitle({ input, ...change })] })

  it('changes the text in place and keeps the focus, the order and the state of the buttons', async () => {
    const wrapper = mountCard(WAITING), before = wrapper.findAll('button').map(({ element }) => element)
    const live = wrapper.find('.placement-reason').element
    before[1].focus()
    await update(wrapper, REASON_EXAMPLES.not_separable)
    expect(wrapper.find('.placement-reason-headline').text()).toBe('Fixture Attic and Fixture Cellar hold the same kind of titles.')
    expect(comparison(wrapper).text()).toContain('96 of 100')
    expect(wrapper.find('.placement-reason').element).toBe(live)
    expect(live.getAttribute('aria-live')).toBe('polite')
    const after = wrapper.findAll('button').map(({ element }) => element)
    expect(after).toHaveLength(before.length)
    after.forEach((element, index) => { expect(element).toBe(before[index]) })
    expect(after.some(({ disabled }) => disabled)).toBe(false)
    expect(document.activeElement).toBe(before[1])
  })

  it.each([['source_failed', 'close_candidates', 0], ['close_candidates', 'source_failed', 3]])(
    'leaves "Try again" where it was: %s, then %s', async (first, second, place) => {
      const wrapper = mountCard(REASON_EXAMPLES[first])
      expect(buttonTexts(wrapper).indexOf('Try again')).toBe(place)
      await update(wrapper, REASON_EXAMPLES[second])
      expect(buttonTexts(wrapper).indexOf('Try again')).toBe(place)
      expect(buttonTexts(wrapper)).toHaveLength(4)
    })

  it('keeps the library that the operator has chosen', async () => {
    const wrapper = mountCards([waitingTitle({ input: WAITING })], { changeMode: { 41: true }, manualLibraryByItemId: { 41: 3 } })
    const select = wrapper.find('select')
    expect(select.attributes('aria-label')).toBe(`Another library for ${TITLE}`)
    select.element.focus()
    await update(wrapper, REASON_EXAMPLES.close_candidates)
    expect(wrapper.find('select').element).toBe(select.element)
    expect(select.element.value).toBe('3')
    expect(document.activeElement).toBe(select.element)
    // The comparison grows below everything that can be pressed.
    expect(wrapper.find('.action-item').element.lastElementChild).toBe(comparison(wrapper).element)
  })

  it('does not switch the library buttons off while a score is missing', () => {
    expect(mountCard(WAITING).findAll('button').some(({ element }) => element.disabled)).toBe(false)
  })
})

describe('a card without a reason', () => {
  it('is drawn as before', () => {
    const item = waitingTitle({ reason: null, waitingSince: '2020-01-01T00:00:00Z' })
    const older = { ...item }
    delete older.policy_question_reason
    delete older.waiting_since
    const wrapper = mountCards([item])
    expect(wrapper.html()).toBe(mountCards([older]).html())
    expect(wrapper.find('.action-item-reason').text()).toBe('Policy confirmation required')
    expect(wrapper.find('.question-why').text()).toBe('An older text about the decision.')
    expect(wrapper.text()).toContain('Why this needs your review')
    expect(wrapper.text()).not.toContain('Waiting')
    expect(buttonTexts(wrapper)).toEqual(['Confirm Fixture Attic', 'Use Fixture Cellar instead', 'Choose a different destination', 'Retry Classification'])
  })

  it('is also used for a reason in a form that this version does not know', () => {
    const wrapper = mountCards([waitingTitle({ reason: { version: 'placement_question_reason.v9', headline: 'New' } })])
    expect(wrapper.find('.placement-reason').exists()).toBe(false)
    expect(button(wrapper, 'Retry Classification')).toBeDefined()
  })
})

it('switches off the choice of another library while it is being saved', async () => {
  const wrapper = mountCards([waitingTitle({ input: null })], { changeMode: { 41: true }, manualLibraryByItemId: { 41: 3 } })
  expect(button(wrapper, 'Resolve').element.disabled).toBe(false)
  await wrapper.setProps({ isActionBusy: key => key === 'resolve-41' })
  expect(button(wrapper, 'Resolve').element.disabled).toBe(true)
  expect(button(wrapper, 'Resolve without routing').element.disabled).toBe(true)
})
