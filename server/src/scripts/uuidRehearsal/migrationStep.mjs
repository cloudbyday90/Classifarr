/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import fs from 'node:fs';
import path from 'node:path';
import { createMigrationRunner } from '../../config/migrations.mjs';
import { createContractGate } from '../../services/contractGate.mjs';
import { buildDumpManifest, readPreContractEvidence } from '../../services/preContractDump/manifest.mjs';
import { newEntryId } from '../../services/preContractDump/storage.mjs';
import { RECONCILE_BATCH_SIZE, runReconcileBatch } from '../../services/uuidReconcile/batch.mjs';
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
/**
 * The longest one preparation step may take at ten times the real size. The application stops a
 * step's statement after 5 seconds; staying at a fifth of that leaves room for slower disks.
 */
export const RECONCILE_STEP_LIMIT_MS = 1_000;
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
 * for exactly that identity carrying the real dump's size, digest and times, checked
 * by the production evidence reader (so a dump older than the freshness window still holds).
 */
export function createRehearsalEvidenceReader({ dump, serverVersionNum, pgDumpVersion }) {
  const requests = [];
  const reader = async ({ identity, attestation, now }) => {
    requests.push(identity.heldBefore);
    const createdAt = new Date(dump.createdAt);
    const completedAt = new Date(dump.completedAt);
    const manifest = buildDumpManifest({ dumpId: newEntryId('pcd', createdAt), createdAt: createdAt.toISOString(),
      completedAt: completedAt.toISOString(), bytes: Number(dump.bytes), sha256: dump.sha256, serverVersionNum, pgDumpVersion, databaseBytes: Number(dump.databaseBytes ?? 0),
      ledgerCount: identity.ledgerCount, ledgerDigest: identity.ledgerDigest, heldBefore: identity.heldBefore, buildRevision: 'unknown',
      tableDataEntries: dump.tableDataEntries, verification: { list: 'ok', readThrough: 'ok' } });
    return readPreContractEvidence({ storage: memoryStorage([manifest]), identity, attestation, now });
  };
  reader.requests = requests;
  return reader;
}

/** Per enrolment, in the order they ran: how many preparation steps, and the slowest. */
export function collectReconcileSteps() {
  const enrolments = new Map();
  return {
    record({ referenceId, durationMs }) {
      const entry = enrolments.get(referenceId) ?? { referenceId, steps: 0, slowestMs: 0 };
      entry.steps += 1;
      entry.slowestMs = Math.max(entry.slowestMs, Math.round(durationMs));
      enrolments.set(referenceId, entry);
    },
    summary: () => [...enrolments.values()].map(entry => ({ ...entry })),
  };
}

/** The rehearsal's verdict on the preparation steps: `{ status, detail }`. */
export function assessReconcileSteps({ steps, enforced }) {
  if (!steps.length) return { status: 'recorded', detail: 'No existing records needed preparation' };
  const slow = steps.filter(entry => entry.slowestMs > RECONCILE_STEP_LIMIT_MS);
  if (!enforced) return { status: 'recorded', detail: `Slowest steps recorded only: ${steps.map(entry => `${entry.referenceId} ${entry.slowestMs} ms`).join(', ')}` };
  if (!slow.length) return { status: 'passed', detail: `Every preparation step finished within ${RECONCILE_STEP_LIMIT_MS} ms` };
  return { status: 'failed', detail: `${slow.map(entry => `A step of ${entry.referenceId} took ${entry.slowestMs} ms`).join('; ')} (limit ${
    RECONCILE_STEP_LIMIT_MS} ms). Add an index for the rows still to prepare in the file that adds the column` };
}

/** Runs reconciler ticks on one session until a tick reports idle. Returns the tick count. `onStep` gets every batch's duration. */
export async function reconcileToCompletion({ pool, registry = UUID_RECONCILE_REGISTRY, logger = quietLogger, maxTicks = 2_000,
  runBatch = runReconcileBatch, onStep = () => {} }) {
  const timedBatch = async options => {
    const started = performance.now();
    try {
      return await runBatch(options);
    } finally {
      onStep({ referenceId: options.enrolment.referenceId, durationMs: performance.now() - started });
    }
  };
  const client = await pool.connect();
  try {
    const worker = createReconcileWorker({ registry, fence: 'exclusive', logger, runBatch: timedBatch,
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
 * Runs pending migrations until none remain. Returns `{ files, rounds, holds, reconcileTicks,
 * reconcileSteps }` where `files` lists every committed file with its duration and class and
 * `reconcileSteps` each enrolment's slowest preparation step.
 */
export async function migrateToCompletion({ dbClient, pool, fileSystem, env = { MIGRATIONS_DIR: REHEARSAL_MIGRATIONS_DIR }, registry = UUID_RECONCILE_REGISTRY,
  readEvidence, onEvent = () => {}, maxRounds = MAX_MIGRATION_ROUNDS }) {
  const files = [];
  const holds = [];
  let reconcileTicks = 0;
  const steps = collectReconcileSteps();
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
    if (outcome?.status !== 'held') return { files, rounds: round, holds, reconcileTicks,
      reconcileSteps: steps.summary(), outcome };
    holds.push({ heldBefore: outcome.heldBefore, reasons: [...outcome.reasons] });
    const reasons = new Set(outcome.reasons);
    if (reasons.has('reconcile_incomplete')) {
      reconcileTicks += await reconcileToCompletion({ pool, registry, onStep: steps.record });
      continue;
    }
    if ([...reasons].every(reason => reason === 'contract_attempt_failed')) continue;
    throw new Error(`The migration held at ${outcome.heldBefore} for ${outcome.reasons.join(', ')}, which the rehearsal cannot answer`);
  }
  throw new Error('The migrations did not complete within the rehearsal round limit');
}
