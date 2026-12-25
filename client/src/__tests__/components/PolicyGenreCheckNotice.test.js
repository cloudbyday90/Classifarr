/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */

import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import PolicyGenreCheckNotice from '@/components/policies/PolicyGenreCheckNotice.vue'

const check = (genre, statusId, widerGenre = null) => ({ genre, statusId, widerGenre })
const text = props => mount(PolicyGenreCheckNotice, { props }).text().replace(/\s+/g, ' ')

describe('PolicyGenreCheckNotice.vue', () => {
  it('says nothing when every genre can be checked', () => {
    expect(text({ mediaType: 'movie', checks: [check('Horror', 'checkable')] })).toBe('')
  })

  it('names the genres that cannot be checked and what that means for the policy', () => {
    const notice = text({
      mediaType: 'tv',
      checks: [
        check('Horror', 'not_available_for_media_type'),
        check('Romance', 'not_available_for_media_type'),
        check('Cosy evenings', 'not_recognized'),
        check('Drama', 'checkable'),
      ],
    })

    expect(notice).toContain('Some genres in this policy cannot be checked for TV titles')
    expect(notice).toContain('TMDB has no such genre for TV titles: Horror, Romance.')
    expect(notice).toContain('Classifarr does not recognize these genre names: Cosy evenings.')
    expect(notice).toContain('A rule that only asks for these genres does not rule this library out')
    expect(notice).toContain('A rule that asks for one of these names only fits titles that carry the same name.')
    expect(notice).not.toContain('Drama')
  })

  it('does not say that an unrecognized name leaves the library open to other titles', () => {
    const notice = text({ mediaType: 'movie', checks: [check('Cosy evenings', 'not_recognized')] })

    expect(notice).toContain('Check the spelling or choose another genre.')
    expect(notice).not.toContain('does not rule this library out')
  })

  it('explains a combined TV genre without calling it unchecked', () => {
    const notice = text({ mediaType: 'tv', checks: [check('Fantasy', 'wider_genre_only', 'Sci-Fi & Fantasy')] })

    expect(notice).toContain('Some genres in this policy are part of a wider genre for TV titles')
    expect(notice).toContain('Fantasy (Sci-Fi & Fantasy)')
    expect(notice).not.toContain('cannot be checked')
  })

  it('says when the check itself was not possible', () => {
    expect(text({ mediaType: 'movie', failed: true })).toContain('could not check')
  })
})
