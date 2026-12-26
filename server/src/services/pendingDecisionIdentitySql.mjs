/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Fixed SQL for the key that a waiting question is saved under. Callers pass literals, never input.

/** How the key ends when a request for 4K has a question of its own; see resolvePendingDecisionIdentity. */
export const OWN_4K_QUESTION = ':4k';

/** The key that a History row was saved with. The column is emptied when a waiting title is sent. */
export const savedDecisionKeySql = row => `COALESCE(${row}.pending_identity_key, ${row}.metadata #>> '{pending_decision_identity,key}')`;

/**
 * Whether two records of one title share a question. A request for 4K with its own neither replaces the others nor is
 * replaced by them. A record without a key, such as one that was sorted by hand in the queue, can be about either.
 */
export function sharesQuestionSql(oneKey, otherKey) {
  const isOwn = key => `(right(${key}, ${OWN_4K_QUESTION.length}) = '${OWN_4K_QUESTION}')`; // sql-interpolation: constants
  return `COALESCE(${isOwn(oneKey)} = ${isOwn(otherKey)}, true)`;
}
