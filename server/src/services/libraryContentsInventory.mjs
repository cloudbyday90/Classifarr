/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createHash } from 'node:crypto';
import { CLASSIFIER_CAPTURE_METHODS } from './classificationCandidateCapture.mjs';
import { INVENTORY_ITEM_OVERVIEW_SQL } from './inventoryDescriptionCorpus.mjs';
import { projectInventoryDescription } from './inventoryDescriptionProjection.mjs';
import { INVENTORY_PROFILE_TITLE_LIMIT } from './inventoryLearnedProfiles.mjs';
import { inventoryDescriptionQueryAliases, inventorySourceDescriptionKey } from './inventorySourceDescriptionIdentity.mjs';
import { projectLibraryContents } from './libraryContentsProjection.mjs';
import { readRatingCountry } from './ratingCountrySetting.mjs';
import { REMEMBERED_PLACEMENT_METHODS } from './rememberedPlacementReceipt.mjs';
import { SOURCE_CONFLICT_AUTHORITY_RETENTION_DAYS, sourceConflictPageExclusionForMediaServerItem } from './sourceConflictAuthorityGuard.mjs';

const PAGE_ROWS = 500;
/** An automatic placement counts as an example once somebody marks it right, or when nobody corrects it for this long. */
export const UNREVIEWED_PLACEMENT_DAYS = 14;

/** Classifarr decided these itself. Repeating a library that the operator chose for the same title is not a new decision. */
export const AUTOMATIC_METHODS = Object.freeze(CLASSIFIER_CAPTURE_METHODS.filter(method => !REMEMBERED_PLACEMENT_METHODS.includes(method)));
const OPERATOR_METHODS = ['manual_classification', ...REMEMBERED_PLACEMENT_METHODS];

/** Each finds an operator decision that a title belongs in the library of History row `alias`: about this row, or another of the title. */
const reviewTests = alias => [
  `EXISTS (SELECT 1 FROM classification_history review
      WHERE review.tmdb_id = ${alias}.tmdb_id AND review.media_type = ${alias}.media_type AND review.library_id = ${alias}.library_id
        AND (review.status IN ('verified', 'corrected') OR (review.status IN ('completed', 'routed')
          AND review.method IN (${OPERATOR_METHODS.map(method => `'${method}'`).join(', ')}))))`,
  `EXISTS (SELECT 1 FROM policy_feedback_evaluation feedback
      WHERE feedback.tmdb_id = ${alias}.tmdb_id AND feedback.media_type = ${alias}.media_type AND feedback.selected_library_id = ${alias}.library_id
        AND feedback.responded_at IS NOT NULL AND feedback.evaluation_correct IS NOT NULL)`,
  `EXISTS (SELECT 1 FROM policy_authorized_outcome_source_event_receipts receipt
      WHERE receipt.classification_id = ${alias}.id AND receipt.destination_library_id = ${alias}.library_id
        AND receipt.source_id IN ('manual_classification_change', 'operator_confirmation')
        AND receipt.final_outcome_status_id IN ('resolved', 'routed'))`,
];

/**
 * True when an operator decided that the title belongs in the library that the History row names now.
 *
 * @param {string} alias of classification_history in the caller's query, never input; not `review`, `feedback` or `receipt`
 */
export const reviewedPlacementSql = alias => `(${reviewTests(alias).join('\n    OR ')})`;

// One NOT EXISTS per test: the database can join those, but would run a negated group of tests once for every row.
export const UNREVIEWED_PLACEMENTS_SQL = `
  SELECT h.id AS position, h.library_id, h.tmdb_id, h.metadata->>'imdb_id' AS imdb_id, h.metadata->>'tvdb_id' AS tvdb_id
  FROM classification_history h
  WHERE h.id > $1::bigint AND h.media_type = $3 AND h.library_id = ANY($4::integer[])
    AND h.status IN ('completed', 'routed') AND h.method = ANY($5::text[])
    AND h.created_at > LOCALTIMESTAMP - $6::integer * INTERVAL '1 day'
    AND ${reviewTests('h').map(test => `NOT ${test}`).join('\n    AND ')}
  ORDER BY h.id LIMIT $2
`;

