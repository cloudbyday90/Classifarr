/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { buildInventoryDescriptionCorpusSql, prepareWholeInventoryDescriptionCorpus,
  readInventoryDescriptionCorpusRows } from './inventoryDescriptionCorpus.mjs';
import { observeDescriptionDatabaseOperation } from './inventoryDescriptionRefreshObservation.mjs';

/** The corpus in one statement, as the corpus profile study measures it. The refresh reads the same rows in pages. */
export const INVENTORY_DESCRIPTION_REFRESH_CORPUS_SQL = buildInventoryDescriptionCorpusSql({ includeSourceItems: true });
export const INVENTORY_DESCRIPTION_REFRESH_PAGE_SQL = buildInventoryDescriptionCorpusSql({ includeSourceItems: true, pageScoped: true });

export const INVENTORY_DESCRIPTION_REFRESH_STATE_SQL = `
  SELECT rag_enabled, embedding_provider_mode, primary_provider, embedding_model,
    embedding_ollama_host, embedding_ollama_port, embedding_ollama_model,
    ollama_host, ollama_port,
    (EXISTS (SELECT 1 FROM task_queue
       WHERE status='processing' OR (status='pending' AND (next_retry_at IS NULL OR next_retry_at <= now())))
     OR EXISTS (
       SELECT 1 FROM (
         SELECT DISTINCT ON (library_id) status FROM media_server_sync_status
         WHERE library_id IS NOT NULL ORDER BY library_id, created_at DESC, id DESC
       ) latest_sync WHERE status='running'
     )) AS busy
  FROM ai_provider_config WHERE id=1
`;

export function createInventoryDescriptionRefreshRepository({ withTransaction, pool }) {
  // SET LOCAL never changes settings for other pooled connections or request paths.
  const query = (sql, parameters = []) => observeDescriptionDatabaseOperation(() => withTransaction(async client => {
    await client.query("SET LOCAL statement_timeout = '15s'");
    await client.query("SET LOCAL lock_timeout = '2s'");
    return client.query(sql, parameters);
  }));
  /** Several statements that must see the same state, as one statement would. */
  const readTogether = callback => observeDescriptionDatabaseOperation(() => withTransaction(async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query("SET LOCAL statement_timeout = '15s'");
    await client.query("SET LOCAL lock_timeout = '2s'");
    await client.query("SET LOCAL transaction_timeout = '60s'");
    return callback((sql, parameters = []) => client.query(sql, parameters));
  }));
  return {
    connectionLimit: pool?.options?.max,
    query,
    readTogether,
    async readState() {
      const { rows } = await query(INVENTORY_DESCRIPTION_REFRESH_STATE_SQL);
      return rows[0] ?? null;
    },
    async readCorpus({ signal } = {}) {
      // One snapshot; no historic comparison sampler or inference.
      const rows = await readTogether(read => readInventoryDescriptionCorpusRows(read,
        { sql: INVENTORY_DESCRIPTION_REFRESH_PAGE_SQL, signal }));
      return prepareWholeInventoryDescriptionCorpus(rows, { includeSourceItems: true, signal });
    },
  };
}
