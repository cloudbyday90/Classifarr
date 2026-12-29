/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { Socket } from 'node:net';
import { createLogger } from '../utils/logger.mjs';
import { decodeSupervisorNotice, SUPERVISOR_NOTICE_BYTES,
  SUPERVISOR_NOTICE_CHANNEL_VERSION } from '../utils/supervisorNoticeProtocol.mjs';
import { readStopNote, removeStopNote } from '../utils/supervisorStopNote.mjs';
import { errorLogRecovery } from './errorLogAutoClose.mjs';

const MODULE = 'DatabaseSupervision';
const UNCHECKED = 'Classifarr could not check its database for a while and kept running';
const ENTRY_INTERVAL_MS = 3_600_000;

const CAUSES = {
  database_probe_timeout: 'The storage of the data folder did not answer in time.',
  database_probe_resource_pressure: 'The system had no free file handles or memory for the check.',
  database_probe_read_error: 'The lock file of the database could not be read.',
  database_lock_missing: 'The lock file of the database was missing for a moment.',
  database_lock_changed: 'The lock file of the database had different content for a moment.',
  database_process_unknown: 'The system did not say whether the database process was running.',
};
const ADVICE = 'Check the storage that holds the data folder. The container log has the exact times.';
const STOPS = {
  database_process_ended: ['Classifarr stopped because its database process had ended',
    'Look at the end of postgres.log in the data folder. Common causes are too little memory and a full disk.'],
  database_lock_missing: ['Classifarr stopped because the lock file of its database was missing',
    'Check whether something moved or cleaned up the data folder. Do not create the file yourself.'],
  database_lock_changed: ['Classifarr stopped because the lock file of its database belonged to another process',
    'Make sure that no second container uses the same data folder.'],
  database_start_unconfirmed: ['Classifarr stopped during its start because the storage of the data folder did not answer', ADVICE],
  application_exit: ['Classifarr stopped because its main process had ended unexpectedly',
    'The container log shows what happened just before.'],
};

const lasted = ms => ms < 120_000 ? `${Math.round(ms / 1000)} seconds` : `${Math.round(ms / 60_000)} minutes`;
const recoveredRequest = (after = '') => ({ level: 'WARN', module: MODULE, message: UNCHECKED, elapsedMs: 0,
  hold: 'when_frequent', kind: 'database_check_works_again', proof: 'database_check_succeeded',
  note: `Closed automatically. Classifarr could check its database again${after}, so this problem has recovered. The original details are unchanged.` });

/**
 * Turns what the supervisor saw into log entries. A stall of the storage often also delays the entry about it, so
 * the notices are worked off one after the other, and only an entry that was really saved starts the hour in which
 * no other one is written. A stall that goes on is told again and again, so its entry only comes later then.
 *
 * The regular proof that the check works closes what a restart, a failed close or a frequent problem left open.
 */
export function createSupervisorReports({ log = createLogger(MODULE), recovery = errorLogRecovery,
  readNote = readStopNote, removeNote = removeStopNote, now = () => performance.now(),
} = {}) {
  let savedAt = -Infinity, savedStall = null, work = Promise.resolve();
  const report = async ({ kind, reason, startedAt, durationMs }) => {
    if (kind === 'working') return recovery.recovered(MODULE, [recoveredRequest()]);
    if (savedStall !== startedAt && now() - savedAt >= ENTRY_INTERVAL_MS) {
      const saved = await log.warn(UNCHECKED, { cause: CAUSES[reason], since: new Date(startedAt).toISOString(),
        durationSeconds: Math.round(durationMs / 1000), stillGoingOn: kind === 'ongoing', advice: ADVICE });
      if (saved) { savedAt = now(); savedStall = startedAt; }
    }
    if (kind !== 'recovered') return;
    recovery.failed(MODULE);
    await recovery.recovered(MODULE, [recoveredRequest(` after ${lasted(durationMs)}`)]);
  };
  return Object.freeze({
    /** @returns {Promise<void>} never rejects */
    notice(value) {
      work = work.then(() => report(value)).catch(() => { /* The container log has the same event. */ });
      return work;
    },
    /** Tells about the last stop that nobody asked for. The note goes only after its entry was saved. Never rejects. */
    async lastStop() {
      let note;
      try { note = await readNote(); } catch { return; }
      if (note) {
        const [message, advice] = STOPS[note.reason];
        const saved = await log.error(message, { stoppedAt: note.stoppedAt, advice }, { persistStack: false });
        if (!saved) return;
      }
      await removeNote();
    },
  });
}

/** Reads whole frames. Anything else ends the channel; the application does not need it. */
export function receiveSupervisorNotices(channel, onNotice) {
  let received = Buffer.alloc(0);
  const close = () => channel.destroy();
  channel.on('error', close);
  channel.on('end', close);
  channel.on('data', chunk => {
    received = Buffer.concat([received, chunk]);
    while (received.length >= SUPERVISOR_NOTICE_BYTES) {
      const frame = received.subarray(0, SUPERVISOR_NOTICE_BYTES);
      received = received.subarray(SUPERVISOR_NOTICE_BYTES);
      let notice;
      try { notice = decodeSupervisorNotice(frame); } catch { close(); return; }
      onNotice(notice);
    }
  });
  channel.unref?.();
}

/** Only an application that the supervisor of the container started has a channel and a note. */
export async function startSupervisorReports({ environment = process.env, platform = process.platform,
  connect = () => new Socket({ fd: 5, readable: true, writable: false }), reports = createSupervisorReports(),
} = {}) {
  if (platform !== 'linux' || environment.CLASSIFARR_SUPERVISOR_NOTICE_CHANNEL !== SUPERVISOR_NOTICE_CHANNEL_VERSION) return;
  try { receiveSupervisorNotices(connect(), reports.notice); } catch { /* The container log has the same events. */ }
  await reports.lastStop();
}