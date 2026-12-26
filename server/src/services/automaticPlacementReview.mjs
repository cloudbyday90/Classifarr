/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { ConflictError, NotFoundError } from '../utils/appError.mjs';
import { automaticPlacementSql, firstLibraryOfPlacementSql, movedToLibrarySql, placementStateSql, PLACEMENT_STATES } from './automaticPlacements.mjs';
import { UNREVIEWED_PLACEMENT_DAYS } from './libraryContentsInventory.mjs';
import { CONTENTS_RESULT_STATUS_IDS } from './libraryContentsScore.mjs';
import { readContentsScoresFor } from './libraryContentsScoreRepository.mjs';
import { readContentsResult } from './placementQuestionReason.mjs';
import { hasUnfinishedMove, MOVE_IN_PROGRESS_MESSAGE, stoppedMoveSql } from './reclassificationMoveRepository.mjs';

export const AUTOMATIC_PLACEMENTS_VERSION = 'automatic_placements.v1';
export const PLACEMENTS_PER_PAGE = Object.freeze({ usual: 50, most: 100 });
const LISTED_DAYS = 90;

/** Why a title cannot be marked right. */
export const REVIEW_REFUSALS = Object.freeze({
  move_in_progress: MOVE_IN_PROGRESS_MESSAGE,
  already_corrected: 'This title was moved to another library.',
  not_an_automatic_placement: 'Classifarr did not place this title on its own, or its library no longer exists.',
});

/** Titles whose first library was deleted since are left out: nothing can be said about it any more. */
const LISTED_SQL = `classification_history h JOIN libraries placed ON placed.id = ${firstLibraryOfPlacementSql('h')}
    WHERE h.created_at > LOCALTIMESTAMP - ${LISTED_DAYS} * INTERVAL '1 day' AND ${automaticPlacementSql('h')}`;

const COUNTS_SQL = `SELECT ${placementStateSql('h')} AS state, count(*)::integer AS placements FROM ${LISTED_SQL} GROUP BY 1`;

const PAGE_SQL = `SELECT h.id::text AS id, h.title, h.year, h.media_type, h.created_at, h.confidence, placed.id AS library_id,
    ${placementStateSql('h')} AS state, ${movedToLibrarySql('h')} AS moved_to,
    ceil(extract(epoch FROM h.created_at + ${UNREVIEWED_PLACEMENT_DAYS} * INTERVAL '1 day' - LOCALTIMESTAMP) / 86400)::integer AS days_left,
    (SELECT CASE WHEN ${stoppedMoveSql('operation')} THEN 'stopped' WHEN operation.state = 'needs_attention' THEN 'needs_attention' ELSE 'in_progress' END
      FROM reclassification_move_operations operation WHERE operation.classification_id = h.id AND operation.state <> 'completed') AS move
  FROM ${LISTED_SQL} AND ($1::text IS NULL OR ${placementStateSql('h')} = $1)
    AND ($2::bigint IS NULL OR (h.created_at, h.id) < (SELECT last.created_at, last.id FROM classification_history last WHERE last.id = $2::bigint))
  ORDER BY h.created_at DESC, h.id DESC LIMIT $3`;

const TITLE_SQL = `SELECT h.status, h.library_id, placed.name AS library_name, ${placementStateSql('h')} AS state,
    ${automaticPlacementSql('h')} IS TRUE AND placed.id IS NOT NULL AS automatic
  FROM classification_history h LEFT JOIN libraries placed ON placed.id = ${firstLibraryOfPlacementSql('h')} WHERE h.id = $1`;

/** Rounded down like the score itself, so that shares never add up to more than 100. */
const toShare = score => Math.floor(score * 10) / 10;

/** Where scoring from library contents put the title. `nameOf` gives nothing for a library that was deleted since. */
function describeContents(result, libraryId, nameOf) {
  if (result?.status !== CONTENTS_RESULT_STATUS_IDS.SCORED) return null;
  const own = result.ranking.find(entry => entry.libraryId === libraryId);
  if (!own) return null;
  const other = result.ranking.find(entry => entry.libraryId !== libraryId && nameOf(entry.libraryId) !== undefined);
  return { share: toShare(own.score),
    runner_up: other ? { library_id: other.libraryId, library_name: nameOf(other.libraryId), share: toShare(other.score) } : null };
}

/** Libraries that a limit kept out only because the title gave no value for it, and that would have led or come close. */
function listUnreadableLimits(result, nameOf) {
  return (Array.isArray(result?.unreadable) ? result.unreadable : [])
    .filter(({ libraryId, standing }) => ['leads', 'close'].includes(standing) && nameOf(libraryId) !== undefined)
    .map(({ libraryId }) => ({ library_id: libraryId, library_name: nameOf(libraryId) }));
}

