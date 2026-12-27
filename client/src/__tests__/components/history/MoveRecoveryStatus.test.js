/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import MoveRecoveryStatus from '@/components/history/MoveRecoveryStatus.vue'

describe('MoveRecoveryStatus', () => {
  it.each(['moving', 'files_verified'])('explains automatic %s recovery without approval', state => {
    const wrapper = mount(MoveRecoveryStatus, { props: { recovery: { operationId: 'test-reference', state } } })
    expect(wrapper.text()).toContain('retry verification automatically')
    expect(wrapper.text()).toContain('No additional approval is needed')
    expect(wrapper.find('summary').text()).toBe('Move recovery reference')
  })
  it('explains stopped recovery and preserves the reference as escaped text', () => {
    const wrapper = mount(MoveRecoveryStatus, { props: { recovery: {
      operationId: '<script>bad</script>', state: 'needs_attention', reasonCode: 'move_mapping_changed',
    } } })
    expect(wrapper.text()).toContain('Automatic recovery is stopped')
    expect(wrapper.text()).toContain('retry the original destination')
    expect(wrapper.text()).toContain('or give the move up in Command Center under Unfinished moves.')
    expect(wrapper.find('script').exists()).toBe(false)
  })
  it('retains success after journal detail expires without inventing confidence', () => {
    const wrapper = mount(MoveRecoveryStatus, { props: { reconciled: true } })
    expect(wrapper.text()).toContain('Move completed and verified')
    expect(wrapper.text()).toContain('not a new classification confidence score')
    expect(wrapper.find('details').exists()).toBe(false)
  })
  it.each([
    ['as the server lists it', { state: 'given_up' }],
    ['as the journal keeps it', { state: 'completed' }],
  ])('never shows a move that was given up as one that worked, %s', (_, saved) => {
    const observed = { oldFolder: 'present', newFolder: 'unknown', arr: 'not_found' }
    const recovery = { operationId: 'test-reference', reasonCode: 'move_given_up', givenUp: { stateBefore: 'needs_attention', observed }, ...saved }
    const wrapper = mount(MoveRecoveryStatus, { props: { recovery, reconciled: true } })
    expect(wrapper.find('p').text()).toBe('Move given up')
    expect(wrapper.text()).toContain('An administrator gave up this move. Classifarr did not finish it and did not confirm where the files are. ' +
      'The move did not change the library that is recorded for this title.')
    expect(wrapper.text()).toContain('When it was given up:')
    expect(wrapper.findAll('li').map(line => line.text())).toEqual(
      ['The old folder is there.', 'The new folder could not be looked at.', 'Radarr/Sonarr no longer has this title.'])
    expect(wrapper.text()).not.toMatch(/verified|retry verification/)
    expect(mount(MoveRecoveryStatus, { props: { recovery, compact: true } }).text()).toBe('Move given up')
  })
  it('says that the files were found when only the record was missing, and nothing about what was not saved', () => {
    const wrapper = mount(MoveRecoveryStatus, { props: { recovery: { state: 'given_up', givenUp: { stateBefore: 'files_verified' } } } })
    expect(wrapper.text()).toContain('Classifarr had found all files in the new folder and Radarr/Sonarr pointing to it, but did not record the move.')
    expect(wrapper.text()).not.toContain('did not confirm where the files are')
    expect(wrapper.text()).not.toContain('When it was given up:')
  })
  it('keeps compact rows quiet and hides unknown/missing states', () => {
    const wrapper = mount(MoveRecoveryStatus, { props: { compact: true, recovery: { state: 'completed' } } })
    expect(wrapper.text()).toBe('Move completed and verified')
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    expect(mount(MoveRecoveryStatus).text()).toBe('')
    expect(mount(MoveRecoveryStatus, { props: { recovery: { state: 'unknown' } } }).text()).toBe('')
  })
})
