/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const requests = vi.hoisted(() => ({ changePolicyAutomaticThreshold: vi.fn(), updatePolicy: vi.fn() }))
vi.mock('@/api/policiesApi', () => requests)

import PolicyAutomaticThresholdSetting from '@/components/policies/PolicyAutomaticThresholdSetting.vue'

const OLDER = { policy: 80, settings: 75, automatic: 80, confirmation: 60, revision: null }
const NATIVE = { ...OLDER, revision: 4 }
const refusal = (status, code) => ({ response: { status, data: { code } } })

let wrapper
/** `now` is what the server gives after the next reload. */
function open(threshold, { now = threshold, mayChange = true } = {}) {
  const reload = vi.fn(async () => { await wrapper.setProps({ threshold: now }) })
  wrapper = mount(PolicyAutomaticThresholdSetting, { attachTo: document.body,
    props: { policyId: 3, libraryName: 'Invented Shelf', threshold, mayChange, reload } })
  const button = name => wrapper.findAll('button').find(entry => entry.text() === name)
  const enter = async (value) => {
    await button('Change').trigger('click')
    await wrapper.get('input').setValue(String(value))
  }
  const save = async () => { await wrapper.get('form').trigger('submit'); await flushPromises() }
  return { button, enter, reload, save }
}

beforeEach(() => {
  for (const request of Object.values(requests)) request.mockReset().mockResolvedValue({ data: {} })
})
afterEach(() => wrapper.unmount())

describe('what everybody sees', () => {
  it.each([
    ['only its own value when that counts', OLDER, ['Places without asking from: 80%'], ['Settings']],
    ['the value of Settings when that is higher', { ...OLDER, settings: 85, automatic: 85 }, ['from: 80%', 'Settings asks for 85%, so 85% counts.'], []],
    ['a value below the offered ones as it is saved', { ...OLDER, policy: 60, settings: 65, automatic: 70 }, ['from: 60%', 'always asks about a title that scores below 70'], ['Settings']],
    ['that the policy has none', { ...OLDER, policy: null, automatic: null }, ['from: not set', 'asks about every title'], []],
    ['that Settings has none', { ...OLDER, settings: null, automatic: null }, ['from: 80%', 'The threshold in Settings is missing.'], []],
    ['that it could not be read', null, ['from: not known', 'could not read this value'], []],
  ])('is %s', (_name, threshold, shown, notShown) => {
    const { button } = open(threshold, { mayChange: false })
    for (const text of shown) expect(wrapper.text()).toContain(text)
    for (const text of notShown) expect(wrapper.text()).not.toContain(text)
    expect(button('Change')).toBeUndefined()
  })

  it('has no control for an unknown value, because a change could not say what it replaces', () => {
    expect(open(null).button('Change')).toBeUndefined()
  })
})

describe('changing it', () => {
  it('saves an older policy with the policy itself and shows what the server has afterwards', async () => {
    const { button, enter, save } = open(OLDER, { now: { ...OLDER, policy: 90, automatic: 90 } })
    await enter(90)
    await save()
    expect(requests.updatePolicy.mock.calls).toEqual([[3, { auto_classify_threshold: 90 }]])
    expect(requests.changePolicyAutomaticThreshold).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('from: 90%')
    expect(wrapper.get('[role="status"]').text()).toBe('Saved.')
    expect(document.activeElement).toBe(button('Change').element)
  })

  it('saves a policy with a stored purpose as a change of the revision that is shown', async () => {
    const { enter, save } = open(NATIVE, { now: { ...NATIVE, policy: 90, revision: 5 } })
    await enter(90)
    await save()
    await enter(85)
    await save()
    expect(requests.changePolicyAutomaticThreshold.mock.calls.map(([id, revision, value]) => [id, revision, value])).toEqual([[3, 4, 90], [3, 5, 85]])
    expect(requests.updatePolicy).not.toHaveBeenCalled()
  })

  it.each([['', 'Choose a whole number'], ['65', 'Choose a whole number'], ['96', 'Choose a whole number'], ['82.5', 'Choose a whole number'], ['70', 'Choose 75 or higher.']])(
    'does not send %j', async (value, reason) => {
      const { button, enter, save } = open({ ...NATIVE, confirmation: 75 })
      await enter(value)
      expect(wrapper.text()).toContain(reason)
      expect(button('Save').attributes('disabled')).toBeDefined()
      await save()
      expect(requests.changePolicyAutomaticThreshold).not.toHaveBeenCalled()
    })

  it('shows an unusual saved value in the field and keeps it when nothing is changed', async () => {
    const { button, save } = open({ ...NATIVE, policy: 62 })
    await button('Change').trigger('click')
    expect(wrapper.get('input').element.value).toBe('62')
    expect(wrapper.text()).toContain('The saved value is 62.')
    expect(button('Save').attributes('disabled')).toBeDefined()
    await save()
    await button('Cancel').trigger('click')
    expect(requests.changePolicyAutomaticThreshold).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('from: 62%')
  })

  it.each([
    [NATIVE, refusal(409, 'POLICY_NATIVE_INTENT_CHANGE_STALE_REVISION')],
    [OLDER, refusal(409, 'POLICY_NATIVE_INTENT_LEGACY_WRITE_BLOCKED')],
    [OLDER, refusal(404)],
  ])('shows the value that somebody else saved, and says that the own one was not', async (threshold, conflict) => {
    for (const request of Object.values(requests)) request.mockRejectedValue(conflict)
    const { enter, reload, save } = open(threshold, { now: { ...threshold, policy: 95, automatic: 95, revision: 7 } })
    await enter(90)
    await save()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('from: 95%')
    expect(wrapper.get('[role="alert"]').text()).toContain('changed in the meantime, so your change was not saved')
    expect(wrapper.text()).not.toContain('Saved.')
  })

  it('sends the same change with the same key after a lost answer, and another change with another key', async () => {
    requests.changePolicyAutomaticThreshold.mockRejectedValue(new Error('invented outage'))
    const { enter, reload, save } = open(NATIVE)
    await enter(90)
    await save()
    expect(wrapper.get('[role="alert"]').text()).toContain('Try again: it is not saved twice.')
    expect(wrapper.get('input').element.value).toBe('90')
    await save()
    await wrapper.get('input').setValue('85')
    await save()
    const [first, second, third] = requests.changePolicyAutomaticThreshold.mock.calls.map(call => call[3].idempotencyKey)
    expect(second).toBe(first)
    expect(third).not.toBe(first)
    expect(reload).not.toHaveBeenCalled()
  })

  it.each([
    [refusal(409, 'POLICY_NATIVE_INTENT_CHANGE_IDEMPOTENCY_KEY_IN_PROGRESS'), 'Try again'],
    [refusal(403), 'Only an administrator'], [refusal(400), 'did not accept this value'],
  ])('keeps the entered value when the server refuses it otherwise', async (error, text) => {
    requests.changePolicyAutomaticThreshold.mockRejectedValue(error)
    const { enter, reload, save } = open(NATIVE)
    await enter(90)
    await save()
    expect(wrapper.get('[role="alert"]').text()).toContain(text)
    expect(wrapper.get('input').element.value).toBe('90')
    expect(reload).not.toHaveBeenCalled()
  })
})
