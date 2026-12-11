/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createDatabaseClientLease } from '../utils/databaseClientLease.mjs';
import { RUNTIME_MAINTENANCE_LOCK_KEY } from '../utils/backupRestoreSessionContract.mjs';
import { seedLegacyRestoreAdmission } from './restoreAdmissionSeed.mjs';

// One pinned session per process lifetime; loss of it is reported once and fences the holder.
async function pinAdmissionSession({ database, onLost, operation, lostCode }) {
  const client = await database.pool.connect();
  const lease = createDatabaseClientLease(client, { operation });
  let closed = false;
  let lostOwnership = false;
  const lost = () => {
    if (closed || lostOwnership) return;
    lostOwnership = true;
    onLost();
  };
  const assertHealthy = () => {
    lease.assertHealthy();
    if (closed || lostOwnership) throw new Error(lostCode);
  };
  lease.signal.addEventListener('abort', lost, { once: true });
  client.once?.('end', lost);
  const release = () => {
    closed = true;
    lease.signal.removeEventListener('abort', lost);
    client.removeListener?.('end', lost);
    lease.release(true);
  };
  return { client, assertHealthy, release };
}

/** Hold until the whole normal process exits, not merely until HTTP closes. */
export async function acquireNormalRuntimeAdmission({ database, onLost, seedMissingGate = seedLegacyRestoreAdmission }) {
  if (database.pool.options?.max < 2) {
    throw new Error('Normal runtime admission requires POSTGRES_POOL_MAX of at least 2.');
  }
  const { client, assertHealthy, release } = await pinAdmissionSession({ database, onLost,
    operation: 'normal_runtime', lostCode: 'normal_runtime_admission_lost' });
  try {
    const result = await client.query('SELECT pg_try_advisory_lock_shared($1) AS acquired', [RUNTIME_MAINTENANCE_LOCK_KEY]);
    assertHealthy();
    if (result.rows[0]?.acquired !== true) throw new Error('Restore maintenance is active. Normal startup is blocked.');
    const table = await client.query("SELECT to_regclass('public.policy_native_intent_reconciliation_restore_gates') AS gate_table");
    assertHealthy();
    if (table.rows[0]?.gate_table) {
      let gate = await client.query('SELECT gate_state FROM policy_native_intent_reconciliation_restore_gates WHERE gate_id = 1');
      if (gate.rows.length === 0 && await seedMissingGate(client)) {
        assertHealthy();
        gate = await client.query('SELECT gate_state FROM policy_native_intent_reconciliation_restore_gates WHERE gate_id = 1');
      }
      if (gate.rows[0]?.gate_state !== 'ready') {
        throw new Error('Restore verification is incomplete. Restart in restore mode to investigate or retry.');
      }
    }
    assertHealthy();
    return { assertHealthy, release };
  } catch (error) {
    release();
    throw error;
  }
}

/**
 * Upgrade maintenance holds the maintenance lock exclusively until the whole process
 * exits, so no normal runtime, restore session or offline maintenance runs beside it.
 * Every path into upgrade maintenance has already passed the restore gate (normal
 * admission or the maintenance child), and a fresh database has no gate to read.
 */
export async function acquireUpgradeMaintenanceAdmission({ database, onLost }) {
  if (database.pool.options?.max < 2) {
    throw new Error('Upgrade maintenance admission requires POSTGRES_POOL_MAX of at least 2.');
  }
  const { client, assertHealthy, release } = await pinAdmissionSession({ database, onLost,
    operation: 'upgrade_maintenance', lostCode: 'upgrade_maintenance_admission_lost' });
  try {
    // Session-level: destroying the session on release or process exit drops the lock.
    const result = await client.query('SELECT pg_try_advisory_lock($1) AS acquired', [RUNTIME_MAINTENANCE_LOCK_KEY]);
    assertHealthy();
    if (result.rows[0]?.acquired !== true) throw new Error('upgrade_maintenance_admission_unavailable');
    return { assertHealthy, release };
  } catch (error) {
    release();
    throw error;
  }
}
