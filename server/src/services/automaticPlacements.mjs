/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { AUTOMATIC_METHODS, UNREVIEWED_PLACEMENT_DAYS, reviewedPlacementSql } from './libraryContentsInventory.mjs';

/*
 * What an automatic placement is and what became of it, as parts of a query on classification_history. `alias` names
 * that table in the caller's query. It is written into the statement as it is: always a constant, never input, and
 * none of `review`, `feedback`, `receipt`, `correction` and `other`, which the parts use themselves.
 */

/** Every placement is in one of these. Only an unreviewed one is kept out of the examples that later titles are compared with. */
export const PLACEMENT_STATES = Object.freeze(['unreviewed', 'right', 'corrected', 'aged']);

/**
 * True for a title that Classifarr chose a library for and sent there without asking.
 *
 * The status cannot tell. An answered question also ends as `routed`, but its method is then the operator's. A re-run
 * ends as `reclassified` like a move, but starts only from a title that was not sent. A title with a source library
 * was already in the media server.
 *
 * CASE reads the method first. Most of a large History is imported, and reading the metadata of a row is slow.
 */
export const automaticPlacementSql = alias => `(CASE
    WHEN ${alias}.method IN (${AUTOMATIC_METHODS.map(method => `'${method}'`).join(', ')})
      THEN ${alias}.metadata #>> '{classification_details,routing}' = 'routed' AND ${alias}.metadata->>'source_library_id' IS NULL
    ELSE false END)`;

const savedLibrary = alias => `${alias}.metadata #>> '{classification_details,destination_decision,libraryId}'`;

/**
 * The library that a title was first placed in, or NULL when nothing says so any more. It may have been deleted since.
 *
 * History names the library that the title is in now. Deleting a library empties that, and deletes every correction
 * into it. So a library without a correction is the first one; after a move the decision saved with the title tells,
 * and for titles saved before decisions were kept, the first correction that is left.
 */
export const firstLibraryOfPlacementSql = alias => `(CASE
    WHEN ${alias}.library_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM classification_corrections correction
      WHERE correction.classification_id = ${alias}.id) THEN ${alias}.library_id
    WHEN ${savedLibrary(alias)} ~ '^[1-9][0-9]{0,8}$' THEN (${savedLibrary(alias)})::integer
    ELSE (SELECT correction.original_library_id FROM classification_corrections correction
      WHERE correction.classification_id = ${alias}.id ORDER BY correction.id LIMIT 1) END)`;

/**
 * True when an operator moved this placement out of the library it was first placed in, and not back. One correction
 * makes this true for one placement, so it is what a limit on corrections counts.
 */
export const correctedPlacementSql = alias => `(${alias}.library_id IS DISTINCT FROM ${firstLibraryOfPlacementSql(alias)})`;

/**
 * The same title may be requested and placed more than once, and an operator may move it under another of its requests.
 * This is the library that the last such decision moved it to, or NULL when that left it here. Like the examples, it
 * recognises a title by its TMDB ID.
 */
const movedUnderAnotherRequestSql = alias => `NULLIF((SELECT correction.corrected_library_id
      FROM classification_history other JOIN classification_corrections correction ON correction.classification_id = other.id
      WHERE other.tmdb_id = ${alias}.tmdb_id AND other.media_type = ${alias}.media_type AND correction.created_at >= ${alias}.created_at
        AND ${alias}.library_id IN (correction.original_library_id, correction.corrected_library_id)
      ORDER BY correction.created_at DESC, correction.id DESC LIMIT 1), ${alias}.library_id)`;

/** The library that an operator moved a corrected placement to. NULL when it was deleted since, and for every other state. */
export const movedToLibrarySql = alias => `(CASE WHEN ${correctedPlacementSql(alias)} THEN ${alias}.library_id
    ELSE ${movedUnderAnotherRequestSql(alias)} END)`;

const waitsForReviewSql = alias => `${alias}.status IN ('completed', 'routed')
      AND ${alias}.created_at > LOCALTIMESTAMP - ${UNREVIEWED_PLACEMENT_DAYS} * INTERVAL '1 day'`;

/** True for an automatic placement that nobody marked right yet and that is not old enough to count without it. */
export const unreviewedPlacementSql = alias => `(${automaticPlacementSql(alias)}
    AND ${waitsForReviewSql(alias)} AND NOT ${reviewedPlacementSql(alias)})`;

/**
 * One of PLACEMENT_STATES, for a row that automaticPlacementSql accepts and whose first library still exists.
 *
 * - corrected: an operator moved the title to another library, under this request or a later decision on the same title
 * - right: an operator marked it right, moved it back, or decided the same for this title and library
 * - unreviewed: none of these yet, so UNREVIEWED_PLACEMENTS_SQL keeps it out of the examples
 * - aged: nobody objected in time, so it counts as an example
 */
export const placementStateSql = alias => `CASE
    WHEN ${correctedPlacementSql(alias)} OR ${movedUnderAnotherRequestSql(alias)} IS NOT NULL THEN 'corrected'
    WHEN ${alias}.status = 'verified'
      OR EXISTS (SELECT 1 FROM classification_corrections correction WHERE correction.classification_id = ${alias}.id)
      OR ${reviewedPlacementSql(alias)} THEN 'right'
    WHEN ${waitsForReviewSql(alias)} THEN 'unreviewed'
    ELSE 'aged' END`;
