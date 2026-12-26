/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/** Why a test of the libraries waits, cannot be made or failed. Apart from the test, for what only reads its result. */
export const SELF_CHECK_REASON_IDS = Object.freeze({
  // Waiting
  BUSY: 'busy',
  MEMORY_PRESSURE: 'memory_pressure',
  MEMORY_UNKNOWN: 'memory_unknown',
  /** It goes on in the next minute, so that other scheduled work gets its turn. */
  PAUSED: 'paused',
  // Not possible
  NO_TITLES: 'no_titles',
  TOO_MUCH_CONTENT: 'too_much_content',
  TOO_MANY_DESCRIPTIONS: 'too_many_descriptions',
  // Failed
  DEADLINE: 'deadline',
  TEST_FAILED: 'test_failed',
});
