/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { readDescriptionBenchmarkSnapshot, projectDescriptionBenchmarkSnapshot } from './inventoryDescriptionBenchmarkRepository.mjs';
import { decodeInventoryDescriptionVectorBatches } from './inventoryDescriptionVectorDecoding.mjs';
import { INVENTORY_OUTCOME_LABEL_SQL, INVENTORY_OUTCOME_LABEL_LIMIT } from './inventoryOutcomeLabels.mjs';
import { loadFreshInventoryPolicyRuntime, FRESH_POLICY_CONFIG_SQL } from './freshInventoryPolicyRuntime.mjs';
import { resolveLocalStudyEmbeddingConfig } from './localStudyEmbeddingClient.mjs';
import { evaluateSourceDescriptionPair } from './sourceDescriptionPairedEvaluation.mjs';
import { readSourcePairPolicySnapshot } from './sourcePairPolicySnapshot.mjs';
import { createEvidenceBudgetError } from './evaluationEvidenceBudget.mjs';

export function createSourceDescriptionEvaluationRepository({ withTransaction }) {
  return { async read(identity) {
    const captured = await withTransaction(client => readSourceDescriptionEvaluationSnapshot(client, identity));
    return decodeSourceDescriptionEvaluationSnapshot(captured, identity);
  } };
}

export async function readSourceDescriptionEvaluationSnapshot(client, identity, { configureTransaction = true, includePolicyReplay = false } = {}) {
  const snapshot = await readDescriptionBenchmarkSnapshot(client, identity, includePolicyReplay, false,
    { includeSourceItems: true, requireCompleteCache: false, configureTransaction });
  const config = (await client.query(FRESH_POLICY_CONFIG_SQL)).rows[0];
  const operatorFeedbackRows = (await client.query(INVENTORY_OUTCOME_LABEL_SQL)).rows;
  if (!config) throw new Error('source_pair_snapshot_budget');
  if (operatorFeedbackRows.length > INVENTORY_OUTCOME_LABEL_LIMIT) throw createEvidenceBudgetError('source_pair_snapshot_budget');
  const policyReplay = includePolicyReplay ? await readSourcePairPolicySnapshot(client) : {};
  return { snapshot, config, operatorFeedbackRows, ...policyReplay };
}

/** Runs after the read transaction closes, in batches: the application's main thread also calls this. */
export async function decodeSourceDescriptionEvaluationSnapshot(captured, identity, { signal } = {}) {
  const vectors = await decodeInventoryDescriptionVectorBatches(captured.snapshot.vectorRows, identity, { signal });
  return { ...projectDescriptionBenchmarkSnapshot(captured.snapshot, vectors, Boolean(captured.policies)), rows: captured.snapshot.rows,
    config: captured.config, operatorFeedbackRows: captured.operatorFeedbackRows,
    ...(captured.policies ? { policies: captured.policies, policySourceRevisionRows: captured.policySourceRevisionRows } : {}) };
}

/** No model generation, embedding, cache writes, routing or policy loading. */
export async function runSourceDescriptionEvaluation(options, { loadRuntime = loadFreshInventoryPolicyRuntime, signal } = {}) {
  const runtime = await loadRuntime({ createRepository: createSourceDescriptionEvaluationRepository });
  try {
    signal?.throwIfAborted();
    const identity = await runtime.embedder.inspect({ signal });
    const source = await runtime.repository.read(identity);
    if (JSON.stringify(resolveLocalStudyEmbeddingConfig(source.config)) !== JSON.stringify(resolveLocalStudyEmbeddingConfig(runtime.config))) {
      throw new Error('source_pair_configuration_changed');
    }
    signal?.throwIfAborted();
    return evaluateSourceDescriptionPair(source, identity, options);
  } finally { await runtime.close(); }
}
