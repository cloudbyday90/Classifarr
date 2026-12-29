/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/** One fixed frame from the supervisor to the application: kind, reason, start and duration. Never any text. */
export const SUPERVISOR_NOTICE_BYTES = 18;
export const SUPERVISOR_NOTICE_CHANNEL_VERSION = 'stdio-v1';

const KINDS = ['ongoing', 'recovered', 'working'];
const CONFIRMED = 'database_confirmed'; // The one reason of the proof that the check works.
const REASONS = ['database_probe_timeout', 'database_probe_resource_pressure', 'database_probe_read_error',
  'database_lock_missing', 'database_lock_changed', 'database_process_unknown', CONFIRMED];
const LATEST_TIME = 8.64e15; // The last moment that a JavaScript date can hold.

const valid = ({ kind, reason, startedAt, durationMs }) => KINDS.includes(kind) && REASONS.includes(reason)
  && (kind === 'working') === (reason === CONFIRMED)
  && Number.isFinite(startedAt) && startedAt >= 0 && startedAt <= LATEST_TIME
  && Number.isFinite(durationMs) && durationMs >= 0;

export function encodeSupervisorNotice(notice) {
  if (!valid(notice)) throw new Error('supervisor_notice_invalid');
  const frame = Buffer.alloc(SUPERVISOR_NOTICE_BYTES);
  frame[0] = KINDS.indexOf(notice.kind);
  frame[1] = REASONS.indexOf(notice.reason);
  frame.writeDoubleBE(notice.startedAt, 2);
  frame.writeDoubleBE(notice.durationMs, 10);
  return frame;
}

export function decodeSupervisorNotice(frame) {
  if (!Buffer.isBuffer(frame) || frame.length !== SUPERVISOR_NOTICE_BYTES) throw new Error('supervisor_notice_invalid');
  const notice = { kind: KINDS[frame[0]], reason: REASONS[frame[1]],
    startedAt: frame.readDoubleBE(2), durationMs: frame.readDoubleBE(10) };
  if (!valid(notice)) throw new Error('supervisor_notice_invalid');
  return notice;
}
