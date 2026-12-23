/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { isAttestationId, isDumpId } from './storage.mjs';

/**
 * The pre-contract backup's evidence. A verified dump has a sidecar manifest
 * `<id>.manifest.json`, written last and atomically; the manifest, not the
 * `schema_upgrade_work` row, is what an update's contract trusts for a dump. An
 * administrator's attestation has no file; it is saved in the work row (see attestation.mjs)
 * and checked by the same identity and freshness rules.
 */
export const PRE_CONTRACT_DUMP_CONTRACT = 'classifarr.pre-contract-dump.v1';
export const PRE_CONTRACT_ATTESTATION_CONTRACT = 'classifarr.pre-contract-attestation.v1';
/**
 * Evidence must be this recent when the update applies. The automatic re-run follows within
 * seconds of a backup's completion, which is where the time starts: a slow backup is as good as a
 * quick one, because nothing but its own bookkeeping writes in upgrade maintenance.
 */
export const PRE_CONTRACT_EVIDENCE_FRESHNESS_MS = 60 * 60 * 1000;
const CLOCK_SKEW_MS = 5 * 60 * 1000;

const hex64 = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const instant = z.string().max(40).refine(value => /Z$/.test(value) && !Number.isNaN(Date.parse(value)));
const migrationFile = z.string().regex(/^[A-Za-z0-9_.+-]{1,200}\.sql$/);
const buildRevision = z.string().regex(/^(?:[a-f0-9]{40}|unknown)$/);

const dumpManifestSchema = z.strictObject({
  contract: z.literal(PRE_CONTRACT_DUMP_CONTRACT),
  dumpId: z.string().refine(isDumpId),
  createdAt: instant,
  completedAt: instant,
  bytes: count.positive(),
  sha256: hex64,
  serverVersionNum: count,
  pgDumpVersion: z.string().max(14).refine(value => {
    const parts = value.split('.');
    return parts.length <= 3 && parts.every(part => /^\d{1,4}$/.test(part)) && parts[0].length <= 3;
  }),
  databaseBytes: count,
  ledgerCount: count,
  ledgerDigest: hex64,
  heldBefore: migrationFile,
  buildRevision,
  tableDataEntries: count,
  verification: z.strictObject({ list: z.enum(['ok', 'failed']), readThrough: z.enum(['ok', 'failed']) }),
});

const attestationSchema = z.strictObject({
  contract: z.literal(PRE_CONTRACT_ATTESTATION_CONTRACT),
  attestationId: z.string().refine(isAttestationId),
  createdAt: instant,
  heldBefore: migrationFile,
  ledgerDigest: hex64,
  ledgerCount: count,
  buildRevision,
  attestedBy: z.strictObject({ userId: z.string().min(1).max(64), username: z.string().max(64) }),
  unavailableReason: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
  statement: z.literal('I have a current backup of this database taken by other means.'),
});

export const ATTESTATION_STATEMENT = 'I have a current backup of this database taken by other means.';

/**
 * SHA-256 of the applied migration file names, sorted by code unit order, so the digest never
 * depends on a database collation. It identifies the schema a dump was taken from.
 */
export function computeLedgerDigest(filenames) {
  const sorted = [...filenames].map(String).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash('sha256').update(`classifarr.schema-ledger.v1\n${sorted.join('\n')}`).digest('hex');
}

/** `CLASSIFARR_BUILD_REVISION` when it is a full commit id, else `unknown` (the migration diagnostic rule). */
export function readBuildRevision(environment = process.env) {
  return /^[a-f0-9]{40}$/.test(environment.CLASSIFARR_BUILD_REVISION || '') ? environment.CLASSIFARR_BUILD_REVISION : 'unknown';
}

export function parseDumpManifest(value) {
  const parsed = dumpManifestSchema.safeParse(value);
  return parsed.success ? Object.freeze({ ...parsed.data, verification: Object.freeze({ ...parsed.data.verification }) }) : null;
}

export function parseAttestation(value) {
  const parsed = attestationSchema.safeParse(value);
  return parsed.success ? Object.freeze({ ...parsed.data, attestedBy: Object.freeze({ ...parsed.data.attestedBy }) }) : null;
}

/** Builds and validates a manifest; throws when any field is out of contract. */
export function buildDumpManifest(fields) {
  const manifest = parseDumpManifest({ contract: PRE_CONTRACT_DUMP_CONTRACT, ...fields });
  if (!manifest) throw new Error('pre_contract_manifest_invalid');
  return manifest;
}

export function buildAttestation(fields) {
  const attestation = parseAttestation({ contract: PRE_CONTRACT_ATTESTATION_CONTRACT, statement: ATTESTATION_STATEMENT, ...fields });
  if (!attestation) throw new Error('pre_contract_attestation_invalid');
  return attestation;
}

const invalid = reason => Object.freeze({ valid: false, reason });

