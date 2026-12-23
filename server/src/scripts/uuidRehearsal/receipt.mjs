/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

/**
 * The rehearsal receipt: the one file a run keeps, `.tmp/uuid-rehearsal/<run-id>/receipt.json`.
 * It records what was rehearsed (source kind and its limitation, copies, fidelity), the
 * image and schema identifiers, sizes, per-file migration durations, row counts, evidence
 * digests at each stage, and pass, fail or skip for every check. Containers, databases and
 * dumps are always removed; nothing else is written.
 */

export const REHEARSAL_RECEIPT_CONTRACT = 'classifarr.uuid-rehearsal-receipt.v1';
export const REHEARSAL_RECEIPT_ROOT = path.resolve(import.meta.dirname, '../../../../.tmp/uuid-rehearsal');
export const SOURCE_LIMITATION = 'One small instance plus synthetic supplements: the source is either the built-in synthetic '
  + 'installation or a single dump, with synthetic rows added only for surfaces it leaves empty. Amplified copies repeat its '
  + 'shape; they do not add the variety of other installations.';
const RUN_ID = /^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}$/;

export const CHECK_STATUSES = Object.freeze(['passed', 'failed', 'skipped', 'recorded']);

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const instant = z.string().refine(value => /Z$/.test(value) && !Number.isNaN(Date.parse(value)));
const hex64 = z.string().regex(/^[a-f0-9]{64}$/);
const checkId = z.string().regex(/^[a-z][a-z0-9_]{2,63}$/);
const digestEntry = z.strictObject({ status: z.enum(['hashed', 'absent']), rows: count, sha256: hex64.nullable() });

const scannedColumn = z.strictObject({ column: z.string().max(130), phase: z.number().int().min(1).max(8) });
const scannedFields = z.array(scannedColumn.extend({ fields: z.array(z.string()).min(1) }));

const checkSchema = z.strictObject({
  id: checkId,
  status: z.enum(CHECK_STATUSES),
  detail: z.string().max(4_000),
});

const fileSchema = z.strictObject({
  migration: z.string().regex(/^[A-Za-z0-9_.+-]{1,200}\.sql$/),
  durationMs: count,
  migrationClass: z.string().nullable(),
  overBudget: z.boolean(),
});

const boundarySchema = z.strictObject({ boundary: count, terminated: z.boolean(), held: z.array(z.string()),
  gateFailure: z.string().nullable(), ledgerUnchanged: z.boolean(), catalogUnchanged: z.boolean(),
  ledgerConverged: z.boolean(), catalogConverged: z.boolean() });

export const receiptSchema = z.strictObject({
  contract: z.literal(REHEARSAL_RECEIPT_CONTRACT),
  runId: z.string().regex(RUN_ID),
  startedAt: instant,
  finishedAt: instant,
  outcome: z.enum(['passed', 'failed', 'refused']),
  failure: z.string().max(4_000).nullable(),
  source: z.strictObject({
    kind: z.enum(['synthetic', 'dump']),
    dumpBytes: count.nullable(),
    dumpSha256: hex64.nullable(),
    limitation: z.literal(SOURCE_LIMITATION),
    supplements: z.record(z.string(), z.strictObject({ status: z.enum(['supplemented', 'present', 'no_parents']), rows: count })),
  }),
  copies: z.number().int().min(1).max(20),
  seed: count,
  identifiers: z.strictObject({
    sourceCommit: z.string().regex(/^(?:[a-f0-9]{40}|unknown)$/),
    image: z.string().max(200),
    containerId: z.string().regex(/^[a-f0-9]{12,64}$/).nullable(),
    serverVersion: z.string().max(200).nullable(),
    pgDumpVersion: z.string().max(40).nullable(),
    extensions: z.array(z.strictObject({ name: z.string(), version: z.string() })),
    pinnedRelease: z.strictObject({ tag: z.string(), commit: z.string().regex(/^[a-f0-9]{40}$/) }),
    referenceManifestSha256: hex64,
    amplifierHintsSha256: hex64,
    baselineLedgerCount: count,
    baselineLedgerDigest: hex64.nullable(),
    pendingMigrations: z.array(z.string()),
  }),
  idScan: z.strictObject({ columns: count, rows: count, absent: z.array(z.string()), opaque: z.array(z.string()),
    incomplete: z.array(scannedColumn), undeclared: scannedFields, numberedMembers: scannedFields }).nullable(),
  disk: z.strictObject({
    admitted: z.boolean(),
    freeBytes: count.nullable(),
    estimatedBytes: count.nullable(),
    requiredBytes: count.nullable(),
    measurements: z.array(z.strictObject({ where: z.string().max(400), freeBytes: count })),
    note: z.string().max(1_000).nullable(),
    reason: z.string().max(1_000).nullable(),
  }).nullable(),
  fidelity: z.strictObject({
    copies: z.number().int().min(1),
    gap: count,
    amplifiedTables: count,
    notAmplifiedTables: count,
    rowsBefore: count,
    rowsAfter: count,
    vectorIndexesRebuilt: z.array(z.string()),
    selfReferences: z.array(z.string()),
    notAmplified: z.array(z.strictObject({ table: z.string(), category: z.string(), rows: count })),
    tables: z.array(z.strictObject({ table: z.string(), amplified: z.boolean(), rowsBefore: count, rowsAfter: count })),
  }).nullable(),
  sizes: z.record(z.string(), count),
  timings: z.record(z.string(), count),
  connectionRetries: count,
  counts: z.strictObject({
    beforeMigration: z.record(z.string(), count),
    afterMigration: z.record(z.string(), count),
    afterRestore: z.record(z.string(), count),
  }),
  evidence: z.strictObject({
    immutableEntries: count,
    externalOnly: z.array(z.string()),
    beforeMigration: z.record(z.string(), digestEntry),
    afterMigration: z.record(z.string(), digestEntry),
    afterRestore: z.record(z.string(), digestEntry),
  }),
  migration: z.strictObject({
    budgetMs: count,
    budgetEnforced: z.boolean(),
    files: z.array(fileSchema),
    rounds: count,
    holds: z.array(z.strictObject({ heldBefore: z.string(), reasons: z.array(z.string()) })),
    reconcileTicks: count,
    reconcileSteps: z.array(z.strictObject({ referenceId: z.string().max(130), steps: count, slowestMs: count })),
    evidenceRequests: z.array(z.string()),
  }),
  verification: z.record(z.string(), z.record(z.string(), z.union([z.string(), z.number()]))),
  interruption: z.strictObject({
    pendingFiles: z.strictObject({
      seed: count,
      files: z.array(z.strictObject({ migration: z.string(), point: z.string(), actualPoint: z.string().nullable(), delayMs: count,
        terminated: z.boolean(), attempt: z.string().max(400), ledgerUnchanged: z.boolean(), catalogUnchanged: z.boolean(),
        recovered: z.boolean(), rerunRounds: count })),
      ledgerConverged: z.boolean(),
      catalogConverged: z.boolean(),
      findings: z.array(z.string()),
    }).nullable(),
    gated: z.strictObject({
      contract: z.string(),
      statements: count,
      boundaries: z.array(boundarySchema),
      rebuild: z.strictObject({ file: z.string(), statements: count, boundaries: z.array(boundarySchema) }),
      findings: z.array(z.string()),
    }).nullable(),
  }),
  checks: z.array(checkSchema),
});