/**
 * What Classifarr placed on its own in the last 90 days, newest first, with how many there are in each state.
 *
 * @param {{ withTransaction: Function }} database
 * @param {{ state?: string | null, before?: string | null, limit?: number }} [options] `before` is the `next` of the
 *   previous page. The list ends there when that title was deleted from History in the meantime
 */
export async function readAutomaticPlacements(database, { state = null, before = null, limit = PLACEMENTS_PER_PAGE.usual } = {}) {
  return database.withTransaction(async (client) => {
    // PostgreSQL would compile these statements, which takes many times longer than running them.
    await client.query("SELECT set_config('jit', 'off', true)");
    const counts = await client.query(COUNTS_SQL);
    const { rows } = await client.query(PAGE_SQL, [state, before, limit + 1]);
    const page = rows.slice(0, limit);
    const contents = await readContentsScoresFor(client, page.map(({ id }) => id));
    const libraries = await client.query('SELECT id, name FROM libraries');
    const names = new Map(libraries.rows.map(({ id, name }) => [id, name]));
    const nameOf = id => names.get(id);
    return {
      version: AUTOMATIC_PLACEMENTS_VERSION, review_days: UNREVIEWED_PLACEMENT_DAYS,
      counts: { ...Object.fromEntries(PLACEMENT_STATES.map(id => [id, 0])),
        ...Object.fromEntries(counts.rows.map(row => [row.state, row.placements])) },
      items: page.map((row) => {
        const result = readContentsResult(contents.get(row.id));
        return {
          classification_id: row.id, title: row.title, year: row.year, media_type: row.media_type, placed_at: row.created_at,
          library: { id: row.library_id, name: nameOf(row.library_id) },
          state: row.state, days_left: row.state === 'unreviewed' ? row.days_left : null,
          corrected_to: nameOf(row.moved_to) === undefined ? null : { id: row.moved_to, name: nameOf(row.moved_to) },
          move: row.move ?? 'none',
          score: row.confidence === null ? null : Number(row.confidence),
          contents: describeContents(result, row.library_id, nameOf),
          unreadable_limit: listUnreadableLimits(result, nameOf),
        };
      }),
      next: rows.length > limit ? page.at(-1).id : null,
    };
  });
}

/**
 * Locks the title for the caller's transaction. A move that is not finished checks that the title is unchanged, so
 * marking it right in between would stop that move.
 *
 * @returns {Promise<'move_in_progress' | 'already_corrected' | null>}
 */
export async function readReviewRefusal(client, classificationId) {
  if (await hasUnfinishedMove(client, classificationId)) return 'move_in_progress';
  const { rows: [title] } = await client.query(
    `SELECT ${placementStateSql('h')} AS state FROM classification_history h WHERE h.id = $1`, [classificationId]); // sql-interpolation: a fixed SQL part for the constant alias h
  return title?.state === 'corrected' ? 'already_corrected' : null;
}

/** The caller holds the History row. */
export async function saveReview(client, outcomeService, { classificationId, library, source, actor }) {
  const { rowCount } = await client.query(`UPDATE classification_history
    SET status = 'verified', clarification_status = 'confirmed' WHERE id = $1`, [classificationId]);
  if (rowCount !== 1) throw new Error('review_not_recorded');
  const outcome = await outcomeService.recordOutcome(classificationId, {
    type: 'verified', source, actor, final_library_id: library.id, final_library_name: library.name || null,
  }, { client, requireWrite: true });
  if (outcome.updated !== true) throw new Error('review_outcome_not_recorded');
}

/**
 * Marks an automatic placement right. It then counts as an example at once. Repeating it changes nothing.
 *
 * @param {{ withTransaction: Function }} database
 * @param {{ recordOutcome: Function }} outcomeService
 * @param {{ classificationId: string, actor: string }} input
 */
export async function markPlacementRight(database, outcomeService, { classificationId, actor }) {
  const refuse = (code) => { throw new ConflictError(REVIEW_REFUSALS[code], { code, message: REVIEW_REFUSALS[code] }); };
  return database.withTransaction(async (client) => {
    const refusal = await readReviewRefusal(client, classificationId);
    const { rows: [title] } = await client.query(TITLE_SQL, [classificationId]);
    if (!title) throw new NotFoundError('Classification not found');
    if (!title.automatic) refuse('not_an_automatic_placement');
    if (refusal) refuse(refusal);
    const open = ['completed', 'routed'].includes(title.status);
    // A title that was moved back is right without being marked, and its status says that it was moved.
    if (!open && title.state !== 'right') refuse('not_an_automatic_placement');
    if (open) {
      await saveReview(client, outcomeService, { classificationId, source: 'placement_review', actor,
        library: { id: title.library_id, name: title.library_name } });
    }
    return { classification_id: classificationId, state: 'right', changed: open };
  });
}
