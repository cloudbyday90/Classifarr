/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import TMDB from '@/views/settings/TMDB.vue'
import api from '@/api'

vi.mock('@/api', () => ({
  default: { getTMDBConfig: vi.fn(), updateTMDBConfig: vi.fn(), testTMDB: vi.fn() },
}))

const saved = {
  api_key: '••••••••1234',
  language: 'en-US',
  rating_country: 'US',
  rating_countries: ['BR', 'DE', 'GB', 'US'],
}

async function open(config = saved) {
  api.getTMDBConfig.mockResolvedValue(config)
  const wrapper = mount(TMDB)
  await flushPromises()
  return wrapper
}
const button = (wrapper, text) => wrapper.findAll('button').find(candidate => candidate.text() === text)

describe('TMDB settings: rating country', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.updateTMDBConfig.mockImplementation(async data => ({ data: { ...saved, ...data } }))
  })

  it('shows the country in use by name', async () => {
    const wrapper = await open({ ...saved, rating_country: 'DE' })
    expect(wrapper.get('[data-testid="rating-country"]').text()).toContain('Germany')
  })

  it('offers the countries by name, explains the choice and saves it', async () => {
    const wrapper = await open()
    await button(wrapper, 'Change Settings').trigger('click')

    const select = wrapper.get('select#tmdb-rating-country')
    expect(select.element.value).toBe('US')
    expect(select.findAll('option').map(option => option.text())).toEqual(['Brazil', 'Germany', 'United Kingdom', 'United States'])
    const description = wrapper.get(`#${select.attributes('aria-describedby')}`).text()
    expect(description).toContain('US rating')
    expect(description).toContain('keep their rating')

    await select.setValue('BR')
    await button(wrapper, 'Save Settings').trigger('click')
    await flushPromises()
    expect(api.updateTMDBConfig).toHaveBeenCalledWith({ api_key: saved.api_key, language: 'en-US', rating_country: 'BR' })
    expect(wrapper.get('[data-testid="rating-country"]').text()).toContain('Brazil')
  })

  it('is available before TMDB is configured', async () => {
    const wrapper = await open({ rating_country: 'US', rating_countries: saved.rating_countries })
    expect(wrapper.get('select#tmdb-rating-country').element.value).toBe('US')
  })

  it('shows why a save was refused', async () => {
    const wrapper = await open()
    await button(wrapper, 'Change Settings').trigger('click')
    api.updateTMDBConfig.mockRejectedValue(Object.assign(new Error('Request failed'),
      { response: { data: { error: 'Choose a rating country from the list.' } } }))
    await button(wrapper, 'Save Settings').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Failed to save: Choose a rating country from the list.')
  })

  it('does not send a country it could not load', async () => {
    api.getTMDBConfig.mockRejectedValue(new Error('offline'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const wrapper = mount(TMDB)
    await flushPromises()
    expect(wrapper.find('select#tmdb-rating-country').exists()).toBe(false)

    await wrapper.get('input[type="password"]').setValue('new-key')
    await button(wrapper, 'Save Settings').trigger('click')
    await flushPromises()
    expect(api.updateTMDBConfig).toHaveBeenCalledWith({ api_key: 'new-key', language: 'en-US' })
  })
})