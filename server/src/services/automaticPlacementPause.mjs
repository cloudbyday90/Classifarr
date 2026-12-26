/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { NotFoundError } from '../utils/appError.mjs';
import { automaticPlacementSql, correctedPlacementSql, firstLibraryOfPlacementSql } from './automaticPlacements.mjs';
import { parseCanonicalDatabaseInt32Id } from './databaseIntegerValues.mjs';

/** A library receives no more automatic placements once more than `corrected` of its last `of` were corrected. */
export const PLACEMENT_PAUSE_LIMIT = Object.freeze({ corrected: 2, of: 20 });

const READ_TIMEOUT_MS = 5000;

/*
 * The last placements into one library since they were last resumed. A title that was moved out is no longer listed
 * under the library, and a deleted library leaves none, so those are looked up beside the titles that are still in it.
 * recorded_at is the moment itself. Older rows have only created_at, which has no time zone and is read in the one of
 * the connection, as it was written.
 */
const READ_PAUSE_SQL = `SELECT library.automatic_placement_resumed_at AS resumed_at, latest.placements, latest.corrected
  FROM libraries library CROSS JOIN LATERAL (
    SELECT count(*)::integer AS placements, (count(*) FILTER (WHERE placement.corrected))::integer AS corrected
    FROM (SELECT ${correctedPlacementSql('h')} AS corrected FROM classification_history h
      WHERE h.id = ANY(ARRAY(
          SELECT id FROM classification_history WHERE library_id = $1 OR library_id IS NULL
          UNION SELECT classification_id FROM classification_corrections WHERE original_library_id = $1))
        AND ${automaticPlacementSql('h')} AND ${firstLibraryOfPlacementSql('h')} = $1
        AND (library.automatic_placement_resumed_at IS NULL
          OR COALESCE(h.recorded_at, h.created_at) > library.automatic_placement_resumed_at)
      ORDER BY h.created_at DESC, h.id DESC LIMIT ${PLACEMENT_PAUSE_LIMIT.of}) placement) latest
  WHERE library.id = $1`;

function requireLibraryId(value) {
  const libraryId = parseCanonicalDatabaseInt32Id(value);
  if (libraryId === null) throw new TypeError('A valid library ID is required');
  return libraryId;
}

/**
 * Which libraries receive no automatic placements for now, worked out from History. One query for each library, one
 * after the other. A library that does not exist has no entry.
 *
 * @param {{ query: Function }} database
 * @param {{ libraryIds?: (number | string)[] }} [options] all libraries when left out
 * @returns {Promise<Map<number, { paused: boolean, corrected: number, placements: number, resumedAt: Date | null }>>}
 */
export async function readPlacementPauses(database, { libraryIds } = {}) {
  const ids = libraryIds ?? (await database.query('SELECT id FROM libraries ORDER BY id')).rows.map(({ id }) => id);
  const pauses = new Map();
  for (const libraryId of new Set(ids.map(requireLibraryId))) {
    const { rows: [row] } = await database.query(READ_PAUSE_SQL, [libraryId]); // sql-interpolation: fixed parts and a constant; the ID is bound
    if (!row) continue;
    pauses.set(libraryId, { paused: row.corrected > PLACEMENT_PAUSE_LIMIT.corrected, corrected: row.corrected,
      placements: row.placements, resumedAt: row.resumed_at });
  }
  return pauses;
}

/** Whether this library is paused now. Throws when that cannot be read in time, because then nobody knows. */
export async function isPlacementPaused(database, libraryId, { timeoutMs = READ_TIMEOUT_MS } = {}) {
  let timer;
  const late = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('The state of automatic placement was not read in time')), timeoutMs);
  });
  try {
    const pauses = await Promise.race([readPlacementPauses(database, { libraryIds: [libraryId] }), late]);
    return [...pauses.values()].some(({ paused }) => paused);
  } finally { clearTimeout(timer); }
}

/**
 * Lets a paused library receive automatic placements again: only later placements count from now on. Titles that are
 * waiting stay questions. For a library that is not paused it changes nothing, so a second press or an old page cannot
 * drop corrections that were made since.
 *
 * @returns {Promise<{ library: { id: number, name: string, media_type: string }, pause: object, resumed: boolean }>} `pause` is its entry afterwards
 */
export function resumeAutomaticPlacement(database, { libraryId, actorId }) {
  const id = requireLibraryId(libraryId);
  return database.withTransaction(async client => {
    const { rows: [library] } = await client.query('SELECT id, name, media_type FROM libraries WHERE id = $1 FOR NO KEY UPDATE', [id]);
    if (!library) throw new NotFoundError('Library not found');
    const read = async () => (await readPlacementPauses(client, { libraryIds: [id] })).get(id);
    const before = await read();
    if (!before.paused) return { library, pause: before, resumed: false };
    await client.query('UPDATE libraries SET automatic_placement_resumed_at = clock_timestamp() WHERE id = $1', [id]);
    await client.query("INSERT INTO audit_log(user_id,action,metadata) VALUES ($1,'automatic_placement_resumed',$2::jsonb)",
      [actorId, JSON.stringify({ library_id: id, corrected: before.corrected, placements: before.placements })]);
    return { library, pause: await read(), resumed: true };
  });
}