/** `20261212T101500Z-1a2b3c4d`: sortable, and unique enough for a local directory name. */
export function createRunId(now = new Date(), random = () => randomBytes(4).toString('hex')) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.[0-9]{3}Z$/, 'Z');
  const id = `${stamp}-${random()}`;
  if (!RUN_ID.test(id)) throw new Error('rehearsal_run_id_invalid');
  return id;
}

/** BigInt values become numbers (every size and count here is far below 2^53). */
export function toReceiptJson(value) {
  return JSON.parse(JSON.stringify(value, (_key, item) => {
    if (typeof item !== 'bigint') return item;
    if (item > BigInt(Number.MAX_SAFE_INTEGER) || item < 0n) throw new Error('rehearsal_receipt_value_out_of_range');
    return Number(item);
  }));
}

/** Throws with every schema issue when the receipt is out of contract. */
export function validateReceipt(receipt) {
  const parsed = receiptSchema.safeParse(receipt);
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues.slice(0, 12).map(issue => `${issue.path.join('.') || '(root)'}: ${issue.message}`);
  throw new Error(`The rehearsal receipt is out of contract: ${issues.join('; ')}`);
}

/** An empty receipt for `runId`; the pipeline fills it in as it goes. */
export function createReceipt({ runId, startedAt, source, copies, seed }) {
  return {
    contract: REHEARSAL_RECEIPT_CONTRACT,
    runId,
    startedAt,
    finishedAt: startedAt,
    outcome: 'failed',
    failure: null,
    source: { kind: source.kind, dumpBytes: source.kind === 'dump' ? Number(source.bytes) : null, dumpSha256: null,
      limitation: SOURCE_LIMITATION, supplements: {} },
    copies,
    seed,
    identifiers: { sourceCommit: 'unknown', image: '', containerId: null, serverVersion: null, pgDumpVersion: null, extensions: [],
      pinnedRelease: { tag: '', commit: '0'.repeat(40) }, referenceManifestSha256: '0'.repeat(64),
      amplifierHintsSha256: '0'.repeat(64), baselineLedgerCount: 0, baselineLedgerDigest: null, pendingMigrations: [] },
    idScan: null,
    disk: null,
    fidelity: null,
    sizes: {},
    timings: {},
    connectionRetries: 0,
    counts: { beforeMigration: {}, afterMigration: {}, afterRestore: {} },
    evidence: { immutableEntries: 0, externalOnly: [], beforeMigration: {}, afterMigration: {}, afterRestore: {} },
    migration: { budgetMs: 0, budgetEnforced: false, files: [], rounds: 0, holds: [], reconcileTicks: 0, reconcileSteps: [],
      evidenceRequests: [] },
    verification: {},
    interruption: { pendingFiles: null, gated: null },
    checks: [],
  };
}

/** Writes the validated receipt under `root/<runId>/receipt.json` and returns its path. */
export function writeReceipt(receipt, { root = REHEARSAL_RECEIPT_ROOT, fileSystem = fs } = {}) {
  const valid = validateReceipt(toReceiptJson(receipt));
  if (!RUN_ID.test(valid.runId)) throw new Error('rehearsal_run_id_invalid');
  const directory = path.join(root, valid.runId);
  fileSystem.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, 'receipt.json');
  fileSystem.writeFileSync(file, `${JSON.stringify(valid, null, 2)}\n`, 'utf8');
  return file;
}
