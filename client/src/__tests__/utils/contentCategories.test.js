/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ContentCategories from '@/components/history/ContentCategories.vue'
import { contentCategoryLabel, contentCategoryLine, readContentCategories } from '@/utils/contentCategories'

const EVIDENCE = { genre_ids: true, keywords: false, original_language: true, certificate_band: false }
const detected = { contentAnalysis: { analyzed: true, status: 'detected', evidenceAvailable: EVIDENCE, detections: [
  { type: 'standup', strength: 'strong', evidence: [{ kind: 'keyword', value: 'stand-up comedy' }] },
  { type: 'documentary', strength: 'supporting', evidence: [{ kind: 'text', value: 'documentary' }] },
] } }
const none = { contentAnalysis: { analyzed: true, status: 'none', detections: [], evidenceAvailable: EVIDENCE } }
const failed = { contentAnalysis: { analyzed: false, status: 'error', error: 'private diagnostic' } }
// Nothing saved, or the result of an earlier version.
const UNREADABLE = [null, '', 'not json', {}, { contentAnalysis: { analyzed: true, bestMatch: { type: 'anime', confidence: 90 } } }]
const shown = metadata => mount(ContentCategories, { props: { metadata } })

describe('content categories of a request', () => {
  it('names each detected category and says which evidence was weaker', () => {
    const items = shown(detected).findAll('li').map(item => item.text())
    expect(items).toEqual(['Stand-up', 'Documentary, weaker evidence'])
    expect(contentCategoryLine(detected)).toBe('Detected categories: Stand-up; Documentary, weaker evidence')
    expect(contentCategoryLine(JSON.stringify(detected))).toBe(contentCategoryLine(detected))
  })

  it('tells "nothing found" from missing data and from a failed check', () => {
    expect(shown(none).findAll('p').map(line => line.text()))
      .toEqual(['None found.', 'Not available for this title: TMDB keywords, Known age rating.'])
    expect(shown({ contentAnalysis: { ...none.contentAnalysis, evidenceAvailable: undefined } }).text()).not.toContain('Not available')
    expect(shown(failed).text()).toContain('Could not be checked')
    expect(shown(failed).html()).not.toContain('private diagnostic')
    expect(contentCategoryLine(none)).toBeNull()
    expect(contentCategoryLine(failed)).toBe('Content categories could not be checked for this request.')
  })

  it.each(UNREADABLE)('shows nothing for %j', metadata => {
    expect(readContentCategories(metadata)).toBeNull()
    expect(contentCategoryLine(metadata)).toBeNull()
    expect(shown(metadata).text()).toBe('')
  })

  it('has a name for every category and never shows a percentage', () => {
    const types = ['standup', 'concert', 'kdrama', 'anime', 'adultAnimation', 'halloween', 'holiday', 'realityTV', 'documentary']
    const labels = types.map(contentCategoryLabel)
    expect(labels.filter((label, index) => label === types[index])).toEqual([])
    expect(labels.join() + shown(detected).text()).not.toContain('%')
  })
})