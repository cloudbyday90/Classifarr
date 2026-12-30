/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import EvaluationModelCheck from '@/components/command-center/EvaluationModelCheck.vue'
import { evaluationModelCheckText, readEvaluationModelCheck } from '@/utils/evaluationModelCheck'
const { check } = vi.hoisted(() => ({ check: vi.fn() }))
vi.mock('@/api/evaluationHistoryApi', () => ({ checkEvaluationModel: check }))
const checkedAt = '2026-10-14T12:00:00Z'
const pressed = async () => {
  const wrapper = mount(EvaluationModelCheck)
  await wrapper.get('button').trigger('click'); await flushPromises(); return wrapper
}
beforeEach(() => { vi.resetAllMocks() })

it('checks only when asked, once at a time, and stops when the page is left', async () => {
  let finish; check.mockReturnValue(new Promise(resolve => { finish = resolve }))
  const wrapper = mount(EvaluationModelCheck)
  expect(check).not.toHaveBeenCalled()
  expect(wrapper.text()).toContain('does not start AI work or change settings')
  await wrapper.get('button').trigger('click'); await wrapper.get('button').trigger('click')
  expect(check).toHaveBeenCalledTimes(1)
  expect(wrapper.get('button').attributes('aria-disabled')).toBe('true')
  expect(wrapper.get('button').text()).toBe('Checking the AI model…')
  const [signal] = check.mock.calls[0]
  expect(signal.aborted).toBe(false)
  wrapper.unmount()
  expect(signal.aborted).toBe(true)
  finish({ data: { status: 'ready', checkedAt } }); await flushPromises()
})

it.each(Object.keys(evaluationModelCheckText))('explains the result %s in plain words', async status => {
  check.mockResolvedValue({ data: { status, checkedAt, recovery: 'PRIVATE' } })
  const wrapper = await pressed()
  expect(wrapper.get('[role="status"]').text()).toContain(evaluationModelCheckText[status])
  expect(wrapper.get('time').attributes('datetime')).toBe(checkedAt)
  expect(wrapper.text()).not.toContain('PRIVATE')
  expect(wrapper.get('button').text()).toBe('Check AI model')
})

it('says so when the check does not finish or was repeated too often, and can be tried again', async () => {
  check.mockRejectedValueOnce(Object.assign(new Error('PRIVATE'), { response: { status: 503 } }))
  const wrapper = await pressed()
  expect(wrapper.get('[role="status"]').text()).toBe('The check did not finish. Try again.')
  check.mockRejectedValueOnce({ response: { status: 429 } })
  await wrapper.get('button').trigger('click'); await flushPromises()
  expect(wrapper.get('[role="status"]').text()).toContain('Wait a minute')
  check.mockResolvedValueOnce({ data: { status: 'ready', checkedAt } })
  await wrapper.get('button').trigger('click'); await flushPromises()
  expect(wrapper.get('[role="status"]').text()).toContain('suitable for background evaluation')
  expect(wrapper.text()).not.toContain('PRIVATE')
})

it('accepts only known results with a readable time', async () => {
  expect(readEvaluationModelCheck({ status: 'ready', checkedAt, endpoint: 'PRIVATE' })).toEqual({ status: 'ready', checkedAt })
  for (const value of [null, {}, { status: 'PRIVATE', checkedAt }, { status: 'toString', checkedAt }, { status: 'ready' }, { status: 'ready', checkedAt: 'bad' }]) {
    expect(readEvaluationModelCheck(value)).toBeNull()
  }
  check.mockResolvedValue({ data: { status: 'PRIVATE', checkedAt } })
  const wrapper = await pressed()
  expect(wrapper.get('[role="status"]').text()).toBe('The check did not finish. Try again.')
})
