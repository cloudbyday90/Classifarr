/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { readLiveInventoryDescriptionCorpus } from './liveInventoryDescriptionCorpus.mjs';
import { isEvidenceBudgetError } from './evaluationEvidenceBudget.mjs';
import { buildLiveInventoryLearnedProfiles } from './liveInventoryLearnedProfile.mjs';
import { inventoryDescriptionQueryExcludedHashes } from './inventoryDescriptionQueryExclusions.mjs';
import { INVENTORY_DESCRIPTION_REFRESH_STATE_SQL } from './inventoryDescriptionRefreshRepository.mjs';
import { validateDescriptionRepresentation, createInventoryDescriptionVectorCache } from './inventoryDescriptionVectorCache.mjs';
import { validateEmbedding } from '../utils/embeddingValidation.mjs';
import { createLiveInventoryModelCache } from './liveInventoryModelCache.mjs';
import { sizeLimitNotice } from './sizeLimitNotice.mjs';

export { LIVE_INVENTORY_DESCRIPTION_CORPUS_SQL } from './liveInventoryDescriptionCorpus.mjs';

/** For all readers together. At the supported size a model weighs about 8 MB, and movies and TV shows have one each. */
const learnedModels = createLiveInventoryModelCache({ maxWeight: 32 * 1024 * 1024 });

export const LIVE_INVENTORY_DESCRIPTION_RANK_SQL = `
  WITH membership AS (
    SELECT * FROM jsonb_to_recordset($5::jsonb) AS m(library_id integer, hash text)
  ), scored AS (
    SELECT m.library_id, m.hash, 1 - (c.embedding <=> $6::vector) AS similarity
    FROM membership m LEFT JOIN inventory_description_vector_cache c
      ON c.description_hash=m.hash AND c.projection_version=$1
      AND c.model_name=$2 AND c.model_digest=$3 AND c.dimensions=$4
      AND c.created_at > now() - interval '30 days'
  ), ranked AS (
    SELECT *, count(*) OVER (PARTITION BY library_id)::integer AS eligible,
      count(similarity) OVER (PARTITION BY library_id)::integer AS indexed,
      row_number() OVER (PARTITION BY library_id ORDER BY similarity DESC NULLS LAST, hash) AS position
    FROM scored
  ) SELECT library_id, hash, similarity, eligible, indexed FROM ranked
    WHERE position <= 3 ORDER BY library_id, position
`;

export function createLiveInventoryDescriptionRepository({ withTransaction, profileCache = learnedModels, notice = sizeLimitNotice }) {
  const snapshot = callback => withTransaction(async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL lock_timeout = '1s'");
    await client.query("SET LOCAL idle_in_transaction_session_timeout = '20s'");
    return callback(client);
  });
  const query = (sql, parameters) => snapshot(client => client.query(sql, parameters));
  const cache = createInventoryDescriptionVectorCache({ query });
  async function learnProfiles({ rows, corpus }, request, signal) {
    const part = `learned_fit_${request.mediaType}`;
    try {
      const profiles = await buildLiveInventoryLearnedProfiles({ rows, corpus, request, modelCache: profileCache, signal });
      notice.cleared(part);
      return profiles;
    } catch (error) {
      if (isEvidenceBudgetError(error)) notice.reached(part, { titles: corpus.documents.length });
      throw error;
    }
  }
  return {
    async readConfig() {
      const { rows } = await query(INVENTORY_DESCRIPTION_REFRESH_STATE_SQL);
      return rows[0] ?? {};
    },
    async readQueryVector(identity, hash) {
      return (await cache.read(identity, [hash])).get(hash) ?? null;
    },
    async readLearnedProfiles({ request, signal }) {
      const source = await snapshot(client => readLiveInventoryDescriptionCorpus(client, request, signal));
      signal?.throwIfAborted();
      return learnProfiles(source, request, signal);
    },
    async retrieve({ request, identity, vector, signal }) {
      const representation = validateDescriptionRepresentation(identity);
      const encodedVector = JSON.stringify(validateEmbedding(vector, identity.dimensions));
      const captured = await snapshot(async client => {
        const { rows, corpus } = await readLiveInventoryDescriptionCorpus(client, request, signal);
        const memberships = new Map(request.libraryIds.map(id => [id, new Set()]));
        const held = inventoryDescriptionQueryExcludedHashes(rows, request);
        for (const document of corpus.documents) {
          if (document.type !== request.mediaType || document.key === request.key || held.has(document.hash)) continue;
          for (const id of document.libraryIds) memberships.get(id)?.add(document.hash);
        }
        const scope = [...memberships].flatMap(([library_id, hashes]) => [...hashes].map(hash => ({ library_id, hash })));
        signal?.throwIfAborted();
        const ranked = scope.length ? (await client.query(LIVE_INVENTORY_DESCRIPTION_RANK_SQL,
          [...representation, JSON.stringify(scope), encodedVector])).rows : [];
        signal?.throwIfAborted();
        return { rows, corpus, memberships, ranked };
      });
      // Snapshot ownership ended. CPU fitting cannot hold this transaction idle.
      signal?.throwIfAborted();
      const { rows, corpus, memberships, ranked } = captured;
      let learnedProfiles = new Map();
      try {
        if (request.queryMetadata) learnedProfiles = await learnProfiles({ rows, corpus }, request, signal);
      } catch {
        // A bounded profile failure must not discard otherwise usable description evidence.
      }
      signal?.throwIfAborted();
      return request.libraryIds.map(libraryId => {
        const matches = ranked.filter(row => row.library_id === libraryId);
        const items = matches.filter(row => row.similarity !== null).map(row => {
          if (!memberships.get(libraryId).has(row.hash) || !Number.isFinite(row.similarity)) {
            throw new Error('live_inventory_description_scope_invalid');
          }
          return { description: corpus.texts.get(row.hash), similarity: Math.max(-1, Math.min(1, row.similarity)),
            sharedAcrossCandidates: [...memberships.values()].filter(hashes => hashes.has(row.hash)).length > 1 };
        });
        return { libraryId, eligible: memberships.get(libraryId).size, indexed: matches[0]?.indexed ?? 0, items,
          ...(learnedProfiles.has(libraryId) ? { learnedProfile: learnedProfiles.get(libraryId) } : {}) };
      });
    },
  };
}
