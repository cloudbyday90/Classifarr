/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { buildInventoryDescriptionCorpusSql, prepareInventoryDescriptionCorpus } from './inventoryDescriptionCorpus.mjs';
import { SOURCE_CONFLICT_AUTHORITY_RETENTION_DAYS } from './sourceConflictAuthorityGuard.mjs';
import { readInventoryDescriptionVectorRows, decodeInventoryDescriptionVectorRows } from './inventoryDescriptionVectorCache.mjs';
import { collectInventoryCandidateMetadata } from './inventoryMetadataCandidates.mjs';
import { readInventoryTrainingExclusions } from './inventoryTrainingProvenance.mjs';
import { inventorySourceDescriptionKey } from './inventorySourceDescriptionIdentity.mjs';
import { createEvidenceBudgetError } from './evaluationEvidenceBudget.mjs';

export const INVENTORY_METADATA_BENCHMARK_SQL = buildInventoryDescriptionCorpusSql({ includeCandidateMetadata: true });
const LIBRARIES_SQL = `SELECT id, name, media_type FROM libraries
  WHERE is_active=true AND media_type IN ('movie','tv') ORDER BY id LIMIT 65`;
const EVALUATION_LIBRARIES_SQL = `SELECT id, name, media_type, is_active FROM libraries
  WHERE is_active=true AND media_type IN ('movie','tv') ORDER BY id LIMIT 65`;

export function createDescriptionBenchmarkRepository({ withTransaction, includeEvaluationMetadata = false, includeTrainingProvenance = false }) {
  return {
    async read(identity) {
      const source = await withTransaction(client => readDescriptionBenchmarkSnapshot(client, identity, includeEvaluationMetadata, includeTrainingProvenance));
      return decodeDescriptionBenchmarkSnapshot(source, identity, includeEvaluationMetadata);
    },
  };
}

/** Shared capture boundary for ordinary and policy-replay readers. */
export async function readDescriptionBenchmarkSnapshot(client, identity, includeEvaluationMetadata = false, includeTrainingProvenance = false,
  { includeSourceItems = false, requireCompleteCache = true, configureTransaction = true } = {}) {
  if (configureTransaction) await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await client.query("SET LOCAL statement_timeout = '15s'");
  await client.query("SET LOCAL lock_timeout = '1s'");
  await client.query("SET LOCAL idle_in_transaction_session_timeout = '20s'");
  await client.query("SET LOCAL transaction_timeout = '90s'");
  const { rows } = await client.query(includeEvaluationMetadata || includeSourceItems
    ? buildInventoryDescriptionCorpusSql({ includeCandidateMetadata: true, includeEvaluationMetadata, includeSourceItems })
    : INVENTORY_METADATA_BENCHMARK_SQL, [SOURCE_CONFLICT_AUTHORITY_RETENTION_DAYS]);
  const corpus = prepareInventoryDescriptionCorpus(rows, { includeSourceItems });
  if (corpus.texts.size * identity.dimensions > 20_000_000) throw createEvidenceBudgetError('description_benchmark_vector_budget');
  const libraries = (await client.query(includeEvaluationMetadata ? EVALUATION_LIBRARIES_SQL : LIBRARIES_SQL)).rows;
  if (libraries.length > 64) throw createEvidenceBudgetError('description_benchmark_library_budget');
  const vectorRows = await readInventoryDescriptionVectorRows((sql, params) => client.query(sql, params), identity, [...corpus.texts.keys()]);
  if (requireCompleteCache && vectorRows.length !== corpus.texts.size) throw new Error('description_benchmark_cache_incomplete');
  const provenance = includeTrainingProvenance ? { trainingExclusions: await readInventoryTrainingExclusions(client, corpus.documents) } : {};
  return { corpus, libraries, vectorRows, rows, ...provenance, ...(includeSourceItems ? { includeSourceItems } : {}) };
}

export function decodeDescriptionBenchmarkSnapshot(snapshot, identity, includeEvaluationMetadata = false) {
  return projectDescriptionBenchmarkSnapshot(snapshot, decodeInventoryDescriptionVectorRows(snapshot.vectorRows, identity), includeEvaluationMetadata);
}

/** For callers that decode the captured vector rows in batches first. */
export function projectDescriptionBenchmarkSnapshot({ corpus, libraries, rows, trainingExclusions, includeSourceItems = false }, vectors, includeEvaluationMetadata = false) {
  return { corpus, libraries, vectors,
    ...(trainingExclusions === undefined ? {} : { trainingExclusions }),
    candidateMetadata: collectInventoryCandidateMetadata(rows, includeSourceItems ? inventorySourceDescriptionKey : undefined),
    ...(includeEvaluationMetadata ? { evaluationRows: rows } : {}) };
}