/** Libraries that an operator moved a title out of. Until the file is moved, the title is no example of that library. */
export const CORRECTED_AWAY_SQL = `
  SELECT DISTINCT ON (h.tmdb_id) h.tmdb_id AS position, c.original_library_id AS library_id, h.tmdb_id,
    h.metadata->>'imdb_id' AS imdb_id, h.metadata->>'tvdb_id' AS tvdb_id, c.corrected_library_id
  FROM classification_corrections c
  JOIN classification_history h ON h.id = c.classification_id
  WHERE h.tmdb_id > $1::integer AND h.media_type = $3
  ORDER BY h.tmdb_id, c.created_at DESC, c.id DESC LIMIT $2
`;

/**
 * An item that stands for some seasons of a show has no TMDB ID and mixes several works, so its own fields describe none.
 * Items whose identity the media server's own data contradicts are left out like everywhere else. The page is chosen
 * from the index first: a row without a library_id is an item that is left out.
 */
export const LIBRARY_CONTENTS_ITEMS_SQL = `
  WITH page AS MATERIALIZED (
    SELECT id FROM media_server_items WHERE library_id = $3::integer AND id > $1::integer ORDER BY id LIMIT $2
  )
  SELECT page.id AS position, msi.library_id, msi.media_type, msi.tmdb_id, msi.imdb_id, msi.tvdb_id, msi.media_server_id, msi.external_id,
    msi.title, msi.genres, msi.studio, msi.content_rating, msi.year,
    jsonb_build_object('content_categories', msi.metadata->'content_categories',
      'inventory_tmdb', CASE WHEN octet_length((msi.metadata->'inventory_tmdb')::text) <= 100000 THEN msi.metadata->'inventory_tmdb' END) AS metadata,
    ${INVENTORY_ITEM_OVERVIEW_SQL} AS overview
  FROM page LEFT JOIN media_server_items msi ON msi.id = page.id AND msi.media_type = $4
    AND (msi.tmdb_id > 0 OR (msi.tmdb_id IS NULL AND msi.media_server_id > 0 AND btrim(msi.external_id) <> ''
      AND msi.metadata->'source_catalog_mapping' IS NULL))
    AND ${sourceConflictPageExclusionForMediaServerItem('$5')}
  ORDER BY page.id
`;

/** Rows in key order, a page at a time, so that no single statement or turn of the event loop gets long. */
async function* readPages(client, sql, values, signal) {
  let position = 0;
  for (;;) {
    signal?.throwIfAborted();
    const { rows } = await client.query(sql, [position, PAGE_ROWS, ...values]);
    signal?.throwIfAborted();
    yield rows;
    if (rows.length < PAGE_ROWS) return;
    position = rows.at(-1).position;
  }
}

/** One title in one library, by every ID that names it. */
function placementNames(row) {
  const { imdbId, tvdbId } = inventoryDescriptionQueryAliases(row);
  return [row.tmdb_id && `tmdb:${row.tmdb_id}`, imdbId && `imdb:${imdbId}`, tvdbId && `tvdb:${tvdbId}`]
    .filter(Boolean).map(name => `${row.library_id}:${name}`);
}

async function readPlacementsToLeaveOut(client, { mediaType, libraryIds, signal }) {
  const names = new Set();
  const addAll = rows => rows.forEach(row => placementNames(row).forEach(name => names.add(name)));
  for await (const rows of readPages(client, UNREVIEWED_PLACEMENTS_SQL,
    [mediaType, libraryIds, AUTOMATIC_METHODS, UNREVIEWED_PLACEMENT_DAYS], signal)) addAll(rows);
  for await (const rows of readPages(client, CORRECTED_AWAY_SQL, [mediaType], signal)) {
    addAll(rows.filter(row => row.library_id !== row.corrected_library_id));
  }
  return names;
}

async function* readItemPages(client, { mediaType, libraryIds, signal }) {
  for (const libraryId of libraryIds) {
    yield* readPages(client, LIBRARY_CONTENTS_ITEMS_SQL, [libraryId, mediaType, SOURCE_CONFLICT_AUTHORITY_RETENTION_DAYS], signal);
  }
}

function describeItem(row, ratingCountry) {
  const text = projectInventoryDescription({ metadata: { overview: row.overview } })?.text;
  return {
    key: inventorySourceDescriptionKey(row),
    libraryId: row.library_id,
    contents: projectLibraryContents(row, { ratingCountry }),
    descriptionHash: text ? createHash('sha256').update(text).digest('hex') : null,
    identity: inventoryDescriptionQueryAliases(row),
  };
}

