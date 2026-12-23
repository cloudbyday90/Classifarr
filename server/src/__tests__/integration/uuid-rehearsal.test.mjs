/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, test } from '@jest/globals';
import Docker from 'dockerode';
import { getDockerConnection } from './runtime.mjs';
import { runUuidRehearsal } from '../../scripts/uuidRehearsal/pipeline.mjs';
import { createRunId, toReceiptJson, validateReceipt } from '../../scripts/uuidRehearsal/receipt.mjs';

/*
 * The whole key-replacement rehearsal on the built-in synthetic installation at two copies,
 * in its own disposable container: reference build from the pinned release, seed, supplement,
 * amplify, evidence digests, pre-migration dump, the real runner with the contract gate and
 * reconciler, verification, restore into a second database, and both interruption drills.
 * Durations are recorded in the receipt but never asserted here.
 */

const EXPECTED_CHECKS = ['source_matches_pinned_release', 'id_fields_declared', 'amplified_references_resolve', 'migration_time_budget',
  'preparation_step_time', 'ledger_complete', 'evidence_unchanged_by_migration', 'references_after_migration', 'restore_matches_source', 'restore_matches_pinned_release',
  'restore_ledger', 'evidence_unchanged_by_restore', 'restore_counts_and_references', 'interruption_pending_files',
  'interruption_gated_boundaries'];

test('the synthetic rehearsal at two copies passes every check, keeps a valid receipt and removes its container', async () => {
  let containerId = null;
  const receipt = validateReceipt(toReceiptJson(await runUuidRehearsal({ source: { kind: 'synthetic' }, copies: 2, seed: 11,
    runId: createRunId(), onContainer: handle => { containerId = handle.containerId; } })));

  expect(receipt.failure).toBeNull();
  expect(receipt.outcome).toBe('passed');
  expect(receipt.checks.map(check => check.id)).toEqual(EXPECTED_CHECKS);
  expect(receipt.checks.filter(check => check.status === 'failed')).toEqual([]);
  // Below ten copies the per-file budget is recorded, not enforced.
  expect(receipt.checks.find(check => check.id === 'migration_time_budget').status).toBe('recorded');
  expect(receipt.migration.budgetEnforced).toBe(false);

  expect(receipt.source).toMatchObject({ kind: 'synthetic', dumpBytes: null });
  for (const surface of ['discord_notification_deliveries', 'classification_queue_decision_witnesses', 'classification_retry_lineage_proofs']) {
    expect(receipt.source.supplements[surface].status).toBe('supplemented');
  }
  // Every synthetic row is scanned for ID-like JSON fields the manifest does not list.
  expect(receipt.idScan.columns).toBeGreaterThan(100);
  expect(receipt.idScan.rows).toBeGreaterThan(0);
  expect(receipt.idScan.incomplete).toEqual([]);
  expect(receipt.fidelity.selfReferences).toEqual(['content_presets.based_on_preset_id', 'policy_intents.replaced_by_intent_id']);
  expect(receipt.fidelity.vectorIndexesRebuilt).toEqual(['classification_embeddings.idx_embeddings_hnsw',
    'classification_embeddings.idx_embeddings_image_hnsw']);
  const users = receipt.fidelity.tables.find(table => table.table === 'users');
  expect(users.rowsAfter).toBe(users.rowsBefore * 2);
  const ledger = receipt.fidelity.tables.find(table => table.table === 'schema_migrations');
  expect(ledger).toMatchObject({ amplified: false });
  expect(ledger.rowsAfter).toBe(ledger.rowsBefore);

  expect(receipt.identifiers.pendingMigrations.length).toBeGreaterThan(0);
  expect(receipt.migration.files.map(file => file.migration)).toEqual(receipt.identifiers.pendingMigrations);
  expect(receipt.evidence.afterMigration).toEqual(receipt.evidence.beforeMigration);
  expect(receipt.evidence.afterRestore).toEqual(receipt.evidence.beforeMigration);
  expect(receipt.counts.afterRestore).toEqual(receipt.counts.beforeMigration);
  expect(receipt.interruption.pendingFiles.files.every(file => file.terminated && file.ledgerUnchanged && file.recovered)).toBe(true);
  expect(receipt.interruption.gated.boundaries).toHaveLength(receipt.interruption.gated.statements + 1);
  expect(receipt.interruption.gated.boundaries.every(entry => entry.held.includes('contract_attempt_failed') && entry.catalogConverged)).toBe(true);
  // The rebuild class runs through the same gate: every boundary holds as a failed attempt and converges.
  expect(receipt.interruption.gated.rebuild.boundaries).toHaveLength(receipt.interruption.gated.rebuild.statements + 1);
  expect(receipt.interruption.gated.rebuild.boundaries.every(entry => entry.held.includes('contract_attempt_failed')
    && entry.gateFailure === 'connection_lost' && entry.ledgerUnchanged && entry.catalogUnchanged && entry.catalogConverged)).toBe(true);
  expect(receipt.disk.admitted).toBe(true);

  expect(containerId).toMatch(/^[a-f0-9]{12,64}$/);
  const docker = new Docker(getDockerConnection().options);
  await expect(docker.getContainer(containerId).inspect()).rejects.toMatchObject({ statusCode: 404 });
}, 300_000);
