/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createLogger } from '../../utils/logger.mjs';
import { runPostgresToolChild } from '../postgresToolChild.mjs';
import { assessDiskAdmission, dumpTimeLimitMs } from './diskAdmission.mjs';
import { ATTESTATION_CONFIRMATION, attestationFromWorkRow, attestationRowFields, isAttestationConfirmation,
  newPreContractAttestation } from './attestation.mjs';
import { removeAttempt, takeVerifiedDump } from './job.mjs';
import { PRE_CONTRACT_EVIDENCE_FRESHNESS_MS, readBuildRevision, readPreContractEvidence } from './manifest.mjs';
import { assessDumpConnection, assessDumpTools, PRE_CONTRACT_DUMP_TOOLS, probeDumpTools, readDumpCatalog } from './readiness.mjs';
import { DUMP_RETRY_BACKOFF_MS, isDumpAttestableReason, isDumpPreconditionReason, isDumpTransientReason, MAX_DUMP_ATTEMPTS,
  PreContractDumpError } from './reasons.mjs';
import { oldestDeletableByAdministrator, planDumpRetention, PRE_CONTRACT_DUMP_SOAK_DAYS } from './retention.mjs';
import { createPreContractStorage } from './storage.mjs';
import { changePreContractDumpWork, ensurePreContractDumpWork, readPreContractDumpWork, readSoakedContracts,
  savePreContractDumpProgress } from './workRow.mjs';

const CANCEL_SETTLE_MS = 15_000;
const identityOf = target => ({ heldBefore: target.heldBefore, ledgerDigest: target.ledgerDigest, ledgerCount: target.ledgerCount });
const ledgerOf = row => ({ ledgerDigest: row.ledgerDigest, ledgerCount: row.ledgerCount });

/**
 * Upgrade maintenance's pre-contract backup: the `backup` and `verify` steps. The upgrade
 * coordinator calls `refresh` and then `runIfDue` inside its single-flight check, only while
 * the backup is the one thing holding the update, so the backup is taken after preparation
 * finished, never twice at once, and never beside the assessment's own transaction.
 *
 * Automatic: a pending backup starts at the next check; a transient failure is retried at most
 * three times with backoff; a condition that blocks it (tools, role, storage, disk space,
 * retention) is checked again on every check and the backup starts on its own once it
 * clears. An administrator's cancel is never retried automatically, and a timeout, a full disk
 * during the run and exhausted retries wait for "Retry". Actions name the work row's revision,
 * so a late or repeated request never acts on a newer attempt.
 *
 * Writes: the `pre_contract_dump` work row, the backup directory and the container log
 * (never the database log tables).
 */
