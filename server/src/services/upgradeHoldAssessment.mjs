/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createMigrationRunner } from '../config/migrations.mjs';
import { isUuidProgramMigration, readMigrationGates } from '../config/migrationClass.mjs';
import { createDatabaseClientLease } from '../utils/databaseClientLease.mjs';
import { POSTGRES_VERSION_UNSUPPORTED, readDatabaseServerVersion } from './databaseServerVersion.mjs';
import { readSchemaLedger, requireMigrationFiles } from './databaseSchemaReadiness.mjs';
import { UUID_RECONCILE_REGISTRY } from './uuidReconcile/registry.mjs';
import { domainReconcileState, readUpgradeWork } from './uuidReconcile/status.mjs';
import { attestationFromWorkRow } from './preContractDump/attestation.mjs';
import { computeLedgerDigest } from './preContractDump/manifest.mjs';
import { readPreContractDumpWork } from './preContractDump/workRow.mjs';
import { contractGateReasons, readPreContractEvidenceFromDisk } from './contractGate.mjs';
import { readContractGate } from './contractGateRecord.mjs';
import { readOpenRestoreRequest } from './preContractRestore/workRow.mjs';

/**
 * A pending program file's gates, through the same effective-requires reading the runner and
 * the lint use (a `contract` file always requires `reconcile:<its domain>` and `dump`). A runner
 * without file access reports none.
 */
function pendingGates(runner, filename) {
  if (typeof runner?.fs?.readFileSync !== 'function' || typeof runner?.path?.join !== 'function') return null;
  return readMigrationGates(runner.fs.readFileSync(runner.path.join(runner.migrationsDir, filename), 'utf8'));
}

/** Domains every pending gated program file requires to be reconciled. */
function pendingReconcileDomains(runner, pending) {
  const domains = new Set();
  for (const filename of pending) {
    for (const domain of pendingGates(runner, filename)?.reconcileDomains ?? []) domains.add(domain);
  }
  return [...domains];
}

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
 * The next file (`heldBefore`), when gated, is held for exactly the reasons the runner's
 * contract gate would hold it (`contractGateReasons`): its reconcile domains, its backup
 * (a verified pre-contract backup or an administrator's attestation for that file and the
 * current ledger, within the freshness window; the evidence is the manifest on disk, read
 * after the transaction, and the backup's row explains why not with a `dump_*` reason), and
 * its saved gate record (cancelled, waiting for Retry, a failed precondition whose reconcile
 * work is not verified again yet, or the wait before an automatic retry). `dump` describes
 * the backup target for the coordinator and `gate` the saved record, or null.
 *
 * An administrator's open request to restore a pre-update backup (waiting, running or failed)
 * holds with `restore_requested`; `restore` is that request, or null.
 */
export async function assessUpgradeHold({ database, environment = {}, runnerFactory = createMigrationRunner,
  readServerVersion = readDatabaseServerVersion, registry = UUID_RECONCILE_REGISTRY,
  readDumpEvidence = readPreContractEvidenceFromDisk, now = () => new Date() }) {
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
    let work = [];
    if (domains.length) {
      work = await readUpgradeWork({ database: client, registry });
      lease.assertHealthy();
      const states = domains.map(domain => domainReconcileState(work, registry, domain));
      if (states.includes('paused')) reasons.push('reconcile_paused');
      if (states.includes('incomplete')) reasons.push('reconcile_incomplete');
    }
    // An administrator's open request to restore a pre-update backup holds like the runner does.
    const restore = applied ? await readOpenRestoreRequest(client) : null;
    lease.assertHealthy();
    if (restore) reasons.push('restore_requested');
    const gates = applied && heldBefore ? pendingGates(runner, heldBefore) : null;
    let dumpRow = null;
    let gateRecord = null;
    let dbNow = null;
    if (gates) {
      gateRecord = await readContractGate(client, heldBefore);
      dbNow = (await client.query('SELECT now() AS db_now')).rows[0].db_now;
      if (gates.dump) dumpRow = await readPreContractDumpWork(client, heldBefore);
      lease.assertHealthy();
    }
    await client.query('COMMIT');
    lease.assertHealthy();
    let dump = null;
    if (gates) {
      let evidence = null;
      let row = null;
      if (gates.dump) {
        const identity = { heldBefore, ledgerDigest: computeLedgerDigest(applied), ledgerCount: applied.length };
        // A row saved for another ledger explains nothing about this backup.
        row = dumpRow?.ledgerDigest === identity.ledgerDigest ? dumpRow : null;
        evidence = await readDumpEvidence({ identity, attestation: attestationFromWorkRow(row), now: now() });
        dump = Object.freeze({ ...identity, domain: gates.header.domain,
          evidence: Object.freeze({ status: evidence.status, evidence: evidence.evidence }) });
      }
      reasons.push(...contractGateReasons({ requires: gates.requires, registry, work, record: gateRecord, dbNow,
        dump: gates.dump ? { evidenceStatus: evidence.status, row } : null }));
    }
    return Object.freeze({ reasons: Object.freeze([...new Set(reasons)]), heldBefore, postgres, dump, gate: gateRecord, restore });
  } finally {
    // Closing also rolls back a failed check; never return session state to the pool.
    lease.release(true);
  }
}
