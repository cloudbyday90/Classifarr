/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createHash } from 'node:crypto';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { createInventorySemanticSampler } from './inventorySemanticSampler.mjs';
import { projectInventoryDescription } from './inventoryDescriptionProjection.mjs';
import { inventorySourceDescriptionKey } from './inventorySourceDescriptionIdentity.mjs';
import { inventoryCatalogScopeKey } from './inventoryCatalogScope.mjs';
import { createEvidenceBudgetError } from './evaluationEvidenceBudget.mjs';
import { SOURCE_CONFLICT_AUTHORITY_RETENTION_DAYS, sourceConflictAuthorityExclusionForMediaServerItem } from './sourceConflictAuthorityGuard.mjs';

/** Similar-title data is kept for up to this many different descriptions, of films and series together. */
export const MAXIMUM_INVENTORY_DESCRIPTIONS = 100_000;
/** A title that several libraries hold has a row for each of them. */
export const MAXIMUM_INVENTORY_DESCRIPTION_ROWS = 120_000;
export const INVENTORY_DESCRIPTION_PAGE_ITEMS = 5000;
/** So many rows are prepared before other work gets its turn. */
const ROWS_PER_TURN = 2000;
const MEDIA_TYPES = Object.freeze(['movie', 'tv']);

/** The stored synopsis of media_server_items `msi`. Every reader must take the same one, or its description hash finds no vector. */
export const INVENTORY_ITEM_OVERVIEW_SQL = `left(COALESCE(
      CASE WHEN jsonb_typeof(msi.metadata->'overview')='string' THEN NULLIF(btrim(msi.metadata->>'overview'), '') END,
      CASE WHEN jsonb_typeof(msi.metadata->'summary')='string' THEN NULLIF(btrim(msi.metadata->>'summary'), '') END,
      (SELECT CASE WHEN jsonb_typeof(h.metadata->'overview')='string' THEN h.metadata->>'overview' END
        FROM classification_history h
        WHERE h.media_type = msi.media_type AND h.tmdb_id = msi.tmdb_id
        ORDER BY h.created_at DESC, h.id DESC LIMIT 1), ''), 4000)`;

