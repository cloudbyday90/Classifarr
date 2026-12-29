/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import { EventEmitter } from 'node:events';
import { decodeSupervisorNotice, encodeSupervisorNotice, SUPERVISOR_NOTICE_BYTES } from '../utils/supervisorNoticeProtocol.mjs';
import { createSupervisorNoticeSender } from '../bootstrap/embeddedSupervisorNotices.mjs';

const notice = { kind: 'recovered', reason: 'database_probe_timeout', startedAt: 1_798_000_000_123, durationMs: 7300 };

test.each(['database_probe_timeout', 'database_probe_resource_pressure', 'database_probe_read_error', 'database_lock_missing',
  'database_lock_changed', 'database_process_unknown'])('%s survives the way through one fixed frame', reason => {
  for (const kind of ['ongoing', 'recovered']) {
    const frame = encodeSupervisorNotice({ ...notice, kind, reason });
    expect(frame).toHaveLength(SUPERVISOR_NOTICE_BYTES);
    expect(decodeSupervisorNotice(frame)).toEqual({ ...notice, kind, reason });
  }
});

test('the proof that the check works has its own reason, and only that one', () => {
  const working = { ...notice, kind: 'working', reason: 'database_confirmed', durationMs: 0 };
  expect(decodeSupervisorNotice(encodeSupervisorNotice(working))).toEqual(working);
});

test.each([{ kind: 'other' }, { reason: 'private details' }, { kind: 'working' }, { reason: 'database_confirmed' }, { startedAt: NaN }, { startedAt: -1 }, { startedAt: 9e15 },
  { durationMs: -1 }, { durationMs: Infinity }, { durationMs: '5' }])('refuses to send %j', change => {
  expect(() => encodeSupervisorNotice({ ...notice, ...change })).toThrow('supervisor_notice_invalid');
});

test('refuses a frame of another length, another kind, another reason or an impossible number', () => {
  const frame = () => encodeSupervisorNotice(notice);
  const changed = (index, value) => { const copy = frame(); copy[index] = value; return copy; };
  const time = frame(); time.writeDoubleBE(NaN, 2);
  for (const value of [Buffer.alloc(0), frame().subarray(1), Buffer.concat([frame(), Buffer.from([1])]), 'text',
    changed(0, 9), changed(1, 200), time]) expect(() => decodeSupervisorNotice(value)).toThrow('supervisor_notice_invalid');
});

const channel = () => Object.assign(new EventEmitter(), { write: jest.fn(() => true), unref: jest.fn() });
test('the sender writes one frame for each notice and holds nothing open', () => {
  const stream = channel(), send = createSupervisorNoticeSender(stream);
  send(notice);
  expect(stream.write.mock.calls).toEqual([[encodeSupervisorNotice(notice)]]);
  expect(stream.unref).toHaveBeenCalledTimes(1);
});

test.each(['error', 'close'])('after %s the sender is silent', event => {
  const stream = channel(), send = createSupervisorNoticeSender(stream);
  stream.emit(event, new Error('EPIPE'));
  send(notice);
  expect(stream.write).not.toHaveBeenCalled();
});

test('a missing channel, a failing write and an invalid notice never throw', () => {
  expect(() => createSupervisorNoticeSender(undefined)(notice)).not.toThrow();
  const stream = channel(), send = createSupervisorNoticeSender(stream);
  stream.write.mockImplementation(() => { throw new Error('closed'); });
  expect(() => { send(notice); send(notice); }).not.toThrow();
  expect(stream.write).toHaveBeenCalledTimes(1);
  expect(() => createSupervisorNoticeSender(channel())({ kind: 'private' })).not.toThrow();
});
