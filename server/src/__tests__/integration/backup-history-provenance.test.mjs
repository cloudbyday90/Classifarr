/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { expect, test } from '@jest/globals';
import pg from 'pg';
import { ReconnectingPool } from './helpers/reconnectingPool.mjs';
import { readRuntime } from './runtime.mjs';
import { getPool } from './setup.mjs';

const { collectBackupSnapshot } = await import('../../services/backupSnapshot.mjs');
const { readRestoreMaintenanceInput } = await import('../../services/backupRestoreMaintenanceInput.mjs');
const { runBackupRestoreMaintenance } = await import('../../services/backupRestoreMaintenance.mjs');
const { loadPolicyPurposeOutcomeQualityRecords } = await import('../../services/policyPurposeOutcomeQualityPersistence.mjs');
const {
  CONFIRMED_OUTCOME_AUTHORITY_SOURCE,
  CONFIRMED_OUTCOME_SOURCE_SYSTEM,
  MIN_CONFIRMATION_COUNT,
} = await import('../../services/policyNativeIntentConfirmedOutcomePurposeSuggestionPersistence.mjs');

const historyId = '9007199254740993';

async function seedHistory(pool, { name, mediaType, tmdbId }) {
  const { rows: [server] } = await pool.query(
    `INSERT INTO media_server (type, name, url, api_key)
     VALUES ('plex', $1, $2, 'synthetic') RETURNING id`,
    [name, `https://${name}.invalid`],
  );
  const { rows: [library] } = await pool.query(
    `INSERT INTO libraries (media_server_id, name, media_type, external_id, is_active)
     VALUES ($1, $2, $3, $2, true) RETURNING id, media_type AS library_media_type`,
    [server.id, name, mediaType],
  );
  await pool.query(
    `INSERT INTO classification_history (id, tmdb_id, title, media_type, library_id, status)
     VALUES ($1, $2, $3, $4, $5, 'completed')`,
    [historyId, tmdbId, name, mediaType, library.id],
  );
  return { library_id: library.id, library_media_type: library.library_media_type };
}

async function readHistory(pool) {
  const { rows } = await pool.query(
    `SELECT id::text AS id, title, row_to_json(history)::text AS row_payload
     FROM classification_history history ORDER BY history.id`,
  );
  return rows;
}

test('a configuration restore preserves source History provenance without adopting a colliding destination row', async () => {
  const source = getPool();
  const runtime = readRuntime();
  const name = `classifarr_provenance_${randomUUID().replaceAll('-', '')}`;
  const databaseName = pg.escapeIdentifier(name);
  const templateName = pg.escapeIdentifier(runtime.templateDatabase);
  await source.query(`CREATE DATABASE ${databaseName} TEMPLATE ${templateName}`);
  const destination = new ReconnectingPool({
    host: runtime.host, port: runtime.port, user: runtime.user, password: runtime.password, database: name,
  });
  try {
    const sourceLibrary = await seedHistory(source, {
      name: 'original-film', mediaType: 'movie', tmdbId: 900001,
    });
    const destinationLibrary = await seedHistory(destination, {
      name: 'unrelated-series', mediaType: 'tv', tmdbId: 900002,
    });
    const destinationHistory = await readHistory(destination);
    expect(await readHistory(source)).toEqual([expect.objectContaining({ id: historyId, title: 'original-film' })]);
    expect(destinationHistory).toEqual([expect.objectContaining({ id: historyId, title: 'unrelated-series' })]);

    const evidenceData = { authoritySourceId: CONFIRMED_OUTCOME_AUTHORITY_SOURCE };
    await source.query(
      `INSERT INTO classification_evidence
         (scope, media_type, library_id, evidence_key, evidence_data, provenance,
          usage_count, source_classification_id, source_system)
       VALUES ('genre', 'movie', $1, 'genre:Animation', $2, 'human_confirmed', $3, $4, $5)`,
      [sourceLibrary.library_id, evidenceData, MIN_CONFIRMATION_COUNT - 1, historyId, CONFIRMED_OUTCOME_SOURCE_SYSTEM],
    );
    const backup = await collectBackupSnapshot();
    expect(backup.data).not.toHaveProperty('classificationHistory');
    expect(backup.data.classificationEvidence).toEqual([expect.objectContaining({
      library_id: sourceLibrary.library_id,
      source_classification_id: historyId,
    })]);

    const wire = JSON.stringify({ version: 1, mode: 'merge', backup });
    const request = await readRestoreMaintenanceInput(Readable.from([wire]));
    await expect(runBackupRestoreMaintenance({ database: { pool: destination }, ...request }))
      .resolves.toEqual({ status: 'complete', reason: 'restore_verified', mode: 'merge' });

    const { rows: [restored] } = await destination.query(
      `SELECT library.id AS library_id, library.media_type AS library_media_type,
              evidence.source_classification_id::text AS source_classification_id,
              evidence.evidence_data, evidence.source_system
       FROM classification_evidence evidence
       JOIN libraries library ON library.id = evidence.library_id
       WHERE library.name = 'original-film' AND evidence.evidence_key = 'genre:Animation'`,
    );
    expect(restored).toEqual({
      library_id: expect.any(Number),
      library_media_type: 'movie',
      source_classification_id: historyId,
      evidence_data: evidenceData,
      source_system: CONFIRMED_OUTCOME_SOURCE_SYSTEM,
    });
    expect(restored.library_id).not.toBe(sourceLibrary.library_id);
    expect(restored.library_id).not.toBe(destinationLibrary.library_id);
    expect(await readHistory(destination)).toEqual(destinationHistory);

    const records = [
      destinationLibrary,
      { library_id: restored.library_id, library_media_type: restored.library_media_type },
    ];
    await expect(loadPolicyPurposeOutcomeQualityRecords({ db: destination, records })).resolves.toEqual([
      {
        library_id: destinationLibrary.library_id,
        confirmed_outcome_term_count: 0,
        declared_purpose_aligned_outcome_term_count: 0,
      },
      {
        library_id: restored.library_id,
        confirmed_outcome_term_count: 1,
        declared_purpose_aligned_outcome_term_count: 0,
      },
    ]);
    expect(await readHistory(destination)).toEqual(destinationHistory);
  } finally {
    await destination.end();
    await source.query(`DROP DATABASE ${databaseName}`);
  }
});
