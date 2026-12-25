/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */

import { flushPromises } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

vi.mock('@/api/policiesApi', () => ({ checkPolicyGenres: vi.fn() }))

const { usePolicyGenreChecks } = await import('@/composables/usePolicyGenreChecks')

const answer = checks => ({ data: { checks } })
const horror = { genre: 'Horror', statusId: 'not_available_for_media_type', widerGenre: null }

describe('usePolicyGenreChecks', () => {
  it('waits for a media type and a genre, and checks again only when they change', async () => {
    const genres = ref([])
    const mediaType = ref(undefined)
    const checkRequest = vi.fn().mockResolvedValue(answer([horror]))
    const { checks } = usePolicyGenreChecks({ genres, mediaType, checkRequest })

    genres.value = ['Horror']
    await flushPromises()
    expect(checkRequest).not.toHaveBeenCalled()

    mediaType.value = 'tv'
    await flushPromises()
    expect(checks.value).toEqual([horror])

    genres.value = ['Horror']
    await flushPromises()
    expect(checkRequest).toHaveBeenCalledTimes(1)

    genres.value = []
    await flushPromises()
    expect(checks.value).toEqual([])
    expect(checkRequest).toHaveBeenCalledTimes(1)
  })

  it('ignores an answer about genres that are no longer in the policy', async () => {
    const genres = ref(['Horror'])
    let answerFirst
    const checkRequest = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { answerFirst = resolve }))
      .mockResolvedValueOnce(answer([]))
    const { checks } = usePolicyGenreChecks({ genres, mediaType: ref('tv'), checkRequest })

    genres.value = ['Comedy']
    await flushPromises()
    answerFirst(answer([horror]))
    await flushPromises()

    expect(checks.value).toEqual([])
  })

  it.each([
    ['fails', () => Promise.reject(new Error('Private failure detail'))],
    ['has no usable answer', () => Promise.resolve(undefined)],
  ])('reports when the request %s', async (_label, checkRequest) => {
    const { checks, failed } = usePolicyGenreChecks({ genres: ref(['Horror']), mediaType: ref('tv'), checkRequest })
    await flushPromises()

    expect(failed.value).toBe(true)
    expect(checks.value).toEqual([])
  })
})
