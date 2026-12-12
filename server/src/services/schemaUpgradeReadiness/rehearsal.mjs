/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { performance } from 'node:perf_hooks';
import { RUNTIME_MAINTENANCE_LOCK_KEY } from '../../utils/backupRestoreSessionContract.mjs';
import { createDatabaseClientLease } from '../../utils/databaseClientLease.mjs';
import { createLogger } from '../../utils/logger.mjs';
import { runPostgresToolChild } from '../postgresToolChild.mjs';
import { assessDiskAdmission, dumpTimeLimitMs } from '../preContractDump/diskAdmission.mjs';
import { runPgDumpToFile } from '../preContractDump/dump.mjs';
import { removeAttempt } from '../preContractDump/job.mjs';
import { assessDumpConnection, assessDumpTools, PRE_CONTRACT_DUMP_TOOLS, probeDumpTools,
  readDumpCatalog } from '../preContractDump/readiness.mjs';
import { PreContractDumpError } from '../preContractDump/reasons.mjs';
import { newEntryId } from '../preContractDump/storage.mjs';
import { verifyDumpArchive } from '../preContractDump/verify.mjs';
import { isRehearsalReason } from './reasons.mjs';
import { changeRehearsal, saveRehearsalProgress } from './store.mjs';

const CANCEL_SETTLE_MS = 15_000;

class RehearsalStop extends Error {
  constructor(reasonId) {
    super(reasonId);
    this.reasonId = reasonId;
  }
}

/**
 * The administrator's backup rehearsal: a full pre-contract backup and its verification, run
 * on request only, then deleted. It never writes a manifest, so it is never upgrade evidence
 * and never counts toward the kept backups. It runs as a scheduler task (admission applies),
 * holds the runtime maintenance lock in shared mode for its whole run (a restore or schema
 * maintenance cannot start under it, and it does not start under them), is bounded by the
 * backup's time limit, and is cancellable. Writes: the `backup_rehearsal` work row, one
 * attempt's files in the backup directory (removed before it finishes) and the container log.
 */
