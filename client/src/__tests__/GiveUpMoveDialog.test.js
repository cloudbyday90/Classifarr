/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import GiveUpMoveDialog from '@/components/command-center/GiveUpMoveDialog.vue'
import { givenUp, unfinishedMove, waitingMove } from './fixtures/unfinishedMoves'

let wrapper
async function ask(move = unfinishedMove(1), props = {}) {
  wrapper = mount(GiveUpMoveDialog, { props: { move, ...props }, attachTo: document.body })
  await flushPromises()
}
afterEach(() => wrapper?.unmount())

const dialog = () => document.querySelector('dialog')
const text = () => dialog().textContent.replace(/\s+/g, ' ')
const button = name => [...dialog().querySelectorAll('button')].find(entry => entry.textContent.trim() === name)
const title = () => dialog().querySelector('h3').textContent.trim()
const described = () => document.getElementById(dialog().getAttribute('aria-describedby')).textContent.trim()
const pressKey = (key, options = {}) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }))

const IN_PLACE = 'Classifarr had already found all files in the new folder and Radarr/Sonarr pointing to it. Only its own record was missing.'
const WAITING = 'Classifarr is still checking this move by itself. Give up only if you know it cannot finish.'
const RECORD = 'Giving up does not change the library that is recorded for this title. If the title is in Movies 4K now, record that afterwards with Move to… or in History.'

describe('the question', () => {
  it('says what giving up does and does not do, and starts at the safe answer', async () => {
    await ask()
    expect(dialog().getAttribute('role')).toBe('alertdialog')
    expect(dialog().getAttribute('aria-modal')).toBe('true')
    expect(title()).toBe('Give up this move?')
    expect(described()).toBe('Classifarr will stop trying to finish the move of Invented title 1 from Movies to Movies 4K.')
    for (const line of ['It moves, copies and deletes nothing. The files stay where they are now. That may be the old folder, the new folder, or partly both.',
      'Old folder: /media/movies/Invented title 1 (2024)', 'New folder: /media/movies-4k/Invented title 1 (2024)', RECORD,
      'Classifarr cannot pick this move up again. You can start a new move.']) expect(text()).toContain(line)
    expect(document.activeElement).toBe(button('Keep the move'))
  })

  it.each([
    ['one that nobody checks', unfinishedMove(1), []],
    ['one that is checked again', waitingMove(1), [WAITING]],
    ['one whose files are in place', waitingMove(1, { state: 'files_verified' }), [IN_PLACE, WAITING]],
  ])('adds only what holds for this move: %s', async (_, move, lines) => {
    await ask(move)
    expect([IN_PLACE, WAITING].filter(line => text().includes(line))).toEqual(lines)
  })

  it('says nothing about a record that is gone', async () => {
    await ask(unfinishedMove(1, { title: null, target_library: null }))
    expect(described()).toBe('Classifarr will stop trying to finish the move of a title that is no longer in History from Movies to a library that no longer exists.')
    expect(text()).not.toContain('recorded for this title')
  })

  it('keeps the move with Escape, with × and with the button', async () => {
    await ask()
    pressKey('Escape')
    dialog().querySelector('[aria-label="Close Give up this move?"]').click()
    button('Keep the move').click()
    expect(wrapper.emitted('close')).toHaveLength(3)
    expect(wrapper.emitted('give-up')).toBeUndefined()
  })

  it('keeps the keyboard inside', async () => {
    await ask()
    button('Give up the move').focus()
    pressKey('Tab')
    expect(document.activeElement.getAttribute('aria-label')).toBe('Close Give up this move?')
    pressKey('Tab', { shiftKey: true })
    expect(document.activeElement).toBe(button('Give up the move'))
  })

  it('can be neither answered nor closed while the answer is sent', async () => {
    await ask(undefined, { sending: true })
    expect([...dialog().querySelectorAll('button')].every(entry => entry.disabled)).toBe(true)
    dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(wrapper.emitted('close')).toBeUndefined()
  })
})

describe('the result', () => {
  it.each([
    [{ oldFolder: 'present', newFolder: 'absent', arr: 'old_folder' }, ['The old folder is there.', 'The new folder is not there.', 'Radarr/Sonarr points to the old folder.']],
    [{ oldFolder: 'absent', newFolder: 'present', arr: 'new_folder' }, ['The old folder is not there.', 'The new folder is there.', 'Radarr/Sonarr points to the new folder.']],
    [{ oldFolder: 'unknown', newFolder: 'unknown', arr: 'unknown' }, ['The old folder could not be looked at.', 'The new folder could not be looked at.', 'Radarr/Sonarr could not be asked.']],
    [{ oldFolder: 'present', newFolder: 'present', arr: 'other_folder' }, ['The old folder is there.', 'The new folder is there.', 'Radarr/Sonarr points to another folder.']],
    [{ oldFolder: 'present', newFolder: 'present', arr: 'not_found' }, ['The old folder is there.', 'The new folder is there.', 'Radarr/Sonarr no longer has this title.']],
    [{ oldFolder: 'something new' }, ['The old folder could not be looked at.', 'The new folder could not be looked at.', 'Radarr/Sonarr could not be asked.']],
  ])('says what was seen and nothing more: %j', async (observed, lines) => {
    await ask()
    await wrapper.setProps({ outcome: { kind: 'given_up', observed: givenUp(observed).given_up.observed } })
    await flushPromises()
    expect(title()).toBe('The move was given up')
    expect(described()).toBe('This is what Classifarr saw when the move was given up. It did not check whether the files in these folders are complete.')
    expect([...dialog().querySelectorAll('li')].map(entry => entry.textContent.trim())).toEqual(lines)
    // No other screen shows them once the move has left the list.
    expect(text()).toContain('Old folder: /media/movies/Invented title 1 (2024) New folder: /media/movies-4k/Invented title 1 (2024)')
    expect(document.activeElement.id).toBe(dialog().getAttribute('aria-describedby'))
    expect(button('Give up the move')).toBeUndefined()
    button('Close').click()
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('replaces the question when nothing more can be done', async () => {
    await ask()
    await wrapper.setProps({ outcome: { kind: 'ended', message: 'This move finished in the meantime.' } })
    await flushPromises()
    expect(described()).toBe('This move finished in the meantime.')
    expect(text()).not.toContain('Classifarr will stop')
    expect(button('Keep the move')).toBeUndefined()
  })
})