/**
 * One unchanging, read-only view for readLibraryContentsInventory and what belongs to it. Reading 50,000 titles takes
 * longer than an abortable read may; each statement stays short, and the reader checks its signal between them.
 *
 * @param {{ withTransaction: Function }} database
 */
export function readLibraryContentsView(database, callback) {
  return database.withTransaction(async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query("SET LOCAL statement_timeout = '15s'; SET LOCAL lock_timeout = '1s'; SET LOCAL transaction_timeout = '90s'");
    return callback(client);
  });
}

/**
 * What the active libraries of one media type hold, in the fields that the contents score compares.
 *
 * Call it inside a read-only transaction. It returns no titles or descriptions. Placements that Classifarr made
 * and nobody has reviewed are left out, because the score would otherwise learn from its own decisions.
 * Pass the entries to groupSameTitles to find every copy of a title, also under another provider's ID.
 *
 * @param {{ query: Function }} client
 * @param {{ mediaType: 'movie' | 'tv', signal?: AbortSignal, onItem?: (row: object, entry: object) => void }} options
 *   `onItem` sees the stored row behind each entry, for a caller that needs more than the entry holds
 * @returns {Promise<{ libraryIds: number[], ratingCountry: string | null, revision: string, entries: {
 *   key: string, libraryId: number, contents: object, descriptionHash: string | null,
 *   identity: { imdbId: string | null, tvdbId: number | null, sourceKey: string | null } }[] }>}
 *   Above the learner's limit the entries stop one title past it, and learnLibraryContents answers over_limit.
 *   `revision` changes with everything that the learner and the search for similar titles use.
 */
export async function readLibraryContentsInventory(client, { mediaType, signal, onItem }) {
  signal?.throwIfAborted();
  const ratingCountry = await readRatingCountry(client);
  const { rows: libraries } = await client.query(
    'SELECT id FROM libraries WHERE is_active = true AND media_type = $1 ORDER BY id', [mediaType]);
  const libraryIds = libraries.map(({ id }) => id);
  const revision = createHash('sha256').update(JSON.stringify([mediaType, libraryIds, ratingCountry]));
  const leftOut = await readPlacementsToLeaveOut(client, { mediaType, libraryIds, signal });

  const entries = [], keys = new Set();
  for await (const rows of readItemPages(client, { mediaType, libraryIds, signal })) {
    for (const row of rows) {
      if (row.library_id === null || placementNames(row).some(name => leftOut.has(name))) continue;
      const entry = describeItem(row, ratingCountry);
      entries.push(entry);
      keys.add(entry.key);
      revision.update(JSON.stringify(entry));
      onItem?.(row, entry);
    }
    // The learner reports more titles than this as over its limit, so reading one more is enough to tell.
    if (keys.size > INVENTORY_PROFILE_TITLE_LIMIT) break;
  }
  return { libraryIds, ratingCountry, entries, revision: revision.digest('hex') };
}

/**
 * Which entries are the same title: copies share a key, and an IMDb ID, a TVDB ID or a media server item also
 * connects titles that are known under different keys. Used to leave a title out of its own evidence. It never
 * merges what the libraries hold.
 *
 * @param {{ key: string, identity: object }[]} entries for a live request, add { key, identity } of the request,
 *   with identity from inventoryDescriptionQueryAliases
 * @returns {Map<string, string>} key to the name of its group
 */
export function groupSameTitles(entries) {
  const parents = new Map();
  const find = (name) => {
    if (!parents.has(name)) parents.set(name, name);
    let root = name;
    while (parents.get(root) !== root) {
      parents.set(root, parents.get(parents.get(root)));
      root = parents.get(root);
    }
    return root;
  };
  for (const { key, identity: { imdbId, tvdbId, sourceKey } = {} } of entries) {
    const aliases = [imdbId && `imdb:${imdbId}`, tvdbId && `tvdb:${tvdbId}`, sourceKey && `key:${sourceKey}`].filter(Boolean);
    for (const alias of aliases) parents.set(find(alias), find(`key:${key}`));
  }
  return new Map(entries.map(({ key }) => [key, find(`key:${key}`)]));
}
