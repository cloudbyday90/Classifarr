/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import * as defaultDatabase from '../../config/database.mjs';
import { readSchemaMaintenanceMode } from '../../config/schemaMaintenanceMode.mjs';
import { UPGRADE_RESTORE_RESTART_EXIT } from '../../config/upgradeMaintenanceContract.mjs';
import { createLogger } from '../../utils/logger.mjs';
import { canRequestRegisteredShutdown, requestRegisteredShutdown } from '../../bootstrap/runtimeLifecycle.mjs';
import { readSchemaLedger } from '../databaseSchemaReadiness.mjs';
import { createPreContractStorage } from '../preContractDump/storage.mjs';
import { checkRestoreAvailability, isRestoreConfirmation, listRestoreCandidates, readRecentlyApplied, restoreShortId,
  RESTORE_SHORT_ID_LENGTH } from './availability.mjs';
import { describeRestoreTarget, readReleaseMigrationMap } from './releaseMap.mjs';
import { assessRestoreSpace, describeRestoreSpace, readDatabaseFreeBytes } from './space.mjs';
import { changeRestoreWork, OPEN_RESTORE_STATUSES, readRestoreRows } from './workRow.mjs';

/** A backup is offered in normal mode while the update it preceded was applied this many days ago or less. */
export const RESTORE_OFFER_DAYS = 14;
const AVAILABILITY_RECHECK_MS = 5 * 60_000;
const RESTART_DELAY_MS = 750;

/**
 * Normal runtime: the "Restore the pre-update backup" entry of the upgrade readiness card.
 * Nothing is restored here. An administrator picks a kept backup of an update applied in the
 * last 14 days, types its short id, and Classifarr saves a restore request (`pending`); the
 * administrator then confirms a restart. The process ends through the normal graceful
 * shutdown with UPGRADE_RESTORE_RESTART_EXIT; on the next start schema maintenance holds with
 * `restore_requested` and upgrade maintenance runs the restore before any normal start.
 *
 * Not offered with external schema maintenance: a separately managed maintenance process (the
 * selected deployment's) would start the application without upgrade maintenance seeing the
 * request, and its runtime account cannot replace the database.
 *
 * Writes: the `pre_contract_restore` row and the container log only.
 */
