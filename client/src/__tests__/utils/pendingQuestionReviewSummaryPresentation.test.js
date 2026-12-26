/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 */

import { describe, expect, it } from 'vitest'

import {
  getPendingQuestionReviewSummaryPresentation,
} from '@/utils/pendingQuestionReviewSummaryPresentation'

describe('pendingQuestionReviewSummaryPresentation', () => {
  it('creates a concise, action-oriented summary for a confirmable destination', () => {
    expect(getPendingQuestionReviewSummaryPresentation({
      destination: { library_name: 'Movies' },
      canConfirmDestination: true,
      canChangeDestination: true,
    })).toEqual({
      heading: 'Recommendation',
      destination_label: 'Recommended destination',
      destination: 'Movies',
      review_label: 'Why this needs your review',
      review_message: 'Classifarr recommends Movies, but this review has not authorized an automatic route.',
      action_label: 'What to do',
      action_message: 'Confirm Movies to route this item, or choose a different destination.',
    })
  })

  it('says what held a title that Classifarr was going to place, once', () => {
    const recommendation = { source: 'held_placement', why_not_automatic: { reason_id: 'library_paused', message: 'Automatic placement into this library is paused.' } }
    const held = { destination: { library_name: 'Fixture Attic' }, recommendation, canConfirmDestination: true }
    expect(getPendingQuestionReviewSummaryPresentation(held)).toEqual({
      heading: 'Recommendation',
      destination_label: 'Recommended destination',
      destination: 'Fixture Attic',
      review_label: 'Why this needs your review',
      review_message: 'Classifarr was going to place this in Fixture Attic. Automatic placement into this library is paused.',
      action_label: 'What to do',
      action_message: 'Confirm Fixture Attic to route this item, or choose a different destination.',
    })
    expect(getPendingQuestionReviewSummaryPresentation({ ...held, reasonShown: true })).toMatchObject({
      review_label: 'Why this library', review_message: 'Classifarr was going to place this in Fixture Attic.' })
  })

  it('says that the rule for two libraries chose the library', () => {
    const recommendation = { source: 'held_placement', why_not_automatic: { reason_id: 'library_tie_rule', message: 'Your rule for two libraries that hold the same kind of titles chooses this one.' } }
    const ruled = { destination: { library_name: 'Movies 4K' }, recommendation, canConfirmDestination: true }
    expect(getPendingQuestionReviewSummaryPresentation({ ...ruled, reasonShown: true })).toMatchObject({
      review_label: 'Why this library', review_message: 'Your rule chooses Movies 4K.' })
    expect(getPendingQuestionReviewSummaryPresentation(ruled).review_message).toBe(
      'Your rule chooses Movies 4K. Your rule for two libraries that hold the same kind of titles chooses this one.')
  })

  it('gives no second reason beside the one that the card shows', () => {
    for (const destination of [{ library_name: 'Fixture Attic' }, null]) {
      expect(getPendingQuestionReviewSummaryPresentation({ destination, reasonShown: true }).review_message).toBeNull()
    }
  })

  it('falls back to a bounded manual-selection instruction without trusting a malformed name', () => {
    const presentation = getPendingQuestionReviewSummaryPresentation({
      destination: { library_name: '   ' },
      canChangeDestination: true,
    })

    expect(presentation.destination).toBe('No destination is recommended yet.')
    expect(presentation.action_message).toBe('Choose the destination that should receive this item.')
  })
})
