/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// What media sync and the waiting questions need to know of the rules for two libraries. See libraryTieRules.mjs for the rest.

export const TIE_RULE_IDS = Object.freeze({
  /** Every title of the pair goes to the chosen library. */
  ALWAYS: 'always',
  /** Requests for 4K go to the chosen library, standard requests to the other one. */
  BY_REQUEST_QUALITY: 'by_request_quality',
});

const READ_TIMEOUT_MS = 3000;

/** A client of the caller is already in a transaction with its own time limit. */
export function readInTime(database, read) {
  if (typeof database.withTransaction !== 'function') return read(database);
  return database.withTransaction(read, { signal: new AbortController().signal, readOnly: true, timeoutMs: READ_TIMEOUT_MS });
}

/**
 * The rules that go by the quality of a request, for two libraries that are both in use. The start of a query: further
 * conditions follow with AND. The names of its tables are `tie_rule`, `one_library` and `other_library`.
 */
export const ACTIVE_QUALITY_RULES_SQL = `library_tie_rules tie_rule
    JOIN libraries one_library ON one_library.id = tie_rule.first_library_id AND one_library.is_active
    JOIN libraries other_library ON other_library.id = tie_rule.second_library_id AND other_library.is_active
    WHERE tie_rule.rule = '${TIE_RULE_IDS.BY_REQUEST_QUALITY}'`; // sql-interpolation: constant

/** Whether requests for 4K and standard requests of this kind can go to different libraries. Throws when that cannot be read in time. */
export async function hasQualityRule(database, mediaType) {
  const { rows: [found] } = await readInTime(database, client => client.query(
    `SELECT EXISTS (SELECT 1 FROM ${ACTIVE_QUALITY_RULES_SQL} AND one_library.media_type = $1) AS found`, [mediaType])); // sql-interpolation: constant
  return found.found;
}
