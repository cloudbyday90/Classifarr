/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createMigrationRunner } from '../../config/migrations.mjs';
import { isUuidProgramMigration, readMigrationGates } from '../../config/migrationClass.mjs';
import { createLogger } from '../../utils/logger.mjs';
import { createDatabaseClientLease } from '../../utils/databaseClientLease.mjs';
import { BACKUP_RESTORE_SESSION_LOCK_KEY } from '../../utils/backupRestoreSessionContract.mjs';
import { runPostgresToolChild } from '../postgresToolChild.mjs';
import { readSchemaLedger, requireMigrationFiles } from '../databaseSchemaReadiness.mjs';
import { computeLedgerDigest, readBuildRevision } from '../preContractDump/manifest.mjs';
import { createPreContractStorage } from '../preContractDump/storage.mjs';
import { checkRestoreAvailability, isRestoreConfirmation, listRestoreCandidates, restoreShortId, RESTORE_SHORT_ID_LENGTH }
  from './availability.mjs';
import { isRestoreUnusableReason, PreContractRestoreError } from './reasons.mjs';
import { buildRestoreMarker, readRestoreMarkers, removeRestoreMarker, rewriteRecordsAfterRestore, snapshotRecordRows,
  writeRestoreMarker } from './records.mjs';
import { describeRestoreTarget, readReleaseMigrationMap } from './releaseMap.mjs';
import { PRE_CONTRACT_RESTORE_TOOLS, readPublicSchemaState, RESTORE_APPLICATION_NAME, restoreTimeLimitMs, runPgRestore }
  from './restoreTool.mjs';
import { assessRestoreSpace, describeRestoreSpace, readDatabaseFreeBytes } from './space.mjs';
import { verifyRestoreSource } from './verifySource.mjs';
import { changeRestoreWork, OPEN_RESTORE_STATUSES, readRestoreRows } from './workRow.mjs';

const CANCEL_SETTLE_MS = 15_000;
const OUTCOME_READ_ATTEMPTS = 5;
const OUTCOME_READ_BACKOFF_MS = 2000;
const AVAILABILITY_RECHECK_MS = 5 * 60_000;

/**
 * Upgrade maintenance's restore of a pre-update backup. Runs inside the upgrade maintenance
 * process, which holds the maintenance lock exclusively; the restore also takes the restore
 * admission lock on its own pinned session, so no normal instance starts and no other restore
 * runs. Before it starts, `prepare()` (the coordinator's) stops its checks and joins the
 * reconciler tick and the backup in flight; `resume()` lets them continue afterwards.
 *
 * Sequence: verify the backup again (manifest, update packaged here, length and SHA-256 by
 * streaming, `pg_restore --list`), check the free space on the database's disk, snapshot the backup rows and the public schema's access list,
 * write the marker, then one transaction through the bounded two-child pipeline (pg_restore
 * writing SQL into psql between BEGIN and COMMIT, after dropping and recreating `public`), then the
 * records. A request from normal mode (status `pending` when this process starts) runs on its
 * own; one from the upgrade page runs after its typed confirmation. Cancel stops the
 * verification, and once the restore runs it becomes "Stop and roll back": both children are
 * killed before psql gets its COMMIT, so its transaction rolls back. Whether a restore committed is
 * decided by reading the database again: the restore row still saved as running means the
 * database is unchanged; gone, with the ledger equal to the
 * backup's, means the backup was restored.
 *
 * Writes: the `pre_contract_restore` row, the records after a restore, the marker file, and the
 * container log (never the database log tables).
 */
