/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { randomUUID } from 'node:crypto';
import { expect, jest, test } from '@jest/globals';
import { createPolicyEngineIntegrationFixture } from '../setup/createPolicyEngineIntegrationFixture.mjs';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { applyPolicyInitialIntentEstablishment } = await import('../../services/policyInitialIntentEstablishmentService.mjs');
const { getPolicyInitialIntentEstablishmentReadiness } = await import('../../services/policyInitialIntentEstablishmentReadinessService.mjs');
const { restoreAllTables } = await import('../../services/backupRestore.mjs');
const { collectBackupSnapshot } = await import('../../services/backupSnapshot.mjs');

const routedFixtures = {
  radarr: { mediaType: 'movie', path: '/synthetic/movies', root: 67, profile: 87 },
  sonarr: { mediaType: 'tv', path: '/synthetic/series', root: 68, profile: 88 },
};
const configInsert = {
  radarr: 'INSERT INTO radarr_config (name, url, api_key) VALUES ($1, $2, $3) RETURNING id',
  sonarr: 'INSERT INTO sonarr_config (name, url, api_key) VALUES ($1, $2, $3) RETURNING id',
};

async function seedEstablishment(name, genre, provider = null) {
  const route = routedFixtures[provider];
  const { policyId, libraryId } = await createPolicyEngineIntegrationFixture(db, {
    policyName: name, libraryName: name, libraryMediaType: route?.mediaType ?? 'movie',
  });
  await db.query('DELETE FROM policy_presets WHERE policy_id = $1', [policyId]);
  if (route) {
    const { rows: [config] } = await db.query(configInsert[provider], [name, `https://${provider}.invalid`, 'synthetic']);
    await db.query(`INSERT INTO library_arr_mappings
      (library_id, arr_type, arr_config_id, arr_root_folder_id, arr_root_folder_path, quality_profile_id)
      VALUES ($1,$2,$3,$4,$5,$6)`, [libraryId, provider, config.id, route.root, route.path, route.profile]);
  }
  const result = await applyPolicyInitialIntentEstablishment({
    dbClient: db, policyId, actorId: 7, request: {
      schema_version: 1,
      idempotency_key: randomUUID(),
      declared_intent: { purpose: [{ signal_type: 'genres', operator: 'include', values: { include: [genre] } }] },
    },
  });
  expect(result.establishment.applied).toBe(true);
}

function setNextId(table, id) {
  return db.query("SELECT setval(pg_get_serial_sequence($1, 'id'), $2::bigint, false)", [table, id]);
}

async function exportArchive() {
  return JSON.parse(JSON.stringify(await collectBackupSnapshot({ includePatterns: false })));
}

async function readGraph() {
  const { rows } = await db.query(`SELECT policy.name, policy.id AS policy_id, library.id AS library_id,
      receipt.id AS receipt_id, intent.id AS intent_id, event.id AS event_id, snapshot.id AS snapshot_id,
      receipt.idempotency_key, event.metadata ->> 'request_fingerprint' AS event_fingerprint,
      snapshot.snapshot_payload AS manifest, snapshot.restore_path, target.target_status,
      target.arr_type, target.arr_config_id, target.arr_root_folder_id, target.arr_root_folder_path,
      target.quality_profile_id, mapped.arr_type AS fallback_provider, mapped.arr_config_id AS fallback_config_id,
      mapped.arr_root_folder_id AS fallback_root_id, mapped.arr_root_folder_path AS fallback_root_path,
      mapped.quality_profile_id AS fallback_profile_id,
      library.arr_id AS direct_config_id, library.arr_type AS direct_provider,
      config.name AS config_name, (mapped.id IS NOT NULL) AS has_fallback
    FROM policy_initial_intent_establishments receipt
    JOIN library_policies policy ON policy.id = receipt.policy_id
    JOIN libraries library ON library.id = policy.library_id AND library.id = receipt.library_id
    JOIN policy_intents intent ON intent.id = receipt.intent_id AND intent.policy_id = policy.id
      AND intent.library_id = library.id AND intent.intent_version = 1 AND intent.active
    JOIN policy_intent_migration_events event ON event.id = receipt.migration_event_id
      AND event.intent_id = intent.id AND event.policy_id = policy.id AND event.event_type = 'initial_intent_established'
    JOIN policy_intent_rollback_snapshots snapshot ON snapshot.id = receipt.rollback_snapshot_id
      AND snapshot.intent_id = intent.id AND snapshot.policy_id = policy.id AND snapshot.snapshot_version = 1
    JOIN policy_intent_routing_targets target ON target.intent_id = intent.id AND target.library_id = library.id
    LEFT JOIN library_arr_mappings mapped ON mapped.library_id = library.id
    LEFT JOIN (
      SELECT 'radarr' AS provider, id, name FROM radarr_config
      UNION ALL SELECT 'sonarr', id, name FROM sonarr_config
    ) config ON config.provider = target.arr_type AND config.id = target.arr_config_id
    ORDER BY policy.name`);
  return rows;
}

