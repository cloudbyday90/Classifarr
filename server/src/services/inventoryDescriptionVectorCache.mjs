/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { validateEmbedding } from '../utils/embeddingValidation.mjs';
import { canonicalStudyModel } from './localStudyEmbeddingClient.mjs';
import { MAXIMUM_INVENTORY_DESCRIPTIONS } from './inventoryDescriptionCorpus.mjs';
import { INVENTORY_DESCRIPTION_PROJECTION_VERSION } from './inventoryDescriptionProjection.mjs';
import { decodeInventoryDescriptionVectorRows } from './inventoryDescriptionVectorDecoding.mjs';
import { observeInventoryVectorBatch } from './inventoryVectorReadDiagnostics.mjs';

export { decodeInventoryDescriptionVectorRows };

export function validateDescriptionRepresentation(value) {
  if (value?.provider !== 'ollama' || canonicalStudyModel(value.model) !== value.model ||
      !/^[a-f0-9]{64}$/.test(value.digest ?? '') || !Number.isInteger(value.dimensions) ||
      value.dimensions < 1 || value.dimensions > 16000) throw new Error('inventory_description_representation_invalid');
  return [INVENTORY_DESCRIPTION_PROJECTION_VERSION, value.model, value.digest, value.dimensions];
}

export function validateInventoryDescriptionHashes(hashes, maximum) {
  if (!Array.isArray(hashes) || hashes.length > maximum || new Set(hashes).size !== hashes.length ||
      hashes.some(hash => typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash))) throw new Error('inventory_description_hashes_invalid');
}

const HASHES_PER_STATEMENT = 5000;

export function* inventoryDescriptionHashChunks(hashes) {
  for (let offset = 0; offset < hashes.length; offset += HASHES_PER_STATEMENT) yield hashes.slice(offset, offset + HASHES_PER_STATEMENT);
}

/** Capture scoped encoded rows; callers choose bounded in-snapshot or post-commit decoding. */
export async function readInventoryDescriptionVectorRows(query, representation, hashes) {
  const parameters = validateDescriptionRepresentation(representation);
  validateInventoryDescriptionHashes(hashes, 10000);
  const captured = [], seen = new Set();
  for (let offset = 0; offset < hashes.length; offset += 256) {
    const requested = new Set(hashes.slice(offset, offset + 256));
    const { rows } = await query(`SELECT description_hash, embedding::text AS embedding
      FROM inventory_description_vector_cache
      WHERE projection_version=$1 AND model_name=$2 AND model_digest=$3 AND dimensions=$4
        AND description_hash=ANY($5::text[]) AND created_at > now() - interval '30 days'`, [...parameters, [...requested]]);
    for (const row of rows) {
      if (!requested.has(row.description_hash) || seen.has(row.description_hash)) throw new Error('inventory_description_cache_scope_invalid');
      seen.add(row.description_hash);
      captured.push(row);
    }
    observeInventoryVectorBatch('read', rows, representation.dimensions);
  }
  return captured;
}

/**
 * Immutable representation/content keys; no plaintext or inventory membership.
 *
 * @param {object} database
 * @param {Function} database.query
 * @param {Function} [database.readTogether] gives all statements of one answer the same state. A caller whose `query`
 *   already runs inside a snapshot does not need it.
 */
export function createInventoryDescriptionVectorCache({ query, readTogether = read => read(query) }) {
  return {
    async findPresent(representation, hashes) {
      const parameters = validateDescriptionRepresentation(representation);
      validateInventoryDescriptionHashes(hashes, MAXIMUM_INVENTORY_DESCRIPTIONS);
      const present = new Set();
      if (!hashes.length) return present;
      await readTogether(async read => {
        for (const chunk of inventoryDescriptionHashChunks(hashes)) {
          const { rows } = await read(`SELECT description_hash FROM inventory_description_vector_cache
            WHERE projection_version=$1 AND model_name=$2 AND model_digest=$3 AND dimensions=$4
              AND description_hash=ANY($5::text[]) AND created_at > now() - interval '30 days'`, [...parameters, chunk]);
          const requested = new Set(chunk);
          for (const row of rows) {
            if (!requested.has(row.description_hash) || present.has(row.description_hash)) throw new Error('inventory_description_cache_scope_invalid');
            present.add(row.description_hash);
          }
        }
      });
      return present;
    },
    async read(representation, hashes) {
      return decodeInventoryDescriptionVectorRows(await readInventoryDescriptionVectorRows(query, representation, hashes), representation);
    },
    async write(representation, entries) {
      const parameters = validateDescriptionRepresentation(representation);
      if (!Array.isArray(entries)) throw new Error('inventory_description_cache_entries_invalid');
      validateInventoryDescriptionHashes(entries.map(entry => entry.hash), 8);
      if (!entries.length) return;
      const encoded = entries.map(entry => ({ hash: entry.hash, vector: JSON.stringify(validateEmbedding(entry.vector, representation.dimensions)) }));
      await query(`INSERT INTO inventory_description_vector_cache
        (projection_version, model_name, model_digest, dimensions, description_hash, embedding)
        SELECT $1,$2,$3,$4,e.hash,e.vector::vector
        FROM jsonb_to_recordset($5::jsonb) e(hash text, vector text)
        ON CONFLICT (projection_version,model_name,model_digest,dimensions,description_hash)
        DO UPDATE SET embedding=EXCLUDED.embedding, created_at=now()
        WHERE inventory_description_vector_cache.created_at <= now() - interval '30 days'`, [...parameters, JSON.stringify(encoded)]);
    },
    async pruneExpired() {
      const { rowCount } = await query(`DELETE FROM inventory_description_vector_cache WHERE ctid IN (
        SELECT ctid FROM inventory_description_vector_cache
        WHERE created_at <= now() - interval '30 days' ORDER BY created_at LIMIT 1000
      )`);
      return rowCount;
    },
  };
}
