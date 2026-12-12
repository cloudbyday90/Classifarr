/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createMigrationRunner } from '../config/migrations.mjs';
import { isUuidProgramMigration, parseMigrationClassHeader } from '../config/migrationClass.mjs';
import { createDatabaseClientLease } from '../utils/databaseClientLease.mjs';
import { POSTGRES_VERSION_UNSUPPORTED, readDatabaseServerVersion } from './databaseServerVersion.mjs';
import { readSchemaLedger, requireMigrationFiles } from './databaseSchemaReadiness.mjs';
import { UUID_RECONCILE_REGISTRY } from './uuidReconcile/registry.mjs';
import { domainReconcileState, readUpgradeWork } from './uuidReconcile/status.mjs';
import { attestationFromWorkRow } from './preContractDump/attestation.mjs';
import { computeLedgerDigest, readPreContractEvidence } from './preContractDump/manifest.mjs';
import { dumpHoldReason } from './preContractDump/reasons.mjs';
import { createPreContractStorage, resolvePreContractDumpRoot } from './preContractDump/storage.mjs';
import { readPreContractDumpWork } from './preContractDump/workRow.mjs';

/**
 * Domains named by `requires=reconcile:<domain>` on pending gated program files. Reads the
 * packaged files' class headers only; a runner without file access reports none.
 */
function pendingReconcileDomains(runner, pending) {
  if (typeof runner?.fs?.readFileSync !== 'function' || typeof runner?.path?.join !== 'function') return [];
  const domains = new Set();
  for (const filename of pending) {
    const parsed = parseMigrationClassHeader(runner.fs.readFileSync(runner.path.join(runner.migrationsDir, filename), 'utf8'));
    if (!parsed.ok || !parsed.header.gated) continue;
    for (const gate of parsed.header.requires) {
      if (gate.startsWith('reconcile:')) domains.add(gate.slice('reconcile:'.length));
    }
  }
  return [...domains];
}

/**
 * The pending gated file that is applied next, when its header requires `dump`: a verified
 * backup must exist before it runs. Null otherwise (also without file access), so a build
 * that packages no such file never takes a backup.
 */
function pendingDumpGate(runner, heldBefore) {
  if (!heldBefore || heldBefore === 'current.sql') return null;
  if (typeof runner?.fs?.readFileSync !== 'function' || typeof runner?.path?.join !== 'function') return null;
  const parsed = parseMigrationClassHeader(runner.fs.readFileSync(runner.path.join(runner.migrationsDir, heldBefore), 'utf8'));
  if (!parsed.ok || !parsed.header.gated || !parsed.header.requires.includes('dump')) return null;
  return { heldBefore, domain: parsed.header.domain };
}

const readDumpEvidenceFromDisk = options => readPreContractEvidence({
  storage: createPreContractStorage({ root: resolvePreContractDumpRoot(process.env) }), ...options });

/**
 * Upgrade maintenance mode's own, read-only detection of why the upgrade is held.
 * The supervisor's handoff is only a routing hint; this decides what is served.
 * Each held reason that can be observed from the database belongs here. An empty
 * result means nothing holds the upgrade any more and maintenance should run again.
 *
 * Reconcile: a pending gated file that requires `reconcile:<domain>` holds with
 * `reconcile_paused` while an administrator has paused any of that domain's work, and
 * with `reconcile_incomplete` until every enrolment of the domain is complete and
 * verified. A fresh database (no ledger) has no rows to reconcile and is not checked.
 *
 * Backup: when the next pending file is gated with `requires=dump`, the update holds until a
 * verified pre-contract backup (or an administrator's attestation) exists for that file and
 * the current ledger, within the freshness window. The backup's saved work row explains why
 * not (`dump_*` reasons); the evidence itself is the manifest on disk, read after the
 * transaction. `dump` describes the backup target for the coordinator, or is null.
 */
export async function assessUpgradeHold({ database, environment = {}, runnerFactory = createMigrationRunner,
  readServerVersion = readDatabaseServerVersion, registry = UUID_RECONCILE_REGISTRY,
  readDumpEvidence = readDumpEvidenceFromDisk, now = () => new Date() }) {
  const runner = runnerFactory({ env: environment });
  const files = requireMigrationFiles(runner);
  const program = files.filter(filename => isUuidProgramMigration(filename));
  const client = await database.pool.connect();
  const lease = createDatabaseClientLease(client, { operation: 'upgrade_hold_assessment' });
  try {
    await client.query('BEGIN READ ONLY');
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL lock_timeout = '1s'");
    const applied = await readSchemaLedger(client);
    lease.assertHealthy();
    const appliedSet = new Set(applied);
    const heldBefore = applied ? program.find(filename => !appliedSet.has(filename)) ?? null
      : program.length ? 'current.sql' : null;
    const reasons = [];
    let postgres = null;
    // Same rule as readiness: a build that packages a program migration needs PostgreSQL 18.
    if (program.length) {
      postgres = await readServerVersion(client);
      lease.assertHealthy();
      if (!postgres.supported) reasons.push(POSTGRES_VERSION_UNSUPPORTED);
    }
    const domains = applied ? pendingReconcileDomains(runner, program.filter(filename => !appliedSet.has(filename))) : [];
    if (domains.length) {
      const work = await readUpgradeWork({ database: client, registry });
      lease.assertHealthy();
      const states = domains.map(domain => domainReconcileState(work, registry, domain));
      if (states.includes('paused')) reasons.push('reconcile_paused');
      if (states.includes('incomplete')) reasons.push('reconcile_incomplete');
    }
    const gate = applied ? pendingDumpGate(runner, heldBefore) : null;
    let dumpRow = null;
    if (gate) {
      dumpRow = await readPreContractDumpWork(client, gate.heldBefore);
      lease.assertHealthy();
    }
    await client.query('COMMIT');
    lease.assertHealthy();
    let dump = null;
    if (gate) {
      const identity = { heldBefore: gate.heldBefore, ledgerDigest: computeLedgerDigest(applied), ledgerCount: applied.length };
      // A row saved for another ledger explains nothing about this backup.
      const row = dumpRow?.ledgerDigest === identity.ledgerDigest ? dumpRow : null;
      const evidence = await readDumpEvidence({ identity, attestation: attestationFromWorkRow(row), now: now() });
      const reason = dumpHoldReason({ evidenceStatus: evidence.status, row });
      if (reason) reasons.push(reason);
      dump = Object.freeze({ ...identity, domain: gate.domain,
        evidence: Object.freeze({ status: evidence.status, evidence: evidence.evidence }) });
    }
    return Object.freeze({ reasons: Object.freeze(reasons), heldBefore, postgres, dump });
  } finally {
    // Closing also rolls back a failed check; never return session state to the pool.
    lease.release(true);
  }
}