export function createUpgradeBackupRehearsal({ database, storage, platform = process.platform, tools = PRE_CONTRACT_DUMP_TOOLS,
  run = runPostgresToolChild, canExecute, statfs, now = () => new Date(), monotonicNow = () => performance.now(),
  logger = createLogger('UpgradeReadiness'), cancelSettleMs = CANCEL_SETTLE_MS }) {
  let runTask = null;
  let launching = false;
  let job = null;
  let stopped = false;

  const warn = (message, data) => { logger.warn(message, data, { skipDbPersist: true }); };

  async function fail(revision, reasonId, progress = {}) {
    const result = await changeRehearsal(database, { revision, from: ['pending', 'running'],
      change: () => ({ status: 'failed', reasonId: isRehearsalReason(reasonId) ? reasonId : 'dump_failed', resumeAfter: progress }) });
    if (result.outcome === 'changed') warn('The upgrade backup rehearsal did not complete', { reasonId: result.work.reasonId });
    return result;
  }

  /** Removes a stray partial file or a dump without a manifest; neither is evidence. */
  async function removeLeftovers() {
    const entries = await storage.list();
    const manifests = new Set(entries.filter(entry => entry.kind === 'manifest').map(entry => entry.id));
    for (const entry of entries) {
      if (entry.kind.endsWith('_partial') || (entry.kind === 'dump' && !manifests.has(entry.id))) await storage.remove(entry.name);
    }
  }

  async function preconditions(query) {
    try { await storage.prepare(); } catch { throw new RehearsalStop('storage_unavailable'); }
    const probe = await probeDumpTools({ platform, tools, run, canExecute });
    if (!probe.ok) throw new RehearsalStop(probe.reason);
    const connection = assessDumpConnection(database.pool?.options);
    if (!connection.ok) throw new RehearsalStop(connection.reason);
    await query('BEGIN READ ONLY');
    let catalog;
    try {
      await query("SET LOCAL statement_timeout = '15s'");
      await query("SET LOCAL lock_timeout = '1s'");
      catalog = await readDumpCatalog({ query });
    } finally {
      await query('COMMIT');
    }
    const verdict = assessDumpTools({ tools: probe, connection, catalog });
    if (!verdict.ok) throw new RehearsalStop(verdict.reason);
    await removeLeftovers();
    let available;
    try { available = await storage.availableBytes(statfs); } catch { throw new RehearsalStop('storage_unavailable'); }
    const admission = assessDiskAdmission({ databaseBytes: catalog.databaseBytes, availableBytes: available });
    if (!admission.admitted) throw new RehearsalStop('space_insufficient');
    return { catalog, admission, timeLimitMs: dumpTimeLimitMs(catalog.databaseBytes) };
  }

  async function dumpAndVerify(started, pre, current) {
    const sizes = { databaseBytes: pre.catalog.databaseBytes, timeLimitMs: pre.timeLimitMs };
    const dumped = await runPgDumpToFile({ storage, tools, connection: database.pool.options, dumpId: current.dumpId,
      signal: current.controller.signal, timeLimitMs: pre.timeLimitMs, run,
      onProgress: bytes => { current.bytes = bytes; } });
    if (current.controller.signal.aborted) throw new PreContractDumpError('cancelled_by_administrator', { cancelled: true });
    current.phase = 'verify';
    current.bytes = dumped.bytes;
    saveRehearsalProgress(database, { revision: started.revision, resumeAfter: { phase: 'verify', bytes: dumped.bytes, ...sizes } })
      .catch(() => warn('The upgrade backup rehearsal could not save its progress'));
    const remaining = Math.max(1000, Math.floor(pre.timeLimitMs - (monotonicNow() - current.startedAt)));
    const verified = await verifyDumpArchive({ storage, tools, file: dumped.file, baseTables: pre.catalog.baseTables,
      signal: current.controller.signal, timeLimitMs: remaining, run });
    if (current.controller.signal.aborted) throw new PreContractDumpError('cancelled_by_administrator', { cancelled: true });
    return { bytes: verified.bytes, tableDataEntries: verified.tableDataEntries, ...sizes };
  }

  async function runAttempt(started, pre) {
    let settle;
    const current = { revision: started.revision, controller: new AbortController(), dumpId: newEntryId('pcd', now()),
      phase: 'dump', bytes: 0, startedAt: monotonicNow(), timeLimitMs: pre.timeLimitMs, databaseBytes: pre.catalog.databaseBytes,
      cancelledBy: null, settled: new Promise(resolve => { settle = resolve; }) };
    job = current;
    logger.info('Rehearsing the upgrade backup', { databaseBytes: pre.catalog.databaseBytes, timeLimitMs: pre.timeLimitMs });
    try {
      const result = await dumpAndVerify(started, pre, current);
      const durationMs = Math.round(monotonicNow() - current.startedAt);
      const done = await changeRehearsal(database, { revision: started.revision, from: ['running'],
        change: () => ({ status: 'complete', reasonId: null, resumeAfter: { ...result, durationMs } }) });
      if (done.outcome === 'changed') logger.info('The upgrade backup rehearsal is verified', { ...result, durationMs });
      return done.outcome === 'changed' ? 'complete' : 'superseded';
    } catch (error) {
      if (current.cancelledBy === 'administrator') return 'cancelled';
      const failure = error instanceof PreContractDumpError ? error : new PreContractDumpError('dump_failed');
      const reasonId = current.cancelledBy === 'stop' ? 'rehearsal_interrupted' : failure.reasonId;
      await fail(started.revision, reasonId, { failedPhase: current.phase, bytes: current.bytes || null,
        databaseBytes: current.databaseBytes, timeLimitMs: current.timeLimitMs });
      return 'failed';
    } finally {
      // The rehearsal never leaves a file behind: a verified archive is deleted like a failed one.
      await removeAttempt(storage, current.dumpId);
      job = null;
      settle();
    }
  }

  /**
   * The task body: claims the pending request it was started for, takes the shared
   * maintenance lock on its own connection, checks, then dumps and verifies.
   */
  async function execute(pending) {
    const client = await database.pool.connect();
    const lease = createDatabaseClientLease(client, { operation: 'upgrade_backup_rehearsal', logger });
    const query = (sql, params) => { lease.assertHealthy(); return client.query(sql, params); };
    try {
      await query("SET lock_timeout = '2s'");
      const admission = await query('SELECT pg_try_advisory_lock_shared($1) AS acquired', [RUNTIME_MAINTENANCE_LOCK_KEY]);
      if (admission.rows[0]?.acquired !== true) return (await fail(pending.revision, 'maintenance_active')).outcome;
      let pre;
      try {
        pre = await preconditions(query);
      } catch (error) {
        return (await fail(pending.revision, error instanceof RehearsalStop ? error.reasonId : 'rehearsal_check_failed')).outcome;
      }
      const started = await changeRehearsal(database, { revision: pending.revision, from: ['pending'],
        change: () => ({ status: 'running', reasonId: null, started: true, resumeAfter: { phase: 'dump',
          databaseBytes: pre.catalog.databaseBytes, timeLimitMs: pre.timeLimitMs, neededBytes: pre.admission.neededBytes,
          availableBytes: pre.admission.availableBytes } }) });
      if (started.outcome !== 'changed' || stopped) return 'superseded';
      return await runAttempt(started.work, pre);
    } finally {
      // Never return a session lock to the pool: the connection is discarded.
      lease.release(true);
    }
  }

  function launch(pending) {
    launching = true;
    let began = false;
    const body = async () => {
      began = true;
      launching = false;
      try {
        await execute(pending);
      } catch {
        await fail(pending.revision, 'rehearsal_check_failed').catch(() => {}); // swallow-error: the row is saved as interrupted by the next check.
      }
    };
    Promise.resolve(runTask ? runTask(body) : body())
      .catch(() => false) // swallow-error: the scheduler runner logs task failures; the row is settled below.
      .then(async () => {
        launching = false;
        if (!began) await fail(pending.revision, 'rehearsal_not_admitted').catch(() => {}); // swallow-error: the row is saved as interrupted by the next check.
      });
  }

  /** Starts a rehearsal. Replay-safe: a request for a rehearsal already pending or running changes nothing. */
  async function start(action, user) {
    if (stopped) return { outcome: 'unavailable', work: null };
    const result = await changeRehearsal(database, { revision: action.revision, create: true,
      from: ['complete', 'failed', 'cancelled'], settled: work => ['pending', 'running'].includes(work.status),
      change: () => ({ status: 'pending', reasonId: null, resumeAfter: {} }) });
    if (result.outcome !== 'changed') return result;
    warn('An administrator started an upgrade backup rehearsal', { userId: user?.userId ?? null, username: user?.username ?? null });
    launch(result.work);
    return result;
  }

  /** Cancels a pending or running rehearsal; its file is removed before the answer. */
  async function cancel(action, user) {
    const result = await changeRehearsal(database, { revision: action.revision, from: ['pending', 'running'],
      settled: work => work.status === 'cancelled',
      change: current => ({ status: 'cancelled', reasonId: 'cancelled_by_administrator',
        resumeAfter: { failedPhase: job ? job.phase : null, databaseBytes: current.databaseBytes, timeLimitMs: current.timeLimitMs } }) });
    if (result.outcome !== 'changed') return result;
    warn('An administrator cancelled the upgrade backup rehearsal', { userId: user?.userId ?? null, username: user?.username ?? null });
    if (job) {
      const running = job;
      running.cancelledBy = 'administrator';
      running.controller.abort();
      let timer;
      await Promise.race([running.settled, new Promise(resolve => { timer = setTimeout(resolve, cancelSettleMs); })]);
      clearTimeout(timer);
    }
    return result;
  }

  /** A row left pending or running by a process that stopped: saved as interrupted. */
  async function recoverInterrupted(row) {
    if (!row || job || launching || !['pending', 'running'].includes(row.status)) return row;
    const result = await fail(row.revision, 'rehearsal_interrupted', { failedPhase: row.phase });
    return result.work ?? row;
  }

  /** Live progress of the running attempt, or null. */
  function progress() {
    if (!job) return null;
    return { phase: job.phase, bytesWritten: job.bytes, databaseBytes: job.databaseBytes, timeLimitMs: job.timeLimitMs,
      elapsedMs: Math.max(0, Math.round(monotonicNow() - job.startedAt)) };
  }

  return {
    start,
    cancel,
    recoverInterrupted,
    progress,
    isActive: () => Boolean(job) || launching,
    /** `task => scheduler.runScheduledTask(name, task)`: the rehearsal runs through the scheduler's admission. */
    attachRunner(runner) { runTask = runner; stopped = false; },
    /** Aborts a running rehearsal; it is saved as interrupted and its file removed. */
    stop() {
      stopped = true;
      if (job) { job.cancelledBy = 'stop'; job.controller.abort(); }
      return job?.settled ?? Promise.resolve();
    },
  };
}
