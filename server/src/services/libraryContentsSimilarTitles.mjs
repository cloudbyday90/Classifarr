/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createHash } from 'node:crypto';
import { validateEmbedding } from '../utils/embeddingValidation.mjs';
import { inspectDescriptionRepresentation, verifyDescriptionRepresentation } from './inventoryDescriptionBatchWriter.mjs';
import { projectInventoryDescription } from './inventoryDescriptionProjection.mjs';
import { createInventoryDescriptionVectorCache, validateDescriptionRepresentation } from './inventoryDescriptionVectorCache.mjs';
import { SIMILAR_TITLES_STATUS_IDS } from './libraryContentsScore.mjs';
import { descriptionVectorMemory } from './libraryContentsVectorMemory.mjs';
import { createLocalStudyEmbeddingClient, resolveLocalStudyEmbeddingConfig } from './localStudyEmbeddingClient.mjs';

export const SIMILAR_TITLES_REASON_IDS = Object.freeze({
  NO_DESCRIPTION: 'no_description',
  /** Descriptions are compared by a local model only. Without one there is nothing to compare, and nothing has failed. */
  NO_LOCAL_MODEL: 'no_local_model',
  NO_DESCRIBED_TITLES: 'no_described_titles',
  MODEL_UNAVAILABLE: 'model_unavailable',
  /** Too many titles have not been prepared for comparison yet, so the nearest ones may be among them. */
  INDEX_INCOMPLETE: 'index_incomplete',
});

const NEAREST_TITLES = 5;
/** Several titles can share a description, and one title can have several. This leaves room to find five different ones. */
const RANKED_DESCRIPTIONS = 25;
const MINIMUM_COMPARED_SHARE = 0.9;
const MODEL_TIMEOUT_MS = 30_000;

export const NEAREST_DESCRIPTIONS_SQL = `
  SELECT c.description_hash AS hash, 1 - (c.embedding <=> $6::vector) AS similarity, count(*) OVER ()::integer AS compared
  FROM inventory_description_vector_cache c
  WHERE c.projection_version = $1 AND c.model_name = $2 AND c.model_digest = $3 AND c.dimensions = $4
    AND c.description_hash = ANY($5::text[]) AND c.created_at > now() - interval '30 days'
  ORDER BY similarity DESC, c.description_hash LIMIT ${RANKED_DESCRIPTIONS}
`;

function groupDescriptions(entries) {
  const titles = new Map(), owners = new Map();
  for (const { key, libraryId, descriptionHash } of entries) {
    const title = titles.get(key) ?? { libraryIds: new Set(), hashes: new Set() };
    title.libraryIds.add(libraryId);
    titles.set(key, title);
    if (!descriptionHash) continue;
    title.hashes.add(descriptionHash);
    owners.set(descriptionHash, (owners.get(descriptionHash) ?? new Set()).add(key));
  }
  return { titles, owners };
}

function nearestTitles(rows, { titles, owners }, sameTitleKeys) {
  const items = new Map();
  for (const { hash, similarity } of rows) {
    for (const key of [...owners.get(hash)].sort()) {
      if (sameTitleKeys.has(key) || items.has(key)) continue;
      items.set(key, { libraryIds: [...titles.get(key).libraryIds], similarity: Math.max(-1, Math.min(1, similarity)) });
      if (items.size === NEAREST_TITLES) return [...items.values()];
    }
  }
  return [...items.values()];
}

/**
 * Finds the titles whose descriptions are nearest to a request's, among everything that the active libraries of its
 * media type hold. It reads the vectors that Classifarr already keeps for its libraries. The request's own vector is
 * the one the live request had computed; without it, the installation's own local model is asked once. It never sends
 * a description to a remote provider and never writes a vector.
 *
 * @param {object} options
 * @param {{ entries: object[] }} options.inventory from readLibraryContentsInventory
 * @param {object | null} options.embeddingConfig the row that INVENTORY_DESCRIPTION_REFRESH_STATE_SQL reads
 * @param {(callback: (client: { query: Function }) => Promise<any>) => Promise<any>} options.readDatabase a read-only transaction
 */
export function createSimilarTitlesFinder({ inventory, embeddingConfig, readDatabase, signal,
  vectorMemory = descriptionVectorMemory, createEmbedder = createLocalStudyEmbeddingClient }) {
  const statuses = SIMILAR_TITLES_STATUS_IDS, reasons = SIMILAR_TITLES_REASON_IDS;
  let model = null, descriptions = null;
  try { model = resolveLocalStudyEmbeddingConfig(embeddingConfig ?? {}); } catch { /* No local model is configured. */ }

  /** The model not answering is a result. The cause can contain the description or an address, so it is not kept. */
  async function orUnavailable(callback) {
    try { return await callback(); } catch {
      signal?.throwIfAborted();
      return null;
    }
  }

  async function askModel(text, hash) {
    const abort = AbortSignal.any([AbortSignal.timeout(MODEL_TIMEOUT_MS), ...(signal ? [signal] : [])]);
    const embedder = await orUnavailable(() => createEmbedder(embeddingConfig));
    try {
      const identity = embedder && await orUnavailable(() => inspectDescriptionRepresentation(embedder, abort));
      if (!identity) return null;
      const stored = await readDatabase(client => createInventoryDescriptionVectorCache({
        query: (...args) => client.query(...args) }).read(identity, [hash]));
      if (stored.has(hash)) return { identity, vector: stored.get(hash) };
      return await orUnavailable(async () => {
        const [vector] = await embedder.embedBatch([text], { dimensions: identity.dimensions, signal: abort });
        await verifyDescriptionRepresentation(embedder, identity, abort);
        return { identity, vector: validateEmbedding(vector, identity.dimensions).map(Math.fround) };
      });
    } finally { embedder?.close?.(); }
  }

  /** @param {{ overview?: string, sameTitleKeys: string[] }} request the keys of the entries that are the title itself */
  return async function findSimilarTitles({ overview, sameTitleKeys }) {
    const text = projectInventoryDescription({ metadata: { overview } })?.text;
    if (!text) return { status: statuses.MISSING, reason: reasons.NO_DESCRIPTION };
    if (!model) return { status: statuses.AVAILABLE, reason: reasons.NO_LOCAL_MODEL, items: [] };

    const hash = createHash('sha256').update(text).digest('hex');
    descriptions ??= groupDescriptions(inventory.entries);
    const same = new Set(sameTitleKeys);
    const heldOut = new Set([hash, ...sameTitleKeys.flatMap(key => [...(descriptions.titles.get(key)?.hashes ?? [])])]);
    const hashes = [...descriptions.owners.keys()].filter(value => !heldOut.has(value));
    const described = hashes.length;
    if (described === 0) return { status: statuses.AVAILABLE, reason: reasons.NO_DESCRIBED_TITLES, described, compared: 0, items: [] };

    const query = vectorMemory.recall(hash, JSON.stringify(model)) ?? await askModel(text, hash);
    if (!query) return { status: statuses.FAILED, reason: reasons.MODEL_UNAVAILABLE, described };
    const { rows } = await readDatabase(client => client.query(NEAREST_DESCRIPTIONS_SQL,
      [...validateDescriptionRepresentation(query.identity), hashes, JSON.stringify(query.vector)]));
    const compared = rows[0]?.compared ?? 0;
    if (compared < described * MINIMUM_COMPARED_SHARE) {
      return { status: statuses.FAILED, reason: reasons.INDEX_INCOMPLETE, described, compared };
    }
    return { status: statuses.AVAILABLE, reason: null, described, compared, items: nearestTitles(rows, descriptions, same) };
  };
}
