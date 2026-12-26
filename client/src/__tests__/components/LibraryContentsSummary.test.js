/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, it, vi } from 'vitest'
import { mount, RouterLinkStub } from '@vue/test-utils'
import LibraryContentsSummary from '@/components/command-center/LibraryContentsSummary.vue'
import { readLibraryContentsCheck } from '@/utils/libraryContentsCheck'
import { libraryContentsEntry, libraryContentsResponse, similarTitleData, TESTED_AT, withoutReport } from '../fixtures/libraryContentsCheck'

// Without the request there is nothing about placement; it has its own tests.
vi.mock('@/api', () => ({ default: {} }))

const show = (entries, props = {}) => mount(LibraryContentsSummary, {
  props: { check: entries && readLibraryContentsCheck(libraryContentsResponse(...entries)), ...props }, global: { stubs: { RouterLink: RouterLinkStub } } })

it('shows for each media type how often the right library was chosen, next to the other methods', () => {
  const wrapper = show([libraryContentsEntry(), withoutReport('running', null, { mediaType: 'tv', progress: { tested: 250, total: 900 } })])
  expect(wrapper.text()).toContain('Titles are placed because of it only in libraries where you turned placement from contents on.')
  const [movies, shows] = wrapper.findAll('.media-types > section')
  expect(movies.get(`#${movies.attributes('aria-labelledby')}`).text()).toBe('Movies')
  expect(movies.findAll('table').map(table => [table.get('caption').text(),
    ...table.findAll('tbody tr').map(row => row.findAll('th, td').map(cell => cell.text()))])).toEqual([
    ['All 1,000 titles', ['Scoring from library contents', '930 (93%)', '90%'], ['Always the largest library (Fixture Barn)', '750 (75%)', '50%']],
    ['Beside the current scoring, on 300 titles', ['Current scoring', '210 (70%)', '72%'], ['Scoring from library contents', '264 (88%)', '86%']]])
  expect(movies.findAll('thead th').map(cell => cell.attributes('scope'))).toEqual(Array(6).fill('col'))
  expect(movies.findAll('tbody th').map(cell => cell.attributes('scope'))).toEqual(Array(4).fill('row'))
  expect(movies.findAll('time').map(time => time.attributes('datetime'))).toEqual([TESTED_AT])
  expect(movies.text()).toContain('Last tested')

  expect(shows.text()).toBe('TV showsTesting: 250 of 900 titles.')
  expect(wrapper.getComponent(RouterLinkStub).props('to')).toBe('/libraries')
})

it('says that numbers are older while a new test runs, and that nothing had changed since', () => {
  const [entry] = show([libraryContentsEntry({ status: 'waiting', reason: 'busy', confirmedAt: '2027-01-05T06:10:00.000Z' })]).findAll('.media-types > section')
  expect(entry.text()).toContain('Waiting for other work to finish.')
  expect(entry.text()).toContain('The results below are from')
  expect(entry.text()).toContain('Nothing had changed at the last check')
  expect(entry.findAll('time')).toHaveLength(2)
})

it('says how many descriptions are prepared, when that was counted', () => {
  const check = readLibraryContentsCheck({ ...libraryContentsResponse(), similarTitleData: similarTitleData(41200, 97300) })
  expect(show(null, { check }).text()).toContain('Similar-title data: 41,200 of 97,300 descriptions prepared.')
  expect(show([libraryContentsEntry()]).text()).not.toContain('Similar-title data')
})

it('explains no numbers when there are none', () => {
  const wrapper = show([withoutReport('never_run')])
  expect(wrapper.text()).toContain('Not tested yet.')
  expect(wrapper.text()).not.toContain('average per library')
  expect(wrapper.find('table').exists()).toBe(false)
})

it('says that it is loading or could not be loaded, and has nothing that changes anything where that is not offered', () => {
  expect(show(null, { loading: true }).get('[role="status"]').text()).toBe('Loading the results…')
  expect(show(null, { failed: true }).get('[role="status"]').text())
    .toBe("The results can't be loaded right now. They will be loaded again automatically.")
  const wrapper = show([libraryContentsEntry()], { loading: true })
  expect(wrapper.get('[role="status"]').text()).toBe('')
  expect(wrapper.find('button, input, [role="switch"]').exists()).toBe(false)
})