export function createPreContractDumpDriver({ database, storage = createPreContractStorage(), platform = process.platform,
  tools = PRE_CONTRACT_DUMP_TOOLS, run = runPostgresToolChild, canExecute, statfs, environment = process.env,
  now = () => new Date(), monotonicNow = () => performance.now(), logger = createLogger('PreContractBackup'),
  takeDump = takeVerifiedDump, freshnessMs = PRE_CONTRACT_EVIDENCE_FRESHNESS_MS, cancelSettleMs = CANCEL_SETTLE_MS }) {
  let stopped = false;
  let target = null;
  let row = null;
  let job = null;
  // The check in progress, from its preconditions to the end of its backup: `{ controller, settled }`.
  let starting = null;
  let oldest = null;

  // Upgrade maintenance keeps its log off the database: container log only.
  const warn = (message, data, options = {}) => { logger.warn(message, data, { skipDbPersist: true, ...options }); };
  const readEvidence = () => readPreContractEvidence({ storage, identity: identityOf(target),
    attestation: attestationFromWorkRow(row), now: now(), freshnessMs });
  const readCatalog = () => database.withTransaction(async client => {
    await client.query('SET TRANSACTION READ ONLY');
    await client.query("SET LOCAL statement_timeout = '15s'");
    await client.query("SET LOCAL lock_timeout = '1s'");
    return readDumpCatalog(client);
  });

  async function refreshOldest() {
    if (row?.status !== 'failed' || row.reasonId !== 'storage_full') { oldest = null; return; }
    const evidence = await readEvidence();
    oldest = oldestDeletableByAdministrator({ dumps: evidence.dumps, identity: identityOf(target) });
  }

  /** Remembers the assessment's target and reads the saved row for the status. */
  async function refresh(next) {
    target = next ?? null;
    if (!target) { row = null; oldest = null; return; }
    if (job) return;
    try {
      const saved = await readPreContractDumpWork(database, target.heldBefore);
      // A row saved for another ledger describes a different backup; it is reset before the next attempt.
      row = saved && saved.ledgerDigest === target.ledgerDigest ? saved : null;
      await refreshOldest();
    } catch {
      warn('Upgrade maintenance could not read the saved backup status');
    }
  }

  async function change(current, options) {
    const result = await changePreContractDumpWork(database, { workKey: current.workKey, revision: current.revision,
      from: [current.status], ...options });
    if (result.work) row = result.work;
    return result;
  }

  async function recordFailure(current, failure, phase, sizes = {}) {
    const reasonId = failure.reasonId;
    let status = 'failed';
    let attempts = current.attempts;
    let nextAttemptAt = null;
    if (isDumpTransientReason(reasonId)) {
      attempts += 1;
      if (attempts < MAX_DUMP_ATTEMPTS) {
        status = 'pending';
        nextAttemptAt = new Date(now().getTime() + DUMP_RETRY_BACKOFF_MS[attempts - 1]).toISOString();
      }
    }
    warn('The pre-contract backup did not complete', { reasonId, attempts, heldBefore: current.workKey,
      retry: status === 'pending' ? 'automatic' : 'administrator' });
    return change(current, { change: () => ({ status, reasonId, attempts,
      resumeAfter: { ...ledgerOf(current), failedPhase: phase ?? null, nextAttemptAt,
        databaseBytes: sizes.databaseBytes ?? current.databaseBytes, timeLimitMs: sizes.timeLimitMs ?? current.timeLimitMs } }) });
  }

  /**
   * Saves why the backup cannot start. A repeated check with the same reason only refreshes
   * the byte counts, without a new revision, so an administrator's page stays current.
   */
  async function recordPrecondition(current, reasonId, details = {}) {
    const resumeAfter = { ...ledgerOf(current), neededBytes: details.neededBytes ?? null,
      availableBytes: details.availableBytes ?? null, databaseBytes: details.databaseBytes ?? null };
    if (current.status === 'failed' && current.reasonId === reasonId) {
      if (current.neededBytes === resumeAfter.neededBytes && current.availableBytes === resumeAfter.availableBytes) return;
      const saved = await savePreContractDumpProgress(database, { workKey: current.workKey, revision: current.revision, resumeAfter });
      if (saved) row = saved;
      return;
    }
    warn('The pre-contract backup cannot start yet', { reasonId, heldBefore: current.workKey, ...details });
    await change(current, { change: () => ({ status: 'failed', reasonId, attempts: current.attempts, resumeAfter }) });
  }

  /** Removes a stray partial file or a dump without a manifest; neither is evidence. */
  async function removeLeftovers() {
    const entries = await storage.list();
    const manifests = new Set(entries.filter(entry => entry.kind === 'manifest').map(entry => entry.id));
    for (const entry of entries) {
      if (entry.kind.endsWith('_partial') || (entry.kind === 'dump' && !manifests.has(entry.id))) await storage.remove(entry.name);
    }
  }

  async function deleteDump(dump, why) {
    // Manifest first: an interrupted removal leaves a dump without a manifest, which is never evidence.
    await storage.remove(`${dump.dumpId}.manifest.json`);
    await storage.remove(`${dump.dumpId}.dump`);
    warn('An upgrade backup was deleted', { dumpId: dump.dumpId, heldBefore: dump.heldBefore, why });
  }

  async function checkPreconditions(identity, signal) {
    try { await storage.prepare(); } catch { return { ok: false, reasonId: 'storage_unavailable' }; }
    const probe = await probeDumpTools({ platform, tools, run, canExecute, signal });
    if (!probe.ok) return { ok: false, reasonId: probe.reason };
    const connection = assessDumpConnection(database.pool?.options);
    if (!connection.ok) return { ok: false, reasonId: connection.reason };
    const catalog = await readCatalog();
    const verdict = assessDumpTools({ tools: probe, connection, catalog });
    if (!verdict.ok) return { ok: false, reasonId: verdict.reason };
    const evidence = await readEvidence();
    const others = [...new Set(evidence.dumps.map(dump => dump.heldBefore))].filter(name => name !== identity.heldBefore);
    const soaked = await readSoakedContracts(database, others, PRE_CONTRACT_DUMP_SOAK_DAYS);
    const plan = planDumpRetention({ dumps: evidence.dumps, identity, soaked });
    if (!plan.admit) return { ok: false, reasonId: 'storage_full' };
    let available;
    try { available = await storage.availableBytes(statfs); } catch { return { ok: false, reasonId: 'storage_unavailable' }; }
    const reclaimable = plan.deleteBeforeStart.reduce((sum, dump) => sum + dump.bytes, 0);
    const admission = assessDiskAdmission({ databaseBytes: catalog.databaseBytes, availableBytes: available, reclaimableBytes: reclaimable });
    if (!admission.admitted) {
      return { ok: false, reasonId: 'space_insufficient', details: { neededBytes: admission.neededBytes,
        availableBytes: admission.availableBytes, databaseBytes: catalog.databaseBytes } };
    }
    return { ok: true, probe, catalog, plan, admission, timeLimitMs: dumpTimeLimitMs(catalog.databaseBytes) };
  }

  function saveVerifyPhase(started, current, info) {
    savePreContractDumpProgress(database, { workKey: started.workKey, revision: started.revision,
      resumeAfter: { ...ledgerOf(started), phase: 'verify', dumpId: info.dumpId, bytes: info.bytes,
        databaseBytes: current.databaseBytes, timeLimitMs: current.timeLimitMs } })
      .then(saved => { if (saved && job === current) row = saved; },
        () => warn('Upgrade maintenance could not save the backup progress'));
  }

  async function runJob(started, pre, identity, controller) {
    let settle;
    const current = { controller, workKey: started.workKey, revision: started.revision, phase: 'dump', dumpId: null,
      bytesWritten: 0, startedAt: monotonicNow(), timeLimitMs: pre.timeLimitMs, databaseBytes: pre.catalog.databaseBytes,
      cancelledBy: controller.signal.aborted ? 'stop' : null, settled: new Promise(resolve => { settle = resolve; }) };
    job = current;
    try {
      // Stopped between the check and here: the row already says running, so it is put back below.
      if (controller.signal.aborted) throw new PreContractDumpError('cancelled_by_administrator', { cancelled: true });
      logger.info('Taking the pre-contract backup', { heldBefore: identity.heldBefore, databaseBytes: pre.catalog.databaseBytes,
        timeLimitMs: pre.timeLimitMs });
      const manifest = await takeDump({ storage, tools, toolVersion: pre.probe.pgDump.version, connection: database.pool.options,
        catalog: pre.catalog, identity, buildRevision: readBuildRevision(environment), timeLimitMs: pre.timeLimitMs,
        signal: controller.signal, run, now,
        onPhase: (phase, info) => {
          current.phase = phase;
          current.dumpId = info.dumpId;
          if (phase === 'verify') {
            current.bytesWritten = info.bytes;
            saveVerifyPhase(started, current, info);
          }
        },
        onProgress: bytes => { current.bytesWritten = bytes; } });
      const done = await change(started, { change: () => ({ status: 'complete', reasonId: null, attempts: 0,
        resumeAfter: { ...ledgerOf(started), evidence: 'dump', dumpId: manifest.dumpId, bytes: manifest.bytes,
          databaseBytes: manifest.databaseBytes, timeLimitMs: current.timeLimitMs } }) });
      if (done.outcome !== 'changed') {
        // Cancelled underneath: this backup must not become evidence.
        await removeAttempt(storage, manifest.dumpId);
        return { ran: true, outcome: 'superseded' };
      }
      for (const dump of pre.plan.supersededAfterSuccess) await deleteDump(dump, 'replaced_for_same_update');
      logger.info('The pre-contract backup is verified', { dumpId: manifest.dumpId, bytes: manifest.bytes,
        tableDataEntries: manifest.tableDataEntries, heldBefore: identity.heldBefore });
      return { ran: true, outcome: 'complete', dumpId: manifest.dumpId };
    } catch (error) {
      const failure = error instanceof PreContractDumpError ? error : new PreContractDumpError('dump_failed');
      if (current.cancelledBy === 'administrator') return { ran: true, outcome: 'cancelled' };
      if (current.cancelledBy === 'stop' || failure.details.cancelled) {
        // The process is stopping: no attempt is counted, and the next start begins again.
        await change(started, { change: () => ({ status: 'pending', reasonId: 'dump_interrupted', attempts: started.attempts,
          resumeAfter: { ...ledgerOf(started) } }) })
          .catch(() => warn('Upgrade maintenance could not save the stopped backup'));
        return { ran: true, outcome: 'stopped' };
      }
      await recordFailure(started, failure, current.phase, current);
      return { ran: true, outcome: 'failed', reasonId: failure.reasonId };
    } finally {
      job = null;
      settle();
    }
  }

  /**
   * Starts the backup when it is due. `next` is the assessment's dump target:
   * `{ heldBefore, domain, ledgerDigest, ledgerCount, evidence: { status, evidence } }`.
   * Resolves after the backup and its verification finish, fail or are cancelled.
   */
  async function runIfDue(next) {
    target = next ?? target;
    if (stopped || job || starting || !target) return { ran: false, reason: 'not_due' };
    let settle;
    const controller = new AbortController();
    starting = { controller, settled: new Promise(resolve => { settle = resolve; }) };
    try {
      return await startIfDue(controller);
    } finally {
      starting = null;
      settle();
    }
  }

  async function startIfDue(controller) {
    const identity = identityOf(target);
    let current = await ensurePreContractDumpWork(database, { workKey: identity.heldBefore, domain: target.domain,
      ledgerDigest: identity.ledgerDigest, ledgerCount: identity.ledgerCount });
    row = current;
    if (target.evidence?.status === 'valid') {
      // A verified manifest whose row was never marked (the process stopped in between) is mirrored.
      if (current.status !== 'complete' && target.evidence.evidence?.kind === 'dump') {
        await change(current, { change: () => ({ status: 'complete', reasonId: null, attempts: 0,
          resumeAfter: { ...ledgerOf(current), evidence: 'dump', dumpId: target.evidence.evidence.id } }) });
      }
      return { ran: false, reason: 'evidence_valid' };
    }
    if (current.status === 'cancelled' || current.status === 'paused') return { ran: false, reason: 'waiting_for_administrator' };
    if (current.status === 'failed' && !isDumpPreconditionReason(current.reasonId)) {
      return { ran: false, reason: 'waiting_for_administrator' };
    }
    if (current.status === 'pending' && current.nextAttemptAt && Date.parse(current.nextAttemptAt) > now().getTime()) {
      return { ran: false, reason: 'backoff' };
    }
    if (current.status === 'running') {
      // Left running by a process that stopped mid-backup; its files are leftovers.
      await recordFailure(current, new PreContractDumpError('dump_interrupted'), current.phase);
      return { ran: false, reason: 'interrupted' };
    }
    let pre;
    try {
      pre = await checkPreconditions(identity, controller.signal);
    } catch {
      if (controller.signal.aborted) return { ran: false, reason: 'interrupted' };
      warn('Upgrade maintenance could not check whether the backup can start; it checks again shortly');
      return { ran: false, reason: 'check_failed' };
    }
    // Stopped meanwhile: nothing is saved (a stopped tool check is no reason) and no attempt counts.
    if (controller.signal.aborted) return { ran: false, reason: 'interrupted' };
    if (!pre.ok) {
      await recordPrecondition(current, pre.reasonId, pre.details);
      await refreshOldest();
      return { ran: false, reason: pre.reasonId };
    }
    oldest = null;
    await removeLeftovers();
    for (const dump of pre.plan.deleteBeforeStart) await deleteDump(dump, 'retention_after_soak');
    const started = await change(current, { change: () => ({ status: 'running', reasonId: null, attempts: current.attempts,
      started: true, resumeAfter: { ...ledgerOf(current), phase: 'dump', databaseBytes: pre.catalog.databaseBytes,
        timeLimitMs: pre.timeLimitMs, neededBytes: pre.admission.neededBytes, availableBytes: pre.admission.availableBytes } }) });
    if (started.outcome !== 'changed') return { ran: false, reason: 'conflict' };
    current = started.work;
    return runJob(current, pre, identity, controller);
  }

  const forTarget = action => Boolean(target) && action.workKey === target.heldBefore;

  /** Stops the running backup or a scheduled retry. The update stays held. */
  async function cancel(action, user) {
    if (!forTarget(action)) return { outcome: 'not_found', work: null };
    const result = await changePreContractDumpWork(database, { workKey: action.workKey, revision: action.revision,
      from: ['pending', 'running'], settled: work => work.status === 'cancelled',
      change: current => ({ status: 'cancelled', reasonId: 'cancelled_by_administrator', attempts: current.attempts,
        resumeAfter: { ...ledgerOf(current), failedPhase: job?.workKey === action.workKey ? job.phase : null } }) });
    if (result.work) row = result.work;
    if (result.outcome !== 'changed') return result;
    warn('An administrator cancelled the pre-contract backup', { heldBefore: action.workKey,
      userId: user?.userId ?? null, username: user?.username ?? null });
    if (job?.workKey === action.workKey) {
      const running = job;
      running.cancelledBy = 'administrator';
      running.controller.abort();
      // The child is killed and its partial file removed before the answer.
      let timer;
      await Promise.race([running.settled, new Promise(resolve => { timer = setTimeout(resolve, cancelSettleMs); })]);
      clearTimeout(timer);
    }
    return result;
  }

  /** Starts a failed or cancelled backup again, with a fresh retry budget. */
  async function retry(action, user) {
    if (!forTarget(action)) return { outcome: 'not_found', work: null };
    const result = await changePreContractDumpWork(database, { workKey: action.workKey, revision: action.revision,
      from: ['failed', 'cancelled'], settled: work => ['pending', 'running', 'complete'].includes(work.status),
      change: current => ({ status: 'pending', reasonId: null, attempts: 0, resumeAfter: { ...ledgerOf(current) } }) });
    if (result.work) row = result.work;
    if (result.outcome === 'changed') {
      warn('An administrator asked to retry the pre-contract backup', { heldBefore: action.workKey,
        userId: user?.userId ?? null, username: user?.username ?? null });
    }
    return result;
  }

  /**
   * Deletes the oldest kept backup (never the pending update's own) so a new one fits. Only
   * while the backup waits with `storage_full`, and only the backup the page named.
   */
  async function deleteOldest(action, user) {
    if (!forTarget(action)) return { outcome: 'not_found', work: null };
    let result;
    try {
      result = await changePreContractDumpWork(database, { workKey: action.workKey, revision: action.revision,
        from: ['failed'], settled: work => work.status !== 'failed' || work.reasonId !== 'storage_full',
        change: async current => {
          if (current.reasonId !== 'storage_full') return null;
          const evidence = await readEvidence();
          const candidate = oldestDeletableByAdministrator({ dumps: evidence.dumps, identity: identityOf(target) });
          if (!candidate || candidate.dumpId !== action.dumpId) throw Object.assign(new Error('oldest_changed'), { code: 'oldest_changed' });
          await deleteDump(candidate, 'administrator');
          warn('An administrator deleted the oldest upgrade backup', { dumpId: candidate.dumpId,
            heldBefore: candidate.heldBefore, userId: user?.userId ?? null, username: user?.username ?? null });
          return { status: 'pending', reasonId: null, attempts: current.attempts, resumeAfter: { ...ledgerOf(current) } };
        } });
    } catch (error) {
      if (error?.code !== 'oldest_changed') throw error;
      return { outcome: 'conflict', work: row };
    }
    if (result.work) row = result.work;
    if (result.outcome === 'changed') oldest = null;
    return result;
  }

  /**
   * Records the administrator's attestation, bound to this update and ledger. Only while the
   * backup cannot run here, did not finish in time or failed after its automatic retries, with the
   * exact typed confirmation.
   */
  async function attest(action, user) {
    if (!forTarget(action)) return { outcome: 'not_found', work: null };
    if (!isAttestationConfirmation(action.confirmation)) return { outcome: 'confirmation_mismatch', work: row };
    let attestation = null;
    const result = await changePreContractDumpWork(database, { workKey: action.workKey, revision: action.revision,
      from: ['failed'], settled: work => work.status === 'complete' && work.evidence === 'attestation',
      change: current => {
        if (!isDumpAttestableReason(current.reasonId)) return null;
        attestation = newPreContractAttestation({ identity: identityOf(target), user, unavailableReason: current.reasonId,
          buildRevision: readBuildRevision(environment), now });
        return { status: 'complete', reasonId: null, attempts: 0,
          resumeAfter: { ...ledgerOf(current), ...attestationRowFields(attestation) } };
      } });
    if (result.work) row = result.work;
    if (result.outcome === 'changed') {
      warn('An administrator confirmed a current backup taken outside Classifarr', { attestationId: attestation.attestationId,
        heldBefore: attestation.heldBefore, ledgerDigest: attestation.ledgerDigest,
        unavailableReason: attestation.unavailableReason, userId: attestation.attestedBy.userId,
        username: attestation.attestedBy.username });
    }
    return result;
  }

  /** The `backup` and `verify` steps for the status. */
  function steps() {
    const step = id => ({ id, status: 'pending', progress: null, updatedAt: row?.updatedAt ?? null, lastError: null });
    const backup = step('backup');
    const verify = step('verify');
    if (!target) return [backup, verify];
    const problem = row?.reasonId ? { reasonId: row.reasonId, at: row.updatedAt } : null;
    if (job) {
      backup.status = job.phase === 'dump' ? 'running' : 'complete';
      verify.status = job.phase === 'verify' ? 'running' : 'pending';
    } else if (target.evidence?.status === 'valid') {
      backup.status = 'complete';
      verify.status = 'complete';
    } else if (row && ['failed', 'cancelled'].includes(row.status)) {
      const failed = row.failedPhase === 'verify' ? verify : backup;
      if (failed === verify) backup.status = 'complete';
      failed.status = row.status;
      failed.lastError = problem;
    } else if (problem) {
      (row.failedPhase === 'verify' ? verify : backup).lastError = problem;
    }
    return [backup, verify];
  }

  /** Availability of the four backup actions for the page. */
  function actions() {
    const status = job ? 'running' : row?.status;
    const entry = (id, available, reason) => ({ id, available: Boolean(target) && available,
      unavailableReason: Boolean(target) && available ? null : reason });
    return [
      entry('cancel', status === 'pending' || status === 'running', 'nothing_running'),
      entry('retry', status === 'failed' || status === 'cancelled', 'nothing_to_retry'),
      entry('delete_oldest', status === 'failed' && row.reasonId === 'storage_full' && Boolean(oldest), 'storage_not_full'),
      entry('attest', status === 'failed' && isDumpAttestableReason(row.reasonId), 'backup_possible'),
    ];
  }

  /** Ends the backup, or the check that would start it, and resolves once neither runs any more. */
  function abort() {
    if (job) job.cancelledBy = 'stop';
    starting?.controller.abort();
    return starting?.settled ?? Promise.resolve();
  }

  /** The backup's saved and live state for the page, or null when no update needs one. */
  function status() {
    if (!target) return null;
    const saved = row;
    return {
      workKind: 'pre_contract_dump',
      workKey: target.heldBefore,
      revision: saved?.revision ?? null,
      status: job ? 'running' : saved?.status ?? 'pending',
      phase: job ? job.phase : saved?.status === 'running' ? saved.phase : null,
      reasonId: saved?.reasonId ?? null,
      attempts: saved?.attempts ?? 0,
      maxAttempts: MAX_DUMP_ATTEMPTS,
      nextAttemptAt: saved?.status === 'pending' ? saved.nextAttemptAt : null,
      bytesWritten: job ? job.bytesWritten : saved?.bytes ?? null,
      databaseBytes: job ? job.databaseBytes : saved?.databaseBytes ?? null,
      elapsedMs: job ? Math.max(0, Math.round(monotonicNow() - job.startedAt)) : null,
      timeLimitMs: job ? job.timeLimitMs : saved?.timeLimitMs ?? null,
      neededBytes: saved?.neededBytes ?? null,
      availableBytes: saved?.availableBytes ?? null,
      location: storage.root,
      evidence: target.evidence?.status === 'valid' && target.evidence.evidence ? { ...target.evidence.evidence } : null,
      oldest: oldest ? { dumpId: oldest.dumpId, createdAt: oldest.createdAt, heldBefore: oldest.heldBefore, bytes: oldest.bytes } : null,
      attestation: saved?.status === 'complete' && saved.evidence === 'attestation'
        ? { attestedAt: saved.attestedAt, username: saved.attestedBy?.username ?? null } : null,
      confirmationPhrase: ATTESTATION_CONFIRMATION,
      freshnessMinutes: Math.round(freshnessMs / 60_000),
    };
  }

  return {
    refresh,
    runIfDue,
    cancel,
    retry,
    deleteOldest,
    attest,
    steps,
    actions,
    status,
    isRunning: () => Boolean(job),
    /**
     * Aborts a backup before a restore, without stopping the driver. A running one is saved as
     * pending without counting an attempt; one still checking whether it can start does not start.
     * The next check after the restore decides again.
     */
    interrupt: abort,
    /** The same when the process stops; no later check starts one. */
    stop() {
      stopped = true;
      return abort();
    },
  };
}
