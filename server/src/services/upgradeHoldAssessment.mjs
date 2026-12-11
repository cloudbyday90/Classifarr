/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createMigrationRunner } from '../config/migrations.mjs';
import { isUuidProgramMigration } from '../config/migrationClass.mjs';
import { createDatabaseClientLease } from '../utils/databaseClientLease.mjs';
import { POSTGRES_VERSION_UNSUPPORTED, readDatabaseServerVersion } from './databaseServerVersion.mjs';
import { readSchemaLedger, requireMigrationFiles } from './databaseSchemaReadiness.mjs';

/**
 * Upgrade maintenance mode's own, read-only detection of why the upgrade is held.
 * The supervisor's handoff is only a routing hint; this decides what is served.
 * Each held reason that can be observed from the database belongs here. An empty
 * result means nothing holds the upgrade any more and maintenance should run again.
 */
export async function assessUpgradeHold({ database, environment = {}, runnerFactory = createMigrationRunner,
  readServerVersion = readDatabaseServerVersion }) {
  const files = requireMigrationFiles(runnerFactory({ env: environment }));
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
    await client.query('COMMIT');
    lease.assertHealthy();
    return Object.freeze({ reasons: Object.freeze(reasons), heldBefore, postgres });
  } finally {
    // Closing also rolls back a failed check; never return session state to the pool.
    lease.release(true);
  }
}
