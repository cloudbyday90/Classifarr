/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import api from '@/api'
import LibraryPairRules from '@/components/settings/LibraryPairRules.vue'
import { resolveSettingsTabComponent } from '@/views/settings/settingsTabRegistry.js'
import { failure } from '../../fixtures/automaticPlacements'
import { libraryPair, pairRule } from '../../fixtures/contentsPlacement'

vi.mock('@/api', () => ({ default: { getTieRules: vi.fn(), setTieRule: vi.fn(), removeTieRule: vi.fn() } }))

let wrapper
async function open(...pairs) {
  if (pairs.length) api.getTieRules.mockResolvedValue({ pairs })
  wrapper = mount(LibraryPairRules, { attachTo: document.body, global: { stubs: { RouterLink: RouterLinkStub } } })
  await flushPromises()
}
const options = () => wrapper.findAll('label').map(label => label.text())
const checked = () => wrapper.findAll('label').find(label => label.get('input').element.checked).text()
const choose = text => wrapper.findAll('label').find(label => label.text() === text).get('input').setValue()
const press = async (element) => { element.click(); await flushPromises() }
const button = () => wrapper.get('li button')

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  api.removeTieRule.mockResolvedValue({})
})
afterEach(() => { wrapper?.unmount() })

it('is a section of the settings', () => {
  const page = mount(resolveSettingsTabComponent('libraries'), { global: { stubs: { LibraryPairRules: { template: '<p>pair rules</p>' } } } })
  expect(page.text()).toBe('pair rules')
})

it('offers the five choices for two libraries, saves one once, and says that the switch has to be on', async () => {
  await open(libraryPair())
  expect(options()).toEqual(['Keep asking me', 'Always Fixture Attic', 'Always Fixture Barn', '4K requests to Fixture Attic, standard requests to Fixture Barn',
    '4K requests to Fixture Barn, standard requests to Fixture Attic'])
  expect(checked()).toBe('Keep asking me')
  expect(wrapper.get('li [role="status"]').text()).toBe('No rule now: Classifarr asks you.')
  expect(wrapper.text()).toContain('A rule is used only while placement from contents is on for the library that receives the title.')
  expect(wrapper.getComponent(RouterLinkStub).props('to')).toBe('/libraries')
  expect(button().element.disabled).toBe(true)

  api.setTieRule.mockResolvedValue({ data: { ...pairRule('by_request_quality', 2), libraryIds: [1, 2] } })
  await choose('4K requests to Fixture Barn, standard requests to Fixture Attic')
  button().element.click()
  button().element.click()
  await flushPromises()
  expect(api.setTieRule.mock.calls).toEqual([[{ libraryIds: [1, 2], rule: 'by_request_quality', chosenLibraryId: 2 }]])
  expect(wrapper.get('li [role="status"]').text()).toBe('Rule now: 4K requests to Fixture Barn, standard requests to Fixture Attic.')
  expect(document.activeElement).toBe(wrapper.get('li [role="status"]').element)
  expect(button().element.disabled).toBe(true)
})

it('removes the rule when the operator wants to be asked again', async () => {
  await open(libraryPair({ rule: pairRule('always', 1) }))
  expect(checked()).toBe('Always Fixture Attic')
  await choose('Keep asking me')
  await press(button().element)
  expect(api.removeTieRule.mock.calls).toEqual([[pairRule('always', 1).id]])
  expect(wrapper.get('li [role="status"]').text()).toBe('No rule now: Classifarr asks you.')
})

it('says that it keeps asking, and why, while the test can not vouch for the pair', async () => {
  const WHY = 'A rule only chooses between these two libraries. First the test has to show that Classifarr reliably recognizes the titles that belong in one of them'
  await open(libraryPair({ pairLevel: null }), libraryPair({ libraryIds: [3, 4], names: ['Fixture Cellar', 'Fixture Den'], pairLevel: null, rule: pairRule('always', 4) }))
  const [first, second] = wrapper.findAll('li')
  expect(first.text()).toContain(`Classifarr will keep asking for now, whatever you choose. ${WHY}`)
  expect(second.text()).toContain(`Classifarr will keep asking for now, also with this rule. ${WHY}`)
  expect(first.get('fieldset').attributes('aria-describedby')).toBe(first.get('.text-amber-200').attributes('id'))
})

it('shows a rule that is no longer needed as such, and removes it', async () => {
  await open(libraryPair({ notSeparable: false, pairLevel: null, rule: pairRule('always', 1) }))
  expect(wrapper.text()).toContain('No longer needed: the last test can tell these two libraries apart, so this rule is not used.')
  expect(wrapper.find('input').exists()).toBe(false)
  expect(button().text()).toBe('Remove rule')
  // An automatic repetition of the request can find the rule gone.
  api.removeTieRule.mockRejectedValue(failure(404))
  await press(button().element)
  expect(wrapper.find('li').exists()).toBe(false)
  expect(wrapper.text()).toContain('There is nothing to decide here now.')
  expect(document.activeElement).toBe(wrapper.get('h2').element)
})

it('says when it is not known whether a rule is needed', async () => {
  await open(libraryPair({ notSeparable: null, pairLevel: null, rule: pairRule('by_request_quality', 1) }))
  expect(wrapper.text()).toContain('This rule is not used now, because there is no current test of these two libraries.')
  expect(checked()).toBe('4K requests to Fixture Attic, standard requests to Fixture Barn')
})

it('tells libraries with the same name apart', async () => {
  await open(libraryPair({ names: ['Fixture Attic', 'Fixture Attic'] }))
  expect(wrapper.get('h3').text()).toBe('Fixture Attic (#1) and Fixture Attic (#2) (movie libraries)')
})

it.each([
  [failure(400, { error: 'Both libraries must exist and be active' }), 'The rule was not changed: Both libraries must exist and be active.'],
  [failure(403), 'Only an administrator who is signed in can change this.'],
  [failure(503), "Classifarr didn't say whether this was saved."],
])('shows why a rule was not saved, and what holds now: %s', async (error, text) => {
  await open(libraryPair())
  api.setTieRule.mockRejectedValue(error)
  await choose('Always Fixture Barn')
  await press(button().element)
  expect(wrapper.get('li [role="alert"]').text()).toContain(text)
  expect(api.getTieRules).toHaveBeenCalledTimes(2)
  expect(wrapper.get('li [role="status"]').text()).toBe('No rule now: Classifarr asks you.')
  expect(checked()).toBe('Always Fixture Barn')
})

it('says when there are no pairs, when only administrators may see them, and when they could not be loaded', async () => {
  await open()
  wrapper.unmount()
  api.getTieRules.mockResolvedValue({ pairs: [] })
  await open()
  expect(wrapper.text()).toContain("When the test of your libraries finds two that it can't tell apart, they are listed here.")
  wrapper.unmount()
  api.getTieRules.mockRejectedValue(failure(403))
  await open()
  expect(wrapper.text()).toContain('Only an administrator who is signed in can see and change these rules.')
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  wrapper.unmount()
  api.getTieRules.mockResolvedValue({ pairs: [{ libraryIds: [1] }] })
  await open()
  expect(wrapper.get('[role="alert"]').text()).toContain('These rules could not be loaded.')
  api.getTieRules.mockResolvedValue({ pairs: [libraryPair()] })
  await press(wrapper.get('[role="alert"] button').element)
  expect(wrapper.findAll('li')).toHaveLength(1)
})