function expectReexport(graph, { data }) {
  expect(data.policyInitialIntentEstablishments).toHaveLength(graph.length);
  for (const row of graph) {
    const receipt = data.policyInitialIntentEstablishments.find(entry => entry.id === row.receipt_id);
    expect(receipt).toMatchObject({
      idempotency_key: row.idempotency_key, policy_id: row.policy_id, library_id: row.library_id, intent_id: row.intent_id,
      migration_event_id: row.event_id, rollback_snapshot_id: row.snapshot_id,
    });
    const snapshot = data.policyIntentRollbackSnapshots.find(entry => entry.id === row.snapshot_id);
    expect(snapshot).toMatchObject({ policy_id: row.policy_id, intent_id: row.intent_id, restore_path: row.restore_path });
    expect(snapshot.snapshot_payload).toEqual(row.manifest);
  }
}

async function expectRestore(source, previous, restored) {
  expect(restored.map(row => row.name)).toEqual(source.map(row => row.name));
  for (const [index, row] of restored.entries()) {
    const original = source[index];
    const prior = previous[index];
    for (const key of ['policy_id', 'library_id', 'receipt_id', 'intent_id', 'event_id', 'snapshot_id']) {
      expect(row[key]).not.toBe(prior[key]);
    }
    expect(row.manifest).toEqual(original.manifest);
    expect(row.restore_path).toBe(original.restore_path);
    expect(row.manifest.policy_id).toBe(original.policy_id);
    expect(row.manifest.library_id).toBe(original.library_id);
    expect(row).toMatchObject({
      direct_config_id: null, direct_provider: null, target_status: original.target_status, arr_type: original.arr_type,
      idempotency_key: original.idempotency_key, event_fingerprint: original.event_fingerprint,
      arr_root_folder_id: original.arr_root_folder_id, arr_root_folder_path: original.arr_root_folder_path,
      quality_profile_id: original.quality_profile_id,
    });
    if (original.manifest.routing_target === null) {
      expect(row).toMatchObject({ target_status: 'missing', has_fallback: false, arr_config_id: null, config_name: null });
    } else {
      expect(row).toMatchObject({
        target_status: 'configured', has_fallback: true, config_name: row.name, fallback_provider: row.arr_type,
        fallback_root_id: row.arr_root_folder_id, fallback_root_path: row.arr_root_folder_path,
        fallback_profile_id: row.quality_profile_id,
      });
      expect(row.arr_config_id).not.toBe(prior.arr_config_id);
      expect(row.arr_config_id).toBe(row.fallback_config_id);
      expect(row.manifest.routing_target.arr_config_id).toBe(original.arr_config_id);
    }
    const status = await getPolicyInitialIntentEstablishmentReadiness({ dbClient: db, policyId: row.policy_id });
    expect(status.establishmentHistory.recovery).toMatchObject({
      stateId: 'rollback_manifest_invalid', rollbackAvailable: false, snapshotId: row.snapshot_id,
    });
  }
}

test('preserves routed and unrouted source manifests while remapping exact configuration links across two replaces', async () => {
  await db.query("INSERT INTO users (id, username, password_hash, role) VALUES (7,'archive-mapping-admin','synthetic','admin')");
  const sequences = [
    ['policy_intents', 'intent_id', '9007199254740992'],
    ['policy_initial_intent_establishments', 'receipt_id', '9007199254741092'],
    ['policy_intent_migration_events', 'event_id', '9007199254741192'],
    ['policy_intent_rollback_snapshots', 'snapshot_id', '9007199254741292'],
  ];
  for (const [table, , firstId] of sequences) await setNextId(table, firstId);

  await seedEstablishment('Mapping A', 'Animation');
  await seedEstablishment('Mapping B', 'Action', 'radarr');
  await seedEstablishment('Mapping C', 'Comedy', 'sonarr');
  const source = await readGraph();
  for (const [, column, firstId] of sequences) {
    const adjacentIds = [0n, 1n, 2n].map(offset => String(BigInt(firstId) + offset));
    expect(source.map(row => row[column])).toEqual(adjacentIds);
  }
  expect(source.map(row => row.manifest.routing_target?.arr_type ?? null)).toEqual([null, 'radarr', 'sonarr']);
  expect(new Set(source.map(row => row.event_fingerprint)).size).toBe(3);
  const firstArchive = await exportArchive();
  expectReexport(source, firstArchive);
  await setNextId('libraries', 4700);
  await setNextId('library_policies', 4800);
  await setNextId('radarr_config', 4900);
  await setNextId('sonarr_config', 5900);

  await db.withTransaction(client => restoreAllTables(client, firstArchive, 'replace'));
  const firstRestore = await readGraph();
  await expectRestore(source, source, firstRestore);
  const secondArchive = await exportArchive();
  expectReexport(firstRestore, secondArchive);

  await db.withTransaction(client => restoreAllTables(client, secondArchive, 'replace'));
  await expectRestore(source, firstRestore, await readGraph());
});
