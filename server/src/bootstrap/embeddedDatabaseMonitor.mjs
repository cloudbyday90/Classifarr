/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { randomUUID } from 'node:crypto';
import { waitForEmbeddedExit } from './embeddedChildProcess.mjs';
import { supervisorProbeResources } from './embeddedProbeDiagnostics.mjs';

const EVIDENCE = new Map([['ENOENT', 'database_lock_missing'], ['ENOTDIR', 'database_lock_missing'],
  ['ELOOP', 'database_lock_changed'], ['database_identity_changed', 'database_lock_changed']]);
const PRESSURE = ['EMFILE', 'ENFILE', 'ENOMEM', 'EAGAIN'];

const timer = (ms, _value, { signal }) => new Promise(resolve => {
  const timeout = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { clearTimeout(timeout); resolve(); }, { once: true });
});

const answerOf = error => {
  const evidence = EVIDENCE.get(error?.code);
  if (evidence) return { evidence };
  return { unsure: PRESSURE.includes(error?.code) ? 'database_probe_resource_pressure' : 'database_probe_read_error' };
};

/**
 * Stops the application only on evidence that the database is gone or replaced. No answer is not evidence: stopping
 * does not repair slow storage and costs a database that still works, so the application keeps running.
 *
 * Two independent checks, each every `intervalMs`:
 * - the process, through /proc, which does not depend on storage;
 * - the lock file. Only one read at a time, because a read that hangs cannot be cancelled. There is no limit for
 *   it while the process runs. A missing or different file counts when a second read confirms it.
 *
 * `notify` tells the application about a stall, again and again while it goes on, and proves once an hour that the
 * check works. Process liveness only, not SQL readiness. Resolves with `joined: false` when a read is still
 * unfinished, which forbids every further database command.
 */
export async function watchEmbeddedDatabase({ database, signal, requestStop, report = () => {}, notify = () => {},
  delay = timer, now = () => performance.now(), intervalMs = 5000, slowMs = 3000, reminderMs = 300_000, joinMs = 10_000,
  proofMs = 3_600_000,
}) {
  let pending = null, episode = null, contradicted = false, lastAnswerAt = now();
  let processState = 'unknown', provenAt = -Infinity, wake = null;
  signal.addEventListener('abort', () => wake?.(), { once: true });
  // A broken log or notice stream must never change a decision.
  const emit = (...args) => { try { report(...args); } catch { /* best effort */ } };
  const record = (phase, reason) => emit('database_probe_diagnostic', phase, { schemaVersion: 2,
    episodeId: episode?.id ?? null, at: new Date().toISOString(), reason, process: processState,
    uncertainForMs: episode ? Math.round(now() - episode.since) : 0,
    sinceLastAnswerMs: Math.round(now() - lastAnswerAt), readPending: pending !== null,
    resources: supervisorProbeResources() });
  const send = notice => { try { notify(notice); } catch { /* best effort */ } };
  const tell = kind => send({ kind, reason: episode.reason, startedAt: episode.startedAt, durationMs: Math.round(now() - episode.since) });
  const unsure = (reason, since = now()) => {
    if (!episode) {
      episode = { id: randomUUID(), reason, since, startedAt: Math.round(Date.now() - (now() - since)), remindedAt: now() };
      emit('database_probe_waiting', reason);
      record('waiting', reason);
    } else if (now() - episode.remindedAt >= reminderMs) {
      episode.remindedAt = now();
      emit('database_probe_still_waiting', reason);
      record('still_waiting', reason);
      tell('ongoing');
    }
  };
  const confirmed = () => {
    if (episode) {
      emit('database_probe_recovered');
      record('recovered', episode.reason);
      tell('recovered');
      episode = null;
      provenAt = now();
    } else if (now() - provenAt >= proofMs) {
      provenAt = now();
      send({ kind: 'working', reason: 'database_confirmed', startedAt: Date.now(), durationMs: 0 });
    }
    lastAnswerAt = now();
  };
  const stop = reason => { record(reason, reason); requestStop({ reason, failed: true }); };
  const lookAtProcess = () => { try { return database.processState(); } catch { return 'unknown'; } };
  // Every outcome of the read is an answer, so `settled` never rejects.
  const startRead = () => {
    const read = { since: now(), answer: null, settled: null };
    read.settled = Promise.resolve().then(() => database.check({ signal }))
      .then(() => ({ same: true }), answerOf).then(answer => { read.answer = answer; wake?.(); });
    return read;
  };
  // Until the time is over, `done` says so, or the monitor is stopped. A race against a promise that lives as long
  // as the monitor would keep every round in memory, so whoever ends a wait calls `wake` instead.
  const wait = async (ms, done, pause = timer) => {
    const over = new AbortController();
    await new Promise(resolve => {
      wake = () => { if (signal.aborted || done()) resolve(); };
      Promise.resolve(pause(ms, undefined, { signal: over.signal })).then(resolve, resolve);
      wake();
    });
    wake = null;
    over.abort();
  };
  const answered = () => pending !== null && pending.answer !== null;

  while (!signal.aborted) {
    // The wait for a slow read is part of the interval, and its answer ends the pause.
    await wait(pending ? intervalMs - slowMs : intervalMs, answered, delay);
    if (signal.aborted) break;
    processState = lookAtProcess();
    if (processState === 'gone') { stop('database_process_ended'); break; }
    pending ??= startRead();
    await wait(slowMs, answered);
    if (signal.aborted) break;
    const { answer, since } = pending;
    if (!answer) { unsure('database_probe_timeout', since); continue; }
    pending = null;
    if (answer.evidence) {
      if (contradicted) { stop(answer.evidence); break; }
      contradicted = true;
      unsure(answer.evidence);
      continue;
    }
    if (answer.unsure) { unsure(answer.unsure); continue; }
    contradicted = false;
    if (processState === 'running') confirmed();
    else unsure('database_process_unknown');
  }

  if (pending && !pending.answer) {
    try { await waitForEmbeddedExit(pending.settled, joinMs); }
    catch { emit('database_probe_exit_unconfirmed'); return { joined: false }; }
  }
  return { joined: true };
}
