/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/**
 * Questions as the release before the recommendation for held titles saved them (commit cda9e7fe4), each with the answer
 * fingerprint, the recommendation and the Discord message that it gave them. Recorded from its classifier with invented
 * libraries; what the answer contract does not read is left out. Never regenerate it with later code.
 */
export const QUESTIONS_BEFORE_HELD_RECOMMENDATION = {
  paused_with_a_clear_score: {
    row: {
      id: 1,
      title: 'Invented movie:1',
      year: 1978,
      media_type: 'movie',
      tmdb_id: 1,
      metadata: {
        classification_details: {
          routing: 'library_paused',
          route_safety: null,
          destination_decision: {
            method: 'policy_auto',
            status: 'completed',
            tmdbId: 1,
            version: 'classification.destination_decision.v1',
            libraryId: 1,
            mediaType: 'movie',
          },
        },
      },
      policy_question: {
        meta: {
          candidates: [{ score: 80, library_id: 1 }, { score: 71.43, library_id: 2 }, { score: 66.67, library_id: 3 }],
          runtime_question_normalization: {
            version: 'policy.runtime_question_normalization.v1',
            frame_id: 'missing_evidence',
            learning: { tier: 'blocked', eligible: false },
            uncertainty_type: 'missing_identity_evidence',
          },
        },
        options: [
          { label: 'Invented Shelf 1', value: 'library:1', library_id: 1, library_name: 'Invented Shelf 1' },
          { label: 'Invented Shelf 2', value: 'library:2', library_id: 2, library_name: 'Invented Shelf 2' },
          { label: 'Invented Shelf 3', value: 'library:3', library_id: 3, library_name: 'Invented Shelf 3' },
        ],
        question: 'Is there enough evidence to treat this as a match?',
        why_uncertain: 'Current evidence is not strong enough to establish destination identity automatically.',
        problem_summary: 'Missing evidence',
      },
      method: 'policy_auto',
      confidence: '80.00',
      reason: 'Policy: Test Policy',
      pending_reason: 'Automatic placement into the suggested library is paused.',
      status: 'awaiting_decision',
    },
    fingerprint: '88ZhOmbZ-kDvqufmulsEMP',
    recommendation: {
      version: 'policy.runtime_question_recommendation_presentation.v2',
      status_id: 'leading_candidate_available',
      leading_destination: { library_id: 1, library_name: 'Invented Shelf 1', evidence_score: 80 },
      policy_destination: { library_id: 1, library_name: 'Invented Shelf 1', evidence_score: 80 },
      advisory_destination: null,
      why_not_automatic: { reason_id: 'missing_identity_evidence', message: 'A score alone does not establish destination identity automatically.' },
      alternative_candidate_count: 2,
    },
    buttons: [
      { custom_id: 'ai_answer_1_c_1_88ZhOmbZ-kDvqufmulsEMP', label: 'Resolve in Invented Shelf 1', style: 3 },
      { custom_id: 'ai_answer_1_c_2_88ZhOmbZ-kDvqufmulsEMP', label: 'Resolve in Invented Shelf 2', style: 2 },
      { custom_id: 'ai_answer_1_c_3_88ZhOmbZ-kDvqufmulsEMP', label: 'Resolve in Invented Shelf 3', style: 2 },
    ],
    fields: [
      'Automatic placement into Invented Shelf 1 is paused, so Classifarr is asking.',
      'Confirm Invented Shelf 1 or choose a different destination.',
    ],
  },
  paused_without_a_score: {
    row: {
      id: 2,
      title: 'Invented movie:2',
      year: 2023,
      media_type: 'movie',
      tmdb_id: 2,
      metadata: {
        classification_details: {
          routing: 'library_paused',
          route_safety: null,
          destination_decision: {
            method: 'policy_auto',
            status: 'completed',
            tmdbId: 2,
            version: 'classification.destination_decision.v1',
            libraryId: 3,
            mediaType: 'movie',
          },
        },
      },
      policy_question: {
        meta: {
          runtime_question_normalization: {
            version: 'policy.runtime_question_normalization.v1',
            frame_id: 'missing_evidence',
            learning: { tier: 'blocked', eligible: false },
            uncertainty_type: 'missing_identity_evidence',
          },
        },
        options: [
          { label: 'Invented Shelf 3', value: 'library:3', library_id: 3, library_name: 'Invented Shelf 3' },
          { label: 'Invented Shelf 1', value: 'library:1', library_id: 1, library_name: 'Invented Shelf 1' },
          { label: 'Invented Shelf 2', value: 'library:2', library_id: 2, library_name: 'Invented Shelf 2' },
        ],
        question: 'Is there enough evidence to treat this as a match?',
        why_uncertain: 'Current evidence is not strong enough to establish destination identity automatically.',
        problem_summary: 'Missing evidence',
      },
      method: 'policy_auto',
      confidence: '100.00',
      reason: 'Policy: Test Policy',
      pending_reason: 'Automatic placement into the suggested library is paused.',
      status: 'awaiting_decision',
    },
    fingerprint: 'RtcmrLH9VLU-_XS5NEtXaK',
    recommendation: {
      version: 'policy.runtime_question_recommendation_presentation.v2',
      status_id: 'manual_destination_selection_required',
      leading_destination: null,
      policy_destination: null,
      advisory_destination: null,
      why_not_automatic: {
        reason_id: 'policy_reference_unavailable',
        message: 'Destination-specific policy evidence is unavailable or inconsistent. Choose a destination or retry classification.',
      },
      alternative_candidate_count: 3,
    },
    buttons: [
      { custom_id: 'ai_answer_2_c_3_RtcmrLH9VLU-_XS5NEtXaK', label: 'Resolve in Invented Shelf 3', style: 2 },
      { custom_id: 'ai_answer_2_c_1_RtcmrLH9VLU-_XS5NEtXaK', label: 'Resolve in Invented Shelf 1', style: 2 },
      { custom_id: 'ai_answer_2_c_2_RtcmrLH9VLU-_XS5NEtXaK', label: 'Resolve in Invented Shelf 2', style: 2 },
    ],
    fields: ['Automatic placement into Invented Shelf 3 is paused, so Classifarr is asking.', 'Choose a destination for this item.'],
  },
  confirmation_of_a_known_title: {
    row: {
      id: 3,
      title: 'Invented movie:3',
      year: 1970,
      media_type: 'movie',
      tmdb_id: 3,
      metadata: {
        classification_details: {
          routing: 'not_final',
          route_safety: {
            version: 'classification.route_safety.v1',
            primary_gate: {
              id: 'administrative_confirmation_required',
              label: 'Administrative confirmation required',
              message: 'This installation is configured to require confirmation before any destination can route automatically.',
            },
            blocking_gates: [
              {
                id: 'administrative_confirmation_required',
                label: 'Administrative confirmation required',
                message: 'This installation is configured to require confirmation before any destination can route automatically.',
              },
            ],
          },
          destination_decision: {
            method: 'manual_correction',
            status: 'awaiting_decision',
            tmdbId: 3,
            version: 'classification.destination_decision.v1',
            libraryId: null,
            mediaType: 'movie',
          },
        },
      },
      policy_question: {
        meta: {
          runtime_question_normalization: {
            version: 'policy.runtime_question_normalization.v1',
            frame_id: 'missing_evidence',
            learning: { tier: 'blocked', eligible: false },
            uncertainty_type: 'missing_identity_evidence',
          },
        },
        options: [
          { label: 'Invented Shelf 3', value: 'library:3', library_id: 3, library_name: 'Invented Shelf 3' },
          { label: 'Invented Shelf 1', value: 'library:1', library_id: 1, library_name: 'Invented Shelf 1' },
          { label: 'Invented Shelf 2', value: 'library:2', library_id: 2, library_name: 'Invented Shelf 2' },
        ],
        question: 'Is there enough evidence to treat this as a match?',
        why_uncertain: 'Current evidence is not strong enough to establish destination identity automatically.',
        problem_summary: 'Missing evidence',
      },
      method: 'manual_correction',
      confidence: '100.00',
      reason: 'Previously corrected by user: operator',
      pending_reason: 'Administrative confirmation required',
      status: 'awaiting_decision',
    },
    fingerprint: 'uuz4oLjeSJdhfJYeVfKruI',
    recommendation: {
      version: 'policy.runtime_question_recommendation_presentation.v2',
      status_id: 'manual_destination_selection_required',
      leading_destination: null,
      policy_destination: null,
      advisory_destination: null,
      why_not_automatic: {
        reason_id: 'policy_reference_unavailable',
        message: 'Destination-specific policy evidence is unavailable or inconsistent. Choose a destination or retry classification.',
      },
      alternative_candidate_count: 3,
    },
    buttons: [
      { custom_id: 'ai_answer_3_c_3_uuz4oLjeSJdhfJYeVfKruI', label: 'Resolve in Invented Shelf 3', style: 2 },
      { custom_id: 'ai_answer_3_c_1_uuz4oLjeSJdhfJYeVfKruI', label: 'Resolve in Invented Shelf 1', style: 2 },
      { custom_id: 'ai_answer_3_c_2_uuz4oLjeSJdhfJYeVfKruI', label: 'Resolve in Invented Shelf 2', style: 2 },
    ],
    fields: ['You asked Classifarr to check with you before every placement.', 'Choose a destination for this item.'],
  },
  confirmation_without_a_score: {
    row: {
      id: 4,
      title: 'Invented movie:4',
      year: 1965,
      media_type: 'movie',
      tmdb_id: 4,
      metadata: {
        classification_details: {
          routing: 'confirmation_required',
          route_safety: null,
          destination_decision: {
            method: 'policy_auto',
            status: 'completed',
            tmdbId: 4,
            version: 'classification.destination_decision.v1',
            libraryId: 3,
            mediaType: 'movie',
          },
        },
      },
      policy_question: {
        meta: {
          runtime_question_normalization: {
            version: 'policy.runtime_question_normalization.v1',
            frame_id: 'missing_evidence',
            learning: { tier: 'blocked', eligible: false },
            uncertainty_type: 'missing_identity_evidence',
          },
        },
        options: [
          { label: 'Invented Shelf 3', value: 'library:3', library_id: 3, library_name: 'Invented Shelf 3' },
          { label: 'Invented Shelf 1', value: 'library:1', library_id: 1, library_name: 'Invented Shelf 1' },
          { label: 'Invented Shelf 2', value: 'library:2', library_id: 2, library_name: 'Invented Shelf 2' },
        ],
        question: 'Is there enough evidence to treat this as a match?',
        why_uncertain: 'Current evidence is not strong enough to establish destination identity automatically.',
        problem_summary: 'Missing evidence',
      },
      method: 'policy_auto',
      confidence: '100.00',
      reason: 'Policy: Test Policy',
      pending_reason: 'Administrative confirmation required',
      status: 'awaiting_decision',
    },
    fingerprint: 'NqvTjANSfJ6s4PxnBcLjnO',
    recommendation: {
      version: 'policy.runtime_question_recommendation_presentation.v2',
      status_id: 'manual_destination_selection_required',
      leading_destination: null,
      policy_destination: null,
      advisory_destination: null,
      why_not_automatic: {
        reason_id: 'policy_reference_unavailable',
        message: 'Destination-specific policy evidence is unavailable or inconsistent. Choose a destination or retry classification.',
      },
      alternative_candidate_count: 3,
    },
    buttons: [
      { custom_id: 'ai_answer_4_c_3_NqvTjANSfJ6s4PxnBcLjnO', label: 'Resolve in Invented Shelf 3', style: 2 },
      { custom_id: 'ai_answer_4_c_1_NqvTjANSfJ6s4PxnBcLjnO', label: 'Resolve in Invented Shelf 1', style: 2 },
      { custom_id: 'ai_answer_4_c_2_NqvTjANSfJ6s4PxnBcLjnO', label: 'Resolve in Invented Shelf 2', style: 2 },
    ],
    fields: ['You asked Classifarr to check with you before every placement.', 'Choose a destination for this item.'],
  },
};