export function createPreContractRestoreService({ database = defaultDatabase, storage = createPreContractStorage(),
  environment = process.env, platform = process.platform, tools, run, canExecute, releaseMap = () => readReleaseMigrationMap(),
  readFreeBytes = () => readDatabaseFreeBytes({ database }), canRestart = canRequestRegisteredShutdown, restart = () => requestRegisteredShutdown('restore_requested', UPGRADE_RESTORE_RESTART_EXIT),
  now = () => new Date(), monotonicNow = () => performance.now(), logger = createLogger('PreContractRestore'),
  schedule = (callback, delayMs) => setTimeout(callback, delayMs) }) {
  let availability = null;
  let checkedAt = null;
  let restarting = false;
  let map;

  const warn = (message, data) => logger.warn(message, data, { skipDbPersist: true });
  const external = () => readSchemaMaintenanceMode(environment) === 'external';
  const releaseMapOnce = () => (map === undefined ? (map = releaseMap() ?? null) : map);
  const userOf = user => ({ userId: String(user?.userId ?? ''), username: typeof user?.username === 'string' ? user.username : '' });

  async function readAvailability() {
    if (external()) return { ok: false, reasonId: 'schema_maintenance_external' };
    if (availability && checkedAt !== null && monotonicNow() - checkedAt < AVAILABILITY_RECHECK_MS) return availability;
    try {
      availability = await checkRestoreAvailability({ database, storage, platform, tools, run, canExecute });
    } catch {
      availability = { ok: false, reasonId: 'restore_check_failed' };
    }
    checkedAt = monotonicNow();
    return availability;
  }

  /** Kept backups of updates applied in the last 14 days, newest first, with what to run afterwards. */
  async function readCandidates() {
    const backups = await listRestoreCandidates(storage);
    if (!backups.length) return [];
    const ledger = new Set(await readSchemaLedger(database) ?? []);
    const applied = await readRecentlyApplied(database, [...new Set(backups.map(backup => backup.heldBefore))]
      .filter(name => ledger.has(name)), RESTORE_OFFER_DAYS);
    return backups.filter(backup => applied.has(backup.heldBefore)).reverse().map(backup => Object.freeze({
      ...backup,
      appliedAt: applied.get(backup.heldBefore),
      target: describeRestoreTarget({ map: releaseMapOnce(), ledgerDigest: backup.ledgerDigest, ledgerCount: backup.ledgerCount,
        heldBefore: backup.heldBefore, buildRevision: backup.buildRevision }),
    }));
  }

  function presentRequest(row) {
    if (!row) return null;
    return { workKind: row.workKind, workKey: row.workKey, shortId: restoreShortId(row.workKey), revision: row.revision,
      status: row.status, reasonId: row.reasonId, heldBefore: row.heldBefore, dumpCreatedAt: row.dumpCreatedAt, bytes: row.bytes,
      requestedBy: row.requestedBy?.username ?? null, requestedAt: row.requestedAt, updatedAt: row.updatedAt };
  }

  /** The card's restore section. */
  async function readStatus() {
    const [rows, candidates, ready] = await Promise.all([readRestoreRows(database), readCandidates(), readAvailability()]);
    const freeBytes = candidates.length ? await readFreeBytes() : null;
    const open = rows.find(row => OPEN_RESTORE_STATUSES.includes(row.status)) ?? null;
    const canRestartNow = !restarting && open?.status === 'pending' && canRestart();
    return {
      available: ready.ok,
      unavailableReason: ready.ok ? null : ready.reasonId,
      location: storage.root,
      offerDays: RESTORE_OFFER_DAYS,
      shortIdLength: RESTORE_SHORT_ID_LENGTH,
      candidates: candidates.map(candidate => ({ ...candidate, target: { ...candidate.target, releases: [...candidate.target.releases] },
        space: describeRestoreSpace({ databaseBytes: candidate.databaseBytes, freeBytes }),
        revision: rows.find(row => row.workKey === candidate.dumpId)?.revision ?? 0 })),
      request: presentRequest(open),
      restarting,
      actions: [
        { id: 'request_restore', available: ready.ok && !open && candidates.length > 0,
          unavailableReason: open ? 'restore_requested' : !ready.ok ? 'restore_unavailable' : candidates.length ? null : 'no_backup_to_restore' },
        { id: 'restart_to_restore', available: canRestartNow,
          unavailableReason: canRestartNow ? null : restarting ? 'restarting' : open?.status === 'pending' ? 'restart_unavailable' : 'nothing_requested' },
        { id: 'cancel_restore', available: !restarting && ['pending', 'failed'].includes(open?.status),
          unavailableReason: open ? null : 'nothing_requested' },
      ],
    };
  }

  /** Saves the request after the typed confirmation. Revision 0 when the page showed no saved row for this backup. */
  async function request(action, user) {
    if (restarting) return { outcome: 'unavailable', work: null };
    const ready = await readAvailability();
    if (!ready.ok) return { outcome: 'unavailable', work: null };
    const candidate = (await readCandidates()).find(item => item.dumpId === action.workKey);
    if (!candidate) return { outcome: 'not_found', work: null };
    if (!isRestoreConfirmation(candidate.dumpId, action.confirmation)) return { outcome: 'confirmation_mismatch', work: null };
    // Refused here rather than after a restart; upgrade maintenance checks again before it writes.
    const space = assessRestoreSpace({ databaseBytes: candidate.databaseBytes, freeBytes: await readFreeBytes() });
    if (!space.enough) {
      warn('There is not enough free disk space to restore the backup', { dumpId: candidate.dumpId, neededBytes: space.neededBytes,
        availableBytes: space.availableBytes });
      return { outcome: 'space_insufficient', work: null };
    }
    const by = userOf(user);
    const details = { heldBefore: candidate.heldBefore, ledgerDigest: candidate.ledgerDigest, ledgerCount: candidate.ledgerCount,
      bytes: candidate.bytes, databaseBytes: candidate.databaseBytes, dumpCreatedAt: candidate.createdAt,
      buildRevision: candidate.buildRevision, requestedBy: by, requestedAt: now().toISOString(), origin: 'normal' };
    const result = await changeRestoreWork(database, { workKey: action.workKey, revision: action.revision, create: true,
      from: ['failed', 'cancelled', 'complete'], settled: row => row.status === 'pending',
      change: () => ({ status: 'pending', reasonId: null, attempts: 0, details }) });
    if (result.outcome === 'changed') {
      warn('An administrator asked to restore the backup taken before an update; it runs after a restart', {
        dumpId: action.workKey, heldBefore: candidate.heldBefore, userId: by.userId, username: by.username });
    }
    return result.outcome === 'busy' ? { outcome: 'conflict', work: null } : result;
  }

  /** The confirmed restart: only for the pending request the page showed. Answers first, then shuts down. */
  async function confirmRestart(action, user) {
    if (restarting) return { outcome: 'unchanged', work: null, restart: { exitCode: UPGRADE_RESTORE_RESTART_EXIT } };
    if (!canRestart()) return { outcome: 'unavailable', work: null };
    const saved = (await readRestoreRows(database)).find(row => row.workKey === action.workKey);
    if (!saved) return { outcome: 'not_found', work: null };
    if (saved.status !== 'pending' || saved.revision !== action.revision) return { outcome: 'conflict', work: saved };
    const by = userOf(user);
    restarting = true;
    warn('An administrator confirmed restarting Classifarr to restore the backup taken before an update', {
      dumpId: saved.workKey, heldBefore: saved.heldBefore, userId: by.userId, username: by.username,
      exitCode: UPGRADE_RESTORE_RESTART_EXIT });
    // The answer leaves first; the graceful shutdown then stops new requests and drains the queue.
    schedule(() => { restart(); }, RESTART_DELAY_MS);
    return { outcome: 'changed', work: saved, restart: { exitCode: UPGRADE_RESTORE_RESTART_EXIT } };
  }

  async function cancel(action, user) {
    if (restarting) return { outcome: 'unavailable', work: null };
    const result = await changeRestoreWork(database, { workKey: action.workKey, revision: action.revision,
      from: ['pending', 'failed'], settled: row => row.status === 'cancelled',
      change: current => ({ status: 'cancelled', reasonId: 'cancelled_by_administrator', details: { ...current, phase: null } }) });
    if (result.outcome === 'changed') {
      const by = userOf(user);
      warn('An administrator cancelled the backup restore request', { dumpId: action.workKey, userId: by.userId, username: by.username });
    }
    return result;
  }

  return { readStatus, request, confirmRestart, cancel };
}

let defaultService = null;

/** The normal runtime's service, created on first use. */
export function getPreContractRestoreService() {
  defaultService ??= createPreContractRestoreService({});
  return defaultService;
}