export function buildInventoryDescriptionCorpusSql({ includeCandidateMetadata = false, includeEvaluationMetadata = false, includeReadinessMetadata = false,
  includeCompanyMetadata = false, includeSourceItems = false,
  mediaTypeScoped = false, libraryScoped = false, pageScoped = false,
  limit = pageScoped ? MAXIMUM_INVENTORY_DESCRIPTION_ROWS + 1 : 50001 } = {}) {
  if ((mediaTypeScoped && libraryScoped) || !Number.isInteger(limit) || limit < 1 ||
      limit > (pageScoped ? MAXIMUM_INVENTORY_DESCRIPTION_ROWS + 1 : 50001)) {
    throw new Error('inventory_description_corpus_query_invalid');
  }
  const pageParameter = mediaTypeScoped || libraryScoped ? 3 : 2;
  const scope = (mediaTypeScoped ? 'AND msi.media_type = $2::text ' :
    libraryScoped ? 'AND msi.library_id = $2::integer ' : '') +
    (pageScoped ? `AND msi.id > $${pageParameter}::integer AND msi.id <= $${pageParameter + 1}::integer ` : '');
  // Keep history inside COALESCE: unused fallback rows and their full JSON must
  // not be joined into the corpus sort. Latest-row semantics stay unchanged.
  return `
  SELECT msi.media_type, msi.tmdb_id, msi.library_id,
    ${includeSourceItems ? "msi.media_server_id, msi.external_id, msi.imdb_id, msi.tvdb_id, scoped_document->'catalogScope' AS catalog_scope," : ''}
    ${includeCandidateMetadata ? (includeSourceItems
      ? 'CASE WHEN scoped_mapping.id IS NULL THEN msi.genres END AS genres, CASE WHEN scoped_mapping.id IS NULL THEN msi.studio END AS studio, CASE WHEN scoped_mapping.id IS NULL THEN msi.content_rating END AS content_rating,'
      : 'msi.genres, msi.studio, msi.content_rating,') : ''}
    ${includeCompanyMetadata ? `NOW() AS company_checked_at,
      CASE WHEN octet_length((msi.metadata->'inventory_tmdb')::text) <= 100000
        THEN jsonb_build_object('version', msi.metadata->'inventory_tmdb'->'version',
          'tmdb_id', msi.metadata->'inventory_tmdb'->'tmdb_id', 'media_type', msi.metadata->'inventory_tmdb'->'media_type',
          'fetched_at', msi.metadata->'inventory_tmdb'->'fetched_at',
          'production_companies', msi.metadata->'inventory_tmdb'->'production_companies')
        ELSE NULL END AS company_observation,` : ''}
    ${includeReadinessMetadata ? `msi.inventory_tmdb_fetched_at, NOW() AS inventory_tmdb_checked_at,
      CASE WHEN msi.metadata->'inventory_tmdb' IS NULL THEN '{}'::jsonb
        WHEN octet_length((msi.metadata->'inventory_tmdb')::text) <= 4096
        THEN jsonb_build_object('inventory_tmdb', msi.metadata->'inventory_tmdb')
        ELSE NULL END AS readiness_metadata,` : ''}
    ${includeEvaluationMetadata ? `msi.title, msi.year,
      CASE WHEN octet_length((msi.metadata->'inventory_tmdb')::text) <= 100000
        THEN jsonb_build_object('inventory_tmdb', msi.metadata->'inventory_tmdb')
        ELSE '{}'::jsonb END AS evaluation_metadata,` : ''}
    ${includeSourceItems ? "CASE WHEN scoped_mapping.id IS NOT NULL THEN left(scoped_document->>'overview',4000) ELSE " : ''}${INVENTORY_ITEM_OVERVIEW_SQL}${includeSourceItems ? ' END' : ''} AS overview
  FROM media_server_items msi
  JOIN libraries l ON l.id = msi.library_id AND l.is_active = true AND l.media_type = msi.media_type
  ${includeSourceItems ? `LEFT JOIN source_catalog_mappings scoped_mapping
    ON scoped_mapping.id::text=msi.metadata->'source_catalog_mapping'->>'id'
      AND scoped_mapping.library_id=msi.library_id AND scoped_mapping.media_server_id=msi.media_server_id
      AND scoped_mapping.external_id=msi.external_id AND scoped_mapping.media_type=msi.media_type
      AND scoped_mapping.revoked_at IS NULL AND scoped_mapping.materialized_at > statement_timestamp()-interval '30 days'
      AND scoped_mapping.scope->>'kind'='seasons' AND msi.tmdb_id IS NULL
    LEFT JOIN LATERAL jsonb_array_elements(scoped_mapping.documents) AS scoped_document
      ON scoped_document->'catalogScope'->>'kind'='season'
        AND NOT (scoped_document ? 'evidenceUse')` : ''}
  WHERE msi.media_type IN ('movie', 'tv') ${scope}AND ${includeSourceItems
    ? "(msi.tmdb_id > 0 OR (msi.tmdb_id IS NULL AND msi.media_server_id > 0 AND btrim(msi.external_id) <> ''))"
    : 'msi.tmdb_id > 0'}
    ${includeSourceItems ? "AND (msi.metadata->'source_catalog_mapping' IS NULL OR msi.tmdb_id > 0 OR scoped_mapping.id IS NOT NULL)" : ''}
    ${includeSourceItems ? 'AND (scoped_mapping.id IS NULL OR scoped_document IS NOT NULL)' : ''}
    AND ${sourceConflictAuthorityExclusionForMediaServerItem('$1')}
  ORDER BY msi.media_type, msi.tmdb_id, msi.library_id, msi.id
  LIMIT ${limit}
`;
}

export const INVENTORY_DESCRIPTION_CORPUS_SQL = buildInventoryDescriptionCorpusSql();

/** Where the next page ends. Items that the page itself leaves out count too, so a page without rows is not the last one. */
export const INVENTORY_DESCRIPTION_PAGE_END_SQL = `
  SELECT max(id) AS last, count(*)::integer AS items FROM (
    SELECT id FROM media_server_items WHERE media_type = ANY($1::text[]) AND id > $2::integer ORDER BY id LIMIT $3::integer
  ) page
`;

const byTitleAndLibrary = (a, b) => (a.media_type < b.media_type ? -1 : Number(a.media_type > b.media_type)) ||
  // PostgreSQL puts missing values last.
  (a.tmdb_id ?? Infinity) - (b.tmdb_id ?? Infinity) || a.library_id - b.library_id;

/**
 * Reads what one statement without pages would return, in the same order, so that no single statement gets long.
 *
 * @param {Function} query every page must see the same state, so it runs in one repeatable-read transaction
 * @param {object} options
 * @param {string} options.sql made with `pageScoped`, and with `mediaTypeScoped` when a media type is given
 */
export async function readInventoryDescriptionCorpusRows(query, { sql, mediaType = null, signal = null }) {
  const scope = mediaType === null ? [] : [mediaType], found = [];
  for (let after = 0, more = true; more;) {
    signal?.throwIfAborted();
    const { rows: [{ last, items }] } = await query(INVENTORY_DESCRIPTION_PAGE_END_SQL,
      [mediaType === null ? MEDIA_TYPES : scope, after, INVENTORY_DESCRIPTION_PAGE_ITEMS]);
    if (items === 0) break;
    const { rows } = await query(sql, [SOURCE_CONFLICT_AUTHORITY_RETENTION_DAYS, ...scope, after, last]);
    for (const row of rows) found.push(row);
    after = last;
    // One row above the limit is enough: preparing them says so.
    more = items === INVENTORY_DESCRIPTION_PAGE_ITEMS && found.length <= MAXIMUM_INVENTORY_DESCRIPTION_ROWS;
  }
  // Pages come in item order and the sort is stable, so rows of one title and library stay in item order.
  return found.sort(byTitleAndLibrary);
}

