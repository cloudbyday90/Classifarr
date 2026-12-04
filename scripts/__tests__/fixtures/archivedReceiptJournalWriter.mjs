/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createRequire } from 'node:module';
import { archivedJournalRows } from './archivedReceiptJournalScenario.mjs';
import { journalFingerprint, readLegacyDispatchRows } from './releaseReceiptCutoverExport.mjs';
import { legacyClaims } from './releaseReceiptPostgresCustodySchema.mjs';

const { Pool } = createRequire(new URL('../../../server/package.json', import.meta.url))('pg');

process.once('message', async ({ primary, capture: { scenario, sourceId } }) => {
  const pool = new Pool({ ...primary, max: 1, connectionTimeoutMillis: 1800, query_timeout: 6500 });
  const writer = await pool.connect();
  let dispatch;
  try {
    await writer.query('BEGIN');
    // Settle the first row before adding the next so the native unique target index applies.
    for (const { ownerId, target, operationId, sourceRevision, digest, journal, resultHash } of archivedJournalRows(scenario)) {
      await writer.query(`INSERT INTO ${legacyClaims} (owner_id, target, operation_id, source_revision, digest, journal)
        VALUES ($1, $2, $3, $4, $5, $6)`, [ownerId, target, operationId, sourceRevision, digest, journal]);
      if (resultHash !== null) await writer.query(`UPDATE ${legacyClaims} SET result_hash = $2 WHERE owner_id = $1`,
        [ownerId, resultHash]);
    }
    await writer.query('COMMIT');
    dispatch = journalFingerprint(sourceId, await readLegacyDispatchRows(writer));
  } finally {
    writer.release(true);
    await pool.end();
  }
  process.send({ sourceId, dispatch, archive: scenario.archive });
  await new Promise(resolve => process.once('message', resolve));
  process.disconnect();
});
