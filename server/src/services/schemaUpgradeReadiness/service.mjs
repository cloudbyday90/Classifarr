/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import * as defaultDatabase from '../../config/database.mjs';
import { createLogger } from '../../utils/logger.mjs';
import { createPreContractStorage } from '../preContractDump/storage.mjs';
import { UUID_RECONCILE_REGISTRY } from '../uuidReconcile/registry.mjs';
import { runUpgradeReadinessChecks } from './checks.mjs';
import { createUpgradeBackupRehearsal } from './rehearsal.mjs';
import { UPGRADE_READINESS_CHECKS } from './reasons.mjs';
import { readReadinessRows, READINESS_WORK_KIND, REHEARSAL_KEY, saveReadinessChecks } from './store.mjs';

/**
 * The upgrade readiness card's server side: the scheduled checks, their saved result, and the
 * administrator's backup rehearsal. The status is built from the saved rows plus the live
 * rehearsal; nothing here holds or changes an update.
 */
export function createUpgradeReadinessService({ database = defaultDatabase, storage = createPreContractStorage(),
  registry = UUID_RECONCILE_REGISTRY, platform = process.platform, tools, run, canExecute, statfs,
  now = () => new Date(), logger = createLogger('UpgradeReadiness'), rehearsal = null }) {
  const backup = rehearsal ?? createUpgradeBackupRehearsal({ database, storage, platform, tools, run, canExecute, statfs, now, logger });

  /** The scheduled task: every check, saved; a rehearsal left behind by a stopped process is saved as interrupted. */
  async function runChecks() {
    const result = await runUpgradeReadinessChecks({ database, storage, registry, platform, tools, run, canExecute, statfs, now });
    await saveReadinessChecks(database, result);
    const rows = await readReadinessRows(database);
    await backup.recoverInterrupted(rows.rehearsal);
    return result;
  }

  function rehearsalItem(row) {
    if (!row.status) return { id: 'backup_rehearsal', state: 'info', reasonId: 'rehearsal_never_run', details: {} };
    if (row.status === 'complete') return { id: 'backup_rehearsal', state: 'ok', reasonId: null, details: { createdAt: row.completedAt } };
    if (row.status === 'failed') return { id: 'backup_rehearsal', state: 'notice', reasonId: null, details: {} };
    return { id: 'backup_rehearsal', state: 'info', reasonId: null, details: {} };
  }

  function presentRehearsal(row) {
    const live = backup.progress();
    const stale = row && ['pending', 'running'].includes(row.status) && !backup.isActive();
    const status = row ? (stale ? 'failed' : row.status) : null;
    return {
      workKind: READINESS_WORK_KIND,
      workKey: REHEARSAL_KEY,
      revision: row?.revision ?? 0,
      status,
      reasonId: stale ? 'rehearsal_interrupted' : row?.reasonId ?? null,
      phase: live ? live.phase : status === 'running' ? row.phase : null,
      failedPhase: ['failed', 'cancelled'].includes(status) ? row.failedPhase : null,
      bytesWritten: live ? live.bytesWritten : row?.bytes ?? null,
      databaseBytes: live ? live.databaseBytes : row?.databaseBytes ?? null,
      elapsedMs: live ? live.elapsedMs : null,
      timeLimitMs: live ? live.timeLimitMs : row?.timeLimitMs ?? null,
      durationMs: status === 'complete' ? row.durationMs : null,
      tableDataEntries: status === 'complete' ? row.tableDataEntries : null,
      startedAt: row?.startedAt ?? null,
      completedAt: row?.completedAt ?? null,
      updatedAt: row?.updatedAt ?? null,
      canStart: !row || stale || ['complete', 'failed', 'cancelled'].includes(row.status),
      canCancel: !stale && ['pending', 'running'].includes(row?.status),
    };
  }

  /** The card's status: each check (unknown until the first run), the blockers, and the rehearsal. */
  async function readStatus() {
    const rows = await readReadinessRows(database);
    const rehearsalStatus = presentRehearsal(rows.rehearsal);
    const saved = new Map((rows.checks?.items ?? []).map(entry => [entry.id, entry]));
    const items = UPGRADE_READINESS_CHECKS.map(id => (id === 'backup_rehearsal' ? rehearsalItem(rehearsalStatus)
      : saved.get(id) ?? { id, state: 'unknown', reasonId: null, details: {} }));
    return {
      checkedAt: rows.checks?.checkedAt ?? null,
      blockers: items.filter(entry => entry.state === 'blocked').map(entry => entry.reasonId),
      items,
      location: storage.root,
      rehearsal: rehearsalStatus,
    };
  }

  /** Start, after saving a rehearsal a stopped process left behind as interrupted when that is the row shown. */
  async function startRehearsal(action, user) {
    const rows = await readReadinessRows(database);
    let revision = action.revision;
    if (rows.rehearsal && rows.rehearsal.revision === revision && !backup.isActive()
      && ['pending', 'running'].includes(rows.rehearsal.status)) {
      revision = (await backup.recoverInterrupted(rows.rehearsal)).revision;
    }
    return backup.start({ ...action, revision }, user);
  }

  return {
    runChecks,
    readStatus,
    startRehearsal,
    cancelRehearsal: (action, user) => backup.cancel(action, user),
    attachRunner: runner => backup.attachRunner(runner),
    stop: () => backup.stop(),
  };
}

let defaultService = null;

/** The normal runtime's service, created on first use. */
export function getUpgradeReadinessService() {
  defaultService ??= createUpgradeReadinessService({});
  return defaultService;
}

/** Validates a rehearsal action body: `{ workKind, workKey, revision }` naming the rehearsal. Returns the action or null. */
export function parseRehearsalAction(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const keys = Object.keys(body);
  if (keys.length !== 3 || !['workKind', 'workKey', 'revision'].every(key => keys.includes(key))) return null;
  const { workKind, workKey, revision } = body;
  if (workKind !== READINESS_WORK_KIND || workKey !== REHEARSAL_KEY) return null;
  if (!Number.isSafeInteger(revision) || revision < 0) return null;
  return Object.freeze({ workKind, workKey, revision });
}
