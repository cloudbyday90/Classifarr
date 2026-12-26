/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { SOURCE_CONFLICT_AUTHORITY_RETENTION_DAYS, sourceConflictAuthorityExclusionForMediaServerItem } from './sourceConflictAuthorityGuard.mjs';

const READ_TIMEOUT_MS = 3000;
const MAXIMUM_LIBRARIES = 1000;

/** The media server items `msi` that say where a title is. An item whose source is in conflict says nothing. */
export const HOLDS_TITLE_SQL = `msi.tmdb_id = $1 AND msi.media_type = $2
             AND ${sourceConflictAuthorityExclusionForMediaServerItem('$3')}`; // sql-interpolation: constant
export const holdsTitleValues = (tmdbId, mediaType) => [tmdbId, mediaType, SOURCE_CONFLICT_AUTHORITY_RETENTION_DAYS];

/**
 * Every library that holds a title, those that are switched off included. Throws when that cannot be read in time: then
 * nobody knows where the title is.
 *
 * @param {{ withTransaction: Function }} database
 * @param {{ tmdbId: number, mediaType: 'movie' | 'tv' }} title
 * @returns {Promise<number[]>}
 */
export async function readHoldingLibraryIds(database, { tmdbId, mediaType }) {
  const { rows } = await database.withTransaction(client => client.query(
    `SELECT DISTINCT msi.library_id FROM media_server_items msi WHERE ${HOLDS_TITLE_SQL} ORDER BY msi.library_id LIMIT ${MAXIMUM_LIBRARIES}`, // sql-interpolation: constants
    holdsTitleValues(tmdbId, mediaType)), { signal: new AbortController().signal, readOnly: true, timeoutMs: READ_TIMEOUT_MS });
  return rows.map(row => row.library_id);
}