export function inventoryDescriptionIdentity(item) {
  if (inventoryCatalogScopeKey(item)) throw new Error('inventory_description_whole_work_required');
  const { media_type: type, tmdb_id: id } = item?.metadata ?? item ?? {};
  if (!['movie', 'tv'].includes(type) || !Number.isInteger(id) || id < 1 || id > 2_147_483_647) {
    throw new Error('inventory_description_identity_invalid');
  }
  return `${type}:${id}`;
}

/** Private text and membership in memory only; printable coverage is allowlisted. Between steps other work may run. */
function* prepareCorpus(rows, { includeSourceItems, maximumRows, maximumDescriptions }) {
  if (!Array.isArray(rows)) throw new Error('inventory_description_corpus_limit_exceeded');
  if (rows.length > maximumRows) throw createEvidenceBudgetError('inventory_description_corpus_limit_exceeded');
  const identities = new Map();
  let handled = 0;
  for (const row of rows) {
    if (++handled % ROWS_PER_TURN === 0) yield;
    const key = includeSourceItems ? inventorySourceDescriptionKey(row) : inventoryDescriptionIdentity(row);
    if (!Number.isInteger(row.library_id) || row.library_id < 1 || row.library_id > 2_147_483_647) {
      throw new Error('inventory_description_library_invalid');
    }
    if (!identities.has(key)) identities.set(key, { key, type: row.media_type, id: row.tmdb_id ?? null, libraryIds: new Set(), descriptions: new Map() });
    const entry = identities.get(key);
    entry.libraryIds.add(row.library_id);
    const projection = projectInventoryDescription({ metadata: { overview: row.overview } });
    if (projection) entry.descriptions.set(projection.text, projection.shortened);
  }
  const documents = [];
  const texts = new Map();
  const coverage = { membershipRows: rows.length, identities: identities.size, eligibleIdentities: 0,
    missingDescriptions: 0, conflictingDescriptions: 0, shortenedIdentities: 0, uniqueDescriptions: 0 };
  for (const entry of identities.values()) {
    if (++handled % ROWS_PER_TURN === 0) yield;
    if (!entry.descriptions.size) { coverage.missingDescriptions++; continue; }
    if (entry.descriptions.size > 1) { coverage.conflictingDescriptions++; continue; }
    const [[text, shortened]] = entry.descriptions;
    const hash = createHash('sha256').update(text).digest('hex');
    texts.set(hash, text);
    coverage.shortenedIdentities += Number(shortened);
    documents.push({ key: entry.key, type: entry.type, id: entry.id, libraryIds: [...entry.libraryIds], hash });
  }
  if (texts.size > maximumDescriptions) throw createEvidenceBudgetError('inventory_description_document_limit_exceeded');
  coverage.eligibleIdentities = documents.length;
  coverage.uniqueDescriptions = texts.size;
  return { documents, texts, coverage };
}

export function prepareInventoryDescriptionCorpus(rows, { includeSourceItems = false } = {}) {
  const preparation = prepareCorpus(rows, { includeSourceItems, maximumRows: 50000, maximumDescriptions: 10000 });
  let step = preparation.next();
  while (!step.done) step = preparation.next();
  return step.value;
}

/** The same for the whole supported size. Other work gets its turn in between, because this many take about a second. */
export async function prepareWholeInventoryDescriptionCorpus(rows, { includeSourceItems = false, signal = null } = {}) {
  const preparation = prepareCorpus(rows, { includeSourceItems,
    maximumRows: MAXIMUM_INVENTORY_DESCRIPTION_ROWS, maximumDescriptions: MAXIMUM_INVENTORY_DESCRIPTIONS });
  let step = preparation.next();
  while (!step.done) {
    await yieldTurn();
    signal?.throwIfAborted();
    step = preparation.next();
  }
  return step.value;
}

export function createInventoryDescriptionSnapshot({ withTransaction }) {
  // Extend the existing sampler's snapshot, not its public runtime behavior.
  return createInventorySemanticSampler({ withTransaction: callback => withTransaction(async client => {
    const sample = await callback(client);
    const { rows } = await client.query(INVENTORY_DESCRIPTION_CORPUS_SQL, [SOURCE_CONFLICT_AUTHORITY_RETENTION_DAYS]);
    return { ...sample, corpus: prepareInventoryDescriptionCorpus(rows) };
  }) });
}