export function createPreContractRestoreDriver({ database, storage = createPreContractStorage(), platform = process.platform,
  tools = PRE_CONTRACT_RESTORE_TOOLS, run = runPostgresToolChild, runPipeline, canExecute, openStream, environment = process.env,
  releaseMap = () => readReleaseMigrationMap(), runnerFactory = createMigrationRunner, schemaEnvironment = {},
  prepare = async () => {}, resume = () => {}, onWriteStart = async () => {}, onWriteEnd = () => {},
  readFreeBytes = () => readDatabaseFreeBytes({ database }),
  now = () => new Date(), monotonicNow = () => performance.now(), logger = createLogger('PreContractRestore'),
  sleep = ms => new Promise(resolve => { setTimeout(resolve, ms).unref?.(); }), cancelSettleMs = CANCEL_SETTLE_MS }) {
  let stopped = false;
  let job = null;
  let rows = [];
  let candidates = [];
  let freeBytes = null;
  let availability = { ok: false, reasonId: 'restore_check_failed', serverMajor: null };
  let heldBefore = null;
  let ledgerDigest = null;
  let applied = new Set();
  let runner = null;
  const migrationRunner = () => (runner ??= runnerFactory({ env: schemaEnvironment }));
  /** This image's migration files: a backup restores only for an update this image packages. */
  const packagedFiles = () => requireMigrationFiles(migrationRunner());
  /** A packaged program file's gates (its domain names the gate record to cancel), or null. */
  function gatesOf(filename) {
    const files = packagedFiles();
    if (!files.includes(filename) || !isUuidProgramMigration(filename)) return null;
    const current = migrationRunner();
    return readMigrationGates(current.fs.readFileSync(current.path.join(current.migrationsDir, filename), 'utf8'));
  }
  let pending = null;
  let result = null;
  let map;
  let checkedAt = null;

  const warn = (message, data) => logger.warn(message, data, { skipDbPersist: true });
  const info = (message, data) => logger.info(message, data, { skipDbPersist: true });
  const releaseMapOnce = () => (map === undefined ? (map = releaseMap() ?? null) : map);
  const openRow = () => rows.find(row => OPEN_RESTORE_STATUSES.includes(row.status)) ?? null;
  const targetOf = source => describeRestoreTarget({ map: releaseMapOnce(), ledgerDigest: source.ledgerDigest,
    ledgerCount: source.ledgerCount, heldBefore: source.heldBefore, buildRevision: source.buildRevision });
  const userOf = user => ({ userId: String(user?.userId ?? ''), username: typeof user?.username === 'string' ? user.username : '' });

  /**
   * Backups offered here: the held update's, taken at the current ledger; one for an update
   * already applied (the backup is kept); and the one an open request names.
   */
  function offered() {
    const request = openRow();
    return candidates.filter(candidate => (candidate.heldBefore === heldBefore && candidate.ledgerDigest === ledgerDigest)
      || applied.has(candidate.heldBefore) || candidate.dumpId === request?.workKey);
  }

  /**
   * Reads the saved rows, the kept backups and whether a restore can run here. `assessment` is
   * the coordinator's latest (held update, ledger, packaged files and their gates). Never throws.
   */
  async function refresh(assessment = null, { force = false } = {}) {
    if (job) return;
    if (assessment) heldBefore = assessment.heldBefore ?? null;
    try {
      rows = await readRestoreRows(database);
      const ledger = await readSchemaLedger(database) ?? [];
      applied = new Set(ledger);
      ledgerDigest = computeLedgerDigest(ledger);
      candidates = await listRestoreCandidates(storage);
      freeBytes = candidates.length ? await readFreeBytes() : null;
      // The tool and role checks start two short children; they are repeated at most every few minutes.
      if (force || checkedAt === null || monotonicNow() - checkedAt >= AVAILABILITY_RECHECK_MS) {
        availability = await checkRestoreAvailability({ database, storage, platform, tools, run, canExecute });
        checkedAt = monotonicNow();
      }
    } catch {
      checkedAt = null;
      availability = { ok: false, reasonId: 'restore_check_failed', serverMajor: null };
      warn('Upgrade maintenance could not check whether the backup can be restored');
    }
  }

  async function change(row, options) {
    const outcome = await changeRestoreWork(database, { workKey: row.workKey, revision: row.revision, ...options });
    if (outcome.work) rows = [outcome.work, ...rows.filter(item => item.workKey !== outcome.work.workKey)];
    return outcome;
  }

  async function fail(row, reasonId, phase, extra = {}) {
    const status = reasonId === 'cancelled_by_administrator' ? 'cancelled' : 'failed';
    warn(status === 'cancelled' ? 'The backup restore was cancelled; the database is unchanged'
      : 'The backup restore did not complete; the database is unchanged', { dumpId: row.workKey, reasonId });
    return change(row, { from: ['running'], change: current => ({ status, reasonId, details: { ...current, ...extra, phase: null,
      failedPhase: phase } }) }).catch(() => warn('The backup restore result could not be saved', { dumpId: row.workKey }));
  }

  /** Whether the backup fits on the database's disk right now; the shortage is logged with its numbers. */
  async function hasSpaceFor({ dumpId, databaseBytes }) {
    freeBytes = await readFreeBytes();
    const space = assessRestoreSpace({ databaseBytes, freeBytes });
    if (!space.enough) {
      warn('There is not enough free disk space to restore the backup', { dumpId, neededBytes: space.neededBytes,
        availableBytes: space.availableBytes });
    }
    return space.enough;
  }

  /** Whether the restore committed, decided from the database: `restored`, `unchanged` or `unknown`. */
  async function decideOutcome({ workKey, revision, ledgerDigest: expected }) {
    for (let attempt = 0; attempt < OUTCOME_READ_ATTEMPTS; attempt += 1) {
      try {
        const saved = (await readRestoreRows(database)).find(row => row.workKey === workKey);
        if (saved?.status === 'running' && saved.revision === revision) return 'unchanged';
        const ledger = await readSchemaLedger(database);
        return ledger && computeLedgerDigest(ledger) === expected ? 'restored' : 'unknown';
      } catch {
        if (attempt < OUTCOME_READ_ATTEMPTS - 1) await sleep(OUTCOME_READ_BACKOFF_MS);
      }
    }
    return 'unknown';
  }

  async function saveRecords(plan) {
    try {
      const saved = await rewriteRecordsAfterRestore(database, plan);
      await removeRestoreMarker(storage, plan.restore.workKey).catch(() => {}); // swallow-error: a leftover marker is finished on the next start.
      rows = [saved.restore, ...rows.filter(item => item.workKey !== saved.restore.workKey)];
      pending = null;
      result = { ...result, recordsSaved: true };
      info('The restore records were saved', { dumpId: plan.restore.workKey, heldBefore: plan.gate.workKey });
      return true;
    } catch {
      pending = plan;
      result = { ...result, recordsSaved: false };
      warn('The backup was restored, but its records could not be saved; retry the record step', { dumpId: plan.restore.workKey });
      return false;
    }
  }

  function recordPlan({ workKey, revision, attempts, details, heldBefore: gateKey, domain, snapshot }) {
    return { restore: { workKey, revision: revision + 1, status: 'complete', reasonId: null, attempts,
      details: { ...details, phase: null, failedPhase: null, recordsSaved: true } }, gate: { workKey: gateKey, domain }, rows: snapshot };
  }

  async function pinRestoreSession() {
    const client = await database.pool.connect();
    const lease = createDatabaseClientLease(client, { operation: 'pre_contract_restore' });
    try {
      const locked = await client.query('SELECT pg_try_advisory_lock($1) AS acquired', [BACKUP_RESTORE_SESSION_LOCK_KEY]);
      if (locked.rows[0]?.acquired !== true) throw new PreContractRestoreError('restore_busy');
      return { client, release: () => lease.release(true) };
    } catch (error) {
      lease.release(true);
      throw error instanceof PreContractRestoreError ? error : new PreContractRestoreError('restore_busy');
    }
  }

  async function endRestoreConnection(session) {
    try {
      await session.client.query(`SELECT pg_catalog.pg_terminate_backend(pid) FROM pg_catalog.pg_stat_activity
        WHERE application_name = $1 AND pid <> pg_catalog.pg_backend_pid() AND datname = current_database()`, [RESTORE_APPLICATION_NAME]);
    } catch { /* the child is joined; a backend it left ends when its connection closes */ }
  }

  async function execute(requested) {
    const controller = new AbortController();
    let settle;
    const current = { workKey: requested.workKey, firstRevision: requested.revision, phase: 'verify', controller,
      startedAt: monotonicNow(), timeLimitMs: null,
      cancelledBy: null, settled: new Promise(resolve => { settle = resolve; }) };
    job = current;
    let row = requested;
    let session = null;
    let writing = false;
    let markerWritten = false;
    let restoreRan = null;
    let plan = null;
    try {
      await prepare();
      const started = await change(row, { from: ['pending'], change: saved => ({ status: 'running', reasonId: null,
        attempts: saved.attempts + 1, started: true, details: { ...saved, phase: 'verify', failedPhase: null } }) });
      if (started.outcome !== 'changed') return { ran: false, reason: 'conflict' };
      row = started.work;
      info('Restoring the backup taken before an update', { dumpId: row.workKey, heldBefore: row.heldBefore,
        userId: row.requestedBy?.userId ?? null, username: row.requestedBy?.username ?? null });
      session = await pinRestoreSession();
      const ready = await checkRestoreAvailability({ database, storage, platform, tools, run, canExecute });
      if (!ready.ok) throw new PreContractRestoreError(ready.reasonId);
      const verifyLimit = restoreTimeLimitMs(row.databaseBytes);
      const manifest = await verifyRestoreSource({ storage, tools, dumpId: row.workKey, packaged: packagedFiles(),
        signal: controller.signal, timeLimitMs: verifyLimit, run, openStream });
      if (controller.signal.aborted) throw new PreContractRestoreError('cancelled_by_administrator');
      if (!await hasSpaceFor(manifest)) throw new PreContractRestoreError('space_insufficient');
      // The gate record to cancel afterwards belongs to the update's domain, read from the packaged file.
      const domain = gatesOf(manifest.heldBefore)?.header?.domain;
      if (!domain) throw new PreContractRestoreError('update_not_packaged');
      const snapshot = await snapshotRecordRows(database);
      // The public schema's owner, access list and scoped defaults, given back right after it is recreated.
      const publicSchema = await readPublicSchemaState(session.client);
      current.timeLimitMs = restoreTimeLimitMs(manifest.databaseBytes);
      const details = { ...row, heldBefore: manifest.heldBefore, ledgerDigest: manifest.ledgerDigest, ledgerCount: manifest.ledgerCount,
        bytes: manifest.bytes, databaseBytes: manifest.databaseBytes, dumpCreatedAt: manifest.createdAt,
        buildRevision: manifest.buildRevision, timeLimitMs: current.timeLimitMs, phase: 'restore' };
      const progressed = await change(row, { from: ['running'], change: () => ({ status: 'running', reasonId: null, details }) });
      if (progressed.outcome !== 'changed') throw new PreContractRestoreError('restore_interrupted');
      row = progressed.work;
      await writeRestoreMarker(storage, buildRestoreMarker({ dumpId: row.workKey, heldBefore: manifest.heldBefore, domain,
        ledgerDigest: manifest.ledgerDigest, ledgerCount: manifest.ledgerCount, revision: row.revision, attempts: row.attempts,
        details, rows: snapshot }));
      markerWritten = true;
      if (controller.signal.aborted) throw new PreContractRestoreError('cancelled_by_administrator');
      current.phase = 'restore';
      writing = true;
      await onWriteStart();
      const writeStarted = monotonicNow();
      let failure = null;
      plan = recordPlan({ workKey: row.workKey, revision: row.revision, attempts: row.attempts, details: { ...details },
        heldBefore: manifest.heldBefore, domain, snapshot });
      restoreRan = { workKey: row.workKey, revision: row.revision, ledgerDigest: manifest.ledgerDigest };
      try {
        await runPgRestore({ tools, connection: database.pool.options, file: storage.path(`${row.workKey}.dump`),
          signal: controller.signal, timeLimitMs: current.timeLimitMs, serverMajor: ready.serverMajor, publicSchema,
          ...(runPipeline ? { runPipeline } : {}) });
      } catch (error) {
        failure = error instanceof PreContractRestoreError ? error : new PreContractRestoreError('restore_failed');
        await endRestoreConnection(session);
      }
      const durationMs = Math.max(0, Math.round(monotonicNow() - writeStarted));
      plan.restore.details.durationMs = durationMs;
      // The tool's exit is not trusted alone: the saved row and the ledger decide (see decideOutcome).
      const outcome = await decideOutcome(restoreRan);
      onWriteEnd();
      writing = false;
      if (!failure && outcome === 'unchanged') failure = new PreContractRestoreError('restore_outcome_unknown');
      if (outcome === 'unchanged') {
        await removeRestoreMarker(storage, row.workKey).catch(() => {}); // swallow-error: a leftover marker is cleared on the next start.
        const reasonId = current.cancelledBy === 'administrator' ? 'cancelled_by_administrator'
          : current.cancelledBy === 'stop' ? 'restore_interrupted' : failure.reasonId;
        restoreRan = null;
        await fail(row, reasonId, 'restore', { durationMs });
        return { ran: true, outcome: reasonId === 'cancelled_by_administrator' ? 'cancelled' : 'failed', reasonId };
      }
      current.phase = 'records';
      result = { dumpId: row.workKey, heldBefore: manifest.heldBefore, target: targetOf(manifest), recordsSaved: null,
        completedAt: now().toISOString(), outcome };
      if (outcome === 'unknown') {
        pending = { ...plan, decide: restoreRan };
        warn('The backup restore ended without a clear result; check again from the upgrade page', { dumpId: row.workKey });
        return { ran: true, outcome: 'unknown' };
      }
      info('The backup was restored', { dumpId: row.workKey, heldBefore: manifest.heldBefore, durationMs });
      await saveRecords(plan);
      return { ran: true, outcome: 'restored' };
    } catch (error) {
      if (writing) onWriteEnd();
      if (restoreRan) {
        // Something failed after the restore ran: never claim the database is unchanged without reading it.
        pending = { ...plan, decide: restoreRan };
        result = { dumpId: row.workKey, heldBefore: plan.gate.workKey, target: null, recordsSaved: null,
          completedAt: now().toISOString(), outcome: 'unknown' };
        warn('The backup restore ended without a clear result; check again from the upgrade page', { dumpId: row.workKey });
        return { ran: true, outcome: 'unknown' };
      }
      if (markerWritten) await removeRestoreMarker(storage, row.workKey).catch(() => {}); // swallow-error: cleared on the next start.
      const failure = error instanceof PreContractRestoreError ? error : new PreContractRestoreError('restore_failed');
      if (row.status !== 'running') return { ran: false, reason: failure.reasonId };
      const reasonId = current.cancelledBy === 'administrator' ? 'cancelled_by_administrator'
        : current.cancelledBy === 'stop' ? 'restore_interrupted' : failure.reasonId;
      await fail(row, reasonId, current.phase === 'records' ? 'records' : 'verify');
      return { ran: true, outcome: reasonId === 'cancelled_by_administrator' ? 'cancelled' : 'failed', reasonId };
    } finally {
      session?.release();
      job = null;
      settle();
      if (!stopped) {
        await refresh(null, { force: true });
        resume();
      }
    }
  }

  /** Runs a pending request (from normal mode, or just confirmed here); a running row left by a stopped process is interrupted. */
  async function runPending() {
    if (stopped || job) return { ran: false, reason: 'busy' };
    const request = openRow();
    if (request?.status === 'running') {
      await change(request, { from: ['running'], change: current => ({ status: 'failed', reasonId: 'restore_interrupted',
        details: { ...current, phase: null, failedPhase: current.phase } }) });
      warn('A backup restore was interrupted when Classifarr stopped; the database is unchanged', { dumpId: request.workKey });
      return { ran: false, reason: 'interrupted' };
    }
    if (request?.status !== 'pending') return { ran: false, reason: 'not_due' };
    if (pending) return { ran: false, reason: 'records_pending' };
    return execute(request);
  }

  /**
   * At start, before the first check: a marker left by a process that stopped during or right
   * after a restore. Still saved as running means the restore rolled back with the process; gone
   * with the ledger equal to the backup's means it committed, so the records are written now.
   */
  async function recover() {
    for (const marker of await readRestoreMarkers(storage)) {
      try {
        const saved = (await readRestoreRows(database)).find(row => row.workKey === marker.dumpId);
        if (saved?.status === 'running' && saved.revision === marker.revision) {
          await removeRestoreMarker(storage, marker.dumpId);
          continue;
        }
        if (saved && saved.revision > marker.revision) {
          await removeRestoreMarker(storage, marker.dumpId);
          continue;
        }
        const ledger = await readSchemaLedger(database);
        if (!ledger || computeLedgerDigest(ledger) !== marker.ledgerDigest) {
          warn('A backup restore marker does not match the database; it is kept', { dumpId: marker.dumpId });
          continue;
        }
        result = { dumpId: marker.dumpId, heldBefore: marker.heldBefore, target: targetOf({ ...marker.details, ...marker }),
          recordsSaved: null, completedAt: now().toISOString(), outcome: 'restored' };
        warn('A backup restore finished before Classifarr stopped; saving its records now', { dumpId: marker.dumpId });
        await saveRecords(recordPlan({ workKey: marker.dumpId, revision: marker.revision, attempts: marker.attempts,
          details: marker.details, heldBefore: marker.heldBefore, domain: marker.domain, snapshot: marker.rows }));
      } catch {
        warn('Upgrade maintenance could not check a backup restore marker', { dumpId: marker.dumpId });
      }
    }
    await refresh();
  }

  /**
   * The administrator's Restore (or a Retry of one that failed), from the upgrade page: the backup
   * the page showed, the revision of its saved request (0 for none) and the typed short id.
   */
  async function start(action, user) {
    if (stopped || job || pending) return { outcome: 'unavailable', work: openRow() };
    if (!availability.ok) return { outcome: 'unavailable', work: openRow() };
    const candidate = offered().find(item => item.dumpId === action.workKey);
    if (!candidate) return { outcome: 'not_found', work: null };
    if (!isRestoreConfirmation(candidate.dumpId, action.confirmation)) return { outcome: 'confirmation_mismatch', work: openRow() };
    const by = userOf(user);
    const details = { heldBefore: candidate.heldBefore, ledgerDigest: candidate.ledgerDigest, ledgerCount: candidate.ledgerCount,
      bytes: candidate.bytes, databaseBytes: candidate.databaseBytes, dumpCreatedAt: candidate.createdAt,
      buildRevision: candidate.buildRevision, requestedBy: by, requestedAt: now().toISOString(), origin: 'upgrade' };
    const saved = rows.find(row => row.workKey === action.workKey);
    if (saved && isRestoreUnusableReason(saved.reasonId)) return { outcome: 'unavailable', work: saved };
    if (!await hasSpaceFor(candidate)) return { outcome: 'space_insufficient', work: openRow() };
    const outcome = await changeRestoreWork(database, { workKey: action.workKey, revision: action.revision, create: true,
      from: ['failed', 'cancelled', 'complete'], settled: row => ['pending', 'running'].includes(row.status),
      change: () => ({ status: 'pending', reasonId: null, details }) });
    if (outcome.work) rows = [outcome.work, ...rows.filter(item => item.workKey !== outcome.work.workKey)];
    if (outcome.outcome === 'changed') {
      warn('An administrator confirmed restoring the backup taken before an update', { dumpId: action.workKey,
        heldBefore: candidate.heldBefore, userId: by.userId, username: by.username });
      result = null;
      runPending().catch(() => warn('The backup restore could not be started', { dumpId: action.workKey }));
    }
    return outcome.outcome === 'busy' ? { outcome: 'conflict', work: openRow() } : outcome;
  }

  /** Cancel a waiting or failed request, or stop the running verification or restore (then rolled back). */
  async function cancel(action, user) {
    const by = userOf(user);
    if (job?.workKey === action.workKey) {
      const saved = rows.find(row => row.workKey === action.workKey);
      // Any revision of this attempt (requested, running, restoring); an earlier attempt's is refused.
      if (action.revision < job.firstRevision) return { outcome: 'conflict', work: saved ?? null };
      if (job.phase === 'records') return { outcome: 'unavailable', work: saved ?? null };
      warn(job.phase === 'restore' ? 'An administrator stopped the backup restore; it is rolled back'
        : 'An administrator cancelled the backup restore', { dumpId: action.workKey, userId: by.userId, username: by.username });
      const running = job;
      running.cancelledBy = 'administrator';
      running.controller.abort();
      let timer;
      await Promise.race([running.settled, new Promise(resolve => { timer = setTimeout(resolve, cancelSettleMs); })]);
      clearTimeout(timer);
      return { outcome: 'changed', work: rows.find(row => row.workKey === action.workKey) ?? null };
    }
    if (stopped) return { outcome: 'unavailable', work: null };
    const saved = rows.find(row => row.workKey === action.workKey);
    if (!saved) return { outcome: 'not_found', work: null };
    const outcome = await change(saved, { from: ['pending', 'failed'], settled: row => row.status === 'cancelled',
      change: current => ({ status: 'cancelled', reasonId: 'cancelled_by_administrator', details: { ...current, phase: null } }),
      revision: action.revision });
    if (outcome.outcome === 'changed') {
      warn('An administrator cancelled the backup restore request', { dumpId: action.workKey, userId: by.userId, username: by.username });
    }
    return outcome;
  }

  /** Write the records again after a restore whose records could not be saved, or whose result was unclear. */
  async function retryRecords(action, user) {
    if (!pending || pending.restore.workKey !== action.workKey || job) return { outcome: 'unavailable', work: null };
    const by = userOf(user);
    warn('An administrator asked to save the restore records again', { dumpId: action.workKey, userId: by.userId, username: by.username });
    if (pending.decide) {
      const outcome = await decideOutcome(pending.decide);
      if (outcome === 'unknown') return { outcome: 'unavailable', work: null };
      if (outcome === 'unchanged') {
        const saved = (await readRestoreRows(database)).find(row => row.workKey === action.workKey);
        pending = null;
        result = null;
        await removeRestoreMarker(storage, action.workKey).catch(() => {}); // swallow-error: cleared on the next start.
        if (saved) await fail(saved, 'restore_failed', 'restore');
        await refresh(null, { force: true });
        resume();
        return { outcome: 'changed', work: rows.find(row => row.workKey === action.workKey) ?? null };
      }
      const { decide, ...plan } = pending;
      void decide;
      pending = plan;
      result = { ...result, outcome: 'restored' };
    }
    const saved = await saveRecords(pending);
    await refresh(null, { force: true });
    if (saved) resume();
    return saved ? { outcome: 'changed', work: rows.find(row => row.workKey === action.workKey) ?? null }
      : { outcome: 'unavailable', work: null };
  }

  function actions() {
    const request = openRow();
    const startable = !job && !pending && availability.ok && offered().length > 0;
    return [
      { id: 'start_restore', available: startable, unavailableReason: startable ? null
        : job ? 'restore_running' : pending ? 'records_pending' : !availability.ok ? 'restore_unavailable' : 'no_backup_to_restore' },
      { id: 'cancel_restore', available: Boolean(job && job.phase !== 'records') || ['pending', 'failed'].includes(request?.status),
        unavailableReason: job || request ? null : 'nothing_to_cancel' },
      { id: 'retry_restore_records', available: Boolean(pending) && !job, unavailableReason: pending ? null : 'records_saved' },
    ];
  }

  /** The restore section of the upgrade page. */
  function status() {
    const request = openRow();
    const shown = request ?? (result ? rows.find(row => row.workKey === result.dumpId) : null) ?? null;
    return {
      available: availability.ok,
      unavailableReason: availability.ok ? null : availability.reasonId,
      location: storage.root,
      shortIdLength: RESTORE_SHORT_ID_LENGTH,
      // Each with its saved request's revision (0 for none), which a start names.
      candidates: offered().map(candidate => ({ ...candidate, target: targetOf(candidate),
        space: describeRestoreSpace({ databaseBytes: candidate.databaseBytes, freeBytes }),
        revision: rows.find(row => row.workKey === candidate.dumpId)?.revision ?? 0 })),
      request: shown ? { workKind: shown.workKind, workKey: shown.workKey, shortId: restoreShortId(shown.workKey), revision: shown.revision,
        status: job?.workKey === shown.workKey ? 'running' : shown.status, reasonId: shown.reasonId,
        unusable: isRestoreUnusableReason(shown.reasonId), heldBefore: shown.heldBefore, dumpCreatedAt: shown.dumpCreatedAt,
        bytes: shown.bytes, origin: shown.origin, requestedBy: shown.requestedBy?.username ?? null, requestedAt: shown.requestedAt,
        failedPhase: shown.failedPhase, updatedAt: shown.updatedAt,
        target: shown.ledgerDigest ? targetOf(shown) : null } : null,
      running: job ? { workKey: job.workKey, phase: job.phase, elapsedMs: Math.max(0, Math.round(monotonicNow() - job.startedAt)),
        timeLimitMs: job.timeLimitMs, cancel: job.phase === 'restore' ? 'stop_and_roll_back' : job.phase === 'verify' ? 'cancel' : null } : null,
      result: result ? { ...result, target: result.target ? { ...result.target, releases: [...result.target.releases] } : null,
        recordsSaved: pending ? false : result.recordsSaved } : null,
      actions: actions(),
      buildRevision: readBuildRevision(environment),
    };
  }

  return {
    refresh,
    recover,
    runPending,
    start,
    cancel,
    retryRecords,
    status,
    actions,
    /** True while a restore runs or its records wait: the coordinator neither checks nor ends upgrade maintenance. */
    blocking: () => Boolean(job) || Boolean(pending),
    isRunning: () => Boolean(job),
    /** Stops a running restore (it is rolled back) and waits for it. */
    stop() {
      stopped = true;
      if (job) { job.cancelledBy = 'stop'; job.controller.abort(); }
      return job?.settled ?? Promise.resolve();
    },
  };
}
