/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 */

const produced = (value, label) => Object.freeze({ value, label, produced: true });
/** Only earlier releases saved these. They matter only while old History rows still carry them. */
const earlier = (value, label) => Object.freeze({ value, label, produced: false });

/** How a saved classification was decided. The one list behind History's filter and labels, in display order. */
export const CLASSIFICATION_METHODS = Object.freeze([
  produced('policy_auto', 'Policy Auto'),
  produced('policy_engine', 'Policy Engine'),
  produced('policy_recheck', 'Policy Recheck'),
  produced('policy_candidate_adjudication', 'Candidate Comparison'),
  produced('library_contents', 'Placed by library contents'),
  produced('only_possible_library', 'Only possible library'),
  produced('library_tie_rule', 'Rule for libraries with the same contents'),
  produced('signal_calculation', 'Signal Calculation'),
  produced('rag_improved', 'Similar Titles Recheck'),
  produced('ai_analysis', 'AI Analysis'),
  produced('ai_verified', 'AI Verified'),
  produced('ai_rerun', 'AI Rerun'),
  produced('exact_match', 'Exact Match'),
  produced('manual_correction', 'Manual Correction'),
  produced('manual_classification', 'Manual Classification'),
  produced('existing_media', 'Existing Media'),
  produced('source_library', 'Source Library'),
  produced('fallback', 'Fallback'),
  produced('queued_for_retry', 'Queued For Retry'),
  earlier('policy_prompt', 'Policy Prompt'),
  earlier('learned_pattern', 'Learned Pattern'),
  earlier('custom_rule', 'Custom Rule'),
  earlier('library_rule', 'Library Rule'),
  earlier('rule_match', 'Rule Match'),
  earlier('holiday_detection', 'Holiday Detection'),
  earlier('ai_fallback', 'AI Fallback'),
  earlier('authoritative_source_library', 'Policy Source Library'),
]);
