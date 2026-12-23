/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import fs from 'node:fs';
import path from 'node:path';
import { createMigrationRunner } from '../../config/migrations.mjs';
import { createContractGate } from '../../services/contractGate.mjs';
import { buildDumpManifest, readPreContractEvidence } from '../../services/preContractDump/manifest.mjs';
import { newEntryId } from '../../services/preContractDump/storage.mjs';
import { RECONCILE_BATCH_SIZE } from '../../services/uuidReconcile/batch.mjs';
import { UUID_RECONCILE_REGISTRY } from '../../services/uuidReconcile/registry.mjs';
import { createReconcileWorker } from '../../services/uuidReconcile/worker.mjs';

/**
 * The real migration runner as the rehearsal drives it: per-file durations from the
 * runner's `migration_committed` event, the contract gate with the reconcile registry and a
 * backup evidence reader, and a loop that answers a held outcome the way upgrade
 * maintenance would. A reconcile hold runs the reconciler to completion; a failed attempt
 * is retried at once (the gate's waits are zero here). Any other hold ends the step.
 */

export const MAX_MIGRATION_ROUNDS = 8;
/** The packaged migration directory every rehearsal runner reads (through a filtered view). */
export const REHEARSAL_MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../../../database/migrations');
const quietLogger = Object.freeze({ debug() {}, info() {}, warn() {}, error() {} });

/** The text the runner executes for a packaged file (BOM removed, as the runner does). */
export function readPackagedMigration(filename, base = fs) {
  return base.readFileSync(path.join(REHEARSAL_MIGRATIONS_DIR, filename), 'utf8').replace(/^﻿/, '');
}

/** A file system view of the migration directory that only lists `allowed` files. */
export function filteredMigrationFileSystem(allowed, base = fs) {
  const names = new Set(allowed);
  return {
    existsSync: path => base.existsSync(path),
    readdirSync: (path, ...rest) => base.readdirSync(path, ...rest).filter(name => names.has(String(name))),
    readFileSync: (...args) => base.readFileSync(...args),
  };
}

/** In-memory migration files (the gated fixtures). */
export function memoryMigrationFileSystem(files) {
  return {
    existsSync: () => true,
    readdirSync: () => Object.keys(files),
    readFileSync: file => {
      const name = String(file).split(/[\\/]/).at(-1);
      if (!Object.hasOwn(files, name)) throw new Error('rehearsal_migration_missing');
      return files[name];
    },
  };
}

function memoryStorage(manifests) {
  return {
    list: async () => manifests.flatMap(manifest => [
      { name: `${manifest.dumpId}.dump`, id: manifest.dumpId, kind: 'dump' },
      { name: `${manifest.dumpId}.manifest.json`, id: manifest.dumpId, kind: 'manifest' },
    ]),
    readJson: async name => manifests.find(manifest => `${manifest.dumpId}.manifest.json` === name) ?? null,
    stat: async name => {
      const manifest = manifests.find(entry => `${entry.dumpId}.dump` === name);
      return manifest ? { bytes: manifest.bytes } : null;
    },
  };
}

/**
 * Backup evidence for the contract gate from the rehearsal's own verified pre-migration dump:
 * the gate asks for the file it is about to apply and the ledger it sees, and gets a manifest
 * for exactly that identity carrying the real dump's size, digest and creation time, checked
 * by the production evidence reader (so a dump older than the freshness window still holds).
 */
export function createRehearsalEvidenceReader({ dump, serverVersionNum, pgDumpVersion }) {
  const requests = [];
  const reader = async ({ identity, attestation, now }) => {
    requests.push(identity.heldBefore);
    const createdAt = new Date(dump.createdAt);
    const manifest = buildDumpManifest({ dumpId: newEntryId('pcd', createdAt), createdAt: createdAt.toISOString(),
      bytes: Number(dump.bytes), sha256: dump.sha256, serverVersionNum, pgDumpVersion, databaseBytes: Number(dump.databaseBytes ?? 0),
      ledgerCount: identity.ledgerCount, ledgerDigest: identity.ledgerDigest, heldBefore: identity.heldBefore, buildRevision: 'unknown',
      tableDataEntries: dump.tableDataEntries, verification: { list: 'ok', readThrough: 'ok' } });
    return readPreContractEvidence({ storage: memoryStorage([manifest]), identity, attestation, now });
  };
  reader.requests = requests;
  return reader;
}

/** Runs reconciler ticks on one session until a tick reports idle. Returns the tick count. */
export async function reconcileToCompletion({ pool, registry = UUID_RECONCILE_REGISTRY, logger = quietLogger, maxTicks = 2_000 }) {
  const client = await pool.connect();
  try {
    const worker = createReconcileWorker({ registry, fence: 'exclusive', logger,
      bounds: { batchSize: RECONCILE_BATCH_SIZE, maxBatches: 50, maxMs: 10_000 } });
    for (let tick = 1; tick <= maxTicks; tick += 1) {
      const result = await worker.tick({ query: (...args) => client.query(...args) });
      if (result.status === 'idle') return tick;
      if (result.status === 'error') throw new Error(`The reconciler failed on ${result.referenceId}: ${result.reasonId}`);
    }
    throw new Error('The reconciler did not finish');
  } finally {
    client.release();
  }
}

/**
 * Runs pending migrations until none remain. Returns `{ files, rounds, holds, reconcileTicks }`
 * where `files` lists every committed file with its duration and class.
 */
export async function migrateToCompletion({ dbClient, pool, fileSystem, env = { MIGRATIONS_DIR: REHEARSAL_MIGRATIONS_DIR }, registry = UUID_RECONCILE_REGISTRY,
  readEvidence, onEvent = () => {}, maxRounds = MAX_MIGRATION_ROUNDS }) {
  const files = [];
  const holds = [];
  let reconcileTicks = 0;
  const contractGate = createContractGate({ registry, readEvidence, backoffMs: [0, 0] });
  const events = (event, context) => {
    if (event === 'migration_committed') {
      files.push({ migration: context.migration, durationMs: context.durationMs, migrationClass: context.migrationClass ?? null });
    }
    onEvent(event, context);
  };
  for (let round = 1; round <= maxRounds; round += 1) {
    const runner = createMigrationRunner({ dbClient, env, ...(fileSystem ? { fileSystem } : {}), contractGate, returnHeldOutcome: true, onEvent: events });
    const outcome = await runner.run();
    if (outcome?.status !== 'held') return { files, rounds: round, holds, reconcileTicks, outcome };
    holds.push({ heldBefore: outcome.heldBefore, reasons: [...outcome.reasons] });
    const reasons = new Set(outcome.reasons);
    if (reasons.has('reconcile_incomplete')) {
      reconcileTicks += await reconcileToCompletion({ pool, registry });
      continue;
    }
    if ([...reasons].every(reason => reason === 'contract_attempt_failed')) continue;
    throw new Error(`The migration held at ${outcome.heldBefore} for ${outcome.reasons.join(', ')}, which the rehearsal cannot answer`);
  }
  throw new Error('The migrations did not complete within the rehearsal round limit');
}