function checkIdentityAndAge(record, identity, now, freshnessMs) {
  if (record.ledgerDigest !== identity?.ledgerDigest) return invalid('ledger_changed');
  if (record.heldBefore !== identity?.heldBefore) return invalid('different_contract');
  // An attestation has one time; a backup's age counts from when it was finished and verified.
  const age = now.getTime() - Date.parse(record.completedAt ?? record.createdAt);
  if (age < -CLOCK_SKEW_MS) return invalid('created_in_future');
  if (age > freshnessMs) return invalid('stale');
  return null;
}

/**
 * Whether a dump is the contract's admission evidence. Valid means: the manifest parses; both
 * verifications are `ok`; the dump file exists with the recorded byte length; `ledgerDigest`
 * equals the current ledger's; `heldBefore` is the gated file about to run; and `completedAt`
 * is within the freshness window. The hash was verified when the dump was written and is not
 * recomputed here.
 *
 * `file` is `{ bytes }` from a stat of `<dumpId>.dump`, or null when it is absent. `identity`
 * is `{ heldBefore, ledgerDigest }`. Reasons: `manifest_invalid`, `unverified`,
 * `file_missing`, `length_mismatch`, `ledger_changed`, `different_contract`,
 * `created_in_future`, `stale`.
 */
export function isDumpValidForContract({ manifest, file, identity, now = new Date(),
  freshnessMs = PRE_CONTRACT_EVIDENCE_FRESHNESS_MS }) {
  const parsed = parseDumpManifest(manifest);
  if (!parsed) return invalid('manifest_invalid');
  if (parsed.verification.list !== 'ok' || parsed.verification.readThrough !== 'ok') return invalid('unverified');
  if (!file) return invalid('file_missing');
  if (file.bytes !== parsed.bytes) return invalid('length_mismatch');
  return checkIdentityAndAge(parsed, identity, now, freshnessMs) ?? Object.freeze({ valid: true, reason: null });
}

/**
 * An administrator's attestation is checked exactly like a dump, without a file: it is valid
 * for one contract (the same `heldBefore` and `ledgerDigest`) and within the same freshness
 * window. Reasons: `attestation_invalid`, `ledger_changed`, `different_contract`,
 * `created_in_future`, `stale`.
 */
export function isAttestationValidForContract({ attestation, identity, now = new Date(),
  freshnessMs = PRE_CONTRACT_EVIDENCE_FRESHNESS_MS }) {
  const parsed = parseAttestation(attestation);
  if (!parsed) return invalid('attestation_invalid');
  return checkIdentityAndAge(parsed, identity, now, freshnessMs) ?? Object.freeze({ valid: true, reason: null });
}

/**
 * Reads every manifest in the backup directory, plus the attestation saved in the work row
 * when there is one, and evaluates each against `identity`. Never throws: an absent or unsafe
 * directory has no dumps (`readable: false` for unsafe). `status` is `valid` (the newest
 * valid evidence is `evidence`), `stale` (this contract has evidence that is too old) or
 * `none`. `dumps` lists every parsed manifest, for retention.
 */
export async function readPreContractEvidence({ storage, identity, attestation = null, now = new Date(),
  freshnessMs = PRE_CONTRACT_EVIDENCE_FRESHNESS_MS }) {
  const candidates = [];
  if (attestation) {
    const validity = isAttestationValidForContract({ attestation, identity, now, freshnessMs });
    candidates.push({ kind: 'attestation', id: attestation.attestationId, createdAt: attestation.createdAt, validity });
  }
  let entries = [];
  let readable = true;
  try { entries = await storage.list(); } catch { readable = false; }
  const dumps = [];
  // A dump being restored (or whose restore records were not saved yet) is never contract evidence.
  const restoring = new Set(entries.filter(entry => entry.kind === 'restore_marker').map(entry => entry.id));
  for (const entry of entries) {
    if (entry.kind === 'manifest') {
      const manifest = parseDumpManifest(await storage.readJson(entry.name));
      if (!manifest || manifest.dumpId !== entry.id) continue;
      let file = null;
      try { file = await storage.stat(`${entry.id}.dump`); } catch { file = null; }
      const validity = restoring.has(entry.id) ? invalid('restore_in_progress')
        : isDumpValidForContract({ manifest, file, identity, now, freshnessMs });
      dumps.push(Object.freeze({ dumpId: manifest.dumpId, createdAt: manifest.createdAt, heldBefore: manifest.heldBefore,
        ledgerDigest: manifest.ledgerDigest, bytes: manifest.bytes, validity }));
      candidates.push({ kind: 'dump', id: manifest.dumpId, createdAt: manifest.createdAt, validity });
    }
  }
  const newest = (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt);
  const valid = candidates.filter(item => item.validity.valid).sort(newest)[0] ?? null;
  const stale = candidates.filter(item => item.validity.reason === 'stale').sort(newest)[0] ?? null;
  const summary = item => (item ? Object.freeze({ kind: item.kind, id: item.id, createdAt: item.createdAt }) : null);
  return Object.freeze({
    status: valid ? 'valid' : stale ? 'stale' : 'none',
    readable,
    evidence: summary(valid),
    stale: summary(stale),
    dumps: Object.freeze(dumps.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))),
  });
}
